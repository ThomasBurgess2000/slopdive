#!/usr/bin/python3 -IB
"""Verify the private image and explicitly selected PCM path without a peer.

The separate sealed Calculator test exercises actual window pixels.
This check stresses clip timing and cancellation using generated patterns.
Never accept a file name, audio recording, desktop ID or session signal.
"""
from pathlib import Path
from queue import SimpleQueue
import os
import runpy
import struct
import sys
import time

import numpy as np


def require(ok):
    if not ok:
        raise RuntimeError("Private media check failed")


def chirp(samples, start, end):
    # Locally generated, non-verbal and intentionally unrelated to UI activity.
    t = np.arange(samples) / 48000
    return (7000 * np.sin(2 * np.pi * t * (start + (end - start) * t / (2 * t[-1])))).astype("<i2").tobytes()


def check_audio(raw, expected):
    ref = np.frombuffer(expected, "<i2").astype(np.float64)[::4]
    pcm = np.frombuffer(raw, "<i2").astype(np.float64)[::4]
    n = 1 << (len(ref) + len(pcm) - 1).bit_length()
    corr = np.fft.irfft(np.fft.rfft(pcm, n) * np.fft.rfft(ref[::-1], n), n)
    offset = int(corr[len(ref) - 1:len(pcm)].argmax())
    require(2000 < offset < 6300)
    observed = pcm[offset:offset + len(ref)]
    for a, b in zip(np.array_split(ref, 8), np.array_split(observed, 8)):
        require(np.dot(a, b) > .9 * np.linalg.norm(a) * np.linalg.norm(b))
    require(np.abs(pcm[:offset - 1200]).max() <= 32)
    require(np.abs(pcm[offset + len(ref) + 6000:]).max() <= 32)


