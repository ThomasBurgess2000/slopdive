"""UI-driven, in-process H.264/Opus test. Use only the private generated sources."""
from array import array
import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
from queue import Empty, Queue
import select
import time

from guard import require_fixture

require_fixture()
from linux_adapter import DisplayCapture, Gst


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def emit(event, **fields):
    print(json.dumps(dict(event=event, child_pid=os.getpid(), **fields)), flush=True)


def level(path):
    # Read 100 ms of actual interleaved ALSA file-plugin output. Allow the
    # device's small internal buffer to flush by observing a longer window.
    with path.open("rb") as stream:
        stream.seek(-9600, 2)
        data = array("h", stream.read(9600))
    check(len(data) == 4800, "Incomplete PCM window")
    return max(map(abs, data)), sum(x <= 0 < y for x, y in zip(data, data[1:])) * 10


def main():
    root = Path(os.environ["TMPDIR"])
    check(not Path("/dev/snd").exists(), "Hardware audio forbidden")
    check(Path("/proc/net/dev").read_text().count(":") == 1, "Private namespace required")
    check(Path("/proc/sys/kernel/hostname").read_text().strip() == "skydive-fixture", "Wrong host")
    pcm = ctypes.CDLL(str(Path(__file__).with_name("local-output.so")))
    for name in ["local_open", "local_render", "local_mute", "local_finish"]:
        getattr(pcm, name).restype = None
    block = ctypes.c_int16 * 480
    pcm.local_render.argtypes = [ctypes.POINTER(ctypes.c_int16), ctypes.c_size_t]
    pcm.local_open()
    queue = Queue()

    def image(_, buf):
        queue.put(("video", buf.pts, buf.extract_dup(0, buf.get_size())))

    capture = DisplayCapture(image, generated_audio_video=lambda pts, b: queue.put(("audio", pts, b)))
    frames = samples = changes = step = 0
    last = {"audio": -1, "video": -1}
    rgb = b""
    decoded = bytearray()
    muted = running = False

    def pump():
        nonlocal frames, samples, changes, rgb
        capture.check()
        try:
            track, pts, data = queue.get(timeout=.005)
        except Empty:
            return
        check(pts != Gst.CLOCK_TIME_NONE and pts > last[track], f"Invalid {track} timestamp")
        last[track] = pts
        if track == "video":
            check(len(data) == 128 * 72 * 3, "Unexpected preview size")
            changes += bool(rgb and data != rgb)
            rgb = data
            frames += 1
        else:
            decoded.extend(data)
            while len(decoded) >= 960:
                pcm.local_render(block.from_buffer_copy(decoded), 480)
                samples += 480
                del decoded[:960]

    def observe():
        # Advance both streams independently of the renderer's poll interval.
        start = frames, samples, changes
        deadline = time.monotonic() + 2
        while frames - start[0] < 6 or samples - start[1] < 9600 or changes - start[2] < 3:
            check(time.monotonic() < deadline, "Stalled generated media")
            pump()
        control, hz = level(root / "control.raw")
        peak, _ = level(root / "output.raw")
        check(control > 1000 and 420 <= hz <= 460, "Missing decoded 440 Hz signal")
        check(peak == 0 if muted else peak > 1000, "Wrong virtual playback level")
        check(min(rgb) < 50 and max(rgb) > 205, "No moving target in decoded preview")
        emit("streaming", step=step, muted=muted, frames=frames, samples=samples,
             new_frames=frames - start[0], new_samples=samples - start[1],
             video_pts=last["video"], audio_pts=last["audio"], changes=changes,
             control=control, hz=hz, peak=peak, packets=capture.packets,
             digest=hashlib.sha256(rgb).hexdigest(), preview=base64.b64encode(rgb).decode())

    try:
        emit("ready", fixture=True)
        commands = b""
        deadline = time.monotonic() + 12
        while True:
            check(time.monotonic() < deadline, "Controller timeout")
            if b"\n" not in commands:
                if not select.select([0], [], [], 0)[0]:
                    pump()
                    continue
                chunk = os.read(0, 512)
                check(chunk, "Unexpected controller EOF")
                commands += chunk
                continue
            line, commands = commands.split(b"\n", 1)
            deadline = time.monotonic() + 12
            if line == b"sample":
                if not running:
                    capture.start()
                    running = True
                step += 1
                observe()
            elif line == b"mute" and running and not muted:
                pcm.local_mute()
                muted = True
                emit("muted")
            elif line == b"stop" and muted:
                # Retain a live control signal after the cut for the PCM audit.
                cut = samples
                while samples - cut < 4800:
                    check(time.monotonic() < deadline, "No samples after stop")
                    pump()
                break
            else:
                raise RuntimeError("Unexpected media command")
    finally:
        capture.stop()
    quiet = (capture.audio_samples, capture.packets.copy(), queue.qsize())
    time.sleep(.1)
    capture.check()
    check(quiet == (capture.audio_samples, capture.packets, queue.qsize()), "Media still advancing")
    pcm.local_finish()
    emit("stopped", local_media=True, stop_reason="stop", stream_after_stop="quiet",
         probe_group=os.getpgrp(), frames=frames, samples=samples, packets=capture.packets)


if __name__ == "__main__":
    main()
