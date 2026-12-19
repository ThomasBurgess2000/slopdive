// Unit-level inputs only. No network, session service, eligibility decision,
// credential, media device, launcher or action executor is constructed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as drain } from "node:timers/promises";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stageConnection } from "./stage.mjs";
import { editorKey } from "./native-peer.mjs";
import { LocalDesktop } from "../local-companion.mts";
import { LinuxSignallingClient } from "./admission.mts";
import { AttemptEvidence } from "./outgoing.mts";
import { CalculatorInput, decode, matchesAnswer, maximumBytes } from "./decoder.mts";
import { Receiver } from "./receiver.mts";
import { observeChannel } from "./channel.mts";
import { passiveText } from "./presenter.mts";
import { preparePeer } from "./session.mts";

const encode = value => new TextEncoder().encode(JSON.stringify(value));
const created = session => encode({ type: "session.created", session });
const batch = (batch_seq, ...updates) => encode({ type: "computer.commands", batch_seq, updates });
const view = (command_id, text) => ({ op: "ready", command_id, command: { type: "computer.label", at: [5, 8], text } });
const begin = id => ({ op: "begin", command_id: id, preview: { at: [2, 4] } });
const delta = (id, append) => ({ op: "delta", command_id: id, field: "text", append });
const receipt = (event, submission) => encode({ type: "input.accepted", delivery: "inference_transport",
  client_event_id: event, submission_id: submission });

test("byte limit, invalid UTF-8, syntax, typed rejection and unknown extension stay distinct", () => {
  const full = new Uint8Array(maximumBytes).fill(32);
  full.set(created({ id: "local-unit" }));
  assert.equal(decode(full).kind, "created");
  assert.equal(decode(new Uint8Array(maximumBytes + 1)).reason, "oversized");
  assert.equal(decode(new Uint8Array([0xff])).reason, "invalidJSON");
  assert.equal(decode(new Uint8Array([123])).reason, "invalidJSON");
  for (const value of [null, [], {}, { type: null }, { type: "session.created", id: "not-nested" },
      { type: "input.accepted", delivery: "unrecognized" }, { type: "session.closed", reason: "other" },
      { type: "computer.commands", updates: [], batch_seq: Number.MAX_SAFE_INTEGER + 1 },
      { type: "computer.commands", batch_seq: 1, updates: [{ op: "unexpected", command_id: "x" }] }])
    assert.equal(decode(encode(value)).reason, "invalidEvent");
  assert.deepEqual(decode(encode({ type: "unrecognized" })), { kind: "unsupported" });
});

test("startup compares the independent session, restored revision, history and window", () => {
  const history = { id: "history", number: 2, resume: true, retention_days: 3, remaining_items: 7, last_item_sequence: 4 };
  const session = { id: "alpha", state_revision: 6, window_index: 0, history };
  const expected = { id: "alpha", stateRevision: 6, history: { id: "history", number: 2, resume: true,
    retentionDays: 3, remainingItems: 7, lastItemSequence: 4 } };
  const check = changes => matchesAnswer(expected, decode(created({ ...session, ...changes })));
  assert.equal(check({}), true);
  for (const changes of [{ id: "other" }, { state_revision: 8 }, { history: undefined },
      { window_index: undefined }, { window_index: -1 }, { history: { ...history, resume: false } },
      { history: { ...history, last_item_sequence: 5 } }]) assert.equal(check(changes), false);
  assert.equal(matchesAnswer({ id: "alpha" }, decode(created(session))), false);
  assert.equal(decode(created({ ...session, history: {} })).reason, "invalidEvent");
});

// Feed only the isolated receiver. These are reducer observations, never
// published to a desktop or reported as a remote admission.
function capture(onView, unavailable, calculator) {
  const signals = [], output = [], faults = [];
  const r = new Receiver(event => { output.push(event); onView?.(event); },
    () => faults.push("failed"), unavailable, calculator);
  r.listen(async event => signals.push(event.kind));
  return { r, c: r.callbacks, signals, output, faults };
}

async function exerciseReceiver(unavailable, calculator) {
  const x = capture(undefined, unavailable, calculator);
  x.c.transportReady();
  x.c.answer({ id: "A" });
  x.c.message(created({ id: "A" }));
  await drain();
  assert.equal(x.r.phase, "ready");
  return x;
}

test("each startup prerequisite can arrive last, transport alone never releases readiness", async () => {
  for (const order of ["tam", "tma", "atm", "amt", "mta", "mat"]) {
    const { r, c, signals } = capture();
    const observations = { t: c.transportReady, a: () => c.answer({ id: "A" }), m: () => c.message(created({ id: "A" })) };
    for (const k of order.slice(0, 2)) observations[k]();
    await drain();
    assert.equal(r.phase, "starting");
    assert.throws(() => r.expect({ clientEventID: "e" }));
    observations[order[2]]();
    c.transportReady();
    await drain();
    assert.deepEqual(signals, ["transport-ready", "app-ready"]);
    c.message(created({ id: "A" }));
    await drain();
    assert.equal(r.reason, "duplicate-creation");
    assert.equal(signals.at(-1), "failed");
  }
});

test("invalid first event, mismatch, timeout, transport failure and early EOF fail closed", async () => {
  for (const [act, reason] of [
    [c => c.message(receipt("e")), "unexpected-startup-event"],
    [c => { c.answer({ id: "A" }); c.message(created({ id: "B" })); }, "creation-mismatch"],
    [c => c.startupTimeout(), "startup-timeout"], [c => c.transportFailed(), "transport"],
    [c => c.end(), "stream-ended"], [c => c.message(encode({ type: "error", error: { code: "test", message: "private" } })), "application-error"],
  ]) {
    const { r, c, signals, output } = capture();
    c.message(encode({ type: "unknown" }));
    act(c);
    await drain();
    assert.equal(r.reason, reason);
    assert.deepEqual(signals, ["failed"]);
    assert.deepEqual(output, [{ kind: "clear" }]);
  }
});

