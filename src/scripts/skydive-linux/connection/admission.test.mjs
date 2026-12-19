// Pure decoder and rejection checks. No service, endpoint, credential,
// usable session description, authority decision or successful request.
import assert from "node:assert/strict";
import test from "node:test";
import { decodeAdmission, decodeAdmissionStream, desktopApplicationPlan, LinuxSignallingClient,
  maximumAnswerBytes, ordinaryTiming, withinLifetime } from "./admission.mts";
import { LinuxSessionOwner, StartupDeadlines, retireOnSelectionLoss } from "./owner.mts";
import { AttemptEvidence } from "./outgoing.mts";
import { validPCM } from "./native-peer.mjs";

const encode = input => new TextEncoder().encode(JSON.stringify(input));
const never = () => assert.fail("Unexpected external operation");
const lifetime = () => new AbortController();

test("the fresh desktop plan supplies local settings and never supplies an account or provider", async () => {
  assert.throws(() => new LinuxSignallingClient(), /Approved native client required/);
  const client = new LinuxSignallingClient({ revoked: lifetime().signal, request: never });
  assert.ok(Object.isFrozen(desktopApplicationPlan) && Object.isFrozen(desktopApplicationPlan.media));
  assert.deepEqual(client.channel, { id: 0, ordered: true, label: "",
    audioPT: 111, videoPT: 96, direction: "sendrecv" });
  assert.equal(client.startupMs, 20_000);
  assert.equal(desktopApplicationPlan.initial, undefined);
  assert.equal(desktopApplicationPlan.restoration, undefined);
  await assert.rejects(client.exchange({ type: "offer", sdp: "not sent" }, AbortSignal.abort()), /retired/);
});

test("manual trial rejects missing ownership before reading any frame or clip", async () => {
  const revoked = lifetime(), retired = AbortSignal.abort();
  const client = new LinuxSignallingClient({ revoked: revoked.signal, request: never });
  const owner = new LinuxSessionOwner(client);
  const frame = { get pixels() { assert.fail("unowned pixels read"); }, get open() { assert.fail("unowned state"); } };
  const clip = { get byteLength() { assert.fail("unowned audio read"); } };
  for (const intent of [undefined, retired]) {
    assert.equal(await owner.presentCalculatorFrame(retired, intent, frame), false);
    assert.equal(owner.takeCalculatorLease(retired, intent, frame), undefined);
    assert.equal(await owner.startManualVoice(retired, intent, clip), false);
    assert.equal(await owner.startSyntheticVoice(retired), false);
    assert.equal(owner.calculatorTicket(retired), undefined);
    assert.equal(await owner.continueToCalculator(retired, intent, Object.freeze({})), false);
    assert.equal(await owner.startMicrophone(retired, intent, retired), undefined);
    assert.equal(owner.evidence, undefined);
  }
  revoked.abort();
  assert.equal(await owner.presentCalculatorFrame(retired, retired, frame), false);
  assert.equal(await owner.startManualVoice(retired, retired, clip), false);
});

test("continuous audio takes a single dedicated 10 ms block and requires a current existing owner", async () => {
  assert.equal(validPCM(new Uint8Array(960)), true);
  for (const value of [new Uint8Array(0), new Uint8Array(959), new Uint8Array(961),
    new Uint8Array(1920), new Int16Array(480), new ArrayBuffer(960), new Uint8Array(1920).subarray(0, 960),
    new Uint8Array(new SharedArrayBuffer(960)), "path", null, { length: 960 }]) assert.equal(validPCM(value), false);
  const client = new LinuxSignallingClient({ revoked: lifetime().signal, request: never });
  const owner = new LinuxSessionOwner({
    channel: client.channel, startupMs: client.startupMs, revoked: client.revoked, exchange: never,
    get microphoneGrant() { return assert.fail("permission read without current desktop"); },
  });
  const retired = AbortSignal.abort();
  for (const missing of [undefined, true, retired]) {
    assert.equal(await owner.startMicrophone(retired, retired, missing), undefined);
    assert.equal(owner.evidence, undefined);
  }
});

