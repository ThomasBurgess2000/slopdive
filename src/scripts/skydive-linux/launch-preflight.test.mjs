import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { verifyHost } from "./verify-host.mjs";
import { create } from "./launch-host.cjs";
import { LinuxCompanion } from "./local-companion.mts";
import { maximumDraftBytes } from "./connection/outgoing.mts";
import { WindowPreflight, watchTestReply } from "./launch-preflight.cjs";

test("unanswered voice tests expire once on the host, independent of renderer progress", t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  for (const [step, limit, expected] of [["voice", 20000, "voice"], ["first", 15000, "calculator"],
    ["second", 15000, "calculator"]]) {
    const ended = [];
    const controller = new AbortController();
    const desktop = { generatedReplyVerified: () => false,
      voiceState: () => step === "first" ? "waiting" : "complete" };
    watchTestReply(controller.signal, step, desktop, reason => ended.push(reason));
    t.mock.timers.tick(limit - 1);
    assert.deepEqual(ended, []);
    t.mock.timers.tick(1);
    assert.deepEqual(ended, [expected]);
    t.mock.timers.tick(limit);
    assert.deepEqual(ended, [expected]);
  }
});

test("reply deadlines respect verified progress, manual stop, grant loss and replacement", t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const owner = new AbortController();
  let verified = false;
  const desktop = { generatedReplyVerified: () => verified };
  watchTestReply(owner.signal, "voice", desktop, assert.fail);
  verified = true;
  for (const [step, result] of [["first", "second"], ["second", "result"]])
    watchTestReply(owner.signal, step, {voiceState: () => result}, assert.fail);
  const retired = new AbortController();
  watchTestReply(retired.signal, "voice", {generatedReplyVerified: assert.fail}, assert.fail);
  retired.abort();
  const cancel = watchTestReply(owner.signal, "first", {voiceState: assert.fail}, assert.fail);
  cancel();
  t.mock.timers.tick(25_000);
});

// Negative unit cases only. No real identities, grants, flag changes or service peers.
function subject(t) {
  const signals = new Map(), login = new AbortController(), events = [], calls = [];
  const listen = name => callback => {
    signals.set(name, callback);
    return () => signals.delete(name);
  };
  const services = {
    companion: new LinuxCompanion(),
    owns: () => true, onIdentity: listen("identity"), audit: event => events.push(event),
    network: { onDidChange: listen("policy") },
    policy: { canUseWebRtc() { calls.push("policy"); return false; } },
    connection: {
      beforeAccountPublication: listen("boundary"),
      registerInternalConnectionStateHandler: listen("connection"),
      getConfirmedLoginSignal: () => login.signal,
      getConnectionState: () => "connected", getPendingAccountChange: () => null,
      getAuthMethod() { calls.push("method"); return null; },
      getAccount() { calls.push("account"); return { account: null }; },
      getCachedAuthenticatedPrincipal: () => null,
    },
    evaluations: {
      onDidChange: listen("evaluation"),
      getClient() { calls.push("unexpected-authenticated-lookup"); return null; },
      getClientForPrincipal(principal) { calls.push(["client", principal]); return null; },
    },
  };
  const guard = new WindowPreflight(services);
  t.after(() => {
    guard.dispose();
    assert.equal(signals.size, 0);
    assert.ok(!calls.includes("unexpected-authenticated-lookup"));
    assert.equal(services.companion.state.openRequests, 0);
  });
  return { guard, services, signals, events, login, calls };
}

test("the binding refuses a regular process before reading any account services", () => {
  assert.throws(() => create(), /Disposable profile required/);
});

const stale = { visible: false, status: "stale" };
const hidden = { visible: false, status: "unavailable" };

