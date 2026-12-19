// No service, account, authentication response or media peer. These exercise
// the local encoder, typed bootstrap validation and the stop drain only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AttemptEvidence, checkTypedInput, closeWaitMs, encodeClose, encodeInput, maximumDraftBytes, prepareInitialMessages, ReplyObservation,
  maximumContextBytes, maximumStartupBytes, prepareDesktopStartup, prepareOrdinaryOffer, writeDeferredInputs,
  scheduleStartupTiming,
} from "./outgoing.mts";
import { CloseDrain } from "./close.mts";
import { LinuxSignallingClient } from "./admission.mts";

const scope = () => new AbortController();
const event = value => new TextEncoder().encode(JSON.stringify(value));
const instruction = "Read the four screen digits and four spoken digits. Reply with screen first, speech second.";
const uuid = /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/;

test("native startup report uses measured intervals and an independent NTP observation once", t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const frames = [];
  scheduleStartupTiming(10, 55.25, 66, 1_700_000_000_123, () => true, async text => frames.push(JSON.parse(text)));
  t.mock.timers.tick(999);
  assert.equal(frames.length, 0);
  t.mock.timers.tick(1);
  assert.equal(frames.length, 1);
  assert.match(frames[0].event_id, uuid);
  assert.deepEqual(frames[0], {type:"telemetry.report", event_id:frames[0].event_id, records:[{
    type:"startup", observed_at_ntp_ms:3_908_988_800_123,
    data:{offer_to_data_channel_open_ms:45, data_channel_open_to_session_created_ms:11},
  }]});
  t.mock.timers.tick(60000);
  assert.equal(frames.length, 1);
});

test("reversed, expired, revoked or cancelled timings never reach a writer", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const frames = [];
  const send = async frame => frames.push(frame);
  for (const stamps of [[NaN,1,3,5], [0,2,1,5], [2,1,3,5], [0,1,1200002,5], [0,1,2,0]]) {
    assert.equal(scheduleStartupTiming(...stamps, () => true, send), undefined);
  }
  let current = true;
  scheduleStartupTiming(1,2,3,4,() => current,send);
  clearTimeout(scheduleStartupTiming(1,2,3,4,() => true,send));
  current = false;
  t.mock.timers.tick(2000);
  assert.deepEqual(frames, []);
});

test("plain input preserves text, generates a fresh opaque event ID and omits a missing submission", () => {
  const signal = scope().signal;
  const text = instruction + "\nÉire “test” <literal>";
  const a = encodeInput(text, signal), b = encodeInput(text, signal);
  const frame = JSON.parse(a.frame);
  assert.match(frame.event_id, uuid);
  assert.notEqual(frame.event_id, JSON.parse(b.frame).event_id);
  assert.deepEqual(frame, { text, source: "typed", type: "input.text.append", event_id: a.receipt.clientEventID });
  assert.equal(a.receipt.submissionID, undefined);
  assert.ok(Object.isFrozen(a.receipt));
  assert.doesNotThrow(() => checkTypedInput(a, text));
});

test("a supplied submission ID is reused by the event and the pending receipt", () => {
  const value = encodeInput(instruction, scope().signal, "unit-task");
  const frame = JSON.parse(value.frame);
  assert.equal(frame.submission_id, frame.event_id);
  assert.equal(frame.event_id, "unit-task");
  assert.deepEqual(value.receipt, { clientEventID: "unit-task", submissionID: "unit-task" });
  assert.doesNotThrow(() => checkTypedInput(value, instruction));
  for (const change of [{ type: "other" }, { event_id: "other" }, { submission_id: "other" },
      { source: "other" }, { text: "other" }, { extra: true }])
    assert.throws(() => checkTypedInput({ ...value, frame: JSON.stringify({ ...frame, ...change }) }, instruction));
});

test("UTF-8 draft length, JSON escaping, emptiness, invalid Unicode and cancellation", () => {
  const signal = scope().signal;
  for (const text of ["a".repeat(8192), "é".repeat(4096), "🌳".repeat(2048), '"'.repeat(8192)]) {
    assert.equal(new TextEncoder().encode(text).length, maximumDraftBytes);
    assert.equal(JSON.parse(encodeInput(text, signal).frame).text, text);
    assert.throws(() => encodeInput(text + "a", signal), /8192/);
  }
  for (const text of ["", " ", "\ud800", "\udfff"]) assert.throws(() => encodeInput(text, signal));
  assert.throws(() => encodeInput(instruction, signal, ""));
  assert.throws(() => encodeInput(instruction, AbortSignal.abort()), { name: "AbortError" });
  assert.throws(() => encodeInput(instruction, signal, "x".repeat(65536)), /too large/);
});

