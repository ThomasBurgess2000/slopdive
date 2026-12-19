#!/usr/bin/python3 -IB
"""Sealed generated-frame experiment. No peer, display or media files.

The only reference is the matched read-only executable. This script is
excluded from the staged application. It cannot select a source or target.
"""
from hashlib import sha256
from pathlib import Path
from queue import SimpleQueue
import runpy
import sys
import time
import uuid

import numpy as np


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def reference():
    # Verify the complete image first. Only the two fixed format constants
    # leave this function. Neither is persisted, logged or supplied by IPC.
    path = Path("/reference/Skydive")
    check(path.is_file() and not path.is_symlink(), "Missing pinned reference")
    data = path.read_bytes()
    check(sha256(data).hexdigest() == "1d88c39b3933e46e785f795099e91bcd0ac0dd39a18489d3a60d681844266493",
          "Unrecognized reference")
    start, label = data[0x1010708:0x101070d], data[0x1010730:0x1010742]
    check(start == bytes([0, 0, 0, 1, 6]) and len(label) == 18 and label[0] == 5 and
          label[1] == 16 + 24 and uuid.UUID(bytes=label[2:]).version == 4 and
          sha256(label).hexdigest() == "ec10302c97317c5d01a4eafa272d630d754061929d2295215a21460d28a57025",
          "Unverified frame type")
    return start, label


def pattern(index):
    # A unique independent visual identity. No timestamp, control, command,
    # personal image or expected application result enters these pixels.
    frame = np.full((360, 640), 26, np.uint8)
    for bit in range(6):
        x = 32 + 96 * bit
        frame[72:280, x:x+64] = 226 if index & (1 << bit) else 60
    frame[300:324, 50:50 + 13 * index] = 180
    return frame.tobytes()


def decoded_index(plane):
    array = np.frombuffer(plane, np.uint8, 640 * 360).reshape(360, 640)
    return sum((1 << bit) for bit in range(6) if array[150, 64 + 96 * bit] > 130)


def run():
    check(sys.flags.isolated and not sys.argv[1:] and Path.cwd() == Path("/tmp"), "Isolated run required")
    names = [s.partition(":")[0].strip() for s in Path("/proc/net/dev").read_text().splitlines()[2:]]
    check(names == ["lo"] and not any(Path(p).exists() for p in
          ("/dev/input", "/dev/snd", "/dev/dri", "/run/user", "/run/dbus", "/tmp/.X11-unix")),
          "Private media namespace required")
    start, label = reference()
    native = runpy.run_path(str(Path(__file__).with_name("linux-rtc.py")))
    gst = native["Gst"]
    gst.init(None)
    pipe = native["source_pipeline"](96, 97, local_only=True)
    check(pipe.get_by_name("peer") is None, "Peer forbidden")
    source = native["ChallengeSource"](pipe, gst, None)
    timing = pipe.calculator_timing
    check(native["_TIMING_FORMAT"] == label, "Common producer format mismatch")
    checked = pipe.get_by_name("screen_check")
    audio = pipe.get_by_name("voice_check")
    observations = SimpleQueue()
    reader = native["observe_access_unit"]
    def observe(pad, info):
        return reader(pad, info, lambda pts, ms: observations.put((pts, ms)), timing)
    pipe.get_by_name("screen_h264").get_static_pad("src").add_probe(gst.PadProbeType.BUFFER, observe)
    reports = []
    ledger = native["FrameReferences"](lambda g, ms: reports.append((g, ms)))
    expected, acquired = {}, {}
    total = 24
    generation = decoded_count = 0

    def capture(pts, g):
        check(g == generation and g in acquired and g not in expected, "Capture identity collision")
        expected[g] = (pts, acquired.pop(g))
        ledger.submitted(pts, g)

    def drain_decoder():
        nonlocal decoded_count
        while not observations.empty():
            pts, ms = observations.get()
            check(ms is not None, "Missing or ambiguous timing block")
            ledger.observe(pts, ms)
        while (sample := checked.emit("try-pull-sample", 0)) is not None:
            buffer = sample.get_buffer()
            pts = sample.get_segment().to_running_time(gst.Format.TIME, buffer.pts)
            frame = buffer.extract_dup(0, 640 * 360)
            g = decoded_index(frame)
            check(g == decoded_count + 1 and g in expected, "Decoded order or identity mismatch")
            check(expected[g][0] == pts, "Decoded running time mismatch")
            delta = np.abs(np.frombuffer(frame, np.uint8).astype(np.int16) - np.frombuffer(pattern(g), np.uint8))
            check(delta.mean() < 4, "Unexpected decoded picture")
            decoded_count += 1
        while audio.emit("try-pull-sample", 0) is not None:
            pass

    def pushed():
        return None

    try:
        check(pipe.set_state(gst.State.PLAYING) != gst.StateChangeReturn.FAILURE, "Unable to start local encoder")
        until = time.monotonic() + 10
        while decoded_count < total or len(reports) < total:
            check(time.monotonic() < until, "Missing decoded image or verified reference")
            check(not pipe.get_bus().pop_filtered(gst.MessageType.ERROR), "Isolated media pipeline failed")
            if generation < total and source.tick >= generation * 10 - 2 and generation not in acquired:
                generation += 1
                pixels = pattern(generation)
                captured = time.monotonic_ns()
                acquired[generation] = time.time_ns() // 1_000_000 + 2_208_988_800_000
                check(source.calculator_frame(pixels, pushed, capture=capture, captured_ns=captured), "Image refused")
            if source.tick < total * 10 - 1:
                source.pump()
            drain_decoder()
            time.sleep(.002)
        check(generation == timing.written == timing.confirmed == decoded_count == ledger.paired ==
              len(reports) == total and not acquired, "Missing or ambiguous observations")
        previous = 0
        for index, (g, ms) in enumerate(reports, 1):
            check(g == index and previous < ms and abs(expected[g][1] - ms) <= 1,
                  "Reordered, stale or mismatched observed capture time")
            previous = ms
        # Delayed observations after retirement and duplicate consumption.
        ledger.observe(*expected[total])
        ledger.submitted(expected[1][0], 1)
        ledger.observe(*expected[1])
        ledger.stop()
        ledger.observe(*expected[total])
        check(len(reports) == total and not ledger.pending, "Retired picture accepted")
        print(f"PASS  {total} generated captures, exact timing blocks, packetized references and matching decoded images")
        print("PASS  Stale, repeated and retired observations refused, no peer or service")
    finally:
        ledger.stop()
        source.stop()
        pipe.set_state(gst.State.NULL)


if __name__ == "__main__":
    run()
