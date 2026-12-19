//! Generated audio and captured video on the same isolated pair of WebRTC peers.
mod playback;
use super::*;
use libwebrtc::{
    audio_source::native::NativeAudioSource, audio_stream::native::NativeAudioStream,
};
use std::{cell::{Cell, RefCell}, f64::consts::TAU, time::Instant};
use tokio::time::{interval, MissedTickBehavior};

const RATE: u32 = 48_000;
const BLOCK: u32 = RATE / 100;
const TONES: [u32; 3] = [500, 1100, 1700];
const MARKS: usize = 6;

fn tone(hz: u32) -> AudioFrame<'static> {
    let mut block = AudioFrame::new(RATE, 1, BLOCK);
    for (n, value) in block.data.to_mut().iter_mut().enumerate() {
        *value = (10000.0 * (TAU * n as f64 * hz as f64 / RATE as f64).sin()) as i16;
    }
    block
}

// Quadrature projection on complete cycles in a 10 ms block. Reject weak or
// ambiguous mixtures at the boundaries rather than labeling them by loudness.
fn identify(frame: &AudioFrame) -> Option<usize> {
    assert_eq!((frame.sample_rate, frame.num_channels, frame.samples_per_channel), (RATE, 1, BLOCK));
    assert_eq!(frame.data.len(), BLOCK as usize);
    let amplitudes = TONES.map(|hz| {
        let (mut re, mut im) = (0., 0.);
        for (n, &sample) in frame.data.iter().enumerate() {
            let (s, c) = (TAU * hz as f64 * n as f64 / RATE as f64).sin_cos();
            re += sample as f64 * c;
            im += sample as f64 * s;
        }
        2.0 * re.hypot(im) / BLOCK as f64
    });
    (0..TONES.len()).find(|&i| amplitudes[i] > 1000.0 &&
        (0..TONES.len()).all(|j| j == i || amplitudes[i] > 3.0 * amplitudes[j]))
}

fn counts(stats: &[RtcStats]) -> Vec<(String, u32, u64, u64, u32)> {
    let mut streams: Vec<_> = stats.iter().filter_map(|s| match s {
        RtcStats::InboundRtp(r) => {
            assert_eq!(r.received.packets_lost, 0);
            assert!(r.received.packets_received > 0 && r.inbound.bytes_received > 0);
            Some((r.stream.kind.clone(), r.stream.ssrc, r.received.packets_received,
                  r.inbound.bytes_received, r.inbound.frames_decoded))
        }
        _ => None,
    }).collect();
    streams.sort();
    assert_eq!(streams.len(), 2, "receiver must retain both stream reports");
    streams
}

async fn check_stats(tx: &PeerConnection, rx: &PeerConnection) {
    let (tx, rx) = tokio::join!(tx.get_stats(), rx.get_stats());
    let (tx, rx) = (tx.unwrap(), rx.unwrap());
    let (audio, heard) = stream_stats(&tx, &rx, "audio");
    let (video, seen) = stream_stats(&tx, &rx, "video");
    assert_ne!(audio.stream.ssrc, video.stream.ssrc);
    assert_eq!(audio.stream.transport_id, video.stream.transport_id);
    assert_eq!(heard.stream.transport_id, seen.stream.transport_id);
    for (kind, mime, clock) in [("audio", "audio/opus", RATE), ("video", CODEC, 90_000)] {
        let (s, r) = stream_stats(&tx, &rx, kind);
        let route = media_path(&tx, &s.stream.codec_id, &s.stream.transport_id, mime, clock);
        assert_eq!(route, media_path(&rx, &r.stream.codec_id, &r.stream.transport_id, mime, clock));
        let min_packets = if kind == "audio" { 80 } else { MARKS as u64 };
        assert!(s.sent.packets_sent >= min_packets && r.received.packets_received >= min_packets);
        assert!(s.sent.bytes_sent > 0 && r.inbound.bytes_received > 0);
        assert_eq!(r.received.packets_lost, 0);
        println!("{mime} pt={} srtp={} ssrc={} sent={} received={} bytes_in={} lost=0",
            route.0, route.1, s.stream.ssrc, s.sent.packets_sent,
            r.received.packets_received, r.inbound.bytes_received);
        if kind == "audio" {
            let samples = r.inbound.total_samples_received;
            let concealed = r.inbound.concealed_samples;
            println!("audio samples={samples} concealed={concealed}");
            assert!(samples >= u64::from(RATE) * 2 && concealed < samples / 10);
        } else {
            assert_eq!(s.outbound.encoder_implementation, "OpenH264");
            assert_eq!(r.inbound.decoder_implementation, "FFmpeg");
            assert!(s.outbound.frames_encoded >= MARKS as u32 && r.inbound.frames_decoded >= MARKS as u32);
            println!("video OpenH264/FFmpeg encoded={} decoded={}",
                     s.outbound.frames_encoded, r.inbound.frames_decoded);
        }
    }
}