test("fresh and task startup data are distinct from a post-ready input frame", () => {
  assert.deepEqual(prepareInitialMessages(), []);
  assert.deepEqual(prepareInitialMessages({ messages: [] }, 2), []);
  const values = [instruction];
  const result = prepareInitialMessages({ messages: values, submissionID: "initial" }, 2);
  values.length = 0;
  assert.deepEqual(result, [{ type: "message", role: "user", submission_id: "initial",
    content: [{ type: "input_text", text: instruction }] }]);
  assert.equal(Object.isFrozen(result[0].content[0]), true);
  assert.equal(Object.hasOwn(prepareInitialMessages({ messages: [instruction] })[0], "submission_id"), false);
  assert.throws(() => prepareInitialMessages({ messages: [instruction], submissionID: "x" }));
  assert.throws(() => prepareInitialMessages({ messages: ["a", "b"], submissionID: "x" }, 0));
  assert.throws(() => prepareInitialMessages({ messages: [instruction] }, 3));
  assert.throws(() => prepareInitialMessages({ messages: ["a".repeat(8193)] }));
  assert.throws(() => prepareInitialMessages({ messages: Array(1024).fill("z".repeat(8192)) }), /budget/);
});

test("local desktop opens with generated pixel geometry, no identity or personal context", () => {
  const prepared = prepareDesktopStartup();
  assert.deepEqual(prepared, {
    context: { width: 640, height: 360, description: "Screen: 640 x 360. Coordinates are pixels in the image.",
      reserving: false, deferInitial: false, reasoningEffort: "xhigh" },
    initial: [], afterReady: [],
  });
  assert.ok(Object.isFrozen(prepared) && Object.values(prepared).every(Object.isFrozen));
  assert.equal(maximumContextBytes, 32768);
});

test("ordinary preparation accepts only an intact startup projection and a caller-owned offer", () => {
  const signal = scope().signal;
  const source = { type: "offer", sdp: "local-only", get target() { assert.fail("unexpected target"); } };
  const first = prepareDesktopStartup({ messages: ["test"] });
  const second = prepareDesktopStartup({ messages: ["other"] });
  const prepared = prepareOrdinaryOffer(source, signal, first.initial, first.context);
  assert.deepEqual(Object.keys(prepared).sort(), ["applicationPart", "context", "initial", "offer"]);
  assert.ok(Object.isFrozen(prepared) && Object.isFrozen(prepared.offer));
  source.sdp = "changed";
  assert.equal(prepared.offer.sdp, "local-only");
  assert.doesNotMatch(prepared.applicationPart, /local-only|target|platform|shortcut|keyboard|clock/);
  assert.deepEqual(JSON.parse(prepared.applicationPart).input, first.initial);
  assert.throws(() => prepareOrdinaryOffer(source, signal, second.initial, first.context), /Mismatched/);
  assert.throws(() => prepareOrdinaryOffer(source, signal, first.initial, { ...first.context }), /Mismatched/);
  const deferred = prepareDesktopStartup({ messages: Array(9).fill("later") });
  const deferredPart = prepareOrdinaryOffer(source, signal, deferred.initial, deferred.context).applicationPart;
  assert.equal(Object.hasOwn(JSON.parse(deferredPart), "input"), false);
  assert.doesNotMatch(deferredPart, /later/);
  assert.throws(() => prepareOrdinaryOffer(source, signal, deferred.afterReady, deferred.context), /Mismatched/);
  assert.throws(() => prepareOrdinaryOffer({ type: "answer", sdp: "no" }, signal, first.initial, first.context),
    /Invalid local offer/);
  const unreadable = { get sdp() { assert.fail("read after cancellation"); } };
  assert.throws(() => prepareOrdinaryOffer(unreadable, AbortSignal.abort(), first.initial, first.context),
    { name: "AbortError" });
});

