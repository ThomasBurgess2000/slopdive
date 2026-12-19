// Pure decoder/association tests. No device, service, grant, target
// operation, user recording or successful session is emulated.
import test from "node:test";
import assert from "node:assert/strict";
import { CalculatorInput, calculatorInput, decode } from "./decoder.mts";
import { CalculatorFeedback } from "./owner.mts";
import { monotonicNs } from "./native-peer.mjs";

const stamp = 4_000_000_000_000;
const image = () => ({ open: false, buttons: { launch: [100, 10, 230, 80] } });
const grid = () => ({ open: true, buttons: Object.fromEntries(
  "0123456789*=".split("").map((key, i) => [key, [20*i, 0, 20*i+19, 18]])) });
const move = (x = 100, y = 10) => ({ type: "computer.move", x: { absolute: x }, y: { absolute: y } });
const click = () => ({ type: "computer.click", button: "left" });
const ready = (command, id, timestamp = stamp) => ({ op: "ready", command_id: id,
  input_video_capture_ntp_ms: timestamp, command });
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const pair = () => [ready(move(), "m"), ready(click(), "c")];

function project(gate, updates) {
  const event = decode(encode({ type: "computer.commands", batch_seq: 1, updates }), gate);
  assert.equal(event.kind, "commands");
  assert.doesNotMatch(JSON.stringify(event), /absolute|capture_ntp|4000000|button|launch/);
  return event.updates;
}
function consume(gate, updates) {
  for (const step of project(gate, updates)) gate.observe(step);
}

test("only one completed text multiplication and Enter on the open image yield a bounded keypad sequence", () => {
  const text = ready({ type: "computer.text", text: "37*84" }, "a");
  const enter = ready({ type: "computer.press", key: "enter" }, "b");
  const gate = new CalculatorInput(), frame = grid();
  gate.publish(frame)(stamp);
  const steps = project(gate, [text, enter]);
  assert.doesNotMatch(JSON.stringify(steps), /37|84|text|enter|keypad/);
  for (const step of steps) gate.observe(step);
  gate.observe({ kind: "ready", id: "label", content: "answer" }, true);
  const action = gate.lease(frame);
  assert.equal(action.button, "=");
  assert.deepEqual(action.keypad, [..."37*84="]);
  assert.ok(Object.isFrozen(action.keypad));
  assert.equal(gate.lease(frame), undefined);
  gate.cancelOperation("b");
  assert.ok(action.signal.aborted);
});

test("misdirected, missing, unpaired and malformed text can never drive Calculator", () => {
  const text = ready({ type: "computer.text", text: "37*84" }, "a");
  const enter = ready({ type: "computer.press", key: "enter" }, "b");
  for (const updates of [
    [text], [enter], [enter, text], [text, { ...enter, command_id: "a" }],
    [text, { ...enter, input_video_capture_ntp_ms: stamp + 1 }],
    [text, { ...enter, command: { ...enter.command, key: "space" } }],
    [text, { ...enter, command: { ...enter.command, modifiers: [] } }],
    [text, { ...enter, other: true }], [text, enter, text],
    ...["12345*2", "1*12345", "1+2", "1*2=", "1*2\n", "x", "", "2**3", "1*2*3"].map(value =>
      [ready({ type: "computer.text", text: value }, "a"), enter]),
  ]) {
    const gate = new CalculatorInput(), frame = grid();
    gate.publish(frame)(stamp);
    consume(gate, updates);
    assert.equal(gate.lease(frame), undefined);
  }
  for (const frame of [image(), grid()]) {
    const gate = new CalculatorInput();
    gate.publish(frame)(stamp);
    if (!frame.open) consume(gate, [text, enter]);
    else { consume(gate, [text]); consume(gate, [enter]); }
    assert.equal(gate.lease(frame), undefined);
  }
});

