"""Generated A/V source and private post-codec checks. No challenge is persisted."""
import hmac
import os
from collections import deque
from pathlib import Path
import runpy
import secrets
import subprocess
import time

import numpy as np
from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT, RATE, FPS = 640, 360, 48_000, 10
if os.getenv("SLOPDIVE_SIZE"):
    WIDTH, HEIGHT = map(int, os.environ["SLOPDIVE_SIZE"].split("x"))
SECONDS = 6
TICK_NS = 10_000_000
BLOCK = RATE // 100
DIGITS = "zero one two three four five six seven eight nine".split()
FONT = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 142)
NEUTRAL = bytes([128]) * (WIDTH * HEIGHT // 2)
BLANK = bytes([26]) * (WIDTH * HEIGHT) + NEUTRAL
BAND = WIDTH * 64
SILENT = bytes(BLOCK * 2)
SPOKEN_TASK = "Show the four digits on the screen then the four digits I say in two groups."
VOICE_LEAD = 30
VOICE_GAP = 10
VOICE_TAIL = 120


class ContinuousPCM:
    """One short-lived mono S16LE FIFO. No capture API or fallback device."""
    def __init__(self):
        self._pending = deque()
        self._last = time.monotonic_ns()
        self.closed = False

    def close(self):
        self.closed = True
        while self._pending:
            self._pending.popleft()[1][:] = SILENT

    @property
    def full(self):
        return len(self._pending) >= 4

    def _expire(self, now):
        while self._pending and now - self._pending[0][0] > 6 * TICK_NS:
            self._pending.popleft()[1][:] = SILENT

    def write(self, pcm, captured):
        now = time.monotonic_ns()
        self._expire(now)
        if (self.closed or type(captured) is not int or not self._last < captured <= now or
                now - captured > 6 * TICK_NS or not isinstance(pcm, (memoryview, bytearray))
                or len(pcm) != len(SILENT) or self.full):
            return False
        self._last = captured
        self._pending.append((captured, bytearray(pcm)))
        return True

    def next_block(self):
        self._expire(time.monotonic_ns())
        if self.closed or not self._pending:
            return SILENT
        return self._pending.popleft()[1]


def bank():
    # Build the entire, constant vocabulary before choosing any challenge.
    # Process arguments can therefore never reveal a spoken answer.
    filters = ";".join(
        f"flite=text={word}:voice=slt,aresample=48000,apad=whole_len=48000,atrim=end_sample=48000[a{i}]"
        for i, word in enumerate(DIGITS))
    filters += ";" + "".join(f"[a{i}]" for i in range(10)) + "concat=n=10:v=0:a=1"
    raw = subprocess.check_output(
        ["/usr/bin/ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-filter_threads", "1",
         "-f", "lavfi", "-i", filters, "-ac", "1", "-ar", str(RATE), "-f", "s16le", "pipe:1"],
        stderr=subprocess.DEVNULL, timeout=4)
    words = [raw[i * RATE * 2:(i + 1) * RATE * 2] for i in range(10)]
    if len(raw) != RATE * 20 or len(set(words)) != 10 or not all(any(w) for w in words):
        raise RuntimeError("Invalid speech bank")
    return words


def spoken_task():
    # A constant utterance. Neither answer enters a process argument.
    pcm = subprocess.check_output(
        ["/usr/bin/ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-filter_threads", "1",
         "-f", "lavfi", "-i", f"flite=text={SPOKEN_TASK}:voice=slt,aresample=48000",
         "-ac", "1", "-ar", str(RATE), "-f", "s16le", "pipe:1"],
        stderr=subprocess.DEVNULL, timeout=4)
    if not 2 * RATE * 2 <= len(pcm) <= 8 * RATE * 2 or not any(pcm):
        raise RuntimeError("Invalid spoken instruction")
    return pcm + bytes(-len(pcm) % len(SILENT))


def compact_words(words):
    # Preserve every audible sample in the fixed vocabulary, but shorten
    # the quiet gaps between the four words for the single spoken turn.
    tick = len(SILENT)
    segments = [word[14 * tick:78 * tick] for word in words]
    for word in words:
        outside = np.frombuffer(word[:14 * tick] + word[78 * tick:], "<i2").astype(np.int32)
        if np.abs(outside).max() > 100:
            raise RuntimeError("Unexpected speech bank timing")
    return segments


def visual(digits):
    frame = Image.new("L", (WIDTH, HEIGHT), 26)
    draw = ImageDraw.Draw(frame)
    for i, digit in enumerate(digits):
        draw.text((134 + 124 * i, 170), str(digit), font=FONT, anchor="mm", fill=235)
    return frame


def digit_crops(plane):
    return np.stack([plane[100:240:3, x-53:x+53:3] for x in (134, 258, 382, 506)])


class DecodedCheck:
    """Match each received digit against *all* templates before checking truth."""

    def __init__(self, words, ticks=SECONDS * 100, lead=100, instruction=None):
        self.words = words
        self.ticks, self.lead, self.instruction = ticks, lead, instruction
        self.audio = bytearray()
        self.glyphs = np.stack([digit_crops(np.asarray(visual([i] * 4)))[0]
                                for i in range(10)]).astype(np.int16)
        self.video = []
        self.progress = []

    def add(self, kind, raw):
        if kind == "audio":
            if len(self.audio) < len(SILENT) * (self.ticks + 100):
                self.audio.extend(raw)
            return
        if len(self.video) >= self.ticks // 10 + FPS:
            return
        plane = np.frombuffer(raw, dtype=np.uint8, count=WIDTH * HEIGHT).reshape(HEIGHT, WIDTH)
        crop = digit_crops(plane)
        if crop.max() < 90:
            return
        distance = np.abs(crop[:, None] - self.glyphs[None]).mean(axis=(2, 3))
        self.video.append(tuple(distance.argmin(axis=1)) if distance.min(axis=1).max() < 10 else ())
        self.progress.append(int((plane[293, 70:570] > 130).sum()))

    def heard(self):
        # Search independently within each word slot. Downsample after
        # Opus decoding and tolerate a small codec/timestamp delay.
        pcm = np.frombuffer(self.audio, dtype="<i2").astype(np.float32)[::6]
        words = np.stack([np.frombuffer(w, dtype="<i2")[::6] for w in self.words]).astype(np.float32)
        samples = words.shape[1]
        words /= np.linalg.norm(words, axis=1)[:, None]
        matches = []
        for i in range(4):
            start = self.lead * (BLOCK // 6) + i * samples
            observed = pcm[start - 1600:start + samples + 1600]
            if len(observed) != samples + 3200:
                return ()
            length = 32768
            corr = np.fft.irfft(np.fft.rfft(observed, length) *
                                np.fft.rfft(words[:, ::-1], length), length)
            # Padding is a delay search, not part of the candidate word.
            # Scoring against the whole padded interval lets loud adjacent
            # words drown out a perfectly matched quiet one.
            power = np.concatenate(([0.], np.cumsum(observed.astype(np.float64) ** 2)))
            norms = np.sqrt(np.maximum(1., power[samples:] - power[:-samples]))
            peak = (corr[:, samples - 1:samples + 3200] / norms).max(axis=1)
            ranked = peak.argsort()
            if peak[ranked[-1]] < 0.65 or peak[ranked[-1]] - peak[ranked[-2]] < 0.25:
                return ()
            matches.append(ranked[-1])
        return tuple(matches)

    def heard_task(self):
        # Align the *whole* instruction after Opus. Require every voiced
        # section to match, so a prefix or a missing middle cannot pass.
        ref = np.frombuffer(self.instruction, "<i2")[::6].astype(np.float64)
        pcm = np.frombuffer(self.audio, "<i2")[::6].astype(np.float64)
        base = VOICE_LEAD * (BLOCK // 6)
        padded = pcm[base - 1600:base + len(ref) + 1600]
        if len(padded) != len(ref) + 3200:
            return False
        n = 1 << (len(padded) + len(ref) - 1).bit_length()
        corr = np.fft.irfft(np.fft.rfft(padded, n) * np.fft.rfft(ref[::-1], n), n)
        offset = int(corr[len(ref) - 1:len(ref) + 3200].argmax())
        got = padded[offset:offset + len(ref)]
        for a, b in zip(np.array_split(ref, 10), np.array_split(got, 10)):
            if np.dot(a, b) < .80 * max(1., np.linalg.norm(a) * np.linalg.norm(b)):
                return False
        return True

    def verify(self, expected_video, expected_audio):
        progress = self.progress
        ordered = bool(progress) and progress[0] <= 10 and progress[-1] >= 490 and all(
            a < b for a, b in zip(progress, progress[1:]))
        heard = self.heard()
        return {
            "videoFrames": len(self.video),
            "audioSamples": len(self.audio) // 2,
            "ordered": ordered,
            "visualMatch": len(self.video) == self.ticks // 10 and all(x == expected_video for x in self.video),
            **({"instructionMatch": self.heard_task(), "expectedFrames": self.ticks // 10}
               if self.instruction is not None else {}),
            "speechMatch": heard == expected_audio,
            "modalitiesDistinct": expected_audio != expected_video and heard != expected_video and
                                  all(x != expected_audio for x in self.video),
        }


class ChallengeSource:
    def __init__(self, pipeline, gst, finished):
        self.gst = gst
        self.finish = finished
        self.words = bank()
        self.ticks = SECONDS * 100
        # Finish synthesis before the media clock starts. Spawning ffmpeg
        # at the first spoken turn can bunch the first frames together.
        self.instruction = spoken_task()
        self.spoken = None
        self.audio = pipeline.get_by_name("voice_source")
        self._voice_gate = pipeline.get_by_name("voice_gate")
        self.video = pipeline.get_by_name("screen_source")
        self._force_picture = getattr(pipeline, "force_picture", None)
        self._screen_gate = pipeline.get_by_name("screen_gate")
        self._timing = getattr(pipeline, "calculator_timing", None)
        self.used = set()
        self.key = secrets.token_bytes(32)
        self.pair = None
        self.reply_after = None
        self.standby = {"audio": 0, "video": 0}
        self.tick = 0
        self.start = None
        self.check = None
        self.origin = None
        self.picture = self.voice = None
        self.expected = None
        self._editor = None
        self._generation = None
        self._stopped = False
        self._calculator = None
        self._launcher = None
        self._changed_after_clip = False
        self._frame_pushed = None
        self._frame_generation = 0
        self._capture = None
        self._clip_ended = None
        self._clip_count = 0
        self._stream = None
        self._voice_generation = 0
        self._pending_voice = self._verified_voice = self._ended_voice = None
        self._voice_finished = None
        self._continued = False

    def start_stream(self):
        if (self._stopped or self._continued or self._stream is not None or self._generation is not None or
                self._clip_count or self.start is not None or self.used):
            return False
        if self._voice_gate is None or self._voice_gate.get_property("drop"):
            return False
        # Do not retain a backlog of raw samples inside a stalled appsrc.
        self.audio.set_property("max-buffers", 4)
        self.gst.util_set_object_arg(self.audio, "leaky-type", "downstream")
        if (self.audio.get_property("max-buffers") != 4 or
                self.audio.get_property("leaky-type").value_nick != "downstream"):
            return False
        self._stream = ContinuousPCM()
        return True

    def stream_block(self, pcm, captured):
        return self._stream is not None and self._stream.write(pcm, captured)

    def stream_full(self):
        return self._stream is not None and self._stream.full

    def stop_stream(self):
        if self._stream is None:
            return False
        self._stream.close()
        self._voice_gate.set_property("drop", True)
        if not self._voice_gate.get_property("drop"):
            raise RuntimeError("Audio gate did not close")
        # A private image follows this same stream lifetime. Prevent a
        # held or queued picture from outliving permission during close.
        pending = self._frame_pushed is not None
        if self._calculator is not None:
            self._screen_gate.set_property("drop", True)
            if not self._screen_gate.get_property("drop"):
                raise RuntimeError("Calculator gate did not close")
            self._calculator = self._launcher = self._capture = self._frame_pushed = None
        return pending

    def activate(self, generation):
        # Local image lifetime only. Peer and owner enforce the actual
        # channel, permission and readiness boundary before calling here.
        if (self._stopped or self._continued or self._stream is not None or
                self._calculator is not None or self._generation is not None):
            return False
        if self._editor is None:
            module = Path(__file__).resolve().parent.parent / "guest-surface.py"
            if module.is_symlink() or not module.is_file():
                return False
            local = runpy.run_path(str(module))
            if (local["WIDTH"], local["HEIGHT"], local["BAND_HEIGHT"]) != (WIDTH, HEIGHT, 64):
                raise RuntimeError("Mismatched synthetic surface")
            self._editor = local["GuestSurface"]()
        if not self._editor.activate(generation):
            return False
        self._generation = generation
        return True

    def edit(self, generation, action):
        if (self._stopped or type(generation) is not int or self._generation != generation or
                type(action) is not dict):
            return False
        kind = action.get("kind")
        if kind == "click" and action.keys() == {"kind", "x", "y"}:
            return self._editor.click(generation, action["x"], action["y"])
        if kind == "insert" and action.keys() == {"kind", "text"}:
            return self._editor.insert(generation, action["text"])
        if kind == "key" and action.keys() == {"kind", "name"}:
            return self._editor.key(generation, action["name"])
        return False

    def band(self, generation):
        if self._stopped or type(generation) is not int or generation != self._generation:
            return None
        data = self._editor.pixels(generation)
        if type(data) is not bytes or len(data) != BAND:
            raise RuntimeError("Invalid synthetic surface dimensions")
        return data

    def interrupt(self, generation):
        if (self._stopped or type(generation) is not int or self._generation != generation
                or not self._editor.interrupt(generation)):
            return False
        self._generation = None
        return True

    def stop(self):
        if self._stopped:
            return
        self._stopped = True
        self.stop_stream()
        if self._timing is not None:
            self._timing.stop()
        if self._editor is not None:
            self._editor.stop()
        self._discard_voice()
        self._generation = self.start = self.expected = self.picture = None
        self._calculator = self._launcher = self._frame_pushed = self._clip_ended = None
        self._capture = None
        self._changed_after_clip = False
        self.check = self.pair = self.reply_after = None
        self.spoken = None
        self._voice_finished = self._pending_voice = self._verified_voice = self._ended_voice = None
        self.used.clear()
        self.key = None

    def _discard_voice(self):
        if isinstance(self.voice, bytearray):
            self.voice[:] = bytes(len(self.voice))
        self.voice = None

    def calculator_frame(self, pixels, pushed, *, capture=None, captured_ns=None):
        # A live desktop submits a complete I420 picture. The separate
        # recorded trial supplies a single luma plane. Never take a path.
        desktop = (self._stream is not None and type(captured_ns) is int and
                   type(pixels) is bytes and len(pixels) == WIDTH * HEIGHT * 3 // 2)
        if (self._stopped or (self._stream is not None and self._stream.closed) or
                self._generation is not None or self._frame_pushed or
                self.picture is not None or self.expected is not None or self.used or
                type(pixels) is not bytes or (not desktop and len(pixels) != WIDTH * HEIGHT) or not callable(pushed)):
            return False
        if not desktop and np.ptp(np.frombuffer(pixels, np.uint8)) < 16:
            return False
        if self._timing is not None:
            self._timing.acquire(self._frame_generation + 1, captured_ns)
        elif captured_ns is not None:
            return False
        if not desktop and self._clip_count == 0:
            self._launcher = pixels
        # A clock alone can never release the second clip. The host
        # separately verifies an open observation from the fixture.
        if self._clip_count == 1 and self._clip_ended is None:
            self._changed_after_clip = pixels != self._launcher
        self._calculator = pixels if desktop else pixels + NEUTRAL
        self._frame_generation += 1
        if self.origin is not None and self._force_picture is not None and self._frame_generation == 1:
            self._force_picture((self.tick + 9) // 10 * 10 * TICK_NS)
        self._capture = capture
        self._frame_pushed = pushed
        return True

    def begin_clip(self, pcm, ended):
        # A single explicitly selected clip, never a file, transcript or
        # autoplay queue. The owner requires a new visible state for clip 2.
        if (self._stopped or self._stream is not None or self._calculator is None or
                self._frame_pushed or self.start is not None or
                self._clip_count >= 2 or (self._clip_count == 1 and not self._changed_after_clip) or
                type(pcm) is not bytes or not callable(ended) or
                not 2 <= len(pcm) <= 7 * RATE * 2 or len(pcm) % 2 or pcm.startswith(b"RIFF")):
            return False
        self._clip_count += 1
        self._clip_ended = ended
        self.start = (self.tick + 9) // 10 * 10
        self.ticks = VOICE_LEAD + (len(pcm) + len(SILENT) - 1) // len(SILENT) + VOICE_TAIL
        self.voice = bytearray(self.ticks * len(SILENT))
        offset = VOICE_LEAD * len(SILENT)
        self.voice[offset:offset + len(pcm)] = pcm
        return True

    def fresh(self):
        if len(self.used) >= 9000:
            raise RuntimeError("Challenge pool exhausted")
        while True:
            value = tuple(map(int, str(1000 + secrets.randbelow(9000))))
            tag = hmac.digest(self.key, bytes(value), "sha256")
            if tag not in self.used:
                self.used.add(tag)
                return value

    def begin(self, audit, *, voice=False, spoken=None, finished=None):
        if (self._stopped or self._continued or self._stream is not None or self.start is not None or
                self._calculator is not None):
            return False
        words = compact_words(self.words) if voice else self.words
        prefix = (SILENT * VOICE_LEAD + self.instruction + SILENT * VOICE_GAP) if voice else SILENT * 100
        tail = VOICE_TAIL if voice else 100
        code, speech = self.fresh(), self.fresh()
        self.picture = visual(code)
        utterance = prefix + b"".join(words[d] for d in speech)
        end = len(utterance) // len(SILENT)
        self.ticks = (end + tail + 9) // 10 * 10
        self.voice = utterance + SILENT * (self.ticks - end)
        self.expected = (code, speech)
        self.check = DecodedCheck(words, self.ticks, len(prefix) // len(SILENT),
                                  self.instruction if voice else None) if audit else None
        # Start together on the next complete video frame.
        self.start = (self.tick + 9) // 10 * 10
        if voice and not audit and self._force_picture is not None:
            self._force_picture(self.start * TICK_NS)
        self.pair = None if audit else hmac.digest(self.key, bytes(code + speech), "sha256")
        self.reply_after = self.start + end
        self.spoken = spoken if voice and not audit else None
        self._pending_voice = self._verified_voice = self._ended_voice = self._voice_finished = None
        if voice and not audit:
            self._voice_generation += 1
            self._pending_voice = self._voice_generation
            self._voice_finished = finished
        return True

    @property
    def voice_generation(self):
        return self._pending_voice

    def compare(self, digits):
        # Compare one candidate only, after all speech has gone through the
        # source. No lookup by position, expected code or per-digit result.
        if self.pair is None or self.tick < self.reply_after:
            return False
        tag, self.pair = self.pair, None
        if self.start is None:
            self.picture = None
        matched = hmac.compare_digest(tag, hmac.digest(self.key, bytes(map(int, digits)), "sha256"))
        if matched:
            self._verified_voice = self._pending_voice
        return matched

    def continue_to_calculator(self, generation):
        # Even the private owner cannot supply a match or end flag. Both
        # must have actually occurred for this exact source generation.
        if (self._stopped or self._continued or type(generation) is not int or generation <= 0 or
                generation != self._pending_voice or generation != self._verified_voice or
                generation != self._ended_voice or self.start is not None or self.pair is not None or
                self._stream is not None or self._generation is not None or self._calculator is not None or
                self.expected is not None or self.voice is not None or self.picture is not None):
            return False
        self._continued = True
        self._pending_voice = self._verified_voice = self._ended_voice = self._voice_finished = None
        self.spoken = self.reply_after = self.key = None
        self.used.clear()
        return True

    def capture(self, kind, raw):
        if self.check is not None:
            self.check.add(kind, raw)
        elif self.start is None:
            if kind == "audio":
                samples = np.frombuffer(raw, dtype="<i2").astype(np.int32)
                if np.abs(samples).max() > 32:
                    raise RuntimeError("Unexpected standby speech")
            else:
                plane = np.frombuffer(raw, dtype=np.uint8, count=WIDTH * HEIGHT)
                # The entire ordinary standby must still be flat. In an
                # active editor verify its band separately, then enforce the
                # identical blank check across all remaining rows.
                band = self.band(self._generation)
                if band is not None:
                    expected = np.frombuffer(band, dtype=np.uint8)
                    if np.abs(plane[:BAND].astype(np.int16) - expected).mean() > 6:
                        raise RuntimeError("Unexpected editor pixels")
                    plane = plane[BAND:]
                if int(plane.max()) - int(plane.min()) > 8:
                    raise RuntimeError("Unexpected standby picture")
            self.standby[kind] += 1

    def push(self, source, raw, duration):
        buf = self.gst.Buffer.new_allocate(None, len(raw), None)
        buf.fill(0, raw)
        buf.pts = self.tick * TICK_NS
        buf.duration = duration * TICK_NS
        if source.emit("push-buffer", buf) != self.gst.FlowReturn.OK:
            raise RuntimeError("Synthetic media stopped")

    def waiting_for_reply(self):
        return (self.picture is not None and self._pending_voice is not None and
                self.pair is not None and self.tick >= self.reply_after)

    def video_frame(self, i):
        if not self._stopped and self._calculator is not None:
            return self._calculator
        raw = BLANK
        if not self._stopped and self.picture is not None and (0 <= i < self.ticks or self.waiting_for_reply()):
            draw = ImageDraw.Draw(self.picture)
            draw.rectangle((70, 290, 569, 297), fill=56)
            if 0 <= i < self.ticks:
                draw.rectangle((70, 290, 70 + (i // 10) * 499 // (self.ticks // 10 - 1), 297), fill=206)
            else:
                # Keep the same generated desktop on screen while listening.
                # Animate only the progress strip, never the requested digits.
                left = 70 + ((self.tick - self.reply_after) // 10 * 10) % 460
                draw.rectangle((left, 290, left + 39, 297), fill=206)
            raw = self.picture.tobytes() + NEUTRAL
        band = self.band(self._generation)
        # Compose onto a fresh frame. Never stamp edits into the retained
        # digit picture or carry a previous generation into the next frame.
        return raw if band is None else band + raw[BAND:]

    def pump(self):
        if self.origin is None:
            self.origin = time.monotonic_ns()
        due = (time.monotonic_ns() - self.origin) // TICK_NS
        if due - self.tick > 100:
            raise RuntimeError("Synthetic source missed its clock")
        while self.tick <= due:
            i = -1 if self.start is None else self.tick - self.start
            active = 0 <= i < self.ticks
            if self._stream is None:
                audio = self.voice[i * BLOCK * 2:(i + 1) * BLOCK * 2] if active else SILENT
                self.push(self.audio, audio, 1)
            else:
                audio = self._stream.next_block()
                try:
                    self.push(self.audio, audio, 1)
                finally:
                    if audio is not SILENT:
                        audio[:] = SILENT
            if self.tick % 10 == 0:
                if self._calculator is not None and self._timing is not None:
                    self._timing.submit(self.tick * TICK_NS, self._frame_generation)
                if self._capture is not None:
                    self._capture(self.tick * TICK_NS, self._frame_generation)
                frame = self.video_frame(i)
                if ((active or self.waiting_for_reply()) and self.picture is not None and
                        self._calculator is None and self._timing is not None):
                    self._timing.generated(self.tick * TICK_NS, time.monotonic_ns())
                self.push(self.video, frame, 10)
                if self._frame_pushed:
                    ready, self._frame_pushed = self._frame_pushed, None
                    ready()
            self.tick += 1
            if self.spoken and self.tick == self.reply_after:
                done, self.spoken = self.spoken, None
                done()
            if i >= self.ticks + 35:
                report = self.check.verify(*self.expected) if self.check else None
                self._discard_voice()
                if not self.waiting_for_reply():
                    self.picture = None
                self.start = self.expected = self.check = None
                if self._pending_voice is not None:
                    self._ended_voice = self._pending_voice
                    if self._voice_finished is not None:
                        finished, self._voice_finished = self._voice_finished, None
                        finished(self._ended_voice)
                if self._clip_ended:
                    ended, self._clip_ended = self._clip_ended, None
                    ended()
                if report is not None:
                    report["distinctCodes"] = len(self.used)
                    self.finish(report)
        return True
