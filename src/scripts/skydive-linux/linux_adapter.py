"""Proof of local roles only. No account, private protocols or network sockets."""
import ctypes
import os
import sys
import time
from threading import Event, Lock, Thread

from guard import require_fixture

require_fixture()
# ximagesrc uses Xlib from a streaming thread; this must precede Xlib users.
if not ctypes.CDLL("libX11.so.6").XInitThreads():
    raise RuntimeError("XInitThreads failed")

import gi
gi.require_version("Gst", "1.0")
gi.require_version("GstApp", "1.0")
from gi.repository import Gst, GstApp  # Register GstApp's appsink bindings.
from Xlib import display
from Xlib.ext import xinput

sys.path.insert(0, os.environ["CONDUX_CUA_SOURCE"])
import linux_cua as cua

# Realtime test boundary at each payloader's src pad. The local receiver
# decodes immediately without touching a network or writing the screen to disk.
SCREEN = "ximagesrc use-damage=false show-pointer=false do-timestamp=true ! "
GENERATED = "videotestsrc is-live=true pattern=ball ! "
VIDEO = (
    "video/x-raw,framerate=30/1,width=640,height=360 ! "
    "queue leaky=downstream max-size-buffers=2 ! videoconvert ! "
    "video/x-raw,format=I420 ! "
    "x264enc tune=zerolatency bframes=0 key-int-max=30 speed-preset=ultrafast ! "
    "rtph264pay name=video_rtp pt=96 ! rtph264depay ! h264parse ! "
    "avdec_h264 max-threads=1 ! videoconvert ! "
    "{preview}video/x-raw,format=RGB{size} ! "
    "appsink name=screen emit-signals=true sync=false max-buffers=2 drop=true "
)
# Synthetic audio exercises the same codec boundary without opening a microphone.
AUDIO = (
    "audiotestsrc is-live=true wave=sine freq=440 volume=0.1 ! "
    "audio/x-raw,format=S16LE,channels=1,rate=48000 ! "
    "opusenc frame-size=20 ! rtpopuspay name=audio_rtp pt=97 ! rtpopusdepay ! "
    "opusdec ! appsink name=tone emit-signals=true sync=false max-buffers=2 drop=true"
)


class DisplayCapture:
    def __init__(self, decoded, *, generated_audio_video=None):
        require_fixture()
        Gst.init(None)
        self.audio_callback = generated_audio_video
        preview = "videoscale ! " if self.audio_callback else ""
        size = ",width=128,height=72" if self.audio_callback else ""
        source = GENERATED if self.audio_callback else SCREEN
        self.pipe = Gst.parse_launch(source + VIDEO.format(preview=preview, size=size) + AUDIO)
        self.packets = dict(video_rtp=0, audio_rtp=0)
        self.next_seq = {}
        self.error = None
        self.audio_samples = 0
        self.heard_tone = False
        self.decoded = decoded
        for name in self.packets:
            self.pipe.get_by_name(name).get_static_pad("src").add_probe(
                Gst.PadProbeType.BUFFER | Gst.PadProbeType.BUFFER_LIST, self._rtp, name
            )
        for name in ("screen", "tone"):
            self.pipe.get_by_name(name).connect("new-sample", self._receive, name)

    def _rtp(self, pad, probe, name):
        # Validate framing at the payloader, before the local depayloader.
        if probe.type & Gst.PadProbeType.BUFFER_LIST:
            batch = probe.get_buffer_list()
            packets = (batch.get(i) for i in range(batch.length()))
        else:
            packets = (probe.get_buffer(),)
        expected_type = 96 if name == "video_rtp" else 97
        for packet in packets:
            header = packet.extract_dup(0, 12)
            seq = int.from_bytes(header[2:4], "big")
            if not (len(header) == 12 and header[0] >> 6 == 2
                    and header[1] & 127 == expected_type
                    and seq == self.next_seq.get(name, seq)):
                self.error = f"Bad RTP header or skipped packet on {name}"
            self.next_seq[name] = (seq + 1) % 65536
            self.packets[name] += 1
        return Gst.PadProbeReturn.OK

    def _receive(self, sink, name):
        sample = sink.emit("pull-sample")
        if not sample:
            return Gst.FlowReturn.EOS
        buf = sample.get_buffer()
        if name == "screen":
            self.decoded(time.monotonic(), buf)
        else:
            self.audio_samples += buf.get_size() // 2
            if self.audio_callback:
                self.audio_callback(buf.pts, buf.extract_dup(0, buf.get_size()))
            if not self.heard_tone:
                self.heard_tone = any(buf.extract_dup(0, buf.get_size()))
        return Gst.FlowReturn.OK

    def check(self):
        if self.error:
            raise RuntimeError(self.error)
        err = self.pipe.get_bus().pop_filtered(Gst.MessageType.ERROR)
        if err:
            raise RuntimeError(str(err.parse_error()))

    def start(self):
        require_fixture()
        if self.pipe.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
            self.check()
            raise RuntimeError("Display pipeline failed to start")

    def stop(self):
        self.pipe.set_state(Gst.State.NULL)
        _, state, _ = self.pipe.get_state(2 * Gst.SECOND)
        if state != Gst.State.NULL:
            raise RuntimeError("Media pipeline not stopped")