def verify_stream(native, first_image, second_image):
    # Exercise just the real inherited-pipe reader, bounded source and
    # shared codecs. There is no session, permission or device in this check.
    gst = native["Gst"]
    pipe = native["source_pipeline"](96, 97, local_only=True)
    require(pipe.get_by_name("peer") is None)
    source = native["ChallengeSource"](pipe, gst, None)
    audio, video = (pipe.get_by_name(name) for name in ("voice_check", "screen_check"))
    reader = native["PCMReader"]()
    rx, tx = os.pipe()
    tone = chirp(480 * 160, 350, 850)
    samples = bytearray()
    frames = [0, 0]
    expected = [np.frombuffer(v, np.uint8).astype(np.int16) for v in (first_image, second_image)]
    # Observe the actual depayloaded units independently of the action
    # reference reporter. Each held plane retains its acquisition clock.
    stamps, reports = [], []
    timing = pipe.calculator_timing
    def inspect(pad, info):
        buf = info.get_buffer()
        stamps.append(native["picture_stamp"](buf.extract_dup(0, buf.get_size())))
        return native["observe_access_unit"](pad, info,
            lambda pts, ms: reports.append(ms) if ms is not None else None, timing)
    pipe.get_by_name("screen_h264").get_static_pad("src").add_probe(gst.PadProbeType.BUFFER, inspect)

    def send(pcm, split=False):
        data = struct.pack(">Q", time.monotonic_ns()) + pcm
        require(len(data) == 968)
        if split:
            require(os.write(tx, data[:111]) == 111)
            require(reader.read(rx, source) is None and reader.used == 111)
            data = data[111:]
        require(os.write(tx, data) == len(data))
        accepted = reader.read(rx, source)
        require(not any(reader.record) and reader.used == 0)
        return accepted

    try:
        block = tone[:960]
        require(not send(block) and source.start_stream() and not source.start_stream())
        require(not source.begin(audit=False, voice=True) and not source.activate(0))
        late = struct.pack(">Q", time.monotonic_ns() - 100_000_000) + block
        require(os.write(tx, late)==len(late) and reader.read(rx, source) is False)
        require(reader.late and not reader.used and not any(reader.record))
        require(not any(source._stream.next_block()))
        print("PASS expired complete audio block skipped without replay or session loss")
        require(source.calculator_frame(first_image, lambda: None, captured_ns=time.monotonic_ns()))
        require(not source.begin_clip(tone, lambda: None))
        partial = native["PCMReader"]()
        require(os.write(tx, block[:19]) == 19 and partial.read(rx, source) is None)
        require(send(block, True) and not reader.late and all(send(block) for _ in range(3)))
        require(not send(block))
        require(source.stream_full() and not audio.get_property("enable-last-sample"))
        queued = [pcm for _, pcm in source._stream._pending]
        time.sleep(.075)
        try:
            partial.check_age()
        except RuntimeError:
            require(not any(partial.record) and not partial.used)
        else:
            raise RuntimeError("Expired partial stream was retained")
        require(not any(source._stream.next_block()) and all(not any(pcm) for pcm in queued))
        require(not source.stream_block(bytearray(959), time.monotonic_ns()))
        require(not source.stream_block(bytearray(960), time.monotonic_ns() - 100_000_000))
        require(pipe.set_state(gst.State.PLAYING) != gst.StateChangeReturn.FAILURE)
        scheduled = 30
        changed = stopped = False
        deadline = time.monotonic() + 7
        while source.tick < 305:
            require(time.monotonic() < deadline and not pipe.get_bus().pop_filtered(gst.MessageType.ERROR))
            if source.tick >= 30 and not stopped:
                while scheduled < min(source.tick + 3, 190):
                    i = (scheduled - 30) * 960
                    require(send(tone[i:i+960], scheduled % 7 == 0))
                    scheduled += 1
            if source.tick >= 95 and not changed:
                require(source.calculator_frame(second_image, lambda: None, captured_ns=time.monotonic_ns()))
                changed = True
            if source.tick >= 201 and not stopped:
                require(not source._stream._pending and not any(source._stream.next_block()))
                require(send(block))
                last = source._stream._pending[0][1]
                # Revoke between accepting the next picture and its first
                # push. It must never acquire a reference or repeat.
                require(source.calculator_frame(first_image, lambda: require(False),
                                                captured_ns=time.monotonic_ns()))
                require(source.stop_stream() and not source.stop_stream())
                require(pipe.get_by_name("voice_gate").get_property("drop"))
                require(pipe.get_by_name("screen_gate").get_property("drop"))
                require(source._calculator is None and source._capture is None and source._frame_pushed is None)
                require(not source.calculator_frame(second_image, lambda: require(False)))
                require(not any(last) and not send(block) and not source.start_stream())
                require(not source.begin_clip(tone, lambda: None) and not source.begin(audit=False))
                stopped = True
            source.pump()
            for sink in (audio, video):
                while (sample := sink.emit("try-pull-sample", 0)) is not None:
                    buf = sample.get_buffer()
                    if sink == audio:
                        samples.extend(buf.extract_dup(0, buf.get_size()))
                    else:
                        plane = np.frombuffer(buf.extract_dup(0, 640 * 360), np.uint8)
                        for j, ref in enumerate(expected):
                            if np.abs(plane - ref).mean() < 5:
                                frames[j] += 1
            time.sleep(.002)
        require(scheduled == 190 and changed and stopped and min(frames) >= 8)
        stamped = [s for s in stamps if s is not None]
        require(len(stamped) == sum(frames) and len(set(stamped)) == 2 and stamped == sorted(stamped))
        require(stamped.count(stamped[0]) == frames[0] and stamped.count(stamped[-1]) == frames[1])
        require(timing.confirmed == timing.written == len(reports) == 2 and reports[0] < reports[1])
        require(timing.repeated == timing.repeated_confirmed == sum(frames) - 2)
        print(f"PASS  {len(stamped)} timed pictures from two acquisitions, two single-use references")
        check_audio(samples, tone)
        print("PASS  160 generated binary PCM blocks through Opus with two private images and silent boundaries")
        print("PASS  Fragmented reads, four-block limit, expiry, underflow, interruption and no source mixing")
    finally:
        source.stop()
        reader.clear()
        samples[:] = bytes(len(samples))
        os.close(rx)
        os.close(tx)
        pipe.set_state(gst.State.NULL)


