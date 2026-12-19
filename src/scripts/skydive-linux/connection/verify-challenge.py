#!/usr/bin/python3 -IB
"""Check the media child's private comparison in memory, without a session."""
from pathlib import Path
from contextlib import contextmanager
from types import SimpleNamespace
import runpy
import tempfile
import numpy as np

import gi

gi.require_version("Gst", "1.0")
from gi.repository import Gst


def require(ok):
    if not ok:
        raise SystemExit("Private comparison failed")


def main():
    source_type = runpy.run_path(str(Path(__file__).with_name("challenge.py")))["ChallengeSource"]
    Gst.init(None)
    # Only exercise the media source's local clock and comparison. No peer,
    # network, sign-in, received event, application signal or service reply.
    pipeline = Gst.parse_launch("appsrc name=voice_source ! fakesink appsrc name=screen_source ! fakesink")
    source = source_type(pipeline, Gst, None)
    previous = None
    for case in ("ordered", "swapped", "stale", "isolated"):
        require(source.begin(audit=case == "isolated"))
        visual, speech = source.expected
        require(visual != speech)
        candidate = "".join(map(str, visual + speech))
        require(not source.compare(candidate))
        source.tick = source.reply_after
        if case == "ordered":
            require(source.compare(candidate))
        elif case == "swapped":
            require(not source.compare("".join(map(str, speech + visual))))
        elif case == "stale":
            require(previous and not source.compare(previous))
        require(not source.compare(candidate))
        previous = candidate
        # Advance only the local source clock between independent checks.
        source.start = None
    require(len(source.used) == 8)
    print("PASS  Four local pairs, early and reversed values, one use, stale and isolated comparison")
    # Ensure the prompt check actually detects omissions, and stopping a
    # spoken trial retires the final-word notification before it can fire.
    require(source.begin(audit=True, voice=True))
    probe = source.check
    # A deterministic loud/quiet/loud transition used to fail even
    # before encoding. Never print the selected words or codes.
    data = [np.frombuffer(w, "<i2")[::6].astype(float) for w in probe.words]
    left = max(range(10), key=lambda i: np.linalg.norm(data[i][-1600:]))
    middle = min(range(10), key=lambda i: np.linalg.norm(data[i]))
    right = max(range(10), key=lambda i: np.linalg.norm(data[i][:1600]))
    sequence = (left, middle, right, middle)
    voice = source.voice[:probe.lead * 960] + b"".join(probe.words[i] for i in sequence) + bytes(96000)
    for delay in (0, 2400, 4800):
        probe.audio = bytearray(bytes(delay * 2) + voice)
        require(probe.heard() == sequence)
    probe.audio[:] = bytes(len(probe.audio))
    require(probe.heard() == ())
    print("PASS  Loud adjacent words preserve quiet word recognition, silence yields no match")
    probe.audio = bytearray(source.voice)
    require(probe.heard_task())
    middle = len(source.instruction) // 2
    probe.audio[middle:middle + 48000] = bytes(48000)
    require(not probe.heard_task())
    source.stop()
    unfinished = source_type(pipeline, Gst, None)
    calls = []
    require(unfinished.begin(audit=False, voice=True, spoken=lambda: calls.append(True)))
    require(not unfinished.begin(audit=False, voice=True))
    interrupted = unfinished.voice_generation
    require(not unfinished.continue_to_calculator(interrupted))
    unfinished.stop()
    require(not unfinished.continue_to_calculator(interrupted) and unfinished.key is None)
    require(unfinished.spoken is None and unfinished.voice is None and not calls)
    print("PASS  Missing instruction audio rejected and interrupted speech retired")
    # Test the passive branch with a finite synthetic pad, no network or
    # actual remote sender. No voice or video output element is involved.
    native = runpy.run_path(str(Path(__file__).with_name("linux-rtc.py")))
    verify_caps(native["screen_size"])
    verify_tracks(native["desktop_stream_ids"])
    repair = native["video_repair_offered"]
    codec = SimpleNamespace(key="rtpmap", value="97 rtx/90000")
    nack = SimpleNamespace(key="rtcp-fb", value="96 nack")
    mapping = SimpleNamespace(key="fmtp", value="97 apt=96")
    require(repair([codec, mapping, nack], 96))
    require(not repair([codec, mapping, SimpleNamespace(key="rtcp-fb", value="96 nack pli")], 96))
    require(not repair([codec, nack, SimpleNamespace(key="fmtp", value="97 apt=111")], 96))
    require(not repair([codec, nack, SimpleNamespace(key="fmtp", value="98 apt=96")], 96))
    print("PASS  Generic video NACK and the corresponding RTX payload mapping")
    peer = native["Peer"]()
    peer.pipeline = Gst.Pipeline.new("discard-check")
    src = Gst.ElementFactory.make("fakesrc")
    src.set_property("num-buffers", 2)
    peer.pipeline.add(src)
    pad = src.get_static_pad("src")
    peer.receive_media(None, pad)
    require(pad.is_linked())
    sink = pad.get_peer().get_parent_element()
    require(sink.get_factory().get_name() == "fakesink")
    require(not any(sink.get_property(k) for k in ("enable-last-sample", "async", "sync")))
    try:
        require(peer.pipeline.set_state(Gst.State.PLAYING) != Gst.StateChangeReturn.FAILURE)
        event = peer.pipeline.get_bus().timed_pop_filtered(2 * Gst.SECOND,
                                                          Gst.MessageType.ERROR | Gst.MessageType.EOS)
        require(event and event.type == Gst.MessageType.EOS and sink.get_property("last-sample") is None)
    finally:
        peer.pipeline.set_state(Gst.State.NULL)
    print("PASS  Synthetic incoming pad drained without playback or sample retention")
    with tempfile.TemporaryDirectory() as folder:
        peer.record = Path(folder)
        peer.pipeline = Gst.parse_launch("audiotestsrc num-buffers=20 ! audioconvert ! opusenc ! rtpopuspay name=sender")
        pad = peer.pipeline.get_by_name("sender").get_static_pad("src")
        def connect_audio(pad, info):
            peer.receive_media(None, pad)
            return Gst.PadProbeReturn.REMOVE
        pad.add_probe(Gst.PadProbeType.BUFFER, connect_audio)
        try:
            require(peer.pipeline.set_state(Gst.State.PLAYING) != Gst.StateChangeReturn.FAILURE)
            event = peer.pipeline.get_bus().timed_pop_filtered(4 * Gst.SECOND, Gst.MessageType.ERROR | Gst.MessageType.EOS)
            require(event and event.type == Gst.MessageType.EOS)
            require(peer.reply_bytes > 1000 and (peer.record / "reply.s16le").stat().st_size == peer.reply_bytes)
        finally:
            peer.pipeline.set_state(Gst.State.NULL)
        print("PASS  Test-only inbound Opus decoding without hardware or playback")


