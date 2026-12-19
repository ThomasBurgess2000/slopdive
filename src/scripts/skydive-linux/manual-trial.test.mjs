import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { applyCalculatorLease, validClips, validCalculatorObservation, moveClips, ManualTrial } from "./manual-trial.mts";
import { selectCalculatorTrial } from "./window-desktop.mts";
import { LinuxSessionOwner } from "./connection/session.mts";
import { nativeChannel, desktopApplicationPlan } from "./connection/admission.mts";
import { WindowPreflight } from "./launch-preflight.cjs";

function generated() {
  const tone = frequency => new Uint8Array(Int16Array.from({ length: 24000 },
    (_, i) => 9000 * Math.sin(i * 2 * Math.PI * frequency / 48000)).buffer);
  return { sampleRate: 48000, channels: 1, format: "s16le", clips: [tone(430), tone(880)] };
}

test("a changed pixel alone cannot count as a visible Calculator and release audio", () => {
  const pixels = new Uint8Array(640 * 360);
  pixels[0] = 230;
  const buttons = Object.fromEntries(Array.from("0123456789*=", (key, i) =>
    [key, [i * 24, 0, (i + 1) * 24, 26]]));
  const frame = { open: true, pixels, buttons };
  assert.equal(validCalculatorObservation(frame, true), false);
  for (let i = 0; i < 12; i++) pixels[4 * 640 + i * 24 + 8] = 170;
  assert.equal(validCalculatorObservation(frame, true), true);
  assert.equal(validCalculatorObservation(frame, false), false);
  for (const invalid of [[0,0,24,26], [265,0,641,26], [NaN,0,300,8], [5,0,,1], [300,0,300,20]])
    assert.equal(validCalculatorObservation({ ...frame, buttons: { ...buttons, "=": invalid } }, true), false);
  assert.equal(validCalculatorObservation({ ...frame, buttons: { ...buttons, extra: buttons["0"] } }, true), false);
});

test("only two independent bounded PCM buffers are valid, no container or file input", () => {
  const data = generated();
  assert.equal(validClips(data), true);
  const [a, b] = data.clips;
  for (const clips of [[a], [a,b,b], [a,a], ["file",b], [a.subarray(2),b],
    [new Uint8Array(0),b], [new Uint8Array(3),b], [new Uint8Array(672002),b],
    [new Uint8Array(new SharedArrayBuffer(24)),b], [new TextEncoder().encode("RIFF"),b]])
    assert.equal(validClips({ ...data, clips }), false);
  for (const invalid of [{ sampleRate: 16000 }, { channels: 2 }, { format: "wav" }])
    assert.equal(validClips({ ...data, ...invalid }), false);
});

test("unbound and retired sessions reject selection before reading data or invoking a source", () => {
  const expired = AbortSignal.abort();
  const blocked = new Proxy({}, { get() { assert.fail("unowned input read"); } });
  assert.throws(() => selectCalculatorTrial({}, blocked), /No current trial owner/);
  assert.throws(() => new ManualTrial(blocked, undefined, expired, expired, () => false), /No private voice/);
});

test("a private memory transfer clears the originals and rejects sharing without a partial wipe", () => {
  const pair = generated();
  const [a, b] = pair.clips;
  assert.throws(() => moveClips({ ...pair, clips: [a, a] }), /Invalid PCM/);
  assert.ok(a.some(Boolean) && b.some(Boolean));
  const owned = moveClips(pair);
  assert.ok(owned[0].some(Boolean) && owned[1].some(Boolean));
  assert.ok(!a.some(Boolean) && !b.some(Boolean));
  for (const bytes of owned) bytes.fill(0);
});

test("a missing or stale step cannot start a selected clip or ask for consent", async () => {
  const subscribe = () => () => {};
  const guard = new WindowPreflight({
    owns: () => false, audit() {}, onIdentity: subscribe,
    connection: { beforeAccountPublication: subscribe, registerInternalConnectionStateHandler: subscribe },
    network: { onDidChange: subscribe }, evaluations: { onDidChange: subscribe },
    confirmGesture: () => assert.fail("no gesture"), desktop: { startManualVoice: () => assert.fail("no send") },
  });
  for (const step of [undefined, "first", "second", 1, {}, new Uint8Array(10)]) {
    assert.deepEqual(await guard.startManualVoice("expired", step), { visible: false, status: "stale" });
  }
  guard.dispose();
});