// Drive only the two local notification boundaries. No encoder, microphone,
// peer, private fixture, user session or remote outcome is created here.
const plane = n => {
  const pixels = new Uint8Array(640 * 360);
  pixels[0] = 128 + n;
  return { ...(n ? grid() : image()), pixels, capturedNs: monotonicNs() };
};
function observations(mode = "microphone") {
  const gate = new CalculatorInput(), queued = [];
  let ended = false;
  function stop() {
    if (ended) return;
    ended = true;
    feedback.retire();
  }
  const feedback = new CalculatorFeedback(gate, {
    async presentCalculatorFrame(pixels, notify, acquired) {
      queued.push({ pixels, notify, acquired });
      return true;
    },
  }, () => !ended, stop, mode);
  return { feedback, gate, queued, stop, get ended() { return ended; } };
}

async function launcher() {
  const state = observations(), frame = plane(0);
  const pending = state.feedback.present(frame);
  const { pixels, acquired, notify } = state.queued[0];
  assert.notEqual(pixels, frame.pixels);
  assert.equal(acquired, frame.capturedNs);
  notify(stamp);
  assert.equal(await pending, true);
  consume(state.gate, pair());
  state.feedback.acceptedBlock();
  assert.equal(state.feedback.take(frame), undefined); // no retroactive attribution
  consume(state.gate, pair());
  assert.equal(state.feedback.take({ ...frame }), undefined);
  assert.equal(await state.feedback.present(plane(0)), false);
  return { state, frame };
}

test("continuous input binds one named action to its exact successor and retires after equals", async () => {
  const { state, frame } = await launcher();
  const { feedback, gate, queued } = state;
  let current = frame;
  for (const [i, name] of ["launch", "3", "*", "2", "="].entries()) {
    if (i) {
      const [x, y] = current.buttons[name];
      consume(gate, [ready(move(x, y), "m" + i, stamp+i), ready(click(), "c" + i, stamp+i)]);
    }
    const lease = feedback.take(current);
    assert.deepEqual(Object.keys(lease).sort(), ["button", "cancel", "complete", "signal"]);
    assert.equal(lease.button, name);
    assert.equal(lease.signal.aborted, false);
    assert.equal(feedback.take(current), undefined);
    const next = plane(i + 1);
    const pending = lease.complete(next);
    assert.equal(await lease.complete(next), false);
    assert.equal(queued.length, i + 2);
    assert.equal(lease.signal.aborted, false);
    // No action on an unconfirmed successor, even if decoded before
    // confirmation and reduced afterwards.
    const early = project(gate, [ready(move(0, 0), "early", stamp+i+1), ready(click(), "early2", stamp+i+1)]);
    queued[i+1].notify(stamp + i + 1);
    assert.equal(await pending, true);
    assert.equal(lease.signal.aborted, true);
    lease.cancel();
    assert.equal(state.ended, false);
    assert.equal(await lease.complete(plane(i + 2)), false);
    for (const item of early) gate.observe(item);
    assert.equal(feedback.take(next), undefined);
    current = next;
  }
  consume(gate, [ready(move(0, 0), "after", stamp+5), ready(click(), "after2", stamp+5)]);
  assert.equal(feedback.take(current), undefined);
  state.stop();
});

test("one corrective expression can target the verified result picture, without reactivating clicks", async () => {
  const { gate, feedback, queued, stop } = observations("clips");
  const start = plane(0), initial = feedback.present(start);
  queued[0].notify(stamp);
  assert.ok(await initial && feedback.startClip(0));
  consume(gate, pair());
  const opening = feedback.take(start).complete(plane(1));
  queued[1].notify(stamp+1);
  assert.ok(await opening);
  let current = plane(1);
  const refreshed = feedback.present(current);
  queued[2].notify(stamp+2);
  assert.ok(await refreshed && feedback.startClip(1));
  const expression = i => [ready({ type: "computer.text", text: "54*"+i }, "a"+i, stamp+i),
    ready({ type: "computer.press", key: "enter" }, "b"+i, stamp+i)];
  for (const i of [2, 3]) {
    if (i === 3) {
      consume(gate, expression(2));
      assert.equal(feedback.take(current), undefined);
      consume(gate, [ready(move(5,5), "m2", stamp+i), ready(click(), "c2", stamp+i)]);
      assert.equal(feedback.take(current), undefined);
    }
    consume(gate, expression(i));
    const action = feedback.take(current);
    assert.equal(!!action.correction, i === 3);
    current = plane(i);
    const applied = action.complete(current);
    queued[i+1].notify(stamp+i+1);
    assert.ok(await applied);
  }
  consume(gate, expression(4));
  assert.equal(feedback.take(current), undefined);
  stop();
});

