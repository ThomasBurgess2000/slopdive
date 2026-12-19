#!/usr/bin/python3 -IB
"""The actual generated source and codec taps, with no peer, grant or service."""
from pathlib import Path
import runpy
import time

import numpy as np


def require(value):
    if not value:
        raise RuntimeError("Synthetic surface verification failed")


def rejected(source, raw):
    try:
        source.capture("video", raw)
    except RuntimeError:
        return
    raise RuntimeError("Unexpected standby picture accepted")


def main():
    native = runpy.run_path(str(Path(__file__).with_name("linux-rtc.py")))
    media = runpy.run_path(str(Path(__file__).with_name("challenge.py")))
    gst, blank, size = native["Gst"], media["BLANK"], media["BAND"]
    gst.init(None)
    pipe = native["source_pipeline"](96, 97, local_only=True)
    require(pipe.get_by_name("peer") is None)
    reports = []
    source = native["ChallengeSource"](pipe, gst, reports.append)
    require(source.video_frame(-1) == blank and source.band(0) is None)
    rejected(source, b"\xff" + blank[1:])
    require(not source.activate(-1) and not source.activate(True) and source.activate(0))
    untouched = source.band(0)
    require(len(untouched) == size and not source.activate(1))
    click = {"kind": "click", "x": 16, "y": 6}
    change = {"kind": "insert", "text": "LOCAL"}
    require(not source.edit(0, change) and source.edit(0, click))
    focused = source.band(0)
    require(source.edit(0, change) and source.edit(0, {"kind": "key", "name": "ArrowLeft"}))
    band = source.band(0)
    for invalid in [dict(click, x=640), dict(click, y=-1), dict(click, x=True), dict(change, extra=1),
                    dict(change, text="a" * 20), dict(change, text="\n"), {"kind": "key", "name": "Enter"},
                    {"kind": "other"}, None]:
        require(not source.edit(0, invalid) and source.band(0) == band)
    require(not source.edit(1, click) and not source.interrupt(1) and source.band(1) is None)
    require(source.video_frame(-1) == band + blank[size:])
    rejected(source, blank)
    rejected(source, band + b"\xff" + blank[size + 1:])
    # Compare the edited pixels specifically, not just the mean of the band.
    expected = np.frombuffer(band, np.uint8).astype(np.int16)
    changed = np.abs(expected - np.frombuffer(focused, np.uint8)) > 100
    require(changed.sum() > 100)
    sinks = [(kind, pipe.get_by_name(name)) for kind, name in
             (("audio", "voice_check"), ("video", "screen_check"))]
    frames = 0

    def advance(until):
        nonlocal frames
        deadline = time.monotonic() + 10
        while not until():
            require(time.monotonic() < deadline and not pipe.get_bus().pop_filtered(gst.MessageType.ERROR))
            source.pump()
            for kind, sink in sinks:
                while (sample := sink.emit("try-pull-sample", 0)) is not None:
                    buf = sample.get_buffer()
                    raw = buf.extract_dup(0, buf.get_size())
                    source.capture(kind, raw)
                    if kind == "video":
                        observed = np.frombuffer(raw, np.uint8, count=size)
                        require(np.abs(expected - observed)[changed].mean() < 12)
                        frames += 1
            time.sleep(.004)

    try:
        require(pipe.set_state(gst.State.PLAYING) != gst.StateChangeReturn.FAILURE)
        advance(lambda: min(source.standby.values()) >= 3)
        for n in (1, 2):
            require(source.begin(audit=True))
            require(source.video_frame(0)[size:] == source.picture.tobytes()[size:] + media["NEUTRAL"])
            advance(lambda: len(reports) == n)
            proof = reports[-1]
            require(proof["videoFrames"] == 60 and proof["audioSamples"] >= 6 * 48000 and
                    proof["ordered"] and proof["speechMatch"] and proof["visualMatch"] and
                    proof["modalitiesDistinct"] and proof["distinctCodes"] == n * 2)
            require(source.picture is source.voice is source.expected is None)
            standby = source.standby.copy()
            advance(lambda: all(source.standby[k] >= count + 3 for k, count in standby.items()))
            require(source.video_frame(-1) == band + blank[size:])
        print(f"PASS  {frames} decoded editor frames, 120 ordered digit frames, two speech rounds and silent standby")
    finally:
        pipe.set_state(gst.State.NULL)
    require(source.interrupt(0) and source.video_frame(-1) == blank)
    rejected(source, band + blank[size:])
    require(not source.activate(0) and source.activate(1) and source.band(1) == untouched)
    require(not source.edit(0, click) and source.band(0) is None and not source.interrupt(0))

    def press(name, handled):
        before = source.band(1)
        require(source.edit(1, {"kind": "key", "name": name}) is handled)
        require((source.band(1) != before) is handled)

    press("Home", False)  # no focus
    require(source.edit(1, click))
    for key in ("ArrowLeft", "Backspace", "Delete", "End", "Home", "ArrowRight"):
        press(key, False)  # empty editor
    require(source.edit(1, change))
    for key in ("Home", "ArrowRight", "ArrowLeft", "Delete", "End", "Backspace"):
        press(key, True)
    for key in ["Help", "Enter", "Ctrl+Left"] + [f"F{n}" for n in range(1, 21)]:
        press(key, False)
    press("Escape", True)
    press("Escape", False)
    require(not source.edit(0, {"kind": "key", "name": "Home"}))
    print("PASS  Seven editor actions changed pixels, no-op and unsupported keys left the image intact")
    require(source.begin(audit=False) and source.interrupt(1))
    require(source.video_frame(100) == source.picture.tobytes() + media["NEUTRAL"])
    require(source.activate(2))
    source.stop()
    source.stop()
    require(source.video_frame(100) == blank and source.voice is source.pair is source.band(2) is None)
    require(not source.edit(2, click) and not source.activate(3) and not source.begin(audit=False))
    print("PASS  Invalid edits, strict standby, stale generations, interruption during a round and terminal Stop")


if __name__ == "__main__":
    main()
