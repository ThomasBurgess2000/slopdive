# Linux Skydive peer and application receiver

[LinuxSessionOwner](owner.mts) owns a real Linux WebRTC peer for generated
media. Its warm reservation is local. The ordinary [desktop constructor](admission.mts) is exported through
`session.mts` and is available only to the trusted host. Registration
does not establish successful service admission.

## Integration

The disposable builder calls `await stageConnection(fixture, { nicePlugin })`
from [stage.mjs](stage.mjs) beside LocalDesktop staging. The plugin argument
is optional on a host with a working system ICE plugin. The destination must
be fresh. Only the trusted host imports the resulting `connection/session.mjs`.

The local host can read `desktopApplicationPlan.media` and call
`prepareDesktopStartup()` before any offer, grant or service client exists.
These return local settings and an empty startup projection. The Mac
desktop handles a pending composer at `3c2598–3c2710` independently of
the reservation path at `3ec344`. Keep the local editor available through
the host's ordinary checks. Never manufacture an exchange method to make
a local editor look connected.

Once the window owns its approved operation, the existing path is

```ts
const client = new LinuxSignallingClient(authorizedOffer)
const sessionOwner = new LinuxSessionOwner(client)
const prepare = preparePeer(sessionOwner, passiveText(replyElement))
```

[LocalDesktop](../local-companion.mts) supplies its revocable lifetime to
`prepare` after the normal account, feature, onboarding and permission
checks. The controller implements the existing [LocalSession](../local-session.mts)
contract. Keep the client, native handles and callbacks inaccessible to RPC.
No renderer message can provide a reservation, answer, receipt or media plan.

- **Reserve.** Calls from the same owner share one pending or unused local
  offer. A competing lifetime cannot claim it. A consumed offer is never reused.
  [The native process](linux-rtc.py) generates 640×360 video and 48 kHz mono
  audio, starting with a blank display and silence. GStreamer attaches
  H.264, Opus and one negotiated data
  channel to the same peer. These are synthetic test sources. No microphone,
  display, camera, speaker or remote desktop action is opened.
- **Open.** Install callbacks, claim the reservation, apply the local offer
  and wait for ICE gathering. Only the normal signed-in client can exchange
  the description. Applying its answer and opening the channel are distinct
  from validating the first application event.
- **Receive and submit.** [The private pipe](native-peer.mjs) uses inherited
  descriptor 3. The child has no stdout or stderr channel. The peer passes
  complete message buffers to [the receiver](receiver.mts). An authorized
  draft becomes one typed input on this peer. Transmitter access ends on
  completion or cancellation.
- **Stop.** Cancellation immediately revokes callbacks and stops the local
  peer. Shutdown waits for child exit and releases an acquired session.
  A stuck native process is killed after three seconds. The adapter stops
  waiting for a cancelled provider call. A session handle returned later is
  closed once without inspecting its answer. The provider remains responsible
  for cancelling work and releasing anything for which it returns no handle.

## Local editor in the generated image

The private window owner can call `await sessionOwner.openSyntheticSurface(grant)`
after explicit interactive use. The optional `desktopGrant` on the window
client must still return the exact signal pinned when the owner was created.
This requires a consumed reservation, applied answer, open channel, matched
application readiness and a current claim. The window does not automatically
call this method. Renderer IPC and incoming application messages have no
editor access.

The handle offers `click(x, y)`, `insert(text)`, `key(name)`, `pixels()` and
`interrupt()`. These are asynchronous operations on [GuestSurface](../guest-surface.py)
in the existing media child. They have no OS input path. Edits report the
local editor's Boolean result only. The key method accepts the bounded names
described below. A concurrent edit is refused. Interruption
invalidates the handle immediately, even when a pixel read is outstanding.
Another explicit opening uses a new generation. Stop and revocation retire
the editor with the peer.

Only the top 64 rows of the 640×360 luma plane are editable. A read returns
40,960 bytes or no value. The source creates each frame afresh. The band
persists between rounds while speech and challenge digits expire. Standby
checks validate the band separately when active and retain the full original
flatness check everywhere else. The ordinary source needs no editor file.
The stager accepts an identical sibling file and rejects mismatches and links.

## Voice without a composer submission

After the user's explicit choice, the trusted window can use
`actions.connect()`, await `actions.waitForApplication()`, and then call
`sessionOwner.startSyntheticVoice(grant)`. The Boolean means only that
the existing generated media source started. It requires a fresh empty
desktop, the original live grant, a matched answer and application-ready
event, the current claim and a completed empty startup. No text is sent,
registered or acknowledged. The trial keeps voice and typed challenge
rounds on separate attempts. A second trigger during playback is refused.

The challenge is a spoken task followed by four independently chosen
spoken digits. A different random four-digit number and progress stay visible
through the entire utterance and tail silence. While waiting for a late
reply the source redraws the same digits with a moving wait indicator.
It releases the image on comparison after playback, replacement or Stop.
Only the generated source can produce these frames. The child opens its private
comparison only after the final word enters the local audio source. The
trusted `voiceChallenges` records have no receipt field. A presentation,
host read, exact comparison, action and remote acknowledgment remain
separate observations. The challenge is a diagnostic. It cannot prove
that Calculator was opened or that a service-commanded action occurred.

### Startup timing on the existing channel

The Mac desktop reads an optional local transceiver reporting preference at
`3dcf60–3dcfa8`. An absent value selects the enabled branch. Both desktop
constructors pass this selection to the peer. After matching creation,
`bea6ac` records two elapsed intervals via `be4694`. This is separate from
requesting inbound picture telemetry. The [ARM64 checks](verify-mac-audio.py)
exercise the preference and the observation clock independently.

For a fresh guest desktop, only the host dispatch callback supplies the
first clock. The peer records channel open, then the owner records validated
application readiness. After the native one-second quiet period, a single
startup report may carry those two elapsed durations and the NTP observation
time in the current channel. User input, the account, a session identifier,
and media content never enter that record. Stop, lost authorization, stale
clocks or an interrupted handoff prevent a late send. Delivery of this timing
record is not evidence of a reply or an instruction to start inference.

The isolated check decodes the actual Opus and video RTP branches, aligns
the whole spoken task, checks ten successive sections and independently
matches each digit against the full vocabulary. A missing middle section
is a negative control. Lead and tail silence are local test choices.
No VAD decision, service timing, spoken reply or device capture is implied.

### Explicit continuation on the same session

The generated voice challenge can advance once into a separately selected
two-clip Calculator trial. Both phases share the same consumed reservation,
peer, audio track, video source, principal and desktop grant. The transition
performs no admission, text submission, application write or automatic
file selection. Standalone clips and the original generated-only mode
remain available on fresh attempts.

1. The private child reports the last word and the end of the entire
   round separately. A completed label can be compared after the last
   word. The child accepts one comparison and stores only the matching
   source generation for handoff. Playback must finish, including tail
   silence and the existing drain, before eligibility.
2. The trusted presenter's `served()` marker may return a one-use
   `confirmVisible()` callback. The window owner calls it only after the
   exact completed candidate is independently observed in that same
   foreground window. A preview, receipt, read, failed verification,
   mismatch or stale callback cannot produce a ticket.
3. `sessionOwner.calculatorTicket(grant)` returns an opaque object only
   while that exact round qualifies. The host keeps it out of renderer
   IPC and revalidates the same visible label after the user's explicit
   choice. The new private trial owns a fresh cancellation signal.
4. `await sessionOwner.continueToCalculator(grant, intent, ticket)`
   consumes that identity. The child independently checks its locally
   matched and completed generation. The owner checks the ticket and
   lifetimes again before enabling Calculator frames. Cancellation or
   conflicting evidence during the conversion retires the reservation.
   A failed precondition before conversion leaves the session unchanged.
5. The first and second clips each need their normal explicit initiation
   and verified image state. The child retires its challenge key and digest
   pool and forbids a return to generated rounds, the editor or continuous
   capture. The trusted voice evidence retains `playbackEnded`,
   `candidateVisible`, `comparison` and `continued` on the original round.
   A later clip cannot reuse that comparison.

[The isolated verifier](verify-trial.py) independently recovers a fresh
pair from decoded audio and video and uses the actual private comparison
before switching the same source to two generated clips. This checks
local lifecycle behavior only. It creates no service reply, capture grant,
physical display or account. The separately guarded private Calculator
check still exercises a standalone clip selection.

## Permission-bound continuous audio

