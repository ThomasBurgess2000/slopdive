# How Slopdive works

The port implements the client behavior observed in the Mac version using Linux APIs. The service runs remotely. The source tree includes the Linux integration and test harnesses. Preparation downloads a pinned package. A live call needs an eligible account.

## Follow a call

1. [Host patch](../src/scripts/skydive-linux/host-patch.mjs) and [renderer patch](../src/scripts/skydive-linux/renderer-patch.mjs) add a service bridge and launcher to two archives in the private extraction. Each supported version must match its expected bootstrap and account bindings.
2. [Launch host](../src/scripts/skydive-linux/launch-host.cjs) and [preflight](../src/scripts/skydive-linux/launch-preflight.cjs) bind the request to the active window, authenticated principal, current evaluation, network policy and explicit launch intent. [Usage monitoring](../src/scripts/skydive-linux/NATIVE-USAGE.md) is scoped to the same account.
3. [Portal adapter](../src/scripts/skydive-linux/portal-adapter.cjs) discovers Linux desktop capabilities. [Native portal](../src/scripts/skydive-linux/native-portal.py) requests display and input grants. Discovery never grants access. A saved choice can be restored only through the normal portal.
4. [Admission](../src/scripts/skydive-linux/connection/admission.mts) uses the desktop client's authenticated request mechanism. [Peer ownership](../src/scripts/skydive-linux/connection/owner.mts) binds one WebRTC peer to the authorized session. A transport connection by itself is insufficient. The application must accept the session.
5. [Linux WebRTC](../src/scripts/skydive-linux/connection/linux-rtc.py) processes H.264, Opus and application messages. [Media coordination](../src/scripts/skydive-linux/live-voice.mts) waits for a timed screen frame. The keyboard action starts a text session with the audio sender closed. Send requires a separate gesture after application readiness and the first screen frame. The microphone path requires a separate capture permission.
6. [Outgoing messages](../src/scripts/skydive-linux/connection/outgoing.mts) associate text with a receipt. [Decoder](../src/scripts/skydive-linux/connection/decoder.mts) and [receiver](../src/scripts/skydive-linux/connection/receiver.mts) handle replies and commands. [Desktop operations](../src/scripts/skydive-linux/guest-desktop.py) use the granted session and screen coordinates. A submitted action still needs visible verification.
7. [Close handling](../src/scripts/skydive-linux/connection/close.mts) bounds the explicit close handshake. Cancellation, permission loss and account changes retire the affected resources. Never reuse a stale grant or send a queued draft on a replacement connection.

## Source map

The historical directory name `src/scripts/skydive-linux` is part of the optional guest kit format. Some internal names retain the parent project's Condux prefix for compatibility. This repository is independent.

| Area | Entry points |
| --- | --- |
| User interface | [Launcher](../src/scripts/skydive-linux/launcher-ui.mjs), [usage popup](../src/scripts/skydive-linux/usage-notice.py) |
| Developer build and retirement | [Release manager](../src/scripts/skydive-linux/release.mjs), [assembly](../src/scripts/skydive-linux/native-build.mjs), [integrity](../src/scripts/skydive-linux/integrity.mjs) |
| Portable distribution | [Kit builder](../packaging/assemble.mjs), [bootstrap](../packaging/bootstrap.py), [installer](../packaging/preview.mjs), [archive generator](../scripts/package.py) |
| Optional guest lab | [Guest](../src/scripts/skydive-linux/GUEST.md), [guest access](../src/scripts/skydive-linux/GUEST-ACCESS.md) |
| Reference research | [Protocol notes](../src/scripts/skydive-linux/connection/README.md), [native media](../src/scripts/skydive-linux/NATIVE-VIDEO.md), [ABI](../src/scripts/skydive-linux/NATIVE-ABI.md) |

The detailed lab notes describe different points in the port's development. They include observations and revision IDs from earlier private experiments. Those revisions are historical references, not local checkout targets. For current build and test instructions use [development](DEVELOPMENT.md).

## Optional Mabel footer button

One kit supports both layouts. Regular installs have voice and typing buttons. The optional [voice installer](../packaging/setup-voice.py) adds the Mabel button after successful local synthesis. The launcher reads `showMabelButton` from `$XDG_CONFIG_HOME/slopdive/config.json` (default `~/.config/slopdive/config.json`). An explicit boolean overrides the setup marker. Invalid preferences keep the button hidden.

The kit includes [Mabel's assets](../assets/mabel) and checks their exact names, lengths and digests. Only `setup-voice` downloads the Phonon CPU engine and model into the private `~/.slopdive-preview/mabel` directory. A development slot uses its own `mabel` directory. Saved phrases play directly. One Phonon worker handles both fast and expressive spans by default. A custom installation with a pinned offline Qwen GPU image and model directory can still use Qwen for expressive spans. Starting a call uses ordinary account and permission checks. With detailed debugging enabled Mabel also saves reply text and playback timing in the private profile.

Mabel plays a local greeting each time you open her from Codex while idle. Going back to Codex or starting a call cuts the greeting short. Switching between apps, returning during a call and pressing Stop all stay quiet.

On X11 with libwnck 3 installed, Mabel's app search offers open windows on the shared monitor across workspaces. Enter switches to a matching window and restores it if minimized. Shift+Enter explicitly asks the desktop to launch the app again. When the selected window has closed or another monitor owns it, the switch stops. On Wayland and systems without libwnck, use the desktop app switcher to return to a running app. The search panel there can only launch installed applications.

## Desktop completion coverage

The Linux session reports ordinary input and display outcomes. The remaining specialised gaps are [click review and cancellation](https://github.com/gerrywastaken/slopdive/issues/1), [canvas listing](https://github.com/gerrywastaken/slopdive/issues/2) and [optional inspection](https://github.com/gerrywastaken/slopdive/issues/3). [Safety-event parity](https://github.com/gerrywastaken/slopdive/issues/4) is tracked separately. See the [command result notes](../src/scripts/skydive-linux/connection/README.md#native-desktop-completion-reports) for the tested boundary.

## Optional invitation after Stop

The [community invitation](../src/scripts/skydive-linux/community.cjs) runs only in Preview. Both Stop controls use the same check. A session needs screen capture, a live microphone or submitted text, and successful local completion reports for a desktop input and a displayed label. Those reports cannot prove the user's goal was met. A pointer move or annotation alone is insufficient.

The card waits for Stop to finish, portal removal and the original window to regain focus. Starting another session cancels it. An empty file named `.slopdive-community-invited` inside the private profile prevents repeats across upgrades. No interaction history is saved. This works with debug logging off and leaves the service prompt and protocol unchanged. A trusted click opens a fixed project URL. The client makes no GitHub API requests.
