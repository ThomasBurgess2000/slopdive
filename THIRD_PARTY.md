# Third-party software and compatibility material

Slopdive is an independent Linux port based on work developed in Condux. The [MIT license](LICENSE) covers the original project code and documentation. It does not grant rights in third-party software, services, trademarks, artwork, or other material owned by others.

## Desktop integration

Setup fetches a pinned Linux desktop package directly from OpenAI on the user’s machine. The package and its bundled Node runtime retain their upstream terms. Neither the source repository nor the generated preview should contain a complete upstream application archive, an extracted app module, the Mac helper executable, personal recordings or credentials.

The patchers include short string fragments and identifiers from the desktop app to locate and validate specific integration points. The compatibility tests contain protocol names, hashes, offsets, instruction constants and observations derived from local reference analysis. Application names and identifiers belong to their respective owners. No affiliation or endorsement by OpenAI is implied.

## Mabel

Mabel is a synthetic character voice. The project generated the reference speech using [Qwen3-TTS](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign) and made the Phonon voice file from that sample using [Gradium Studio](https://gradium.ai/phonon). The pack includes the reference, transcript, custom embedding, fixed synthetic phrases and project artwork. The sample contains strong language.

Optional setup fetches the [ptts runtime](https://github.com/gradium-ai/xn-ptts) from PyPI and the [Phonon 31M English model](https://huggingface.co/gradium/phonon-31m-en) from Hugging Face. The runtime and model retain their upstream licenses. The project MIT license covers project code and documentation. It does not relicense the Gradium service or any third-party rights in custom voice files. See [Gradium's terms](https://gradium.ai/terms-of-service).

## Dependencies and optional experiments

| Input | Use |
| --- | --- |
| Node.js, Python, GTK, GLib, GStreamer, PipeWire, libnice, NumPy, Pillow, FFmpeg and system fonts | Local tools and media runtime supplied by the system |
| Electron, Chromium sandbox helper, Xvfb and D-Bus | Optional isolated UI validation |
| [LiveKit Rust SDKs](https://github.com/livekit/rust-sdks), WebRTC, Rust, LLVM and dependencies | Optional native test builds. See [pinned inputs](src/scripts/skydive-linux/NATIVE-VIDEO.md) |
| [GNOME desktop portal](https://gitlab.gnome.org/GNOME/xdg-desktop-portal-gnome), upstream fixes, Debian and Ubuntu packages | Optional desktop and VM builds. See [pinned checksums](src/scripts/skydive-linux/portal-sources.sha256) |
| QEMU, SPICE, Bubblewrap, a guest OS, local reference binaries and emulation libraries | Optional private integration tests |

Upstream inputs retain their own terms. The optional fetchers download verified dependencies into user-selected or temporary directories. Keep those downloads and locally assembled binaries outside the source and preview archives. Review any new third-party material and the relevant distribution terms before a public release.