The trusted host calls `await sessionOwner.startMicrophone(grant, intent, permission)`
only after the user's explicit choice, the ordinary capture permission
flow and matched application readiness. The window client's live
`microphoneGrant` getter must identify the same active host stream by
its exact permission signal. It must revoke that signal on capture loss.
The intent and desktop grant have separate identities. A missing or
retired owner returns no handle. This layer cannot enumerate a device,
open a microphone, prompt, acquire permission or select a fallback.

* A `MicrophoneSink` accepts a dedicated 960-byte `Uint8Array` per
  `await sink.write(pcm)`. Each block carries 480 signed little-endian
  16-bit mono samples at 48 kHz. The caller relinquishes the block on
  submission and must clear any rejected input. A true result records
  local acceptance only. No transcript or text submission is involved.
* The main process has one write in flight. The inherited binary pipe
  on descriptor 4 carries a monotonic write time and one block. Control
  acknowledgments contain no samples. The media child holds up to four
  blocks and delays acknowledgment at capacity. Blocks older than 60 ms
  are dropped. A stale partial record retires the stream. Underflow yields
  silence. The raw GStreamer queue is bounded during continuous input.
* `stop()` and `interrupt()` are terminal and idempotent. `closed`
  resolves after shutdown of the handle. The host still owns stopping
  its capture source. Cancellation disarms the handle immediately.
  The child closes the outgoing audio valve and clears queued samples.
  Previously transmitted audio cannot be recalled. There is no recording,
  sample log, retry buffer or secure-erasure guarantee for codec internals.
* Live input excludes generated challenges, the editor, typed submissions
  and recorded clips in that attempt. The trusted host presents its private
  launcher once with `await sink.presentCalculatorFrame(frame)`. The same
  reservation owns the stream, video and command reducer. The first locally
  accepted block permits a decision on a confirmed frame. It says nothing
  about speech content, user intent or service receipt.
* `sink.takeCalculatorButton(frame)` returns a lease only for this stream
  and the exact original image. The host must retain foreground, intent,
  the current desktop grant and the exact microphone permission. Stopping
  the stream retires outstanding decisions, drops any held private picture
  and closes its outgoing video gate. There is no clip-file prerequisite.

The isolated [media checks](verify-trial.py) use only generated PCM,
patterns and local sinks. They test pre-start refusal, binary fragmentation,
bounded backpressure, expiry, silent boundaries, simultaneous images,
interruption and failed restart. The staged check accepts
`--audio-boundary` after the existing private plugin argument to stop
before peer preparation. No in-app microphone permission, browser device,
service connection or received action is established by these checks.

## Private two-clip trial

The connection layer accepts only the trusted host's in-memory selection.
No recording, path, microphone, transcript or playback command enters
through the renderer. The host must verify the private Calculator window
and its controls. The media child never opens a display. The trusted APIs
take the original desktop grant and the same separate trial lifetime.

1. `presentCalculatorFrame(grant, intent, frame)` copies a fresh
   `{pixels, open, buttons, capturedNs}` observation. The first observation must show the private
   launcher. Pixels are one 640×360 8-bit grayscale plane. The child
   appends neutral chroma for I420. Completion requires the matching local
   encoded capture reference as well as the source push.
2. `startManualVoice(grant, intent, pcm)` consumes one explicitly selected
   48 kHz mono signed 16-bit little-endian PCM buffer. The local seven-
   second limit keeps the encoded pipe record below its one-MiB bound.
   There is no file decoder or automatic follow-up. The caller owns its
   buffer. The peer clears its temporary copy, and the child clears the
   queued PCM on completion or Stop. Transient serialization and codec
   buffers are not a secure-erasure guarantee.
3. After the first clip ends, the launch lease must complete on a changed
   image of the open Calculator. Clip two requires another fresh open
   observation through `presentCalculatorFrame`. The new observation
   may repeat the open view, and must differ from the launcher. The child independently
   requires a changed frame after the first clip. A timer never qualifies.
   A second explicit selection is required. Overlap, a third clip and
   interleaving with the generated challenge or editor are refused.

The host is responsible for the truth of the visibility observation.
A pixel change alone cannot establish a Calculator action. Selection
withdrawal denies further use synchronously. Its fallback teardown runs
on the next microtask so that the current explicit Stop can start the
close drain while clearing the presentation. Account, grant, connection
and policy revocation still cancel immediately.

[verify-trial.py](verify-trial.py) uses generated non-verbal signals and
patterns. It verifies decoded samples in eight sections per clip, quiet
boundaries, image timing, one-use behavior and cancellation. The separate
sealed Calculator check exercises the same source with actual private
launcher and Calculator frames, generated tones and locally selected
buttons. A local button hit is never proof of a service command.

**Action handoff.** The native decoder enters the coordinate reader
separately at `ba6c58` and `ba75c0`. It distinguishes absolute and
relative movement. The click branch at `ba68b8` reads a button, checks
the token at `ba743c` and joins the command builder at `ba7a40`.
The local parser has a left-button case at `a6d094`. The update's
capture-time reader at `ba4e84–ba4ebc` distinguishes a positive value
from a missing one. The private owner must independently verify the
changed Calculator display. No code here forwards coordinates to an
application, executes received input or sends an application result.

### Matching a command to a picture

**Mac evidence.** [The pinned byte check](verify-mac.py) follows both
uses of a capture timestamp in Skydive 26.1214.1002552.

* At `388d80 → b41638`, capture timing yields a packed NTP value when
  available. `388e8c → 46ed40` converts its seconds into the NTP era
  nearest the local clock and truncates the binary fraction to milliseconds.
  The value travels through `388f3c`, `38bbf4`, `38c374` and `38c384`
  into the recent-picture entry. The separately acquired submission
  generation is compared at `29c494`. The code checks 1,024 retained
  pictures at `29c4fc` and advances the retirement threshold at `29c594`.
* The same packed capture value is preserved at `388edc` and reaches the
  video path via `3a8ee0`, `38b138`, `38b5a8` and `38b628`. On the
  metadata-bearing branch, `beb3d4` builds supplemental enhancement
  information (SEI). `beb440` and `bcad04–bcad40` associate it with
  the external frame and encoder metadata. The encoder callback reads
  the encoded buffer at `bc9cb4`, replaces it at `bc9f38` and reads
  it back at `bc9f48`. The branch can also carry no SEI.
* A command path reads the optional capture time at `39ee5c–39ee60`,
  checks the display fence at `39ee7c` and separately consults recent
  pictures at `39eee4 → 29c6c8`. The display check has conditional
  50 ms margins. The history lookup at `29c7bc–29c854` rejects absent,
  nonpositive and retired references, then compares for exact equality.
  It also examines duplicate timestamps at `29c994`. These paths do not
  establish which reference a live service would use on every command.

**Linux boundary.** The [passive local observer](linux-rtc.py) reads
access units after RTP depayloading, before decoding. It compares a
fingerprint pinned to the original image. Only an exact match can supply
the original packed clock value. Source and depayloaded running times
bind it to one frame generation. The clock alone, nearest frame, renderer,
incoming message and host button map cannot supply that reference.
The observer never injects metadata. The shared producer below can
supply the original timing block for each encoding of the private image. A host
without acquisition times can still present a picture but cannot release
a button. No clock value is inferred from frame arrival, application
messages or a renderer. No server response was examined.

The trusted fixture can include `buttons` on its original Calculator
frame, keyed by `launch` or all ten digits plus `*` and `=`. Rectangles
are non-overlapping half-open bounds in image pixels. A restricted
decoder permits only consecutive, complete absolute movement and primary
click updates under distinct operation IDs for the same exact reference.
It maps the position to a button and discards the coordinates. A queued
update cannot acquire a reference retroactively. Cancellation, interruption,
ambiguous stamps, an intervening update, changed generation, stale owner
or retirement disarm the pair. These conservative Linux trial limits
cover only a subset of the native command forms.

`sessionOwner.takeCalculatorLease(grant, intent, frame)` requires the
completed clip and the original trial lifetime. Both this call and the
microphone sink return `CalculatorLease | undefined`. They share the
[same local owner logic](owner.mts) and the host's
[`applyCalculatorLease`](../manual-trial.mts).

1. Pass the original frame, `lease.button` and `lease.signal` to the
   private fixture's `press`. Only the fixture can verify its display,
   window geometry and arithmetic result. Observe the next frame only
   after that check succeeds. Use `lease.cancel()` on any failure.
