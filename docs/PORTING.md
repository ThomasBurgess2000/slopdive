# Porting to another Linux system

Start in the actual desktop session with `python3 -IB scripts/compatibility.py --json`. Review the output locally before sharing. The report covers distribution, architecture, desktop, session, target build, storage and missing download tools. It does not validate service access. An unknown result inside an agent sandbox may simply reflect the sandbox.

## Work by capability

| First blocker | Inspect | Evidence to add |
| --- | --- | --- |
| Package extraction fails | `scripts/upstream.py`, `scripts/upstream.json`, `packaging/bootstrap.py` | Package identity, actual executable architecture, metadata and archive hashes, rejection of mismatches |
| New Codex release | `host-patch.mjs`, `renderer-patch.mjs`, `browser-microphone.cjs` | Unique sites for the same trusted operations, ambiguous-input rejection, archive syntax and sandbox handshake |
| Missing ICE support | `native-check.py`, `native-build.mjs`, `connection/linux-rtc.py` | Verify GStreamer nicesrc, nicesink, webrtcbin, send and receive behavior with the distro's libraries |
| Codec or capture issues | `connection/challenge.py`, `connection/linux-rtc.py`, `guest-desktop.py` | Timed frames, H.264 encoder and decoder, Opus, PipeWire, FFmpeg filters, installed fonts |
| Chooser or permission failures | `portal-watch.py`, `native-portal.py`, `portal-adapter.cjs` | ScreenCast and RemoteDesktop interfaces, monitor and device masks, denial, cancellation, revocation and Stop |
| Wayland and compositor differences | `native-launch.mjs`, `guest-desktop.py`, `usage.cjs`, `packaging/preview.mjs` | Actual compositor, XWayland availability, overlay placement, scale, keyboard layout and visible Stop target |

The preview requires dpkg-deb to extract the pinned amd64 package. It does not consult the system Codex. Ubuntu 24.04 with GNOME X11 is the current reference. The Debian guest previously used Wayland for capture and XWayland for the floating controls. The preview also supports experimental KDE Wayland sessions with XWayland. Test both single-output and combined workspace grants, including Stop placement, at the default and an increased resolution. A populated DISPLAY variable alone does not establish a working X11 session.

For another distro, query its own package database for providers of missing components. Keep any downloaded binaries out of Git and scope library paths to the relevant child process. Never install the Ubuntu fallback on another distribution without establishing compatibility. A new provider must leave the existing reference path working.

## Minimal contribution loop

1. Reproduce the first failure without modifying the original app. Record the exact stage, expected result and actual result.
2. Create a topic branch. Add a synthetic case for the missing capability and a neighboring rejection case.
3. Implement the smallest useful change. Update both developer and preview paths where appropriate. Preserve upstream authentication, account eligibility and user gestures.
4. Run the [source tests](DEVELOPMENT.md). Build the kit from a clean commit. If installation is supported, try it in a disposable user profile and compare the original app files before and after.
5. With consent on a test desktop, verify actual speech or text, visible replies, desktop actions, Stop and another fresh call. Report exactly which operations you verified.
6. Follow [the contribution guide](../CONTRIBUTING.md) to offer the change for review.

## Example Codex request

> Help me port Slopdive to this desktop. Run the local compatibility report first and explain the first incompatibility. Work on a branch using synthetic inputs. Keep the official app, my profile and the sandbox intact. Add a regression test and package a local preview. Give me a patch and a short compatibility report. Don't publish anything.