test("only matching pending input yields a receipt, no content or implicit completion", async () => {
  const { r, c, output } = await exerciseReceiver();
  const ticket = r.expect({ clientEventID: "e", submissionID: "s" });
  c.message(receipt("e", "s"));
  c.message(encode({ type: "computer.label.updated", label_id: "L", title: "status" }));
  c.message(encode({ type: "computer.safety.started" }));
  await drain();
  assert.deepEqual(output, [{ kind: "receipt", ticket }, { kind: "status" }]);
  c.message(receipt("e", "s"));
  await drain();
  assert.equal(r.reason, "unexpected-receipt");
  for (const wrong of [receipt("other", "s"), receipt("e"), receipt("e", "other")]) {
    const x = await exerciseReceiver();
    x.r.expect({ clientEventID: "e", submissionID: "s" });
    x.c.message(wrong);
    await drain();
    assert.equal(x.r.reason, "unexpected-receipt");
  }
});

test("an early receipt and content stay ordered behind successful write completion", async () => {
  const { r, c, output } = await exerciseReceiver();
  const id = { clientEventID: "task", submissionID: "task" };
  const ticket = r.beginWrite(id);
  assert.throws(() => r.beginWrite(id));
  c.message(receipt("task", "task"));
  c.message(batch(1, view("operation", "result")));
  await drain();
  assert.deepEqual(output, []);
  assert.throws(() => r.commitWrite(Symbol()));
  r.commitWrite(ticket);
  await drain();
  assert.deepEqual(output.map(e => e.kind), ["receipt", "content"]);
  assert.equal(output[0].ticket, ticket);
  assert.equal(output[1].attribution, "unverified");
  assert.throws(() => r.commitWrite(ticket));
  assert.throws(() => r.beginWrite(id));
});

test("failure or cancellation during a write discards a provisional receipt and later presentation", async () => {
  for (const terminal of ["transport", "service", "revoked", "overflow"]) {
    const { r, c, output } = await exerciseReceiver();
    const ticket = r.beginWrite({ clientEventID: "in-flight" });
    c.message(receipt("in-flight"));
    c.message(batch(1, view("x", "late")));
    await drain();
    if (terminal === "transport") c.transportFailed();
    if (terminal === "service") c.message(encode({ type: "session.closed", reason: "server_closed" }));
    if (terminal === "revoked") r.revoke();
    if (terminal === "overflow") for (let i = 0; i < 65; i++) c.message(receipt("in-flight"));
    await drain();
    assert.deepEqual(output, [{ kind: "clear" }]);
    assert.throws(() => r.commitWrite(ticket));
    assert.equal(r.serviceReason, terminal === "service" ? "server_closed" : undefined);
  }
});

test("a receipt for a different submission cannot be parked behind a write", async () => {
  const { r, c, output } = await exerciseReceiver();
  const ticket = r.beginWrite({ clientEventID: "id", submissionID: "id" });
  c.message(receipt("id", "other"));
  await drain();
  assert.equal(r.reason, "unexpected-receipt");
  assert.throws(() => r.commitWrite(ticket));
  assert.deepEqual(output, [{ kind: "clear" }]);
});

test("visual preview, replacement, operation completion and task finish stay distinct", async () => {
  const { c, output } = await exerciseReceiver();
  c.message(batch(1, begin("a"), delta("a", "one"), delta("a", " two")));
  c.message(batch(2, view("a", "plain <text>")));
  c.message(batch(3, { op: "ready", command_id: "t", command: { type: "computer.task.finish", task_id: 12 } }));
  await drain();
  assert.deepEqual(output, [
    { kind: "preview", id: "a", text: "one", attribution: "unverified" },
    { kind: "preview", id: "a", text: "one two", attribution: "unverified" },
    { kind: "retire", id: "a" }, { kind: "content", id: "a", text: "plain <text>", attribution: "unverified" },
    { kind: "task-finished", task: 12, attribution: "unverified" },
  ]);
});

test("non-display updates, typing and unknown controls never reach the output", async () => {
  const { c, output } = await exerciseReceiver();
  c.message(batch(1, { ...begin("k"), command_type: "computer.text" }, delta("k", "not an answer"),
    { op: "ready", command_id: "k", command: { type: "computer.text", text: "never" } },
    { op: "ready", command_id: "u", command: { type: "unclassified", text: "never" } }));
  await drain();
  assert.deepEqual(output, []);
});

test("terminal suppression still lets a late cancellation revoke a taken private button", async () => {
  for (const command_id of ["move", "click"]) {
    const gate = new CalculatorInput(), frame = { open: false, buttons: { launch: [0, 0, 18, 32] } };
    const { c, output } = await exerciseReceiver(undefined, gate);
    gate.publish(frame)(513);
    c.message(batch(1,
      { op: "ready", command_id: "move", input_video_capture_ntp_ms: 513,
        command: { type: "computer.move", x: { absolute: 5 }, y: { absolute: 9 } } },
      { op: "ready", command_id: "click", input_video_capture_ntp_ms: 513,
        command: { type: "computer.click", button: "left" } }));
    await drain();
    const lease = gate.lease(frame);
    assert.equal(lease.button, "launch");
    assert.equal(lease.signal.aborted, false);
    c.message(batch(2, { op: "cancelled", command_id }));
    await drain();
    assert.equal(lease.signal.aborted, true);
    assert.deepEqual(output, []);
  }
});

test("the passive decoder classifies control families without retaining their bodies", () => {
  const examples = [
    ["computer.press", "keyboard"], ["computer.hotkey", "keyboard"], ["computer.text", "keyboard"],
    ["computer.move", "pointer"], ["computer.drag", "pointer"], ["computer.inspect", "inspection"],
    ["computer.ink", "drawing"], ["computer.task.dismiss", "task"], ["computer.wait", "control"],
    ["unknown", "unrecognized"],
  ];
  for (const [type, reason] of examples) {
    const value = decode(batch(1, { op: "ready", command_id: "x",
      command: { type, text: "non-display marker", arguments: ["do not retain"] } }));
    assert.deepEqual(value.updates, [{ kind: "unavailable", id: "x", reason }]);
    assert.doesNotMatch(JSON.stringify(value), /non-display marker|do not retain/);
  }
});

