"""One real fixture action, one synthetic takeover, no external communications."""
import json
import os
import secrets
import select
import subprocess
import sys
import time
from pathlib import Path
from statistics import median
from threading import Event, Thread

from guard import require_fixture

require_fixture()

from linux_adapter import DisplayCapture, PointerInterrupt, ActionGuard, fixture_control
from Xlib import X, display
from Xlib.ext import xtest


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def simulate_user_motion():
    require_fixture()
    x = display.Display()
    try:
        # Only the disposable X server. Never inject anything into a real workspace.
        xtest.fake_input(x, X.MotionNotify, x=118, y=104)
        x.sync()
    finally:
        x.close()


def main():
    frames = []

    def on_video(t, buf):
        # One pixel inside the canvas; no images are saved or sent.
        pixel = buf.extract_dup(3 * (640 * 120 + 190), 3)
        rgb = "RGB"[pixel.index(max(pixel))] if max(pixel) > 180 else "-"
        frames.append((t, rgb, buf.pts))

    media = DisplayCapture(on_video)
    arbiter = ActionGuard()
    motion = PointerInterrupt(arbiter.stop)
    title = "Condux test " + secrets.token_hex(8)
    fixture = subprocess.Popen(
        [sys.executable, "-B", str(Path(__file__).with_name("fixture.py")), title],
        stdout=subprocess.PIPE, text=True,
    )

    def wait_for(pred, msg):
        end = time.monotonic() + 3
        while not pred():
            media.check()
            if time.monotonic() > end or fixture.poll() is not None:
                raise RuntimeError(f"{msg} ({len(frames)} frames)")
            time.sleep(.005)

    try:
        control = fixture_control(fixture.pid, title)
        motion.start()
        media.start()
        wait_for(lambda: sum(c == "B" for _, c, _ in frames) >= 10, "No blue frames")
        first = arbiter.arm()
        queued = []
        waiting = Event()

        def second():
            waiting.set()
            queued.append(arbiter.dispatch(first, control))

        worker = Thread(target=second)
        times = {}

        def first_action():
            # The action keeps the dispatch lock while the frame is verified.
            # A second action waits behind it. The stop path takes no such lock.
            times["start"] = time.monotonic()
            check(control(), "Could not activate fixture button")
            worker.start()
            check(waiting.wait(1), "Follow-up did not start")
            wait_for(lambda: frames[-1][1] == "G", "Action not reflected")
            times["green"] = next(t for t, c, _ in frames if c == "G" and t >= times["start"])
            times["inject"] = time.monotonic()
            simulate_user_motion()
            check(arbiter.interrupted.wait(.5), "Virtual user motion not observed")
            check(motion.error is None, "Motion monitor failed")
            times["cancel"] = arbiter.time
            return True

        check(arbiter.dispatch(first, first_action), "First action not dispatched")
        worker.join(timeout=1)
        check(queued == [False], "Second action was not cancelled")
        check(not arbiter.dispatch(first, control), "Old action accepted after stop")
        second_ticket = arbiter.arm()
        check(not arbiter.dispatch(first, control), "Stale action accepted after re-arm")
        arbiter.stop()
        check(not arbiter.dispatch(second_ticket, control), "Action after explicit stop")
        wait_for(lambda: frames[-1][0] > times["inject"] + .55, "No frames during handoff")
        media.check()
        stop_reason = "standalone"
        if sys.argv[1:] == ["--managed"]:
            # Tell the Codex fixture host that the live streams are ready.
            # EOF also stops capture, including if the test host exits early.
            print(json.dumps({"event": "ready", "fixture": True}), flush=True)
            def receive():
                if not select.select([sys.stdin], [], [], 9)[0]:
                    raise RuntimeError("Host did not stop the fixture")
                return sys.stdin.readline()

            command = receive()
            if command == "sample\n":
                # The controller asks only from inside context disposal. Count
                # new decoded data, so a stale ready notification cannot pass.
                video, audio = len(frames), media.audio_samples
                wait_for(lambda: len(frames) > video and media.audio_samples > audio,
                         "Streams inactive at disposal")
                print(json.dumps(dict(event="streaming", new_frames=len(frames) - video,
                                      new_samples=media.audio_samples - audio)), flush=True)
                command = receive()
            check(command in ("stop\n", ""), "Invalid fixture input")
            stop_reason = "stop" if command else "eof"
        media.stop()
        num = len(frames)
        samples = media.audio_samples
        time.sleep(.09)
        check(len(frames) == num and media.audio_samples == samples, "Media still active")
        media.check()
        check(all(c != "R" for _, c, _ in frames), "Red frame after interruption")
        check(all(c == "G" for t, c, _ in frames if t > times["green"] + .1), "Lost green")
        check(media.heard_tone and all(media.packets.values()), "Missing decoded media")
        deltas = [(b[0] - a[0]) * 1000 for a, b in zip(frames, frames[1:])]
        check(all(b[2] > a[2] for a, b in zip(frames, frames[1:])), "Nonmonotonic video")
        result = {
            "fixture": "private Xvfb 640x360; GTK3; synthetic tone; no network",
            "decoded_video_frames": num,
            "rtp_packets": media.packets,
            "audio_samples": samples,
            "frame_interval_median_ms": round(median(deltas), 1),
            "frame_interval_max_ms": round(max(deltas), 1),
            "dispatch_to_decoded_green_ms": round((times["green"] - times["start"]) * 1000, 1),
            "synthetic_motion_to_interrupt_ms": round((times["cancel"] - times["inject"]) * 1000, 1),
            "queued_action": "cancelled",
            "stale_action_after_rearm": "rejected",
            "stream_after_stop": "quiet",
            "stop_reason": stop_reason,
            "probe_group": os.getpgrp(),
        }
    finally:
        arbiter.stop()
        try:
            if motion.thread.is_alive():
                motion.stop()
        finally:
            try:
                media.stop()
            finally:
                fixture.terminate()
                counts = fixture.communicate(timeout=2)[0].splitlines()
    check(counts == ["1"], f"Unexpected fixture click counts: {counts}")
    result["fixture_actions"] = len(counts)
    print(json.dumps(result, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
