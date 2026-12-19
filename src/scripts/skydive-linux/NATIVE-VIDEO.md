# Native Linux video capture and local WebRTC transport

[run-native-video](run-native-video) compiles [native-video.rs](native-video.rs),
[native-transport.rs](native-transport.rs), [native-av.rs](native-av.rs)
and [native-playback.rs](native-playback.rs)
against LiveKit's public Rust bindings and Linux WebRTC distribution.
The program follows the media path in the
[upstream screensharing example](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/examples/screensharing/src/lib.rs)
and observes frames locally. The raw `test` command uses a single local track.
The `transport` command adds a pair of WebRTC peer connections, a software
encoder, encrypted loopback packets and a decoder. The [`av` command](NATIVE-AV.md)
adds Opus, paired timing checks and a sender shutdown test. The
[`playback` test](NATIVE-PLAYBACK.md) checks interruption, restart and
quit at a virtual ALSA output. All modes run without a room, the Mac
application, an account or a real desktop.

## Reproduce on x86-64 Linux

Tested on Ubuntu 24.04.4 with Python 3.12, Bubblewrap, Xvfb, xauth,
xsetroot, system C/C++ development headers, pkg-config, GLib/GIO, X11,
DRM, GBM and libasound2-dev. Allow at least 8 GiB available RAM for building. Use a
private cache on a filesystem where executables are allowed. The fetch
requires 1 GiB free and uses about 402 MiB. The build uses a separate
5 GiB temporary memory filesystem for expanded sources and tools.

```sh
/usr/bin/python3 -IB src/scripts/skydive-linux/test-workspace.py --ram video
```

This one-shot suite owns its private RAM workspace and removes it on
success or failure. For repeated checks across sessions, use a deliberately
retained, private disk cache instead. The individual commands below use
the existing directory supplied in `SKYDIVE_MEDIA_CACHE`.

```sh
cache=${SKYDIVE_MEDIA_CACHE:?Choose a private disk cache for reuse}
runner=./src/scripts/skydive-linux/run-native-video
"$runner" fetch "$cache"
"$runner" build "$cache"
"$runner" test "$cache"
"$runner" transport "$cache"
"$runner" av "$cache"
"$runner" playback "$cache"
"$runner" session "$cache"
```

Only `fetch` accesses public HTTPS archives. It validates hashes and
retrieves the 280 crates in the upstream lockfile's media dependency
closure across target platforms. Subsequent steps work offline. The
caller owns any explicitly supplied reusable cache.

`build` verifies the inputs again, unpacks them in an isolated namespace
and narrows the temporary workspace to `libwebrtc`, `webrtc-sys`,
`webrtc-sys-build` and this executable. The runner sets a single factory
option in the temporary C++ binding as described below. Cargo resolves
the reduced lock from a local directory.
The runner checks its SHA-256 before running `cargo build --frozen`.
The [combined session check](NATIVE-SESSION.md) also requires Node 22.22.1
or compatible TypeScript support. The result and provenance go in
`$cache/elf-session`. No system Rust installation
is required. The binary hash identifies a particular build. It is not a
claim of bit-for-bit reproducibility on other machines.

All tests verify the source and ELF hashes and use a fresh Bubblewrap
namespace with a private home, network, IPC, process tree and X11 socket
directory. Only the executable and system runtime files are exposed.
The Rust code checks the display number, Xvfb command, X authority path,
screen geometry, loopback-only network and absence of Wayland before
capturing. The only pixels generated are solid red, green and blue on the
private 640×360 display. No pixels are saved.

## Build inputs