test("a slow native availability check leaves a retry and discards a late answer",
  {timeout:9000}, async t=>{
    const {guard,services}=subject(t);
    services.nativeDesktop=true;
    services.desktop={primary:()=>true};
    const answer=Promise.withResolvers();
    services.policy.canUseWebRtc=()=>answer.promise;
    const hold=setTimeout(()=>answer.resolve(true),8000);
    t.after(()=>clearTimeout(hold));
    assert.deepEqual(await guard.availability(),{...stale,notice:"checking"});
    answer.resolve(true);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(guard.view(true),null);
    assert.deepEqual(await guard.availability(),{...hidden,notice:"sign-in"});
  });

test("only the primary native window receives a signed-out explanation",async t=>{
  const {guard,services}=subject(t);
  services.nativeDesktop=true;
  services.desktop={primary:()=>true};
  assert.deepEqual(await guard.availability(),{...hidden,notice:"sign-in"});
  services.desktop.primary=()=>false;
  assert.equal((await guard.availability()).notice,undefined);
  assert.equal(guard.view(true),null);
});

test("signed-out account stays hidden across a recheck, duplicate and replay", async t => {
  const { guard, events, calls } = subject(t);
  const { revision, ...state } = await guard.availability();
  assert.deepEqual(state, hidden);
  assert.equal(typeof revision, "string");
  const launch = guard.checkLaunch(revision);
  assert.deepEqual(await guard.checkLaunch(revision), stale);
  assert.deepEqual(await launch, hidden);
  assert.deepEqual(await guard.checkLaunch(revision), stale);
  assert.deepEqual(calls, Array(2).fill(["policy", "method", "account", ["client", null]]).flat());
  assert.deepEqual(events.filter(e => e.phase !== "stale"), ["availability", "launch"].map(phase => ({
    phase, account: "signed-out", evaluation: "absent", network: "not-unrestricted",
    eligibility: "unknown", gateReads: 0, visible: false,
    ...(phase === "launch" ? { result: "signed-out", local: {
      openRequests: 0, settingsReady: false, composer: "closed", preparation: "idle", session: "closed" } } : {}),
  })));
});

test("a cancelled, superseded or other window's revision cannot authorize even a recheck", async t => {
  const a = subject(t), b = subject(t);
  const x = await a.guard.availability(), y = await b.guard.availability();
  assert.deepEqual(await b.guard.checkLaunch(x.revision), stale);
  a.guard.revoke();
  assert.deepEqual(await a.guard.checkLaunch(x.revision), stale);
  await b.guard.availability();
  assert.deepEqual(await b.guard.checkLaunch(y.revision), stale);
  assert.equal(a.calls.length, 4);
  assert.equal(b.calls.length, 8);
});

test("Stop while signed out invalidates a pending read and any issued revision without a peer", async t => {
  const { guard, services } = subject(t);
  services.companion.stop = () => assert.fail("no connection was owned");
  const { revision } = await guard.availability();
  await guard.stop();
  assert.deepEqual(await guard.checkLaunch(revision), stale);
  const entered = Promise.withResolvers(), late = Promise.withResolvers();
  services.connection.getAccount = () => { entered.resolve(); return late.promise; };
  const pending = guard.availability();
  await entered.promise;
  await guard.stop();
  assert.deepEqual(await pending, stale);
  late.resolve({ account: null });
  assert.equal(guard.view(), null);
});

for (const change of ["identity", "boundary", "connection", "evaluation", "policy", "login",
  "lost-window", "dispose"]) {
  test(change + " invalidates an in-flight account read", async t => {
    const { guard, services, signals, login, events } = subject(t);
    const { revision } = await guard.availability();
    const entered = Promise.withResolvers(), result = Promise.withResolvers();
    services.connection.getAccount = () => { entered.resolve(); return result.promise; };
    const check = guard.checkLaunch(revision);
    await entered.promise;
    if (change === "login") login.abort();
    else if (change === "lost-window") services.owns = () => false;
    else if (change === "dispose") guard.dispose();
    else signals.get(change)();
    result.resolve({ account: null });
    assert.deepEqual(await check, stale);
    assert.deepEqual(events.map(e => e.phase), ["availability", "stale"]);
    if (change === "dispose") {
      assert.equal(signals.size, 0);
      assert.deepEqual(await guard.availability(), stale);
    }
  });
}

