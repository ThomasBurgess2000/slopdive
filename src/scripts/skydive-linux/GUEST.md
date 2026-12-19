# Offline Linux Codex sandbox check

This is a read-only data disc. It contains the research launcher source
and checksums. It contains no boot image, app package, profile, login
material, network setup, chooser helper or permission grant.

Use a new, approved x86-64 Linux guest with a disposable writable system
disk and the distribution's normal security controls. The hypervisor
must provide no network adapter, shared host folders, host display or bus
forwarding, shared clipboard, USB or audio passthrough. Use a non-root
account in the fresh guest. Do not expose an existing personal VM or boot
volume. Do not attach a real home or sign in.

The guest needs the following pre-provisioned components.

- The original Linux ChatGPT/Codex amd64 package 26.1212.32238 build
  41890, at the normal /usr/lib/chatgpt path. The runner verifies hashes.
- Node 22.22.1 with TypeScript stripping, Python 3 with GI and Gio,
  sha256sum, Bubblewrap, util-linux unshare and D-Bus.
- Mutter with headless Wayland and virtual monitor support, software
  Mesa, PipeWire with pw-cli, and the GNOME and desktop portal services.
  No physical devices are needed. Leave room for the temporary copies
  of both app archives and the rebuilt renderer.
- A supported configuration where the packaged Chromium sandbox can
  create its renderer isolation inside the disposable process namespace.
  An otherwise identical guest with the same restriction will encounter
  the same failure. Keep the guest's default security settings intact.

Attach this disc read-only and run the following from the disc root.

```sh
sh guest-check.sh
```

The entry validates its sources, refuses an external network interface
and checks nested namespace availability before creating any app archives.
Exit 78 means the guest is unsuitable. A passing prerequisite check alone
says nothing about the app. The next step runs the actual non-driving
renderer with a passive host observer in a fresh Bubblewrap environment.
It uses a private tmpfs home, bus, virtual monitor and PipeWire instance.
Success requires a signed-out primary window, isolated renderer with a
kernel syscall filter, absent Skydive controls, no diagnostic actions
and clean shutdown. The app is never retried with reduced security.

A separate future sign-in test would require explicit authorization, a
supported network-capable disposable environment with the normal app
sandbox and normal user authentication, and an authentic session client.
This offline disc cannot run that flow.

## Minimal guest construction plan

No guest or OS image is built by this tool. Provisioning needs a separate
resource decision. The source disc is the last step of this plan.

1. Select a supported x86-64 guest whose default security controls permit
   the measured nested operations. Verify the OS provider's signed release
   manifest and the digest of the selected installation media. Verify each
   additional package against the distribution's signed package metadata
   or vendor release record, including the exact official app and Node.
   Keep a manifest of versions and digests with the image.
2. Use the existing QEMU system emulator and qemu-img with a new, explicitly
   budgeted disposable disk. Use software emulation and a guest-only
   console, no network adapter, no host filesystem sharing, personal disk,
   clipboard, host agent or device passthrough. Supply verified packages
   on separate read-only installation media. Keep the guest's security
   defaults, including its sandbox and desktop portal controls.
3. Install only the components above inside the clean guest and create a
   non-administrative test account. Install no user profiles or tokens.
   Shut down, preserve the clean image as an immutable base and use a new
   disposable overlay for each run. Verify the disc read-back on the host
   with xorriso before attaching it. Do not run the disc as a boot image.
4. Run the offline check first. Reject an unsupported guest rather than
   changing its security controls. Only a later, separately authorized
   interactive run may use normal sign-in or request user consent. Use a
   separate visible guest console for that step. The headless check alone
   cannot receive a human selection.

## Separate persistent candidate

Keep each kit paired with its seat and source revision. The release VM,
installed app and user disk are not build inputs. Use the public package
cache from the Debian 13.8 guest build and the original guest seat *sources*.
These commands write to a new directory and never boot a guest.

```sh
cd src/scripts/skydive-linux
/usr/bin/python3 -IB build-portal.py "$PORTAL_CACHE" --guest
FIXED_PORTAL="$PORTAL_CACHE/portal-430df04e35ac867db8d46db2fd85cd507b462ae212af3654bc275478bd65762a"
/usr/bin/python3 -IB guest-media-packages.py "$PUBLIC_CACHE" "$OUT/debs" --fetch
/usr/bin/python3 -IB guest-kit.py "$OUT/candidate.iso" --portal-backend "$FIXED_PORTAL" --media-packages "$OUT/debs"
/usr/bin/python3 -IB guest-seat.py "$SEAT_SOURCES" "$FIXED_PORTAL" "$OUT/candidate.cpio" --media-packages "$OUT/debs"
```

The resolver uses the frozen signed trixie and trixie-security amd64
indices and the four original image manifests. It simulates APT without
recommended packages, subtracts the versions present on the build image,
and verifies the resulting list against a separate digest. These are the
inputs for a reproducible candidate. The list cannot describe any user's
current installed packages. A new release needs refreshed metadata and
review of changed pins. The native peer can use Debian's own ICE plugin.
The candidate checks its actual location and both plugin and library
hashes. A private Ubuntu plugin alone would still leave libnice missing.