test("ordinary timers start independently at exchange, answer application and channel open", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = ms => t.mock.timers.tick(ms);
  assert.deepEqual(ordinaryTiming, { requestMs: 20_000, channelMs: 8_000, createdMs: 20_000 });
  for (const last of ["gather", "exchange", "channel", "application", "cancel"]) {
    let expired = 0;
    const clock = new StartupDeadlines(20_000, () => expired++);
    assert.equal(clock.channelOpened(), false);
    assert.throws(() => clock.ready(), /readiness/);
    clock.gather();
    tick(19_999);
    if (last !== "gather") {
      clock.exchange();
      tick(19_999);
    }
    if (last !== "gather" && last !== "exchange") {
      clock.applied();
      tick(7_999);
    }
    if (last === "application" || last === "cancel") {
      assert.equal(clock.channelOpened(), true);
      tick(19_999);
      assert.equal(clock.channelOpened(), false);
    }
    if (last === "cancel") clock.cancel();
    assert.equal(expired, 0);
    tick(1);
    assert.equal(expired, last === "cancel" ? 0 : 1);
    tick(60_000);
    assert.equal(expired, last === "cancel" ? 0 : 1);
    assert.equal(clock.channelOpened(), false);
    assert.throws(() => clock.applied(), /lifetime/);
  }
  const shorter = new StartupDeadlines(30, () => {});
  shorter.gather();
  shorter.exchange();
  shorter.applied();
  tick(30);
  assert.equal(shorter.channelOpened(), false);
  const finished = new StartupDeadlines(20_000, never);
  finished.gather();
  finished.exchange();
  finished.applied();
  assert.equal(finished.channelOpened(), true);
  finished.ready();
  tick(120_000);
  assert.equal(finished.channelOpened(), false);
  assert.throws(() => finished.ready(), /readiness/);
});

test("a withdrawn selection is immediately unusable while same-stack Stop can own teardown", async () => {
  assert.throws(() => retireOnSelectionLoss(AbortSignal.abort(), never), { name: "AbortError" });
  for (const stop of [true, false]) {
    const selection = lifetime(), events = [];
    const detach = retireOnSelectionLoss(selection.signal, () => events.push("cancel"));
    selection.abort();
    assert.equal(selection.signal.aborted, true);
    assert.deepEqual(events, []);
    if (stop) detach();
    await Promise.resolve();
    detach();
    selection.abort();
    await Promise.resolve();
    assert.deepEqual(events, stop ? [] : ["cancel"]);
  }
});

test("the standard response reader rejects redirects, status errors, excess bytes and diagnostics", async () => {
  const signal = lifetime().signal;
  assert.throws(() => decodeAdmission({ redirected: true, status: 201, get body() { never(); } }), /Redirected/);
  for (const [status, pattern] of [[302, /unsuccessful/], [401, /Authentication/], [403, /refused/]]) {
    const response = new Response("discard", { status });
    await assert.rejects(decodeAdmissionStream(response, signal), pattern);
    assert.ok(response.bodyUsed);
  }
  let cancelled = 0;
  const chunks = [new Uint8Array(maximumAnswerBytes - 1), new Uint8Array(2)];
  const excess = new Response(new ReadableStream({
    pull(c) { if (chunks.length) c.enqueue(chunks.shift()); },
    cancel() { cancelled++; },
  }), { status: 201 });
  await assert.rejects(decodeAdmissionStream(excess, signal), /Invalid admission stream/);
  assert.equal(cancelled, 1);
  assert.equal(excess.body.locked, false);
  const malformed = new Response(new Uint8Array(maximumAnswerBytes), { status: 201 });
  await assert.rejects(decodeAdmissionStream(malformed, signal), /Invalid admission answer/);
  const broken = new Response(new ReadableStream({
    pull(c) { c.error(Error("sensitive diagnostic")); },
  }), { status: 201 });
  await assert.rejects(decodeAdmissionStream(broken, signal),
    error => error.message === "Invalid admission stream" && error.cause === undefined);
});