for (const missing of ["disconnected", "pending", "method", "account", "policy", "evaluation"]) {
  test(missing + " stays unknown with no usable revision or diagnostic leakage", async t => {
    const { guard, services, events } = subject(t);
    const fail = () => { throw Error("private diagnostic"); };
    const c = services.connection;
    if (missing === "disconnected") c.getConnectionState = () => "disconnected";
    if (missing === "pending") c.getPendingAccountChange = () => ({});
    if (missing === "method") c.getAuthMethod = fail;
    if (missing === "account") c.getAccount = () => ({});
    if (missing === "policy") services.policy.canUseWebRtc = fail;
    if (missing === "evaluation") services.evaluations.getClientForPrincipal = fail;
    assert.deepEqual(await guard.availability(), { visible: false, status: "unknown" });
    assert.deepEqual(await guard.checkLaunch(undefined), stale);
    assert.doesNotMatch(JSON.stringify(events), /private diagnostic/);
  });
}

test("the verifier rejects missing decisions, visible launchers and incomplete shutdown", async t => {
  // In-memory parser inputs only, generated by the negative unit case above.
  const { guard, events } = subject(t);
  const first = await guard.availability();
  guard.revoke();
  await guard.checkLaunch(first.revision);
  const second = await guard.availability();
  await guard.checkLaunch(second.revision);
  await guard.checkLaunch(second.revision);
  const again = await guard.availability();
  await guard.checkLaunch(again.revision);
  const last = await guard.availability();
  const hadRevision = guard.revoke();
  await guard.checkLaunch(last.revision);
  guard.dispose();
  await guard.availability();
  const lines = [
    "CONDUX_PREFLIGHT_BOUND",
    'CONDUX_PREFLIGHT_CONNECTION {"adapter":"loaded","native":"missing-client","preparation":"missing-owner","surface":"empty","primaryWindow":false}',
    "CONDUX_PREFLIGHT_PORTAL " + JSON.stringify({ portalInterfaces: 1, screenCast: null, remoteDesktop: null,
      pipeWireSocket: false, mutterScreenCast: false, mutterRemoteDesktop: false,
      blocker: "screen-cast-unavailable", consent: "not-requested" }),
    ...events.slice(0, -2).map(event => "CONDUX_PREFLIGHT " + JSON.stringify(event)),
    "CONDUX_PREFLIGHT_ACCESS_LOST " + JSON.stringify({ hadRevision }),
    'CONDUX_PREFLIGHT_PORTAL_CLOSED {"code":0,"reason":"disconnect"}',
    ...events.slice(-2).map(event => "CONDUX_PREFLIGHT " + JSON.stringify(event)),
    "CONDUX_PREFLIGHT_RENDERER hidden", "CONDUX_PREFLIGHT_RELEASED", "CONDUX_PREFLIGHT_DISPOSED 0",
    ...["host", "sandbox"].map((role, i) => "CONDUX_" + role.toUpperCase() + "_TREE " +
      JSON.stringify({ role, monotonic_ms: i, drain_ms: 0, event: "tree_empty" })),
  ];
  const parse = text => verifyHost(text, { preflight: true });
  const text = lines.join("\n");
  assert.deepEqual(parse(text), { host_drain_ms: 0, sandbox_drain_ms: 0 });
  for (const line of lines) assert.throws(() => parse(text.replace(line, "")));
  for (const changed of [text.replace("signed-out", "unknown"), text.replace("absent", "unknown"),
    text.replace('"native":"missing-client"', '"native":"unknown"'),
    text.replace('"surface":"empty"', '"surface":"unconfirmed"'),
    text.replace('"portalInterfaces":1', '"portalInterfaces":0'),
    text.replace('"hadRevision":true', '"hadRevision":false'),
    text.replace('"reason":"disconnect"', '"reason":"timeout"'),
    text.replace("not-unrestricted", "unknown"), text.replace('"visible":false', '"visible":true'),
    text.replace('"gateReads":0', '"gateReads":1'),
    text.replace('"openRequests":0', '"openRequests":1'),
    text.replace('"preparation":"idle"', '"preparation":"pending"'),
    text.replace('"session":"closed"', '"session":"app-ready"'),
    text.replace('"result":"signed-out"', '"result":"local"'),
    text.replace("RENDERER hidden", "RENDERER failed"), text + "\nCONDUX_FIXTURE_CONTEXT_CREATED"]) {
    assert.throws(() => parse(changed));
  }
});

