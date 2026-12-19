# Direct access to the Codex-Linux guest on the reference machine

Only for a separately provisioned development guest. Set `SKYDIVE_VM_ROOT` to the private absolute directory containing `persistent/` first. Use this command from the repository root. It prints the verified VM identity
when invoked without a command. It fails if the managed guest is absent.

```bash
/usr/bin/python3 -IB src/scripts/skydive-linux/guest-command.py
/usr/bin/python3 -IB src/scripts/skydive-linux/guest-command.py -- /usr/bin/id -un
/usr/bin/python3 -IB src/scripts/skydive-linux/guest-command.py -- /usr/bin/gsettings get org.gnome.desktop.interface clock-format
```

The tool checks the exact VM, disk, kernel argument, build ID, virtio port,
desktop, ordinary `trial` identity, no-new-privileges status and RPC list.
Commands use absolute **guest** executable paths. Results are JSON. The exit
status follows the guest command. After a cold start, once the VM process
exists, use `--wait 125` before `--` to allow time for the guest desktop to
initialize. The default command timeout is 20 seconds. Use
`--timeout 60` before `--` for a longer diagnostic. A lost reply does not prove
a command failed. Check the outcome before repeating writes. Use a short
argument list, bound the output, and pass no secrets.

The guest cannot send commands back to the host over this channel. The host
tool accepts no inbound connections, never invokes a host shell and treats
guest output as untrusted data. QEMU hosts a private Unix socket in its
owner-only temporary runtime. The client verifies the process behind it
and uses an exclusive lock to serialize local calls. Any process already
running as the same host user with access to the socket can issue guest
commands as `trial`. Keep that account and runtime private. The previously
configured SPICE clipboard is a separate connection.

The desktop session starts a Debian QEMU guest agent with the session user's
identity and no added privileges. Its only enabled operations are sync,
ping, service information, guest execution and result retrieval. There is
no SSH listener, port forward, shared directory or guest-side access to
host commands. A normal poweroff removes the socket. Use the preserved
non-managed launcher to boot without the agent.

## Working rules

- If a sandbox cannot see the host process namespace or runtime socket,
  use an approved host-side invocation of this exact tool. Never fall back
  to executing a guest command locally. Never print personal data or inspect
  credentials, microphones, clipboard or account storage for diagnostics.
- Guest shell access is distinct from permission to send input. No host
  shortcuts, focus changes, mouse moves, keyboard events or GUI automation.
  Ask the desktop owner using an interactive question and await explicit approval before
  shared desktop control or a disruptive restart. A focused viewer cannot
  guarantee that a shortcut will reach the VM.
- For Skydive, leave activation, recording selection and genuine account tests
  to the coordinating thread. Do not use guest commands to fabricate
  product events, consent, readiness or actions.

## Build and recovery

### App-only development cycle

With the persistent guest already running the `71176e4` boot kit,
`guest-dev-update.py FULL_COMMIT EXTRACTED_KIT --stage` stages a committed
development build over the private channel. It checks source hashes and
the immutable boot inputs, copies the unchanged public files in the VM
and checks the resulting launcher. It never launches or stops anything.
The guest entry point is `/home/trial/skydive-dev-FULL_COMMIT/src/scripts/skydive-linux/run-host.mjs`.
Run that file with the guest's Node, its ordinary `--guest-persistent` option,
the original working directory and the guest app lock. Verify the read-only
`DEVELOPMENT_REVISION` and loaded file hashes in the actual application.
Treat the boot revision and application revision as distinct. App-only
changes leave the VM, sign-in, installed Codex and existing shortcut intact.

The development peer saves bounded incoming and outgoing data-channel
frames, direction, binary flag, timestamps and media counters under
`/home/trial/.skydive-codex/state/skydive-peer-*/events.jsonl`. Frame bytes
are base64. Incoming Opus, when received, is decoded into `reply.s16le`
(mono, 24 kHz, at most 90 seconds). Keep those private guest records local.
Correlate the creation ID with the corresponding HTTP answer, and the
closing event with the outgoing close ID. Local packet counts alone cannot
establish a correct reply.