test("a fresh voice exchange prepares only verified application values before a revoked dispatch", async () => {
  const revoked = scope();
  let calls = 0;
  const client = new LinuxSignallingClient({
    revoked: revoked.signal,
    request(_offer, signal, initial, context, part) {
      calls++;
      const value = JSON.parse(part);
      assert.deepEqual(initial, []);
      assert.deepEqual(Object.keys(value).sort(), ["computer", "context", "input"]);
      assert.deepEqual(value.input, []);
      assert.equal(value.context, context.description);
      assert.deepEqual(value.computer.drawing.supported, []);
      assert.deepEqual(value.computer.previews, ["label_text"]);
      assert.equal(value.computer.reasoning_effort, context.reasoningEffort);
      assert.doesNotMatch(part, /fake-sdp|identity|platform|keyboard|shortcut|command_extensions|timing/);
      revoked.abort();
      signal.throwIfAborted();
      assert.fail("No dispatch");
    },
  });
  await assert.rejects(client.exchange({ type: "offer", sdp: "fake-sdp" }, scope().signal), /retired/);
  assert.equal(calls, 1);
});

test("the combined projection budget includes UTF-8 and JSON escaping outside the message list", () => {
  const p = prepareDesktopStartup(undefined, undefined, undefined, {
    options: [], defaultOption: { id: "local", model: '"'.repeat(maximumStartupBytes / 2) },
  });
  assert.throws(() => prepareOrdinaryOffer({ type: "offer", sdp: "local-only" }, scope().signal,
    p.initial, p.context), /application budget/);
});

test("the native fresh preference is overridden by a trusted choice and never implies a model", () => {
  const choices = ["none", "xlow", "low", "medium", "high", "xhigh", "twoXHigh", "threeXHigh", "max"];
  const expected = ["none", "xlow", "low", "medium", "high", "xhigh", "2xhigh", "3xhigh", "max"];
  assert.deepEqual(choices.map(choice => prepareDesktopStartup(undefined, undefined, choice)
    .context.reasoningEffort), expected);
  for (const value of ["", 1, "other", "constructor", "__proto__", ["none"], null]) {
    assert.throws(() => prepareDesktopStartup(undefined, undefined, value), /reasoning/);
  }
  assert.equal(prepareDesktopStartup().context.reasoningEffort, "xhigh");
  assert.equal(Object.hasOwn(prepareDesktopStartup().context, "model"), false);
});

test("desktop model choice comes from the publication, with a local preference or the published default", () => {
  // Inert labels test only the local selector. No account, feature decision,
  // transport, browser or live model is involved.
  const first = { id: "first", model: "  fixture A\n" };
  const second = { id: "second", model: "fixture B" };
  const speeds = { options: [first, second], defaultOption: first };
  const select = publication => prepareDesktopStartup(undefined, undefined, undefined, publication).context;
  assert.equal(select().model, undefined);
  assert.equal(select(speeds).model, "fixture A");
  assert.equal(select({ ...speeds, preferredID: "not-published" }).model, "fixture A");
  const chosen = select({ ...speeds, preferredID: "second" });
  assert.equal(chosen.model, "fixture B");
  assert.equal(Object.hasOwn(chosen, "preferredID"), false);
  second.model = "stale";
  assert.equal(chosen.model, "fixture B");
  for (const model of ["", "\n   ", "\u2004"]) {
    assert.equal(Object.hasOwn(select({ options: [], defaultOption: { id: "default", model } }), "model"), false);
  }
  for (const invalid of [null, {}, { ...speeds, preferredID: 0 }, { ...speeds, options: null },
    { ...speeds, defaultOption: { id: "first", model: "conflict" } },
    { ...speeds, options: [{ id: "x", model: "\ud800" }] }]) {
    assert.throws(() => select(invalid), /Invalid|Ambiguous/);
  }
});

test("the actual offer boundary consumes only current model settings and retires before dispatch", async () => {
  for (const explicit of [undefined, "medium"]) {
    const issuer = scope();
    const observed = [];
    const client = new LinuxSignallingClient({
      revoked: issuer.signal,
      modelSpeeds: { options: [], defaultOption: { id: "default", model: "inert fixture" } },
      desktopReasoning: "low",
      request(_offer, signal, _initial, context) {
        observed.push(context);
        issuer.abort();
        signal.throwIfAborted();
      },
    }, { media: { direction: "sendrecv", audioPT: 111, videoPT: 96 }, startupMs: 20000, reasoning: explicit });
    await assert.rejects(client.exchange({ type: "offer", sdp: "local-only" }, scope().signal), /retired/);
    assert.equal(observed.length, 1);
    assert.equal(observed[0].model, "inert fixture");
    assert.equal(observed[0].reasoningEffort, explicit ?? "low");
  }
  const issuer = scope();
  const client = new LinuxSignallingClient({
    revoked: issuer.signal,
    get modelSpeeds() { issuer.abort(); return undefined; },
    request: assert.fail,
  });
  await assert.rejects(client.exchange({ type: "offer", sdp: "inert" }, scope().signal), /retired/);
  const window = scope();
  const changed = new LinuxSignallingClient({
    revoked: window.signal,
    get desktopReasoning() { window.abort(); return "low"; },
    get modelSpeeds() { assert.fail("stale model catalog read"); },
    request: assert.fail,
  });
  await assert.rejects(changed.exchange({ type: "offer", sdp: "inert" }, scope().signal), /retired/);
});

