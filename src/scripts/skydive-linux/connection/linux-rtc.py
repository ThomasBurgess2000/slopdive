#!/usr/bin/python3 -IB
"""Single Linux WebRTC peer with private main-process media inputs.

fd 3 is a private control pipe and fd 4 carries fixed binary PCM blocks
only under the host's stream grant. No listener, device, URL, HTTP, account,
user configuration or fallback peer. Never put descriptions in logs.
"""
import base64
from contextlib import nullcontext
import hashlib
import json
import math
import os
from pathlib import Path
import re
import runpy
import struct
import sys
import tempfile
import threading
import time

import gi
for api in ("Gst", "GstAudio", "GstRtp", "GstSdp", "GstVideo", "GstWebRTC"):
    gi.require_version(api, "1.0")
from gi.repository import GLib, Gst, GstAudio, GstRtp, GstSdp, GstVideo, GstWebRTC

LIMIT = 1 << 20
NATIVE = bool(os.getenv("SLOPDIVE_SIZE"))
VIDEO_LIMIT = 24 * LIMIT if NATIVE else LIMIT
WIDTH, HEIGHT = map(int, os.getenv("SLOPDIVE_SIZE", "640x360").split("x"))
VIDEO_RTP_MTU = 1200  # Upstream WebRTC kVideoMtu, before SRTP and transport headers.
ChallengeSource = runpy.run_path(str(Path(__file__).with_name("challenge.py")))["ChallengeSource"]


def check(ok):
    if not ok:
        raise RuntimeError("Invalid native peer state")


def screen_size(caps):
    check(caps is not None and caps.is_fixed() and caps.get_size() == 1)
    # GI 1.26 can return a context manager. Keep the caps and borrowed
    # structure alive together. Only ordinary integers leave this scope.
    value = caps.get_structure(0)
    with (value if hasattr(value, "__enter__") else nullcontext(value)) as fmt:
        check(fmt is not None and fmt.get_name() == "video/x-raw")
        width, height = fmt.get_value("width"), fmt.get_value("height")
        check(all(type(n) is int and n > 0 for n in (width, height)))
        return width, height


def emit(kind, **fields):
    line = memoryview(json.dumps(dict(kind=kind, **fields), separators=(",", ":")).encode() + b"\n")
    check(len(line) <= LIMIT)
    while line:
        n = os.write(3, line)
        check(n > 0)
        line = line[n:]


def capture_ms(stamp, unix_seconds):
    # 46ed40: unfold the 32-bit seconds in the era nearest the current
    # clock. The low word is a binary fraction, truncated to milliseconds.
    if type(stamp) is not int or not 0 < stamp < 1 << 64 or type(unix_seconds) is not int:
        return None
    now = unix_seconds + 2_208_988_800
    delta = ((stamp >> 32) - now + (1 << 31)) % (1 << 32) - (1 << 31)
    ms = (now + delta) * 1000 + ((stamp & 0xffffffff) * 1000 >> 32)
    return ms if 0 < ms < 1 << 53 else None


def picture_stamp(access_unit):
    # Read-only local encoder observation. Accept only the form proven
    # by verify-mac.py, never infer a reference from an RTP clock, PTS,
    # encoder identification string, or an incoming command.
    if not access_unit or len(access_unit) > VIDEO_LIMIT:
        return None
    stamp = None
    for found in re.finditer(b"\x00\x00\x01\x06", access_unit):
        start = found.end()
        end = access_unit.find(b"\x00\x00\x01", start, start + 70)
        if end < 0 and len(access_unit) - start > 65:
            continue
        body = access_unit[start:end if end >= 0 else None].rstrip(b"\x00")
        if not 43 <= len(body) <= 65 or body[-1:] != b"\x80":
            continue
        raw = bytearray()
        zeros = 0
        for i, value in enumerate(body):
            if zeros == 2 and value == 3:
                if i + 1 == len(body) or body[i + 1] > 3:
                    return None
                zeros = 0
                continue
            if zeros == 2 and value < 3:
                return None
            raw.append(value)
            zeros = zeros + 1 if value == 0 else 0
        if len(raw) != 43 or hashlib.sha256(raw[:18]).hexdigest() != (
                "ec10302c97317c5d01a4eafa272d630d754061929d2295215a21460d28a57025"):
            continue
        if stamp is not None:
            return None
        stamp = int.from_bytes(raw[18:26], "big")
    return stamp or None


class FrameReferences:
    """Join exact running times on the source loop, never on a streaming thread."""
    def __init__(self, report):
        self.report = report
        self.pending = {}
        self.generation = 0
        self.paired = 0
        self.retired = False

    def submitted(self, pts, generation):
        if self.retired:
            return
        if generation < self.generation:
            return
        if generation != self.generation:
            self.pending.clear()
            self.generation = generation
        if len(self.pending) >= 64:
            del self.pending[next(iter(self.pending))]
        self.pending[pts] = generation

    def observe(self, pts, milliseconds):
        if self.retired or self.pending.pop(pts, None) != self.generation:
            return
        self.paired += 1
        if milliseconds is not None:
            self.report(self.generation, milliseconds)

    def stop(self):
        self.retired = True
        self.pending.clear()


# Fixed unregistered H.264 timing format. The static verifier compares
# it to the original application's constant and checks all field sources.
_TIMING_FORMAT = bytes.fromhex("0528768bb58b6d65473fa68d5354494d4503")