def verify(launcher, opened, *, calculator=False):
    native = runpy.run_path(str(Path(__file__).with_name("linux-rtc.py")))
    gst = native["Gst"]
    gst.init(None)
    pipe = native["source_pipeline"](96, 97, local_only=True)
    require(pipe.get_by_name("peer") is None)
    source = native["ChallengeSource"](pipe, gst, None)
    captures = {}
    if calculator:
        # Acquire the two generated planes in the same private process,
        # before either audio signal exists. No microphone or recording.
        import threading
        sys.path.insert(0, "/kit/skydive-linux")
        from guard import require_fixture
        require_fixture(calculator=True)
        fixture = runpy.run_path("/kit/skydive-linux/calculator-surface.py")
        owner = fixture["CalculatorSurface"](threading.Event())
        try:
            before = time.monotonic_ns()
            initial = owner.frame()
            captures[1] = initial.captured_ns
            require(before <= captures[1] <= time.monotonic_ns())
            require(not initial.open and set(initial.buttons) == {"launch"})
            require(owner.press(initial, "launch"))
            before = time.monotonic_ns()
            current = owner.frame()
            captures[3] = current.captured_ns
            require(before <= captures[3] <= time.monotonic_ns())
            require(current.open and set(current.buttons) == set("0123456789*="))
            launcher, opened = initial.pixels, current.pixels
            require(launcher != opened and captures[1] < captures[3])
        finally:
            owner.close()
    capture_ms, refs = native["capture_ms"], native["FrameReferences"]
    # Invalid, stale and absent acquisition times cannot mint a reference.
    before = time.monotonic_ns()
    for invalid in (before, 0, -1, True, "1", time.monotonic_ns() + 60_000_000_000):
        invalid_clock = native["CalculatorTiming"]()
        try:
            invalid_clock.acquire(1, invalid)
        except RuntimeError:
            require(invalid_clock.written == invalid_clock.confirmed == 0)
        else:
            raise RuntimeError("Invalid capture time accepted")
    retired_clock = native["CalculatorTiming"]()
    retired_clock.acquire(1, None)
    retired_clock.submit(0, 1)
    retired_clock.stop()
    require(not retired_clock.confirm(0, None, b"") and retired_clock.written == 0)
    epoch = 2_208_988_800
    for seconds in (epoch, 0xffffffff, 1 << 32, (1 << 32) + 6):
        for fraction in (1, 1 << 31, 0xffffffff):
            stamp = ((seconds & 0xffffffff) << 32) | fraction
            require(capture_ms(stamp, seconds - epoch) == seconds * 1000 + (fraction * 1000 >> 32))
    require(capture_ms(0, 0) is None and capture_ms(None, 0) is None)
    require(capture_ms(1 << 64, 0) is None and capture_ms(-1, 0) is None)
    # Only local clock arithmetic. No encoded stamp or peer is fabricated.
    observations = []
    clock = refs(lambda g, ms: observations.append((g, ms)))
    clock.submitted(100, 1)
    clock.submitted(200, 2)
    clock.submitted(150, 1)
    for pts in (100, 150, 201):
        clock.observe(pts, epoch * 1000)
    require(not observations and clock.generation == 2)
    clock.observe(200, epoch * 1000)
    clock.observe(200, epoch * 1000)
    clock.stop()
    clock.submitted(300, 3)
    clock.observe(300, epoch * 1000 + 100)
    require(observations == [(2, epoch * 1000)])
    for malformed in (b"", bytes(1024), bytes([0, 0, 1, 6, 128]), bytes([0, 0, 1, 6]) + bytes(900)):
        require(native["picture_stamp"](malformed) is None)
    units, reports = SimpleQueue(), []
    tracker = refs(lambda g, ms: reports.append((g, ms)))
    pipe.get_by_name("screen_h264").get_static_pad("src").add_probe(gst.PadProbeType.BUFFER,
        lambda pad, info: native["observe_access_unit"](pad, info, lambda pts, ms: units.put((pts, ms)),
                                                      pipe.calculator_timing))
    audio, screen = (pipe.get_by_name(name) for name in ("voice_check", "screen_check"))
    first, second = chirp(91201, 270, 880), chirp(144017, 1040, 330)
    pushed, ended = [], []
    heard, seen = bytearray(), []
    target = probe = None

    def done():
        ended.append(source.tick)

    def shown():
        pushed.append(source.tick)

    def advance(condition):
        deadline = time.monotonic() + 10
        while not condition():
            require(time.monotonic() < deadline and not pipe.get_bus().pop_filtered(gst.MessageType.ERROR))
            source.pump()
            while not units.empty():
                tracker.observe(*units.get())
            for sink in (audio, screen):
                while (sample := sink.emit("try-pull-sample", 0)) is not None:
                    buf = sample.get_buffer()
                    if probe is not None:
                        probe.add("audio" if sink == audio else "video", buf.extract_dup(0, buf.get_size()))
                    elif sink == audio:
                        heard.extend(buf.extract_dup(0, buf.get_size()))
                    elif target is not None:
                        plane = np.frombuffer(buf.extract_dup(0, len(target)), np.uint8)
                        error = np.abs(plane.astype(np.int16) - np.frombuffer(target, np.uint8))
                        seen.append(error.mean() < 5 and np.percentile(error, 99) < 24)
            time.sleep(.004)

    def image(raw):
        nonlocal target
        target = raw
        count = len(pushed)
        seen.clear()
        require(source.calculator_frame(raw, shown, capture=tracker.submitted, captured_ns=captures.get(count + 1)))
        require(not source.calculator_frame(raw, shown))
        require(not source.begin_clip(second, done))
        advance(lambda: len(pushed) == count + 1 and len(seen) >= 3)
        require(all(seen[-2:]) and source.video_frame(-1)[:len(raw)] == raw)

    def clip(raw):
        count = len(ended)
        heard.clear()
        seen.clear()
        require(source.begin_clip(raw, done))
        require(not source.begin_clip(raw, done))
        require(not source.begin(audit=False, voice=True))
        require(not source.activate(0))
        reference = source.voice
        advance(lambda: len(ended) == count + 1)
        require(not any(reference) and source.voice is None and source.start is None)
        require(len(seen) >= len(raw) // 9600 and all(seen))
        check_audio(heard, raw)
        print(f"PASS  Generated clip {count + 1}, eight audio sections, quiet boundaries and {len(seen)} matching frames")

    try:
        require(pipe.set_state(gst.State.PLAYING) != gst.StateChangeReturn.FAILURE)
        require(not source.begin_clip(first, done))
        if not calculator:
            # One continuous source. Recover both values from decoded
            # media with no private answer lookup or application signals.
            media = runpy.run_path(str(Path(__file__).with_name("challenge.py")))
            events = []
            require(source.begin(audit=False, voice=True, spoken=lambda: events.append("spoken"),
                                 finished=lambda g: events.append(g)))
            generation = source.voice_generation
            require(not source.continue_to_calculator(generation))
            require(not source.calculator_frame(launcher, shown))
            probe = media["DecodedCheck"](media["compact_words"](source.words), source.ticks,
                media["VOICE_LEAD"] + len(source.instruction) // len(media["SILENT"]) + media["VOICE_GAP"],
                source.instruction)
            advance(lambda: events and source.tick >= source.reply_after + 35)
            require(events == ["spoken"] and probe.heard_task())
            spoken = probe.heard()
            require(len(spoken) == 4 and len(probe.video) > 1 and len(set(probe.video)) == 1)
            digits = "".join(map(str, probe.video[0] + spoken))
            require(len(digits) == 8 and source.compare(digits) and not source.compare(digits))
            del digits, spoken
            require(not source.continue_to_calculator(generation))
            require(not source.calculator_frame(launcher, shown))
            advance(lambda: len(events) == 2)
            require(events == ["spoken", generation] and len(probe.video) == source.ticks // 10)
            probe.audio[:] = bytes(len(probe.audio))
            probe = None
            require(not source.calculator_frame(launcher, shown))
            for wrong in (None, True, 0, generation + 1):
                require(not source.continue_to_calculator(wrong))
            require(source.continue_to_calculator(generation))
            require(not source.continue_to_calculator(generation))
            require(not source.used and source.key is source.pair is source.expected is source.voice is None)
            require(not source.start_stream() and not source.begin(audit=False))
            require(not source.begin(audit=False, voice=True) and not source.activate(1))
            print("PASS  Decoded spoken and visual pair, one-use comparison, round end and one-way source transition")
        for invalid in (b"", launcher[:-1], bytes(len(launcher))):
            require(not source.calculator_frame(invalid, shown))
        image(launcher)
        for invalid in (b"", b"x", b"RIFF", bytes(7 * 96000 + 2)):
            require(not source.begin_clip(invalid, done))
        clip(first)
        require(not source.begin_clip(second, done))
        image(launcher)
        require(not source.begin_clip(second, done))
        image(opened)
        clip(second)
        require(tracker.paired >= 80)
        timing = pipe.calculator_timing
        if calculator:
            require(timing.written == timing.confirmed == len(reports) == 2)
            require(timing.repeated == timing.repeated_confirmed and timing.repeated >= 75)
            require([r[0] for r in reports] == [1, 3])
            difference = (captures[3] - captures[1]) // 1_000_000
            require(abs(reports[1][1] - reports[0][1] - difference) <= 2)
            print(f"PASS  Private launcher and Calculator, two capture references and {timing.repeated} held frames")
        else:
            require(not reports and timing.written == timing.confirmed == 0)
            print(f"PASS  {tracker.paired} exact local running-time pairs, no verified native picture references")
        tracker.stop()
        require(not tracker.pending)
        require(not source.begin_clip(first, done))
        require(len(ended) == 2 and not source.used and source.pair is None)
        source.stop()
        require(not source.calculator_frame(launcher, shown))
        require(not source.begin_clip(first, done))
        require(source.video_frame(0)[:len(launcher)] == bytes([26]) * len(launcher))
        print("PASS  No overlap, timer-only release, third clip, challenge mixing or post-Stop access")
    finally:
        source.stop()
        pipe.set_state(gst.State.NULL)

    # Real mid-playback cancellation, without creating a product session.
    pipe = native["source_pipeline"](96, 97, local_only=True)
    source = native["ChallengeSource"](pipe, gst, None)
    audio, screen = (pipe.get_by_name(name) for name in ("voice_check", "screen_check"))
    try:
        require(pipe.set_state(gst.State.PLAYING) != gst.StateChangeReturn.FAILURE)
        image(launcher)
        heard.clear()
        require(source.begin_clip(second, done))
        reference = source.voice
        advance(lambda: len(heard) > 96000)
        require(np.abs(np.frombuffer(heard, "<i2")).max() > 1000)
        source.stop()
        require(not any(reference) and source.voice is None and source._clip_ended is None)
        require(len(ended) == 2 and not source.begin_clip(first, done))
        print("PASS  Stop during generated speech discarded the remaining PCM and completion")
    finally:
        source.stop()
        pipe.set_state(gst.State.NULL)

    if not calculator:
        verify_stream(native, launcher, opened)


if __name__ == "__main__":
    require(sys.flags.isolated and not sys.argv[1:])
    a = np.full((360, 640), 26, np.uint8)
    a[110:210, 135:470] = 192
    b = a.copy()
    b[100:310:4, 210:430] = 228
    verify(a.tobytes(), b.tobytes(), calculator=Path(__file__).parent == Path("/kit/skydive-linux/connection"))
