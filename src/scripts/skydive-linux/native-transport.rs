//! A pair of public WebRTC peers in one isolated network namespace.
pub mod av;
use super::*;
use libwebrtc::stats::{
    DtlsTransportState, IceCandidatePairState, InboundRtpStats, OutboundRtpStats, RtcStats,
};
use std::net::IpAddr;

const CODEC: &str = "video/H264";

struct Pair {
    tx: PeerConnection,
    rx: PeerConnection,
    sink: NativeVideoStream,
}

async fn gather(peer: &PeerConnection, queue: mpsc::Receiver<IceCandidate>) -> Vec<IceCandidate> {
    timeout(Duration::from_secs(3), async {
        while peer.ice_gathering_state() != IceGatheringState::Complete {
            sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("ICE gathering timed out");
    let candidates: Vec<_> = queue.try_iter().filter(|ice| {
        let text = ice.to_string();
        let fields: Vec<_> = text.split_whitespace().collect();
        assert!(fields.len() >= 8 && fields[6] == "typ", "invalid ICE candidate");
        assert!(fields[4].parse::<IpAddr>().unwrap().is_loopback());
        assert_eq!(fields[7], "host");
        fields[2].eq_ignore_ascii_case("udp")
    }).collect();
    println!("UDP loopback candidates={}", candidates.len());
    assert!(!candidates.is_empty(), "No local UDP ICE candidates");
    candidates
}

fn endpoint(factory: &PeerConnectionFactory) -> (PeerConnection, mpsc::Receiver<IceCandidate>) {
    let mut config = RtcConfiguration::default();
    config.continual_gathering_policy = ContinualGatheringPolicy::GatherOnce;
    assert!(config.ice_servers.is_empty());
    let peer = factory.create_peer_connection(config).unwrap();
    let (send, recv) = mpsc::channel();
    peer.on_ice_candidate(Some(Box::new(move |ice| { let _ = send.send(ice); })));
    (peer, recv)
}

fn send_only() -> RtpTransceiverInit {
    RtpTransceiverInit {
        direction: RtpTransceiverDirection::SendOnly,
        stream_ids: vec!["private-display".to_owned()],
        send_encodings: vec![],
    }
}

async fn connect(
    factory: &PeerConnectionFactory,
    track: RtcVideoTrack,
    audio: Option<RtcAudioTrack>,
) -> (Pair, Option<RtcAudioTrack>) {
    let (tx, local) = endpoint(factory);
    let (rx, remote) = endpoint(factory);
    let codecs: Vec<_> = factory.get_rtp_sender_capabilities(MediaType::Video)
        .codecs.into_iter().filter(|c| c.mime_type.eq_ignore_ascii_case(CODEC)).collect();
    assert!(!codecs.is_empty(), "No requested encoder");
    let channel = tx.add_transceiver(track.into(), send_only()).unwrap();
    channel.sender().set_video_encoder_backend(VideoEncoderBackend::Software);
    channel.set_codec_preferences(codecs).unwrap();
    let with_audio = audio.is_some();
    if let Some(track) = audio {
        let opus: Vec<_> = factory.get_rtp_sender_capabilities(MediaType::Audio)
            .codecs.into_iter().filter(|c| c.mime_type.eq_ignore_ascii_case("audio/opus")).collect();
        assert!(!opus.is_empty(), "no Opus codec");
        tx.add_transceiver(track.into(), send_only()).unwrap().set_codec_preferences(opus).unwrap();
    }

    // Exchange descriptions and host candidates directly in memory.
    let offer = tx.create_offer(OfferOptions::default()).await.unwrap();
    tx.set_local_description(offer.clone()).await.unwrap();
    rx.set_remote_description(offer).await.unwrap();
    let answer = rx.create_answer(AnswerOptions::default()).await.unwrap();
    rx.set_local_description(answer.clone()).await.unwrap();
    tx.set_remote_description(answer).await.unwrap();
    for candidate in gather(&tx, local).await {
        rx.add_ice_candidate(candidate).await.unwrap();
    }
    for candidate in gather(&rx, remote).await {
        tx.add_ice_candidate(candidate).await.unwrap();
    }
    timeout(Duration::from_secs(4), async {
        while tx.connection_state() != PeerConnectionState::Connected ||
              rx.connection_state() != PeerConnectionState::Connected {
            sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("local peers did not connect");

    let receivers = rx.receivers();
    assert_eq!(receivers.len(), 1 + usize::from(with_audio));
    let mut video = None;
    let mut audio = None;
    for receiver in receivers {
        match receiver.track().unwrap() {
            MediaStreamTrack::Video(v) => video = Some(v),
            MediaStreamTrack::Audio(a) => audio = Some(a),
        }
    }
    assert_eq!(audio.is_some(), with_audio);
    (Pair { tx, rx, sink: NativeVideoStream::new(video.expect("no incoming video")) }, audio)
}

// Resolve the codec by the active RTP stream's ID. An SDP offer alone
// says nothing about which encoder actually produced the frames.
fn media_path(
    stats: &[RtcStats], codec_id: &str, transport_id: &str, mime: &str, clock: u32,
) -> (u32, String) {
    let codec = stats.iter().find_map(|s| match s {
        RtcStats::Codec(c) if c.rtc.id == codec_id => Some(&c.codec),
        _ => None,
    }).expect("missing active codec");
    assert!(codec.mime_type.eq_ignore_ascii_case(mime));
    assert_eq!(codec.clock_rate, clock);
    let t = stats.iter().find_map(|s| match s {
        RtcStats::Transport(t) if t.rtc.id == transport_id => Some(&t.transport),
        _ => None,
    }).expect("missing transport");
    assert_eq!(t.dtls_state, Some(DtlsTransportState::Connected));
    assert!(!t.srtp_cipher.is_empty());
    let selected = stats.iter().find_map(|s| match s {
        RtcStats::CandidatePair(p) if p.rtc.id == t.selected_candidate_pair_id => Some(&p.candidate_pair),
        _ => None,
    }).expect("no selected candidate pair");
    assert_eq!(selected.state, Some(IceCandidatePairState::Succeeded));
    let mut addresses = vec![];
    for stat in stats {
        let c = match stat {
            RtcStats::LocalCandidate(c) if c.rtc.id == selected.local_candidate_id => &c.local_candidate,
            RtcStats::RemoteCandidate(c) if c.rtc.id == selected.remote_candidate_id => &c.remote_candidate,
            _ => continue,
        };
        assert_eq!(c.protocol, "udp");
        assert!(c.address.parse::<IpAddr>().unwrap().is_loopback());
        addresses.push(c.address.clone());
    }
    assert_eq!(addresses.len(), 2);
    println!("selected UDP endpoints={addresses:?}");
    (codec.payload_type, t.srtp_cipher.clone())
}

fn stream_stats<'a>(
    tx: &'a [RtcStats],
    rx: &'a [RtcStats],
    kind: &str,
) -> (&'a OutboundRtpStats, &'a InboundRtpStats) {
    let sent = tx.iter().find_map(|s| match s {
        RtcStats::OutboundRtp(r) if r.stream.kind == kind => Some(r),
        _ => None,
    }).expect("no outgoing RTP stats");
    let got = rx.iter().find_map(|s| match s {
        RtcStats::InboundRtp(r) if r.stream.ssrc == sent.stream.ssrc => Some(r),
        _ => None,
    }).expect("no incoming RTP with the sender's SSRC");
    assert_eq!(got.stream.kind, kind);
    (sent, got)
}

impl Pair {
    async fn verify_rtp(&self, count: u32) {
        // RTP padding can continue after the last decoded frame. The two stats
        // snapshots are not atomic. Require two consecutive matching, unchanged
        // samples, spaced beyond libwebrtc's report cache interval.
        let (tx, rx) = timeout(Duration::from_secs(8), async {
            let mut previous = None;
            loop {
                sleep(Duration::from_millis(180)).await;
                let (tx, rx) = tokio::join!(self.tx.get_stats(), self.rx.get_stats());
                let (tx, rx) = (tx.unwrap(), rx.unwrap());
                let (sent, got) = stream_stats(&tx, &rx, "video");
                assert_eq!(got.received.packets_lost, 0);
                let out = (sent.sent.packets_sent, sent.sent.bytes_sent);
                let input = (got.received.packets_received, got.inbound.bytes_received);
                if out != input {
                    println!("pending RTP (packets,bytes) tx={out:?} rx={input:?}");
                }
                if out == input && previous == Some(out) {
                    break (tx, rx);
                }
                previous = (out == input).then_some(out);
            }
        }).await.expect("RTP counters never settled");
        let (sent, got) = stream_stats(&tx, &rx, "video");
        let (pt, cipher) = media_path(&tx, &sent.stream.codec_id, &sent.stream.transport_id, CODEC, 90_000);
        assert_eq!(media_path(&rx, &got.stream.codec_id, &got.stream.transport_id, CODEC, 90_000), (pt, cipher.clone()));
        let (enc, dec) = (&sent.outbound, &got.inbound);
        assert_eq!(got.stream.kind, "video");
        assert_eq!((enc.frame_width, enc.frame_height), (W, H));
        assert_eq!((dec.frame_width, dec.frame_height), (W, H));
        assert_eq!(enc.encoder_implementation, "OpenH264");
        assert_eq!(dec.decoder_implementation, "FFmpeg");
        assert!(!enc.power_efficient_encoder);
        assert!(enc.frames_encoded >= count && dec.frames_decoded >= count);
        assert!(enc.frames_sent >= count && dec.frames_received >= u64::from(count));
        assert!(enc.key_frames_encoded > 0 && dec.key_frames_decoded > 0);
        assert!(sent.sent.packets_sent >= count as u64 && sent.sent.bytes_sent > 0);
        assert_eq!(got.received.packets_lost, 0);
        assert_eq!(got.received.packets_received, sent.sent.packets_sent);
        assert_eq!(dec.bytes_received, sent.sent.bytes_sent);
        println!("codec={CODEC} payload_type={pt} encoder={} decoder={} srtp={cipher} ssrc={}",
            enc.encoder_implementation, dec.decoder_implementation, sent.stream.ssrc);
        println!("encoded={} decoded={} packets_sent={} packets_received={} payload_bytes={} lost=0",
            enc.frames_encoded, dec.frames_decoded, sent.sent.packets_sent,
            got.received.packets_received, dec.bytes_received);
    }
}

pub async fn run(
    display: &mut Display,
    factory: &PeerConnectionFactory,
    source: NativeVideoSource,
    track: RtcVideoTrack,
) {
    let (mut pair, _) = connect(factory, track, None).await;
    let mut last_us = 0;
    let mut startup = 0;
    let mut matched = 0;
    for (i, (color, expected)) in COLORS.into_iter().cycle().take(6).enumerate() {
        let frame = display.capture(color, expected).await;
        assert!(source.capture_frame(&frame), "dropped source frame");
        loop {
            let received = timeout(Duration::from_secs(2), pair.sink.next()).await
                .expect("no remote frame").expect("remote track ended");
            let output = received.buffer.as_i420().expect("expected decoded I420");
            // LiveKit may send a black keepalive until the first real capture.
            // It cannot satisfy a color check or appear later in the sequence.
            if i == 0 && color_error(output, [8, 128, 128]) <= 12 {
                startup += 1;
                assert!(startup <= 12);
                continue;
            }
            let err = color_error(output, expected);
            assert!(err <= 12, "wrong pixels for {color}, max component error {err}");
            assert!(color_error(output, COLORS[(i + 1) % COLORS.len()].1) > 12,
                    "incorrect reference color accepted");
            assert!(received.timestamp_us > last_us, "stale or reordered decode");
            last_us = received.timestamp_us;
            matched += 1;
            println!("remote={color} max_error={err} timestamp_us={last_us}");
            break;
        }
    }
    pair.verify_rtp(matched).await;
    pair.sink.close();
    pair.tx.close();
    pair.rx.close();
    assert_eq!(pair.tx.connection_state(), PeerConnectionState::Closed);
    assert_eq!(pair.rx.connection_state(), PeerConnectionState::Closed);
    println!("NATIVE_TRANSPORT_PASS captures=6 decoded_matches={matched} startup_black={startup}");
}
