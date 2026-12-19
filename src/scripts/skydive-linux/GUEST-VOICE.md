# Skydive Voice on the persistent Linux guest

Open **Skydive Voice** from the host application menu. Select a microphone
and choose **Allow once** or **Allow always**. The chooser stays open
until you decide. The launcher starts the persistent VM if needed.
If the VM is already running, opening **Skydive Voice** brings its window
forward or reconnects the viewer to the same private display. Closing the
viewer leaves the VM running. Use **End guest session** inside the VM to
shut it down. A second launch with a saved microphone leaves the existing
input helper in charge. Use **Microphone settings** to change the choice.

In guest Codex, expand the sidebar and select the Skydive icon beside
your profile. The icon is adapted from the 20-unit Mac launcher in
26.1212.42035, build 42895. The tooltip is **Open Skydive**. The
[Mac guide](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac)
describes the profile location and floating control. The compact view
has no extra launcher over the composer. Control+Space opens the controls
inside Codex. A direct click starts voice while the original user
activation and approved grants remain available. If permission setup
takes longer, click **Start microphone** when prompted.

On the first GNOME Remote Desktop prompt, turn on **Allow Remote
Interaction**, select the VM display, leave the remember option selected
if desired and click **Share**. The guest stores the combined grant
separately from the old screen-only selection. GNOME may prompt again
after revocation or a change of display. Host mic selection is separate.

The live session sends the visible guest desktop and microphone to
Skydive. Close unrelated or sensitive windows before starting. The
service can use the guest's pointer and keyboard, including inside
apps you opened yourself. The live path no longer invokes the isolated
Calculator. Switching to a guest application does not revoke capture.
The control bar at the top can be collapsed or dragged to either corner.
Use **Stop** to end sharing. A reply label appears near the screen
position requested by the service. A label alone cannot prove an input
was applied. GNOME accepting input is distinct from the resulting pixels.

## Diagnosing a call

The guest log at `/home/trial/.skydive-codex/state/skydive-desktop.jsonl`
records UTC timestamps for session and portal transitions, confirmed
video, commands received, field types, injection results, display
annotations, interruptions and release. No samples, screenshots,
credential headers, session tokens or typed text are written to this log.
The log retains the current and previous 8 MiB segments.

Run the installed host voice executable with `--issues` between calls
to read a report grouped by command and reason. It includes counts,
field layouts, first and last sightings and the last subsequent successful
submission if present. A missing frame reference, input rejection and
an unsupported operation are listed separately. No command is replayed.
The report does not start a call or access a microphone.

The current code handles pointer movement, clicks, drag, scroll,
text entry, keyboard presses, shortcuts, holds and releases plus reply
labels and common visual annotations. Exact layout-dependent keyboard
mappings, complex artwork and other Mac-only functionality can differ.
Run `node verify-launch-button.mjs` for the isolated footer and activation
check. The original `--guest-persistent` two-clip test remains separate.

## Boot and audio ownership

[voice-machine.py](voice-machine.py) prepares a separate launcher from
the pinned local persistent release. It verifies the read-back kit,
keeps the disk lock, sealed base, private console and guest agent and
adds a small initramfs overlay with the new revision and voice entry.
The VM boots with one emulated HDA card. QEMU uses a private PulseAudio
server with only two null sinks. Guest speaker output is discarded.
Nothing from a physical input is connected during boot. The viewer's
own audio redirection stays off. The ordinary launcher remains separate.

[voice-input.py](voice-input.py) remembers a hardware fingerprint in
the host's private `$XDG_CONFIG_HOME/skydive-voice/microphone.json`
(normally under `~/.config`) only after **Allow always**. The next launch
resolves that device's current PipeWire serial. Missing or ambiguous
matches require a fresh selection. Right-click the host's Skydive Voice
launcher and choose **Microphone settings** to change or forget the choice.
The host entry also accepts `--settings` or `--forget` without starting
the VM. Reopen Skydive Voice after a change.