test("host selector matches the quoted managed selector from build 41890", () => {
  const source = readFileSync(new URL("./launch-preflight.cjs", import.meta.url), "utf8");
  const selector = source.match(/^const gate = ("[^"]+");$/m)?.[1];
  // SHA-256 of bytes [3754241,3754260) in the matched Mac bootstrap.
  assert.equal(createHash("sha256").update(selector).digest("hex"),
    "3045a733d2e2d00d0482f3ec9ba487b9cee9b13e7ca79a60afb996bf82474e10");
  assert.deepEqual(source.match(/\.checkGate\([^)]*\)/g), [".checkGate(gate)"]);
  assert.doesNotMatch(source, /getPublishedEvaluations|getAuthToken|getBackendRequestAuth/);
});

test("an incomplete principal or ambiguous null selection yields no usable revision", async t => {
  const { guard, services, events } = subject(t);
  const missing = Object.freeze({});
  services.connection.getCachedAuthenticatedPrincipal = () => missing;
  assert.deepEqual(await guard.availability(), { visible: false, status: "unknown" });
  services.connection.getCachedAuthenticatedPrincipal = () => null;
  services.evaluations.getClientForPrincipal = () => undefined;
  assert.deepEqual(await guard.availability(), { visible: false, status: "unknown" });
  assert.deepEqual(events.map(e => e.eligibility), ["unknown", "unknown"]);
});

test("publication invalidation cancels the waiter without requiring a host read to finish", async t => {
  const { guard, services, events, signals, calls } = subject(t);
  const entered = Promise.withResolvers(), late = Promise.withResolvers();
  services.connection.getAccount = () => { entered.resolve(); return late.promise; };
  const waiting = guard.availability();
  await entered.promise;
  signals.get("evaluation")();
  assert.deepEqual(await waiting, stale);
  late.reject(Error("discarded result"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, [{ phase: "stale", during: "availability" }]);
  assert.deepEqual(calls, ["policy", "method"]);
});

test("superseded completion cannot cancel a newer window revision", async t => {
  const { guard, services } = subject(t);
  const entered = Promise.withResolvers(), late = Promise.withResolvers();
  const previous = services.connection.getAccount;
  services.connection.getAccount = () => { entered.resolve(); return late.promise; };
  const old = guard.availability();
  await entered.promise;
  services.connection.getAccount = previous;
  const fresh = await guard.availability();
  assert.deepEqual(await old, stale);
  late.resolve({ account: null });
  assert.deepEqual(await guard.checkLaunch(fresh.revision), hidden);
});

test("launch revalidation discards a late read at the real five-second deadline",
  { timeout: 9000 }, async t => {
    const { guard, events, calls, services } = subject(t);
    const { revision } = await guard.availability();
    const pending = Promise.withResolvers();
    services.connection.getAccount = () => pending.promise;
    // AbortSignal.timeout is unref'ed. Keep this test process around for it.
    const hold = setTimeout(() => pending.reject(Error("deadline missed")), 8000);
    t.after(() => clearTimeout(hold));
    const start = performance.now();
    assert.deepEqual(await guard.checkLaunch(revision), stale);
    const elapsed = performance.now() - start;
    assert.ok(elapsed >= 4950 && elapsed < 7900);
    const count = calls.length;
    pending.resolve({ account: null });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, count);
    assert.deepEqual(events.map(e => e.phase), ["availability", "stale"]);
    assert.deepEqual(await guard.checkLaunch(revision), stale);
    assert.equal(services.companion.state.openRequests, 0);
  });

