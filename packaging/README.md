# Slopdive

**An unofficial port of Skydive to Codex for Linux**

An unofficial, experimental desktop add-on for people who already have access to Skydive. It cannot grant account access. This is a local build kit. This project is independent of OpenAI. This build is a test candidate.

## What happens

After you stop a voice or text session that included a desktop action and a visible reply, Slopdive may invite you to visit the project once per preview profile. **Open GitHub** opens the repository in your browser. Dismissal works offline. Slopdive never stars the project for you.

Setup downloads **Codex 26.1215.40051 for Linux amd64** directly from OpenAI. You do not need a preinstalled copy of Codex or Node. Setup verifies the package size and SHA-256 against the release pin before extraction, checks the package identity and original files, patches two archives privately and verifies the result. It never registers the package with the OS, runs package installation scripts, imports a login or changes your VPN. A failed download stops setup. It will never substitute another build.

**Run only code you trust.** The app and helper programs run as your desktop user. The separate profile protects against accidental sharing of local state. The app can still reach other files your user can access. Direct changes to your desktop files and any account-side changes can still affect you. Use an empty test desktop, a separate OS user or a VM for a first test. Keep other apps and sensitive content closed.

The app uses a private, version-specific desktop integration. Its existing Skydive session request retains the Mac protocol's platform value. No credentials are copied from another profile. Normal sign-in, account eligibility, network policy and desktop operating system prompts still apply. There is no promise of compatibility with future releases. Check your workspace policies before using unofficial software.

## Supported configuration for this preview

* Ubuntu 24.04 amd64 on GNOME X11, a working session bus, GNOME Remote Desktop portal and PipeWire.
* Python 3.11 or newer, curl, dpkg-deb (from dpkg) and SHA-256 utilities. Setup downloads 538 MB once per new installation. The finished app uses about 1.6 GiB.
* At least 3 GiB free in your home directory, plus space for a separate app profile. The desktop's Chromium sandbox must work normally. Do not disable sandboxing.

Typical Ubuntu dependencies include `python3-gi python3-numpy python3-pil gir1.2-gtk-3.0 gir1.2-gstreamer-1.0 gir1.2-gst-plugins-base-1.0 gir1.2-gst-plugins-bad-1.0 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-libav gstreamer1.0-nice gstreamer1.0-pipewire xdg-desktop-portal-gnome fonts-dejavu-core libxkbcommon0 ffmpeg`. The smoke test also needs `xvfb xauth dbus-run-session unshare`. Install missing dependencies only through trusted system packages. This kit never runs a package installer.

## Try it

Start with `./slopdive compat` to print a local environment summary without touching an account. On KDE Wayland, check the requirements below. For other package layouts see the source repository’s porting guide.

### Display and video settings

The experimental KDE Plasma Wayland path uses the KDE ScreenCast and RemoteDesktop portals, PipeWire and XWayland. Install the KDE portal backend, XWayland, `xdpyinfo` and `kscreen-doctor` from your distribution. Electron and the GTK controls use XWayland.

**KDE can group all displays into one stream without showing a monitor picker.** For a combined desktop, Slopdive asks you to confirm the number of displays before starting each session, even with a saved portal permission. Choose **Cancel** to leave them private. An unanswered prompt expires after one minute. If Slopdive cannot reconcile the stream and monitor layouts, it cancels the session. Stop sits on the primary monitor. A layout change can end the session.

On KDE Wayland, Slopdive reads the shared XWayland scale from `[Xwayland]` in `kwinrc` at startup. The app follows fractional scaling. GTK 3 controls and usage notices use the nearest whole scale with font DPI compensation. All monitors share this setting. Quit and relaunch after changing KDE scaling. Video resolution is independent.

Slopdive keeps the toolkit defaults if the setting is missing, invalid, at or below 100%, or above 400%. To disable automatic scaling, run `SLOPDIVE_HIDPI=0 ./slopdive run`.

The default video size is 640×360. Set `SLOPDIVE_SIZE` before launching to use a higher resolution. For example, run `SLOPDIVE_SIZE=2560x1040 ./slopdive run` for a wide desktop. Choose a size close to the shared desktop's aspect ratio. The encoder scales the whole image to fit. Available presets are 1280x720, 1920x1080, 2560x1440, 1280x520, 1920x780 and 2560x1040. Higher resolutions increase CPU, bandwidth and shared memory usage. The larger frames use two unlinked buffers on `/dev/shm`. Restart without the variable to return to the default.

### Spoken replies with Mabel

For local spoken replies, quit the preview and run `./slopdive setup-voice` in this kit. You can do this before or after `./slopdive prepare`. The CPU setup uses Linux x86-64, curl, the system Python with NumPy and `/usr/bin/paplay`. On Ubuntu the last two packages are `python3-numpy` and `pulseaudio-utils`. PipeWire with PulseAudio compatibility works too.

Setup downloads the pinned Phonon 0.10.0 wheel and English 31M model (about 74 MB), checks their digests and synthesizes a short test phrase silently. It installs everything under `~/.slopdive-preview/mabel` as your user. Repeating setup verifies the installed pack. It leaves custom voice directories alone. The voice works locally, while a Skydive call still uses the online service.