test("startup routing counts whole raw UTF-8 strings, not characters or quoted JSON", () => {
  for (const messages of [["a".repeat(2048)], ["🌍".repeat(512)], Array(8).fill('"'.repeat(256)),
    ["é".repeat(511), "x".repeat(1026)]]) {
    const result = prepareDesktopStartup({ messages });
    assert.deepEqual(result.initial, prepareInitialMessages({ messages }));
    assert.deepEqual(result.afterReady, []);
  }
  for (const messages of [["a".repeat(2049)], ["🌍".repeat(512), "x"], Array(9).fill("x"),
    ["first", "x".repeat(2044)]]) {
    const result = prepareDesktopStartup({ messages });
    assert.deepEqual(result.initial, []);
    assert.deepEqual(result.afterReady, prepareInitialMessages({ messages }));
  }
  assert.throws(() => prepareDesktopStartup({ messages: Array(65).fill("x") }), /receipt capacity/);
});

test("deferred writes preserve order, reserve before sending, and commit only after each write", async () => {
  const initial = { messages: ["x".repeat(2049), "two"] };
  const startup = prepareDesktopStartup(initial);
  initial.messages.length = 0;
  const steps = [];
  let pending;
  await writeDeferredInputs(startup.afterReady, scope().signal, receipt => {
    assert.equal(pending, undefined);
    pending = receipt.clientEventID;
    steps.push("reserve");
    return () => { pending = undefined; steps.push("commit"); };
  }, async frame => {
    const value = JSON.parse(frame);
    assert.equal(value.event_id, pending);
    steps.push(value.text.length);
  });
  assert.deepEqual(steps, ["reserve", 2049, "commit", "reserve", 3, "commit"]);
});

test("deferred task identity is used once and cancellation prevents commits and later sends", async () => {
  const input = { messages: ["a".repeat(2049)], submissionID: "local-unit" };
  assert.throws(() => prepareDesktopStartup(input), /revision/);
  const task = prepareDesktopStartup(input, 9);
  assert.deepEqual(task.initial, []);
  const owner = scope();
  let observed = 0;
  await assert.rejects(writeDeferredInputs(task.afterReady, owner.signal, receipt => {
    assert.deepEqual(receipt, { submissionID: "local-unit", clientEventID: "local-unit" });
    return assert.fail;
  }, async frame => {
    assert.equal(JSON.parse(frame).submission_id, "local-unit");
    observed++;
    owner.abort();
  }), { name: "AbortError" });
  assert.equal(observed, 1);
  const queued = prepareDesktopStartup({ messages: Array(9).fill("local") });
  await assert.rejects(writeDeferredInputs(queued.afterReady, owner.signal, assert.fail, assert.fail),
    { name: "AbortError" });
  await assert.rejects(writeDeferredInputs(queued.afterReady, scope().signal, () => assert.fail,
    async () => { observed++; throw Error("write refused"); }), /write refused/);
  assert.equal(observed, 2);
});

test("an oversized inline batch stays local at the real cancelled offer boundary", async () => {
  const owner = scope();
  const captured = [];
  const client = new LinuxSignallingClient({
    revoked: owner.signal,
    request(_offer, signal, initial, context) {
      captured.push({ initial, context });
      owner.abort();
      signal.throwIfAborted();
    },
  }, { media: { direction: "sendrecv", audioPT: 111, videoPT: 96 },
    startupMs: 20000, initial: { messages: Array(9).fill("local") } });
  await assert.rejects(client.exchange({ type: "offer", sdp: "offline rejection" }, scope().signal), /retired/);
  assert.deepEqual(captured, [{ initial: [], context: { ...prepareDesktopStartup().context, deferInitial: true } }]);
});

test("a revoked launch cannot read an offer, settings, or desktop messages", async () => {
  const owner = scope();
  const plan = {
    media: { direction: "sendrecv", audioPT: 111, videoPT: 96 }, startupMs: 20000,
    get initial() { assert.fail("stale messages read"); },
    get reasoning() { assert.fail("stale settings read"); },
  };
  const client = new LinuxSignallingClient({ revoked: owner.signal, request: assert.fail }, plan);
  const inaccessible = { type: "offer", get sdp() { assert.fail("stale offer read"); } };
  await assert.rejects(client.exchange(inaccessible, AbortSignal.abort()), /retired/);
  owner.abort();
  await assert.rejects(client.exchange(inaccessible, scope().signal), /retired/);
});