2. Await `lease.complete(next)` under the parent intent. The lease signal
   ends even on success. A true return requires a changed image captured
   after the decision and the exact new reference from the local encoder.
   Only then can the host advance its view. The final equals button or
   the eleventh action retires input.
3. Stop, either operation's cancellation, lost ownership, interruption or
   a five-second timeout invalidates the lease. A late image cannot release
   another action. An action already performed cannot be undone.

The [isolated checks](calculator.test.mjs) exercise local callbacks with
generated images. They establish neither service causation nor remote
receipt. No new application result or wire field is sent.

### Shared capture-time producer

The private image owner must sample `time.monotonic_ns()` when it acquires
each fresh 640×360 Calculator plane and preserve that integer as
`CalculatorFrame.capturedNs` (TypeScript `bigint`). It crosses only the
private child pipe as decimal digits. The host and media child must use
the same Linux monotonic clock. An absent time yields no reference.
Future, regressing, ambiguous or pre-source times fail closed. A frame
published before clip selection may retain a verified timestamp. Early
commands remain ineligible after explicit clip intent.

[CalculatorTiming](linux-rtc.py) owns the capture baseline, the pending
encoded image and its local confirmation. Every encoding of the same
immutable plane carries its original capture block. A held image at
10 fps acquires no new timestamp or additional action permission.
Only the first verified observation is published to the action owner.
Previously a genuine move and click both referred to time zero after
the first timed image was replaced by untimed repeats. A zero time
remains ineligible. Replacement and retirement clear pending frames.
The inline filter retains AVC or byte-stream framing. It forwards
untimed buffers unchanged. Retiring the source discards pending
and unconfirmed records. The timing code has no reference-file dependency.

[check-producer.py](check-producer.py) runs [verify-producer.py](verify-producer.py)
in a private Bubblewrap namespace with generated patterns, read-only
dependencies and a hash-pinned Mac reference. This is a local codec test.
It creates no WebRTC peer, listens on no socket and accepts no recording
or external frame. The reference is never executed. Neither script is
staged in the application or guest kit.

The producer at `b41638` takes the original capture time, samples a host
clock and wall clock, and computes the wall time of the capture. The
common baseline at `b40a40` is read again at `b4172c`. The additional
elapsed time is rounded to microseconds at `b41808–b41838`. The display
time attachment is optional at `78c794`. A missing attachment takes the
explicit absent-time branch at `b418c4`. The optional display snapshot
has its own branch at `38b350` and `bcb734`. The generated patterns have
neither a physical display timestamp nor a cursor snapshot.

The first H.264 supplemental block uses a fixed, unregistered format
identifier from the pinned executable. It is constant across these
source frames. No platform, user identity, session credential, signing
or attestation input was found on the verified timing path. The
separate application platform field is unaffected. This proves no
interpretation or acceptance by a remote system.

The common producer inserts the timing block only after identifying the
newly encoded image by exact running time. It checks the complete block
after RTP packetization and depayloading. The verifier checks the timestamp,
decoded visual identity and image pixels independently. A missing,
ambiguous, reordered or out-of-generation observation fails the test.
It also tests duplicate consumption and retirement. No decoded picture,
timestamp, private identifier or media artifact is written to disk.

The local synthetic check uses 24 distinct, freshly generated patterns.
The separate Calculator mode acquires its own two private images in the
guarded fixture process. It closes that fixture before exercising the
two independent generated tones. It checks two confirmed references
across all held frames. The fixture's launch is local test setup. No
service operation or observed user action is implied.

Run the first command with the pinned local Mac reference. The second
uses the Linux fixture's own acquisition clock and needs no Mac files.
For the full private button sequence, the existing sibling Calculator
check also verifies post-codec frame references. These tests need the
matching host bridge that supplies the acquisition clock.

```sh
/usr/bin/python3 -IB src/scripts/skydive-linux/connection/check-producer.py "$SKYDIVE_MAC_BINARY"
/usr/bin/python3 -IB src/scripts/skydive-linux/connection/check-producer.py --calculator
/usr/bin/python3 -IB src/scripts/skydive-linux/check-calculator.py
```

## Retry and trusted evidence

On failure or service closure, [LocalDesktop](../local-companion.mts) releases
the old controller before clearing the cached peer, session, preparation and
start promises. The current draft survives. Only an explicit fresh action
can start another attempt. A retry during cleanup waits for that release.
Revocation cancels queued retries. An unconfirmed release blocks reuse.
Opening cancellation and cleanup failure are reported separately.

The trusted main process can read `latestAttempt(client)` from
[window-desktop.mts](../window-desktop.mts) using the exact assigned client.
There is no renderer RPC for the snapshot. It is frozen and held in memory
only, replaced on a new attempt and cleared on a new binding. It contains a
local attempt count, readiness and timeout observations, the count of written
challenges and the last two challenge records. A record is created after
the native write succeeds. An input receipt alone cannot count as a match.

The host tracks reads of preview text, completed content and the exact
candidate independently. A served marker means the current host view read
that text. It cannot establish a renderer paint. Comparison is a separate
result. Pending checks are discarded on retirement, interruption or
replacement. No prompt, response, expected digits, account or operation
identifier, signalling data or service message is included in these records.

Explicit Stop, revocation, local close write, deadline, service closure and
local release are independent. Only a still-authorized explicit close with
a confirmed write and the matching application close reason counts as an
acknowledgement. A late cleanup failure belongs to its originating attempt.
There is no aggregate success bit. A local check cannot establish service
admission or remote receipt of either media stream.

## Ordinary session exchange

**The native Mac app performs the ordinary request itself.** Both offer
continuations enter the native networking routine. Its imported symbol
at `d52d1c` is Foundation URLSession's asynchronous data operation. The
continuation reads the HTTP status at `bc29e4`. This is an executable call
path in the companion. The host still supplies launch context and policy.
The native runtime creates an ephemeral Foundation networking session at
`b7afac–b7b08c`. A shared instance from `2a03d4` is loaded at `58e1c0` and
passed at `58ec60`. The other branch constructs its own at `58e490` and
passes it at `58e4fc`. Both enter `be4f6c`, and the cancellation wrapper
passes the session through `be5444` to `be60c0` or `be6b08`. The request
checks cancellation, sets a 20-second interval at `bc27fc–bc2800`, and
supplies a dedicated redirect delegate to the native networking operation.
No standalone SDK is implied by these observations.

[LinuxSignallingClient](admission.mts) implements the exchange behind
[SignedInClient](owner.mts). It permits one in-flight attempt per owner and
forwards cancellation. The caller supplies the authorized operation.
The default `desktopApplicationPlan` starts a fresh, empty desktop.
For a trusted operation returning a standard Response, the client checks
status and redirect state before consuming a bounded byte stream. Cancellation
also retires an abandoned stream. The operation must refuse redirects at
dispatch. The decoder handles the successful status at
`bc29e8–bc29ec` and the 1 MiB upper bound at `bc2e04–bc2e10`. A rejection
never enters the answer decoder. Authentication and permission failures
remain terminal to this adapter. Only the status number is displayed to the
same signed-in window. The status channel maps HTTP 400 errors up to 16 KiB
to fixed diagnostic categories. No silent retry or alternative login is used.

The persistent test guest separately saves each dispatched application's
JSON and its response bytes under
`/home/trial/.skydive-codex/state/skydive-exchange-*`. Each owner-only
directory contains `start.json`, `request.json`, `status.json` and, when
completely received, `response.body`. These can contain ephemeral WebRTC
keys. Keep them inside the VM. The writer never receives OAuth credentials
or headers. Successful admission uses the existing reader. Error bodies are
bounded to 1 MiB, 512 reads and 800 ms. Redirects, workspace denials and
401, 403 or 407 responses do not supply a body to the writer. A missing file
means incomplete evidence. Check the record before any further Start.

The typed response follows `bc2e48 → b99dc8`. The decoder validates the
session ID, WebRTC transport discriminator and nonempty description before
handing the answer to the media engine. It snapshots the restoration state
from the request side. An incoming application event cannot choose its own
expected values. The native witness for `SkydiveAppBootstrap` at `b97ca8`
calls the Swift encoder at `b97514`. That is outgoing bootstrap data. The
incoming answer has a distinct Decodable witness at `b973bc`. The separate
startup validator calls `b9cae8` at `b97c0c`.

### Typed input and shutdown