// Unit-only, deliberately non-personal values. The only possible outcome
// from this isolated evaluator is false. It is never staged with Codex.
function deniedPublication(t) {
  const fixture = subject(t);
  const { services, calls } = fixture;
  const fields = { userId: "UNIT-USER", accountId: "UNIT-ACCOUNT", expiresAtMs: Date.now() + 60000 };
  const values = { userID: fields.userId, customIDs: { account_id: fields.accountId } };
  const client = {
    getContext() { return { user: structuredClone(values), values: {} }; },
    checkGate(name) { calls.push("gate"); assert.equal(name, "codex-app-skydive"); return false; },
  };
  services.connection.getAuthMethod = () => "chatgpt";
  services.connection.getCachedAuthenticatedPrincipal = () => ({ ...fields });
  services.network.isUnrestricted = () => true;
  services.policy.canUseWebRtc = async () => true;
  services.evaluations.getClient = async () => { calls.push("lookup"); return client; };
  services.evaluations.getClientForPrincipal = principal => {
    calls.push("select");
    assert.deepEqual(principal, fields);
    return client;
  };
  services.evaluations.getReadyClient = () => client;
  return { ...fixture, fields, values, client };
}

test("equal principal values on fresh objects reach the disabled gate on each check", async t => {
  const { guard, events, services, calls } = deniedPublication(t);
  const read = services.connection.getCachedAuthenticatedPrincipal;
  assert.notEqual(read(), read());
  const { revision, ...state } = await guard.availability();
  assert.deepEqual(state, hidden);
  assert.equal(typeof revision, "string");
  assert.deepEqual(await guard.checkLaunch(revision), hidden);
  assert.deepEqual(calls, ["lookup", "select", "gate", "lookup", "select", "gate"]);
  assert.deepEqual(events.map(e => [e.phase, e.eligibility, e.gateReads, e.visible]), [
    ["availability", "disabled", 1, false], ["launch", "disabled", 1, false],
  ]);
  assert.equal(events[1].result, "eligibility");
  assert.doesNotMatch(JSON.stringify([events, state]), /UNIT-|userId|accountId|expiresAtMs/);
});

// In build 41890 a different principal lookup can evict the cached client
// without publishing a new value. Both clients here only return false.
for (const action of ["checkLaunch", "requestScreenPermission", "submit"]) {
  test(action + " cannot cross a silent client replacement for the same principal", async t => {
    const { guard, services, calls, client, events } = deniedPublication(t);
    const { revision } = await guard.availability();
    const replacement = { ...client };
    services.evaluations.getReadyClient = () => replacement;
    services.evaluations.getClient = async () => replacement;
    services.evaluations.getClientForPrincipal = () => replacement;
    assert.deepEqual(await guard[action](revision, "local"), stale);
    assert.deepEqual(calls, ["lookup", "select", "gate"]);
    assert.equal(events.at(-1).phase, "stale");
    assert.deepEqual(await guard.checkLaunch(revision), stale);
    // Only the new availability request may evaluate the replacement.
    assert.equal((await guard.availability()).status, "unavailable");
    assert.deepEqual(calls, ["lookup", "select", "gate", "gate"]);
  });
}

test("an evaluation client replaced during the recheck cannot supply a new decision", async t => {
  const { guard, services, calls, client } = deniedPublication(t);
  const { revision } = await guard.availability();
  services.evaluations.getClient = async () => {
    const replacement = { ...client };
    services.evaluations.getReadyClient = () => replacement;
    services.evaluations.getClientForPrincipal = () => replacement;
    return replacement;
  };
  assert.deepEqual(await guard.checkLaunch(revision), stale);
  assert.deepEqual(calls, ["lookup", "select", "gate"]);
});