PipeWire targets the selected serial with reconnect, fallback and moves
disabled. The source starts only after the guest's signed-in application
reports a successful browser stream and confirmed initial picture. Stop,
permission loss or loss of the guest owner closes the input. **Allow once** waits up to 100 seconds for activation. **Allow always**
remains ready through idle waits and after Stop. Each new call needs its own
guest activation. Quiet status waits renew without cutting off the call. If you
close guest Codex or shut down the VM, reopen Skydive Voice for the next call.

The generated test uses the same private server, emulated sound card,
browser, per-stream grant, AudioWorklet, Opus sender, signed-in session
and visible guest desktop. It substitutes a generated speech source at
the host input. The separate test of the hardware-reader command uses
an isolated PipeWire graph with only a generated tone. Run
`/usr/bin/python3 -IB test-voice-input.py` for the consent and lifecycle
checks and `/usr/bin/python3 -IB test-voice-chooser.py` for the GTK dialog.
The latter runs on a private Xvfb display and confirms that the chooser
disappears before the host waits for the next guest gesture. The installed
`--check` verifies an idle guest without recording.
Run `/usr/bin/python3 -IB test-voice-viewer.py` to check viewer reuse,
reconnection and separation from the microphone settings action.

## Earlier disposable voice-console sources

[The offline builder](guest-voice-console.py) targets the guest-side entry
in research revision `91c594bf0f74f323fbb141c5c579c42a267f4199`. It
checks the original persistent launcher, seat sources and `open-voice`
by SHA-256. By default it produces nothing. With the explicit option it
returns a source digest report. With `--print-sources` it also returns
the six source files as JSON on stdout. It has no boot, installation or
capture operation. No existing launcher or guest file is edited.

**The virtual sound path stops at the muted viewer.** The generated
launcher retains `--spice-disable-audio` and `--spice-disable-usbredir`.
A voice marker enables guest-side checks only. This is not a way to use
a physical microphone. There is no prepared voice image or tested boot.

## What the source bundle changes

* The proposed separate launcher requires `--virtual-audio-only`. It keeps
  the original non-root and private-directory checks, shared `active.lock`,
  two virtual CPUs, 6 GiB RAM, Q35, private SPICE Unix console, existing
  guest NAT, text clipboard and transfer restrictions. It enables no USB,
  shared filesystem, monitor, listener or port forward. It checks the
  sealed application as well as the original boot image checks. It has no
  admin, diagnostic or clip mode.
* A new temporary qcow2 overlay would be created above the sealed
  `persistent/agent.qcow2` template. The user's desktop disk is never
  selected. The original 5,888 MiB virtual size plus 64,000,000 bytes
  of overhead reserves 6,238,015,488 bytes. The existing 16,000,000,000
  byte budget therefore requires **less than 9,761,984,512 bytes** already
  allocated to the project. The additional free-space and memory checks
  still apply. The lock and temporary overlay last for the VM lifetime.
  Temporary deletion does not guarantee secure erasure.
* The guest hardware is a single ICH9 HDA controller and HDA microphone
  codec connected to the QEMU SPICE audio backend. No host audio socket
  or physical sound device is bound to the guest. The viewer remains
  muted in both directions.
* The original init, network script, UID 1000 trial, AppArmor and ordinary
  application sandbox checks are preserved. The proposed GNOME seat
  requires exactly one voice marker, the sealed revision and the existing
  guest user manager. It starts the stock guest PipeWire, WirePlumber and
  PipeWire Pulse units through the PAM user bus. GNOME retains its
  separate session bus. The seat rejects missing or wrong-owner sockets,
  unrecognized hardware and ambiguous or monitor-only sources. It checks
  the guest PipeWire graph without recording. It does not unmute anything.
* The seat does not auto-open Codex. The guest menu entry runs
  `/bin/sh /opt/check/src/scripts/skydive-linux/open-voice` since the
  original kit mount uses `noexec`. The original script checks its exact
  path and UID and takes the existing application lock. The app rechecks
  boot identity, principal eligibility and the guest-owned Pulse socket.
  The existing private clip mounts are excluded from this mode.