The [seat builder](guest-channel-seat.py) consumes the verified persistent
GNOME seat and extracted public Debian 13 amd64 packages. It reads only pinned
files, uses no package scripts, and verifies every output member. The three
Debian packages are `qemu-guest-agent` 1:10.0.13+ds-0+deb13u1,
`libnuma1` 2.0.19-1 and `liburing2` 2.9-1. See the
[QEMU guest agent reference](https://www.qemu.org/docs/master/interop/qemu-ga.html)
and [protocol](https://www.qemu.org/docs/master/interop/qemu-ga-ref.html).

On the reference machine use the separate launcher `persistent/Start-Codex-Managed` in the
existing VM folder. It preserves the original boot and storage checks,
adds one private virtio-serial port and uses the same disk lock. The
launcher `persistent/Start-Codex-63c3e2fab653-fc82b7-4142d8` boots the same
Codex build without the port. The agent and its two private libraries live
in guest RAM. The shell setting is unchanged. This channel does not change
the Codex package or enable a Skydive session.

## Optional channel for the full media seat

The full GNOME, portal and media archive uses the startup from 855cf34.
Its pinned SHA-256 is
`94543579c6d1e4337446515cb0fc53e2e07ae080409b15239e2c9aee8bb90178`.
The plain seat remains the no-port option. The original three-argument
management builder still targets the separate fc82b7 seat. No builder
boots a VM, connects to a guest, or updates an existing launcher.

For the checked candidate use the readback of `guest-a08f43f.iso`
(SHA-256 `94234b37e554bdfdac043a3df79a9793c6d49d700f04be337ec3c31b7b5c0b92`).
The variables below name the original full CPIO, the extracted signed
payload directory containing `usr/`, and the verified ISO readback
directory containing `REVISION` and `SHA256SUMS`. From this directory
the following check uses one temporary archive and discards it.

```sh
/usr/bin/python3 -IB guest-channel-seat.py "$MEDIA_SEAT" "$PAYLOAD" \
  --media-kit "$KIT_READBACK" --revision a08f43ff62c1bc058ccb99db1eee64c10fe3de27 \
  --manifest 99768d5a692ee07e4f2c5d64170dd0aabaa2207bd6e20349ff99bf006fd6fcc1 \
  --check-only
```

To prepare a separate artifact, use a new output path in place of
`--check-only`. The tested output has 544 members and SHA-256
`8d9d85287c7ce1733a2cbcdcdf694b8dd355c0f29d9c5e8b1a147762ba16a1bc`.
Every other kit needs its own reviewed full revision and manifest digest.
The builder refuses incomplete pins, wrong content or an existing output.
Use `test-guest-channel-seat.py "$MEDIA_SEAT" "$PAYLOAD" "$KIT_READBACK"`
with isolated Python for the complete offline regression on this pairing.

A later authorized launch needs a separately validated manifest pairing
the new seat with its exact read-only kit, the ordinary persistent guest
disk and boot checks, the existing disk lock, one private guest-agent port
and the host's owner-only socket. The guest requires exactly one each of
`skydive_persistent`, `skydive_online`, `skydive_visible`,
`skydive_guest_debug` and the matching `kit_revision=` value. It verifies
the mounted revision and manifest before bringing up the user agent after
the compositor and before the private portal. The agent runs with uid
1000, no new privileges and the same five RPCs. Only the named virtio
port receives a 0600 rule. Portal, media, networking and device grants
remain independent.

The host identity check reports the currently managed VM. Compare the
reported revision with the intended kit before any separately authorized
guest action. A different managed boot is never an acceptable fallback.
On a missing port, identity mismatch or absent endpoint stop the guest
action. Do not retry it through the host or viewer.
