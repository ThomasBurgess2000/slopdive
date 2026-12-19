# Private Linux voice and Calculator trial

The launcher uses the signed-in computer session constructor after
permission. The computer profile uses the native wire format. A fixed field in the native producer does not
establish what the server interprets it to mean. See the [native
analysis](connection/README.md#voice-initiation-and-platform-identity)
for the verified startup path and the platform ambiguity. The Linux host
must not guess another value, omit it or claim another runtime identity.

## Voice starts independently

The native voice callback reaches the common starter without a draft.
The Linux host consumes a fresh decision and a focused user gesture, then
calls `actions.connect()` with no message. It waits for the current
LocalSession to accept application readiness. The connection owner
independently checks the live claim, applied answer, channel, empty startup
and original grant. Transport readiness alone cannot release playback.
Stop or replacement releases pending waits. The generated challenge uses
`startSyntheticVoice(grant)`. A local start does not establish receipt.

## Manual input boundary

Only a trusted main-process owner holding the assigned client may call
`selectCalculatorTrial(client, selection)` from [window-desktop.mts](window-desktop.mts).
[The private owner](calculator-owner.cjs) makes this call after a fresh
window decision, an existing real desktop grant and a native confirmation.
The first choice can start a standalone trial or continue a verified
generated round. The host first verifies a private launcher image
with Calculator closed. No clip is sent at selection. A missing product
operation, input pair, private desktop prerequisite or grant keeps the
choice unavailable. Ordinary generated voice remains independent.

* The selection contains a separate single-use `intent` AbortSignal,
  `format: "s16le"`, `sampleRate: 48000`, `channels: 1`, two independent
  owned Uint8Array buffers in `clips`, `observe(signal)` and
  `press(frame, button, signal)` and `release()`. Each buffer
  holds at most seven seconds of raw PCM. This API accepts no filenames,
  links, WAV containers, microphone or shared memory. The original buffers
  are cleared on transfer and the host copies on consumption or retirement.
  JavaScript, IPC and codec temporaries carry no secure-erasure guarantee.
* `observe` is the private surface owner's fresh frame reader. It must
  return a new frame with a 640 × 360 grayscale plane, `open` based
  on the actual owned, visible Calculator window and painted controls,
  and the frame's exact half-open `buttons` rectangles. The owner samples
  Linux monotonic time at the private image read and preserves all 64 bits
  through the private child channel. The resulting `capturedNs` must be
  strictly increasing and within the host observation interval. Neither
  a renderer message nor a wall-clock fallback can supply that time.
  The caller keeps
  the Python frame paired to that exact observation by object identity.
  No field comes from renderer input or from the audio.
* `press` resolves the single named button on that frame only. The host
  calls it only if the connection owner has consumed a current, verified
  input for the very same image. Without a genuine picture reference there
  is no action. After an action the host requires a new image with changed
  pixels. This is local evidence only. No result is sent to any service.
* The selection returns `changed()` and `cancel()` to that owner.
  A change notification or a local timer can check for a pending button.
  Neither supplies a button, visibility decision, or playback request. Each clip
  requires a separate trusted action matched to the current step.
* The first clip requires the launcher with Calculator closed. After
  that utterance, the second step requires an independent new observation
  of the open Calculator. The host checks it again on the second request.
  An input receipt or a transcript cannot trigger either action. Losing
  focus, losing the owner or reaching the two-minute local selection limit
  retires the trial and clears outstanding clip buffers.

The kit includes the [isolated target](calculator-surface.py) and private
child startup code. The child runs behind a second sandbox with no shared
display, home, user bus or network interface other than isolated loopback.
Its one inherited socket carries fixed-size observations and one-use button
choices. It accepts no file, transcript, key, coordinates, destination or
executable name. Only the independently owned fixture can operate its
Calculator. No generic accessibility driver, test sequence or audio sample
is included in the kit. Test drivers and recordings stay outside it.

The original grant, login, trial and owner jointly bound the selection.
Retiring any one cancels it. Stop closes the child, which tears down the
owned Calculator. The host waits for termination. A forced or nonzero
exit is reported as unsuccessful cleanup. An authorized session would
also need real encoded frame references and genuine command completion,
interruption, skipped-work and failure semantics. The offline checks cannot
establish admission, command origin or remote success.

## Continuing on the original peer

**Continue with Calculator** is available only for the same focused
window, signed-in owner, grant, ready application, attempt and generated
voice round. The media source must have finished playback. The connection
owner must have matched the completed answer. Serving its text to a view
does not count as displaying it. The host retains the exact completion's
private callback and confirms visibility only after the originating
window's isolated paint observer succeeds. A preview, replaced answer,
different attempt or pending comparison cannot qualify.

A fresh button click revalidates the account and policy and pins a
one-use ticket inside the main process. The chooser checks the label
again after the native dialog closes and before reading the pair. The
user can cancel without releasing audio. A superseded choice cancels
the pending private fixture. The handoff uses the same grant, the new
trial's exact revocable intent and the original ticket. The owner retires
the previous comparison and image before accepting the private surface.
The host clears the old text and retains the bounded evidence. A failed
or interrupted handoff never falls back to a new peer.

Neither clip on this route calls `connect()`. Both require a separate
user action and the original application's readiness. Only the first
clip in a fresh standalone trial can start a new connection. No new
request fields, authentication behavior or service operation are supplied.

The signed-in Linux test observed two forms of service output. A paired
move and left click opened the private Calculator. The next command
batch contained completed `computer.text` and `computer.press` operations
on the same open picture. The adapter accepts two unsigned one-to-four
digit operands separated by a single asterisk and followed by Enter.
It resolves those characters to the private keypad and Equals. Each
button needs a fresh window observation and a changed display. The
result comes from GNOME Calculator after an independent arithmetic
check. A label, transcription or the audio itself cannot trigger a key.
No general-purpose keyboard or text entry is exposed.

The service can issue a corrected expression after observing its first
product. The clip trial permits one such replacement on the newly verified
result picture. It requires another complete text and Enter pair. A click,
a partial expression or the earlier picture cannot replace a product.

## Optional guest-only inputs

The signed-in profile is never a source of clips. Only the dedicated guest
tmpfs folder `/run/user/1000/skydive-trial` is considered at persistent
launch. It must belong to the guest user with mode 0700. An explicit
private selection consists of two independent regular files `1.wav`
and `2.wav`, mode 0600, present before the application sandbox starts.
The parent pins the file identities with O_PATH. Bubblewrap takes these
two read-only descriptors after the existing six directory descriptors
and the chooser socket. Nothing mounts the source directory or a host
folder. Missing, linked, oversize or writable-by-others inputs are refused.

Only an eligible, consented session can show **Choose private voice clips**.
The user confirms the pair with Cancel as the default. The host verifies
the versions again and accepts only single-channel 48 kHz signed 16-bit
PCM WAV. Private staging must be separate from the kit and persistent
disk. The selection expires with the guest or the trial. No automatic
copy from the host, playback or upload is provided.

## Offline checks

From this directory, `/usr/bin/python3 -IB check-calculator.py` creates
a new isolated Bubblewrap, virtual X server, empty home and accessibility
bus. The XTEST extension is absent. Only the real private window is read.
The launcher and button extents are transformed into the same image
coordinates as the output. The only accepted calculation is one bounded
multiplication. Tests use independently generated operands, GTK button
actions, accessibility result text and changed display pixels after
H.264 decoding. Two nonverbal generated tones are checked after Opus
decoding in the same pipeline. Neither tone controls the Calculator.

`node verify-owner.mjs` exercises the real child interface, repeated frame
rejection and cancellation both before and after readiness. It creates
no application grant or signed-in session. `node verify-trial-files.mjs`
exercises pinning and read-only delivery in separate isolated namespaces
using generated tones only. Neither check uses the user's runtime folder.
The nested capability is verified independently before offering the
selection in the app.

The optional `--labels` check runs generated strings in a new
off-the-record Qt page on the private virtual display. The same observer
as the host runs in an isolated JavaScript world. Native Element Timing,
current foreground, hit tests, text bounds and an exact digest comparison
are required. A second observer checks that the original painted completion
remains visible and rejects it when covered. Internal status checks do not
issue delivery evidence.
The host keeps a maximum of 12 categorical records per current attempt.
No response text, identifiers or hashes enter the report. Missing browser
support is unverified. A successful paint cannot establish a command,
remote receipt or acceptance. Only the private QA page checks ink pixels
directly in memory. The production observer does not capture a display.

## Conditional browser microphone

The original persistent console specifies no audio backend or virtual
capture card, and its viewer disables audio. The application namespace
contains a private PipeWire socket but no guest sound devices or Pulse
socket. In 26.1212.32238 build 41890 the main-process permission routine
at 2773942 does not request macOS access on Linux. The pinned renderer
uses the ordinary browser microphone flow near 8515194 and 8515908.
A private generated media source grants no microphone permission.

At 3848874 in the pinned Linux bootstrap,
`createViewHostServices` publishes `systemPermissions` as null outside
Darwin and Windows. The renderer tests the optional `microphoneCapture`
service at 5276152. The [static verifier](verify-offer-boundary.mjs) finds
no such publication across 312 main-process scripts. The renderer's
`MediaStreamTrackProcessor` at 8481223 operates in the page, which has
no inherited media pipe.

The [patched window host](launch-host.cjs) binds a [private capture
provider](browser-microphone.cjs) directly to its Electron WebContents,
session, primary app frame and isolated world. It requires the opt-in
guest, a real product operation, per-user eligibility, desktop permission
and a current foreground owner. A passive 960-byte round trip checks
binary support without opening a device. **Connect for voice** waits for
the application. **Start microphone** requires a second focused click
on the visible button so startup cannot outlive the original activation
and silently open a device. A separate isolated-world listener consumes
that click once. Electron receives no synthetic activation.

The browser requests one ordinary audio track with `getUserMedia` and
checks the actual microphone permission. A silent 48 kHz AudioContext
and a zero-output AudioWorklet process that exact stream. The worklet
can hold three blocks. The main process pulls one fresh 960-byte binary
buffer at a time via Electron's isolated-world result, with no page-facing
message channel, device lookup or audio in a renderer RPC. A permission
signal specific to this stream must still be current while the session
owner opens and writes the handle. The [host pump](live-voice.mts) permits
one write at a time. Stop, muted or ended track, permission change, lost
focus, stale frame, revoked desktop grant, login or session loss close it.

`node verify-browser-audio.mjs` runs only the worklet and block reader with
a generated oscillator in an isolated offscreen Qt browser. It checks the
waveform and private return buffers. It does not exercise Electron, the
app origin's content policy, a device, an actual permission or a service.
The [dedicated voice build](GUEST-VOICE.md) uses the existing same-origin
webview audio module. The signed-in guest accepted the virtual input,
returned the first binary block and opened Calculator from generated
speech. The private input suspended after Stop. Any refusal keeps
capture closed.

The optional guest-side entry `open-voice` uses the same application lock
and revision as the persistent launcher. It requires a separately marked
voice guest and its own user-owned Pulse socket. It cannot select private
clips in the same launch. The standard launcher and existing seat stay
silent. Changing a boot argument does not create a microphone permission,
a capture owner, physical hardware, a session or an entitlement.

`node verify-voice-stream.mjs` is a sealed local byte-path check. A
GStreamer test tone, the host pump and the real PCM reader use private
binary pipes with no microphone, recording, app, VM or network. It does
not invoke the opt-in entry or simulate an authorized source.
