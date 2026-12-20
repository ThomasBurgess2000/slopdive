# Slopdive

**An unofficial port of Skydive to Codex for Linux**

Tell Skydive what to do, watch it work on your Linux desktop and take over whenever you like. You can also type with the microphone off.

I built Slopdive because I didn't want Linux users to be left behind. If it works for you, a ⭐ on [GitHub](https://github.com/gerrywastaken/slopdive) helps other Linux users find it.

## The easy way

Just copy this into Codex on your Linux PC.

```text
Hey Codex, please download Slopdive for me from
https://github.com/gerrywastaken/slopdive

Before running any of its scripts, review the code for safety and
check whether it will work on my PC. If you find a problem, tell me first.

If everything looks good, install Slopdive separately. Leave my existing
Codex app and profile untouched. Run the checks, add a desktop launcher
and open Slopdive for me.

I'd also like spoken replies from Mabel. Check for paplay and
python3-numpy, then run ./slopdive setup-voice in the extracted
kit before opening the app.

I'll handle signing in and granting permissions myself.
```

You’ll sign in separately. [Skydive availability](#skydive-availability) depends on your plan, workspace and region. Prefer to [install it yourself](#try-a-preview)?

## What Slopdive does

Control your desktop by voice or text. Ask Skydive to open Calculator, follow along as it works on the display you selected, and stop sharing from the floating bar.

We traced how the Mac client handles sessions, media timing, replies and desktop actions, then implemented that behavior with Linux screen sharing, audio and input APIs.

Slopdive downloads a fixed Codex build directly from OpenAI and prepares a separate app. You can use it with or without an existing Codex installation. It adds a launcher inside Codex, connects the Linux desktop to the Skydive service, and uses a separate profile for sign-in and settings. You need an eligible account. This project is independent of OpenAI and does not include the official desktop app or its source code.

**Experimental.** The preview targets a specific desktop build. Only share a desktop you are comfortable letting Skydive see and operate. Start with an empty test session. The preview runs with your user's permissions, so a separate profile alone cannot isolate changes to files.

## Skydive availability

Check [OpenAI’s current availability guide](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows) before installing. At the time of writing, Pro access excludes the European Economic Area, the UK and Switzerland. Business Premium seats can use Skydive in those regions. If you use a VPN, its location may affect availability.

The voice and keyboard buttons turn red when Skydive is unavailable. Click either one to see why. To check access again, choose **Restart Skydive app**. This reopens the same copy of Codex with your existing Slopdive profile. It leaves your computer and other apps running.

Codex can still update availability while the app is open. Slopdive never restarts automatically. Once access returns, choose voice or text to start.

## Meet Mabel

Mabel speaks Skydive’s replies in a synthetic Southern voice. You can talk back or type. [Listen to her voice](assets/mabel/reference.wav) (the sample contains strong language).

Quit Slopdive and run these commands in the [extracted kit](docs/DEVELOPMENT.md#installer-builds).

```sh
./slopdive setup-voice
./slopdive run
```

Choose the third button beside the keyboard and waveform. Mabel greets you locally. **Talk** or **Type** starts a real Skydive session with the usual account and permission checks.

The kit includes Mabel’s voice, greetings and artwork. The one-time setup downloads about 74 MB for Phonon, which synthesizes speech on your CPU. Install NumPy for the system Python and `paplay` (Ubuntu packages `python3-numpy` and `pulseaudio-utils`). You can use Mabel without a voice account, API key, GPU, Docker or a voice cloning step. [More about voice setup](packaging/README.md#spoken-replies-with-mabel).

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

## Before installing

| Check | Current status |
| --- | --- |
| Desktop package | Codex 26.1215.40051 for Linux amd64. Setup verifies the 538 MB download and the original app, Node and both archives. |
| Desktop | GNOME on X11 with PipeWire is the reference setup. KDE Plasma on Wayland with XWayland is experimental. KDE may share all displays together. Check the [display and video settings](packaging/README.md#display-and-video-settings) before sharing. |
| Installation | Use Python 3.11+, curl and dpkg-deb as your regular user. Allow at least 3 GiB free plus your separate profile. |

### Which Linux desktops work?

| Distribution | Desktop and session | What has been tested |
| --- | --- | --- |
| Ubuntu 24.04 | GNOME on X11 | Reference desktop. A live voice session entered text in Calculator. |
| Ubuntu 26.04 | KDE Plasma 6.6.7 on Wayland with XWayland | [Thomas reported](https://github.com/gerrywastaken/slopdive/pull/5) a live voice session with three displays, fractional scaling and a rotated monitor on his development build. The merged safeguards still need a live Plasma test. |
| Debian | GNOME on Wayland with XWayland | Screen sharing and desktop control in the development VM. The standalone preview does not yet support GNOME on Wayland. |

Tried a different setup? [Share your results](https://github.com/gerrywastaken/slopdive/discussions/6) with your distribution, desktop, X11 or Wayland, and what happened when you tried voice, typing and Stop. A failed test is useful too. Leave out private details and raw logs.

From a source checkout, run `python3 -IB scripts/compatibility.py` for a local summary. It does not contact a service or request any desktop or microphone access.

## Try a preview

Starting from Git? Follow the [source setup commands](docs/DEVELOPMENT.md#installer-builds). For a prebuilt kit, extract a trusted release into a new private directory. Review its [instructions and dependencies](packaging/README.md) and verify the archive checksum using a value obtained independently from the maintainer. From the extracted directory, run each step after the previous one succeeds.

```sh
./slopdive compat
./slopdive check
./slopdive prepare
./slopdive doctor
./slopdive run
```

Only `prepare` fetches Codex. Later launches use the same private build even if your system Codex changes. The optional `smoke` test runs offline and closes automatically. **Use `./slopdive run` for normal network access and a persistent profile.** Sign in normally inside the preview. If Skydive is unavailable for your account, stop there. The kit never needs your existing login files. Keep the extracted folder as your launcher.

**Opening text mode starts a screen-sharing session immediately.** You can type while it connects. Your draft is only submitted when you send, but anything visible on the shared screen may be seen. The microphone stays off.

| Control | Effect |
| --- | --- |
| Keyboard button or Ctrl+Shift+Space | Connect and request screen sharing and desktop control while you type |
| Enter or the send arrow | Send a valid message once the session and first screen frame are ready. Early presses never queue a send. |
| Shift+Enter | Insert a new line |
| Voice button or Ctrl+Space | Start a voice session or stop an active session |
| Escape | Cancel a pending connection, or hide the composer if already connected. Sharing continues in a connected session. |
| Stop | End the session and release desktop control |

Quit the preview before running `./slopdive remove`. Removal moves its application copy to Trash. The private profile stays under `~/.slopdive-preview/profile`. Sign out before removing that profile if you no longer need it.

After you stop a session with a desktop action and a visible reply, you may see a one-time invitation to visit Slopdive on GitHub. **Dismiss** closes it. **Open GitHub** opens the repository, where you can choose whether to star it.

## Develop or port it

I hope they give us the real thing soon so I don't have to waste my tokens maintaining this.

The repository contains the editable source, tests, package builder and compatibility notes. A source checkout and a packaged preview have different entry points. See [development and tests](docs/DEVELOPMENT.md), [architecture](docs/ARCHITECTURE.md) and [Linux porting](docs/PORTING.md).

If your desktop needs a port, give Codex this prompt.

> Read AGENTS.md and docs/PORTING.md. Check compatibility on this machine without changing the installed app or my profile. Identify the first unsupported requirement and implement the smallest appropriate adapter on a branch. Test with disposable fixtures and prepare a local patch for review. Ask before taking control of my desktop or starting a live session. Do not publish anything.

Follow [CONTRIBUTING.md](CONTRIBUTING.md) to send a change back. See [security and privacy](SECURITY.md) before sharing diagnostic information.

## Credits

In [PR #5](https://github.com/gerrywastaken/slopdive/pull/5), [Thomas Burgess](https://github.com/ThomasBurgess2000) added experimental KDE Plasma support on Wayland, multi-monitor layouts and higher video resolutions, including ultrawide presets.

## License

Original project code is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY.md) for upstream software, reference material and compatibility identifiers.