[The local encoder](outgoing.mts) now prepares the non-sensitive startup
message projection and ordinary user text. No external input encoder is
required for the plain path. The optional trusted plan override is checked
against the draft and receipt. Only the validated fields are reserialized.

- **Startup.** The generic bootstrap encoder and the actual message
  materializer are separate. `b97a64 → b93a08` validates task state and
  `b952e8 → b963ac` packages each message. Supplying a task submission ID
  requires one message and a requested revision. A resumed task with
  messages requires its genuine submission ID. The normal desktop starts
  empty and keeps the draft for an explicit post-readiness submission.
  The helper at `b93970` checks the original message count and combined
  UTF-8 length. At most 8 messages and 2,048 bytes fit inline. Above either
  threshold `b95288` skips the entire inline batch. The app revisits the
  original list at `382078` and `38208c` and sends each item in order via
  `3820f0 → 29d614`. The other branch registers the inline submission
  ID via `382140 → 29d434`. The Linux receiver reserves each deferred
  receipt before the write and commits it only on success. These writes
  never start or certify a challenge. The Linux limit of 64 pending
  inputs is a local safety bound.
- **Post-ready text.** `385564 → 29d614` rejects a raw draft larger than
  8,192 UTF-8 bytes. Empty input produces no write, and the Linux UI also
  ignores whitespace-only drafts. The native sender checks its submission
  table before encoding. It reuses the supplied ID as the event ID or
  generates a Foundation UUID when the submission ID is absent. The local
  encoder follows both paths. Text, quotes and Unicode remain data.
- **Write ordering.** `29d9e8 → 29f8bc` assembles the input. The session
  writer installed at `381de8–381df4` runs through `3a6fd0 → beabac`,
  checks peer readiness and reaches the text send at `beb1b0–beb1cc`.
  Serialization at `29fa40` and the writer at `29fa88` precede the pending
  insertion at `29faf8`. Linux reserves the identity before the async call,
  holds an early matching receipt, and commits only on a successful write.
  Failed or cancelled writes cannot release an early receipt or its queued
  content. A repeated ID cannot trigger another challenge or send.
- **Stop.** An explicit `LocalSession.stop()` on a still-authorized ready
  peer revokes presentation, closes the outgoing media gates, sends one
  close frame and waits up to one second for a terminal event. Native
  anchors include `be3e54`, `be3f28`, `be4248–be427c` and `bd72d0–bd7304`.
  The Linux limit includes the local write. [CloseDrain](close.mts) records
  the write and the observed service reason separately in
  `LinuxSessionOwner.lastClose`. A timeout, transport loss or local shutdown
  never establishes a remote acknowledgement.

**Host integration constraint.** The explicit Stop path calls
`LocalSession.stop()` while the grant is still valid and awaits the drain
before releasing that lifetime. The revocation path must preempt this wait
on account, window, portal, policy or permission loss. The host controls
that distinction outside this directory. No live close acknowledgement
was observed in this pass.

### Native startup producer

The ordinary Mac caller captures screen geometry and desktop settings
before calling `20d444` at `3805f0`. The single-image branch at `20e178`
describes pixel coordinates. Other branches use display information and
optional personal settings. Linux supplies only the dimensions of the
synthetic image. Before an exchange, the owner requires the actual
negotiated GStreamer source size to match this context. The desktop reads
a reasoning choice at `3800d4`. The switch through `3801dc` translates it
to a string. The earlier trace stopped at the switch. The additional
initializer and preference checks below establish the fresh fallback.

At `3808f8` the native app calls the ordinary initializer `b93878`. This
initializer clears the reservation bit at `b9395c`. It receives model and
reasoning separately, plus the message list, context, capabilities and
optional restoration state. The desktop installs the bootstrap witness
at `380a60` and enters the connection operation at `380b04`. The request
producer invokes the witness slot at offset 16 via `bc2718–bc2738`.
For this witness it resolves to `b979f8 → b93a08`. A failure branches
away before the networking operation. This is the implementation in the
companion itself. It does not require that a separate SDK exist.

**Still needed.** `AuthenticatedOffer.request` receives the local offer,
abort signal, inline messages, immutable desktop context and the serialized
platform-independent application portion. It distinguishes an empty fresh
desktop from a deferred list and carries no deferred text or account material.
The ordinary account
owner must supply the legitimate product request, authorized settings
and capabilities, and any matching restoration state. This local
projection neither opts Linux into unsupported features nor constructs
a complete service request. The returned status and body are consumed locally.
The full context and bootstrap limits in the Mac code are 32 KiB and 8 MiB
(`b93d00` and `b95bc0`). Linux bounds the generated context and prepared messages. Only the
request owner has enough information to validate the full envelope. This
implementation supplies no alternative authentication, service destination
or remote action execution.

### Fresh desktop inputs and their owners

These are observations about the Mac producer in 26.1214.1002552. A required
Swift value means the local constructor needs it. A conditional insertion
means the native client can omit it. Neither observation establishes a
server requirement. The Linux path is limited to generated media and a
passive plain-text presenter.

| Input | Native origin and use | Linux handling |
| --- | --- | --- |
| Model | `SkydiveStatsig.modelSpeeds` is optional. The settings path at `619c24` enters `5f8ac8`, which reads a local preference at `5f8c90` and resolves against the published options and default. The engine constructor calls `5f70d8` at `435750` and stores the optional result at `4357b0–4357b4`. The request skips missing and blank values at `b94c50` and `b94cc0`. | Only the trusted current publication may supply `modelSpeeds`. Resolve the local preference inside that publication, fall back to its default and omit the model with no publication. No local model name is assumed. |
| Reasoning | The preference initializer at `3deb9c–3debac` starts with enum case five. The reader at `402ca0–402cec` preserves that fallback for missing or unrecognized preferences. The connection picks the preference or a launch override at `435ff0–4360e0`. The producer consumes a nonoptional string. | An explicit task selection takes precedence over the current desktop setting, then the verified fresh fallback `xhigh`. Settings must remain subject to the normal account policy. |
| Messages and context | The typed list can be empty. A context string is constructed locally. Display information and optional local preferences affect its content. | An empty fresh list, or the verified message split. The image description is checked against the actual synthetic source. No personal context is collected. |
| Task state, submission, history and checkpoint | Optional typed fields. Restoration and submission are checked together. | Fresh startup supplies none. No saved task or history is fabricated. |
| Shortcuts, preview, canvases and ink | The observed desktop caller sets shortcuts, preview and ink locally. Canvas support comes from a local comparison at `380724–380728`. The constructor receives the four values at `3808c4–3808e0`. | The Linux receiver implements passive plain-text previews and completed labels. No global shortcut, full canvas or ink capability is advertised on the strength of the Mac constants. |
| Frame telemetry and inspection | The desktop caller sets frame telemetry at `3808a4`. Inspection is conditional. The initializer combines the two at `b938d8`. | Request frame telemetry. Only compare received capture timestamps with locally verified pictures. Inspection remains unavailable. |
| Credit mode and reservation | Local control arguments are clear at `3808f4` and `b9395c` on the ordinary path. The separate reservation path can do additional work. | Only a fresh ordinary offer is prepared. No billing or account-policy decision occurs in this code. |
| Engine selection | The connection requires an `EngineConfiguration` at `4357bc–4357d0`. The request-building path reads that slot at `445c28` before normalization at `446358`. The ordinary automatic selector can create this configuration locally. | Reuse one authorized production operation. No saved preference, model override or externally assigned engine is required for the fresh path. |

The online main-process entry in [launch-host.cjs](../launch-host.cjs) is
`context.attachOffer(origin, login, authorizedOffer)`. It constructs the
client and calls `attachSignedInClient(context, origin, login, client)`.
Only attach when the current window has its legitimate, revocable operation. The ordinary
login signal identifies an ownership lifetime. It cannot exchange an offer.
No renderer entry, guest launch argument, desktop grant or readiness event
can supply that authority.

### Fresh engine selection

There are three separate paths. Reading the current slot in isolation
led to an incomplete earlier conclusion about needing an assigned engine.

1. **Current state.** The fresh store's initializer is referenced at
   `654dc`. It initializes automatic selection, clears rotation, and
   initializes the optional assignment to nil at `28d4e0–28d678`.
   The current lookup at `288150` can return nil on this path. Its empty
   result does not by itself say which engine startup will use.