- [LiveKit Rust SDKs](https://github.com/livekit/rust-sdks/tree/139359b7bbf9a57d8caa9a70cf269653c399fd70)
  at `139359b7bbf9a57d8caa9a70cf269653c399fd70`, with
  [Rust 1.97.1](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/rust-toolchain.toml).
  The runner pins the compiler, standard library and Cargo archives from
  the [Rust manifest](https://static.rust-lang.org/dist/channel-rust-1.97.1.toml).
- [WebRTC tag selected by the SDK](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/webrtc-sys/build/src/lib.rs#L31)
  and [Linux x64 release](https://github.com/livekit/rust-sdks/releases/tag/webrtc-a6e4448)
  `webrtc-linux-x64-release.zip`, SHA-256
  `f132b5744dc5b3d0a4a5cf5e06b8331a0a71fc955e73901cacb9f0ca027031fa`.
  The public prebuilt `libwebrtc.a` is linked statically. The Rust and
  C++ bindings are built locally. The archive enables X11 and PipeWire.
- The archive's `webrtc.ninja` names Chromium Clang
  `llvmorg-23-init-10931-g20b6ec66-11`. The archive hash comes from
  [Chromium's DEPS](https://chromium.googlesource.com/chromium/src/+/refs/tags/150.0.7871.46/DEPS).
  The matching hermetic libc++ requires Clang 21 or later.
- The runner contains the individual hashes, URLs and reduced lock digest.
  No third-party binaries or source archives are checked into the repository.

## Raw track check

The [Linux capturer](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/webrtc-sys/src/desktop_capturer.cpp)
reads the Xvfb display. LiveKit's
[libyuv helper](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/webrtc-sys/include/livekit/yuv_helper.h#L93-L106)
converts BGRA bytes to I420 using the reported row stride. The program
checks expected luma and chroma with a two-level rounding allowance,
then calls [NativeVideoSource::capture_frame](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/libwebrtc/src/video_source.rs#L86-L100).
It uses the factory only to create a local video track. A
[NativeVideoStream](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/libwebrtc/src/video_stream.rs)
sink must receive each frame with the correct dimensions, advancing
timestamps and exactly matching Y, U and V planes. The test rejects
unrelated initial black frames and does not count source acceptance alone.

## Encoded transport check

The original WebRTC build gathered zero UDP candidates in the isolated
network namespace. Its default network ignore mask excludes loopback.
The Rust API does not expose this factory setting. In the temporary copy of
[LiveKit's peer factory](https://github.com/livekit/rust-sdks/blob/139359b7bbf9a57d8caa9a70cf269653c399fd70/webrtc-sys/src/peer_connection_factory.cpp#L214-L221)
the runner calls `SetOptions` with
`network_ignore_mask = ~webrtc::ADAPTER_TYPE_LOOPBACK`. It checks both
the original and modified file hashes. Bubblewrap still exposes only
loopback, with no external interfaces, host desktop or account data.

The test creates two public WebRTC peers with no ICE servers. It exchanges
offer, answer and UDP host candidates in memory. The only sender is the
capture track. The only sink reads the other peer's incoming video track.
The test requests H.264 and the software backend and checks the results
from both peers' RTCStats reports. No application signaling server,
vendor protocol, FFmpeg command or GStreamer loop is involved.

- Resolve each RTP stream's codec ID in that peer's statistics. Match H.264
  payload type, 90 kHz clock, SSRC, successful loopback UDP candidate pairs,
  connected DTLS and the same SRTP cipher.
- Require OpenH264 encoding, FFmpeg decoding inside WebRTC, keyframes,
  at least six frames encoded and decoded, equal nonzero RTP packet and
  payload byte counts, and no reported RTP packet loss. After the last
  frame, sample both reports concurrently every 180 ms. Require identical
  packet and payload totals across peers and two successive reports,
  within eight seconds. A single read was unreliable because WebRTC could
  continue sending padding after the picture stopped changing.
- Capture red, green and blue twice in order. Require increasing decoded
  frame timestamps and check all visible Y, U and V samples in each
  decoded frame against the expected colour. Allow at most 12 levels of
  error for lossy video. Also require the next colour to fail that check.
  Only initial black keepalives before the first colour may be skipped.
  The WebRTC counters can include these extra frames. The packet and
  payload totals apply to the video RTP streams. They exclude traffic
  such as ICE negotiation and the DTLS handshake.
- Verify both peer connections close. The runner requires a zero exit
  and the matching success marker.

These modes cover a private X11 display. They do not exercise Wayland,
physical display capture, GPU acceleration, external networking, remote
input, or a Skydive session. The public upstream pin identifies this build.
The specific source revision bundled by Skydive has not been established.

### Failure checks

In a separate scratch build, changing the expected first decoded colour
from red to green caused a maximum error of 205 and a failing exit.
Withholding the second frame at the source caused the two-second receive
timeout. Restoring the ordinary inputs passed. Each normal run also checks
that the next colour in the sequence would be rejected for the current
decoded frame.

Before the synchronized stats check, one of twelve repeats read 51 sent
and 52 received packets even though all six colours matched. During a
diagnostic run the sender and receiver both advanced from 51 to 160 RTP
packets with no change in the 6,138 payload bytes. The test waits for
stable counts and retains strict equality and zero reported loss.

### Original video transport results on the reference machine, 15 December 2026 (7fbb125)

The clean build reused the verified public archives without a download.
All 12 `transport` runs exited zero in fresh namespaces. The original
unencoded `test` also passed with this executable.

| Observation | Result |
| --- | --- |
| Selected endpoints | Both peers reported UDP on `::1` only |
| Active codec | H.264, payload type 103, 90 kHz |
| Encoder and decoder | OpenH264 software encoder and WebRTC's FFmpeg decoder |
| Encryption | DTLS connected, `AES_CM_128_HMAC_SHA1_80` SRTP |
| Test content | 72 of 72 colour frames matched, increasing timestamps in every run |
| Largest absolute difference from expected Y, U or V | 1 level out of 255 |
| RTP packets sent and received | 1,970 each, zero reported loss |
| RTP payload | 6,138 bytes per run, 73,656 bytes total |

Each run reported eight encoded and eight decoded frames in RTCStats.
The receiving sink delivered one initial black frame before the six
measured colour frames. WebRTC may send startup frames before the sink
observes them. The six measured frames per run are the only ones counted
as verified content. Ten runs reported 160 packets each, one 184 and one
186. OpenH264 automatically adjusted the parameter-set ID strategy and
disabled adaptive quantization and background detection for screen content.
These synthetic colours do not establish motion quality, bitrate, latency
or frame rate on a desktop.

| Build record | SHA-256 |
| --- | --- |
| Capture and raw test source | `ac343b2d9969f3e985172be77d5914181d3c972e06148fb4051bc7b9f11b7a96` |
| Transport source | `f055c8a7f607492bbdb54c4979a02cc95cfab0e29ac4fa3015c0ecbd59831172` |
| Original LiveKit factory | `b85af7cbf7c0baf4e463e661a4dc455d8f5435d2d7f76d53d1dbb432a100a110` |
| Loopback factory | `e23b59a5f6b5126ce5cffd39bcfc2e5341c0e724504d86f98d2fe38f4346fa17` |
| Tested Linux executable | `02583faf3f2c5fa16dc9a77f04aab8327b0f4a419fb57c5ecfa806845ba15018` |

## Original raw build on the reference machine, 15 December 2026 (f972b8b)

The clean build compiled `libwebrtc 0.5.0`, `webrtc-sys 0.4.0` and
`webrtc-sys-build 0.3.22` with Rust 1.97.1 and Chromium Clang 23. The
build reported missing VA-API and CUDA development headers. No hardware
encoder was needed for this raw-frame path.

Three independent Xvfb launches each produced three accepted captures and
three matching local sink frames. Each capture had a 2,560-byte BGRA stride.
The converted planes contained the following values throughout each frame.

| Generated colour | Y | U | V |
| --- | ---: | ---: | ---: |
| Red | 82 | 90 | 239 |
| Green | 144 | 54 | 34 |
| Blue | 41 | 239 | 110 |

All nine sink frames matched the source planes byte for byte, with increasing
timestamps within each run. Each launch saw only loopback. ELF inspection
confirmed x86-64 Linux code and the symbols `ScreenCapturerX11::CaptureFrame`,
`DesktopCapturer::OnCaptureResult`, `ARGBToI420` and
`VideoTrackSource::on_captured_frame`.

| Build record | SHA-256 |
| --- | --- |
| Test source | `031d14985a32f6017101963e0323873e939fecc97891abed5a5752f1f90c1d3f` |
| Reduced Cargo lock | `4972fcea03610311d4e015df49bbc4d98fb2418284a5c95d896cf62545764d0b` |
| WebRTC static library | `538c526a1e160456d1be12c6c89e7750e8cee7e34cea52de48405958f1632b72` |
| Tested Linux executable | `3bbdf188cbd6eb1bb6702e5bd5ab9926039d252138c06ce220f9ca5ed28f3c8d` |
