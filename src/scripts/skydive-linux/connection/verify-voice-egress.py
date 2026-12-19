#!/usr/bin/python3 -IB
"""Recover a generated instruction and all four digits after the final sender valve.
Run in a private offline namespace in the guest. No service, credentials or saved media.
"""
from pathlib import Path
import json
import runpy
import struct
import subprocess
import time


def check(ok, detail):
    if not ok:
        raise RuntimeError(detail)


def check_video(ns, packets, timestamps, challenge, visual):
    # Reassemble the egress RTP stream independently of GStreamer's local
    # decode tap. Start decoding at the challenge, with NO standby pictures.
    frames = {}
    for packet in packets:
        check(packet[0] == 128 and len(packet) > 13, "unexpected RTP header")
        stamp, data = packet[4:8], packet[12:]
        units = frames.setdefault(stamp, [])
        if data[0] & 31 == 28:
            if not data[1] & 128:
                check(units and (units[-1][0] & 31) == (data[1] & 31), "missing FU-A start")
                units[-1].extend(data[2:])
                continue
            data = bytes([(data[0] & 224) | (data[1] & 31)]) + data[2:]
        check(1 <= data[0] & 31 <= 23, "unexpected aggregation")
        units.append(bytearray(data))
    annex = bytearray()
    received = 0
    for units in frames.values():
        kinds = [unit[0] & 31 for unit in units]
        check(9 not in kinds, "unexpected delimiter after timing prefix")
        au = b"".join(b"\0\0\0\1" + unit for unit in units)
        if ns["picture_stamp"](au) is None:
            check(not received, "missing timing during the turn")
            continue
        check(kinds[0] == 6, "timing must lead the coded picture")
        if not received or 5 in kinds:
            check(kinds[:4] == [6, 7, 8, 5] and kinds.count(7) == kinds.count(8) == 1,
                  "missing or duplicated keyframe headers")
        annex.extend(au)
        received += 1
    check(received == timestamps, "timing count differs after egress")
    raw = subprocess.check_output(
        ["/usr/bin/ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "1", "-f", "h264",
         "-i", "pipe:0", "-pix_fmt", "yuv420p", "-threads", "1", "-f", "rawvideo", "pipe:1"],
        input=annex, timeout=8, stderr=subprocess.DEVNULL)
    size = len(challenge["BLANK"])
    check(len(raw) == received * size, "frames lost in independent decoder")
    probe = challenge["DecodedCheck"]([], ticks=received * 10)
    for offset in range(0, len(raw), size):
        probe.add("video", raw[offset:offset + size])
    check(probe.video == [visual] * received, "unexpected pixels before or during reply wait")
    return received


