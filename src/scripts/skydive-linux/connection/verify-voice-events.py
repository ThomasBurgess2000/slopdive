#!/usr/bin/python3 -IB
"""Read-only Mac reference search. Report only predefined audio/event vocabulary."""
import hashlib
import re
import sys
from array import array
from collections import defaultdict
from pathlib import Path

LIVE = """session.start session.started session.paused session.resumed session.update session.updated
session.input_audio.mute session.input_audio.unmute session.input_audio.muted session.input_audio.unmuted
session.input_audio.append session.input_transcript.delta session.output_transcript.delta
session.output_audio.delta wake_policy idle_timeout_s vad_threshold allowed_client_events
allowed_server_events oai-events session.output_audio.fixture.play
session.usage.updated session.instructions.append session.thinking.append session.commentary.append""".split()
REALTIME = """input_audio_buffer.append input_audio_buffer.commit input_audio_buffer.clear
input_audio_buffer.committed input_audio_buffer.speech_started input_audio_buffer.speech_stopped
response.create response.created response.done response.output_audio.delta turn_detection
server_vad semantic_vad create_response interrupt_response prefix_padding_ms silence_duration_ms""".split()
SHARED = "session.created session.close session.closed".split()
PRODUCT = "computer.commands computer.command.results computer.input.nack computer.label.updated input.text.append input.accepted telemetry.report audio_clear".split()
VIDEO = """input_video_reference inputVideoReference InputVideoReference input_video_references
inputVideoReferences input_video_capture_ntp_ms inputVideoCaptureNTPMilliseconds
input_video_queued_ts video_reference videoReference video_read video_id""".split()
ALT = """speaking speakingThreshold isSpeaking speech_started speech_stopped speechStart speechEnd
audio_start audio_stop audio_active audio_enabled audio_muted audio_unmuted audio_mute audio_unmute
audioSendingChanged audioCleared pendingAudioClear audioState microphoneMuted voice_activity
audio.speaking input.audio input.voice voice_activity_detection voiceActivityDetected
input_audio_buffer speech_start speech_end audio_level audioLevel speech_to_first_action_ms speech_to_first_frame_ms""".split()

PINS = {
    "Skydive": "1d88c39b3933e46e785f795099e91bcd0ac0dd39a18489d3a60d681844266493",
    "SkydiveHelper": "00b5515a08560cda022a144d1065db3a12f4beca05f4d0fd8f406e274ac3d33e",
    "LiveKitWebRTC": "3e8fa445b99e471aee1fba93605010a960dd4dc63a07ca0ea54e499d725dd17b",
    "sky.node": "de32536850ebcb429d3b6907dde901b6922fdb75703906e1f0c1716a00adab55",
    "mac-early-bootstrap-916-9df7c52764eb9540.js": "d9ea4f52fc953072b8a5c9e23775fe3da48513d19aa33b2bef1522ee7a89feaf",
    "mac-early-bootstrap.js": "615f0a15d6bbd9f1abb517cf79d578dc202d834da0441aa87f0f0ebcaab68d5f",
}


def fragments(data):
    # Only candidates. A use site requires independent verification. MOVZ
    # and MOVK populate Swift small strings, occasionally suffix first.
    ops = array("I", data[:len(data) // 4 * 4])
    if sys.byteorder != "little":
        ops.byteswap()
    for i, op in enumerate(ops):
        if (op & 0x7f800000) != 0x52800000:
            continue
        low = op >> 5 & 65535
        if not 0x20 <= low % 256 < 127:
            continue
        value = low << (16 * (op >> 21 & 3))
        for tail in ops[i+1:i+4]:
            if (tail & 0x7f80001f) != (0x72800000 | (op & 31)):
                break
            shift = (tail >> 21 & 3) * 16
            value = (value & ~(65535 << shift)) | (((tail >> 5) & 65535) << shift)
        raw = value.to_bytes(8, "little")
        if raw[-1] >= 0xe0:
            raw = raw[:7]
        raw = raw.rstrip(b"\x00")
        if re.fullmatch(rb"[A-Za-z_.0-9-]+", raw):
            yield 4*i, raw


def short_strings(data, app):
    parts = list(fragments(data))
    result = defaultdict(set)
    for i, (pc, part) in enumerate(parts):
        result[part].add(pc)
        if len(part) != 8:
            continue
        for pc2, suffix in parts[max(0, i-8):i+9]:
            if 0 < abs(pc2 - pc) <= 72:
                result[part + suffix].add(pc)
    if app:
        # The decoder reuses its session prefix register in a later branch.
        # verify-mac.py independently checks the surrounding decoder.
        known = dict(parts)
        result[known[0xba3744] + known[0xba45a4]].add(0xba45a4)
        for text, pc in [(b"session.created", 0xba3744), (b"session.close", 0xbe3d4c),
                         (b"session.closed", 0xba45a4), (b"input.accepted", 0xba3dc8)]:
            if pc not in result[text]:
                raise ValueError("Failed short string control " + text.decode())
    return result


def scan(path):
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != PINS.get(path.name):
        raise ValueError("Unsupported reference")
    print(path.name, digest[:16])
    short = {} if path.suffix == ".js" else short_strings(data, path.name == "Skydive")
    for caption, names in [("Live", LIVE), ("Realtime", REALTIME), ("Shared", SHARED),
                           ("Skydive", PRODUCT), ("Related", ALT), ("Video", VIDEO)]:
        hits = []
        for name in names:
            raw = name.encode()
            modes = []
            if raw in data and re.search(rb"(?<![a-zA-Z0-9_.])" + re.escape(raw) + rb"(?![a-zA-Z0-9_])", data):
                modes.append("literal")
            if name.encode("utf-16-le") in data:
                modes.append("wide")
            if short.get(raw):
                modes.append(hex(min(short[raw])))
            if modes:
                hits.append(name + "=" + ",".join(modes))
        print(caption, len(hits), "of", len(names), *hits)
    if path.name == "LiveKitWebRTC":
        for term in (b"ssrc-audio-level", b"abs-capture-time"):
            print(term.decode(), term in data)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("Supply one or more pinned local Mac binaries or bootstrap members.")
    for path in sys.argv[1:]:
        scan(Path(path))