test("clip feedback waits for a launch lease, a fresh open view and separate second intent", async () => {
  const { gate, feedback, queued, stop } = observations("clips");
  const first = plane(0);
  const submitted = feedback.present(first);
  assert.equal(feedback.startClip(0), false);
  queued[0].notify(stamp);
  assert.equal(await submitted, true);
  feedback.acceptedBlock(); // a continuous-stream marker has no authority here
  consume(gate, pair());
  assert.equal(feedback.take(first), undefined);
  assert.equal(feedback.startClip(1), false);
  assert.equal(feedback.startClip(0), true);
  assert.equal(await feedback.present(plane(1)), false);
  consume(gate, pair());
  const lease = feedback.take(first), next = plane(1);
  assert.equal(lease.button, "launch");
  const confirmed = lease.complete(next);
  queued[1].notify(stamp + 1);
  assert.equal(await confirmed, true);
  assert.equal(feedback.startClip(1), false);
  const refreshed = plane(1), pending = feedback.present(refreshed);
  queued[2].notify(stamp + 2);
  assert.equal(await pending, true);
  const step = i => [ready(move(0, 0), "mx", stamp+i), ready(click(), "cx", stamp+i)];
  consume(gate, step(2));
  assert.equal(feedback.take(refreshed), undefined);
  assert.equal(feedback.startClip(0), false);
  assert.equal(feedback.startClip(1), true);
  assert.equal(feedback.startClip(1), false);
  consume(gate, step(1));
  assert.equal(feedback.take(refreshed), undefined);
  consume(gate, step(2));
  assert.equal(feedback.take(next), undefined);
  const button = feedback.take(refreshed);
  assert.equal(button.button, "0");
  stop();
  assert.equal(button.signal.aborted, true);
  assert.equal(await button.complete(plane(2)), false);
});

test("a lease and its generated picture cannot cross reservations or survive owner retirement", () => {
  const gate = new CalculatorInput(), other = new CalculatorInput(), first = image(), next = grid();
  for (const input of [gate, other]) {
    input.publish(first)(stamp);
    consume(input, pair());
  }
  const a = gate.lease(first), b = other.lease(first);
  assert.equal(other.publish(next, true, a.signal), undefined);
  const record = other.publish(next, true, b.signal);
  assert.equal(other.confirmFrame(next, b.signal), false);
  assert.equal(record(stamp + 1), true);
  assert.equal(other.confirmFrame(next, a.signal), false);
  assert.equal(other.confirmFrame({ ...next }, b.signal), false);
  gate.stop();
  assert.equal(a.signal.aborted, true);
  assert.equal(b.signal.aborted, false);
  assert.equal(other.confirmFrame(next, b.signal), true);
  assert.equal(other.confirmFrame(next, b.signal), false);
});