def verify():
    check([line.split(":")[0].strip() for line in Path("/proc/net/dev").read_text().splitlines()[2:]]
          == ["lo"], "isolated network required")
    check(not any(Path(p).exists() for p in ("/run/user", "/dev/snd", "/dev/input", "/home/trial")),
          "private, device-free process required")
    ns = runpy.run_path("linux-rtc.py")
    challenge = runpy.run_path("challenge.py")
    gst = ns["Gst"]
    gst.init(None)
    pipe = ns["source_pipeline"](111, 96, local_only=True)
    check(pipe.get_by_name("peer") is None, "no peer allowed")
    source = ns["ChallengeSource"](pipe, gst, None)
    gate = pipe.get_by_name("sender_active")
    gate.set_property("drop", True)
    wire = []
    video = []
    stereo = []
    timing = pipe.calculator_timing
    observer = ns["Peer"]()
    before_queue = ns["Peer"]()
    pipe.get_by_name("screen_rtp").get_static_pad("sink").add_probe(
        gst.PadProbeType.BUFFER | gst.PadProbeType.BUFFER_LIST, before_queue.video_egress)
    pipe.get_by_name("screen_gate").get_static_pad("src").add_probe(
        gst.PadProbeType.BUFFER | gst.PadProbeType.BUFFER_LIST, observer.video_egress)

    def verify_stereo(pad, info):
        buf = info.get_buffer()
        data = memoryview(buf.extract_dup(0, buf.get_size())).cast("h")
        stereo.append((len(data) == 960 and data[::2] == data[1::2], max(data)))
        return gst.PadProbeReturn.OK

    def verify_timing(pad, info):
        return ns["observe_access_unit"](pad, info, lambda *_: None, timing)

    pipe.get_by_name("direct_audio").get_static_pad("src").add_probe(gst.PadProbeType.BUFFER, verify_stereo)
    pipe.get_by_name("screen_h264").get_static_pad("src").add_probe(gst.PadProbeType.BUFFER, verify_timing)

    def collect(pad, info, audio):
        if info.type & gst.PadProbeType.BUFFER_LIST:
            pending = info.get_buffer_list()
            buffers = [pending.get(i) for i in range(pending.length())]
        else:
            buffers = [info.get_buffer()]
        for buf in buffers:
            if audio:
                wire.append((buf.pts, buf.extract_dup(0, buf.get_size())))
            else:
                video.append(buf.extract_dup(0, buf.get_size()))
        return gst.PadProbeReturn.OK

    for name in ["sender_active", "screen_gate"]:
        pipe.get_by_name(name).get_static_pad("src").add_probe(
            gst.PadProbeType.BUFFER | gst.PadProbeType.BUFFER_LIST, collect, name == "sender_active")
    decode = gst.parse_launch(
        "appsrc name=packets format=time caps=application/x-rtp,media=audio,clock-rate=48000,"
        "encoding-name=OPUS,payload=111 ! rtpopusdepay ! opusdec ! audioconvert ! "
        "audio/x-raw,format=S16LE,channels=1,rate=48000 ! appsink name=samples sync=false async=false")
    try:
        pipe.set_state(gst.State.PLAYING)
        def tick():
            source.pump()
            for name in ("screen_check", "voice_check"):
                while pipe.get_by_name(name).emit("try-pull-sample", 0) is not None:
                    pass
            time.sleep(.004)
        while source.tick < 80:
            tick()
        check(not wire and video, "audio leaked before input or no video")
        check(source.begin(False, voice=True), "voice source refused")
        visual, speech = source.expected
        start = source.start
        expected = challenge["DecodedCheck"](challenge["compact_words"](source.words),
                  source.ticks, len(source.instruction) // 960 + challenge["VOICE_LEAD"] + challenge["VOICE_GAP"],
                  source.instruction)
        gate.set_property("drop", False)
        while source.start is not None:
            tick()
        check(source.expected is source.voice is None and source.waiting_for_reply(), "late reply state")
        while source.tick < start + source.ticks + 130:
            tick()
        gate.set_property("drop", True)
        time.sleep(.05)
        check(source.compare("".join(map(str, visual + speech))) and
              source.picture is None and source.video_frame(-1) == challenge["BLANK"], "image retirement")
        check(len(wire) > 300, "missing audio")
        print("Video packets before/after queue", before_queue.video_packets, observer.video_packets,
              "sequence discontinuities", before_queue.video_gaps, observer.video_gaps)
        check(before_queue.video_packets == observer.video_packets, "video dropped by the local queue")
        check(observer.video_packets == len(video) and observer.video_gaps == 0, "local video packet loss")
        check(observer.largest_video == max(map(len, video)) <= ns["VIDEO_RTP_MTU"] == 1200, "RTP video size")
        check(all(ok for ok, _ in stereo) and max(v for _, v in stereo) > 500, "stereo mix")
        check(timing.generated_written == timing.generated_confirmed == (source.tick - start + 9) // 10,
              "generated timing lost")
        check(observer.first_timed_idr and not observer.video_aud, "invalid first picture")
        frames = check_video(ns, video, timing.generated_confirmed, challenge, visual)
        check(timing.written == timing.confirmed == 0, "test frames leaked into action references")
        levels = []
        for _, data in wire:
            check(data[0] & 16 and data[12:17] == bytes.fromhex("bede000110"), "missing audio level")
            check(bool(data[17] & 128) == (len(data) - 20 > 2), "Opus activity mismatch")
            levels.append(data[17] & 127)
        check(min(levels) < 35 and max(levels) >= 100, "audio-level range")
        sender = pipe.audio_sender
        check(sender.emitted == sender.with_level == len(levels), "missing extension after the valve")
        check(sender.first_sound and timing.first_verified and timing.first_verified < sender.first_sound,
              "the challenge image did not precede the instruction")
        stamps = [struct.unpack_from(">HI", data, 2) for _, data in wire]
        check(all((b[0]-a[0]) % 65536 == 1 for a, b in zip(stamps, stamps[1:])), "RTP sequence gap")
        deltas = [(b[1]-a[1]) % (1<<32) for a, b in zip(stamps, stamps[1:])]
        check(all(v == 960 for v in deltas), "unexpected audio timestamp jump")
        decode.set_state(gst.State.PLAYING)
        packets, samples = decode.get_by_name("packets"), decode.get_by_name("samples")
        for pts, data in wire:
            buf = gst.Buffer.new_wrapped(data)
            buf.pts = pts - wire[0][0]
            check(packets.emit("push-buffer", buf) == gst.FlowReturn.OK, "RTP decode write failed")
        packets.emit("end-of-stream")
        while (sample := samples.emit("try-pull-sample", gst.SECOND)) is not None:
            buf = sample.get_buffer()
            expected.add("audio", buf.extract_dup(0, buf.get_size()))
        result = dict(gstreamer=gst.version_string(), packets=len(wire), packetMs=20,
                      instruction=expected.heard_task(), speech=expected.heard() == speech,
                      stereoBlocks=len(stereo), activityChecked=len(levels), levelRange=[min(levels), max(levels)],
                      localPictureLeadMs=round(1000 * (sender.first_sound - timing.first_verified)),
                      frameTimingVerified=timing.generated_confirmed,
                      independentFrames=frames, replyWaitFrames=frames-source.ticks // 10,
                      videoPackets=len(video), above1200=sum(len(n) > 1200 for n in video), largest=max(map(len, video)))
        print(json.dumps(result), flush=True)
        check(result["instruction"] and result["speech"], "incomplete speech after the valve")
    finally:
        source.stop()
        pipe.set_state(gst.State.NULL)
        decode.set_state(gst.State.NULL)


if __name__ == "__main__":
    verify()