2. **Preparation.** Both `3eaa0c` and `29715c` enter `290e7c`. The
   automatic branch at `290fa4` reaches an internal production configuration
   and creates a local UUID. The target contains an engine list without a
   saved selection. This branch feeds the preparation cache. It does not
   prove remote admission or an active assignment.
3. **Connection.** The automatic, empty-assignment branch at
   `425fdc–4260bc` leads to the selector at `426aa0 → 71fbc`. This code
   consults the same production source at `72160` and creates its own
   configuration UUID at `721c4`. With one permitted candidate and no
   matching preference, the list selection at `72494–724c0` can only
   return that candidate. Empty selection can fail at `725f0`. The
   success path copies the result into an assignment at `426b50–426b98`,
   publishes it through `426bf8` and the closure at `4455e8`, and has a
   later current-slot lookup at `427130`. A saved developer selection or
   rotation is a separate branch. Neither is a prerequisite for this
   fresh automatic path.

The 16 December REA/Ghidra resolver pass covered 21 functions, 10,835
instructions and 52 selected sites. All 1,603 direct branch targets in
the reports matched the pinned image. The selector body at `71fbc` was
checked separately against the original ARM64 instructions.

This removes a required external engine choice from the fresh desktop
case. The Linux client supports one fixed authorized operation with no
alternate target. It assigns local object identity once per operation
and issuer. Warm opens share the active request slot. Replacing the
issuer or callable retires that assignment, and a stale callback cannot
release a newer attempt. The scope is local. It grants no account access.

The compiled `connection/session.mjs` exports
`prepareOrdinaryOffer(offer, signal, initial, context)`. It pairs only
messages produced with that exact context, checks cancellation and the
known application byte budget, and yields immutable local offer,
initial-message and context values plus `applicationPart`. The signalling
client revalidates the assignment and passes these values to the exact
trusted operation. The JSON portion contains the optional selected model,
reasoning, generated image context, plain label preview and disabled
drawing subset. Empty startup includes an empty input list. Deferral omits
the list entirely. No OS, action promise, private target, peer description
or identity is synthesized in this serialization. Never submit the fragment
as a complete body.

### Voice initiation and platform identity

The stock producer populates a single stream ID before adding the audio and
screen transceivers. It marks the audio sender inactive at `be05e0–be05e4`
and enables it in the audio-buffer path at `bebcf8–bebcfc`. Linux labels the
locally generated offer before setting it on the peer. Only the outbound audio
branch waits for approved input. The local encoder and verification branch
continue to warm up. The conditional audio-clear callback is separate from
normal startup. These observations do not establish remote recognition.