test("an absent publication on equal snapshots stays unknown without consulting any gate", async t => {
  const { guard, services, events, calls } = deniedPublication(t);
  services.evaluations.getClient = async () => { calls.push("lookup"); return null; };
  assert.deepEqual(await guard.availability(), { visible: false, status: "unknown" });
  assert.deepEqual(calls, ["lookup"]);
  assert.equal(events[0].evaluation, "absent");
  assert.equal(events[0].eligibility, "unknown");
  assert.equal(events[0].gateReads, 0);
});

for (const key of ["userId", "accountId", "expiresAtMs"]) {
  const change = fields => {
    if (key === "expiresAtMs") fields[key] += 60000;
    else fields[key] += "-CHANGED";
  };
  test(key + " drift during client selection invalidates even a reused mutable object", async t => {
    const { guard, services, fields, calls, client } = deniedPublication(t);
    services.connection.getCachedAuthenticatedPrincipal = () => fields;
    services.evaluations.getClient = async () => { change(fields); return client; };
    assert.deepEqual(await guard.availability(), stale);
    assert.deepEqual(calls, []);
  });
  test(key + " drift between availability and launch discards the revision before another lookup", async t => {
    const { guard, fields, calls } = deniedPublication(t);
    const { revision } = await guard.availability();
    change(fields);
    assert.deepEqual(await guard.checkLaunch(revision), stale);
    assert.deepEqual(calls, ["lookup", "select", "gate"]);
  });
  test(key + " drift during a negative gate read discards the result", async t => {
    const { guard, fields, calls, client, events } = deniedPublication(t);
    client.checkGate = () => { calls.push("gate"); change(fields); return false; };
    assert.deepEqual(await guard.availability(), stale);
    assert.deepEqual(calls, ["lookup", "select", "gate"]);
    assert.deepEqual(events, [{ phase: "stale", during: "availability" }]);
  });
}

for (const invalid of ["expired", "not-finite", "missing-user", "blank-account"]) {
  test(invalid + " principal cannot reach the published client", async t => {
    const { guard, fields, calls } = deniedPublication(t);
    if (invalid === "expired") fields.expiresAtMs = Date.now() - 1;
    if (invalid === "not-finite") fields.expiresAtMs = Infinity;
    if (invalid === "missing-user") delete fields.userId;
    if (invalid === "blank-account") fields.accountId = " ";
    assert.deepEqual(await guard.availability(), { visible: false, status: "unknown" });
    assert.deepEqual(calls, []);
  });
}

for (const initial of [null, undefined]) {
  test("cache transition from " + String(initial) + " during the explicit account read is stale", async t => {
    const { guard, services, events } = subject(t);
    let cached = initial;
    services.connection.getCachedAuthenticatedPrincipal = () => cached;
    services.connection.getAccount = () => {
      cached = initial === null ? undefined : null;
      return { account: null };
    };
    assert.deepEqual(await guard.availability(), stale);
    assert.deepEqual(events, [{ phase: "stale", during: "availability" }]);
  });
}

for (const change of ["publication", "policy", "login", "pending", "ready-client", "user-context", "account-context"]) {
  test(change + " changes during lookup prevent a gate read despite equal principal values", async t => {
    const { guard, services, signals, values, client, calls } = deniedPublication(t);
    services.evaluations.getClient = async () => {
      if (change === "publication") signals.get("evaluation")();
      if (change === "policy") services.network.isUnrestricted = () => false;
      if (change === "login") services.connection.getConfirmedLoginSignal = () => new AbortController().signal;
      if (change === "pending") services.connection.getPendingAccountChange = () => ({});
      if (change === "ready-client") services.evaluations.getReadyClient = () => ({ ...client });
      if (change === "user-context") values.userID += "-CHANGED";
      if (change === "account-context") values.customIDs.account_id += "-CHANGED";
      return client;
    };
    assert.deepEqual(await guard.availability(), stale);
    assert.ok(!calls.includes("gate"));
  });
}

