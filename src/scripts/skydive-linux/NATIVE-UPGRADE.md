# Skydive on the native Linux desktop

This is the developer workflow for the pinned Linux ChatGPT package.
The Slopdive developer slots, public preview, official app and optional VM are independent.
The developer build includes only the Skydive host and UI integration.

## User workflow

Run `./dev` in the Slopdive checkout. The actions below are also available as subcommands.

1. **Prepare** builds a private candidate from the same verified download as the preview.
   Repeat after a Slopdive source update. Preparation never starts the app.
2. **Test** opens the candidate using a persistent separate profile. On first
   use, sign in normally. When access is available, one click beside the account menu requests a call.
   The launcher shows progress in place. Click again to cancel. GNOME may
   request a monitor and remote interaction, and Chromium may request mic
   access. Allow these only for a desktop you intend to share. A valid saved
   grant is reused through the normal system portal. The microphone starts
   automatically after the authenticated service is ready. Stop or a lost
   connection ends capture. A new click starts a new call in the same app.
   To record a trial, verify a spoken action, press Stop and quit the canary.
   Dismissing the window to the tray may keep it running.
3. **Promote** is available immediately after a successful live trial of the
   selected build. Confirm the visible results and the exact build ID. The
   launcher checks the build's integrity and selects it for the next stable
   launch. Promotion is independent of diagnostic history and elapsed time.
4. **Run** opens the selected stable Skydive build on its own persistent
   profile. **Rollback** switches the next launch to the previous release.
   Neither action replaces the installed package, changes a running app or
   migrates a profile. Rollback is for the runtime, not profile data.

### When Skydive is unavailable

The keyboard and voice buttons beside the account menu turn red when access
is unavailable. Either button or shortcut opens an explanation. Choose
**Restart Skydive app** to quit and reopen this copy of Codex with its
existing profile. The launcher keeps its lock and verifies the same release
again before opening a fresh process. This checks availability during startup
without starting a call or changing the active channel.

Codex can still publish account, policy and eligibility changes while the
window is open. Network and focus changes never trigger a restart. There is
no periodic settings refresh. A restart cannot grant access.

`status` shows build IDs. `doctor` verifies the candidate's package tree
and local media dependencies. Preparation, doctor, promotion and rollback always
hash the complete tree. Ordinary launches and trial recording verify the release
manifest and compare filesystem metadata against the last full check. A missing
or stale record triggers a full check with progress. The metadata check can detect
ordinary edits, replacements and permission changes. Use doctor when checking for
disk corruption that could leave file metadata unchanged. The verification record
is outside the hashed runtime so launcher updates can serve existing releases.

A failed preparation leaves the selected release and earlier builds intact.
After successful preparation the launcher moves superseded Skydive releases
to Trash. Clean application and isolated test exits retry deferred cleanup.
Every ID in channels.json and its exact shell stays pinned, including
stable, rollback and live trial entries. Unknown, modified or busy releases
defer cleanup. Profiles, the original Condux slots and VM files are outside
this operation. Allow room for both the selected build and its replacement.

Use `./dev prune` to preview unused releases. Use
`./dev prune --trash` to retry a deferred cleanup.
Shared shells go last. On a separate disk a private sibling `Trash` directory can hold restore records.
There is no permanent deletion fallback. Space stays allocated until the
user empties Trash.

## Typing to Skydive

The keyboard button or Ctrl+Shift+Space opens the composer and starts a
text session immediately. Usage checks and the normal GNOME screen and
control grant happen while the composer is open. Screen sharing can begin
before you send, so anything visible on that screen may be seen. The mic
stays off. A spinner shows connection progress and the draft stays editable.

Send becomes available once Skydive is ready, the first timed screen frame
has been confirmed and the draft is valid. Press Enter or click the arrow
to submit. Shift+Enter inserts a line break. Early presses never queue a
send. Retry reconnects without submitting the draft.

Cancel or Escape during setup cancels the connection. Once connected,
Escape hides the composer. The floating bar shows Mic off while sharing.
Continue typing in the same session by reopening the composer. Stop ends
sharing and releases the desktop. Stop before switching between voice and
typing. A text-only run does not prove microphone capture or replace the
voice trial for promotion.

## Independent Skydive updates

Use the same prepare command for each update. The release manifest pins the
downloaded Linux package and its shell patches. After the first split build,
unchanged shell inputs allow a much smaller helper-only build. Its manifest
references the original complete shell directly. Keep both directories.
No active build is overwritten. A changed package or shell patch requires a
fresh shell and restarting the canary. A changed in-process JS bridge needs
a restart but can reuse the same shell.

