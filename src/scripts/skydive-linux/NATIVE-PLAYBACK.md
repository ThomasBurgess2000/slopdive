# Muting the local Linux playback output

The [native playback module](native-playback.rs) sits after
[Opus decode](native-av.rs). Closing the WebRTC sender stops new media but
the receiver can continue returning a decaying signal. The playback owner
drops queued PCM, prepares the ALSA device and writes one zero block
synchronously at stop. It substitutes zeros for subsequent 10 ms blocks
until an explicit new session starts. Only the current session can write or
mute the output. A repeated stop is idempotent.

## Reproduce

Use the [pinned native build](NATIVE-VIDEO.md#reproduce-on-x86-64-linux),
including libasound2-dev, and a private cache. Node 22 is used by the
standalone controller check. Rebuild once for this revision. The runner
checks the source and ELF hashes in `$cache/elf-session/build.json`.

```sh
runner=./src/scripts/skydive-linux/run-native-video
"$runner" av "$cache"
"$runner" playback "$cache"
"$runner" controller "$cache"
```

- `av` retains the original A/V timing, packet, stop and decoder-tail checks
  and adds output verification.
- `playback` interrupts the first session while the sender continues for
  another 150 ms. It then creates fresh WebRTC peers and media tracks on the
  same playback owner, injects a stale write and stop from the first session,
  and tests normal stop on the second session.
- `controller` exercises the [fixture controller](host-controller.cjs)
  in standalone Node with its native option enabled. The [regression](test-native-controller.cjs)
  runs explicit stop, interruption with a fresh decode while muted, and
  the existing context disposal function in separate sandboxes. It also
  sends an early mute to the peer's stdin after the second captured colour
  and requires acknowledgement before the ready event.

## What is measured

ALSA runs with a private configuration, no sound devices, no desktop
sockets and no platform capture or playback. The two file plugins have
null slaves. Their raw byte taps exist only in the sandbox's temporary
memory filesystem. One receives exactly the decoded PCM and the other
receives playback output. The test checks the bytes after the devices
close. It requires all of the following.

1. The transport-only control reproduces the original decoded PCM, including
   nonzero audio in the first block after mute and more than 480 nonzero
   samples after the cut.
2. Before each stop, playback matches the control byte for byte and contains
   a signal. From the first stop write to the next session every sample is
   zero. There is no grace period on this output check.
3. The first zero write time covers the synchronous playback operation.
   Controller round trips include command and acknowledgement delivery.
   Neither measures physical speaker latency. The decoder tail is measured
   separately from sender closure, which can occur later than mute.
4. The native controller checks require a mute acknowledgement, explicit
   stop, a verified output report, zero exit and an empty child tree.
   The ordinary Python fixture remains the default.

## Integration boundary

The disposable Codex host's native child gathered no UDP candidates.
Local UDP checks in that child returned `EACCES` on IPv4 and IPv6 loopback.
No permission was changed. The standalone controller never connects to
Codex or acts as a relay. The in-app native path remains unverified and
requires a supported host integration environment. The standalone tests
use generated media only and establish no production Skydive access.

## the reference machine verification on 15 December 2026

Five fresh sandbox runs each used two
consecutive sessions on one ALSA playback owner. The first session
interrupted playback 150 ms before sender close. The second ended normally.
Across the ten sessions, all 1,224,480 active output samples matched the
received PCM exactly. All 770,400 samples from mute to session end were zero.
The unmuted control had 309,463 nonzero samples over the corresponding
post-mute windows, including the interval when the first sender continued.
The last nonzero decoder block arrived 550.186–614.581 ms after transport
closure. The first zero write took 12–41 µs at the virtual PCM boundary.
The control had nonzero audio in the first block after every cut.

The separate `av` test passed six times, with 36 matched A/V markers.
Its median audio-minus-video offset was +29.017 ms, and its last nonzero
decoder blocks occurred 528.403–595.895 ms after sender close. The raw
three-frame test and the six-colour H.264 regression both passed. A scratch
build that continued forwarding decoded PCM after stop failed the output
check even though the two WebRTC peers closed.

| Controller action | Mute acknowledgement | Teardown including the decoder observation period |
| --- | ---: | ---: |
| Explicit stop | 3.046 ms | 1,557 ms |
| Interruption | 1.522 ms | 1,712 ms |
| Context shutdown | 3.078 ms | 1,578 ms |

After interruption, another video frame and 6,720 decoded tone samples
arrived while playback stayed silent. All three child trees were empty
before sandbox exit. The startup check observed mute, ready, verified
output and empty tree in that order. The timings above are individual
local observations.

The clean build reused the [pinned inputs](NATIVE-VIDEO.md#build-inputs)
and linked the installed `libasound.so.2` (ALSA 1.2.11). No hardware
playback, physical interruption detection or real session was tested.

| Build input or output | SHA-256 |
| --- | --- |
| Playback | `164c7ff25361c9bb4cae228b8c7ddbfbfcd2e152b0c2a13e08351f82a70fd95c` |
| Native A/V | `702899970f3b9d137ac90bf02060974db480b912409d2b882460e04ad2915747` |
| Capture entry | `b160483a193d43fa9ead5c55a7bf7be8c53d9c77e17bc80fdc5f5426ab1b0bf3` |
| Transport | `cb23ca99402ed5a8a3309f67592d2bd29cbb2c1e429e3e8c8e8bc99451f9bba7` |
| Linux executable | `392ee5189e15ede0a18af93616369264baa76b13ca9e5e13640b550eb92c735b` |