class ActionGuard:
    """Only not-yet-started work is cancellable. Never retry a stale generation."""
    def __init__(self):
        self._lock = Lock()
        self._run = Lock()
        self._generation = 0
        self._armed = False
        self.interrupted = Event()
        self.time = None

    def arm(self):
        with self._lock:
            self._generation += 1
            self._armed = True
            self.interrupted.clear()
            return self._generation

    def stop(self):
        with self._lock:
            self._armed = False
            self._generation += 1
            self.time = time.monotonic()
            self.interrupted.set()

    def dispatch(self, ticket, operation):
        with self._run:
            with self._lock:
                if not self._armed or ticket != self._generation:
                    return False
            # This dispatch is in flight. Calling stop prevents further dispatch,
            # even if this external semantic operation has not returned yet.
            try:
                if not operation():
                    raise RuntimeError("Semantic action did not report success")
            except Exception:
                self.stop()
                raise
            return True


class PointerInterrupt:
    """Motion-only input on the private Xvfb. No key listeners or input grabs."""
    def __init__(self, cancel):
        self.cancel = cancel
        self.closed = Event()
        self.ready = Event()
        self.error = None
        self.thread = Thread(target=self._run, daemon=True)

    def _run(self):
        try:
            require_fixture()
            x = display.Display()
            try:
                x.xinput_query_version()
                x.screen().root.xinput_select_events([(xinput.AllMasterDevices, xinput.RawMotionMask)])
                x.sync()
                self.ready.set()
                while not self.closed.wait(.002):
                    while x.pending_events():
                        if getattr(x.next_event(), "evtype", None) == xinput.RawMotion:
                            self.cancel()
            finally:
                x.close()
        except Exception as exc:
            self.error = exc
            self.cancel()

    def start(self):
        self.thread.start()
        if not self.ready.wait(2):
            raise RuntimeError(str(self.error or 'Cannot observe pointer motion'))

    def stop(self):
        self.closed.set()
        self.thread.join(1)
        if self.thread.is_alive() or self.error:
            raise RuntimeError(str(self.error or 'Input monitor still running'))


def fixture_control(pid, title):
    """Use Condux for semantic action only, never pointer or keyboard fallback."""
    driver = cua.LinuxComputerUse(condux_cursor=False, allow_real_input=False)
    desk = cua.require_atspi().Registry.getDesktop(0)
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        for app in cua.child_iter(desk):
            if app.get_process_id() != pid:
                continue
            for window in cua.child_iter(app):
                if window.name != title:
                    continue
                todo = [window]
                while todo:
                    candidate = todo.pop()
                    if candidate.name == 'Advance test colour' and 'click' in cua.actions_of(candidate):
                        def click():
                            require_fixture()
                            return (app.get_process_id() == pid and window.name == title
                                    and candidate.name == 'Advance test colour'
                                    and driver.perform_default_action(candidate))
                        return click
                    todo.extend(cua.child_iter(candidate))
        time.sleep(.04)
    raise RuntimeError("Test button not exposed by GTK accessibility")