test("receipt, status, task finish, preview and unmatched input cannot become a completed match", async () => {
  const tracking = new ReplyObservation();
  const ticket = Symbol();
  const old = Symbol();
  const text = "1234 5678"; // public parser fixture, unrelated to generated rounds
  const content = { kind: "content", id: "unit", text };
  tracking.begin(ticket);
  for (const e of [{ kind: "receipt", ticket: old }, content, { kind: "receipt", ticket },
      { ...content, kind: "preview" }, { kind: "task-finished", task: 1 }, { kind: "status" },
      { ...content, text: "extra " + text }]) tracking.observe(e, assert.fail);
  assert.equal(await tracking.matched(), false);
  let checks = 0;
  tracking.observe(content, async () => { checks++; return false; });
  tracking.observe(content, assert.fail);
  assert.equal(await tracking.matched(), false);
  assert.equal(checks, 1);
});

test("a late comparison cannot certify any later submission, interrupted output or retired operation", async () => {
  for (const stop of ["replacement", "clear", "retire"]) {
    const tracking = new ReplyObservation();
    const ticket = Symbol();
    const check = Promise.withResolvers();
    let comparisons = 0;
    tracking.begin(ticket);
    tracking.observe({ kind: "receipt", ticket }, assert.fail);
    tracking.observe({ kind: "content", id: "test", text: "1234 5678" }, () => {
      comparisons++;
      return check.promise;
    });
    const old = tracking.matched();
    if (stop === "replacement") tracking.begin(Symbol());
    else tracking.observe({ kind: stop, id: "test" }, assert.fail);
    check.resolve(true);
    assert.equal(comparisons, 1);
    assert.equal(await old, false);
    assert.equal(await tracking.matched(), false);
  }
});

// Pure observation accounting. No peer, product session, grant or request.
test("a media-only challenge requires the final word and never registers a text receipt", async () => {
  const proof = new AttemptEvidence(1), track = new ReplyObservation();
  const queued = track.beginVoice(proof);
  const current = () => proof.snapshot().voiceChallenges.at(-1);
  const candidate = { kind: "content", text: "1234 5678", id: "isolated-comparison" };
  track.observe({ kind: "receipt", ticket: Symbol() }, assert.fail);
  track.observe(candidate, assert.fail);
  assert.equal(current().utteranceQueued || current().completedContent, false);
  queued();
  assert.equal(current().utteranceQueued, true);
  assert.equal("receipt" in current(), false);
  const preview = track.observe({ ...candidate, kind: "preview" }, assert.fail);
  preview();
  assert.equal(current().previewServed, true);
  assert.equal(current().comparison, "none");
  const read = track.observe(candidate, async () => false);
  read();
  assert.equal(await track.matched(), false);
  assert.equal(current().comparison, "mismatch");
  assert.equal(current().candidateServed, true);
  const snapshot = proof.snapshot();
  assert.equal(snapshot.voiceStarts, 1);
  assert.equal(snapshot.written, 0);
  assert.deepEqual(snapshot.challenges, []);
  assert.equal(snapshot.applicationReady || snapshot.closeAcknowledged, false);
  assert.doesNotMatch(JSON.stringify(snapshot), /1234|5678|isolated-comparison/);
});

test("voice completion, view read and comparison cannot cross a replacement or Stop", async () => {
  const proof = new AttemptEvidence(1), track = new ReplyObservation();
  const first = track.beginVoice(proof);
  const second = track.beginVoice(proof);
  first();
  const candidate = { kind: "content", text: "1234 5678", id: "old" };
  track.observe(candidate, assert.fail);
  second();
  const pending = Promise.withResolvers();
  const read = track.observe(candidate, () => pending.promise);
  const matched = track.matched();
  track.clear();
  read();
  pending.resolve(true);
  assert.equal(await matched, false);
  const third = track.beginVoice(proof);
  track.clear();
  third();
  const snapshot = proof.snapshot();
  assert.equal(snapshot.voiceStarts, 3);
  assert.deepEqual(snapshot.voiceChallenges.map(r => [r.utteranceQueued, r.comparison, r.candidateServed]),
    [[true, "discarded", false], [false, "none", false]]);
});