test("a control operation cannot later present a reply under the same ID", async () => {
  const proof = new AttemptEvidence(1);
  const { c, output } = await exerciseReceiver(reason => proof.unavailable(reason));
  c.message(batch(1, { ...begin("reused"), command_type: "computer.text" }, delta("reused", "withheld")));
  c.message(batch(2, view("reused", "also withheld"), view("different", "visible")));
  c.message(batch(3, view("reused", "still withheld")));
  await drain();
  assert.deepEqual(output, [{ kind: "content", id: "different", text: "visible", attribution: "unverified" }]);
  assert.deepEqual(proof.snapshot().unavailable, ["keyboard"]);
  assert.equal(proof.snapshot().written, 0);
  assert.doesNotMatch(JSON.stringify(proof.snapshot()), /reused|withheld|different|visible/);
  assert.deepEqual(new AttemptEvidence(2).snapshot().unavailable, []);
});

test("only the completed streamed multiplication on the same picture can reach the isolated keypad", async () => {
  for (const scenario of ["streamed", "direct", "changed", "cancelled", "different", "expired", "repeat"]) {
    const gate = new CalculatorInput(), frame = { open: true, buttons: Object.fromEntries(
      [..."0123456789*="].map((key, i) => [key, [20*i, 0, 20*i+19, 18]])) };
    const { c, output } = await exerciseReceiver(undefined, gate);
    const stamp = 4_000_000_012_345;
    gate.publish(frame)(stamp);
    const start = { op: "begin", command_id: "a", input_video_capture_ntp_ms: scenario === "changed" ? stamp-1 : stamp,
      command_type: scenario === "different" ? "computer.press" : "computer.text" };
    const text = { op: "ready", command_id: "a", input_video_capture_ntp_ms: stamp,
      command: { type: "computer.text", text: "73*18" } };
    const enter = { ...text, command_id: "b", command: { type: "computer.press", key: "enter" } };
    let seq = 1;
    if (scenario !== "direct") {
      c.message(batch(seq++, start, delta("a", "73")));
      await drain();
      assert.equal(gate.lease(frame), undefined);
      if (scenario === "cancelled") c.message(batch(seq++, { op: "cancelled", command_id: "a" }));
      if (scenario === "expired") gate.publish({ ...frame })(stamp+1);
      if (scenario === "repeat") c.message(batch(seq++, start));
      c.message(batch(seq++, delta("a", "*"), delta("a", "18"), text, enter));
    } else c.message(batch(seq++, text, enter));
    c.message(batch(seq++, view("status", "display")));
    await drain();
    const lease = gate.lease(frame);
    if (["streamed", "direct"].includes(scenario)) assert.deepEqual(lease?.keypad, [..."73*18="]);
    else assert.equal(lease, undefined);
    assert.deepEqual(output.map(item => item.text), ["display"]);
  }
});

test("only a current terminal refusal contributes to unsupported ready observations", async () => {
  const start = id => ({ ...begin(id), command_type: "computer.text" });
  const denied = command_id => ({ op: "ready", command_id, command: { type: "computer.text", text: "discard" } });
  for (const stop of ["cancel", "interrupt", "mismatch", "duplicate-begin", "continue"]) {
    const proof = new AttemptEvidence(1), stages = [];
    const { c, output } = await exerciseReceiver((reason, stage) => {
      stages.push(stage);
      proof.unavailable(reason, stage);
    });
    c.message(batch(1, start("op-one"), delta("op-one", "discard")));
    await drain();
    assert.deepEqual(proof.snapshot().unsupportedReady, []);
    if (stop === "interrupt") c.interrupted();
    const extra = stop === "cancel" ? [{ op: "cancelled", command_id: "op-one" }] :
      stop === "mismatch" ? [view("op-one", "discard")] :
      stop === "duplicate-begin" ? [start("op-one")] : [];
    c.message(batch(2, ...extra, denied("op-one"), denied("op-one"), view("op-one", "discard")));
    c.message(batch(3, view("independent", "visible")));
    await drain();
    assert.deepEqual(stages, stop === "continue" ? ["begin", "ready"] : ["begin"]);
    const snapshot = proof.snapshot();
    assert.deepEqual(snapshot.unsupportedReady, stop === "continue" ? ["keyboard"] : []);
    assert.equal(snapshot.previewFailed || snapshot.contentFailed || snapshot.closeAcknowledged, false);
    assert.equal(snapshot.written, 0);
    assert.doesNotMatch(JSON.stringify(snapshot), /discard|op-one|independent|visible/);
    assert.deepEqual(output.filter(event => event.kind !== "clear").map(event => event.id), ["independent"]);
  }
});

test("a task marker cannot become a label, or a declared label become a task marker", async () => {
  const unavailable = [];
  const { c, output } = await exerciseReceiver(reason => unavailable.push(reason));
  c.message(batch(1, { ...begin("t"), command_type: "computer.task.finish" },
    view("t", "withheld"), begin("l"),
    { op: "ready", command_id: "l", command: { type: "computer.task.finish", task_id: 8 } }));
  await drain();
  assert.deepEqual(unavailable, ["inconsistent-kind", "inconsistent-kind"]);
  assert.deepEqual(output, [{ kind: "retire", id: "l" }]);
});

test("only in-image labels can become visual content, with no clipping or leaked coordinates", async () => {
  const unavailable = [];
  const { c, output } = await exerciseReceiver(reason => unavailable.push(reason));
  const at = (id, x, y) => {
    const update = view(id, id);
    update.command.at = [x, y];
    return update;
  };
  c.message(batch(1, at("origin", 0, 0), at("edge", 639, 359), at("left", -1, 0),
    at("right", 640, 4), at("top", 0, -1), at("bottom", 4, 360)));
  c.message(batch(2, { ...begin("oob"), preview: { at: [640, 360] } },
    delta("oob", "off-screen"), at("oob", 1, 1)));
  c.message(batch(3, begin("retyped"), delta("retyped", "preview")));
  c.message(batch(4, { op: "ready", command_id: "retyped", command: { type: "computer.move" } }));
  await drain();
  assert.deepEqual(output.map(x => [x.kind, x.id]),
    [["content", "origin"], ["content", "edge"], ["preview", "retyped"], ["retire", "retyped"]]);
  assert.deepEqual(unavailable, [...Array(5).fill("outside-image"), "pointer"]);
  assert.ok(output.every(x => !("at" in x)));
});

test("a malformed point or line break rejects the batch before presentation", async () => {
  for (const change of [{ at: [1] }, { at: [1,2,3] }, { at: [1.1, 2] }, { text: "a\nb" }, { text: 42 }]) {
    const { c, r, output } = await exerciseReceiver();
    const bad = view("x", "no");
    Object.assign(bad.command, change);
    c.message(batch(1, view("valid", "no partial output"), bad));
    await drain();
    assert.equal(r.reason, "invalidEvent");
    assert.deepEqual(output, [{ kind: "clear" }]);
  }
});