test("a local press cannot be confirmed with a stale, unchanged or unreferenced image", async () => {
  for (const why of ["same", "before", "unchanged", "future", "missing", "incomplete-map", "reused-time"]) {
    const { state, frame } = await launcher();
    const before = plane(1), lease = state.feedback.take(frame);
    const next = why === "same" ? frame : why === "before" ? before : plane(1);
    if (why === "unchanged") next.pixels.set(frame.pixels);
    if (why === "future") next.capturedNs += 60_000_000_000n;
    if (why === "missing") delete next.capturedNs;
    if (why === "incomplete-map") delete next.buttons["="];
    const result = lease.complete(next);
    if (why === "reused-time") state.queued[1].notify(stamp);
    assert.equal(await result, false, why);
    assert.equal(state.ended && lease.signal.aborted, true, why);
    assert.equal(state.queued.length, why === "reused-time" ? 2 : 1);
  }
});

test("an interruption between observation and activation invalidates the original image", async () => {
  const { feedback, gate, queued } = observations("clips");
  const published = feedback.present(plane(0));
  queued[0].notify(stamp);
  gate.interrupt();
  assert.equal(await published, false);
  assert.equal(feedback.startClip(0), false);
});

test("Stop, cancellation of either operation and interruption drain pending feedback without a late decision", async () => {
  for (const why of ["m", "c", "interrupt", "stop", "cancel"]) {
    const { state, frame } = await launcher();
    const lease = state.feedback.take(frame), next = plane(1);
    state.gate.cancelOperation("other");
    assert.equal(lease.signal.aborted, false);
    const pending = lease.complete(next);
    if (why === "stop") state.stop();
    else if (why === "interrupt") state.gate.interrupt();
    else if (why === "cancel") lease.cancel();
    else state.gate.cancelOperation(why);
    assert.equal(lease.signal.aborted, true);
    assert.equal(await pending, false);
    state.queued[1].notify(stamp + 1);
    assert.equal(state.ended, true);
    assert.equal(state.feedback.take(next), undefined);
  }
  const state = observations(), first = plane(0);
  const queued = state.feedback.present(first);
  state.stop();
  assert.equal(await queued, false);
  state.queued[0].notify(stamp);
  assert.equal(await state.feedback.present(first), false);
});

test("a current decoded pair resolves one bounded button with no coordinate or command leakage", () => {
  for (const frame of [image(), grid()]) {
    for (const [button, [l, t, r, b]] of Object.entries(frame.buttons)) {
      for (const [x, y] of [[l, t], [r-1, b-1]]) {
        const gate = new CalculatorInput();
        gate.publish(frame)(stamp);
        consume(gate, [ready(move(x, y), "move")]);
        assert.equal(gate.lease(frame), undefined);
        consume(gate, [ready(click(), "click")]);
        assert.equal(gate.lease({ ...frame }), undefined);
        assert.equal(gate.lease(frame)?.button, button);
        assert.equal(gate.lease(frame), undefined);
        consume(gate, [ready(move(x, y), "new"), ready(click(), "late")]);
        assert.equal(gate.lease(frame), undefined);
      }
    }
  }
});

test("unsupported command shapes, ambiguous inputs, reordered steps and cancellations cannot resolve", () => {
  const [a, b] = pair();
  for (const updates of [
    [a], [b], [b, a], [a, { ...b, command_id: a.command_id }], [a, b, b],
    [a, { op: "cancelled", command_id: "m" }, b], [a, b, { op: "cancelled", command_id: "c" }],
    [a, ready({ type: "computer.drag", button: "left" }, "extra"), b],
    ...[move(-1, 10), move(230, 10), move(100, 80), move(640, 10), move(100.1, 10),
      { ...move(), x: { relative: 1 } }, { ...move(), y: { absolute: 10, relative: 0 } },
      { ...move(), x: 100 }, { ...move(), modifiers: [] }, { ...move(), y: null }].map(m => [ready(m, "m"), b]),
    ...[{ ...click(), button: "right" }, { ...click(), count: 2 }, { ...click(), at: [100, 10] },
      { ...click(), button: "Left" }].map(c => [a, ready(c, "c")]),
    ...[0, -1, 1.1, stamp + 1, null, undefined, "invalid", 2**53].map(value =>
      [a, { ...b, input_video_capture_ntp_ms: value }]),
  ]) {
    const frame = image(), gate = new CalculatorInput();
    gate.publish(frame)(stamp);
    consume(gate, updates);
    assert.equal(gate.lease(frame), undefined);
  }
});

