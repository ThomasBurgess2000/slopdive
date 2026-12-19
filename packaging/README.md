# Slopdive

**An unofficial port of Skydive to Codex for Linux**

An unofficial, experimental desktop add-on for people who already have access to Skydive. It cannot grant account access. This is a local build kit. This project is independent of OpenAI. This build is a test candidate.

## What happens

The kit uses your own installed ChatGPT desktop package. It checks the exact package version and hashes, copies the app into a new private directory, then changes two archives inside that copy and adds Linux desktop helpers. It checks the upstream app again before making the copy available. It refuses to overwrite a previous preview and does not install a plugin, change the operating system package, import an existing login, set up a background service or change your VPN.

**Run only code you trust.** The app and helper programs run as your desktop user. The separate profile protects against accidental sharing of local state. The app can still reach other files your user can access. Direct changes to your desktop files and any account-side changes can still affect you. Use an empty test desktop, a separate OS user or a VM for a first test. Keep other apps and sensitive content closed.

The app uses a private, version-specific desktop integration. Its existing Skydive session request retains the Mac protocol's platform value. No credentials are copied from another profile. Normal sign-in, account eligibility, network policy and desktop operating system prompts still apply. There is no promise of compatibility with future releases. Check your workspace policies before using unofficial software.

## Supported configuration for this preview

* Ubuntu 24.04 amd64 on GNOME X11, a working session bus, GNOME Remote Desktop portal and PipeWire.
* Desktop package `chatgpt` version **26.1215.22330** already installed under `/usr/lib/chatgpt`. This exact build only. The kit uses its bundled Node.js. Do not downgrade an existing app for this test.
* At least 3 GiB free in your home directory, plus space for a separate app profile. The desktop's Chromium sandbox must work normally. Do not disable sandboxing.

Typical Ubuntu dependencies include `python3-gi python3-numpy python3-pil gir1.2-gtk-3.0 gir1.2-gstreamer-1.0 gir1.2-gst-plugins-base-1.0 gir1.2-gst-plugins-bad-1.0 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-libav gstreamer1.0-nice gstreamer1.0-pipewire xdg-desktop-portal-gnome fonts-dejavu-core libxkbcommon0 ffmpeg`. The smoke test also needs `xvfb xauth dbus-run-session unshare`. Install missing dependencies only through trusted system packages. This kit never runs a package installer.

## Try it

Start with `./slopdive compat` to print a local environment summary without touching an account. A Wayland session with XWayland has worked in the separate Debian development VM. The preview launcher still requires X11. For other package layouts see the source repository’s porting guide.

Compare the download's SHA-256 against a value received independently from the maintainer. A checksum distributed with a download detects corruption but cannot authenticate the publisher. Inspect the scripts before running them. Extract the tarball in a new folder and open a terminal there. Run the following individually as your ordinary user. No sudo.

1. `./slopdive check` checks compatibility without installing or signing in.
2. `./slopdive prepare` builds the private app. It does not launch the app. The download folder contains the launcher, so keep it.
3. `./slopdive smoke` runs the preview once on an isolated display with a new temporary home and networking disabled. Stop here if it fails. A sandbox or desktop configuration can prevent this check.
4. `./slopdive run` opens the preview. Use the normal sign-in flow in this window. If the account is ineligible or no button is shown, stop. No workaround is included.

If only the GStreamer ICE plug-in is missing, the preview also accepts a local copy of Ubuntu's `gstreamer1.0-nice_0.1.21-2build3_amd64.deb`. Set `SKYDIVE_ICE_DEB` to its absolute path outside the extracted folder before check and prepare. Both the archive and the extracted plug-in are hash checked. The system package is preferred. No private development libraries are bundled.

## A first call

The keyboard button or Ctrl+Shift+Space opens a draft. **Sending the first message requests sharing and desktop control.** The mic stays off in text mode. The voice button or Ctrl+Space starts voice with mic capture. The approved screen, messages and any voice input can go to the service. Requests can cause actual clicks and typing. Choose only the test display. Escape hides the composer. Use **Stop** to end sharing. Quit the separate app before switching builds.

## Support and removal

`./slopdive doctor` rechecks the local preview. Report only the failure stage and app version. Detailed Skydive debug logging is disabled by default in this kit. If you explicitly use `SKYDIVE_PREVIEW_DEBUG=1 ./slopdive run`, the profile can contain full service errors. Keep them private. Ordinary app diagnostics can still exist.

After quitting, `./slopdive remove` sends only this preview's application copy to desktop Trash. Its separate profile is retained in `~/.slopdive-preview/profile`. Sign out in the preview first if you do not plan to use it again. To dispose of the remaining preview data, use your file manager to trash that private preview directory after quitting. Do not remove your regular Codex files. If the desktop app updates, the preview refuses to start until a matching build is available.

## Porting and contributing

Use the full Git checkout to make changes. Read AGENTS.md there. Do not edit this checked archive in place. Rebuild it from your own clean commit using `pnpm run pack:preview`. Only share source patches or reviewed source kits, never the locally assembled desktop application or its profile.

## Provenance

Built from Skydive Linux commit @@SOURCE_COMMIT@@. The kit is a review candidate. It contains the Linux helper source, local packaging scripts and compatibility information. It contains no ChatGPT app archive, macOS app, VM, account profile, login tokens, recordings or bundled system libraries. No live service trial of this distribution is claimed.

The project code is MIT licensed. See LICENSE and THIRD_PARTY.md.
