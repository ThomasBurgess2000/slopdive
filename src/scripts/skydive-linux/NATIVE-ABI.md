# Skydive native portability check

The Mac app cannot start under the Linux loader. Two offline checks now
execute portions of the pinned Apple Silicon machine code on Linux, including
the bundled WebRTC Opus encoder. Live service exchanges in this project were
recorded by the Linux guest. The Mac tests never make a network connection.

## What requires macOS 26

The desktop shell targets macOS 13, Skydive and its helper target 26, and
the bundled LiveKitWebRTC library targets 11. Those are deployment minima.
The [native checker](connection/verify-mac.py) verifies these specific paths
in the pinned Skydive executable.

- At `ae4a60` the app loads AppKit's `NSGlassEffectView` and sets the frame,
  corner radius and content view. Apple describes this view in its
  [WWDC25 AppKit session](https://developer.apple.com/videos/play/wwdc2025/310/).
  This is evidence of a macOS 26 UI dependency. It does not explain every
  reason for the OS minimum.
- At `9ed5c–9eddc` one ScreenCaptureKit path disables system audio, enables
  microphone capture, selects the microphone device and registers its output.
  Apple introduced those microphone APIs at
  [WWDC24](https://developer.apple.com/videos/play/wwdc2024/10088/).
- At `be01c4–be0390` the connection uses the native LiveKit factory with a
  custom audio device. [Safari 26's WebRTC changes](https://webkit.org/blog/17333/)
  describe a web API. WebKit is linked by the outer app. No browser transform
  constructor or getUserMedia call was identified in the native peer path.
  Its native H.264 preference list explicitly keeps available RTX entries.

## Executing the pinned codec offline

[verify-mac-opus.py](connection/verify-mac-opus.py) runs the actual framework
encoder creation, encoding and DTX query instructions. It uses Unicorn 2,
only the pinned ARM64 image, bounded private memory, and a small set of
memory and math functions. Unexpected imports fail the run. It requires
an offline namespace without real audio or input devices and with only
loopback, the sibling challenge generator, FFmpeg with Flite, NumPy,
Pillow, DejaVu Sans Mono and a Linux Opus decoder. Within that environment
run `python3 -IB verify-mac-opus.py /path/to/LiveKitWebRTC`.

The test supplies fresh generated PCM for each channel layout. A separate
Linux decoder must recover the entire instruction and four spoken digits
from each channel. It checks whether the codec's DTX status differs from
the packet-size classifier on this input. An optional second argument names
an empty private output directory for the synthetic codec packets. Each
20 ms packet is preceded by its two-byte big-endian length. This test
cannot accept personal recordings, credentials or session data.
This verifies codec interoperability
on synthetic inputs. It cannot measure Apple's complete audio processing,
the negotiated parameters of a live Mac call or server recognition.

## Exact release

The official Mac CDN path had rolled forward since the first host comparison.
This test uses **Codex Mac 26.1212.32238 build 41890**, with **Skydive
26.1214.1002552**. The installer reported 581,774,295 bytes and last modified
2026-12-15 08:32:06 UTC. Only the selected plists and binaries were read,
by validated HTTPS byte ranges from the official installer (13,063,341 bytes
transferred), not by running the installer, mounting it or downloading its
whole contents. Selected members were independently hashed; we did not hash
the full DMG.

| Member | SHA-256 | Loader evidence |
| --- | --- | --- |
| `Skydive.app/Contents/MacOS/Skydive` | `1d88c39b3933e46e785f795099e91bcd0ac0dd39a18489d3a60d681844266493` | arm64 Mach-O executable, `LC_BUILD_VERSION` macOS 26, interpreter `/usr/lib/dyld` |
| `SkydiveHelper` | `00b5515a08560cda022a144d1065db3a12f4beca05f4d0fd8f406e274ac3d33e` | arm64 Mach-O executable, macOS 26, `/usr/lib/dyld` |
| `native/sky.node` | `de32536850ebcb429d3b6907dde901b6922fdb75703906e1f0c1716a00adab55` | arm64 Mach-O bundle, macOS 13; loaded into the Darwin host process |
| `LiveKitWebRTC.framework/Versions/A/LiveKitWebRTC` | `3e8fa445b99e471aee1fba93605010a960dd4dc63a07ca0ea54e499d725dd17b` | arm64 Mach-O dynamic library, macOS 11; Darwin install name |

GNU `readelf -h` rejected all four files for wrong ELF magic; LLVM
`llvm-readobj --file-header --macho-version-min` identified every file as
Mac arm64 with the deployment versions above. These checks never loaded
vendor code. the reference machine is x86-64 Linux. An arm64 Linux machine would remove the CPU
difference but still would not supply Darwin's loader, frameworks or ABI.


REA 6.2.0's direct Mach-O, architecture and plist inspectors reported that
their provider requires macOS. REA's Ghidra provider did independently
analyze the actual helper function at `0x100015244` and inferred
`__swiftcall` (decompiler evidence, not a source signature). LLVM
disassembly confirms the function branches to the Carbon
`RegisterEventHotKey` stub at `0x10001538c`. REA/Ghidra opened and imported
the selected LiveKit framework but did not complete that larger analysis
within the 150-second limit; the framework's conclusions above and below
use LLVM's Mach-O header, symbol table, export trie and instruction evidence.

## Where the binary cut falls

- **Native process:** the app imports `SCStream`, `CGEventPost` and
  `CGEventPostToPid`, not only AppKit window calls. It binds to Swift
  runtime functions and the Darwin Swift/Objective-C libraries. The
  helper actually imports the Carbon hotkey calls `RegisterEventHotKey`
  and `InstallEventHandler`. Removing the interface would not remove
  the capture, input, permission and process dependencies.
- **Host-side native bridge:** `sky.node` imports the common
  Node-API export `napi_set_named_property`, but also binds to
  `NSWorkspace` and Apple Event Objective-C classes. Node-API at the
  JavaScript edge does not make the shipped binary cross-platform.
- **Bundled WebRTC framework:** the app imports
  `LKRTCPeerConnectionFactory` and `LKRTCVideoEncoderH264` as Objective-C
  classes. The framework itself binds to `SCStream`, `AVCaptureSession`
  and VideoToolbox calls `VTCompressionSessionCreate`,
  `VTCompressionSessionEncodeFrame` and `VTDecompressionSessionCreate`.
  Even the bundled networking and codecs framework includes native Mac
  boundaries. Copying that framework or changing the outer launcher
  cannot supply a Linux library.
- **Library algorithm seam:** the framework exports C++
  `webrtc::BuiltinAudioProcessingBuilder::Build(Environment const&)`
  at `0x8feba4`. Disassembly shows the function building an object from
  fields of the builder, taking the environment, and invoking linked
  code and a virtual call. This is not a self-contained byte blob.
  The installed Linux WebRTC audio library instead exposes
  `webrtc::AudioProcessing::Create()` and `ProcessStream`. We did
  not find the modern builder export in that ELF or the legacy
  zero-argument `Create` export in the Mach-O export trie. That
  published platform library is an integration option **behind a new
  adapter**, not a link-compatible substitute for this framework or
  evidence that Skydive enables a particular audio filter.

[Swift's platform notes](https://www.swift.org/about/) distinguish shared
source from Apple Objective-C frameworks. [LiveKit's C++ SDK documentation](https://docs.livekit.io/transport/sdk-platforms/cpp/)
documents Linux client builds for its public integration, not Skydive
service compatibility or the Mac Objective-C library's ABI.

## Reproducible local ABI comparator

From the worktree root on Ubuntu 24.04, with the installed compiler,
`readelf`, `pkg-config` and `libwebrtc-audio-processing-dev`:

```sh
./src/scripts/skydive-linux/run-native-abi
```

The test builds and verifies a linked x86-64 ELF against
`libwebrtc_audio_processing.so.1` (0.3.1), not the Mac framework. It runs
220 generated 10 ms PCM blocks directly through the public C++ API,
comparing pass-through and noise suppression on the same input. On the reference machine,
noise RMS fell from 0.01733123 to 0.00246705 while the generated tone
remained at 0.1054273 RMS, with a measured 440 Hz amplitude of 0.1489422
(the input was 0.15); the bypass mean error was below 1.5e-11.
No captured audio, mic, desktop, network, account, model, UI or service
participates. The result establishes one portable library role, not
feature parity.

## What a real port would have to replace

Compile or implement Linux replacements for screen and audio I/O, capture
permission handling, input and takeover, the native launcher/shortcut
bridge, and transport integration against a supported Linux media build.
Source for independent Swift/C++ logic may be reusable; no shipped Linux
binary for these Mac components was found. The product session must
still be obtained through an authorized Skydive interface. The loader
and local audio tests do not establish that interface.