## Verified static prerequisites

The retained package lists contain the following. Versions and file
ownership below refer to the cached installation inputs, not a running VM.
The relevant package files matched the hashes recorded in the pinned
Debian guest manifests. No package was installed or downloaded.

| Component | Pinned package evidence |
| --- | --- |
| Virtual controller drivers | `linux-image-6.12.117+deb13-amd64` 6.12.117-1 includes HDA Intel, HDA generic codec, HDA core and PCM modules. The alternative virtio sound module is also present. |
| PipeWire core and user units | `pipewire`, `pipewire-bin`, `libpipewire-0.3-0t64`, `libpipewire-0.3-modules` and `libspa-0.2-modules` 1.4.2-1 include native sockets, `pw-dump`, ALSA SPA and the analog microphone profile. |
| Pulse compatibility | `pipewire-pulse`, `pipewire-alsa` and `pipewire-audio` 1.4.2-1. The Pulse socket unit listens on `%t/pulse/native`. The client library is `libpulse0` 17.0+dfsg1-2+b1. |
| Session policy | `wireplumber` and `libwireplumber-0.5-0` 0.5.8-2. The ALSA monitor constructs the source class, device association and node name used by the readiness check. |
| Graphical login | `dbus-user-session` 1.16.6-0+deb13u1 and the retained systemd/PAM seat. User-manager readiness and the actual microphone profile still require guest validation. |

The base manifest SHA-256 is
`bc1e46cb149af2cd70a9d75f8d9e1996a700fcaf2a50bdbf0026dd944a3eb5d8`.
The additional desktop manifest SHA-256 is
`252a910f88759b0067dbe8fdb986db2b57ec26efc90d99ecd5b9fc224097fd22`.
Static option help on QEMU 8.2.2 exposed the SPICE backend, SPICE app
display, ICH9 HDA controller and the microphone codec's audio backend
selector. It did not boot or negotiate a device.

## Why viewer input remains disabled

Remote Viewer 11.0 documents separate SPICE record and playback channels.
The installed spice-gtk 0.42 library contains a GStreamer automatic audio
source on its recording path. The original viewer runs with a temporary
home and runtime directory and no ordinary desktop session bus. I found
no verified binding from the guest browser's exact stream permission and
revocation to a selected, non-monitor input in that viewer. Enabling the
record channel alone would let a guest capture request reach automatic
source selection independently of the user's current Codex action.
The guest Pulse socket cannot provide that host-side ownership.

A usable microphone requires a viewer-side, explicit user-approved source
with a visible lifetime, no monitor fallback, and immediate revocation on
Stop, loss of consent or disconnect. The normal guest browser permission
and same-stream handoff remain independently necessary. Do not treat a
boot marker, installed package, virtual card or graph check as permission.
The builder offers no switch to enable host capture.

## Reproducing the offline checks

Point `REFERENCE` at the retained `persistent` source directory containing
the original `Start-Codex-Online`, `desktop.py`, `init`, `online-net`,
`open-codex` and `trial`. Run from the research checkout.

```sh
/usr/bin/python3 -IB src/scripts/skydive-linux/test-guest-voice-console.py "$REFERENCE"
/usr/bin/python3 -IB src/scripts/skydive-linux/guest-voice-console.py --virtual-audio-only --reference "$REFERENCE"
```

The generated bundle needs separate reviewed media staging by the VM
owner before any boot. Its launcher expects a new owner-only, mode 0400
`voice-release.json` in the private persistent directory with the original
seal record shape, the reviewed revision, `persistent/voice-kit-<revision12>.iso`
and `persistent/voice-seat-<sha256prefix12>.cpio`. The original release,
application disc, networking and template stay intact. Neither the source
builder nor its tests create this manifest or touch a VM disk.