test("a workspace denial precedes response, status and body access, including late cleanup", async () => {
  let touches = 0;
  const forbidden = () => { touches++; throw Error("diagnostic must remain private"); };
  const denial = { workspaceIpAuthorizationError: { get errorCode() { return forbidden(); } },
    get response() { return forbidden(); }, get signal() { return forbidden(); },
    get status() { return forbidden(); }, get body() { return forbidden(); } };
  assert.throws(() => decodeAdmission(denial), /Workspace authorization denied/);
  for (const late of [false, true]) {
    const owner = lifetime(), pending = Promise.withResolvers();
    let calls = 0, live;
    const client = new LinuxSignallingClient({
      revoked: lifetime().signal, request(_, signal) { calls++; live = signal; return pending.promise; },
    });
    const waiting = client.exchange({ type: "offer", sdp: "rejection only" }, owner.signal);
    if (late) owner.abort();
    pending.resolve(denial);
    await assert.rejects(waiting, late ? /retired/ : /Workspace authorization denied/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(live.aborted, true);
    assert.equal(calls, 1);
  }
  const response = new Response("private diagnostic", { status: 201 });
  const client = new LinuxSignallingClient({ revoked: lifetime().signal, request: async (_, signal) =>
    ({ signal, response, workspaceIpAuthorizationError: {} }) });
  await assert.rejects(client.exchange({ type: "offer", sdp: "inert" }, lifetime().signal),
    /Workspace authorization denied/);
  assert.equal(response.bodyUsed, false);
  assert.equal(response.body.locked, false);
  assert.equal(touches, 0);
});

test("Codex desktop result keeps its principal-bound lifetime and ignores all unrelated fields", async () => {
  const issuer = lifetime();
  for (const when of ["already", "reading", "late"]) {
    const caller = lifetime(), host = lifetime(), received = Promise.withResolvers();
    let cancelled = 0;
    const body = new ReadableStream({
      pull() {}, cancel() { cancelled++; },
    });
    const response = new Response(body, { status: 201 });
    const client = new LinuxSignallingClient({ revoked: issuer.signal, request: () => received.promise });
    const pending = client.exchange({ type: "offer", sdp: "rejection only" }, caller.signal);
    if (when === "already") host.abort();
    if (when === "late") caller.abort();
    received.resolve({ response, signal: host.signal, workspaceIpAuthorizationError: null,
      get metrics() { never(); } });
    if (when === "reading") {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(body.locked, true);
      host.abort();
    }
    await assert.rejects(pending, /retired/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(cancelled, 1);
    assert.equal(body.locked, false);
    assert.equal(issuer.signal.aborted, false);
  }
});

test("a desktop operation needs its effective signal and a real Response, never a voice answer", async () => {
  const issuer = lifetime();
  for (const result of [
    { response: new Response("discard", { status: 403 }) },
    { response: { sdp: "unusable" }, signal: issuer.signal },
    { response: null, signal: issuer.signal },
  ]) {
    const client = new LinuxSignallingClient({ revoked: issuer.signal, request: async () => result });
    await assert.rejects(client.exchange({ type: "offer", sdp: "inert" }, lifetime().signal),
      /Invalid desktop response/);
  }
  const rejected = new LinuxSignallingClient({ revoked: issuer.signal, request: async (_, signal) =>
    ({ response: new Response("private diagnostic", { status: 403 }), signal }) });
  await assert.rejects(rejected.exchange({ type: "offer", sdp: "inert" }, lifetime().signal),
    e => e.message === "Admission refused" && !e.cause);
});

test("revocation abandons pending response bodies without waiting for stream cancellation",
  { timeout: 1200 }, async () => {
    for (const late of [false, true]) {
      const issuer = lifetime(), held = Promise.withResolvers(), cancelled = Promise.withResolvers();
      const response = new Response(new ReadableStream({
        pull() {},
        cancel() { cancelled.resolve(); return new Promise(() => {}); },
      }), { status: 201 });
      const client = new LinuxSignallingClient({ revoked: issuer.signal, request: () => held.promise });
      const pending = client.exchange({ type: "offer", sdp: "inert" }, lifetime().signal);
      if (!late) {
        held.resolve(response);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(response.body.locked, true);
      }
      issuer.abort();
      if (late) held.resolve(response);
      await assert.rejects(pending, /retired/);
      await cancelled.promise;
      assert.equal(response.body.locked, false);
    }
  });

test("only the verified status enters the answer decoder, diagnostics are never read", () => {
  for (const status of [0, 200, 202, 204, 301, 400, 401, 403, 429, 500, "201"]) {
    let accessed = false;
    const error = status === 401 ? /Authentication rejected/ :
      status === 403 ? /Admission refused/ : /Admission unsuccessful/;
    assert.throws(() => decodeAdmission({ status, get body() { accessed = true; } }), error);
    assert.equal(accessed, false);
  }
});

test("one MiB is the signalling response limit, not the data-channel packet limit", () => {
  for (const size of [65_537, maximumAnswerBytes]) {
    const body = new Uint8Array(size).fill(32);
    body.set(encode({}));
    assert.throws(() => decodeAdmission({ status: 201, body }), /Invalid admission answer/);
  }
  for (const body of [null, "", new Uint8Array(0), new Uint8Array(maximumAnswerBytes + 1)])
    assert.throws(() => decodeAdmission({ status: 201, body }), /Invalid admission size/);
});

test("malformed answer, wrong discriminator, missing and non-string members fail closed", () => {
  const transport = { type: "webrtc", sdp: "non-negotiable-unit-marker" };
  const session = { id: "only-a-decoder-test" };
  for (const value of [null, [], {}, { id: "unit", transport }, { session: {}, transport },
      { session, transport: null }, { session, transport: { ...transport, type: "answer" } },
      { session: { id: "" }, transport }, { session: { id: 5 }, transport },
      { session, transport: { ...transport, sdp: "" } }, { session, transport: { ...transport, sdp: [] } },
      { session, transport: { ...transport, sdp: "\ud800" } }]) {
    assert.throws(() => decodeAdmission({ status: 201, body: encode(value) }), /Invalid admission answer/);
  }
  for (const body of [new Uint8Array([255]), new TextEncoder().encode('{"bad":"private-diagnostic')])
    assert.throws(() => decodeAdmission({ status: 201, body }),
      e => e.message === "Invalid admission answer" && e.cause === undefined);
});

test("pure key projection is independent of bootstrap restoration fields", () => {
  // Inert strings exercise the typed decoder only. No peer or client receives
  // this data. A real SDP is independently checked by the native media engine.
  const decoded = decodeAdmission({ status: 201, body: encode({
    session: { id: "decoder-only", state_revision: 99, history: {} },
    transport: { type: "webrtc", sdp: "not SDP" },
  }) });
  assert.deepEqual(decoded, { id: "decoder-only", remote: { type: "answer", sdp: "not SDP" } });
});

const invalidOffer = { type: "offer", sdp: "offline-rejection-only" };
const plan = {
  media: { direction: "sendonly", audioPT: 111, videoPT: 96 },
  startupMs: 1500, encodeInput: never,
};

test("a warm client cannot start a competing exchange for the same desktop assignment", async () => {
  const issuer = lifetime(), first = lifetime(), next = lifetime(), pending = [];
  const operation = { revoked: issuer.signal, request(_, signal) {
    assert.equal(this, operation);
    const wait = Promise.withResolvers();
    pending.push({ signal, wait });
    return wait.promise;
  } };
  const a = new LinuxSignallingClient(operation), b = new LinuxSignallingClient(operation);
  assert.equal(a.revoked, b.revoked);
  const old = a.exchange(invalidOffer, first.signal);
  await assert.rejects(b.exchange(invalidOffer, next.signal), /already owned/);
  assert.equal(pending.length, 1);
  first.abort();
  await assert.rejects(old, /retired/);
  const retry = b.exchange(invalidOffer, next.signal);
  pending[0].wait.reject(Error("old operation"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 2);
  assert.equal(pending[1].signal.aborted, false);
  issuer.abort();
  await assert.rejects(retry, /retired/);
  assert.equal(pending[1].signal.aborted, true);
  pending[1].wait.reject(Error("retired"));
  assert.throws(() => new LinuxSignallingClient(operation), /retired/);
});

test("a capability cannot change its issuer or operation and keep the old assignment", async () => {
  for (const field of ["revoked", "request"]) {
    const issuer = lifetime(), pending = Promise.withResolvers();
    let signal;
    const operation = { revoked: issuer.signal, request(_, active) {
      signal = active;
      return pending.promise;
    } };
    const client = new LinuxSignallingClient(operation);
    const waiting = client.exchange(invalidOffer, lifetime().signal);
    const original = operation[field];
    operation[field] = field === "request" ? never : lifetime().signal;
    assert.throws(() => new LinuxSignallingClient(operation), /assignment changed/);
    await assert.rejects(waiting, /retired/);
    assert.equal(signal.aborted, true);
    assert.equal(issuer.signal.aborted, false);
    operation[field] = original;
    await assert.rejects(client.exchange(invalidOffer, lifetime().signal), /retired/);
    pending.reject(Error("old assignment"));
  }
});

test("settings cannot retarget an in-progress desktop attempt", async () => {
  const operation = {
    revoked: lifetime().signal, request: never,
    get modelSpeeds() { this.request = assert.fail; return undefined; },
  };
  const client = new LinuxSignallingClient(operation);
  await assert.rejects(client.exchange(invalidOffer, lifetime().signal), /assignment changed/);
  assert.equal(client.revoked.aborted, true);
});

test("a missing client, stale permission, invalid local offer or restoration cannot start a request", async () => {
  assert.throws(() => new LinuxSignallingClient(undefined, plan), /Approved native client required/);
  const scope = lifetime(), issuer = lifetime();
  const transport = { revoked: issuer.signal, request: never };
  const client = new LinuxSignallingClient(transport, plan);
  assert.deepEqual(client.channel, { ...plan.media, id: 0, label: "", ordered: true });
  assert.doesNotThrow(() => new LinuxSessionOwner(client));
  for (const offer of [{ type: "answer", sdp: "wrong" }, { type: "offer", sdp: "" }])
    await assert.rejects(client.exchange(offer, scope.signal), /Invalid local offer/);
  const invalid = new LinuxSignallingClient(transport, { ...plan, restoration: { stateRevision: 1.25 } });
  await assert.rejects(invalid.exchange(invalidOffer, scope.signal), /requested state/);
  await assert.rejects(client.exchange(invalidOffer, AbortSignal.abort()), /retired/);
  issuer.abort();
  await assert.rejects(client.exchange(invalidOffer, scope.signal), /retired/);
});

test("only one request can be in flight, cancellation is forwarded and a late body is inaccessible", async () => {
  for (const origin of ["caller", "issuer"]) {
    const scope = lifetime(), issuer = lifetime(), pending = Promise.withResolvers();
    let observed, accesses = 0, calls = 0;
    const client = new LinuxSignallingClient({
      revoked: issuer.signal,
      request(_, signal) { calls++; observed = signal; return pending.promise; },
    }, plan);
    const attempt = client.exchange(invalidOffer, scope.signal);
    await assert.rejects(client.exchange(invalidOffer, scope.signal), /already owned/);
    (origin === "caller" ? scope : issuer).abort();
    assert.equal(observed.aborted, true);
    pending.resolve({ get status() { accesses++; return 0; }, get body() { accesses++; } });
    await assert.rejects(attempt, /retired/);
    assert.equal(accesses, 0);
    assert.equal(calls, 1);
  }
});

test("request failure is sanitized, released and never automatically retried", async () => {
  let calls = 0;
  const client = new LinuxSignallingClient({
    revoked: lifetime().signal,
    request() { calls++; throw Error("untrusted diagnostic"); },
  }, plan);
  for (let n = 1; n <= 2; n++) {
    await assert.rejects(client.exchange(invalidOffer, lifetime().signal),
      e => e.message === "Approved signalling operation failed" && e.cause === undefined);
    assert.equal(calls, n);
  }
});

test("cancellation settles before an uncooperative request and old work cannot retire its replacement",
  { timeout: 1500 }, async () => {
    const owner = lifetime(), next = lifetime(), held = Promise.withResolvers(), newer = Promise.withResolvers();
    const attempts = [];
    const client = new LinuxSignallingClient({ revoked: lifetime().signal, request(_, signal) {
      attempts.push(signal);
      return attempts.length === 1 ? held.promise : newer.promise;
    } }, plan);
    const first = client.exchange(invalidOffer, owner.signal);
    owner.abort();
    await assert.rejects(first, /retired/);
    assert.ok(attempts[0].aborted);
    const second = client.exchange(invalidOffer, next.signal);
    let accessed = false;
    held.resolve({ get status() { accessed = true; }, get body() { accessed = true; } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(accessed, false);
    await assert.rejects(client.exchange(invalidOffer, next.signal), /already owned/);
    assert.equal(attempts.length, 2);
    next.abort();
    await assert.rejects(second, /retired/);
    newer.reject(Error("late rejection"));
    await new Promise(resolve => setImmediate(resolve));
  });

test("abandoned local resources are released once without delaying cancellation or inspecting them",
  { timeout: 1500 }, async () => {
    for (const failure of [false, true]) {
      const cancel = lifetime(), held = Promise.withResolvers(), released = Promise.withResolvers();
      const value = Object.freeze(Object.create(null));
      let calls = 0, errors = 0;
      const task = withinLifetime(cancel.signal, () => held.promise, {
        release: async item => {
          assert.equal(item, value);
          calls++;
          if (failure) throw Error("late cleanup failed");
          released.resolve();
        },
        failed: () => { errors++; released.resolve(); },
      });
      cancel.abort();
      await assert.rejects(task, /retired/);
      assert.equal(calls, 0);
      held.resolve(value);
      await released.promise;
      assert.equal(calls, 1);
      assert.equal(errors, Number(failure));
    }
  });

test("same-turn abort after provider resolution hands cleanup to exactly one owner", async () => {
  const cancel = lifetime(), held = Promise.withResolvers();
  const late = [];
  const waiting = withinLifetime(cancel.signal, () => held.promise, {
    release: async value => { late.push(value); }, failed: assert.fail,
  });
  const resource = Symbol();
  held.resolve(resource);
  cancel.abort();
  await assert.rejects(waiting, /retired/);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(late, [resource]);
  const early = lifetime();
  const received = await withinLifetime(early.signal, () => resource, {
    release: assert.fail, failed: assert.fail,
  });
  early.abort();
  assert.equal(received, resource);
});

test("a pre-aborted claim does not call the provider, including synchronous rejection", async () => {
  await assert.rejects(withinLifetime(AbortSignal.abort(), assert.fail), /retired/);
  const during = lifetime();
  await assert.rejects(withinLifetime(during.signal, () => {
    during.abort();
    throw Error("provider error");
  }), /retired/);
});

test("preparation cancelled before native launch creates isolated attempt snapshots", async () => {
  const entries = [];
  const client = new LinuxSignallingClient({ revoked: lifetime().signal, request: never }, plan);
  const owner = new LinuxSessionOwner(client, () => {
    const attempt = new AttemptEvidence(entries.length + 1);
    entries.push(attempt);
    return attempt;
  });
  assert.equal(owner.evidence, undefined);
  const first = lifetime();
  const work = owner.reserve(first.signal);
  assert.equal(owner.reserve(first.signal), work);
  first.abort();
  await assert.rejects(work, /unavailable/);
  const initial = owner.evidence;
  assert.equal(initial.attempt, 1);
  assert.equal(initial.revoked, true);
  assert.equal(initial.applicationReady, false);
  assert.equal(initial.closeAcknowledged, false);
  const second = lifetime();
  const retry = owner.reserve(second.signal);
  const snapshot = owner.evidence;
  second.abort();
  await assert.rejects(retry, /unavailable/);
  entries[0].cleanupFailed(); // late failure from the first attempt only
  assert.equal(snapshot.attempt, 2);
  assert.equal(snapshot.revoked, false);
  assert.equal(owner.evidence.revoked, true);
  assert.equal(owner.evidence.cleanupFailed, false);
  assert.equal(owner.evidence.written, 0);
  assert.deepEqual(owner.evidence.challenges, []);
  assert.equal(entries[0].snapshot().cleanupFailed, true);
  assert.equal(initial.cleanupFailed, false);
});