// Reducer ordering only. No desktop, permission, client, peer or service.
// The independent media verifier performs the real private comparison.
test("voice continuation needs final-word, end, exact comparison and same visible completion in any order", async () => {
  for (const order of ["emp", "epm", "mep", "mpe", "pem", "pme"]) {
    const track = new ReplyObservation(), proof = new AttemptEvidence(1);
    const progress = track.beginVoice(proof);
    const literal = "1234 5678", result = Promise.withResolvers();
    const event = { kind: "content", id: "current", text: literal };
    progress("ended");
    assert.equal(track.observe(event, assert.fail), undefined);
    progress("spoken");
    const served = track.observe(event, digits =>
      result.promise.then(() => digits === literal.replace(" ", "")));
    assert.equal(track.calculatorTicket(), undefined);
    const confirm = served();
    assert.equal(served(), undefined);
    for (const item of order) {
      assert.equal(track.calculatorTicket(), undefined);
      if (item === "e") progress("ended");
      if (item === "p") confirm();
      if (item === "m") { result.resolve(); await track.matched(); }
    }
    const ticket = track.calculatorTicket();
    assert.ok(ticket && Object.isFrozen(ticket));
    assert.deepEqual(Object.keys(ticket), []);
    assert.equal(track.continued({ ...ticket }), false);
    assert.equal(new ReplyObservation().continued(ticket), false);
    assert.equal(track.calculatorTicket(), ticket);
    assert.equal(track.continued(ticket), true);
    assert.equal(track.continued(ticket), false);
    confirm();
    assert.equal(track.calculatorTicket(), undefined);
    const view = proof.snapshot(), round = view.voiceChallenges[0];
    assert.ok(round.utteranceQueued && round.playbackEnded && round.candidateVisible && round.continued);
    assert.equal(round.comparison, "match");
    assert.equal(view.written, 0);
    assert.equal(view.applicationReady || view.closeAcknowledged, false);
    assert.doesNotMatch(JSON.stringify(view), /1234|5678|current/);
  }
});

test("a repeated complete answer needs a fresh paint and one private comparison for the entire round", async () => {
  const track = new ReplyObservation(), proof = new AttemptEvidence(1);
  const progress = track.beginVoice(proof);
  progress("spoken");
  const answer = {kind: "content", id: "initial", text: "1234  5678"};
  const oldPaint = track.observe(answer, async () => true)();
  assert.ok(await track.matched());
  progress("ended");
  oldPaint();
  const first = track.calculatorTicket();
  assert.ok(first);
  const newPaint = track.observe({...answer, id:"replacement"}, assert.fail)();
  oldPaint();
  assert.equal(track.calculatorTicket(), undefined);
  newPaint();
  const second = track.calculatorTicket();
  assert.ok(second && second !== first);
  assert.equal(track.continued(first), false);
  track.observe({...answer, id:"changed", text:"1234 5679"}, assert.fail)();
  newPaint();
  assert.equal(track.calculatorTicket(), undefined);
  assert.doesNotMatch(JSON.stringify(proof.snapshot()), /1234|5678|5679/);
});

test("ineligible presentations, stale callbacks and revocation never unlock a voice continuation", async () => {
  for (const fault of ["mismatch", "unread", "no-paint", "preview", "retire", "replaced", "clear", "restart", "late"]) {
    const track = new ReplyObservation(), proof = new AttemptEvidence(1);
    const progress = track.beginVoice(proof);
    progress("spoken");
    const completion = { kind: fault === "preview" ? "preview" : "content", id: "candidate", text: "1234 5678" };
    const result = Promise.withResolvers();
    const served = track.observe(completion, digits => result.promise.then(() =>
      digits === (fault === "mismatch" ? "56781234" : "12345678")));
    const confirm = fault === "unread" ? undefined : served();
    if (fault === "preview") assert.equal(confirm, undefined);
    if (fault === "retire" || fault === "clear") track.observe({ kind: fault, id: completion.id }, assert.fail);
    if (fault === "replaced") track.observe({ ...completion, id: "replacement", text: "other" }, assert.fail);
    if (fault === "restart") track.beginVoice(proof);
    if (fault !== "no-paint" && fault !== "late") confirm?.();
    progress("ended");
    if (fault === "late") { track.clear(); confirm?.(); }
    result.resolve();
    await track.matched();
    assert.equal(track.calculatorTicket(), undefined);
    assert.equal(proof.snapshot().voiceChallenges.some(r => r.continued), false);
  }
});