test("a signed-out revision cannot progress to a permission request", async t => {
  const { guard, events, services } = subject(t);
  services.companion.requestScreenPermission = () => assert.fail("unexpected permission handoff");
  const { revision } = await guard.availability();
  assert.deepEqual(await guard.requestScreenPermission(revision), hidden);
  assert.equal(events.at(-1).phase, "screen-permission");
  assert.equal(events.at(-1).result, "signed-out");
  assert.deepEqual(await guard.checkLaunch(revision), stale);
});

test("the native permission action must recheck the gate and cannot reuse a launch revision", async t => {
  const { guard, calls, events, services } = deniedPublication(t);
  services.companion.requestScreenPermission = () => assert.fail("disabled gate reached permission");
  const first = await guard.availability();
  await guard.checkLaunch(first.revision);
  assert.deepEqual(await guard.requestScreenPermission(first.revision), stale);
  const second = await guard.availability();
  assert.deepEqual(await guard.requestScreenPermission(second.revision), hidden);
  assert.equal(events.at(-1).result, "eligibility");
  assert.equal(events.at(-1).gateReads, 1);
  assert.equal(calls.filter(c => c === "gate").length, 4);
});

test("publication loss during the permission check drops the action before native handoff", async t => {
  const { guard, services, signals, calls } = deniedPublication(t);
  const { revision } = await guard.availability();
  const entered = Promise.withResolvers(), late = Promise.withResolvers();
  services.evaluations.getClient = () => { entered.resolve(); return late.promise; };
  const decision = guard.requestScreenPermission(revision);
  await entered.promise;
  signals.get("evaluation")();
  assert.deepEqual(await decision, stale);
  late.resolve(null);
  assert.equal(calls.filter(c => c === "gate").length, 1);
});

test("signed-out or disabled accounts cannot submit, mount a surface or resolve a native owner", async t => {
  for (const make of [subject, deniedPublication]) {
    const { guard, services, events } = make(t);
    let resolved = 0;
    services.desktop = {
      primary: () => { resolved++; return false; },
      current: () => { resolved++; },
      submit: () => assert.fail("unauthorized submit"),
    };
    const { revision, visible } = await guard.availability();
    assert.equal(visible, false);
    assert.equal(guard.view(), null);
    assert.deepEqual(await guard.submit(revision, "private-draft"), hidden);
    assert.deepEqual(await guard.submit(revision, "private-draft"), stale);
    assert.equal(guard.view(), null);
    assert.equal(resolved, 0);
    assert.doesNotMatch(JSON.stringify(events), /private-draft/);
  }
});

test("signed-out and disabled Opens never resolve a desktop operation or consult the transport", async t => {
  for (const make of [subject, deniedPublication]) {
    const { guard, services } = make(t);
    let attempts = 0;
    services.bindFresh = () => { ++attempts; };
    services.openManaged = () => { ++attempts; };
    const { revision } = await guard.availability();
    assert.deepEqual(await guard.checkLaunch(revision), hidden);
    assert.deepEqual(await guard.checkLaunch(revision), stale);
    assert.equal(attempts, 0);
  }
});

test("voice intent cannot connect, prompt or invoke audio on denied or signed-out revisions", async t => {
  for (const make of [subject, deniedPublication]) {
    const { services, guard } = make(t);
    let starts = 0;
    const unexpected = () => { starts++; throw Error("Unexpected Start"); };
    services.desktop = { voiceState: unexpected, startSyntheticVoice: unexpected };
    services.confirmGesture = services.fieldFocused = unexpected;
    const { revision } = await guard.availability();
    assert.deepEqual(await guard.startSyntheticVoice(revision), hidden);
    assert.deepEqual(await guard.startSyntheticVoice(revision), stale);
    assert.equal(starts, 0);
  }
});