class CalculatorTiming:
    """One capture time per private image, including its held video frames."""
    def __init__(self):
        self._lock = threading.Lock()
        self._base = time.monotonic_ns()
        self._last = 0
        self._generation = 0
        self._pending = {}
        self._held = None
        self._sent = self._reported = False
        self.repeated = self.repeated_confirmed = 0
        self._stopped = False
        self.written = 0
        self.confirmed = 0
        self._encoded = {}
        self._generated = {}
        self.generated_written = self.generated_confirmed = 0
        self.first_verified = None
        self._verified_ms = set()

    def stop(self):
        with self._lock:
            self._stopped = True
            self._held = None
            self._pending.clear()
            self._encoded.clear()
            self._generated.clear()
            self._verified_ms.clear()

    def acquire(self, generation, captured_ns):
        # A missing time is never replaced by receipt time, PTS or wall
        # time. Presentation alone cannot yield a usable reference.
        with self._lock:
            check(not self._stopped and generation > self._generation)
            self._generation = generation
            self._sent = self._reported = False
            self._held = None
            self._pending.clear()
            self._encoded.clear()
            self._generated.clear()
            if captured_ns is None:
                return
            self._held = self._pack(captured_ns, generated=False)

    def generated(self, pts, captured_ns):
        # Timestamp a newly rendered challenge, never a repeated background
        # frame. This path cannot create a Calculator action reference.
        with self._lock:
            check(not self._stopped and not self._generation)
            value = self._pack(captured_ns, generated=True)
            if value is not None:
                check(len(self._generated) < 64 and pts not in self._generated)
                self._generated[pts] = value

    def _pack(self, captured_ns, generated):
        host = time.monotonic_ns()
        check(type(captured_ns) is int and self._base <= captured_ns <= host)
        wall = time.time_ns() + captured_ns - host
        processing = time.monotonic_ns()
        check(0 <= processing - host < 1_000_000)
        seconds, nanos = divmod(wall, 1_000_000_000)
        stamp = ((seconds + 2_208_988_800) % (1 << 32) << 32) | ((nanos << 32) // 1_000_000_000)
        ms = capture_ms(stamp, seconds)
        check(ms is not None)
        if generated and ms <= self._last:
            return None
        check(ms > self._last)
        self._last = ms
        elapsed = (processing - self._base + 500) // 1000
        # The generated plane has no physical display attachment or
        # cursor snapshot. Both absent branches are pinned in verify-mac.
        payload = _TIMING_FORMAT + struct.pack(">QQq", stamp, elapsed, -(1 << 63))
        unit = bytearray([6])
        zeros = 0
        for value in payload:
            if zeros == 2 and value <= 3:
                unit.append(3)
                zeros = 0
            unit.append(value)
            zeros = zeros + 1 if value == 0 else 0
        unit.append(0x80)
        return stamp, bytes(unit)

    def submit(self, pts, generation):
        with self._lock:
            check(not self._stopped and generation == self._generation)
            if self._held is not None:
                # The source holds the exact immutable plane until acquire.
                # Re-encoding it must never invent a newer acquisition time.
                check(pts not in self._pending and len(self._pending) < 64)
                self._pending[pts] = (generation, *self._held)

    def confirm(self, pts, stamp, image):
        with self._lock:
            record = self._encoded.pop(pts, None)
            if self._stopped or record is None:
                return False
            generation, expected, unit = record
            if generation != self._generation or expected != stamp or image.count(unit) != 1:
                return False
            if generation == 0:
                self.generated_confirmed += 1
                if self.first_verified is None:
                    self.first_verified = time.time()
                if len(self._verified_ms) < 1024:
                    self._verified_ms.add(capture_ms(stamp, time.time_ns() // 1_000_000_000))
                return False  # Never publish a generated timestamp for a click.
            # Repeated frames carry the original reference for the receiver
            # but never authorize an additional local action.
            if self._reported:
                self.repeated_confirmed += 1
                return False
            self._reported = True
            self.confirmed += 1
            return True

    def generated_reference(self, ms):
        with self._lock:
            return type(ms) is int and ms in self._verified_ms

    def encoded(self, pad, buffer):
        with self._lock:
            if self._stopped:
                return None
            if not self._pending and not self._generated:
                return buffer
            segment = pad.get_sticky_event(Gst.EventType.SEGMENT, 0)
            check(segment and buffer.pts != Gst.CLOCK_TIME_NONE)
            pts = segment.parse_segment().to_running_time(Gst.Format.TIME, buffer.pts)
            if self._generated:
                value = self._generated.pop(pts, None)
                if not value:
                    return buffer
                generation = 0
                stamp, unit = value
            else:
                value = self._pending.pop(pts, None)
                if value is None:
                    return buffer
                generation, stamp, unit = value
                check(self._generation == generation)
            caps = pad.get_current_caps()
            check(caps and caps.is_fixed() and caps.get_size() == 1)
            value = caps.get_structure(0)
            with (value if hasattr(value, "__enter__") else nullcontext(value)) as fmt:
                check(fmt.get_name() == "video/x-h264" and fmt.get_string("alignment") == "au")
                stream = fmt.get_string("stream-format")
                check(stream in ("avc", "byte-stream"))
                if stream == "avc":
                    codec = fmt.get_value("codec_data")
                    check(codec and codec.get_size() >= 5 and codec.extract_dup(4, 1)[0] & 3 == 3)
            check(0 < buffer.get_size() < VIDEO_LIMIT - 80)
            image = buffer.extract_dup(0, buffer.get_size())
            # Verify that the local encoder has not supplied an independent
            # reference already. Keep the negotiated framing unchanged.
            if stream == "avc":
                offset = 0
                while offset < len(image):
                    check(offset + 4 < len(image))
                    size = int.from_bytes(image[offset:offset+4], "big")
                    offset += 4
                    check(0 < size <= len(image) - offset)
                    if image[offset] & 31 == 6:
                        check(picture_stamp(b"\0\0\0\1" + image[offset:offset+size]) is None)
                    offset += size
                prefix = len(unit).to_bytes(4, "big")
            else:
                check(image.startswith(b"\0\0\0\1") and picture_stamp(image) is None)
                prefix = b"\0\0\0\1"
            check(picture_stamp(b"\0\0\0\1" + unit) == stamp)
            data = prefix + unit + image
            result = Gst.Buffer.new_allocate(None, len(data), None)
            check(result.fill(0, data) == len(data))
            result.pts, result.dts, result.duration = buffer.pts, buffer.dts, buffer.duration
            result.offset, result.offset_end = buffer.offset, buffer.offset_end
            result.set_flags(buffer.get_flags())
            if len(self._encoded) >= 64:
                self._encoded.pop(next(iter(self._encoded)))
            self._encoded[pts] = (generation, stamp, unit)
            if generation and self._sent:
                self.repeated += 1
            elif generation:
                self._sent = True
                self.written += 1
            else:
                self.generated_written += 1
            return result


class _CalculatorFilter(Gst.Element):
    """Inline bridge preserving native buffer timing, caps, events and backpressure."""
    __gtype_name__ = "SkydiveLocalCalculatorTiming"

    def __init__(self, timing):
        super().__init__()
        sink = Gst.Pad.new("sink", Gst.PadDirection.SINK)
        src = Gst.Pad.new("src", Gst.PadDirection.SRC)

        def chain(pad, _parent, buffer):
            try:
                result = timing.encoded(pad, buffer)
                return src.push(result) if result is not None else Gst.FlowReturn.FLUSHING
            except Exception:
                timing.stop()
                return Gst.FlowReturn.ERROR

        sink.set_chain_function_full(chain)
        sink.set_event_function_full(lambda _pad, _owner, event: src.push_event(event))
        src.set_event_function_full(lambda _pad, _owner, event: sink.push_event(event))
        sink.set_query_function_full(lambda _pad, _owner, query: src.peer_query(query))
        src.set_query_function_full(lambda _pad, _owner, query: sink.peer_query(query))
        check(self.add_pad(sink) and self.add_pad(src))


def observe_access_unit(pad, info, notify, timing=None):
    # Local RTP depayloader output immediately before decode. Never retain
    # or modify the encoded bytes or change packet transmission.
    segment = pad.get_sticky_event(Gst.EventType.SEGMENT, 0)
    buf = info.get_buffer()
    if segment is not None and buf is not None and buf.pts != Gst.CLOCK_TIME_NONE:
        pts = segment.parse_segment().to_running_time(Gst.Format.TIME, buf.pts)
        size = buf.get_size()
        if pts != Gst.CLOCK_TIME_NONE and 0 < size <= VIDEO_LIMIT:
            image = buf.extract_dup(0, size)
            stamp = picture_stamp(image)
            if timing is not None and not timing.confirm(pts, stamp, image):
                stamp = None
            notify(pts, capture_ms(stamp, time.time_ns() // 1_000_000_000))
    return Gst.PadProbeReturn.OK


def desktop_stream_ids(text):
    """Apply the native Unified Plan stream declarations to the local offer."""
    # The Mac offer builder selects all three MSID flags. GStreamer's msid
    # pad property alone produced only the SSRC form on this guest. Keep
    # source numbers, RTX groups, CNAME, transport and application untouched.
    rows = text.splitlines(keepends=True)
    sections = [i for i, line in enumerate(rows) if line.startswith("m=")]
    check([rows[i].split()[0] for i in sections] == ["m=audio", "m=video", "m=application"])
    session = rows[:sections[0]]
    semantics = [row for row in session if row.startswith("a=msid-semantic:")]
    if semantics:
        check(len(semantics) == 1 and semantics[0].split(":", 1)[1].split() == ["WMS", "skydive"])
    else:
        session.append("a=msid-semantic: WMS skydive\r\n")
    for start, end, track in zip(sections, sections[1:], ("audio", "screen")):
        section = rows[start:end]
        source_ids, media_ids = 0, 0
        for i, row in enumerate(section):
            if not row.startswith("a=msid:") and not (row.startswith("a=ssrc:") and " msid:" in row):
                continue
            match = re.fullmatch(r"(a=(?:ssrc:[0-9]+ )?msid:skydive )[^\s]+(\r?\n)", row)
            check(match is not None)
            section[i] = match[1] + track + match[2]
            if row.startswith("a=msid:"):
                media_ids += 1
            else:
                source_ids += 1
        check(source_ids > 0 and media_ids <= 1)
        if not media_ids:
            section.append("a=msid:skydive " + track + "\r\n")
        session.extend(section)
    return "".join(session + rows[sections[2]:])


def desktop_tracks(offer):
    """Name the locally created tracks before set-local-description or ICE."""
    text = desktop_stream_ids(offer.sdp.as_text())
    status, sdp = GstSdp.SDPMessage.new_from_text(text)
    check(status == GstSdp.SDPResult.OK and sdp.as_text() == text)
    return GstWebRTC.WebRTCSessionDescription.new(GstWebRTC.WebRTCSDPType.OFFER, sdp)


def video_repair_offered(attrs, primary):
    # PLI requests a keyframe. It does not provide generic packet NACK.
    # Let webrtcbin allocate the RTX payload type and bind it to H.264.
    rtx = {a.value.split()[0] for a in attrs if a.key == "rtpmap" and
           re.fullmatch(r"[0-9]+ rtx/90000", a.value or "", re.I)}
    return (any(a.key == "rtcp-fb" and a.value == f"{primary} nack" for a in attrs) and
            any(a.key == "fmtp" and a.value and a.value.partition(" ")[0] in rtx and
                f"apt={primary}" in [item.strip() for item in a.value.partition(" ")[2].split(";")]
                for a in attrs))


AUDIO_LEVEL_URI = "urn:ietf:params:rtp-hdrext:ssrc-audio-level"


def audio_parameters(sdp, payload):
    """Use the peer's receive preferences, not the Opus rtpmap channel count."""
    section = sdp.get_media(0)
    check(section and section.get_media() == "audio")
    stereo = False
    level = False
    vad = False
    for i in range(section.attributes_len()):
        attr = section.get_attribute(i)
        if not attr.value:
            continue
        parts = attr.value.split()
        if attr.key == "fmtp" and parts and parts[0] == str(payload):
            params = dict(item.strip().split("=", 1) for item in
                          attr.value.partition(" ")[2].split(";") if "=" in item)
            stereo = params.get("stereo") == "1"
        if attr.key == "extmap" and len(parts) >= 2 and parts[1] == AUDIO_LEVEL_URI:
            # Direction is from the perspective of the answering peer.
            level = parts[0] in ("1", "1/sendrecv", "1/recvonly")
            vad = level and "vad=off" not in parts[2:]
    return stereo, level, vad


class AudioSender:
    """The test source is mono. The Mac device layout is stereo at 48 kHz."""
    def __init__(self, pipe):
        self.pay = pipe.get_by_name("opus_pay")
        self.codec = pipe.get_by_name("opus_input")
        self.level = self.vad = True
        self.power = 0.0
        self.blocks = 0
        self.frames = 0
        self.emitted = self.with_level = self.with_activity = 0
        self.first_packet = self.first_sound = None
        self.first_measured_sound = None
        extension = Gst.ElementFactory.make("rtphdrextclientaudiolevel")
        check(extension is not None and extension.get_uri() == AUDIO_LEVEL_URI)
        extension.set_id(1)
        self.pay.emit("add-extension", extension)
        for name, observe in (("meter", self.measure), ("audio", self.packet)):
            pipe.get_by_name(name).get_static_pad("src").add_probe(Gst.PadProbeType.BUFFER, observe)
        pipe.get_by_name("sender_active").get_static_pad("src").add_probe(Gst.PadProbeType.BUFFER, self.observe)

    def observe(self, _pad, info):
        # Local egress evidence only. Read the actual extension byte after
        # packetization and both valves, never record a payload or an SSRC.
        self.emitted += 1
        if self.first_packet is None:
            self.first_packet = time.time()
        if not self.level:
            return Gst.PadProbeReturn.OK
        buf = info.get_buffer()
        header = buf.extract_dup(0, min(18, buf.get_size()))
        if len(header) == 18 and header[0] & 31 == 16 and header[12:17] == b"\xbe\xde\x00\x01\x10":
            self.with_level += 1
            self.with_activity += header[17] >> 7
            if self.first_sound is None and (header[17] & 127) < 40:
                self.first_sound = time.time()
        return Gst.PadProbeReturn.OK

    def negotiate(self, stereo, level, vad):
        if not level:
            self.pay.emit("clear-extensions")
        self.level, self.vad = level, level and vad
        if stereo:
            self.codec.set_property("caps", Gst.Caps.from_string(
                "audio/x-raw,format=S16LE,layout=interleaved,rate=48000,channels=2"))

    def measure(self, _pad, info):
        # 10 ms input blocks and 20 ms Opus packets share one streaming
        # thread. Average power across blocks, never the dB values.
        meta = GstAudio.buffer_get_audio_level_meta(info.get_buffer())
        if meta is not None:
            self.power += 10 ** (-meta.level / 10)
            self.blocks += 1
        return Gst.PadProbeReturn.OK

    def packet(self, _pad, info):
        buf = info.get_buffer()
        meta = GstAudio.buffer_get_audio_level_meta(buf)
        if meta is not None and self.blocks:
            meta.level = min(127, max(0, round(-10 * math.log10(self.power / self.blocks))))
            if self.first_measured_sound is None and meta.level < 40:
                self.first_measured_sound = time.time()
            # WebRTC's Opus adapter classifies header-only packets as DTX.
            # This bit describes the encoder frame, not an inferred user turn.
            meta.voice_activity = self.vad and buf.get_size() > 2
            self.frames += 1
        self.power = 0.0
        self.blocks = 0
        return Gst.PadProbeReturn.OK


def configure_connectivity(rtc):
    """Use libnice's own periodic request/reply checks on older GStreamer too."""
    engine = rtc.get_property("ice-agent")
    # Some introspection builds hand out the bin's sole reference.
    # PyGObject 3.56 makes _ref() a no-op. Retain the borrowed object
    # for the Python wrapper so its finalizer cannot free the bin's copy.
    if engine.__grefcount__ == 1:
        import ctypes
        pointer = ctypes.pythonapi.PyCapsule_GetPointer
        pointer.argtypes = [ctypes.py_object, ctypes.c_char_p]
        pointer.restype = ctypes.c_void_p
        retain = ctypes.CDLL("libgobject-2.0.so.0").g_object_ref
        retain.argtypes = [ctypes.c_void_p]
        retain.restype = ctypes.c_void_p
        retain(pointer(engine.__gpointer__, None))
        check(engine.__grefcount__ >= 2)
    agent = engine.get_property("agent")
    # Preserve any consent policy selected by GStreamer at construction.
    # Older builds default to indications, which do not solicit a response.
    if not agent.get_property("keepalive-conncheck"):
        agent.set_property("keepalive-conncheck", True)
    if not agent.get_property("keepalive-conncheck"):
        raise RuntimeError("ICE request checks unavailable")
    return engine


def source_pipeline(audio, video, *, local_only=False):
    # Both local decode taps consume the same RTP payloads that feed the peer.
    for pt in [audio, video]:
        check(type(pt) is int and 96 <= pt <= 127)
    check(audio != video)
    peer = "" if local_only else "webrtcbin name=peer bundle-policy=max-bundle"
    target = "fakesink sync=false async=false enable-last-sample=false" if local_only else "peer."
    pipe = Gst.parse_launch(f"""
        {peer}
        appsrc name=voice_source is-live=true format=time
        caps=audio/x-raw,rate=48000,channels=1,layout=interleaved,format=S16LE !
        audioconvert dithering=none !
        audio/x-raw,format=F32LE,channels=2,rate=48000,layout=non-interleaved !
        audioconvert dithering=none !
        audio/x-raw,format=S16LE,channels=2,rate=48000,layout=interleaved !
        identity name=direct_audio ! audioconvert dithering=none !
        capsfilter name=opus_input caps=audio/x-raw,format=S16LE,channels=1,rate=48000,layout=interleaved !
        level name=meter audio-level-meta=true interval=10000000 post-messages=false !
        opusenc frame-size=20 ! identity name=audio !
        rtpopuspay name=opus_pay pt={audio} !
        application/x-rtp,media=audio,encoding-name=OPUS,payload={audio},clock-rate=48000,minptime=(string)10,useinbandfec=(string)1 !
        tee name=voice_rtp !
        queue max-size-buffers=20 leaky=downstream ! valve name=voice_gate !
        valve name=sender_active drop-mode=forward-sticky-events ! {target}
        voice_rtp. ! queue ! rtpopusdepay ! opusdec ! audioconvert !
        audio/x-raw,rate=48000,channels=1,format=S16LE !
        appsink name=voice_check emit-signals=true sync=false async=false enable-last-sample=false
        appsrc name=screen_source is-live=true format=time
        caps=video/x-raw,format=I420,width={WIDTH},height={HEIGHT},framerate=10/1 !
        x264enc name=screen_encoder bitrate={min(24000, max(2048, WIDTH * HEIGHT // 320))} tune=zerolatency key-int-max=10 speed-preset=ultrafast aud=false !
        video/x-h264,profile=constrained-baseline ! identity name=video !
        rtph264pay pt={video} mtu={VIDEO_RTP_MTU} config-interval=0 !
        application/x-rtp,media=video,encoding-name=H264,payload={video},clock-rate=90000 !
        tee name=screen_rtp !
        queue max-size-buffers=0 max-size-bytes={VIDEO_LIMIT} max-size-time=250000000 leaky=downstream !
        valve name=screen_gate ! {target}
        screen_rtp. ! queue ! rtph264depay ! h264parse name=screen_h264 !
        video/x-h264,stream-format=byte-stream,alignment=au ! avdec_h264 max-threads=1 !
        video/x-raw,format=I420 !
        appsink name=screen_check emit-signals=true sync=false async=false
    """)
    pipe.audio_sender = AudioSender(pipe)
    # An optional AUD must come first (H.264 7.4.1.2.3). Omit it so
    # the native timing prefix can be first. x264 supplies SPS/PPS at
    # every IDR. A second copy from the payloader is unnecessary.
    encoder = pipe.get_by_name("screen_encoder")
    check(not encoder.get_property("aud"))
    def force_picture(pts):
        # x264 already includes headers. Requesting them again duplicates
        # SPS and PPS on the wire, even with config-interval=0.
        event = GstVideo.video_event_new_upstream_force_key_unit(pts, False, 0)
        check(encoder.get_static_pad("src").send_event(event))

    pipe.force_picture = force_picture
    video = pipe.get_by_name("video")
    if not local_only:
        for index in (0, 1):
            pad = pipe.get_by_name("peer").get_static_pad("sink_" + str(index))
            pad.set_property("msid", "skydive")
            check(pad.get_property("msid") == "skydive")
        # The Mac sender starts inactive. Keep the local codec checks alive
        # and withhold outbound audio until the first approved input starts.
        pipe.get_by_name("sender_active").set_property("drop", True)
    pay = video.get_static_pad("src").get_peer().get_parent_element()
    check(pay.get_factory().get_name() == "rtph264pay")
    pipe.calculator_timing = CalculatorTiming()
    bridge = _CalculatorFilter(pipe.calculator_timing)
    video.unlink(pay)
    pipe.add(bridge)
    check(video.link(bridge) and bridge.link(pay))
    return pipe


class PCMReader:
    """One partial binary record at most. Never add audio to control messages."""
    def __init__(self):
        self.record = bytearray(8 + 960)
        self.used = 0
        self.partial_since = None
        self.late = False

    def clear(self):
        self.record[:] = bytes(len(self.record))
        self.used = 0
        self.partial_since = None

    def check_age(self):
        if self.partial_since is not None and time.monotonic_ns() - self.partial_since > 60_000_000:
            self.clear()
            # Once a fixed record is truncated the stream cannot resync.
            raise RuntimeError("Expired partial PCM record")

    def read(self, fd, source):
        self.late = False
        self.check_age()
        view = memoryview(self.record)
        try:
            size = os.readv(fd, [view[self.used:]])
            if not size:
                raise EOFError("Private audio stream ended")
            if source is None:
                return None
            self.used += size
            if self.used != len(view):
                if self.partial_since is None:
                    self.partial_since = time.monotonic_ns()
                return None
            captured = struct.unpack_from(">Q", view)[0]
            accepted = source.stream_block(view[8:], captured)
            # A complete block that aged out during a compositor stall is
            # safe to discard. A partial record still fails check_age().
            self.late = not accepted and captured > 0 and time.monotonic_ns() - captured > 60_000_000
            return accepted
        finally:
            if source is None or self.used == len(view):
                self.clear()


def diagnostic_failure(reason, *, error=None, **detail):
    """Only local categories and code positions, never exception text or payloads."""
    if os.environ.get("CONDUX_SKYDIVE_DEBUG") != "1":
        return
    try:
        if error is not None:
            frame = error.__traceback__
            while frame and frame.tb_next and frame.tb_next.tb_frame.f_code.co_name != "check":
                frame = frame.tb_next
            if frame:
                detail.update(line=frame.tb_lineno, component=Path(frame.tb_frame.f_code.co_filename).name)
            detail["state"] = type(error).__name__
        emit("peer-fault", reason=reason, **detail)
    except Exception:
        pass  # Diagnostics must never delay teardown on a broken control pipe.


class Peer:
    def __init__(self):
        self.loop = GLib.MainLoop()
        self.buffer = bytearray()
        self.pipeline = self.channel = self.offer = None
        self.gathering = self.offered = self.applied = self.stopped = False
        self.isolated = False
        self.closing = False
        self.failed = False
        self.pcm = PCMReader()
        self.streaming = False
        self.waiting_pcm = False
        self.record = None
        self.record_bytes = 0
        self.reply_bytes = 0
        self.video_packets = self.largest_video = 0
        self.video_gaps = 0
        self.video_seq = None
        self.video_aud = 0
        self.first_timed_rtp = None
        self.first_timed_idr = False

    def video_egress(self, _pad, info):
        # Observe after the leaky queue. Count local sequence gaps separately
        # from RTCP loss feedback. Never write media or sequence IDs.
        if info.type & Gst.PadProbeType.BUFFER_LIST:
            group = info.get_buffer_list()
            buffers = (group.get(i) for i in range(group.length()))
        else:
            buffers = (info.get_buffer(),)
        for packet in buffers:
            seq = int.from_bytes(packet.extract_dup(2, 2), "big")
            if self.video_seq is not None and (seq - self.video_seq) % 65536 != 1:
                self.video_gaps += 1
            self.video_seq = seq
            self.video_packets += 1
            self.largest_video = max(self.largest_video, packet.get_size())
            # This payloader uses individual NALs and FU-A. Inspect the
            # prefix before webrtcbin adds any negotiated header extensions.
            data = packet.extract_dup(0, min(32, packet.get_size()))
            if len(data) < 14 or data[0] != 0x80:
                continue
            kind = data[12] & 31
            if kind == 9:
                self.video_aud += 1
            if self.first_timed_rtp is None and kind == 6 and data[13:].startswith(_TIMING_FORMAT):
                self.first_timed_rtp = data[4:8]
            if self.first_timed_rtp == data[4:8] and (kind == 5 or (kind == 28 and data[13] == 0x85)):
                self.first_timed_idr = True
        return Gst.PadProbeReturn.OK

    def start_record(self):
        # Only the explicit guest development build has this marker and
        # state mount. Never write offers, the local source or microphone.
        marker = Path("/fixture/skydive-linux/DEVELOPMENT_REVISION")
        try:
            revision = marker.read_text().strip()
            if not re.fullmatch("[0-9a-f]{40}", revision) or self.isolated:
                return
            self.record = Path(tempfile.mkdtemp(prefix="skydive-peer-", dir="/fixture-home/state"))
            self.note("answer", revision=revision)
        except OSError:
            self.record = None

    def note(self, event, **fields):
        if self.record is None or self.record_bytes >= 2 * LIMIT:
            return
        try:
            line = (json.dumps(dict(time=time.time(), event=event, **fields)) + "\n").encode()
            self.record_bytes += len(line)
            with (self.record / "events.jsonl").open("ab") as stream:
                stream.write(line)
        except OSError:
            self.record = None

    def stats(self, point):
        if self.record is None:
            return
        try:
            timing = self.pipeline.calculator_timing
            sender = self.pipeline.audio_sender
            self.note(point, **self.counters(), levelFrames=sender.frames,
                      audioPackets=sender.emitted, levelPackets=sender.with_level, activityPackets=sender.with_activity,
                      videoPackets=self.video_packets, largestVideo=self.largest_video, localVideoGaps=self.video_gaps,
                      delimiters=self.video_aud, firstTimedIDR=self.first_timed_idr,
                      privateImages=timing.confirmed, repeatedImages=timing.repeated,
                      repeatedVerified=timing.repeated_confirmed,
                      firstMeasuredSound=sender.first_measured_sound,
                      firstAudioPacket=sender.first_packet, firstLoudPacket=sender.first_sound,
                      firstTimedPicture=timing.first_verified, generatedTiming=timing.generated_written,
                      timingVerified=timing.generated_confirmed)
            def received(promise, *_):
                try:
                    reply = promise.get_reply()
                    for i in range(reply.n_fields()):
                        entry = reply.get_value(reply.nth_field_name(i))
                        if not isinstance(entry, Gst.Structure) or entry.get_name() not in (
                                "outbound-rtp", "remote-inbound-rtp", "inbound-rtp"):
                            continue
                        row = {k: entry.get_value(k) for k in ("kind", "packets-sent", "packets-received",
                               "bytes-sent", "bytes-received", "packets-lost") if entry.has_field(k)}
                        self.notify(self.note_stats, point, entry.get_name(), row)
                except Exception:
                    self.notify(self.note, "stats-unavailable")
            self.rtc.emit("get-stats", None, Gst.Promise.new_with_change_func(received, None))
        except Exception:
            self.note("stats-unavailable")

    def note_stats(self, point, kind, fields):
        self.note(kind, point=point, **fields)

    def voice_finished(self, generation):
        emit("voice-ended", generation=generation)
        self.stats("voice-ended")

    def start_audio(self):
        check(self.channel_open())
        gate = self.pipeline.get_by_name("sender_active")
        gate.set_property("drop", False)
        check(not gate.get_property("drop"))

    def reply_audio(self, sink):
        sample = sink.emit("pull-sample")
        if sample is None:
            return Gst.FlowReturn.EOS
        if self.record and not self.closing and self.reply_bytes < 48000 * 90:
            buf = sample.get_buffer()
            data = buf.extract_dup(0, buf.get_size())
            try:
                with (self.record / "reply.s16le").open("ab") as stream:
                    stream.write(data)
                self.reply_bytes += len(data)
            except OSError:
                self.reply_bytes = 48000 * 90
        return Gst.FlowReturn.OK

    def fail(self, reason="peer-internal", **detail):
        if not self.stopped and not self.failed:
            self.failed = True
            diagnostic_failure(reason, **detail)
            self.loop.quit()
        return False

    def bus_error(self, _bus, message):
        detail = {}
        try:
            err, _debug = message.parse_error()
            detail["code"] = int(err.code)
            factory = message.src.get_factory()
            if factory:
                detail["component"] = factory.get_name()
                if detail["component"] == "sctpenc":
                    if "SCTP association went into error state" in (_debug or ""):
                        detail["operation"] = "association"
                    elif "Failed to send data" in (_debug or ""):
                        detail["operation"] = "send"
                    state = self.rtc.get_property("ice-connection-state")
                    detail["state"] = state.value_nick
        except Exception:
            pass
        self.fail("gstreamer-error", **detail)

    def safe(self, fn, *args):
        if self.stopped:
            return False
        try:
            return fn(*args)
        except Exception as exc:
            return self.fail("media-callback", error=exc, operation=getattr(fn, "__name__", "unknown"))

    def notify(self, fn, *args):
        GLib.idle_add(self.safe, fn, *args)

    def start(self, config):
        check(self.pipeline is None)
        self.pipeline = source_pipeline(config["audioPT"], config["videoPT"])
        self.config = config
        self.source = ChallengeSource(self.pipeline, Gst, lambda report: emit("checked", **report))
        self.references = FrameReferences(lambda generation, ms: emit("captured", generation=generation, ms=ms))
        self.pipeline.get_by_name("screen_h264").get_static_pad("src").add_probe(
            Gst.PadProbeType.BUFFER, self.access_unit)
        self.pipeline.get_by_name("screen_gate").get_static_pad("src").add_probe(
            Gst.PadProbeType.BUFFER | Gst.PadProbeType.BUFFER_LIST, self.video_egress)
        self.pipeline.get_by_name("voice_check").connect("new-sample", self.decoded, "audio")
        self.pipeline.get_by_name("screen_check").connect("new-sample", self.decoded, "video")
        self.rtc = self.pipeline.get_by_name("peer")
        self.local_agent = configure_connectivity(self.rtc)
        bus = self.pipeline.get_bus()
        bus.add_signal_watch()
        bus.connect("message::error", self.bus_error)
        bus.connect("message::eos", lambda *_: self.fail("gstreamer-eos"))
        check(self.pipeline.set_state(Gst.State.READY) != Gst.StateChangeReturn.FAILURE)
        direction = {
            "sendrecv": GstWebRTC.WebRTCRTPTransceiverDirection.SENDRECV,
            "sendonly": GstWebRTC.WebRTCRTPTransceiverDirection.SENDONLY,
        }[config["direction"]]
        for index in (0, 1):
            self.rtc.emit("get-transceiver", index).set_property("direction", direction)
        # Match the optional RTX capability retained by the Mac video
        # codec filter. The remote peer still decides what it accepts.
        video = self.rtc.emit("get-transceiver", 1)
        self.offer_repair = bool(video.find_property("do-nack") and
                                 Gst.ElementFactory.find("rtprtxsend") and
                                 Gst.ElementFactory.find("rtprtxreceive"))
        if self.offer_repair:
            video.set_property("do-nack", True)
        if config["direction"] == "sendrecv":
            self.rtc.connect("pad-added", self.receive_media)
        ident, label = config["id"], config["label"]
        check(type(ident) is int and 0 <= ident < 65535)
        check(type(label) is str and len(label.encode()) <= 65535 and "\0" not in label)
        check(type(config["ordered"]) is bool)
        opts = Gst.Structure.new_empty("application/data-channel")
        for name, value in [("negotiated", True), ("id", ident), ("ordered", config["ordered"])]:
            opts.set_value(name, value)
        self.channel = self.rtc.emit("create-data-channel", label, opts)
        check(self.channel and self.channel.get_property("negotiated") and
              self.channel.get_property("id") == ident and
              self.channel.get_property("label") == label and
              self.channel.get_property("ordered") == config["ordered"])
        self.channel.connect("on-open", lambda *_: self.notify(emit, "transport"))
        self.channel.connect("on-close", lambda *_: self.notify(self.channel_closed))
        self.channel.connect("on-error", lambda *_: self.notify(self.fail, "data-channel-error"))
        self.channel.connect("on-message-string", lambda _, s: self.packet(s.encode(), False))
        self.channel.connect("on-message-data", lambda _, b: self.packet(b.get_data(), True))
        self.rtc.connect("notify::ice-gathering-state", lambda *_: self.notify(self.gathered))
        self.rtc.connect("notify::connection-state", lambda *_: self.notify(self.connection))
        check(self.pipeline.set_state(Gst.State.PLAYING) != Gst.StateChangeReturn.FAILURE)
        GLib.timeout_add(5, self.safe, self.pump)
        GLib.timeout_add(25, self.safe, self.prepare)

    def receive_media(self, _, pad):
        # Incoming audio is evidence only. It cannot certify a challenge
        # match, activate Calculator or trigger an action.
        if pad.get_direction() != Gst.PadDirection.SRC or self.stopped:
            return
        try:
            sink = None
            if self.record:
                caps = pad.get_current_caps()
                if caps and caps.can_intersect(Gst.Caps.from_string(
                        "application/x-rtp,media=audio,encoding-name=OPUS")):
                    sink = Gst.parse_bin_from_description(
                        "queue ! rtpopusdepay ! opusdec plc=true use-inband-fec=true ! audioconvert ! audioresample ! "
                        "audio/x-raw,format=S16LE,channels=1,rate=24000 ! "
                        "appsink name=reply emit-signals=true async=false sync=false enable-last-sample=false", True)
                    sink.get_by_name("reply").connect("new-sample", self.reply_audio)
                    self.notify(self.note, "inbound-opus")
            if sink is None:
                sink = Gst.ElementFactory.make("fakesink")
                for key in ("sync", "async", "enable-last-sample"):
                    sink.set_property(key, False)
            self.pipeline.add(sink)
            check(sink.sync_state_with_parent())
            check(pad.link(sink.get_static_pad("sink")) == Gst.PadLinkReturn.OK)
        except Exception:
            self.notify(self.fail, "receive-media")

    def access_unit(self, pad, info):
        if not self.closing and not self.stopped:
            try:
                timing = self.pipeline.calculator_timing
                if self.references.generation or timing.generated_written > timing.generated_confirmed:
                    def observe(pts, ms):
                        if self.references.generation:
                            self.notify(self.references.observe, pts, ms)
                    return observe_access_unit(pad, info, observe, timing)
            except Exception:
                self.notify(self.fail, "video-timing")
        return Gst.PadProbeReturn.OK

    def decoded(self, sink, kind):
        sample = sink.emit("pull-sample")
        if sample is None:
            return Gst.FlowReturn.EOS
        if self.isolated:
            buf = sample.get_buffer()
            self.notify(self.source.capture, kind, buf.extract_dup(0, buf.get_size()))
        return Gst.FlowReturn.OK

    def pump(self):
        if self.closing:
            return False
        self.pcm.check_age()
        keep = self.source.pump()
        if self.waiting_pcm and not self.source.stream_full():
            self.waiting_pcm = False
            emit("pcm", accepted=self.streaming and self.channel_open())
        return keep

    def pause_media(self):
        self.closing = True
        self.stop_stream()
        if hasattr(self, "source"):
            self.source.stop()
            self.references.stop()
        if self.pipeline is not None:
            for name in ("voice_gate", "screen_gate"):
                gate = self.pipeline.get_by_name(name)
                gate.set_property("drop", True)
                check(gate.get_property("drop"))

    def channel_closed(self, cause="data-channel-closed"):
        if self.closing:
            emit("transport-ended")
        else:
            self.fail(cause)

    def channel_open(self):
        return (not self.stopped and not self.closing and self.applied and not self.isolated and
                self.channel.get_property("ready-state") == GstWebRTC.WebRTCDataChannelState.OPEN)

    def stop_stream(self):
        if self.streaming:
            self.references.stop()
        self.streaming = False
        self.waiting_pcm = False
        self.pcm.clear()
        if hasattr(self, "source") and self.source.stop_stream():
            emit("trial-image", accepted=False)

    def read_audio(self, fd, _):
        check(not self.waiting_pcm)
        source = self.source if self.streaming and self.channel_open() else None
        accepted = self.pcm.read(fd, source)
        if accepted and source.stream_full():
            self.waiting_pcm = True
        elif accepted is not None:
            emit("pcm", accepted=accepted is True, late=self.pcm.late and self.streaming and self.channel_open())
        return True

    def packet(self, payload, binary):
        if not payload or len(payload) > 65536:
            self.notify(self.fail, "invalid-packet")
        else:
            self.notify(self.emit_packet, bytes(payload), binary)

    def emit_packet(self, payload, binary):
        check(self.applied)
        if self.record:
            self.note("message", direction="in", binary=binary, data=base64.b64encode(payload).decode("ascii"))
            try:
                event = json.loads(payload)
                if isinstance(event, dict) and event.get("type") == "telemetry.frame":
                    ms = event.get("input_video_capture_ntp_ms")
                    self.note("frame-feedback", hasReference=type(ms) is int,
                              generatedMatch=self.pipeline.calculator_timing.generated_reference(ms))
                if isinstance(event, dict) and event.get("type") == "computer.commands":
                    updates = event.get("updates")
                    if isinstance(updates, list):
                        for update in updates[:64]:
                            if isinstance(update, dict) and update.get("op") == "ready":
                                ms = update.get("input_video_capture_ntp_ms")
                                self.note("command-picture", hasReference=type(ms) is int,
                                          generatedMatch=self.pipeline.calculator_timing.generated_reference(ms))
            except (ValueError, RecursionError):
                pass  # Only the application decoder decides whether to accept an event.
        emit("message", data=base64.b64encode(payload).decode("ascii"))

    def connection(self):
        state = self.rtc.get_property("connection-state")
        if state in (GstWebRTC.WebRTCPeerConnectionState.FAILED, GstWebRTC.WebRTCPeerConnectionState.CLOSED):
            self.channel_closed("connection-failed" if state == GstWebRTC.WebRTCPeerConnectionState.FAILED else "connection-closed")

    def counters(self):
        return {name: self.pipeline.get_by_name(name).get_property("stats").get_value("num-buffers")
                for name in ("audio", "video")}

    def operation(self, name, value):
        promise = Gst.Promise.new()
        self.rtc.emit(name, value, promise)
        check(promise.wait() == Gst.PromiseResult.REPLIED)
        result = promise.get_reply()
        check(result is None or not result.has_field("error"))
        # The GstPromise owns its reply, including the boxed description.
        # Take a deep copy before the promise leaves this scope.
        return result.get_value("offer").copy() if name == "create-offer" else None

    def prepare(self):
        if not all(self.counters().values()):
            return True
        self.offer = desktop_tracks(self.operation("create-offer", None))
        # Hold the SDP object while reading its borrowed media views.
        sdp = self.offer.sdp
        media = [sdp.get_media(i).get_media() for i in range(sdp.medias_len())]
        check(media == ["audio", "video", "application"])
        check(audio_parameters(sdp, self.config["audioPT"])[1])
        # Inspect just direction and codec bindings in memory before the
        # offer can leave the peer. No SDP or ICE details enter the report.
        for index, name, codec in [(0, "audioPT", "OPUS/48000"), (1, "videoPT", "H264/90000")]:
            section = sdp.get_media(index)
            attrs = [section.get_attribute(i) for i in range(section.attributes_len())]
            directions = [a.key for a in attrs if a.key in ("sendrecv", "recvonly", "sendonly", "inactive")]
            check(directions == [self.config["direction"]])
            expected = str(self.config[name]) + " " + codec
            allowed = (expected, expected + "/2") if index == 0 else (expected,)
            check(any(a.key == "rtpmap" and a.value.upper() in allowed for a in attrs))
            if index == 1 and self.offer_repair:
                check(video_repair_offered(attrs, self.config["videoPT"]))
        # Confirm the actual synthetic image size after negotiation with
        # the local encoder. Never inspect a physical or guest desktop.
        source = self.pipeline.get_by_name("screen_source")
        caps = source.get_static_pad("src").get_current_caps()
        width, height = screen_size(caps)
        checks = {}
        if os.environ.get("CONDUX_SKYDIVE_DEBUG") == "1":
            nice = self.local_agent.get_property("agent")
            checks["iceChecks"] = ("consent" if nice.get_property("consent-freshness") else "keepalive")
        emit("prepared", media=media, width=width, height=height, **checks, **self.counters())
        return False

    def gathered(self):
        if not self.gathering or self.offered:
            return
        if self.rtc.get_property("ice-gathering-state") == GstWebRTC.WebRTCICEGatheringState.COMPLETE:
            self.offered = True
            emit("gathered")

    def begin_round(self):
        if self.closing:
            return False
        check(self.applied and not self.isolated)
        check(self.channel.get_property("ready-state") == GstWebRTC.WebRTCDataChannelState.OPEN)
        if not self.source.begin(audit=False):
            return True
        self.start_audio()
        emit("challenge", started=True)
        return False

    def surface(self, cmd):
        # Only on the private main-process pipe. Incoming data-channel
        # messages never flow to this handler. Never return a full frame.
        generation = cmd.get("generation")
        kind = cmd.get("kind")
        reply = "surface-interrupted" if kind == "interrupt" else "surface"
        if (self.isolated or self.closing or not self.applied or type(generation) is not int
                or not 0 <= generation < 2**53 or
                self.channel.get_property("ready-state") != GstWebRTC.WebRTCDataChannelState.OPEN):
            emit(reply, accepted=False)
            return
        accepted = False
        if cmd.keys() == {"op", "generation", "kind"}:
            if kind == "activate":
                accepted = self.source.activate(generation)
            elif kind == "interrupt":
                accepted = self.source.interrupt(generation)
            elif kind == "band":
                plane = self.source.band(generation)
                if plane is not None:
                    check(len(plane) == 640 * 64)
                    emit(reply, accepted=True, pixels=base64.b64encode(plane).decode("ascii"))
                    return
        elif kind == "edit" and cmd.keys() == {"op", "generation", "kind", "action"}:
            accepted = self.source.edit(generation, cmd["action"])
        emit(reply, accepted=accepted is True)

    def request(self, cmd):
        op = cmd["op"]
        if self.closing and op != "stop":
            self.fail("request-during-close")
            return
        if op == "prepare":
            self.start(cmd["plan"])
        elif op == "stop":
            self.pause_media()
            self.loop.quit()
        elif op in ("gather", "gather-local"):
            check(self.offer is not None and not self.gathering)
            self.isolated = op == "gather-local"
            if self.isolated:
                # libnice skips loopback in normal enumeration. The isolated
                # regression may use only that interface, never export SDP
                # or accept a remote description. No OS network settings change.
                names = [line.split(":")[0].strip() for line in
                         Path("/proc/net/dev").read_text().splitlines()[2:]]
                check(names == ["lo"])
                check(self.local_agent.emit("add-local-ip-address", "127.0.0.1"))
            self.gathering = True
            self.operation("set-local-description", self.offer)
            check(self.rtc.get_property("signaling-state") == GstWebRTC.WebRTCSignalingState.HAVE_LOCAL_OFFER)
            committed = self.rtc.get_property("local-description")
            text = committed.sdp.as_text()
            check(desktop_stream_ids(text) == text)
            emit("local")
            self.gathered()
        elif op == "offer":
            # Only requested at the trusted handoff. The offline attachment
            # checks stop before this point and never export a description.
            check(self.offered and not self.isolated and not self.applied)
            desc = self.rtc.get_property("local-description")
            emit("description", sdp=desc.sdp.as_text())
        elif op == "answer":
            check(self.offered and not self.isolated and not self.applied)
            status, sdp = GstSdp.SDPMessage.new_from_text(cmd["sdp"])
            check(status == GstSdp.SDPResult.OK)
            stereo, level, vad = audio_parameters(sdp, self.config["audioPT"])
            desc = GstWebRTC.WebRTCSessionDescription.new(GstWebRTC.WebRTCSDPType.ANSWER, sdp)
            self.start_record()
            self.operation("set-remote-description", desc)
            check(self.rtc.get_property("signaling-state") == GstWebRTC.WebRTCSignalingState.STABLE)
            self.pipeline.audio_sender.negotiate(stereo, level, vad)
            self.note("audio-settings", stereo=stereo, audioLevel=level, vad=vad)
            self.applied = True
            emit("applied")
        elif op in ("check-media", "check-voice"):
            check(self.offered and self.isolated and not self.applied)
            check(all(self.source.standby.values()))
            check(self.source.begin(audit=True, voice=op == "check-voice"))
        elif op in ("stream-start", "display-start"):
            started = (cmd.keys() == {"op"} and self.channel_open() and not self.streaming and
                       self.source.start_stream())
            if started:
                self.streaming = True
                if op == "display-start":
                    # Keep the negotiated track, but do not open the RTP
                    # audio valve or request PCM for a typed desktop.
                    check(self.pipeline.get_by_name("sender_active").get_property("drop"))
                else:
                    self.start_audio()
            emit(op, started=started)
        elif op == "stream-stop":
            check(cmd.keys() == {"op"})
            self.stop_stream()
            emit("stream-stop")
        elif op in ("trial-image", "trial-clip"):
            timed = op == "trial-image" and "capturedNs" in cmd
            shared = timed and NATIVE
            expected = {"op", "length" if shared else "bytes", "capturedNs"} if timed else {"op", "bytes"}
            if (cmd.keys() != expected or not self.applied or self.isolated or self.closing or
                    self.channel.get_property("ready-state") != GstWebRTC.WebRTCDataChannelState.OPEN):
                emit(op, accepted=False)
                return
            if shared:
                check(cmd["length"] == WIDTH * HEIGHT * 3 // 2)
                raw = os.pread(5, cmd["length"], 0)
                check(len(raw) == cmd["length"])
            else:
                raw = base64.b64decode(cmd["bytes"], validate=True)
            if op == "trial-image":
                if timed:
                    check(type(cmd["capturedNs"]) is str and re.fullmatch(r"[1-9][0-9]{0,18}", cmd["capturedNs"]))
                def pushed():
                    self.note("trial-image", generation=self.references.generation)
                    emit("trial-image", accepted=True, generation=self.references.generation)
                if not self.source.calculator_frame(raw, pushed, capture=self.references.submitted,
                                                    captured_ns=int(cmd["capturedNs"]) if timed else None):
                    emit(op, accepted=False)
            else:
                def finished():
                    self.stats("clip-ended")
                    emit("trial-clip", accepted=True)
                if not self.source.begin_clip(raw, finished):
                    emit(op, accepted=False)
                else:
                    self.stats("clip-started")
                    self.start_audio()
        elif op == "voice":
            if (cmd.keys() != {"op"} or not self.applied or self.isolated or self.closing or
                    self.channel.get_property("ready-state") != GstWebRTC.WebRTCDataChannelState.OPEN):
                emit("voice", started=False)
            else:
                started = self.source.begin(audit=False, voice=True,
                    spoken=lambda: emit("spoken", generation=self.source.voice_generation),
                    finished=self.voice_finished)
                if started:
                    self.stats("voice-started")
                    self.start_audio()
                emit("voice", started=started, generation=self.source.voice_generation if started else None)
        elif op == "continue-calculator":
            accepted = (cmd.keys() == {"op", "generation"} and self.channel_open() and not self.streaming and
                        self.source.continue_to_calculator(cmd["generation"]))
            self.note("continue-calculator", accepted=accepted)
            emit("continue-calculator", accepted=accepted)
        elif op == "surface":
            self.surface(cmd)
        elif op == "challenge":
            if self.begin_round():
                GLib.timeout_add(50, self.safe, self.begin_round)
        elif op == "compare":
            check(self.applied and not self.isolated)
            digits = cmd["digits"]
            check(isinstance(digits, str) and len(digits) == 8 and digits.isascii() and digits.isdigit())
            matched = self.source.compare(digits)
            self.note("compared", matched=matched)
            emit("compared", matched=matched)
        elif op == "application-close":
            check(self.applied and not self.isolated)
            self.stats("stopping")
            self.pause_media()
            check(self.channel.get_property("ready-state") == GstWebRTC.WebRTCDataChannelState.OPEN)
            check(self.channel.send_string_full(cmd["frame"]))
            self.note("message", direction="out", binary=False,
                      data=base64.b64encode(cmd["frame"].encode()).decode("ascii"))
            self.note("close-sent")
            emit("close-sent")
        elif op == "send":
            check(self.applied and not self.isolated and type(cmd["binary"]) is bool)
            check(self.channel.get_property("ready-state") == GstWebRTC.WebRTCDataChannelState.OPEN)
            payload = base64.b64decode(cmd["data"], validate=True)
            check(0 < len(payload) <= 65536)
            if cmd["binary"]:
                check(self.channel.send_data_full(GLib.Bytes.new(payload)))
            else:
                check(b"\0" not in payload)
                check(self.channel.send_string_full(payload.decode("utf-8")))
            self.note("message", direction="out", binary=cmd["binary"], data=cmd["data"])
            emit("sent")
        elif op == "sample":
            check(self.offer is not None)
            emit("sample", standby=self.source.standby if self.isolated else None,
                 pictureReferences=self.pipeline.calculator_timing.written, **self.counters())
        else:
            self.fail("unknown-request")

    def read(self, fd, _):
        block = os.read(fd, 16384)
        if not block:
            return self.fail("control-eof")
        self.buffer.extend(block)
        while b"\n" in self.buffer:
            line, _, self.buffer = self.buffer.partition(b"\n")
            check(len(line) <= LIMIT)
            self.request(json.loads(line))
        check(len(self.buffer) <= LIMIT)
        return True

    def run(self):
        GLib.io_add_watch(3, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                          lambda fd, cond: self.safe(self.read, fd, cond))
        GLib.io_add_watch(4, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                          lambda fd, cond: self.safe(self.read_audio, fd, cond))
        try:
            self.loop.run()
        finally:
            self.stopped = True
            self.stop_stream()
            if hasattr(self, "source"):
                self.source.stop()
            try:
                if self.channel:
                    self.channel.close()
            finally:
                if self.pipeline:
                    self.pipeline.set_state(Gst.State.NULL)
                    check(self.pipeline.get_state(Gst.SECOND)[1] == Gst.State.NULL)
        check(not self.failed)
        self.note("stopped")
        emit("stopped")


if __name__ == "__main__":
    peer = None
    try:
        Gst.init(None)
        if not Gst.ElementFactory.find("nicesrc"):
            plugin = Path(__file__).with_name("libgstnice.so")
            check(hashlib.sha256(plugin.read_bytes()).hexdigest() ==
                  "46714fa16066feca125028908b481c5234ba64897eb649f553d24503247dc400")
            Gst.Plugin.load_file(str(plugin))
        check(Gst.ElementFactory.find("nicesrc") and Gst.ElementFactory.find("nicesink"))
        peer = Peer()
        peer.run()
    except Exception as exc:
        if peer is None or not peer.failed:
            diagnostic_failure("native-exception", error=exc)
        sys.exit(1)