struct Block {
    us: i64,
    note: Option<usize>,
    nonzero: bool,
}

fn measure(frame: &AudioFrame, us: i64) -> Block {
    Block { us, note: identify(frame), nonzero: frame.data.iter().any(|&sample| sample != 0) }
}

// Both observations use the same monotonic process clock. PCM has no sender
// timestamp here. Compare tone arrivals to video arrivals, correcting for
// measured source injection skew. This measures decoded sink delivery.
fn timing(sent: &[i64], submitted: &[Option<i64>], video: &[i64], audio: &[Block], stop: i64) {
    assert_eq!(video.len(), MARKS);
    let mut offsets = Vec::new();
    assert_eq!(sent.len(), MARKS);
    for i in 0..MARKS {
        let entered = submitted[i].expect("no audio submitted");
        let until = sent.get(i + 1).copied().unwrap_or(stop);
        let note = i % TONES.len();
        let window: Vec<_> = audio.iter().filter(|b| b.us >= entered && b.us < until).collect();
        let hits = window.iter().filter(|b| b.note == Some(note)).count();
        let heard = window.windows(3).find(|w| w.iter().all(|b| b.note == Some(note)))
            .expect("missing consecutive decoded tone blocks")[0].us;
        assert!(hits >= 10 && hits * 2 > window.len(), "expected tone did not dominate the window");
        let injection = entered - sent[i];
        let delta = heard - video[i];
        let offset = delta - injection;
        println!("marker={i} hz={} blocks={hits} input_skew_us={injection} video_us={} audio_us={} offset_us={offset}",
            TONES[note], video[i] - sent[i], heard - entered);
        assert!((0..=40_000).contains(&injection), "sources not paired");
        assert!(video[i] >= sent[i] && video[i] < until, "stale or late video");
        assert!(offset.abs() <= 150_000, "decoded A/V timing out of bounds");
        offsets.push(offset);
    }
    println!("audio_minus_video_us min={} max={}", offsets.iter().min().unwrap(), offsets.iter().max().unwrap());
}

fn check_drain(audio: &[Block], stop: i64, post_blocks: usize) {
    // The synthetic ADM continues delivering 10 ms blocks, including a
    // decaying tail after RTP ends. Require digital zero after that tail.
    let last = audio.iter().rev().find(|b| b.note.is_some()).unwrap();
    let residual = audio.iter().rev().find(|b| b.nonzero).unwrap();
    let quiet = audio.iter().filter(|b| b.us >= stop + 800_000).count();
    println!("after close: submitted_blocks={post_blocks} last_tone_us={} last_nonzero_us={} quiet_blocks={quiet}",
             last.us - stop, residual.us - stop);
    assert!(post_blocks >= 100 && quiet >= 40);
    assert!(audio.iter().filter(|b| b.us >= stop).all(|b| b.note != Some(0)),
            "the new post-close tone reached the receiver");
    assert!(last.us >= stop - 50_000 && last.us < stop + 350_000);
    assert!(residual.us < stop + 800_000, "nonzero PCM after drain");
}

pub async fn run(
    display: &mut Display,
    factory: &PeerConnectionFactory,
    video: NativeVideoSource,
    track: RtcVideoTrack,
    mode: &str,
) {
    assert!(!std::path::Path::new("/dev/snd").exists());
    factory.set_adm_recording_enabled(false);
    factory.set_adm_playout_enabled(false);
    assert!(!factory.adm_recording_enabled() && !factory.adm_playout_enabled());
    let output = RefCell::new(playback::Audit::new());
    session(display, factory, video, track, &output, mode).await;
    if mode == "--playback" {
        let video = NativeVideoSource::new(VideoResolution { width: W, height: H }, true);
        let track = factory.create_video_track("fresh-display", video.clone());
        session(display, factory, video, track, &output, "--av").await;
    }
    let pcm = output.into_inner().verify();
    if matches!(mode, "--managed" | "--session") {
        // Only emit success after checking the closed ALSA devices, raw
        // decoder tail and RTP counters. The host supervises our descendants.
        let stat = fs::read_to_string("/proc/self/stat").unwrap();
        let group: u32 = stat.rsplit_once(") ").unwrap().1.split_whitespace().nth(2).unwrap().parse().unwrap();
        println!(r#"{{"native_av":true,"probe_group":{group},"stop_reason":"stop","stream_after_stop":"quiet","output_nonzero_after_stop":{},"active_samples":{},"control_tail_samples":{},"silent_samples":{},"child_pid":{}}}"#,
                 pcm.leaked, pcm.active, pcm.tail, pcm.silent, std::process::id());
    } else if mode == "--playback" {
        println!("NATIVE_PLAYBACK_PASS interrupt=1 fresh_start=1 quit=1");
    } else {
        println!("NATIVE_AV_PASS tones=6 colors=6");
    }
}