Open `./slopdive run` and select Mabel beside the waveform. You can try the greeting before granting screen or microphone access. For a real session, choose **Talk** or **Type**. Other people nearby may hear spoken replies. Headphones can help keep the microphone from picking them up.

To hide Mabel, set `"showMabelButton": false` in the config described below. Explicit settings take precedence. Quit the app before moving the installed `mabel` folder to Trash if you want to remove the voice.

### Verify and run

Compare the download's SHA-256 against a value received independently from the maintainer. A checksum distributed with a download detects corruption but cannot authenticate the publisher. Inspect the scripts before running them. Extract the tarball in a new folder and open a terminal there. Run the following individually as your ordinary user. No sudo.

1. `./slopdive check` checks compatibility without installing or signing in.
2. `./slopdive prepare` downloads and builds the private app. It does not launch it. Keep the extracted kit as your launcher.
3. `./slopdive doctor` verifies the app, both archives and native media support.
4. Optionally use `./slopdive smoke` for an offline startup check. This uses a temporary display and profile, disables networking and closes automatically. Investigate any failure before proceeding.
5. **`./slopdive run` opens the normal networked app.** Sign in inside its separate, persistent profile. If Skydive is unavailable, click either red Skydive button to see why.

On Ubuntu 24.04 amd64, if the GStreamer ICE plugin is missing, prepare downloads the matching Ubuntu package and checks both the archive and the plugin by SHA-256. It adds that single plugin to the private app. Other distributions should supply their own GStreamer ICE provider.

## Checking availability

[OpenAI’s availability guide](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows) explains plan and regional limits. If you use a VPN, its location may affect availability. Click either red button and choose **Restart Skydive app** to check access again. The launcher reopens only the preview with its existing profile. A network change never restarts the app or starts a call.

## A first call

**The keyboard button or Ctrl+Shift+Space requests screen sharing and desktop control immediately.** You can type while the spinner runs. The mic stays off. Send becomes available when the session and first screen frame are ready and you have a valid message. Only Enter or the arrow submits the text. The shared screen can include your unsent draft. Retry connects again without sending anything.

The voice button or Ctrl+Space starts voice with mic capture. The approved screen, messages and any voice input can go to the service. Requests can cause actual clicks and typing. Choose only the test display. Escape cancels setup or hides the connected composer. Use **Stop** to end sharing. Quit the separate app before switching builds.

## Support and removal

`./slopdive doctor` rechecks the local preview. Report only the failure stage and app version.

## Optional debug logging

Add `"debugLogging": true` to `~/.config/slopdive/config.json` and reopen Slopdive.
If you use an absolute `XDG_CONFIG_HOME`, the file is `$XDG_CONFIG_HOME/slopdive/config.json`.
Debug logging defaults to off. Voice setup enables Mabel independently. Set `showMabelButton` to `false` to hide her or `true` to show her after installation.

```json
{
  "showMabelButton": false,
  "debugLogging": true
}
```

Set `debugLogging` to `false` and reopen the app to stop recording.
Existing logs stay in `~/.slopdive-preview/profile/`. They can include full
service errors and, with Mabel, reply text. Keep those files private.
For one launch, `SKYDIVE_PREVIEW_DEBUG=1` or `SKYDIVE_PREVIEW_DEBUG=0`
overrides the saved value. Smoke tests keep diagnostics off.

After quitting, `./slopdive remove` sends only this preview's application copy to desktop Trash. Its separate profile is retained in `~/.slopdive-preview/profile`. Sign out in the preview first if you do not plan to use it again. To dispose of the remaining preview data, use your file manager to trash that private preview directory after quitting. Do not remove your regular Codex files. System Codex updates do not change the preview. To update Slopdive, remove the old preview with its matching launcher before preparing a new kit.

## Porting and contributing

[Share your Linux setup in Discussions](https://github.com/gerrywastaken/slopdive/discussions/6). Include your distro, desktop and session type, and what worked or failed. Please omit private information and raw logs.

Use the full Git checkout to make changes. Read AGENTS.md there. Do not edit this checked archive in place. Rebuild it from your own clean commit using `pnpm run pack:preview`. Only share source patches or reviewed source kits, never the locally assembled desktop application or its profile.

## Credits

In [PR #5](https://github.com/gerrywastaken/slopdive/pull/5), [Thomas Burgess](https://github.com/ThomasBurgess2000) added experimental KDE Plasma support on Wayland, multi-monitor layouts and higher video resolutions, including ultrawide presets.

## Provenance

Built from Skydive Linux commit @@SOURCE_COMMIT@@. The kit is a review candidate. It contains the Linux helper source, local packaging scripts, compatibility information and Mabel’s synthetic voice assets and artwork. It contains no ChatGPT app archive, macOS app, VM, account profile, login tokens, microphone recordings or bundled system libraries. No live service trial of this distribution is claimed.

The project code is MIT licensed. See LICENSE and THIRD_PARTY.md.