test("a typed answer, expired ticket or replaced round cannot convert", async () => {
  const proof = new AttemptEvidence(1), track = new ReplyObservation(), typed = Symbol();
  const value = { kind: "content", id: "x", text: "1234 5678" };
  const compare = async digits => digits === "12345678";
  track.begin(typed, proof);
  track.observe({ kind: "receipt", ticket: typed }, assert.fail);
  assert.equal(track.observe(value, compare)(), undefined);
  await track.matched();
  assert.equal(track.calculatorTicket(), undefined);
  const progress = track.beginVoice(proof);
  progress("spoken");
  progress("ended");
  track.observe(value, compare)()();
  await track.matched();
  const ticket = track.calculatorTicket();
  assert.ok(ticket);
  track.beginVoice(proof);
  assert.equal(track.continued(ticket), false);
  assert.equal(track.calculatorTicket(), undefined);
  assert.equal(proof.snapshot().voiceChallenges[0].continued, false);
});

test("a write, receipt, preview, completed text, view read and comparison are separate observations", async () => {
  const proof = new AttemptEvidence(1), track = new ReplyObservation(), ticket = Symbol("private");
  const candidate = { kind: "content", text: "1234 5678", id: "opaque-operation" };
  const current = () => proof.snapshot().challenges[0];
  track.begin(ticket, proof);
  assert.equal(proof.snapshot().written, 1);
  assert.equal(current().receipt, false);
  track.observe({ kind: "receipt", ticket: Symbol() }, assert.fail);
  track.observe(candidate, assert.fail);
  assert.equal(current().completedContent, false);
  track.observe({ kind: "receipt", ticket }, assert.fail);
  const pendingPreview = track.observe({ ...candidate, kind: "preview" }, assert.fail);
  assert.equal(current().receipt, true);
  assert.equal(current().previewServed, false);
  pendingPreview();
  assert.equal(current().previewServed, true);
  assert.equal(current().completedContent, false);
  assert.equal(current().comparison, "none");
  const readOther = track.observe({ ...candidate, text: "ordinary text" }, assert.fail);
  const check = Promise.withResolvers();
  const readCandidate = track.observe(candidate, () => check.promise);
  readOther();
  assert.equal(current().completedContent, true);
  assert.equal(current().completedServed, false);
  assert.equal(current().candidateServed, false);
  assert.equal(current().comparison, "pending");
  check.resolve(true);
  assert.equal(await track.matched(), true);
  assert.equal(current().comparison, "match");
  assert.equal(current().candidateServed, false);
  const prior = proof.snapshot();
  readCandidate();
  assert.equal(current().completedServed, true);
  assert.equal(current().candidateServed, true);
  assert.equal(prior.challenges[0].candidateServed, false);
  assert.throws(() => { prior.challenges[0].receipt = false; }, TypeError);
  assert.throws(() => prior.challenges.splice(0), TypeError);
  assert.equal(proof.snapshot().applicationReady, false);
  assert.equal(proof.snapshot().closeAcknowledged, false);
  assert.doesNotMatch(JSON.stringify(proof.snapshot()), /1234|5678|private|opaque-operation|ordinary text/);
});

test("a retired preview or stale comparison never credits its successor", async () => {
  const proof = new AttemptEvidence(2), track = new ReplyObservation();
  const ticket = Symbol(), result = Promise.withResolvers();
  const preview = { kind: "preview", text: "local preview", id: "old" };
  track.begin(ticket, proof);
  track.observe({ kind: "receipt", ticket }, assert.fail);
  const read = track.observe(preview, assert.fail);
  track.observe({ kind: "retire", id: "old" }, assert.fail);
  read();
  track.observe({ kind: "content", text: "1234 5678", id: "other" }, () => result.promise);
  const next = Symbol();
  track.begin(next, proof);
  result.resolve(true);
  await Promise.resolve();
  let rounds = proof.snapshot().challenges;
  assert.equal(rounds[0].previewServed, false);
  assert.equal(rounds[0].comparison, "discarded");
  assert.equal(rounds[1].comparison, "none");
  track.observe({ kind: "receipt", ticket }, assert.fail);
  assert.equal(proof.snapshot().challenges[1].receipt, false);
  track.observe({ kind: "receipt", ticket: next }, assert.fail);
  track.observe({ kind: "content", text: "1234 5678", id: "next" }, async () => false);
  assert.equal(await track.matched(), false);
  track.begin(Symbol(), proof);
  rounds = proof.snapshot().challenges;
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].round, 2);
  assert.equal(rounds[0].comparison, "mismatch");
  assert.equal(rounds[1].receipt, false);
  assert.equal(proof.snapshot().written, 3);
  assert.equal(rounds[1].comparison, "none");
});