// These two barriers precede the generated sequence. The local controller
// tells us when to connect, then releases the first sample after both gates.
fn released(expected: &str) -> bool {
    let mut line = String::new();
    std::io::stdin().read_line(&mut line).unwrap();
    if line.trim_end() == "mute" {
        // No output session exists yet. Revoke startup immediately and
        // require an explicit stop, never a late release or EOF.
        println!(r#"{{"event":"muted"}}"#);
        line.clear();
        std::io::stdin().read_line(&mut line).unwrap();
        assert_eq!(line.trim_end(), "stop");
        return false;
    }
    assert_eq!(line.trim_end(), expected);
    true
}

async fn session(
    display: &mut Display,
    factory: &PeerConnectionFactory,
    video: NativeVideoSource,
    track: RtcVideoTrack,
    output: &RefCell<playback::Audit>,
    mode: &str,
) {
    let gated = mode == "--session";
    if gated {
        println!(r#"{{"event":"ready","fixture":true}}"#);
        if !released("connect") { return; }
    }
    let audio = NativeAudioSource::new(AudioSourceOptions::default(), RATE, 1, 0);
    let generated = factory.create_audio_track("generated-tones", audio.clone());
    let (Pair { tx, rx, mut sink }, remote) = connect(factory, track, Some(generated)).await;
    if gated {
        assert_eq!(tx.connection_state(), PeerConnectionState::Connected);
        assert_eq!(rx.connection_state(), PeerConnectionState::Connected);
        println!(r#"{{"event":"transport-ready","child_pid":{}}}"#, std::process::id());
        if !released("sample") {
            sink.close();
            tx.close();
            rx.close();
            return;
        }
    }
    let mut pcm = NativeAudioStream::new(remote.unwrap(), RATE as i32, 1);
    let token = output.borrow_mut().start();
    let blocks = TONES.map(tone);
    let silence = tone(0);
    let epoch = Instant::now();
    let now = || epoch.elapsed().as_micros() as i64;
    let phase = Cell::new(None);
    let decoded_frames = Cell::new(0usize);
    let decoded_samples = Cell::new(0u32);
    let mut listening = mode == "--managed" || gated;
    let (send, mut input) = tokio::sync::mpsc::unbounded_channel();
    let (requests, mut pending) = tokio::sync::mpsc::unbounded_channel::<String>();
    let muted = Cell::new(false);
    if listening {
        std::thread::spawn(move || {
            for command in std::io::stdin().lines() {
                let Ok(line) = command else { break };
                if send.send(line).is_err() { break; }
            }
        });
    }
    let drive = async {
        let mut start = Vec::new();
        sleep(Duration::from_millis(250)).await;
        for (i, (color, expected)) in COLORS.into_iter().cycle().take(MARKS).enumerate() {
            let frame = display.capture(color, expected).await;
            phase.set(Some(i));
            start.push(now());
            assert!(video.capture_frame(&frame));
            sleep(Duration::from_millis(260)).await;
        }
        check_stats(&tx, &rx).await;
        if mode == "--managed" || gated {
            // Commands are private to our fixture controller. Keep servicing
            // the receiver while waiting for the host's normal stop or quit.
            assert_eq!(decoded_frames.get(), MARKS);
            if gated {
                assert!(!muted.get());
                println!(r#"{{"event":"streaming","new_frames":{},"new_samples":{},"muted":false,"child_pid":{}}}"#,
                         decoded_frames.get(), decoded_samples.get(), std::process::id());
            } else {
                println!(r#"{{"event":"ready","fixture":true}}"#);
            }
            loop {
                let command = timeout(Duration::from_secs(5), pending.recv()).await.ok().flatten();
                match command.as_deref() {
                    Some("stop") => break,
                    Some("sample") => {
                        let (frames, samples) = (decoded_frames.get(), decoded_samples.get());
                        let frame = display.capture(COLORS[0].0, COLORS[0].1).await;
                        assert!(video.capture_frame(&frame));
                        timeout(Duration::from_secs(1), async {
                            while decoded_frames.get() == frames || decoded_samples.get() == samples {
                                sleep(Duration::from_millis(2)).await;
                            }
                        }).await.expect("no fresh media at disposal");
                        println!(r#"{{"event":"streaming","new_frames":{},"new_samples":{},"muted":{},"child_pid":{}}}"#,
                                 decoded_frames.get() - frames, decoded_samples.get() - samples,
                                 muted.get(), std::process::id());
                    }
                    _ => {
                        output.borrow_mut().stop(token);
                        panic!("host input closed, invalid, or timed out");
                    }
                }
            }
        } else if mode == "--playback" {
            output.borrow_mut().stop(token);
            // Keep transport streaming after an interruption to exercise
            // mute independently from sender teardown.
            sleep(Duration::from_millis(150)).await;
        }
        output.borrow_mut().stop(token);
        let total = decoded_frames.get();
        let stop = now();
        // Close only the sender and leave both receiving sinks subscribed.
        // Switch to a different tone and keep capturing after closure.
        tx.close();
        assert_eq!(tx.connection_state(), PeerConnectionState::Closed);
        phase.set(Some(MARKS));
        sleep(Duration::from_millis(350)).await;
        let first = counts(&rx.get_stats().await.unwrap());
        let observed = now();
        for (color, expected) in COLORS {
            let frame = display.capture(color, expected).await;
            assert!(!video.capture_frame(&frame), "sender still forwarding video");
            sleep(Duration::from_millis(110)).await;
        }
        sleep(Duration::from_millis(450)).await;
        let last = counts(&rx.get_stats().await.unwrap());
        assert!(now() - observed >= 1_000_000);
        assert_eq!(first, last, "RTP still arriving after sender close");
        println!("closed sender: counters={last:?} stable_us={}", now() - observed);
        (start, stop, total)
    };
    tokio::pin!(drive);
    let mut tick = interval(Duration::from_millis(10));
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut submitted = [None; MARKS + 1];
    let mut audio_out = Vec::new();
    let mut video_out = Vec::new();
    let mut pts = 0;
    let mut post_blocks = 0;
    let (start, stop, total) = loop {
        tokio::select! {
            // Check the controller before the next PCM write, including
            // while the test is still establishing its first A/V markers.
            biased;
            command = input.recv(), if listening => {
                match command.as_deref() {
                    Some("mute" | "stop") => {
                        if !muted.get() {
                            output.borrow_mut().stop(token);
                            muted.set(true);
                            println!(r#"{{"event":"muted"}}"#);
                        }
                        if command.as_deref() == Some("stop") {
                            listening = false;
                            requests.send("stop".into()).unwrap();
                        }
                    }
                    Some("sample") if muted.get() || gated => requests.send("sample".into()).unwrap(),
                    _ => {
                        output.borrow_mut().stop(token);
                        panic!("host input closed or invalid");
                    }
                }
            }
            result = &mut drive => break result,
            _ = tick.tick() => {
                let block = match phase.get() {
                    None => &silence,
                    Some(i) => {
                        if i == MARKS { post_blocks += 1; }
                        submitted[i].get_or_insert_with(now);
                        &blocks[i % blocks.len()]
                    }
                };
                audio.capture_frame(block).await.unwrap();
            }
            Some(frame) = pcm.next() => {
                let block = measure(&frame, now());
                if block.note.is_some() {
                    decoded_samples.set(decoded_samples.get() + BLOCK);
                }
                audio_out.push(block);
                output.borrow_mut().render(token, frame.data.as_ref());
            }
            Some(frame) = sink.next() => {
                let t = now();
                let decoded = frame.buffer.as_i420().unwrap();
                if video_out.is_empty() && color_error(decoded, [8, 128, 128]) <= 12 {
                    continue;
                }
                assert!(frame.timestamp_us > pts);
                pts = frame.timestamp_us;
                let (color, expected) = COLORS[video_out.len() % COLORS.len()];
                let error = color_error(decoded, expected);
                println!("received video {color} us={t} error={error}");
                assert!(error <= 12);
                video_out.push(t);
                decoded_frames.set(video_out.len());
            }
        }
    };
    assert_eq!(total, video_out.len());
    assert!(total == MARKS || ((mode == "--managed" || gated) && total == MARKS + 1));
    timing(&start, &submitted, &video_out[..MARKS], &audio_out, stop);
    check_drain(&audio_out, stop, post_blocks);
    sink.close();
    pcm.close();
    rx.close();
    assert_eq!(rx.connection_state(), PeerConnectionState::Closed);
}