test("interrupt and cancellation retire previews without retiring the session", async () => {
  const { c, r, output } = await exerciseReceiver();
  c.message(batch(1, begin("x"), delta("x", "in progress")));
  await drain();
  c.interrupted();
  assert.equal(output.at(-1).kind, "clear");
  c.message(batch(2, view("x", "late"), begin("y"), { op: "cancelled", command_id: "y" }));
  c.message(batch(3, view("y", "late"), view("z", "current")));
  await drain();
  assert.deepEqual(output.filter(e => e.kind === "content").map(e => e.text), ["current"]);
  assert.equal(r.phase, "ready");
  c.message(batch(3));
  await drain();
  assert.equal(r.reason, "batch-order");
});

test("late cancellation withdraws only the matching current completion, exactly once", async () => {
  const { c, output } = await exerciseReceiver();
  const cancel = command_id => ({ op: "cancelled", command_id });
  c.message(batch(1, view("old", "old"), view("current", "new")));
  c.message(batch(2, cancel("old"), cancel("current"), cancel("current"), view("current", "late")));
  await drain();
  assert.deepEqual(output.map(row => [row.kind, row.id]), [
    ["content", "old"], ["content", "current"], ["retire", "current"],
  ]);
});

for (const cancel of ["cancelled", "interrupt"]) {
  test(cancel + " blocks every late terminal, repeated begin and delta, preserving a distinct operation", async () => {
    const { c, r, output } = await exerciseReceiver();
    c.message(batch(1, begin("old"), delta("old", "preview")));
    await drain();
    let seq = 2;
    if (cancel === "interrupt") c.interrupted();
    else c.message(batch(seq++, { op: "cancelled", command_id: "old" }));
    c.message(batch(seq++, view("old", "late one")));
    c.message(batch(seq++, view("old", "late two")));
    c.message(batch(seq++, begin("old"), delta("old", "late three"), view("old", "late four")));
    c.message(batch(seq++, view("new", "current")));
    c.message(batch(seq++, view("new", "duplicate")));
    await drain();
    assert.equal(r.phase, "ready");
    assert.deepEqual(output.map(e => e.text ?? e.kind), ["preview", cancel === "interrupt" ? "clear" : "retire", "current"]);
    assert.equal(output.at(-1).attribution, "unverified");
    r.revoke();
    const next = await exerciseReceiver();
    next.c.message(batch(1, view("old", "new owner")));
    await drain();
    assert.equal(next.output.at(-1).text, "new owner");
  });
}

test("receipt order cannot associate unsolicited content with a submission or allow receipt ID reuse", async () => {
  const { r, c, output } = await exerciseReceiver();
  c.message(batch(1, view("first", "unsolicited")));
  const ticket = r.expect({ clientEventID: "request", submissionID: "sub" });
  c.message(receipt("request", "sub"));
  c.message(batch(2, view("request", "even an identical string is not proof")));
  await drain();
  assert.throws(() => r.expect({ clientEventID: "request", submissionID: "another" }));
  assert.deepEqual(output.map(e => e.attribution ?? e.ticket), ["unverified", ticket, "unverified"]);
  assert.equal(output.filter(e => e.ticket).length, 1);
});

test("a reentrant interruption during preview retirement prevents the following content", async () => {
  const { c, output } = capture(e => { if (e.kind === "retire") c.interrupted(); });
  c.transportReady();
  c.answer({ id: "A" });
  c.message(created({ id: "A" }));
  c.message(batch(1, begin("x"), view("x", "stale"), view("y", "queued before interrupt")));
  await drain();
  assert.deepEqual(output.map(e => e.kind), ["retire", "clear"]);
});

test("terminal ID history is bounded by count and storage, with no early eviction", async () => {
  for (const size of [5, 30000]) {
    const { r, c, output } = await exerciseReceiver();
    const group = size === 5 ? 128 : 1;
    for (let n = 0; n <= 4096 && r.phase === "ready"; n += group) {
      const updates = Array.from({ length: group }, (_, k) => ({
        op: "ready", command_id: String(n + k).padStart(size, "x"),
      }));
      c.message(batch(1 + n / group, ...updates));
      await drain();
    }
    assert.equal(r.reason, "operation-limit");
    assert.deepEqual(output, [{ kind: "clear" }]);
  }
});

test("only the two verified error combinations defer after readiness and survive until EOF or close", async () => {
  const issue = (code, type = "service_unavailable_error") =>
    encode({ type: "error", error: { code, type, message: "diagnostic never presented" } });
  for (const code of ["internal_error", "model_busy"]) {
    const early = capture();
    early.c.message(issue(code));
    await drain();
    assert.equal(early.r.reason, "application-error");
    for (const eof of [true, false]) {
      const { c, r, output } = await exerciseReceiver();
      c.message(issue(code));
      await drain();
      assert.equal(r.phase, "ready");
      if (eof) c.end();
      else c.message(encode({ type: "session.closed", reason: "server_closed" }));
      await drain();
      assert.equal(r.reason, "deferred-error");
      assert.deepEqual(output, [{ kind: "clear" }]);
    }
  }
  for (const input of [issue("another"), issue("model_busy", "other")]) {
    const { c, r } = await exerciseReceiver();
    c.message(input);
    await drain();
    assert.equal(r.reason, "application-error");
  }
});

test("terminal events revoke once and stale callbacks cannot escape", async () => {
  for (const reason of ["expired", "client_closed", "server_closed", "protocol_error"]) {
    const { c, r, signals, output } = await exerciseReceiver();
    c.message(encode({ type: "session.closed", reason }));
    c.message(batch(1, view("late", "late")));
    c.transportFailed();
    await drain();
    r.revoke();
    assert.deepEqual(output, [{ kind: "clear" }]);
    assert.equal(signals.at(-1), reason === "protocol_error" ? "failed" : "closed");
    assert.equal(r.reason, reason);
  }
});