test("no signed-out or rejected revision can claim a prior visible voice round or resume a selection", async t => {
  for (const build of [subject, deniedPublication]) {
    const { guard, services } = build(t);
    let calls = 0;
    const forbidden = () => { ++calls; throw Error("No selection allowed"); };
    services.selectPair = services.confirmGesture = forbidden;
    services.desktop = { calculatorTicket: forbidden, verifyCalculatorTicket: forbidden };
    const { revision } = await guard.availability();
    for (const step of ["started", "switching", "first", "second", {}, true]) {
      assert.deepEqual(await guard.chooseVoicePair(revision, step), stale);
    }
    assert.deepEqual(await guard.chooseVoicePair(revision, "available"), hidden);
    assert.equal(calls, 0);
  }
});

test("losing the publication while choosing clips cannot prompt, read files or reuse a revision", async t => {
  const { guard, services, signals } = deniedPublication(t);
  const entered = Promise.withResolvers(), blocked = Promise.withResolvers();
  const { revision } = await guard.availability();
  let reached = 0;
  services.evaluations.getClient = () => { entered.resolve(); return blocked.promise; };
  services.confirmGesture = services.selectPair = () => { reached++; };
  const requested = guard.chooseVoicePair(revision);
  await entered.promise;
  signals.get("evaluation")();
  assert.deepEqual(await requested, stale);
  blocked.resolve(null);
  assert.deepEqual(await guard.chooseVoicePair(revision), stale);
  assert.equal(reached, 0);
});

test("signed-out and denied revisions cannot request microphone permission or mix with another intent", async t => {
  for (const build of [subject, deniedPublication]) {
    const { guard, services } = build(t);
    let reached = 0;
    const forbidden = () => { reached++; return false; };
    services.fieldFocused = services.confirmGesture = forbidden;
    services.desktop = { canUseMicrophone: forbidden, startMicrophone: forbidden,
      connectForMicrophone: forbidden };
    const initial = await guard.availability();
    assert.deepEqual(await guard.connectForMicrophone(initial.revision), hidden);
    assert.deepEqual(await guard.startMicrophone(initial.revision), stale);
    const { revision } = await guard.availability();
    assert.deepEqual(await guard.startMicrophone(revision), hidden);
    assert.deepEqual(await guard.startSyntheticVoice(revision), stale);
    assert.equal(guard.view(), null);
    assert.equal(reached, 0);
  }
});

test("a generated field cannot consume a signed-out or denied revision, or start a permission flow", async t => {
  for (const build of [subject, deniedPublication]) {
    const { guard, services, calls } = build(t);
    const forbidden = () => assert.fail("No field, activation read, chooser or service permitted");
    services.desktop = { fieldIntent: forbidden, fieldView: forbidden, showGeneratedField: forbidden };
    services.confirmGesture = services.fieldFocused = services.companion.requestScreenPermission = forbidden;
    const { revision } = await guard.availability();
    const before = calls.length;
    assert.equal(await guard.showGeneratedField(), false);
    guard.hideGeneratedField();
    assert.equal(calls.length, before);
    assert.equal(guard.view(), null);
    assert.deepEqual(await guard.checkLaunch(revision), hidden);
    guard.dispose();
    assert.equal(await guard.showGeneratedField(), false);
  }
});

test("bad submission arguments cannot invoke account reads or native preparation", async t => {
  const { guard, calls } = subject(t);
  for (const invalid of [null, true, {}, " ", "a".repeat(maximumDraftBytes + 1),
    "🙂".repeat(maximumDraftBytes / 4) + "x", "\ud800"]) {
    assert.deepEqual(await guard.submit("ignored", invalid), { visible: false, status: "invalid-draft" });
  }
  assert.deepEqual(calls, []);
  assert.equal(guard.view(), null);
});

test("publication notifications refresh hidden windows without polling account state", async t => {
  const { guard, calls, signals } = subject(t);
  const current = await guard.watch(-1);
  const changed = guard.watch(current);
  signals.get("evaluation")();
  const next = await changed;
  assert.ok(next > current);
  assert.equal(await guard.watch(current), next);
  const departed = guard.watch(next);
  guard.dispose();
  assert.equal(await departed, null);
  assert.deepEqual(calls, []);
});