test("capture evidence must precede decoding and belong to this generation and owner", () => {
  const x = {}, y = {}, gate = calculatorInput(x), other = calculatorInput(y);
  assert.equal(calculatorInput(x), gate);
  assert.notEqual(gate, other);
  const first = image(), second = image();
  const record = gate.publish(first);
  const early = project(gate, pair());
  record(stamp);
  for (const step of early) gate.observe(step);
  assert.equal(gate.lease(first), undefined);
  const queued = project(gate, pair());
  const newer = gate.publish(second);
  record(stamp + 1);
  newer(stamp + 2);
  for (const step of queued) gate.observe(step);
  consume(gate, pair());
  assert.equal(gate.lease(second), undefined);
  consume(gate, [ready(move(), "new", stamp + 2), ready(click(), "late", stamp + 1)]);
  assert.equal(gate.lease(second), undefined);
  other.publish(second)(stamp + 2);
  const valid = [ready(move(), "x", stamp + 2), ready(click(), "y", stamp + 2)];
  for (const step of project(other, valid)) gate.observe(step);
  assert.equal(gate.lease(second), undefined);
  consume(gate, valid);
  gate.interrupt();
  assert.equal(gate.lease(second), undefined);
  newer(stamp + 3);
  gate.stop();
  assert.equal(gate.publish(image()), undefined);
});

test("timestamps are exact, bounded, retired on generation change and never reused on regression", () => {
  for (const mode of ["missing", "old", "duplicate", "regression", "retired", "evicted", "delayed-take"]) {
    const first = image(), gate = new CalculatorInput();
    const record = gate.publish(first);
    if (mode !== "missing") record(stamp);
    if (mode === "old") record(stamp + 1);
    if (mode === "duplicate") record(stamp);
    if (mode === "regression") record(stamp - 1);
    if (mode === "retired") gate.publish(first)(stamp);
    if (mode === "evicted") for (let n = 1; n <= 1024; n++) record(stamp + n);
    consume(gate, mode === "old" ? [ready(move(), "m"), ready(click(), "c", stamp + 1)] : pair());
    if (mode === "delayed-take") for (let n = 1; n <= 1024; n++) record(stamp + n);
    assert.equal(gate.lease(first), undefined);
  }
});

test("missing, overlapping, invalid and extraneous targets leave no decision", () => {
  const gate = new CalculatorInput();
  for (const frame of [{}, { open: false }, { ...grid(), open: false }, { ...image(), open: true },
      { open: false, buttons: { launch: [0, 0, 641, 360] } },
      { open: false, buttons: { launch: [0, 0, 0, 360] } },
      { open: false, buttons: { launch: [0, -1, 20, 20] } },
      { open: true, buttons: { ...grid().buttons, "0": grid().buttons["1"] } },
      { open: true, buttons: { ...grid().buttons, "extra": [282, 10, 290, 20] } }])
    assert.equal(gate.publish(frame), undefined);
});

test("a verified early frame waits for clip intent and cannot validate an earlier or interrupted command", () => {
  const frame = image(), gate = new CalculatorInput();
  const mark = gate.publish(frame, true);
  mark(stamp);
  const early = project(gate, pair());
  gate.activate();
  for (const item of early) gate.observe(item);
  assert.equal(gate.lease(frame), undefined);
  consume(gate, pair());
  assert.equal(gate.lease(frame)?.button, "launch");
  const next = image();
  gate.publish(next, true)(stamp + 10);
  gate.interrupt();
  gate.activate();
  consume(gate, [ready(move(), "new move", stamp + 10), ready(click(), "new click", stamp + 10)]);
  assert.equal(gate.lease(next), undefined);
});