test("a blocked readiness callback cannot let revoked content or an overflowing queue through", async () => {
  for (const abort of [true, false]) {
    const output = [], grant = Promise.withResolvers();
    const r = new Receiver(e => output.push(e), assert.fail);
    r.listen(() => grant.promise);
    r.callbacks.transportReady();
    for (let i = 0; i < 70; i++) r.callbacks.message(batch(i + 1, view("late", "late")));
    if (abort) r.revoke();
    grant.resolve();
    await drain();
    assert.equal(r.phase, abort ? "retired" : "failed");
    assert.deepEqual(output, [{ kind: "clear" }]);
  }
});

test("channel listener preserves callback order and drops delayed reads on revocation", async () => {
  // An inert DOM event target exercises only message copying and detachment.
  const target = new EventTarget(), scope = new AbortController(), result = [];
  target.readyState = "connecting";
  observeChannel(target, {
    message: bytes => result.push(new TextDecoder().decode(bytes)),
    transportFailed: () => result.push("failed"),
    transportReady: () => result.push("transport"),
  }, scope.signal);
  const send = data => target.dispatchEvent(new MessageEvent("message", { data }));
  send(new Blob(["first"]));
  const bytes = new Uint8Array([65]);
  send(bytes.buffer);
  bytes.fill(66);
  send("third");
  await drain();
  assert.deepEqual(result, ["first", "A", "third"]);
  send(new Blob(["late"]));
  scope.abort();
  send("later");
  await drain();
  assert.equal(result.length, 3);
});

test("LocalDesktop cannot create or submit a session without a trusted owner", async () => {
  const desktop = new LocalDesktop({
    initialize: async () => {}, settingsReady: () => true,
    prepare: preparePeer(undefined, assert.fail), shutdown: async () => {},
  });
  await desktop.open();
  desktop.edit("offline");
  await assert.rejects(desktop.submit(), /session owner unavailable/);
  assert.equal(desktop.state.session, "closed");
  await desktop.shutdown();
});

test("a pending admission cannot strand the composer or publish into its explicit retry",
  { timeout: 2000 }, async () => {
    const attempts = [], held = [];
    const client = new LinuxSignallingClient({
      revoked: new AbortController().signal,
      request(_, signal) {
        const pending = Promise.withResolvers();
        held.push({ pending, signal });
        return pending.promise;
      },
    }, { media: { direction: "sendonly", audioPT: 111, videoPT: 96 }, startupMs: 1000 });
    const events = [];
    const prepare = preparePeer({
      async reserve() {
        // The local lifecycle waits on a never-completing operation only.
        // No channel, service response or successful session is supplied.
        const attempt = { released: Promise.withResolvers() };
        attempts.push(attempt);
        return {
          subscribe(callbacks, signal) { Object.assign(attempt, { callbacks, signal }); },
          controller: {
            async open() {
              attempt.work = client.exchange({ type: "offer", sdp: "offline-rejection-only" }, attempt.signal)
                .then(assert.fail, error => { assert.match(error.message, /retired/); });
            },
            interruptOutput() {},
            stopCompanion: () => attempt.work,
            async shutdown() { attempt.released.resolve(); },
          },
          submit: assert.fail,
        };
      },
    }, event => events.push(event.kind));
    const desktop = new LocalDesktop({ settingsReady: () => true, initialize: async () => {}, prepare, shutdown: async () => {} });
    await desktop.open();
    desktop.edit("local-only");
    assert.equal(await desktop.submit(), "pending");
    attempts[0].callbacks.startupTimeout();
    await attempts[0].released.promise;
    await drain();
    assert.equal(held[0].signal.aborted, true);
    assert.equal(desktop.state.session, "closed");
    assert.equal(desktop.state.preparation, "idle");
    assert.equal(attempts.length, 1);
    assert.equal(await desktop.submit(), "pending");
    assert.equal(attempts.length, 2);
    assert.equal(held.length, 2);
    let inspected = false;
    held[0].pending.resolve({ get status() { inspected = true; }, get body() { inspected = true; } });
    attempts[0].callbacks.transportReady();
    attempts[0].callbacks.transportFailed();
    await drain();
    assert.equal(inspected, false);
    assert.equal(desktop.state.session, "starting");
    assert.equal(held[1].signal.aborted, false);
    assert.deepEqual(events, ["clear"]);
    await desktop.shutdown();
    assert.equal(held[1].signal.aborted, true);
    held[1].pending.reject(Error("late failure"));
    await drain();
    assert.deepEqual(events, ["clear", "clear"]);
  });

test("passive text uses the visible operation only and clears on terminal shutdown", async () => {
  const surface = { textContent: "" };
  const { c, r } = capture(passiveText(surface));
  c.transportReady();
  c.answer({ id: "A" });
  c.message(created({ id: "A" }));
  c.message(batch(1, begin("x"), delta("x", "first"), view("other", "<literal>")));
  c.message(batch(2, { op: "cancelled", command_id: "x" }));
  c.message(encode({ type: "computer.label.updated", label_id: "status", title: "not an answer" }));
  await drain();
  assert.equal(surface.textContent, "<literal>");
  r.revoke();
  assert.equal(surface.textContent, "");
});

test("a failing presenter cannot strand the controller or publish late output", async () => {
  const { c, faults, r, output } = capture(() => { throw Error("surface lost"); });
  c.transportReady();
  c.answer({ id: "A" });
  c.message(created({ id: "A" }));
  c.message(batch(1, view("first", "unavailable")));
  await drain();
  assert.equal(r.phase, "retired");
  assert.deepEqual(faults, ["failed"]);
  c.message(batch(2, view("second", "late")));
  assert.deepEqual(output.map(v => v.kind), ["content", "clear"]);
});

test("actual failed preview and completed writes retire separately without a positive result", async () => {
  for (const kind of ["preview", "content"]) {
    const proof = new AttemptEvidence(1);
    const present = passiveText({ set textContent(value) { if (value) throw Error("view lost"); } });
    const receiver = new Receiver(present, failed => proof.presentationFailed(failed));
    receiver.listen(async () => {});
    const c = receiver.callbacks;
    c.transportReady();
    c.answer({ id: "A" });
    c.message(created({ id: "A" }));
    await drain();
    c.message(batch(1, begin("private"), kind === "preview" ? delta("private", "literal") : view("private", "literal")));
    await drain();
    assert.equal(receiver.phase, "retired");
    c.message(batch(2, view("late", "literal")));
    const result = proof.snapshot();
    assert.equal(result.previewFailed, kind === "preview");
    assert.equal(result.contentFailed, kind === "content");
    assert.deepEqual(result.unsupportedReady, []);
    assert.equal(result.written, 0);
    assert.equal(result.closeAcknowledged, false);
    assert.doesNotMatch(JSON.stringify(result), /private|literal|view lost/);
  }
});

