"""Local control and pixels only. Generated PCM only. No transcript, service or claim of service action."""
from pathlib import Path
import runpy
import secrets
import sys
import threading
import time
from queue import SimpleQueue

if not sys.flags.isolated or sys.argv[1:] or Path(__file__).parent != Path("/kit/skydive-linux"):
    raise SystemExit("Run the private Calculator check")
sys.path[:0] = ["/kit/skydive-linux", "/kit/linux-computer-use"]
from guard import require_fixture

require_fixture(calculator=True)
print("PASS isolated Xvfb guard", flush=True)
import linux_cua as cua
import numpy as np
from PIL import Image, ImageChops

Target = runpy.run_path("/kit/skydive-linux/calculator-surface.py")["CalculatorSurface"]


def require(value):
    if not value:
        raise RuntimeError("Private calculator assertion failed")


def image(frame):
    return Image.frombytes("L", (640, 360), frame.pixels)


class CodecCheck:
    """No access to Calculator, command text, microphone or any real peer."""

    def __init__(self):
        native = runpy.run_path("/kit/skydive-linux/connection/linux-rtc.py")
        self.gst, self.loop = native["Gst"], native["GLib"]
        self.gst.init(None)
        self.pipe = native["source_pipeline"](96, 97, local_only=True)
        require(self.pipe.get_by_name("peer") is None)
        self.source = native["ChallengeSource"](self.pipe, self.gst, None)
        self.reports, self.units = [], SimpleQueue()
        self.tracker = native["FrameReferences"](lambda g, ms: self.reports.append((g, ms)))
        self.pipe.get_by_name("screen_h264").get_static_pad("src").add_probe(
            self.gst.PadProbeType.BUFFER, lambda pad, info: native["observe_access_unit"](
                pad, info, lambda pts, ms: self.units.put((pts, ms)), self.pipe.calculator_timing))
        self.sinks = [self.pipe.get_by_name(name) for name in ("voice_check", "screen_check")]
        self.picture = self.sound = None
        self.decoded = 0
        self.failed = False
        require(self.pipe.set_state(self.gst.State.PLAYING) != self.gst.StateChangeReturn.FAILURE)
        self.timer = self.loop.timeout_add(4, self._tick)

    def _tick(self):
        try:
            require(not self.pipe.get_bus().pop_filtered(self.gst.MessageType.ERROR))
            self.source.pump()
            while not self.units.empty():
                self.tracker.observe(*self.units.get())
            for index, sink in enumerate(self.sinks):
                while (sample := sink.emit("try-pull-sample", 0)) is not None:
                    buf = sample.get_buffer()
                    raw = buf.extract_dup(0, buf.get_size())
                    if index:
                        self.picture = np.frombuffer(raw, np.uint8, count=640 * 360)
                        self.decoded += 1
                    elif self.sound is not None:
                        self.sound.extend(raw)
                        require(len(self.sound) <= 48000 * 2 * 7)
            return True
        except Exception:
            self.failed = True
            raise

    def _until(self, observed):
        deadline = time.monotonic() + 6
        context = self.loop.MainContext.default()
        while not observed():
            require(not self.failed and time.monotonic() < deadline)
            context.iteration(False)
            time.sleep(.002)

    def frame(self, frame):
        pushed = []
        before = len(self.reports)
        require(self.source.calculator_frame(frame.pixels, lambda: pushed.append(self.decoded),
                                             capture=self.tracker.submitted, captured_ns=frame.captured_ns))
        expected = np.frombuffer(frame.pixels, np.uint8).astype(np.int16)
        self.picture = None
        self._until(lambda: pushed and self.decoded >= pushed[0] + 3 and self.picture is not None and
                    np.abs(expected - self.picture).mean() < 3)
        require(np.percentile(np.abs(expected - self.picture), 99) < 20)
        require(len(self.reports) == before + 1 and self.reports[-1][0] == before + 1)
        if before:
            require(self.reports[-2][1] < self.reports[-1][1])
        return Image.frombytes("L", (640, 360), self.picture.tobytes())

    def tone(self, hz):
        # Two generated PCM buffers. No transcript or command path.
        wave = (9000 * np.sin(np.arange(24000) * 2 * np.pi * hz / 48000)).astype("<i2")
        self.sound = bytearray()
        ended = threading.Event()
        require(self.source.begin_clip(wave.tobytes(), ended.set))
        self._until(ended.is_set)
        samples = np.frombuffer(self.sound, "<i2")
        peak = np.abs(np.fft.rfft(samples)).argmax() * 48000 / len(samples)
        require(abs(peak - hz) < 3)
        self.sound = None

    def close(self):
        if not self.failed:
            self.loop.source_remove(self.timer)
        self.source.stop()
        self.tracker.stop()
        self.pipe.set_state(self.gst.State.NULL)
        require(not self.failed)


def run():
    cancelled = threading.Event()
    target = Target(cancelled)
    print("PASS local owner initialized", flush=True)
    codec = None
    try:
        codec = CodecCheck()
        initial = target.frame()
        print("PASS launcher frame", flush=True)
        require(not initial.open and target._process is None)
        require(len(initial.pixels) == 640 * 360)
        codec.frame(initial)
        codec.tone(523)

        require(set(initial.buttons) == {"launch"})
        low, high = image(initial).crop(initial.buttons["launch"]).getextrema()
        require(high-low > 80)
        require(not target.press(initial, "1"))
        require(not target.hit(initial, 640, 0))
        require(not target.hit(initial, 3, 4))
        require(not target.press(initial, "launch"))
        require(target._process is None)
        fresh = target.frame()
        require(target.press(fresh, "launch"))
        current = target.frame()
        require(current.open and current.pixels != initial.pixels and set(current.buttons) == set("0123456789*="))
        codec.frame(current)
        codec.tone(887)
        print("PASS generated PCM clips decoded after the H.264 launcher and open Calculator frames", flush=True)
        require(not target.press(fresh, "launch"))
        for unsupported in ("launch", "+", "clipboard.paste", "Enter", "Menu", "C", "00", None, {}):
            require(not target.press(current, unsupported))
        require(not target.press(current, "="))
        print("PASS closed Calculator, visible launcher, owned window, 12 restricted buttons, stale and malformed hits refused", flush=True)
        # The independent stimulus has no data dependency on either tone.
        left, right = 10 + secrets.randbelow(89), 2 + secrets.randbelow(8)
        for label in str(left) + "*" + str(right) + "=":
            before = target.frame()
            previous = codec.frame(before)
            require(target.press(before, label))
            require(not target.press(before, label))
        expected = str(left * right)
        after = target.frame()
        decoded = codec.frame(after)
        node, box = target._output
        require(cua.calculator_current_display_equals(cua.text_of(node), expected))
        diff = ImageChops.difference(previous.crop(box), decoded.crop(box))
        require(sum(diff.histogram()[35:]) >= 15)
        low, high = image(after).crop(box).getextrema()
        require(high-low > 60)
        timing = codec.pipe.calculator_timing
        require(timing.written == timing.confirmed == len(codec.reports))
        print("PASS", len(codec.reports), "fresh window images paired with exact post-codec references", flush=True)
        print("PASS generated operands, real GTK actions, exact accessible result and changed visible display pixels", flush=True)
        require(not target.press(after, "1"))
        cancelled.set()
        try:
            target.frame()
        except RuntimeError:
            pass
        else:
            raise AssertionError("late frame")
    finally:
        target.close()
        target.close()
        if codec:
            codec.close()
    require(target._process.poll() is not None)
    print("PASS retired owner, child exited, no service operation", flush=True)


run()