def verify_tracks(label):
    source = ("v=0\r\na=group:BUNDLE a v d\r\n"
              "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ssrc:17 msid:skydive a0\r\n"
              "m=video 0 UDP/TLS/RTP/SAVPF 96 97\r\na=ssrc-group:FID 21 22\r\n"
              "a=ssrc:21 msid:skydive v0\r\na=ssrc:22 msid:skydive v0\r\n"
              "m=application 0 UDP/DTLS/SCTP webrtc-datachannel\r\na=sctp-port:5000\r\n")
    result = label(source)
    require(result == label(result))
    require(result.count("a=msid-semantic: WMS skydive\r\n") == 1)
    require(result.count("a=msid:skydive audio\r\n") == result.count("a=msid:skydive screen\r\n") == 1)
    require(result.count(" msid:skydive screen\r\n") == 2 and "a=ssrc-group:FID 21 22\r\n" in result)
    require(result.split("m=application")[1] == source.split("m=application")[1])
    for bad in (source.replace("skydive v0", "other v0"), result.replace("WMS skydive", "WMS other"),
                result.replace("a=msid:skydive audio", "a=msid:skydive audio\r\na=msid:skydive audio")):
        try:
            label(bad)
        except RuntimeError:
            continue
        raise AssertionError("unexpected stream accepted")
    print("PASS  Consistent Unified Plan, paired RTX labels and unchanged data channel")


def verify_caps(screen_size):
    raw = Gst.Caps.from_string("video/x-raw,width=640,height=360")
    require(screen_size(raw) == (640, 360))

    class ScopedCaps:
        def is_fixed(self):
            return True

        def get_size(self):
            return 1

        @contextmanager
        def get_structure(self, index):
            require(index == 0)
            self.active = True
            try:
                yield self
            finally:
                self.active = False

        def get_name(self):
            require(self.active)
            return self.name

        def get_value(self, field):
            require(self.active)
            return self.values[field]

    scoped = ScopedCaps()
    for name, width, height, valid in [("video/x-raw", 640, 360, True),
                                      ("audio/x-raw", 640, 360, False),
                                      ("video/x-raw", 640, 0, False),
                                      ("video/x-raw", None, 360, False)]:
        scoped.name, scoped.values = name, {"width": width, "height": height}
        try:
            require(screen_size(scoped) == (640, 360))
            require(valid)
        except RuntimeError:
            require(not valid)
        require(not scoped.active)
    print("PASS  Fixed raw video dimensions, scoped structure lifetime and invalid caps")


if __name__ == "__main__":
    main()