test("an unused or late reservation is disposed even when no connection opened", async () => {
  for (const late of [true, false]) {
    const wait = Promise.withResolvers(), calls = [];
    const scope = new AbortController();
    const preparing = preparePeer({ reserve: () => wait.promise }, () => {})(scope.signal);
    if (late) scope.abort();
    wait.resolve({ controller: { shutdown: async () => calls.push("released") } });
    if (late) await assert.rejects(preparing, { name: "AbortError" });
    else {
      const peer = await preparing;
      await Promise.all([peer.controller.shutdown(), peer.controller.shutdown()]);
    }
    assert.deepEqual(calls, ["released"]);
  }
});

test("LocalDesktop subscribes before open, keeps draft pending, mutes and releases on failure", async () => {
  const calls = [];
  let callbacks, signal;
  const prepare = preparePeer({
    async reserve() {
      return {
        subscribe(events, scope) { callbacks = events; signal = scope; calls.push("attach"); },
        controller: {
          async open() { calls.push("open"); callbacks.transportReady(); },
          interruptOutput() { calls.push("mute"); },
          async stopCompanion() { calls.push("stop"); },
          async shutdown() { calls.push("release"); },
        },
        submit: assert.fail,
      };
    },
  }, () => {});
  const desktop = new LocalDesktop({ settingsReady: () => true, initialize: async () => {}, prepare, shutdown: async () => {} });
  await desktop.open();
  desktop.edit("pending");
  assert.equal(await desktop.submit(), "pending");
  await drain();
  assert.equal(desktop.state.session, "transport-ready");
  callbacks.startupTimeout();
  await drain();
  assert.equal(signal.aborted, true);
  assert.equal(desktop.state.session, "closed");
  callbacks.message(created({ id: "stale" }));
  await desktop.shutdown();
  assert.deepEqual(calls, ["attach", "open", "mute", "stop", "release"]);
});

