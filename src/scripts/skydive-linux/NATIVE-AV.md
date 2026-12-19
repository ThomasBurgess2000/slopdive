# Opus and H.264 over private Linux WebRTC

The [audio/video test](native-av.rs) adds a generated audio track to the
[existing pair](native-transport.rs). The peers share a process, an isolated
network namespace and a monotonic clock. No external interface, STUN or TURN
server, vendor service, real screen, microphone or speaker participates.

## Repeat

Follow the [build instructions and pins](NATIVE-VIDEO.md#reproduce-on-x86-64-linux).
Use the same private cache for all commands. If the archives are already
present, skip the fetch. After building this revision the test command is

```sh
./src/scripts/skydive-linux/run-native-video av "$cache"
```

The runner checks the source and executable hashes in `$cache/elf-session/build.json`
before each test. Each invocation creates a new Bubblewrap sandbox and
private Xvfb display. The `test` and `transport` commands remain the
independent raw and encoded video regressions.

## What counts as a pass

- LiveKit's [NativeAudioSource](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/libwebrtc/src/audio_source.rs)
  receives manually generated 480-sample mono blocks at 48 kHz. The
  [audio device module](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/webrtc-sys/src/adm_proxy.cpp)
  runs synthetic playout. Recording and platform playout are explicitly
  disabled. The test checks that the namespace contains no `/dev/snd`.
- Two distinct RTP streams must share the transport. Both peers must
  report active Opus at 48 kHz and H.264 at 90 kHz, matching payload
  types, successful loopback UDP candidate pairs, connected DTLS and
  matching SRTP ciphers. Require at least 80 audio packets sent and
  at least 80 received on the one-way stream, at least two seconds
  of receiver sample accounting, less than 10% concealed samples and
  zero reported packet loss. Active sender and receiver snapshots can
  differ by packets in flight. Final totals use the receiver after drain.
- The receiver's [NativeAudioStream](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/libwebrtc/src/audio_stream.rs)
  supplies decoded 10 ms PCM blocks. The test projects each block onto
  sine and cosine at 500, 1,100 and 1,700 Hz. A detected tone must exceed
  1,000 in signed 16-bit amplitude and three times the other two bins.
  The expected tone must win in more than half the window, with at least
  ten matching blocks and three consecutive matches.
- The associated red, green and blue screen captures run twice in order.
  Every received frame must match across its visible I420 planes within
  12 component levels and have an increasing decoded timestamp. Initial
  black keepalives do not count. The test checks OpenH264 encoding and
  FFmpeg decoding from WebRTC statistics.

## Timing and stop boundaries

Audio blocks lack an embedded sender timestamp in this API. The test
timestamps the first generated block for each tone, the first block of
three consecutive matching decoded blocks, the corresponding video
submission and the receiver's video delivery. All times are measured
at application calls or stream polls using one monotonic clock.

```text
offset = (audio delivered - audio submitted) - (video delivered - video submitted)
```

Positive offsets mean audio arrived later. The fixture requires input
skew within 40 ms and an absolute offset within 150 ms. Timing includes
10 ms audio granularity, queueing and local scheduling. These six markers
per run do not measure physical lip sync, long-run clock drift or WAN latency.

The sender closes while the last tone is playing. The receiver remains
open. The generator then switches to 500 Hz and keeps submitting audio.
Three more generated display captures must be rejected by the video
source. The receiver's RTP stream IDs, packet counts, payload bytes and
video decode count must remain unchanged at two reads separated by at
least one second, starting 350 ms after close. No extra video frame or
new 500 Hz tone may reach the sinks.

An early run still had a fading output with a block RMS of 145 after
350 ms. The check now measures the tail directly. The previous tone must
disappear within 350 ms, the last nonzero PCM block must occur before
800 ms, and at least 40 subsequent 10 ms blocks must contain only zeros.
The test distinguishes transport shutdown from immediate local muting.
The current version also verifies [the virtual playback output](NATIVE-PLAYBACK.md)
separately while retaining the original decoded-sample checks.

## Original the reference machine results on 15 December 2026 (8ed849c)

Per-run measurements record the six corrected
offsets in microseconds, final receiver counters, active audio samples,
post-close submissions and the observed tail for each fresh namespace.

| Measurement | Observed |
| --- | --- |
| Paired runs | 12/12 passed, 72/72 matched tone and colour markers |
| Active payloads and cipher | Opus 111, H.264 103, AES_CM_128_HMAC_SHA1_80 over UDP on ::1 |
| Receiver RTP after drain | 1,462 audio packets, 680 video packets, zero reported loss |
| Active audio samples | 1,458,240 total, 44,342 concealed, about 3.04% |
| Corrected audio minus video | Median +27.893 ms, range +14.218 to +50.158 ms |
| Last detected tone after close | 190.964 to 251.745 ms |
| Last nonzero PCM block after close | 540.915 to 601.667 ms |
| Receiver counters unchanged | At least 1.131 s in every run |
| Post-close challenge | 147–151 generated audio blocks and three rejected video frames per run |
| Separate video regressions | 12/12 H.264 runs, 72 matches and 1,970 RTP packets each way. Raw check 3/3 frames |

Zero reported network loss can coexist with concealment. The audio
receiver synthesized some samples during active playout. The counters
alone do not establish why. The synthetic sink continued returning
silent blocks after media delivery ended. A product needing instant
silence would have to control receiver output separately.

In disposable negative controls, rotating the tones failed the decoded
tone check. Inserting 14 silent blocks before the first tone produced a
+162.248 ms offset and failed timing. Leaving the sender open with audio
running increased the receiver's audio count from 140 to 196 and failed
the stop check. The original inputs passed again.

The build reused the [pinned LiveKit revision](https://github.com/livekit/rust-sdks/tree/139359b7bbf9a57d8caa9a70cf269653c399fd70)
and [WebRTC archive](https://github.com/livekit/rust-sdks/releases/tag/webrtc-a6e4448).
The x86-64 ELF includes `opus_encode`, `opus_decode` and WebRTC's Opus
wrapper functions. The active stream statistics and decoded tone checks
establish execution of the Opus path. This exercise provides no evidence
of Skydive service access or compatibility.

| Build input or output | SHA-256 |
| --- | --- |
| Audio/video source | `924898467b1514dfbafcd71d3ad222b2dcdc681551ddfa54137f6a738f1db774` |
| Shared transport source | `cb23ca99402ed5a8a3309f67592d2bd29cbb2c1e429e3e8c8e8bc99451f9bba7` |
| Capture and test entry | `18a4b600979b8c24a4e3f35fd5a79911a63c0bd5f42adefc8aed8f0a47c801e3` |
| Linux executable | `43491620d8907ed481dff43b752422d265a4b9f9dc25fda4268e56f689021d62` |