test("a switched selection never sends a clip on rejection, replay, Stop or loss of the selection", async () => {
  // An unreserved owner with no desktop grant, app readiness or exchange.
  // These independent cancellation signals can never authorize the owner.
  const session = new LinuxSessionOwner({ revoked: AbortSignal.abort(), exchange: assert.fail,
    channel: { ...nativeChannel, ...desktopApplicationPlan.media }, startupMs: desktopApplicationPlan.startupMs });
  for (const loss of ["rejected", "fixture", "stop", "in-flight", "standalone"]) {
    const fixture = new AbortController(), lifetime = new AbortController();
    const pair = generated();
    let released = 0;
    const trial = new ManualTrial({ ...pair, intent: fixture.signal, observe: assert.fail,
      press: assert.fail, release() { ++released; } }, session, new AbortController().signal, lifetime.signal,
      () => !fixture.signal.aborted && !lifetime.signal.aborted, loss === "standalone" ? undefined : {});
    assert.ok(pair.clips.every(clip => !clip.some(Boolean)));
    assert.equal(trial.sameSession, loss !== "standalone");
    if (loss === "standalone") {
      assert.equal(await trial.continueFromVoice(), false);
      assert.equal(trial.phase, "first");
      trial.cancel();
    } else {
      assert.equal(trial.phase, "switching");
      assert.equal(await trial.play("first", assert.fail), false);
      if (loss === "fixture") fixture.abort();
      if (loss === "stop") lifetime.abort();
      const pending = trial.continueFromVoice();
      if (loss === "in-flight") trial.cancel();
      assert.equal(await pending, false);
    }
    assert.equal(trial.phase, "retired");
    assert.equal(trial.sameSession, loss !== "standalone");
    assert.equal(await trial.continueFromVoice(), false);
    assert.equal(await trial.play("second", assert.fail), false);
    trial.cancel();
    assert.equal(released, 1);
    assert.equal(session.evidence, undefined);
  }
});

test("unavailable, expired and misdirected leases cannot reach a fixture", async () => {
  // No accepted action or source is fabricated. Exercise refusal and
  // cancellation on the common lease boundary for both input modes.
  for (const fault of ["invalid", "stale", "retired", "unfocused", "cancel", "refused"]) {
    const intent = new AbortController(), scope = new AbortController();
    const pixels = new Uint8Array(640 * 360);
    pixels[0] = 255;
    const frame = { open: false, capturedNs: 1n, pixels, buttons: { launch: [0,0,10,10] } };
    let attempts = 0, cancelled = 0;
    if (fault === "retired") intent.abort();
    if (fault === "stale") scope.abort();
    const lease = { button: fault === "invalid" ? "=" : "launch", signal: scope.signal,
      cancel() { cancelled++; scope.abort(); }, complete: assert.fail };
    const fixture = { observe: assert.fail,
      async press(image, button, signal) {
        attempts++;
        assert.equal(image, frame);
        assert.equal(signal, lease.signal);
        assert.equal(button, "launch");
        if (fault === "cancel") intent.abort();
        return false;
      } };
    assert.equal(await applyCalculatorLease(lease, frame, fixture, intent.signal,
      () => fault !== "unfocused"), undefined);
    assert.equal(attempts, fault === "cancel" || fault === "refused" ? 1 : 0);
    assert.equal(cancelled, 1);
  }
});

test("renderer cannot install a selection, supply audio or frame data or send a command", () => {
  const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
  const host = read("launch-host.cjs");
  const rpc = host.slice(host.indexOf("class Availability"), host.indexOf("const services ="));
  for (const src of [rpc, read("launcher-ui.mjs"), read("renderer-patch.mjs")])
    assert.doesNotMatch(src, /selectCalculatorTrial|presentCalculatorFrame|manualClip|\.clips\b|\.observe\(|readFileSync\(|\.wav\b/);
  assert.match(rpc, /startManualVoice\(revision, step\)/);
});