For compatible Python worker or private ICE-library changes, the running
canary verifies and selects the new components on the next explicit call.
A live call retains its existing processes. The log and trial receipt name
the actual worker release. Stable follows its selected release at app launch.
The assembly checks the private `ice-libraries` cache against the two pinned
hashes from the signed guest media set. Only the peer and doctor use those
libraries. System GStreamer and the stock app stay unchanged.

## Native debugging

[Acceptance criteria and current evidence](NATIVE-RELIABILITY.md)

Set `debugLogging` to `true` in `~/.config/slopdive/config.json` to enable private diagnostics. The rotating logs
are `canary-profile/skydive-debug.jsonl` and `stable-profile/skydive-debug.jsonl`
under the Skydive slot. The terminal also shows progress. Each launch
has a new local run ID. Look for availability, native portal selection,
HTTP status, transport, session creation, audio levels, video confirmations,
inbound event kinds, requested/submitted inputs, reply presentation and
session teardown. Match an errorId to the private `skydive-errors.jsonl`
beside the timeline for the full received service error. Its raw field
may contain sensitive service text. Never paste the whole file into a
report. [Usage notices and debugging](NATIVE-USAGE.md) describes the Mac
reference, coverage, lifetime and limits.
`./dev status` summarises the two profiles separately.
A submitted action means the desktop portal accepted the request.
The default is off. An absolute `XDG_CONFIG_HOME` replaces `~/.config`.
The launcher rereads settings at each app start. For a single launch,
`SKYDIVE_PREVIEW_DEBUG=1` enables logging and `SKYDIVE_PREVIEW_DEBUG=0`
disables it. Offline fixtures keep diagnostics off. Turning logging off
preserves existing files and leaves Mabel's button preference unchanged.
During reliability testing, keep debugging enabled through at least a day of trouble-free real use.
Review trial outcomes with the tester.
There is no automatic cutoff.

## Worker workflow

Integrate into main first. Run `pnpm run check`, `pnpm test` and the applicable isolated tests. Use `pnpm run prepare:canary --skydive` from the integrated checkout.
The profile lives at `$SKYDIVE_DEV_ROOT`, defaulting to
`~/.local/share/slopdive/dev`. Use a private directory on a filesystem
with at least 3 GiB free for preparation. The CLI resolves symlinks.
If the release drive is slow, set `SKYDIVE_BUILD_SCRATCH` to a fast
working directory with sufficient space. Only staging uses that directory.
The destination still gets the full verification before publication.

Run `/usr/bin/python3 -IB src/scripts/skydive-linux/test-overlay-stop.py`
to exercise the GTK controls on an isolated Xvfb display with a reserved panel.
Use an optional path to a prepared skydive-linux directory to test its workers.
Run `node src/scripts/skydive-linux/one-click.test.mjs` for the single-click
lifecycle and `node src/scripts/skydive-linux/usage.test.mjs` for the usage
monitor, error storage and signed-in request fixtures.
Run `/usr/bin/python3 -IB src/scripts/skydive-linux/test-workspace.py composer`
for the real Electron controls. This starts the project Electron binary
on a private Xvfb display with a temporary home and runtime. Run disposable
commands with `test-workspace.py run COMMAND [ARGS...]` and use the provided
`SKYDIVE_TEST_DIR` or `TMPDIR` for generated files. The wrapper removes only
its new private directory on normal exit or test failure. Keep durable logs,
reference binaries, credentials and user files outside the workspace.
The paired native
media check in `test-peer-diagnostics.py` exercises both RTP pads with
local sinks and verifies that no audio buffer leaves in text mode.
In an isolated network namespace with loopback only, run
`node src/scripts/skydive-linux/verify-restart.mjs "$PRIVATE_LIBGSTNICE"`
to exercise fresh helper allocation after a media process exits unexpectedly.

`./dev smoke` checks startup in a disposable Xvfb session
with a private network namespace when permitted by the OS. The optional
`preview` command uses the ordinary browser sandbox on a private display
with a new signed-out profile and normal network connectivity. Neither
qualifies as a live test. Only the user can promote or roll back.

The launcher starts the verified copy with its own home and retains
Chromium's renderer sandbox. On Ubuntu, Chromium may need the installed,
root-owned Chrome sandbox helper. A profile is not a VM. The native app
runs as the desktop user, and an approved portal grant can affect other
apps. Use GNOME on X11 with PipeWire, GTK 3, Python GI, NumPy, Pillow,
GStreamer WebRTC, Opus and H.264 plugins. On Ubuntu 24.04 amd64 an absent
GStreamer ICE plug-in can be supplied privately from the pinned Ubuntu
package. No system installation or VPN change is needed on the reference machine.
