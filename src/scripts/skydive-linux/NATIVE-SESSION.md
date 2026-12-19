# Standalone session control with native Linux media

The [standalone runner](run-native-video) has a `session` action. It combines
the unchanged [LocalSession](local-session.mts) with the existing
[supervised native controller](test-native-controller.cjs). A single Node
process owns one controller and one session across four successive native
children. It never starts Codex. The test uses the existing private
Bubblewrap environment, generated tones, Xvfb, the virtual ALSA outputs
and two local WebRTC peers.

## Repeat

Use Node 22.22.1 or compatible TypeScript support. Follow the
[offline build instructions](NATIVE-VIDEO.md#reproduce-on-x86-64-linux)
once for this revision. With a verified build already in the private cache,
run from the research checkout.

```sh
./src/scripts/skydive-linux/run-native-video session "$cache"
```

Only the standalone path participates. The runner verifies the executable
and its Rust inputs, clears the environment and starts Node in a fresh
private network namespace. The combined test needs no external interface,
service URL, account, microphone, physical screen or installed Codex app.
It cannot establish whether the production application can launch this
peer or whether a Skydive service would accept it.

## What the combined run establishes

The earlier [session checks](README.md#session-source-and-checks) exercised
typed notifications against a counter. The earlier [media checks](NATIVE-AV.md)
measured actual local encoding and decoding. This test makes the session's
ownership and readiness checks govern the native media request itself.

- Startup acknowledges only that the test process can accept commands.
  The transport event follows actual connection of **both** local WebRTC
  endpoints. Application readiness and startup failures are synthetic
  [typed inputs](session-inputs.mts). The child waits for the session's first
  authorized sample before generating the measured tone and colour sequence.
  Negotiation and WebRTC's own startup traffic can precede application readiness.
- The first two attempts cancel with only one condition satisfied, once
  for each order. Sampling must fail and both attempts must stop with
  zero playback samples. They are excluded from the media totals.
- The third attempt connects first and receives application readiness
  second. Six generated tone and colour markers must reach the receiver.
  Interrupting playback leaves the sender active for a seventh capture.
  The session must obtain another decoded frame and recognized tone samples
  while the [protected output](NATIVE-PLAYBACK.md) stays at digital zero.
- A fresh child starts unmuted on the same controller with a new PID and a
  private temporary directory for its ALSA configuration and taps. This time
  the application signal arrives first. The old callback receives all four
  event types before and after the new attempt becomes ready. Each must
  return `stale`. The new attempt must deliver six markers and nonzero
  playback again.
- Final shutdown starts with a sample pending. The native peer must
  actually answer the request with fresh decoded media. The old owner
  must reject that result. Shutdown must be idempotent and prohibit restart.
  All four attempts require explicit mute acknowledgement, successful exit,
  no forced signals and an empty supervised child tree.

## Recorded on the reference machine, 15 December 2026

Per-attempt measurements cover five
complete runs of the final command. PIDs are local to each namespace and
can repeat across trials. The final media counters include startup traffic
and the extra observation. Matched tone samples count decoded 48 kHz PCM
in recognized 10 ms blocks. Silent samples count actual post-mute writes
to the protected virtual output.

| Check | Observed |
| --- | --- |
| Full command | 5/5 passed |
| One-condition cancellations | 10/10, zero output |
| Media sessions | 10/10, including five fresh restarts |
| Paired markers | 60/60, plus ten extra decoded observations |
| Extra media decoded during the five interruptions | Five frames and 33,600 recognized tone samples |
| Previous-owner notifications rejected on restart | 40/40 |
| In-flight replies rejected on shutdown | 5/5 |
| Receiver packets after drain | 1,289 Opus and 571 H.264 |
| Active output | 1,224,480 samples matched decoder PCM byte for byte |
| Unmuted control after cut | 332,537 nonzero samples |
| Protected output after cut | 792,000 samples, all zero |
| Clean supervised child exits | 20/20 |

The raw, video transport, A/V, playback, four independent controller
cases and seven session conformance cases also passed. In disposable
copies the combined test failed when
transport alone released media, when old callbacks were accepted on a
replacement session, and when a pending response survived shutdown.
During development the outer runner rejected a missing summary field.
Only the complete successful reruns are tabulated.

### Build provenance

The native test used the [existing pins](NATIVE-VIDEO.md#build-inputs).
Available memory fell below the 8 GiB threshold for a second full scratch
build. The frozen Cargo build reused the previously compiled dependencies
in RAM and rebuilt the local executable. Archive hashes, 280 locked crate
inputs, the reduced Cargo lock, the static WebRTC library and the temporary
loopback factory were rechecked. There were no downloads. A fresh full
dependency build was not completed for this revision.

| Input or output | SHA-256 |
| --- | --- |
| Local session source | `595d798df747b51f41e8bf363ab9217a8b3ca6fff30868ddeb1d080215f641c1` |
| Standalone controller test | `8650d903a52ebbc88a38269e1942fb2b710c38e9035aad67604f2e8d824a97e3` |
| Native A/V | `a6946e57cc03b3d21db0b36fc6673ec060b284180ce41f7c2ad7ee85dcb8a629` |
| Playback | `d655c2fd0a4a73a77fe543cd1c544ca511e0634fe4dfdfc0027a19b10815ae76` |
| Tested Linux executable | `e9057eb4adb74949ead2aee1d1beb3f511831a4fb146f24b2377fe5a2d3f5c23` |