test("stage only the exact sibling editor, with an ordinary peer when the module is absent", async t => {
  const root = await mkdtemp(join(tmpdir(), "skydive-editor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = () => mkdtemp(join(root, "stage-"));
  const editor = dir => join(dir, "guest-surface.py");
  const bytes = await readFile(new URL("../guest-surface.py", import.meta.url));
  const direct = await fixture();
  await stageConnection(direct);
  await assert.rejects(readFile(join(direct, "connection/verify-producer.py")), { code: "ENOENT" });
  await assert.rejects(readFile(join(direct, "connection/check-producer.py")), { code: "ENOENT" });
  assert.doesNotMatch(await readFile(join(direct, "connection/linux-rtc.py"), "utf8"),
    /verify-producer|\/reference\/Skydive/);
  assert.ok(bytes.equals(await readFile(editor(direct))));
  const same = await fixture();
  await writeFile(editor(same), bytes);
  await stageConnection(same);
  const wrong = await fixture();
  await writeFile(editor(wrong), "incompatible");
  await assert.rejects(stageConnection(wrong), /Mismatched surface/);
  assert.equal(await readFile(editor(wrong), "utf8"), "incompatible");
  const linked = await fixture();
  await symlink(editor(same), editor(linked));
  await assert.rejects(stageConnection(linked), /Mismatched surface/);

  const src = join(root, "connection");
  await mkdir(src);
  for (const file of await readdir(new URL(".", import.meta.url))) {
    if (file.endsWith(".mts") || ["stage.mjs", "native-peer.mjs", "challenge.py", "linux-rtc.py"].includes(file))
      await copyFile(new URL("./" + file, import.meta.url), join(src, file));
  }
  const portable = await import(pathToFileURL(join(src, "stage.mjs")).href);
  const ordinary = await fixture();
  await portable.stageConnection(ordinary);
  await assert.rejects(readFile(editor(ordinary)), { code: "ENOENT" });
  const mod = await import(pathToFileURL(join(ordinary, "connection/session.mjs")).href);
  assert.equal(typeof mod.LinuxSessionOwner, "function");
  const unverified = await fixture();
  await writeFile(editor(unverified), bytes);
  await assert.rejects(portable.stageConnection(unverified), /Unverified surface/);
});

test("the software field translates only its bounded single-key vocabulary", () => {
  const expected = { left: "ArrowLeft", right: "ArrowRight", home: "Home", end: "End", esc: "Escape",
    escape: "Escape", backspace: "Backspace", delete: "Delete" };
  for (const [name, key] of Object.entries(expected)) {
    assert.equal(editorKey(name), key);
    assert.equal(editorKey(name.toUpperCase()), key);
    assert.equal(editorKey(key), key);
  }
  for (const value of ["", "Left ", "left\n", "escape\0", "Enter", "L", "Help", "up", "return", "space",
      "Ctrl+Left", "f0", "f21", "toString", "__proto__", null, {}, ["left"], 1, { name: "left" }])
    assert.equal(editorKey(value), undefined);
  for (let n = 1; n <= 20; n++) assert.equal(editorKey("f" + n), undefined);
});

test("the disposable host can load converted modules and a bad frame cannot release a draft", async t => {
  const dir = await mkdtemp(join(tmpdir(), "skydive-connection-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await stageConnection(dir);
  await assert.rejects(stageConnection(dir), { code: "EEXIST" });
  const mod = await import(pathToFileURL(join(dir, "connection/session.mjs")).href);
  const target = new EventTarget();
  target.readyState = "open";
  const output = { textContent: "" }, calls = [];
  const desktop = new LocalDesktop({
    settingsReady: () => true,
    initialize: async () => {},
    prepare: mod.preparePeer({ reserve: async () => ({
      subscribe(c) { c.applicationChannel(target); },
      controller: {
        async open() { calls.push("open"); },
        interruptOutput() { calls.push("mute"); },
        async stopCompanion() { calls.push("stop"); },
        async shutdown() { calls.push("release"); },
      },
      submit: assert.fail,
    }) }, mod.passiveText(output)),
    shutdown: async () => {},
  });
  await desktop.open();
  desktop.edit("unit");
  assert.equal(await desktop.submit(), "pending");
  assert.equal(desktop.state.session, "transport-ready");
  target.dispatchEvent(new MessageEvent("message", { data: new Uint8Array([255]).buffer }));
  await drain();
  assert.equal(desktop.state.session, "closed");
  await desktop.shutdown();
  assert.deepEqual(calls, ["open", "mute", "stop", "release"]);
  assert.equal(output.textContent, "");
});

test("opening failure closes once and a failed shutdown reaches the caller", async () => {
  let releases = 0;
  const prepare = preparePeer({ reserve: async () => ({
    subscribe() {},
    controller: {
      async open() { throw Error("transport not started"); },
      interruptOutput() {},
      async shutdown() { releases++; throw Error("native cleanup failed"); },
    },
  }) }, () => {});
  const peer = await prepare(new AbortController().signal);
  await assert.rejects(peer.controller.open(), /native cleanup failed/);
  await assert.rejects(peer.controller.shutdown(), /native cleanup failed/);
  assert.equal(releases, 1);
});

test("shutdown during a pending open revokes callbacks synchronously before draining", async () => {
  const gate = Promise.withResolvers(), opening = Promise.withResolvers();
  const calls = [];
  let events, lifetime;
  const desktop = new LocalDesktop({
    settingsReady: () => true, initialize: async () => {}, shutdown: async () => {},
    prepare: preparePeer({ reserve: async () => ({
      subscribe(c, signal) { events = c; lifetime = signal; },
      controller: {
        async open() { opening.resolve(); await gate.promise; },
        interruptOutput() { calls.push("mute"); },
        async stopCompanion() { calls.push("stop"); },
        async shutdown() { calls.push("release"); },
      },
    }) }, event => calls.push(event.kind)),
  });
  await desktop.open();
  const ready = desktop.connect();
  await opening.promise;
  const stopped = desktop.shutdown();
  assert.equal(lifetime.aborted, true);
  events.transportReady();
  events.message(batch(1, view("late", "late")));
  assert.deepEqual(calls, ["clear", "mute"]);
  gate.resolve();
  await assert.rejects(ready);
  await stopped;
  assert.deepEqual(calls, ["clear", "mute", "stop", "release"]);
});

test("cancelling a pending open reports the real cleanup outcome separately", async () => {
  for (const failure of [false, true]) {
    const opening = Promise.withResolvers(), calls = [];
    let signal;
    const prepare = preparePeer({ reserve: async () => ({
      subscribe(_, lifetime) { signal = lifetime; },
      controller: {
        open() {
          opening.resolve();
          return new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("retired"))));
        },
        interruptOutput() { calls.push("interrupt"); },
        stopCompanion: assert.fail,
        async shutdown() {
          calls.push("release");
          if (failure) throw Error("unconfirmed cleanup");
        },
      },
    }) }, () => {});
    const d = new LocalDesktop({ prepare, settingsReady: () => true, initialize: async () => {},
      shutdown: async () => calls.push("desktop release") });
    await d.open();
    const connect = d.connect();
    await opening.promise;
    const [opened, closed] = await Promise.allSettled([connect, d.shutdown()]);
    assert.equal(opened.status, "rejected");
    assert.equal(closed.status, failure ? "rejected" : "fulfilled");
    if (failure) assert.match(closed.reason.message, /unconfirmed cleanup/);
    assert.deepEqual(calls, ["interrupt", "release", "desktop release"]);
  }
});

test("the desktop dispatches completed commands on confirmed frames and routes replies to the overlay", async () => {
  const gate = new CalculatorInput(), {c,output} = await exerciseReceiver(undefined, gate);
  const ended = new AbortController(), actions = [], logged = [];
  gate.guest.bind({kind:"guest", signal:ended.signal, trace:(action, meta)=>logged.push([action,meta]),
    apply:async cmd=>{actions.push(cmd);return cmd.type==="computer.label" ? "displayed" : "submitted";}},()=>!ended.signal.aborted);
  const stamp = 4000000000123;
  const ready = (command_id,command) => ({op:"ready",command_id,command,input_video_capture_ntp_ms:stamp});
  const text = {type:"computer.text",text:"Example 0.5"};
  const press = {type:"computer.press",key:"enter"};
  const click = {type:"computer.click",button:"left"};
  const move = {type:"computer.move",x:{absolute:319},y:{absolute:212}};
  c.message(batch(1, ready("before",click)));
  await drain();
  assert.equal(gate.guest.captured(stamp),true);
  c.message(batch(2,{op:"begin",command_id:"type",command_type:"computer.text"},delta("type","Example")));
  await drain();
  assert.deepEqual(actions,[]);
  c.message(batch(3,ready("type",text),ready("enter",press),ready("m",move),ready("c",click)));
  c.message(batch(4,ready("c",click),view("response","OK")));
  await drain();
  assert.deepEqual(actions,[text,press,move,click,view("status","OK").command]);
  assert.equal(logged.filter(([s])=>s==="label-shown").length,1);
  assert.deepEqual(output.map(x=>x.text),["OK"]);
  assert.doesNotMatch(JSON.stringify(logged),/Example/);
  assert.equal(logged.filter(([s])=>s==="submitted").length,4);
  ended.abort();
  c.message(batch(5,ready("late",click)));
  await drain();
  assert.equal(actions.length,5);
});

test("cancellation and a replaced capture grant disarm queued desktop work", async () => {
  const gate = new CalculatorInput(), {c} = await exerciseReceiver(undefined, gate);
  const ended = new AbortController(), sent = [];
  gate.guest.bind({kind:"guest",signal:ended.signal,trace:()=>{},
    apply:async cmd=>{sent.push(cmd);return "submitted";}},()=>!ended.signal.aborted);
  gate.guest.captured(42);
  const click = command_id=>({op:"ready",command_id,input_video_capture_ntp_ms:42,
    command:{type:"computer.click",button:"left"}});
  c.message(batch(1,click("a"),{op:"cancelled",command_id:"a"}));
  await drain();
  assert.deepEqual(sent,[]);
  c.message(batch(2,click("b")));
  ended.abort();
  await drain();
  assert.deepEqual(sent,[]);
});

test("unknown desktop operations are recorded by field shape with no payload and never executed", async () => {
  const gate = new CalculatorInput(), {c} = await exerciseReceiver(undefined, gate);
  const events = [], ended = new AbortController();
  gate.guest.bind({kind:"guest", signal:ended.signal, trace:(stage,meta)=>events.push({stage,...meta}),
    apply:assert.fail},()=>!ended.signal.aborted);
  gate.guest.captured(78);
  c.message(batch(1,{op:"ready",command_id:"test",input_video_capture_ntp_ms:78,
    command:{type:"computer.future_action",argument:"private string",position:[40,12]}}));
  c.message(encode({type:"future.unknown",argument:"unknown payload"}));
  await drain();
  const row = events.find(e=>e.stage === "unsupported");
  assert.equal(row.type,"computer.future_action");
  assert.deepEqual(row.fields,["argument=string","position=array","type=string"]);
  assert.ok(events.some(e=>e.stage==="unsupported-event" && e.type==="future.unknown"));
  assert.doesNotMatch(JSON.stringify(events), /private string|unknown payload/);
});

test("one outcome per final desktop command, independent of speech and later pictures", async () => {
  const {encodeDesktopResult}=await import("./outgoing.mts");
  const mabel=(await import("../mabel.cjs")).default;
  const gate=new CalculatorInput(), {c}=await exerciseReceiver(undefined,gate);
  const ended=new AbortController(), applied=[], writes=[], speech=[], attempts=[];
  const delivery=Promise.withResolvers(), voice=Promise.withResolvers();
  const display={kind:"guest",nativeDesktop:true,signal:ended.signal,trace:(stage,data)=>attempts.push([stage,data]),
    async apply(command){
      applied.push(command.type);
      if(command.type==="computer.label")return mabel.apply(command, async visual=>{
        assert.equal(visual.text,"A private reply");return "displayed";
      },text=>{speech.push(text);return voice.promise},ended.signal);
      if(command.type==="computer.clear")return "cleared";
      if(command.type==="computer.click")return delivery.promise;
      return command.type==="computer.drag"?"rejected":"submitted";
    }};
  gate.guest.bind(display,()=>!ended.signal.aborted,async(id,status,current)=>{
    assert(current());
    writes.push(JSON.parse(encodeDesktopResult(id,status,123456789123n)));
  });
  gate.guest.captured(41);
  const ready=(command_id,command,stamp=41)=>({op:"ready",command_id,command,input_video_capture_ntp_ms:stamp});
  const click={type:"computer.click",button:"left"};
  c.message(batch(1,begin("preview"),delta("preview","never spoken"),
    {op:"begin",command_type:"computer.text",command_id:"type"},delta("type","partial")));
  await drain();
  assert.equal(writes.length,0);
  c.message(batch(2,ready("click",click), ready("type",{type:"computer.text",text:"secret input"}),
    ready("rejected",{type:"computer.drag"}), ready("expired",click,42),
    view("label","<fast>A private reply</fast>"),ready("clear",{type:"computer.clear"}),
    ready("click",click),ready("cancelled",click),{op:"cancelled",command_id:"cancelled"}));
  await drain();
  assert.deepEqual(applied,["computer.click"]);
  assert.equal(writes.length,0);
  delivery.resolve("submitted");
  await drain();
  assert.deepEqual(applied,["computer.click","computer.text","computer.drag","computer.label","computer.clear"]);
  assert.deepEqual(speech,["<fast>A private reply</fast>"]);
  assert.deepEqual(writes.map(x=>x.results),[
    [{command_id:"click",status:"succeeded",timestamp:123.456789}],
    [{command_id:"type",status:"succeeded",timestamp:123.456789}],
    [{command_id:"rejected",status:"failed",code:"execution_failed"}],
    [{command_id:"expired",status:"skipped",code:"stale_context"}],
    [{command_id:"label",status:"succeeded",timestamp:123.456789}],
    [{command_id:"clear",status:"succeeded",timestamp:123.456789}],
  ]);
  assert(writes.every(x=>x.type==="computer.command.results" && /^[A-F0-9-]{36}$/.test(x.event_id)));
  assert.equal(new Set(writes.map(x=>x.event_id)).size,6);
  assert.doesNotMatch(JSON.stringify(writes),/secret input|private reply|partial/);
  assert.equal(attempts.filter(([s])=>s==="result-sent").length,6);
  voice.resolve();
  ended.abort();
  c.message(batch(3,ready("late",click)));
  await drain();
  assert.equal(writes.length,6);
});

test("sustained desktop work reports 256 results with duplicate suppression", async()=>{
  const {encodeDesktopResult}=await import("./outgoing.mts");
  const gate=new CalculatorInput(), {c}=await exerciseReceiver(undefined,gate);
  const writes=[],owner=new AbortController();
  let count=0;
  gate.guest.bind({kind:"guest",signal:owner.signal,trace:()=>{},
    apply:async()=>{count++;return "submitted"}},()=>true,async(id,status)=>{
    writes.push(encodeDesktopResult(id,status,BigInt(count)*1000000n));
  });
  gate.guest.captured(99);
  for(let i=0;i<256;i++){
    const item={op:"ready",command_id:"cmd"+i,input_video_capture_ntp_ms:99,
      command:{type:"computer.press",key:"a"}};
    c.message(batch(i+1,item,item));
    await drain();
  }
  assert.equal(count,256);assert.equal(writes.length,256);
  for(const [i,frame] of writes.entries()){
    const [result]=JSON.parse(frame).results;
    assert.equal(result.command_id,"cmd"+i);
    assert.equal(result.status,"succeeded");
  }
  owner.abort();
});

test("revocation while delivery is pending suppresses late outcomes",async()=>{
  const gate=new CalculatorInput(), {c}=await exerciseReceiver(undefined,gate);
  const ended=new AbortController(),pending=Promise.withResolvers(),writes=[];
  let applied=0;
  gate.guest.bind({kind:"guest",signal:ended.signal,trace:()=>{},
    apply:()=>{applied++;return pending.promise}},()=>true,async (...args)=>{writes.push(args)});
  c.message(batch(1,view("first","a"),view("second","b")));
  await drain();
  assert.equal(applied,1);ended.abort(); pending.resolve("displayed");
  await drain();assert.equal(applied,1);assert.equal(writes.length,0);
});
