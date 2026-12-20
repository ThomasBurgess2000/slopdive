"""Native fault classifications without creating a peer, transport or device."""
from pathlib import Path
from unittest.mock import patch
import os
import runpy
import time
import unittest

rtc = runpy.run_path(str(Path(__file__).resolve().parent / "connection/linux-rtc.py"))


class Failure(unittest.TestCase):
    def setUp(self):
        self.peer = rtc["Peer"]()
        self.events = []
        self.enterContext(patch.dict(os.environ, CONDUX_SKYDIVE_DEBUG="1"))
        self.enterContext(patch.dict(rtc["diagnostic_failure"].__globals__,
                                     emit=lambda kind, **fields: self.events.append((kind, fields))))

    def test_ice_lifetime(self):
        Gst = rtc["Gst"]
        Gst.init(None)
        peer = Gst.ElementFactory.make("webrtcbin")
        engine = rtc["configure_connectivity"](peer)
        self.assertGreaterEqual(engine.__grefcount__, 2)
        del peer
        self.assertTrue(engine.get_property("agent").get_property("keepalive-conncheck"))

    def test_callback(self):
        def failing():
            raise RuntimeError("PRIVATE")

        self.peer.safe(failing)
        self.peer.channel_closed()
        self.assertTrue(self.peer.failed)
        self.assertEqual(len(self.events), 1)
        kind, detail = self.events[0]
        self.assertEqual(kind, "peer-fault")
        self.assertEqual(detail["reason"], "media-callback")
        self.assertEqual(detail["operation"], "failing")
        self.assertEqual(detail["component"], Path(__file__).name)
        self.assertNotIn("PRIVATE", repr(self.events))

    def test_closed(self):
        self.peer.channel_closed()
        self.assertEqual(self.events, [("peer-fault", {"reason": "data-channel-closed"})])

    def test_off(self):
        del os.environ["CONDUX_SKYDIVE_DEBUG"]
        self.peer.channel_closed()
        self.assertTrue(self.peer.failed)
        self.assertEqual(self.events, [])

    def test_text_video_with_closed_audio_sender(self):
        # Real local encoders and RTP pads. No desktop, capture device or
        # network peer. Both payloaders terminate at private fakesinks.
        Gst = rtc["Gst"]
        Gst.init(None)
        pipe = self.peer.pipeline = rtc["source_pipeline"](111, 96, local_only=True)
        source = self.peer.source = rtc["ChallengeSource"](pipe, Gst, self.fail)
        self.peer.references = rtc["FrameReferences"](lambda *_: None)
        self.peer.channel_open = lambda: True
        gate = pipe.get_by_name("sender_active")
        gate.set_property("drop", True)
        counts = {"audio": 0, "video": 0}

        def count(_pad, _info, name):
            counts[name] += 1
            return Gst.PadProbeReturn.OK

        for element, name in [("sender_active", "audio"), ("screen_gate", "video")]:
            pipe.get_by_name(element).get_static_pad("src").add_probe(Gst.PadProbeType.BUFFER, count, name)
        try:
            pipe.set_state(Gst.State.PLAYING)
            self.peer.request({"op": "display-start"})
            self.assertIn(("display-start", {"started": True}), self.events)
            self.assertTrue(source.calculator_frame(bytes([63]) * 345600, lambda: None,
                                                   captured_ns=time.monotonic_ns()))
            until = time.monotonic() + 3
            while time.monotonic() < until and counts["video"] < 10:
                source.pump()
                time.sleep(.01)
            self.assertTrue(gate.get_property("drop"))
            self.assertEqual(counts["audio"], 0)
            self.assertGreater(counts["video"], 0)
            self.assertGreater(pipe.calculator_timing.written, 0)
            self.peer.request({"op": "stream-stop"})
            self.assertFalse(self.peer.streaming)
            print("Typed RTP buffers", counts, "timed frames", pipe.calculator_timing.written)
        finally:
            pipe.set_state(Gst.State.NULL)


if __name__ == "__main__":
    unittest.main()
