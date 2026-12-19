# Skydive: what crosses the desktop host boundary

Static inspection of the official macOS and Linux packages at
**26.1212.21740** (production build 41015), plus a check against the newer
installed Linux package **26.1212.32238**. The Mac package contains standalone
**Skydive 26.1213.1002518**. We did not open a Skydive session, connect to its
service, change eligibility or read credentials.

## Ordinary Mac launch

1. **Renderer to Codex host.** The Skydive footer requires both the product's
   visibility condition and a published `nightlyCompanion` service. It
   subscribes to launcher-state and settings-ready updates. The click sends
   the button's center and optional diameter, for placement, and requests
   open (including reopen/hide) or stop if working. It does not send WebRTC
   data or service credentials. Settings are a separate operation: fetch
   available controls and pass a change by control, after native readiness.
2. **Codex host to companion.** The per-window target maps the anchor from
   renderer to screen coordinates, then enters the lifecycle controller. The
   controller checks the host network policy and the published signed-in
   account's feature eligibility. On Mac it also requires the packaged
   native app and compatible macOS. The host supplies the approved identity
   context and establishes a private local launcher/settings connection.
   That local connection carries readiness, launcher placement and state,
   settings, and stop. It is not the remote session connection.
3. **Launch and reopen.** The Mac bundle's arm64 `sky.node` provides the
   Node-to-native bridge. Its open code sets an Apple Event on an NSWorkspace
   launch configuration; its reopen code targets a running application with
   an Apple Event. The host also contains a managed launch/exit path. The
   standalone app contains both the native launcher UI and the media/input
   implementation; its separate helper is registered for the shortcut.
4. **Native session.** The native app contains Mac display/audio capture,
   input and user interruption code, and links LiveKitWebRTC. The desktop
   Electron account/control path is not a generic media or remote-input
   proxy. Imports and names alone do not establish server message semantics,
   the negotiated codec, or a supported Linux service.

## Linux implications

The matching Linux renderer has settings visibility checks and a General
Settings fallback, but no matching active Skydive footer, settings controls,
or launch mutation. Its host also omits the per-window companion capability
and shutdown path and assigns the controller null. The newer installed
Linux 26.1212.32238 retains the same host chunk bytes and the same absence of
a renderer launcher in a whole-JavaScript-archive string search. Ordinary
Linux computer use is a separate capability.

The [offline tests](README.md#renderer-and-shutdown-checks) exercise a
separate fixture target in the real Linux host. The default check calls the
target directly. The optional renderer check uses three hash-pinned Mac
functions with an invisible test element and the Linux public window RPC.
It confirms the production service is absent, then drives only the generated
media peer. Neither mode implements a shipping footer or the native handoff.
The Mac path `/settings/native-companion` leads to settings. The actual
launcher opens the local app through the native bridge.

The next genuine integration needs an upstream-approved Linux client or
session interface, a permitted test account/environment, and the sanctioned
way for Linux Codex to publish the real launcher capability when available.
The local Linux media/input work can then be checked against the real peer
and its lifecycle. Source or an upstream integration fixture for the actual
renderer and session would resolve remaining uncertainties about exact
behavior.

## Audit anchors

Chunk offsets are zero-based in the uncompressed JavaScript member, not the
ASAR file.

| Artifact | Check |
| --- | --- |
| Mac `webview.asar` SHA-256 `1e1290b835735baed2759f63a8c9deaacf1d25755ce2c1a8babe89abecec3917` | `webview/assets/async/96686.93cdeb83d5.js` contains the real footer and state-driven button. The shared renderer `276681.9a38b12394.js` contains the route (1482052), subscription (1687182), anchor measurement and settings load (1687953), and open/stop dispatch (1689135). `502617.4996a3a42f.js` has the settings view and update call (27612). |
| Mac `app.asar`, `.vite/build/early-bootstrap-916-9df7c52764eb9540.js` | Controller at 3451188; eligibility 3458282; private launcher/settings server 3467566; per-window adapter 3472576; construction 3753657; registration 3889450; disposal 3936853. |
| Mac native `sky.node` SHA-256 `b20c747b440ffaa6581d6afa2753281bfe48cf6d071bc35d29e7e1040013769f` | arm64 Mach-O and direct disassembly of `OpenNativeApp` and `ReopenNativeApp`. AppKit launch calls at 0x3a7fc and 0x3a848; reopen constructs an Apple Event at 0x3acbc. |
| Mac native `Skydive.app` | Linked ScreenCaptureKit, AVFoundation, CoreAudio, ApplicationServices and LiveKitWebRTC. Launcher/settings classes and native capture/input functions in binary evidence. |
| Matching Linux renderer, `276681.64a82b6d65.js` and `563437.cac4737687.js` | General Settings fallback and settings readiness condition, not an implemented launcher or settings client. |
| Linux host `.vite/build/early-bootstrap-916-4f4944c883d1272a.js` | Both Linux versions share SHA-256 `d3ff51426f8aa4e410a840a2ce9b436bbc24827c92edaa0316ee59e471139f74`. Empty controller 3727995, omitted per-window publication 3859234, no companion call in disposal beginning at 3906565. |

Mac renderer and native bridge were read from selected HFS extents in the
official installer without expanding the full disk image. Local test scope
and commands are in [README.md](README.md).