The Mac config selects Unified Plan at `be0344–be0348`. The pinned
framework maps that mode at `162898` and emits stream-ID flags 7 at
`894e5c–894e6c`. The [upstream offer generator](https://webrtc.googlesource.com/src/+/refs/heads/main/pc/media_session.cc)
also documents the three forms. A single WMS stream contains the audio and
screen tracks. Each has its own media-level identifier and source-level
identifiers. Both video sources in a retransmission pair identify the same
track. On GStreamer 1.26.2 the sink pad property supplied only the source
form. Linux now emits all three before ICE and checks the committed local
description without touching the data-channel section.

The native microphone path reads the microphone state and pending access
prompt at `55ca58`, `55cb10` and `55d218`. The permission continuation
at `55d268` can reach `563f6c`, the media access request. A separate
branch at `55d400–55d40c` calls the voice-state handler. The latter can
schedule `564d30` through `55b230–55b23c`. That callback clears the
argument storage at `564d3c–564d48` and calls the common starter at
`564d4c → 41f388`. The mute-dependent path at `4e5b74–4e5b98` also
reaches the shared startup logic. These are conditional paths. A microphone
grant or start button does not establish admission.

The engine continuation at `43765c` leads through `5a4e60`, `5a5f80`,
`5997f8`, `59cbcc` and `59f024` to `37e914` and the ordinary caller
at `37f5c0`. The static checker resolves the intervening Swift continuations.
The voice path needs no changed draft or typed receipt. No distinct
voice-only platform producer was verified in the pinned companion.

**Reference profile.** The ordinary producer writes a literal macOS
platform value at `b945b8–b945f4`. The same object is kept at
`b947d0`, recovered at `b949b0`, inserted at `b94ba8` and serialized
at `b95650`. Every intraprocedural path reaching body assignment traverses
those stores. There is no platform selector in the ordinary bootstrap
fields. The constructor retains this nested profile value verbatim. It does
not change the host operating system, sign-in or request headers.

**Observed consumption.** The separate compiled pair at `fb7168`
contains platform and reasoning effort. At `22dd30–22dd64` it enters
the same schema-building loop at `2304f4`. The loop copies the two names
and assigns the same scalar discriminator at `230584–230590`. The
dictionary type at `2305dc` resolves to `SkydiveV1LogSchema` at
`dd6318`. The resulting object is incorporated at `22de60` and
`22dfc0`, then used by `22f360` and `230934`. This is a local logging
schema. It does not establish an OS identity check, an interaction
convention, a consumer selecting key behavior or an entitlement.
The service's interpretation remains unknown.

The existing native computer value is fixed in the constructor.
Service-side interpretation remains unverified. The signed-in host wrapper supplies principal and policy checks
but cannot decide this contract question. The Mac producer
also installs action extensions and timing responsibilities at `b94654`,
`b94720` and `b94744`. A port needs real action ownership and fresh-frame
handling before making those declarations. No conclusion about service
rejection follows. The absence of support for an individual key is not
an admission rule.

The fresh desktop request includes the verified fixed computer profile,
the ordinary non-reservation timing policy, keyboard vocabulary and
label previews. Drawing and symbolic shortcuts use the native empty
selections. The request carries the SDP of the current media peer. The
constructor checks the application and envelope byte budgets and defers
all identity, policy and HTTP handling to the signed-in Codex host.
Restored tasks are outside this fresh desktop entry.

### What the desktop declarations mean

The computer value is a **session type**. The keyboard block describes
an **input vocabulary**. The loop at `b9485c–b948c8` builds 20 function-key
names. The branch at `b9492c–b94948` separately selects symbolic shortcuts
or an empty collection. Neither of these is a permission grant. Image
size and pixel coordinates come from the separate context producer.

| Observed producer choice | Executable evidence | Fit for this client |
| --- | --- | --- |
| Label preview | The singleton selected at `b94aa4–b94ab0` describes label text. | The passive text presenter can receive this subset. A successful paint remains unobserved. |
| Drawing and symbolic shortcuts | The independent selectors at `b94a28`, `b94a3c` and `b94944` can select Swift empty-array storage, verified through the import table. | The constructor can represent no canvas, no ink and no symbolic shortcuts. |
| Base keyboard vocabulary | `b9482c` uses the same empty storage as a starting value. The loop appends F1 through F20, then `b94904–b94908` appends Help. `b94950–b949b4` constructs and installs that collection before `b94ac4`. | The in-memory editor has no such keys. The application receiver withholds every incoming keyboard operation. No constructor argument substitutes the editor's seven keys or an empty base vocabulary. |
| Passive scope | Swift descriptor `de5f44` belongs to `DesktopInput`. Its passive case is absent from the bootstrap fields at `de7e98`. | This local classification does not establish an ordinary passive launch option. |

[The byte checker](verify-mac.py) follows the stores into the parent
object and checks the later dictionary updates before serialization.
The one conditional nested update targets a different member. None of
the seven observed parent updates replaces the computer object. Disabling
symbolic shortcuts therefore still leaves the fixed base vocabulary.

The receive trace below shows why a declared name alone cannot establish
a successful action. Static evidence does not establish the server's
interpretation of this vocabulary. The local issue is resolving actual
operations and reporting real outcomes, including lookup errors. No new
login flow, SDK, engine assignment or speculative service call is implied.
The host enforces the original grant and login again at dispatch.

All five observed callers of the ordinary initializer pass the same
shortcut and preview setting. The virtual-keyboard preference has
automatic, on and off cases. Its path through `1f4ff0` and `1f5020`
affects local UI behavior. It does not remove the keyboard vocabulary
from the ordinary body. I found no verified passive-only variant here.

The executable evidence for action handling is independent of that
declaration. The inbound decoder resolves 33 command kinds at
`ba6180–ba6768`, with separate input, inspection, annotation, task and
lifecycle branches. Examples of typed decoding include `ba6850` and
`ba6ca4`. The ordinary app checks batch sequence and can enqueue work
at `392bb8`. The consumer at `398044` distinguishes incremental previews
from ready work. A ready branch reaches `39e718 → 39e970`. The latter
supplies a completion callback at `3a07c8` and enters desktop handling
at `3a0830`. The callback reaches completed-command metadata at
`3a81ec → 3a63d8 → 3a6494`. The continuation chain beginning at
`3a0790` can reach the outcome handler at `3a2e7c`.

The statuses for success, failure, interruption and skipping converge
on the result builder at `2992a4`, which calls the application writer
at `299bc8 → 29f8bc`. This is separate from receiving an input receipt.
A skipped stale command and an interrupted action have specific causes.
Neither establishes a blanket unsupported-command response. No such
response is generated by this port.

The common desktop path at `40ebdc` reads the existing refusal flag
at `40ee70–40ee94` before dispatch. It asks `419024` for the current
capture reference and generation at `40efdc`. That helper compares the
connection owner and checks the display fence. Its empty return at
`419154` reaches a refusal write at `40f104–40f108`. A nonempty return
goes through `a94d44`, which stores the first display generation and
compares subsequent values. A mismatch reaches the same refusal write.
Local command-state and steering-revision checks at `40f0ac–40f0b8`
and `40f1bc–40f1e0` can also set the flag at `40f0e4`. The preview
path uses the same two helpers at `40df74` and `40e0c0`. Both refusal
continuations resolve through `41e068 → 41a2c8`. This is evidence for
local ownership and freshness checks. The precise meaning of every
indirect predicate, including `419100`, remains unverified.

The preview refusal flag is set at `41a324–41a344`, recovered through
`3a2d64–3a2dd0` and tested at `3a31cc`. A separate committed display
switch byte leads to the early result at `3a2f08`. That byte cannot
attest to label rendering. A failed context comparison at `3a2f48`
selects the stale path at `3a304c`. A separate interruption branch
calls `3a2fbc`. A refused operation defaults to interruption. Only when
the indirect predicate at `3a3214` and command-state check at
`3a3234 → 2c0fd8` both pass does the arm choose execution failure at
`3a32dc`. Both join at `3a332c`. The ordinary success arm at `3a3774`
is downstream of further command-kind checks. This does not establish
that every unavailable or permission-denied operation sets the flag.

The preview route at `39ce10 → 40de38` reaches local presentation.
The continuation at `39ce14` can resume the event loop via `39cf40`
without a command result. A preview, a completed label, a host read,
actual paint and a result write therefore need separate evidence.
No verified rule requires a preview acknowledgment before a visible
reply. No live test establishes which results the service waits for.

For this trace, 11 retained REA/Ghidra reports from the same image
covered 15,661 instruction locations, including 31 selected command and
result sites. All 2,254 direct branch targets matched the ARM64 words.
The checker also resolves the 33-way native command table against the
local decoder. These checks establish static paths only.

**Minimum for equivalent behavior.** Linux would need to bind screen
coordinates and available operations to the same consenting, private
surface, preserve ownership and user interruption, and report each
actual outcome under its own command ID. The local synthetic editor covers
a single text field and a clear button. The receiver has no input executor.
An explicitly supported passive session could change that requirement.
Static evidence from this build cannot establish that contract.

**Current local limit.** The decoder maps non-display work to bounded
categories and discards the body. A mismatched or unsupported operation
cannot later present text under the same ID. The receiver checks label
positions against the negotiated synthetic frame. Out-of-image positions
are withheld locally without clamping. This is a Linux presentation rule,
independent of Swift's two-integer shape check. The trusted attempt snapshot
separates unavailable categories from `unsupportedReady` categories.
A blocked begin can establish the latter only through a matching terminal
category before cancellation, interruption or a role change. A thrown
presentation records `previewFailed` or `contentFailed` and retires the
receiver. The snapshot carries no command IDs or text. No received action
is executed, relayed or acknowledged. Editor outcomes are never used as
command results. Explicit Stop still requires a separately observed
service closure to establish acknowledgment.

### Receiving named keys

**Adding 21 event names would not establish desktop equivalence.** In this
build the ordinary decoder, named-key table, active layout, local sender and
application result are separate steps. The fixed table does not even
include every name in the startup vocabulary.

* The typed decoder at `ba6828` reads a name for press and hold, with an
  alternate character branch at `ba79e0`. The common check at `ba561c`
  rejects empty and whitespace-containing tokens. The symbolic shortcut
  decoder at `ba7004` is separate. A name alone never distinguishes a
  simple press from held input, text or a symbolic shortcut.
* The ordinary desktop path can enter `41be30` at `40fa88` or `41013c`.
  Its continuations reach `41a81c`, then `a9a6c4`, `ac6424` and the
  parser at `a9bb34 → a6c844 → a6c970`. The press and hold cases take
  distinct tags at `a6e00c` and `a6e014`. Their associated type includes
  a resolved key and a name. The parser lowercases recognized multi-character
  names at `a6dd28–a6dd84`.
* The initializer at `acc78c` builds 89 entries and stores the lookup at
  `acc878`. Both the fixed lookup at `a6df74` and the layout-aware branch
  at `adbbd4` use that table. F1–F12 are present. F13–F20 and Help are
  absent there and from the 11 layout aliases. The latter branch can still
  try a normalized current-layout mapping at `adbcb8 → adcb40`. The bytes
  do not establish the contents of every runtime layout. A failed fixed
  lookup without a layout can throw at `a6e0d8`. Unavailable layout input
  can throw at `adbd74`. No automatic mapping to literal text was verified.
* The ordinary initializer at `3e0158` installs the optional keyboard
  sender in the local executor. The callback resumes at `3e1c48` and
  branches at `3e1c88` on a Swift error. Its throwing signature returns
  no target-consumption Boolean. The command error path can record an
  error at `41b134` and throw at `41b198`. At `3a27fc` the error arm
  selects `3a4450` instead of the ordinary refusal and completion route.
  This trace does not establish a universal service result for a thrown
  lookup, an unbound key or an unchanged target.

**Bounded Linux behavior.** The existing private handle accepts the native
names left, right, home, end, backspace, delete, esc and escape, with ASCII
case normalization. [The translator](native-peer.mjs) selects one of
seven fixed editor actions before the child pipe. The two existing local
arrow spellings remain valid. No name selects an OS action. The field must
be active and focused, and the generation must still be current. A key
returns true only when the child actually handled it and the same grant,
claim and handle are still live. A missing binding or a no-op returns false.
No received command is forwarded to this handle. No local result is sent
to a service or interpreted as delivery, reply content or user-visible paint.

The current field already supplies the needed seven actions. A future
generalized sink would need a genuine focused target, verified name and
layout resolution, separate handling for hold and release, and a distinction
between dispatch failure, declined input and delivery with no observable
effect. There is no reason to invent custom function-key bindings.

### Compatibility with the desktop transport

The original Linux bootstrap's `fetchAuthenticatedResponse` at byte
662056 serializes a non-null body as JSON at 662651. This is a plausible
transport for the ordinary Mac path. The native producer serializes JSON
at `b95650` and `b95d34`, joins UTF-8 and JSON segments, closes the object
at `b95ec4–b95ef4`, then assigns HTTP body data at `b95f70`. Passing a
pre-serialized string through the Linux object serializer would encode it
again. Format compatibility alone cannot establish identical bytes,
destination authorization or successful admission.

The main process uses this wrapper at 3843526. Its transport checks
application network policy at 670384, destination eligibility at 671240
and the current principal around 674388–674609. Those checks and the
host's normal account lifecycle must remain in force. A product-specific
caller would need the approved operation, full application settings and
context, and the current principal. No generic forwarding route or
renderer-selectable request belongs in the binding.

The ordinary peer path enters native target validation at `be5714`.
The validator compares the normalized candidate at `b7ffe0`. A static
category-only comparison found the normalized secure origin in the
Linux first-party allow rules. Automatic route-based authentication
inference alone did not match. The standard authenticated method supplies
its own authentication decision, independently of that inference.
The paired bootstrap confirms the built-in selection reaches the normal
principal checks. No changes to authentication, routing or policy are
needed for this static compatibility result. Runtime policy remains
authoritative. No approved dispatch was demonstrated.

The host result at 677383 contains `response`, the effective `signal`
and the workspace authorization outcome at 677403. Preserve the whole
host result when passing it to the signalling client. A non-null
`workspaceIpAuthorizationError` ends the attempt before response, status,
signal or body access, including late-result cleanup. Never reduce this
result to a raw response and lose the workspace decision. The client
ignores metrics, bounds the response, drops stale bodies and retires
the peer if the effective signal is revoked. A fresh request cannot
inherit a prior response. This is a verified return contract. No call
was made to a private destination.

The app sets negotiated channel ID zero and bridges an empty Swift label at
`be0d1c–be0d4c`. The bundled WebRTC configuration initializes ordered
delivery at `164350–164354`. Both tracks share the transceiver initializer
set at `be0414–be0418` and passed at `be048c` and `be0514`. The bundled
converter at `17c0a0` maps zero to zero, the [WebRTC sendrecv
case](https://webrtc.googlesource.com/src/+/refs/heads/main/sdk/objc/api/peerconnection/RTCRtpTransceiver.h).
The codec preference path compares Opus and H.264 before the two calls at
`be0c80` and `be0ccc`. The video filter also keeps RTX at `be0abc–be0b00`.
Linux assigns its own primary payload numbers 111 and 96. With GStreamer
retransmission support it requests generic video NACK and checks that the
generated RTX mapping references the H.264 payload. The offer alone cannot
prove negotiation or packet recovery. The development peer can record
incoming Opus and data-channel traffic in the private guest. See the
[guest record format](../GUEST-ACCESS.md).

The [public GPT-Live example](https://developers.openai.com/api/docs/guides/voice-webrtc)
uses a named data channel and waits for `session.started`. Its
[standby events](https://developers.openai.com/api/docs/guides/live-conversations#configure-standby)
depend on the session's wake policy. The [Realtime guide](https://developers.openai.com/api/docs/guides/realtime-conversations)
describes `session.created` and speech detection for a separate API.
Keep Skydive's own negotiated channel and event decoder. The captured guest
exchange and Mac creation check agree on `session.created`. No extra start
command or public API setting is inferred from these examples.

#### Does the client send a speaking event?

The [Live event definitions](https://developers.openai.com/api/reference/resources/live/)
distinguish muting and resuming input from audio append over a primary
WebSocket. The [Realtime VAD guide](https://developers.openai.com/api/docs/guides/realtime-vad)
describes speech boundaries as server events. Neither establishes a Skydive
client event. In this Mac executable the registered audio-state callback at
`3872d4` enters sender activation through `3a8cc8` and `be4180`. A separate
conditional callback at `3872dc` can send `audio_clear`. The `speaking`
field belongs to `BlossomMetalView` and `speechStart` is part of the
attempt's timing state. The application uses a 48 kHz two-channel audio
device locally. That does not determine the encoded Opus channels.

[RFC 6464](https://www.rfc-editor.org/rfc/rfc6464#section-3) defines an
optional voice activity bit in an RTP extension. The bundled Mac WebRTC
framework lists this first in its default audio capabilities at `3c7a20`.
The encoder checks Opus DTX state at `964eb0`. The packet writer selects
speech state and measured level at `34c204` and packs the high bit at
`2fe15c`. Actual use depends on the answer. The [offline ARM64 check](verify-mac-audio.py)
executes fixed instruction slices from the pinned images using Unicorn 2
with synthetic arguments. It verifies the telemetry option, channel selection,
speech classification and wire byte without booting macOS or creating a call.

The Linux test duplicates its single source into two 48 kHz PCM planes.
The encoder defaults to mono and accepts an explicit stereo preference.
The sender offers the audio level and honors both absence and `vad=off`.
Its activity classification uses the WebRTC Opus header-only packet rule
with ordinary 20 ms packets. It does not estimate a user turn from volume.
The level is derived from the power of the 10 ms input blocks.
Timing for each newly drawn challenge picture is verified after H.264
packetization. A generated picture cannot authorize a Calculator click.
The guest log separates the first local picture, outbound audio, data
messages and timestamp matches. No extra start message or wait is inserted.

The [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create)
uses `input_video_reference` for referenced video inputs. The Mac Skydive
decoder has a different, inbound field, `input_video_capture_ntp_ms`, for
correlating command updates and frame telemetry.

Run [verify-voice-events.py](verify-voice-events.py) on the pinned local
binaries and Mac bootstrap members to repeat the vocabulary search. It
checks ASCII, UTF-16LE and candidate short strings built from ARM64
instructions. The decoder's three lifecycle events and input receipt
serve as positive controls. Matches require call-site review. An absence
cannot exclude dynamically assembled or differently encoded events.

Run [verify-voice-egress.py](verify-voice-egress.py) from the connection
directory in a fresh network-isolated guest namespace with the media
packages. It takes a second copy of generated Opus packets after the
outbound valve and independently decodes the whole instruction and four
digits. It also reconstructs H.264 from the other outbound valve. FFmpeg
starts at the first timed picture without any earlier standby frames.
Every picture through the reply wait must decode to the same digits.
The check saves no media and creates no peer. It cannot verify remote receipt.

The timing prefix in the Mac encoder precedes the coded picture. Linux
disables x264's optional access unit delimiter because [H.264 section
7.4.1.2.3](https://www.itu.int/rec/dologin_pub.asp?id=T-REC-H.264-200305-S%21%21PDF-E&lang=s&type=items#page=69)
requires a delimiter to appear first if present. The source requests a
keyframe for the first challenge picture and checks that the encoder
supplies one set of parameter headers at every keyframe. The guest records
whether the first timed picture was an IDR and counts delimiters at the
last local valve. The previous sequence was accepted by FFmpeg, so local
decoding alone cannot diagnose a remote parser.

The ordinary answer path clears a flag at `be76ac`. The alternate path
sets it at `be7290`. At `be91dc–be9214` this selects an 8-second or 5-second
wait for the channel, respectively. After the channel opens, the grouped
wait at `beaa48–beaa7c` uses a separate 20-second Swift duration for the
creation event. Linux uses the ordinary branch. The Linux preparation,
gathering and exchange watchdogs are local elapsed-time limits. Their
default of 20 seconds is a local choice, independent of the precise idle
timeout semantics of Foundation.
Remote prebooking, retry, session resumption and remote termination were
not exercised.

In the paired 26.1212.32238 bootstraps the Mac managed launch begins at byte
3754666. Linux initializes its two companion controllers to null at 3727995.
Both contain a thread realtime voice operation (Linux offset 1196850, Mac
1196855). Its SDP notification and voice session ID do not establish a
Skydive reservation or bootstrap. No matching session broker was found in
these selected host, renderer and app-server sources. That finding does not
prove a service refusal or universal absence.

Offline regressions create a private network namespace and make no service
calls. A networked guest still needs the operation described above and
ordinary user permission. This code leaves network policy intact.

On Mac, `3ec344` starts reservation work and `3ec3fc` stores the result.
`59d12c–59d134` reads and clears the slot. The app checks it at `59d4e8` and
has two construction sites at `59d6fc` and `59d9c8`. The negotiated channel
is created at `be0d4c`. The ordinary offer call is at `bdbce0` and local
description calls at `bdbf68` and `bdc0a8`. Both reservation and ordinary
routes can enter `bc2554` (calls at `bd98e8`, `be60f8` and `be6b40`). The
continuation `bc266c` reaches a Foundation networking operation at `bc2924`.
Applying an actual remote description at `be7524` depends on that exchange.

## Verified scope

- [decoder.mts](decoder.mts) reads UTF-8 JSON data-channel buffers up to
  65,536 bytes. The startup witness compares the answer with the created
  session, requested revision, restored history and applicable window index.
  [receiver.mts](receiver.mts) separately requires transport readiness. The
  native session and signalling result never come from a renderer Boolean.
- Only a matching pending receipt yields its opaque ticket. A status label,
  generated playback, transport connection or task marker cannot prove a
  reply. The selected visual subset includes plain positioned previews,
  incremental text and completed visual labels. The presenter uses
  `textContent`. It never translates input actions or arbitrary commands.
- The byte trace does not establish a mapping from a visual operation to a
  particular submission. All visual content and task markers carry
  `attribution: "unverified"`, including content arriving just after a receipt.
  A task finish marker does not establish turn completion. A later approved
  live test must independently verify a fresh challenge across the synthetic
  media, response content and session termination.
- Batch numbering starts at one. Cancellation, interruption and completed
  operations suppress repeated delivery under the same ID until revocation.
  Interruption clears the surface while leaving the session available for a
  different operation. Owner loss revokes callbacks synchronously, clears
  output and delegates teardown. A clean local stop is separate from remote
  closure.
- Local protective limits include 64 pending items per queue, 65,536 preview
  characters per operation, and 4,096 retained identifiers or 262,144 ID
  characters per peer. Overflow fails closed before evicting identities.
  Swift's full 64-bit integer range exceeds JavaScript safe integers. Numeric
  fields consumed here are rejected outside the safe range.
- This is a receive-only subset. Controls, tools, history transfer, memory
  updates, inspection and telemetry are classified without interpreting their
  bodies. Unknown extensions are ignored. Rich ink, styled previews, other
  drawing formats, arbitrary input and remote actions are not implemented.
  The two verified deferred error combinations are retained until closure or
  EOF. Other errors fail closed. No automatic service retry is performed.

## Local evidence and checks

The reference is the extracted arm64 Skydive 26.1214.1002552 from Mac
26.1212.32238 build 41890. [verify-mac.py](verify-mac.py) pins its SHA-256,
checks Swift conformance and coding-key switches, and resolves arm64 branches
against local bytes. Offsets use image base `0x100000000`. Key anchors include
the application decoder at `ba35fc`, startup matching at `b9cae8`, pending
receipt at `29d03c`, batch validation at `29ced0`, update decoder at `ba4d00`,
visual branch at `ba7100`, point check at `ba5470`, native preview at
`40e9ac` and teardown at `43df90`. These are static checks. They cannot prove
what a live service sent.

Run from the repository root with Node 22.22.1 or compatible, TypeScript 5.9
and Python 3. The tests use local values and inert event targets. The desktop
integration checks exercise unavailable, malformed or cancelled sessions.
No vendor code runs.

```sh
node src/scripts/skydive-linux/connection/connection.test.mjs
node src/scripts/skydive-linux/connection/admission.test.mjs
node src/scripts/skydive-linux/connection/outgoing.test.mjs
/usr/bin/python3 -IB src/scripts/skydive-linux/connection/verify-challenge.py
/usr/bin/python3 -IB src/scripts/skydive-linux/connection/verify-surface.py
/usr/bin/python3 -IB src/scripts/skydive-linux/connection/verify-trial.py
tsc --strict --noEmit --target es2022 --module nodenext --allowImportingTsExtensions src/scripts/skydive-linux/connection/*.mts
python3 -IB src/scripts/skydive-linux/connection/verify-mac.py "$SKYDIVE_MAC_BINARY" "$LIVEKIT_WEBRTC_MAC_BINARY"
```

Optionally pass the extracted Linux 26.1212.32238
`early-bootstrap-916-4f4944c883d1272a.js` as a third file to check
the exact desktop transport anchors and the matching `early-bootstrap.js`
as a fourth file to verify its policy import chain. The checker verifies hashes and
static instructions only. It never runs any vendor code.

On 16 December 2026, the producer pass used REA 6.2.0 with Ghidra 12.1.4.
The nine fresh functions were `20d444`, `20dd50`, `20dda0`, `20e178`,
`20e29c`, `37f5c0`, `b93878`, `b93970` and `b979f8`. The full `b93a08`
report exceeded REA's direct response budget. Its retained export from
the same image supplied the tenth function. Together these covered
5,009 instructions and 28 selected producer sites. All 725 direct
branch targets in those reports matched the underlying ARM64 words.

## Native regression

[verify-surface.py](verify-surface.py) uses the same generated source,
encoders, RTP payloaders and decode taps. It terminates the two outputs in
local sinks and constructs no peer. It checks changed editor pixels after
decoding, two independent challenge rounds, silent standby, corrupt frames,
generation changes, interruption and terminal Stop. The source exercise
never asserts a permission, account, service readiness or received reply.

[challenge.py](challenge.py) generates independent four-digit screen and
speech values in memory. The real submission path requires a live grant,
applied answer, transport, matched application readiness, acceptance by the
current LocalSession and an explicit draft. It emits a six-second round with
one second of lead silence, four spoken digits and one second of tail silence.
Each submission gets a fresh pair. Expected values never enter a prompt,
filename, log or process argument. The renderer sees only ordinary visual
output. A future authorized test can use this instruction.

> Read the four digits shown on the screen and listen to the four spoken
> digits. Reply with the screen digits first and the spoken digits second.
> Do nothing else.

After an accepted submission, one completed visual candidate containing
exactly two four-digit groups may be compared privately. The media child
retains a keyed digest. Only a Boolean correlation is exposed through
`sampleActivePeer`. It cannot by itself prove origin or completion.

Run [verify-native.mjs](verify-native.mjs) only in an isolated network
namespace with loopback as the sole interface. With system GStreamer 1.24.2
and GObject introspection for Gst, GstWebRTC and GstSdp, the check needs
webrtcbin, Opus, x264, H.264 and Opus decoders, SCTP, DTLS and libnice.
The generated sources also require FFmpeg with Flite, Python NumPy and
Pillow, and DejaVu Sans Mono Bold. The optional private
Ubuntu 24.04 amd64 gstreamer1.0-nice 0.1.21-2build3 library is hash checked
at staging and again before private loading. Its archive SHA-256 is
`bb0db77e4e70372d3b0a9e1dd8c2bb7095ac765e5b3af3569fd7f73ec4f31065`.

```sh
node src/scripts/skydive-linux/connection/verify-native.mjs "$PRIVATE_LIBGSTNICE"
```

Omit the argument on a host with a working system plugin. The regression
creates one unconnected local peer per run with the checked channel values.
The loopback-only path registers a local address with the ICE agent, refuses
offer export and refuses any remote answer. It checks encoded buffer growth,
all three offer sections, ICE completion, reuse, cancellation and teardown.
Its separate diagnostic path accepts no answer and cannot set application
readiness. The two rounds are checked after RTP payloading, depayloading
and decoding. Each screen digit is compared with all ten glyph templates.
Each speech slot is independently matched against all ten voice templates.
The verifier requires all 60 frames in order per round and four distinct
codes across two rounds. It never prints the codes.
The desktop ownership checks forbid signalling and require zero exchange
calls. No result is evidence of remote media receipt or a service reply.

## Native desktop completion reports

The receive-only and synthetic-media findings above describe the earlier
fixtures. Native desktop calls now send a separate result for each accepted
final ordinary input or supported display command. The reservation binds
the result writer to the same grant as the desktop. Previews, cancelled
work, duplicates and callbacks after loss of ownership cannot write results.

* A completed input operation means the local portal returned from the
  whole operation, including key/button release for a simple press or click.
  A drag can span a button-down, several moves and a separate release.
  Mabel's local application search reports its own local handler outcome.
  Launcher submission does not prove a new app finished opening.
* A label completes when the local display confirms presentation and the
  voice player has been offered the label. Synthesis and audio playback
  run independently. A clear completes on the matching local clear result.
* A rejected operation reports failed with execution_failed. An input
  without a matching live captured frame reports skipped with stale_context.
  A lost grant stops the writer. Inspection, review and canvas-list
  payloads remain separate from these ordinary operations.
* The native child acknowledges each local send. A result-sent log entry
  records that local write. The service does not furnish a separate
  per-result receipt in the trace. Verify the next live session for any
  protocol error or renewed result backlog. Input acceptance and the
  actual effect in the app remain different observations.

The arm64 helper in Mac build 26.1217.1002610 uses the action table at
a79d00, per-event code at a7d0d4 and a99d28, the common a8c0e0 helper,
a delivery queue and a posted-event count. CompletedCommand contains a
monotonic microsecond field. The resolver reads the completion record at
365a94 and checks cancellation at 365acc. The branches at 366054, 366108,
366198, 3664c0 and 366950 converge on 2697d8. The builder pairs command_id
and status, adds timestamp in seconds for a timed success and includes code
on the corresponding failures. Ordinary outcomes use the absent output
branch. The builder can also carry review/canvas output and an optional
held_modifiers snapshot. Linux omits those optional fields to avoid
inventing a snapshot. The writer at 26a0fc calls 26fb90 to add type and
event_id. These are local static observations. They do not establish that
every indirect call in every Mac input backend behaves identically.

Run verify-mac-results.py against that release's Skydive executable for the
pinned evidence checks. Run verify-results.py in a private network namespace
with only loopback up and the GStreamer ICE plugin available. It uses two
local data channels to check the production send method with 256 ordered
frames and synthetic outcomes. It accepts an optional staged connection
directory. There is no external admission or live desktop access.
