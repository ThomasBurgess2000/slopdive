# Verify the Linux Codex test UI with generated media

This is a single-window check in the [disposable host](README.md#linux-codex-host-fixture).
The renderer starts a supervised Linux process, displays decoded frames
and the measured audio level, requests interruption, stops the process,
and starts a fresh one. It stops the second process before quitting.
The installed archives are read-only. The test uses the existing private
Xvfb, home, PID, IPC and network namespaces.

## Reproduce offline

Use the [pinned Mac callback input](README.md#renderer-and-shutdown-checks),
the matching Linux Codex package, and an existing private cache containing
the two pinned Rust archives from [the native build](NATIVE-VIDEO.md#build-inputs).
The compact Mac input is also accepted. Set `MAC_WEBVIEW_ASAR` to that file
and `SKYDIVE_MEDIA_CACHE` to the owned mode-0700 cache directory. Export both
variables before the test. The paths must be accessible in the approved
test environment. The build needs GCC, libasound2-dev and the existing
GStreamer plugins, including videotestsrc. No network fetch is made.

```sh
./src/scripts/skydive-linux/run-native-video build-output "$SKYDIVE_MEDIA_CACHE"
node --test src/scripts/skydive-linux/test-local-media.mjs
```

The build compiles the existing [Rust playback implementation](native-playback.rs)
through a small [C ABI adapter](local-output.rs) in isolated temporary RAM.
The test skips when either input variable is missing. A skip provides no
evidence. To keep the 18 panel crops, use the underlying runner and a new
output directory instead of the test command.

```sh
node src/scripts/skydive-linux/run-host.mjs --renderer "$MAC_WEBVIEW_ASAR" \
  --local-media "$SKYDIVE_MEDIA_CACHE" --views "$NEW_DIRECTORY"
```

## What is measured

1. The existing [renderer driver](renderer-patch.mjs) clicks the visible
   Start and Stop buttons with the hash-checked callbacks. Interrupt is
   a fixture-only button. All clicks go through the disposable window's
   RPC connection. The host uses the [local session controller](local-session.mts)
   with synthetic readiness events. The second start reverses their order
   and exercises stale notifications.
2. [The child](local-media.py) uses the existing [GStreamer adapter](linux_adapter.py)
   with a generated moving ball at 640×360 and a 440 Hz tone at 48 kHz.
   H.264 and Opus are encoded, RTP packetized and decoded in memory in
   that child. There are no UDP sockets or forwarding services in the
   media path. The renderer polls for 128×72 decoded previews. Each
   observation requires six new frames, at least 9,600 new audio samples,
   advancing timestamps and changing pixels.
3. Electron captures the private test panel only. The verifier compares
   each visible preview pixel to the child's decoded RGB data, with a
   maximum allowed error of three levels. Idle previews must be blank.
   The meter reads the last 100 ms of signed 16-bit PCM written to the
   ALSA file plugin backed by a null device. A parallel unmuted control
   must still contain the tone while playback is muted.
4. Interrupt drops the output queue and writes silence synchronously.
   The child continues decoding for three more renderer observations.
   The playback audit compares every sample to the control before the
   cut and requires every post-cut sample to be zero. Stop checks for
   inactive streams, explicit acknowledgement, successful exit and an
   empty child tree. Restart requires a new process, a fresh sample
   sequence and nonzero playback. Both stops must reset the UI.
5. [The regression test](test-local-media.mjs) also rejects eleven
   corrupted observations, including a missing interruption, stale
   timestamps or previews, a silent control, one leaked sample, and a
   restarted process that remains muted.

## the reference machine results on 15 December 2026

The captured run on Linux Codex 26.1212.32238 produced the following
measurements. PIDs are local to this run's isolated namespace.

| Measurement | Initial start | Restart |
| --- | ---: | ---: |
| Media child PID | 430 | 525 |
| Decoded video frames | 68 | 33 |
| H.264 RTP packets in memory | 416 | 203 |
| Opus RTP packets in memory | 114 | 55 |
| Active output samples matching the decoder | 69,120 | 48,000 |
| Nonzero control samples after mute | 40,320 | 4,800 |
| Zero output samples after mute | 40,800 | 5,280 |
| Leaked samples | 0 | 0 |

During interruption, the preview advanced from frame 49 to 57 to 65.
The corresponding control peaks were 3,291, 3,294 and 3,294. Playback
was zero in every window. The interrupt acknowledgement took 11.110 ms.
The restart produced a peak of 3,299 on its first measured window.
All 11 live previews matched the decoded frame exactly. The seven idle
previews contained only the specified background. Both stops cleared the
display. The whole sandbox payload finished 4,242 ms after the final quit.
The input archive hashes were unchanged. A second full command with the
final regression checks also passed.

The tested playback library SHA-256 was
`caad1b08ecb39ee1f30c3a9188317af7d8231183f852a74e39d4f7eaace0cbbd`.
No system packages, permissions or service settings were changed.

## Boundary

This verifies actual generated media and virtual playback from test UI
clicks. The readiness signals are local, and the previews are sampled
frames. The test does not measure speaker latency or physical input.
The separate [native WebRTC session](NATIVE-SESSION.md) remains standalone.
Combining that transport with the host requires an approved test entry
point where the actual Codex child is already permitted to create and
use UDP sockets on private loopback. Earlier child probes returned
`EACCES` for IPv4 and IPv6. This check neither attempts that connection
nor establishes live Skydive compatibility.