The preferred seat embeds a filtered read-only runtime. Its verifier
reads only allowlisted files from the signed debs, follows ELF dependencies,
includes the specified GStreamer plugin set and supplies local BLAS links.
It runs no maintainer scripts. The guest places these files under
`/run/skydive-media` on tmpfs. Debian Bubblewrap 0.12 composes three
read-only directories in a private mount namespace. The system package
database and persistent guest disk receive no media installation.
The seat costs about 154 MiB. The separate ISO package cache is optional
with this seat and can be omitted to save space. The ISO still needs
`--portal-backend` for the guarded guest path.

The offline 121-file package cache occupies about 91 MB compressed, with
a summed installed size of 299,321 KiB, including two replacement packages.
The alternative to the RAM layer is ordinary, separately authorized Debian
provisioning in a clean guest. Inspect APT's plan first. Never replace the
existing guest package database or change its trust policy.
The runtime probes the media stack in a separate offline namespace before
advertising a working chooser. This check loads the synthetic peer's font,
synthesizes the fixed speech vocabulary and checks the GStreamer factories.
It does not gather an offer, send any traffic or establish service readiness.

The seat contains the fixed GNOME backend for the guest's private bus.
The guest starts it directly after its compositor is ready. The launcher checks the actual owner, the GNOME Shell owner,
the frontend, read-only media, runtime sockets, UID and revision. A mismatch
disables the chooser. The guest helper stays outside the app PID namespace
to verify the actual process owners. The app receives no accessibility bus
or guest process tree. One inherited socket carries only the single-owner
request lifecycle. The app checks the socket identity set by the supervisor.
No IPC client can supply a grant or select a display. Standard offline
diagnostics retain their loopback-only restrictions.

The guest build initializes GTK before obtaining the default GDK display
from the existing Mutter connection. The earlier GTK 4.14 binary cannot
be used for Debian GTK 4.18. The seat keeps the distribution bus activation
directories unchanged. Diagnostic tags distinguish a missing executable,
a failed private start and an already-owned name. If necessary the
distribution services can still start for the desktop. Only the fixed
owner passes the separate chooser check. A failed activation cannot
shut down the desktop. The ordinary diagnostics retain the earlier build.

For the closed-shadow input guard on build 41890, run
`node verify-guest-input.mjs "$PINNED_WEBVIEW_ASAR"`. This executes the
hash-checked typing and paste predicates with inert event paths. The
stock capture listener sees the outer host. Its existing character-input
boundary keeps the host out of the main composer redirect logic.

For an isolated browser-engine regression, append `--closed-dom` to that
command. It needs an existing PyQt5 WebEngine and permission to create
private Bubblewrap namespaces. No VM or shared display is used. The
off-the-record page runs the actual launcher and original pinned routing
functions on a closed shadow root. Removing the marker on the same tree
must redirect a digit to the test composer. Restoring it must preserve the
composer through typing, selection edits, deletion and a blank reopen.
Outside input must still reach the composer.

This checks synthetic DOM events followed by browser editing commands.
The ordinary composer is represented by a test textarea. Local presentation
changes drive closure and reopening. The check cannot establish trusted
physical keystrokes, live window focus, account eligibility or submission to
a service. The two verification scripts stay out of the guest runtime.

## Optional private Calculator and voice prerequisites

The candidate includes a dedicated fixture owner. It does not install
packages, change the running console, expose the host display or include
any audio. The pristine Debian package manifests for this trial contain
GNOME Calculator 48.1, GTK 3 introspection, PipeWire 1.4.2, PipeWire Pulse,
WirePlumber 0.5.8 and Bubblewrap 0.12. They lack `xvfb`, `xauth`,
`python3-xlib`, `python3-pyatspi` and `at-spi2-core`. These packages and
their normal signed dependencies belong in a separately provisioned
disposable image. The Python media overlay must supply Pillow. Verify a
fresh private Xvfb and accessibility bus inside the stock application
sandbox before use. If nested isolation is unavailable, leave this
feature disabled. Do not substitute a real display or input device.

The original console passes `-audiodev none,id=silent`, has no sound card
and uses `--spice-disable-audio`. A separately approved voice console would
need a virtual sound card and matching guest kernel modules, viewer audio
negotiation, the guest audio service and browser-visible capture source,
followed by ordinary application microphone permission. The existing
PipeWire socket by itself establishes none of these. No such console or
microphone permission is enabled by the candidate. The private clip path
uses memory only and requires no device. See VOICE-TRIAL.md in the
research checkout for the optional input format and explicit selection.

## Separate voice entry, conditional on provisioning

The ISO contains `src/scripts/skydive-linux/open-voice`, a guest-only
entry for a separately provisioned console. The existing seat never runs
it. It uses the ordinary single-instance lock. The host requires the
persistent sealed boot and a unique `skydive_voice` marker. Only this
separate mode checks the guest user's own `/run/user/1000/pulse/native`
socket and mounts it read-only at the private runtime path. Private clip
mounts are excluded from this mode. No host socket, sound device or
recording file is an input to this entry.

A real voice test needs a separately authorized guest audio backend,
guest-only virtual sound hardware with working drivers, the guest's
audio service and session manager, and permission through the ordinary
browser flow. The staged host contains its own isolated-world capture
provider. The voice controls require a real product operation and a
successful private binary capability check. Neither a working product
operation nor a permissioned stream has been observed. The stock silent
path, VM configuration and permission policy are unchanged. No test invokes
the audio-enabled entry. See [VOICE-TRIAL.md](VOICE-TRIAL.md) for checks.
