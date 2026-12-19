# Skydive on Linux: local adapter experiment

This tests the Linux side of a possible port. It **does not run Skydive**.
The macOS host (26.1212.21740) hands off to a separate native Skydive app.
Its display capture, media encoding, input execution and interruption roles
motivate this test. The Linux host of the same version lacks that launcher.
Local tests use no OpenAI session, account, model, credentials or external
network. The [online guest launcher](#online-guest-launcher) supports
interactive sign-in. [Persistent guest mode](#persistent-guest-mode)
retains application settings on its own VM disk.

For the single-window Start → generated audio and video → Interrupt →
silence → Stop → fresh Start check, see [local UI media verification](LOCAL-MEDIA.md).
It uses the in-memory codec path and virtual ALSA output. The standalone
WebRTC checks remain separate.

From the root of this worktree:

```sh
./src/scripts/skydive-linux/run
```

A passing run exits 0 and prints one JSON record. D-Bus service activation and
Xvfb extension notices can appear on stderr. No desktop session is required.
The wrapper creates a fresh private Xvfb display, home and D-Bus session.
It refuses to target the user's desktop. No real microphone or speakers are
opened. No media is saved.

1. Capture the generated GTK canvas continuously at 640×360, 30 fps. GStreamer
   encodes H.264 and a synthetic 440 Hz tone (Opus). Both pass through in-memory
   RTP packetizers, header and sequence checks, depacketizers and decoders.
   These are test settings, not claims about production codecs or frame rate.
2. Use Condux's Linux accessibility driver to activate one named button in
   the fixture process. Check that the decoded video changes from blue to green.
   Real input fallback is disabled.
3. Queue a second click while the first action is still verifying the frame.
   Simulate pointer motion only inside Xvfb. Check that the motion observer
   cancels pending work, stale actions stay invalid after re-arming, and the
   fixture reports one click, never two. An action already in flight cannot be
   undone. Check both media streams stop.

Timing fields describe this local loop only. RTP loopback is **not WebRTC**.
No service connection, signaling, remote action protocol, real audio,
Wayland support or physical user takeover is tested. A live port still needs
an authorized Skydive client interface and a user-approved desktop session.

Tested on Ubuntu 24.04 with `/usr/bin/python3`, Xvfb, xauth, dbus-run-session,
timeout, AT-SPI, python3-{gi,gi-cairo,pyatspi,xlib}, gir1.2-gtk-3.0,
gir1.2-gstreamer-1.0, gir1.2-gst-plugins-base-1.0, GStreamer 1.0 plugins
(base, good, bad, ugly) and libav.

## Linux launch availability

The disposable patch integrates the Linux window and host on
**26.1212.32238, build 41890**. It pins the complete installed
host and renderer archives. It stages the [availability guard](launch-preflight.cjs),
[window binding](launch-host.cjs), [local companion](local-companion.mts),
[session controller](local-session.mts), [portal adapter](portal-adapter.cjs),
[private observer](portal-watch.py), [window desktop](window-desktop.mts),
[connection modules](connection/stage.mjs), isolation check and supervisor.
It excludes the media fixture, synthetic session signals and Mac renderer
input. The signed-out window must have no launcher, setup panel or reply.

From the checkout root, the following checks require no app launch.

```sh
node src/scripts/skydive-linux/launch-preflight.test.mjs
node src/scripts/skydive-linux/run-host.mjs --preflight --stage-only
```

The first command covers negative inputs, withdrawal during reads, window
ownership and verifier failures. The second builds and syntax-checks both
archives, checks binding order, removes staging and verifies the input hashes.
Neither command establishes what a running window received.

The runtime check is `node src/scripts/skydive-linux/run-host.mjs --preflight`
in an environment already approved for the disposable sandbox below. It
requires the same isolated profile, private Xvfb and network namespace. If
the sandbox cannot start, the runtime result stays unverified. The Linux
renderer calls the per-window availability service through the existing
public RPC at service installation. The diagnostic checks cancellation,
a fresh request, host revalidation, replay and another independent request.
Both fresh checks must stop at sign-out. The verifier requires zero reads
of the signed-in gate, zero calls to native open, settings unavailable,
a closed composer, idle preparation and a closed session in both records.
The separate [diagnostic service](launch-diagnostic.cjs) checks that the
session owner rejects a missing client, preparation rejects a missing owner
and the presenter stays empty. It checks the renderer DOM for absence of
the panel before quitting the disposable host. The verifier requires independent host observations, window
release, context disposal and both process-tree reports.

The host reads the local connection's authentication method without requesting
a token or refresh. With no method or cached principal it checks for an
explicitly empty account. A pending account change or inconclusive read
cannot establish sign-out. The existing published evaluation service selects
a client only for the current ChatGPT principal. Its null-principal branch
returns no client. This does not evaluate a signed-in product gate. The
original per-window WebRTC policy object supplies the application policy
decision. It cannot establish OS socket access or Linux consent.

For a confirmed, unexpired ChatGPT principal and unrestricted application
policy, the guard awaits the host's own published client. It requires the
same client from the per-principal selector, matching account and user in
its current context, and an unchanged live window. It reads the managed
companion gate once through the normal client. Only a literal true clears
the feature check. False is reported as disabled without inferring why.
Loading, ambiguity, errors and missing data cannot reuse a previous result.
Each availability and launch read starts fresh. The five-second limit covers
the complete lookup, including the preliminary Linux account and policy
reads. Revocation cancels the wait and late completions cannot act.

The matched Mac 26.1212.32238 host member
`.vite/build/early-bootstrap-916-9df7c52764eb9540.js` has the managed
selector at bytes [3754241, 3754260) and the decision at [3458282, 3458944).
The selector test pins the quoted value's SHA-256. The publication class
and identity matchers at Mac 886949 and Linux 886944 agree under local
identifier renaming. The 306-byte pair of client lookups at Mac 889405
and Linux 889400 is identical. The new selector lives in the staged host
binding only. The renderer supplies no account, client, gate or grant.

The principal is a value. The app server builds a fresh object when
publishing a snapshot. The Linux window wrapper reads that snapshot's
account and may return the same reference until the snapshot is replaced.
The guard copies the user ID, account ID and expiry into a private, one-use
snapshot. It compares those fields on revalidation, including across
availability and launch. An unknown cache entry and explicit absence are
distinct. A sign-out finding requires a separate explicit empty account.
Login signals and selected evaluation clients retain reference checks
because those objects have lifetimes independent of the account snapshot.
The staging check pins these contracts in both original members and leaves
the app-server member unchanged. Negative source tests use non-personal
unit values and only an absent or disabled gate. They never run in the app.

A revision belongs to one window and one read. It is consumed on recheck,
and account, connection, policy, evaluation and window changes invalidate
it. The existing host release hook covers main-frame navigation, renderer
loss and destruction. The connection registry is created **after** the
controller, so ownership must look it up lazily. See [host-patch.mjs](host-patch.mjs)
for the pinned construction order. Useful byte positions in the original
bootstrap are 3723233, 3723631, 3727995, 3728845, 3849395, 3857881 and 4315277.
The packaged `.vite/build/app-server-host.js` contains the auth method,
account read and auth status request at 1352726, 1353737 and 1355847.

No revision can start a session. An authoritative product decision for the
current principal, actual Linux grants and a supported client handoff are
still required for a remote session. Never treat a test signal, a matching
feature publication, or the generic onboarding permission result as a grant.

## Window launcher and passive receive path

The [renderer](launcher-ui.mjs) creates its DOM only when the host reports
an eligible account, valid policy, primary uncovered window and usable
portal capabilities. With these prerequisites but no trusted signed-in
client, explicit Open creates a local companion and editable draft.
A second Open reuses that owner. This state cannot send a draft,
request a grant or start a remote session. A hidden window waits for
account, connection, policy and publication changes without periodic
account reads. A cancelled, superseded or unloaded view cannot restore
old text when a delayed RPC resolves.

On the first revalidated Open the trusted main-process integration can
supply a signed-in operation from the [fixed product constructor](OFFER-BOUNDARY.md#contract-for-a-fresh-desktop) to
`context.attachOffer(origin, login, authorizedOffer)` in
[launch-host.cjs](launch-host.cjs). This constructs the signalling client
and calls `attachSignedInClient` for the exact WebContents, confirmed login
and current published evaluator. A different evaluator invalidates the
operation even for the same principal. The detach function retires the binding.
Only the ordinary launcher can attach a client. The observer, test driver
and renderer have no registration route. One client cannot be reassigned
to another window. A replacement retires the previous registration.

The input is the actual [SignedInClient](connection/owner.mts), such as
the [signalling client](connection/admission.mts) created by an approved
authenticated offer operation and application plan. No credential, login,
media plan, session handle or permission decision is accepted from the
renderer. The signed-in client does not supply the desktop grant. No
production client is supplied by this checkout. The [matched host
review](OFFER-BOUNDARY.md) records what the Mac launcher passes to the
native app, the Linux services checked and the missing signed-in operation.

A live assignment permits a rechecked local open and onboarding. Only a
current desktop grant can construct the session owner and bind
`preparePeer` to the existing [LocalDesktop](local-companion.mts).
Transmission remains conditional on independent service and transport
readiness. The trusted host owns the decoder, callbacks and receipts.
Only current plain text can cross into the dedicated remote reply
output. Remote strings use `textContent` with no HTML, links, input or
tool execution. Receipt and task events do not attribute displayed text
to a submission. Cancellation and grant loss clear the active surface.

The separate **Add field to generated image** action requires a focused
primary window with its current grant, a usable guest and an application-ready
session. The host pins the attempt, rechecks the account and policy, and
confirms a real browser activation before calling
`sessionOwner.openSyntheticSurface(grant)`. No editor opens on login,
grant selection, receipt of a reply or session startup. Without the
approved product operation this control stays absent.

The only preview is the generated 640 × 64 luma strip. The renderer cannot
request other rows, send coordinates or forward keystrokes. Remove, blur
and receiver interruption withdraw the field. An old activation or preview
cannot populate a new attempt. Stop and grant loss tear down the source.
The five-second bound on editor operations is a local safety limit. The
offscreen regression exercises rendering and refusal with no live grant
or positive service decision.

The [outgoing encoder](connection/outgoing.mts) defines the draft limit.
The renderer displays the UTF-8 byte budget, preserves invalid text for
editing and rechecks the draft after a pending availability read. Only
the unchanged text of a completed handoff can be cleared on Send.
The main process validates independently before creating a peer.

Stop clears the panel and local draft immediately. Only an owned,
fully ready session can use the encoder's one-second close interval.
The receiver retires before the close request and the media child is
instructed to pause both streams before writing the frame. Window loss,
page unload, permission or identity loss, failure and pre-ready Stop
cancel immediately. The close deadline bounds the authorized interval.
Local teardown must still finish and can report failure. The UI makes
no claim of a remote acknowledgement.

The following source checks use local state transitions and negative
cases. No service result, active user grant or signed-in client is needed.

```sh
node src/scripts/skydive-linux/draft-boundary.test.mjs
node src/scripts/skydive-linux/local-companion.test.mjs
node src/scripts/skydive-linux/window-desktop.test.mjs
```

### Offline builds and normal sign-in boundary

The following staging check creates the non-driving launcher, imports
the staged session code, verifies missing-client refusal, emits hashes
and removes both temporary archives. It has no quit RPC, automated
launcher driver, OS chooser helper or native service credentials.

```sh
node src/scripts/skydive-linux/run-host.mjs --stage-launcher
```

Add `--nice-plugin=/absolute/path/to/libgstnice.so` when staging with
the verified private Ubuntu ICE library. The same optional hash-checked
asset is supported by the isolated virtual desktop checks. Staging the
library does not exercise an ICE connection. [Source checks](window-desktop.test.mjs)
require no desktop.

### Stock Electron sandbox

Use the small check first on an approved, disconnected guest.

```sh
node src/scripts/skydive-linux/run-host.mjs --sandbox-readiness
```

It runs unprivileged, short-lived namespace checks with /usr/bin/true
under the same outer Bubblewrap restrictions as the desktop. It never
starts Codex or copies an archive. A successful result is only a
prerequisite. Exit 78 indicates the candidate does not support this route.

`--sandboxed-launcher` keeps Chromium's application sandbox enabled.
Its observer requires the primary signed-out window, context isolation,
sandboxed web preferences, no Node integration, the renderer's own
seccomp filter, no effective process capabilities, no new privileges
and no visible Skydive controls. Failure before any of these checks does
not qualify as a launch. The process supervisors record a failed drain
separately from a successful run. This mode does not stage chooser code.
It also accepts the verified private backend with `--portal-backend=PATH`
when testing the isolated GNOME desktop without an interactive request.

On the reference machine (Ubuntu 24.04.4, 6.8.0-147-generic), both packaged and private portal
runs reached desktop readiness. Within that environment a fresh user
namespace succeeded, while a user namespace combined with a PID namespace,
network namespace, or both was denied. The Codex child inherited both its
app profile and the restricted Bubblewrap child profile. The packaged
child rules deny capabilities. This is consistent with the observed
restriction. There was no matching per-call kernel audit record proving
the specific rule. No separate sandbox helper shipped with this package.
Chromium reported “No usable sandbox” and exited before window creation.
The installed desktop launcher invokes that same binary directly.

The original Xvfb and Mutter diagnostics keep their existing outer
Bubblewrap isolation and legacy Electron sandbox exception. They do not
establish a stock sandbox launch. Never use them for credentials.

[Guest instructions](GUEST.md) describe the clean disposable route.
`python3 -IB src/scripts/skydive-linux/guest-kit.py OUTPUT.iso` packages
committed source only and verifies an ISO read-back. The data disc
requires an independently provisioned guest and approved software.
It cannot boot a VM or configure security.

### Online guest launcher

Only the separately provisioned, networked VM can run
`node src/scripts/skydive-linux/run-host.mjs --guest-online` from `/opt/check`.
It runs alone as guest UID 1000. The runner checks the two read-only ISO
mounts, boot markers `skydive_visible` and `skydive_online`, an exact
`kit_revision` matching `REVISION`, and one virtio NIC with an IPv4 default
route alongside loopback. The offline console and diagnostic modes keep
their private network namespaces.

The online launcher stages only the two public application archives in
a private mode-0700 directory under the guest's `/var/tmp`. It requires the
original disposable ext4 virtio root with room for both files plus 64 MiB.
`CONDUX_GUEST_BUNDLE_SPACE` reports unprivileged space and input sizes in MiB
before staging. The builder reads the pinned ISO inputs through temporary
links and atomically replaces each link with a patched regular file. This
writes each output once to the guest snapshot. Its file cache can be
reclaimed inside the guest. The host still needs room for snapshot writes.
The builder exits before Codex starts. The parent verifies the output file
types, binds only those files read-only, and removes both working directories
on exit. No browser or account state goes into the archive directory.

The app uses the guest Wayland display, PipeWire socket and private session
bus, a fresh memory-backed home and the stock Electron sandbox. Sharing the
VM network namespace allows a browser return on guest localhost. There is
no forwarding, browser automation or login relay. The guest needs its own
DNS configuration, CA bundle, xdg-open, GIO and native Firefox ESR with its
desktop entry. Before starting Codex, the sandbox checks both HTTP and HTTPS
handlers, DNS configuration and CA availability without opening a URL.
The launcher discards sandbox output, including errors. The start and closed
messages report process lifetime only. Close any remaining Firefox window
opened inside the sandbox before quitting Codex so its children can drain.

Use the ordinary sign-in UI inside the VM. The packaged host contains
browser and device-code login paths at original bootstrap bytes 1082586
and 1085337. Account eligibility remains a separate product decision.
Only passive portal discovery is allowed in this mode. No chooser helper,
grant or signed-in Skydive exchange is supplied by this launcher.

Run `node src/scripts/skydive-linux/guest-online.test.mjs` for local boundary
and GIO selection checks. They use inert temporary desktop entries and no
browser, account, VM, network request or desktop permission.
`node src/scripts/skydive-linux/guest-bundles.test.mjs` checks disk and
process boundaries, digest block sizes, and byte-for-byte renderer output
against the original copy-first path on a small local archive.

### Persistent guest mode

The persistent VM runs `node src/scripts/skydive-linux/run-host.mjs --guest-persistent`
alone from `/opt/check`. It keeps the online launcher's sandbox, read-only
disc checks, private sockets and normal user login. It additionally requires
the bare `skydive_persistent` boot marker, root disk serial `SKYDIVE_PERSISTENT`,
ext4 on `/dev/vda`, and UID 1000 with a user-owned `/home/trial` that other
users and groups cannot write. The ordinary `--guest-online` mode rejects
this disk and boot marker. No additional kit files are required.

The launcher creates `/home/trial/.skydive-codex` with mode 0700. It holds
an exclusive directory lock for the launch and passes only six pinned
directories to Bubblewrap. These cover Codex home, Electron user data,
XDG configuration, data, state and Firefox's legacy Mozilla directory.
Firefox can also use its XDG profile path. Codex and Firefox manage
their own settings and login state. A service may still require sign-in.
The guest's whole home, unrelated profiles and host folders remain outside
the app sandbox. Runtime sockets, the XDG cache, Chromium's HTTP cache and
other temporary files use memory-backed storage. The launcher never
copies, decodes or reports login records.

The short-lived builder still checks actual guest free space before writing
archives. Plan for about 2.5 GiB free before launch with these builds.
`runtimeHeadroom` in `CONDUX_GUEST_BUNDLE_SPACE` compares space remaining
after archive staging against a 1.8 GiB desktop peak plus 64 MiB. This is
a sizing estimate. The launcher removes its public archive directory on
exit and can recover known partial archive writes on the next launch.
It refuses to remove unrelated entries.

Run `node src/scripts/skydive-linux/guest-persistent.test.mjs --namespace`
where unprivileged Bubblewrap is supported. Two network-isolated sandboxes
write and reopen synthetic settings and check that transient data disappears.
The test uses no account, browser, clipboard, display or VM.

## Private Linux portal discovery

In the approved `--preflight` path the Linux window asks the companion to
discover desktop capabilities. This is independent of user eligibility.
The [observer](portal-watch.py) requires the existing private hostname, home,
runtime directory, loopback-only network or validated online guest, and
temporary bus path. It accepts only
a single private Unix address and makes no fallback connection. The helper
runs with the system Python and python3-gi inside the existing Bubblewrap
namespace. It inherits no display or audio connection.

The observer uses non-activating D-Bus queries. It resolves the current
desktop portal owner, introspects that exact owner, counts exported portal
interfaces, and reads capability properties for ScreenCast and RemoteDesktop
only if present. It checks for the default private PipeWire socket and two
Mutter owners. The socket check alone cannot establish working media. Owner
changes, relevant property changes, bus loss or observer exit retire the
window's outstanding revision. The same loss signal releases any active
local owner. A future grant must have its own revocation signal as well.

The diagnostic closes only its own observer connection while a revision
is outstanding. The host must report the outstanding revision, reject the
old request and withhold a replacement. The existing Xvfb environment
expects no capture or input interfaces and no default PipeWire socket.
A discovery failure cannot satisfy that assertion. The source-only checks
are in `node src/scripts/skydive-linux/portal-adapter.test.mjs`.

The observer never requests a session, enumerates permission records,
opens a PipeWire media stream or sends input. The private virtual desktop
check below supplies the platform services missing from Xvfb.

## Opt-in virtual desktop capability check

Run only in an environment approved for this separate isolated check.
From the checkout root, Node 22 uses the same pinned Linux host and renderer
patches as `--preflight`. The two modes are mutually exclusive.

```sh
node src/scripts/skydive-linux/run-host.mjs --virtual-desktop
```

[The desktop supervisor](virtual-desktop.py) runs under Bubblewrap with
a temporary in-memory home, private D-Bus session and private network, PID,
IPC and hostname namespaces. The runtime starts empty except for the bus
activation directory. It has no system bus, host home, personal runtime,
display, GPU, audio, camera or input device mounts. The runner uses
headless Mutter with software graphics and one virtual 1280×720 output.
It starts a private PipeWire core without an audio session manager.
The GNOME portal and desktop portal are activated only on the private bus.

Before Codex can start, the supervisor checks the PipeWire core response,
the active output via Mutter DisplayConfig, the compositor ownership of the
capture and remote-desktop services, and both portal layers. A bus name can
appear before all interfaces are exported, so discovery has a bounded wait.
The Linux window independently reports portal versions, source and device
masks, required methods and the absence of any consent request. This mode
still requires sign-out, no gate reads, no native opens and invalidation
after the observer disconnects. It checks desktop liveness again after
Codex exits and reaps the two direct services. A forced kill fails the check.
The outer supervisor requires an empty child tree before namespace teardown.

The tested system has Mutter 46.2, PipeWire 1.0.5, xdg-desktop-portal 1.18.4,
its GNOME backend 46.2, Python GI and software Mesa. No portal chooser or
permission response is exercised. Interactive consent needs separate
authorization and an actual grant provider. The virtual desktop result
cannot demonstrate capture, input, feature eligibility or a remote session.

[The offline verifier](verify-virtual-desktop.mjs) takes one diagnostic output
file from the command above. It rejects missing evidence, invalid capabilities,
a changed consent state and traces misclassified as the Xvfb baseline.

## Isolated chooser cancellation

The packaged Ubuntu 46.2-0ubuntu1 GNOME portal exited on SIGSEGV after
caller cancellation in the private desktop. The request and session were
gone, but the backend owner disappeared. The isolated check now requires
a separately built copy of GNOME 46.2 incorporating the upstream
[dialog ownership fix](https://github.com/GNOME/xdg-desktop-portal-gnome/commit/9a4dffaf775f6bdb372768f568167fa2c1187257)
and [signal cleanup](https://github.com/GNOME/xdg-desktop-portal-gnome/commit/056029c6506dd1e7bd285943099e9fcc091cff8b).
The first clears the session's outstanding dialog reference when closing
the request. The second disconnects callbacks before retiring the dialog.
Both changes were applied together. The test cannot isolate their individual
effects. No backend patch is applied to the installed desktop.

The [builder](build-portal.py) consumes [pinned sources](portal-sources.sha256)
for Ubuntu 24.04 amd64. It requires Meson, Ninja, GCC, pkg-config, patch,
the GLib and Wayland development tools, and the system runtime libraries.
It extracts matching development packages into a temporary build tree
without running package scripts. Only the fetch step needs public downloads.
Build under the normal workspace sandbox. No install or service restart
is involved. The command prints the path to the private ELF.

```sh
cache=${SKYDIVE_PORTAL_CACHE:?Choose a private directory for a retained backend}
python3 -IB src/scripts/skydive-linux/build-portal.py "$cache" --fetch
python3 -IB src/scripts/skydive-linux/build-portal.py "$cache"
```

For a disposable build use `test-workspace.py run` from the
[test workflow](NATIVE-UPGRADE.md#worker-workflow) and set
`SKYDIVE_PORTAL_CACHE=$SKYDIVE_TEST_DIR` inside the wrapped shell.
Run the build and any authorized checks together within that workspace.
With separate authorization for the cancellation-only check, use the
following command with the printed path. The runner checks the build hash
both before and after copying the file into the read-only fixture. A different
toolchain may require reviewing and pinning a new reproducible build.
The ordinary Xvfb and virtual desktop checks never stage the chooser code.

```sh
node src/scripts/skydive-linux/run-host.mjs --cancel-chooser --portal-backend="$cache/portal-9943e053c461b793ff5834281250143461f8f861b798f27a2b1c84e5ba17b23e"
```

In this mode the private desktop supervisor waits for the signed-out app
and its descendants to exit. It then runs the [native cancellation check](test-portal-cancel.cjs)
against the same [portal adapter](portal-adapter.cjs) and [request owner](portal-permission.cjs)
used by the companion. Only the verified Node 22.22.1 executable is copied
to the read-only fixture. No personal runtime directory is mounted. The first
request closes when its owner withdraws. The second closes during adapter
shutdown on the same GNOME process. A repeat call from the owner must
reuse the pending operation. A competing owner must be refused.

The [request adapter](portal-request.py) restricts
the offered source category to monitors, supplies no source identifier
or restore token, and subscribes to the request and session signals before
each operation. Session creation and source configuration are preparatory
steps. Neither grants access. Visibility evidence comes from a top-level
window belonging to the private portal backend. Only its role and visibility
state are checked, with no titles, text, pixel reads or input actions.

The caller closes the pending request through the portal. The adapter
checks request removal, window disappearance and session removal. It closes
the session itself only if still exported. A caller close need not produce
a Start response. It cannot establish that a person rejected a request.
The verifier requires continued ownership of the compositor, frontend
and backend, checks the executable of the original backend process, then
requires that process to answer fresh interface queries after cancellation.
A crash or restart fails the test. No stream is opened. See the
[Request.Close contract](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Request.html)
and [session closure](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Session.html).

### Guarded native permission boundary

The [window provider](window-consent.cjs) binds the authentic native
client to an exact window, login lifetime, current principal including
expiry, desktop observer and application network policy. Each action
still requires a fresh evaluation of the managed feature. The provider
also checks the application's own renderer sandbox. No setting, fixture
event, input string or successful account check can grant screen access.

The separate non-driving **build** can stage the interactive provider
with the pinned private GNOME backend. Supply the path emitted by
[build-portal.py](build-portal.py). This builds and hashes the resources,
then removes staging without launching the app or displaying a dialog.

```sh
node src/scripts/skydive-linux/run-host.mjs --stage-launcher --portal-backend="$backend"
```

The existing diagnostic checks exclude [portal-consent.py](portal-consent.py).
Even the cancellation check uses the separate withdrawal-only entry of
[portal-request.py](portal-request.py). Neither can generate a grant. The
source-only onboarding implementation works as follows.

1. A trusted user action in the eligible window requests the Linux chooser.
   A fresh request and session belong to one private bus connection. Only
   a single monitor is offered, with persistence off and no restore token.
2. The provider must see a pending request and the portal's own visible
   window before it can accept a successful Start response on the exact
   request. It requires a single typed monitor selection, the original
   compositor, portal and monitor configuration and a still-open session.
   The monitor node and response body stay private to the helper.
3. The user must choose Continue for a fresh host recheck. A screen selection
   permits only the test-display onboarding step. The current native media
   path still uses generated sources. Nothing opens a display stream,
   microphone, remote input or control channel for the selected display.
4. Stop, window closure, current login or client loss, grant withdrawal,
   desktop changes, portal closure, helper failure or missing heartbeats
   invalidate the grant. The host clears output and drains the owned peer
   and helper. A permission cannot survive into another window.

Only malformed input, denial, missing capabilities and cancellation have
been checked. A genuine user selection, positive handoff and authenticated
service exchange still require a separately authorized interactive guest.
Never run the legacy diagnostic sandbox exception with an account.

## Local companion ownership

In the reviewed Skydive 26.1214.1002552 executable the local settings worker
reports readiness separately from desktop initialization. A pending composer
request can be recorded before initialization. Preparation can precede
submission and the desktop owns the reservation and peer. Relevant relative
image offsets are 0x5ce0a4, 0x3c26ec, 0x3c2710, 0x3ec3fc, 0x1b5c74,
0x4e4824 and 0x59d12c. These are conditional code paths. No remote session
is supplied by the local launch request.

The Linux host checks the current window's identity, WebRTC policy, matching
evaluation and product eligibility before issuing a revocable local open.
Eligibility remains unknown on a signed-out profile. The local lifecycle is owned by
one window at a time. The Linux adapter checks platform capability first.
An interactive onboarding and grant provider is still required. No settings
status or renderer input grants access.

The [source tests](local-companion.test.mjs) exercise the inner lifecycle
separately from authorization using in-process call counters and delayed
operations. Reopen retains pending initialization or the current composer.
Editing a draft never submits it. Preparation can be requested independently
and only one peer starts per owner. Pending submissions keep their draft for
an explicit retry until the existing session controller sees both transport
and application readiness. This is a conservative Linux choice. The native
service contract and exact timing of remote submission remain unverified.

```sh
node src/scripts/skydive-linux/local-companion.test.mjs
tsc --strict --noEmit --target es2022 --module nodenext --allowImportingTsExtensions src/scripts/skydive-linux/local-companion.mts
```

These checks create no identity, positive consent grant, reservation, remote
session or service-ready result. The previously verified native media runner
uses its own test peer and stays outside this host path.

## Linux Codex host fixture

In the official Mac 26.1212.21740 host, the native companion controller is
created by the window context. That host also publishes a per-window RPC
target and closes the controller during context shutdown. The matching
Linux host assigns `null`, omits the per-window target, and has no companion
shutdown. One constructor change would not wire the app. Mac has its own
native workspace bridge; the Linux fixture does not attempt to load it.

From the root of this worktree on Ubuntu 24.04 with the official Linux
Codex/ChatGPT package installed, Node 22, Bubblewrap, the dependencies above,
and `xdpyinfo`:

```sh
node src/scripts/skydive-linux/run-host.mjs
```

The runner copies the archive before changing three version-pinned sites in
one host chunk. The bytes are shared by Linux 26.1212.21740 and 26.1212.32238.
It refuses unknown chunks and never writes to the original archive. It
bind-mounts the patched copy over the resource path **only inside** a private
process, network, display and profile sandbox. The installed executable and
the system libraries are read-only. The runner does not use a normal
browser profile, desktop socket, login or account data.

The fixture owns its own launch switch and a separate, test-only capability.
It leaves product flags unchanged. The default check calls the fixture
adapter at the per-window target seam; it does not send a renderer RPC or
claim the settings page works. The local process runs the generated media
test above. No service is contacted, no account gate is changed, and no
signed-in app, canary or stable instance is installed, closed or restarted.

Success requires the real host to print `CONDUX_FIXTURE_CONTEXT_CREATED`,
`CONDUX_FIXTURE_WINDOW_BOUND`, `CONDUX_FIXTURE_PROOF`, and
`CONDUX_FIXTURE_CONTEXT_DISPOSED`, then exit cleanly. The fixture checks
`closed → visible → working → closed`, one child on reopen, read-only
settings while ready, and verified media shutdown. To test a previously
extracted matching Linux `app.asar`, pass its path as the optional argument.
The test still uses the installed Linux executable and the other read-only
resources on that machine.

## Host lifecycle without a media connection

Use the same runner and the installed Linux Codex executable with a
temporary archive. These cases require no Mac input or native media build.
The first command runs the suite. The [renderer cases](#visible-offline-renderer-check)
also run when `MAC_WEBVIEW_ASAR` is set. The two individual invocations
exercise explicit stop and quitting while the restarted child is working.

```sh
node --test src/scripts/skydive-linux/test-lifecycle.mjs
node src/scripts/skydive-linux/run-host.mjs --lifecycle
node src/scripts/skydive-linux/run-host.mjs --lifecycle --quit-active
```

The [child](lifecycle-peer.py) reads commands from standard input and
writes JSON to standard output. It rejects Python socket operations. The
host still uses its own private Xvfb and D-Bus session. The child never
starts a display, audio device, network service or media engine.

The real host calls the fixture at per-window registration. For this mode
the runner uses Node's TypeScript stripping API to stage the
[session controller](local-session.mts) and [typed inputs](session-inputs.mts)
as temporary ES modules. Tested with Node 22.22.1. The controller wraps
the existing launcher in the host process. Only the test driver supplies
signals. The launcher can report `working` while the session is still
`starting`.

The first open remains pending while the controller requests mute. The child waits for
an explicit start command, which the controller withholds until the mute
acknowledgement. Child readiness alone and transport readiness alone must
both block sampling. Adding application readiness allows the first status
request, which returns zero because the child remains muted. Explicit
stop revokes the callback immediately. A successful exit and empty child
tree must precede the next start.

On the same controller the new child must have a different PID, start
unmuted and return one on its first status request. Reopening it must
preserve that session. This time application readiness arrives first and
sampling stays blocked until transport readiness. A repeated transport
signal must leave the session unchanged. The host delivers all four event
types through the old callback both before and after the new session
becomes ready. All eight deliveries must return `stale`.

During active quit the host reads a second status inside context disposal.
It queues a third request and starts shutdown before that reply arrives.
The [verifier](verify-host.mjs) requires evidence that the child answered
and the session rejected the late result. Repeat shutdown must return
the same promise. Sampling and starting again after disposal must fail.
The status values are control counters with no media content.

### Session source and checks

The controller and [seven conformance tests](session.test.mjs) came from
the offline `skydive-session` handoff against `bd26d904`. The hashes
below identify the original imports. The current controller additionally
preserves an explicit user Stop reason through shutdown.

| File | SHA-256 |
| --- | --- |
| local-session.mts | `595d798df747b51f41e8bf363ab9217a8b3ca6fff30868ddeb1d080215f641c1` |
| session.test.mjs | `be8b57d0ec1eb6bd53abdc94b162216d4f9db3a6d11679858b140eaa92c74386` |

The suite runs those cases against the checkout's current launcher and
supervised child in a separate private namespace. They include duplicate
application readiness, failure before readiness, shutdown during startup
and rejection of pending work. The host tests also corrupt actual traces
to check that premature sampling, accepted stale events and missing
teardown records cannot pass. In two additional disposable source copies
the active-quit runner failed when transport alone permitted sampling
and when a pending result survived shutdown. Both failures removed staging.
To type-check the controller and synthetic signals from the repository
root, use TypeScript 5.9.3 or compatible.

```sh
tsc --strict --noEmit --target es2022 --module nodenext src/scripts/skydive-linux/local-session.mts src/scripts/skydive-linux/session-inputs.mts
```

### Host-only results on Linux Codex 26.1212.32238, 15 December 2026 (812b5e9)

All four top-level tests passed. The imported cases passed 7/7 with eight
supervised children and eight mute acknowledgements. The two host runs
below used separate PID namespaces. Process startup contributes to the
early acknowledgement time.

| Restarted child | First and second PID inside sandbox | Early mute | Second mute | Host tree empty after quit | Sandbox children gone |
| --- | --- | ---: | ---: | ---: | ---: |
| Explicit stop | 412 → 414 | 59.313 ms | 0.514 ms | 4,233 ms | 4,260 ms |
| Active quit | 412 → 414 | 53.642 ms | 0.570 ms | 4,211 ms | 4,242 ms |

In the active case the restarted child closed 72 ms after quit. All four
child exits were zero without forced signals. The runner verified removal
of staging and an unchanged input archive, SHA-256
`e62e3ba46221831aede741a99d03a9b0ef33b688673f3244d7b9f6ff921a100f`.

The [standalone native controller](NATIVE-PLAYBACK.md) passed its own
stop, interruption, disposal and startup checks in separate namespaces.
The host-launched WebRTC child previously received `EACCES` on loopback.
That restriction remains in place. This lifecycle test establishes host
control flow only and makes no claim about hosted WebRTC, renderer
controls or a Skydive service session.

## Visible offline renderer check

This mode combines the [socket-free session lifecycle](#host-lifecycle-without-a-media-connection)
with the [pinned renderer input](#renderer-and-shutdown-checks). The input
may be a Mac archive or the hash-checked compact file. From the repository
root, pass its path in the environment to exercise both renderer cases
alongside the existing host and session tests.

```sh
MAC_WEBVIEW_ASAR=/path/to/input node --test src/scripts/skydive-linux/test-lifecycle.mjs
```

The underlying commands are also available separately. Optionally add
`--views /path/to/new-directory` to export verified 400×76 PNG crops of
the test control. The runner creates the directory after all checks pass.

```sh
node src/scripts/skydive-linux/run-host.mjs --lifecycle --renderer "$MAC_WEBVIEW_ASAR"
node src/scripts/skydive-linux/run-host.mjs --lifecycle --renderer "$MAC_WEBVIEW_ASAR" --quit-active
```

The original fixture used a hidden button and had no visible status.
Only this combined mode shows that button and an **OFFLINE SESSION TEST**
readout. The renderer programmatically clicks the button using the pinned
Mac click, measurement and dispatch functions. Start and Stop reach the
per-window fixture through Linux RPC. The renderer can request the next
checkpoint. The host alone supplies the synthetic signals, including
an interruption on the first open. The readout uses actual session state
and the current child's mute acknowledgement.

| Step | Button | Expected visible status |
| --- | --- | --- |
| Initial or stopped | Start | Closed |
| First startup interrupted before child readiness | Stop | Starting · Muted |
| Transport alone | Stop | Transport ready · Muted |
| Both signals | Stop | Ready · Muted |
| Restart, before and after the application signal alone | Stop | Starting |
| Both signals after restart | Stop | Ready |

The fixture cannot distinguish application-only readiness from initial
startup visually. Both produce `starting` in the session controller.
The host trace checks that application readiness alone still blocks
sampling. It also verifies stale callbacks and outstanding work after
quit. There is no separate interruption button. Quit destroys the window,
so only the explicit-stop case can show the final Closed state.

The renderer checks DOM text, clipping, visibility and hit testing after
painting. The host captures the private window's test rectangle and checks
the status colour and text pixels. The verifier checks the ordered labels,
clicks, mute state and counter reset. The suite deliberately corrupts each
kind of evidence to ensure it is rejected. This tests the disposable control.
The shipping Linux launcher, physical input, real audio and live service
remain outside this check.

### Observed on the reference machine, 15 December 2026

All six top-level tests passed with the compact input, including both
renderer cases, both host-only cases and the seven imported session cases.
The explicit-stop path checked nine visible states. The active-quit path
checked eight and verified a rejected late reply during disposal.
Its restarted child closed 75 ms after quit and the sandbox reported
no remaining descendants at 4,257 ms. Both input archive hashes matched
the table below before and after the runs.

In the separate capture run, the original Closed view and both subsequent
Closed views (1, 5, 9) had identical PNG bytes. The two Starting views
after restart (6, 7) also matched. The first Ready view showed Muted and
a zero counter in the host trace. The restarted Ready view had no mute
label and the new child's counter was one.

## Renderer and shutdown checks

The regression suite includes a real isolated Linux Codex launch. Neither
command requires a Mac archive or credentials.

```sh
node src/scripts/skydive-linux/run-host.mjs --quit-active
node --test src/scripts/skydive-linux/test-shutdown.mjs
```

For the renderer check, supply a locally extracted Mac **26.1212.21740**
`webview.asar` and use the Linux **26.1212.32238** installation. No upstream
archive or callback is checked in. The two commands exercise explicit stop
and quit while streaming, respectively.

```sh
node src/scripts/skydive-linux/run-host.mjs --renderer "$MAC_WEBVIEW_ASAR"
node src/scripts/skydive-linux/run-host.mjs --renderer "$MAC_WEBVIEW_ASAR" --quit-active
```

| Input | SHA-256 |
| --- | --- |
| Mac webview.asar | `1e1290b835735baed2759f63a8c9deaacf1d25755ce2c1a8babe89abecec3917` |
| Linux webview.asar | `326150c70041b600da85ab498a1da9eef7e52066f98d003b43a2eb3dd8c5225d` |
| Linux app.asar used for validation | `e62e3ba46221831aede741a99d03a9b0ef33b688673f3244d7b9f6ff921a100f` |

[renderer-patch.mjs](renderer-patch.mjs) pins the three Mac byte ranges and
individual SHA-256 hashes. A compact input may also contain just those
three ranges concatenated in order (52, 168 and 59 bytes). Both forms
require all three hashes to match. The temporary renderer executes the
original click, measurement and dispatch functions on an invisible,
programmatically clicked element. It verifies that the shipping companion
service is absent. Only the fixture receives commands over Linux window RPC.
This tests neither a visible production button nor a Skydive session.

### What constitutes a clean quit

1. In active mode the host requests Electron quit in the working state.
   The renderer may send only open. During context disposal the probe must
   decode **new** video and audio before the controller sends stop.
2. The peer must acknowledge explicit stop, reach quiet media, report one
   action and exit zero. EOF, fallback signals, a different probe process
   group or a missing completion record fail the test.
3. [supervise.py](supervise.py) runs as a Linux child subreaper around the
   peer, the application and the entire sandbox payload. Each waits for its
   direct child, reaps orphaned descendants and requires the kernel to report
   no remaining children before it returns. These monitors send no signals.
   A namespace teardown alone cannot produce the ordered completion records.
   Reaped PID lists include adopted descendants only.
4. The fixture allows under four seconds from quit to peer closure and
   under eight seconds for the whole payload. These are test deadlines.
   `CONDUX_QUIT_TIMINGS` measures from quit, so in explicit-stop mode the
   peer was already closed when that clock started. The runner removes its
   private staging directory, checks it is absent and rehashes the inputs.
   Only a zero exit with all checks passing counts as success.

The suite also rejects a detached orphan, a hung peer, invalid Mac inputs
and incomplete evidence. It checks interruption during staging. No signal
handler can guarantee removal after SIGKILL or machine failure.

### Recorded run on 2026-12-15

The final Linux 26.1212.32238 renderer runs used the compact input. The
temporary Mac archive was lost after a reboot. All three recovered function
byte strings matched the SHA-256 values measured before the reboot.

| Renderer commands | State at quit | Peer closed after quit | Host tree empty | All sandbox payload children gone |
| --- | --- | --- | --- | --- |
| open | working | 323 ms | 4432 ms | 4460 ms |
| open, stop | closed | Already closed | 4228 ms | 4251 ms |

During active disposal the probe observed one new frame and 960 new audio
samples. It acknowledged stop, reported quiet media and exited zero without
signal fallback. The probe group matched the detached launcher PID (412).
Before the managed timeout fix a run failed this check with group 426 and
launcher 410. Both final runs removed staging and preserved the input hashes.
These are individual local observations, with no live service involved.

See [the native boundary](UPSTREAM-BOUNDARY.md) for what still requires
an authorized client interface and test environment.

See [NATIVE-ABI.md](NATIVE-ABI.md) for the later Mac build's native loader and
WebRTC dependency audit, and the independent public Linux audio-library
test.

For the native Linux capture path, see [NATIVE-VIDEO.md](NATIVE-VIDEO.md).
That build runs LiveKit's public desktop capturer and video source on a
generated X11 display. It checks the raw track, H.264 delivery between
two loopback WebRTC peers and [paired Opus audio, timing and shutdown](NATIVE-AV.md).
[Virtual playback tests](NATIVE-PLAYBACK.md) compare the decoded tail
with ALSA output during interruption, shutdown and a fresh start. The
standalone controller check uses Node without launching Codex. These
native tests require no Mac archive.

The [standalone session test](NATIVE-SESSION.md) runs the same typed
controller with the actual local WebRTC pair. It checks cancellation,
both readiness orders, interruption, stop, restart and stale replies.
Application readiness remains synthetic.