test("a local close, timeout, expired session, revoked grant or unsolicited close is not a Stop acknowledgment", () => {
  for (const [stop, revoked, sent, outcome, reason, ack] of [
    [true, false, true, "service-close", "client_closed", true],
    [true, false, false, "service-close", "client_closed", false],
    [true, true, true, "cancelled", undefined, false],
    [false, false, false, "service-close", "server_closed", false],
    [true, false, true, "service-close", "expired", false],
    [true, false, true, "deadline", undefined, false],
    [true, false, true, "transport-lost", "client_closed", false],
    [true, false, false, "write-failed", undefined, false],
  ]) {
    const proof = new AttemptEvidence(1);
    if (stop) proof.stopRequested();
    if (revoked) proof.revoked();
    proof.closed({ outcome, sent, serviceReason: reason });
    proof.released();
    const view = proof.snapshot();
    assert.equal(view.revoked, revoked);
    assert.equal(view.explicitStop, stop);
    assert.equal(view.closeSent, sent);
    assert.equal(view.serviceClosed, reason !== undefined);
    assert.equal(view.closeAcknowledged, ack);
    assert.equal(view.closeDeadline, outcome === "deadline");
    assert.equal(view.localReleased, true);
    assert.doesNotMatch(JSON.stringify(view), /server_closed|expired|client_closed|transport-lost|write-failed/);
  }
});

test("approved request boundary receives only prepared user data and aborts without a response", async () => {
  const owner = scope();
  let actual;
  const client = new LinuxSignallingClient({
    revoked: owner.signal,
    request(_offer, signal, messages) {
      actual = messages;
      owner.abort();
      signal.throwIfAborted();
      assert.fail("request must not continue");
    },
  }, {
    media: { direction: "sendonly", audioPT: 111, videoPT: 96 },
    startupMs: 1000, initial: { messages: [instruction] },
  });
  await assert.rejects(client.exchange({ type: "offer", sdp: "inert-local-rejection" }, scope().signal), /retired/);
  assert.deepEqual(actual, prepareInitialMessages({ messages: [instruction] }));
});

test("caller close uses a separate UUID, never an input or reply", () => {
  const signal = scope().signal;
  const frame = JSON.parse(encodeClose(signal));
  assert.match(frame.event_id, uuid);
  assert.deepEqual(Object.keys(frame).sort(), ["event_id", "type"]);
  assert.equal(frame.type, "session.close");
  assert.notEqual(frame.event_id, JSON.parse(encodeClose(signal)).event_id);
  assert.throws(() => encodeClose(AbortSignal.abort()), { name: "AbortError" });
});

test("local write completion alone never certifies a service close", async () => {
  assert.equal(closeWaitMs, 1000);
  const close = new CloseDrain(scope().signal, async () => {});
  close.observe(event({ type: "unrelated" }));
  assert.deepEqual(await close.result, { outcome: "deadline", sent: true });
  close.observe(event({ type: "session.closed", reason: "client_closed" }));
  assert.equal((await close.result).serviceReason, undefined);
});

test("service close reason survives a reordered local write completion", async () => {
  for (const reason of ["client_closed", "expired", "server_closed", "protocol_error"]) {
    const write = Promise.withResolvers();
    const close = new CloseDrain(scope().signal, () => write.promise);
    close.observe(event({ type: "session.closed", reason }));
    write.resolve();
    assert.deepEqual(await close.result, { outcome: "service-close", sent: true, serviceReason: reason });
  }
});

test("revocation wins, failures and malformed terminal events are not confirmations", async () => {
  const cancelled = new CloseDrain(AbortSignal.abort(), assert.fail);
  assert.deepEqual(await cancelled.result, { outcome: "cancelled", sent: false });
  const failed = new CloseDrain(scope().signal, async () => { throw Error("failed"); });
  assert.deepEqual(await failed.result, { outcome: "write-failed", sent: false });
  for (const why of ["cancelled", "transport-lost", "application-error"]) {
    const write = Promise.withResolvers(), owner = scope();
    const close = new CloseDrain(owner.signal, () => write.promise);
    if (why === "cancelled") owner.abort();
    if (why === "transport-lost") close.transportLost();
    if (why === "application-error") close.observe(new Uint8Array([255]));
    write.resolve();
    assert.deepEqual(await close.result, { outcome: why, sent: false });
  }
});
