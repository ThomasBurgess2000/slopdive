import assert from "node:assert/strict";
import { test } from "node:test";
import { LinuxCompanion, LocalDesktop } from "./local-companion.mts";
import { CloseDrain } from "./connection/close.mts";
import { closeWaitMs } from "./connection/outgoing.mts";

test("missing onboarding, missing consent and revoked consent cannot create a desktop", async () => {
  const owner = new AbortController();
  const unavailable = new LinuxCompanion();
  assert.equal(unavailable.state.openRequests, 0);
  assert.equal(await unavailable.open(owner.signal), "native-unavailable");
  assert.equal(unavailable.state.openRequests, 1);
  const native = {
    onboardingComplete: () => false,
    desktopGrant: () => undefined,
    createDesktop: () => assert.fail("unexpected native initialization"),
  };
  const companion = new LinuxCompanion({ provider: native, lost: new AbortController().signal, blocker: null });
  assert.equal(await companion.open(owner.signal), "onboarding");
  native.onboardingComplete = () => true;
  assert.equal(await companion.open(owner.signal), "consent");
  native.desktopGrant = () => AbortSignal.abort();
  assert.equal(await companion.open(owner.signal), "consent");
  owner.abort();
  assert.equal(await companion.open(owner.signal), "retired");
  await companion.shutdown();
  assert.equal(await companion.open(new AbortController().signal), "retired");
});

// Exercise the inner ordering independently. Only local controller signals,
// no host decision, permission, service exchange, reservation or media.
function ordering(t) {
  const calls = [], init = Promise.withResolvers(), prep = Promise.withResolvers();
  const entered = Promise.withResolvers(), preparing = Promise.withResolvers();
  let receive;
  const peer = {
    controller: {
      async open() { calls.push("peer-open"); },
      interruptOutput() { calls.push("mute"); },
      async stopCompanion() { calls.push("peer-stop"); },
      async shutdown() { calls.push("peer-shutdown"); },
      async sampleActivePeer() { assert.fail("unexpected sample"); },
    },
    listen(handler) { receive = handler; },
    submit() { assert.fail("no service ready"); },
  };
  const native = {
    initialize(signal, actions) {
      calls.push("init");
      entered.resolve({ signal, actions });
      return init.promise;
    },
    settingsReady() { return true; },
    prepare() {
      calls.push("prepare");
      preparing.resolve();
      return prep.promise;
    },
    async shutdown() { calls.push("desktop-shutdown"); },
  };
  const desktop = new LocalDesktop(native);
  t.after(() => { init.resolve(); prep.resolve(peer); return desktop.shutdown(); });
  return { desktop, calls, init, prep, entered, preparing, peer, native, notify: e => receive(e) };
}

for (const end of ["stop", "shutdown", "closed", "failed"]) {
  test("empty voice startup never submits and " + end + " releases a transport-only waiter", async t => {
    const { desktop, init, entered, prep, peer, calls, notify } = ordering(t);
    init.resolve();
    prep.resolve(peer);
    await desktop.open();
    const { actions } = await entered.promise;
    assert.equal(await actions.waitForApplication(), false);
    await actions.connect();
    assert.equal(await notify({ kind: "transport-ready" }), "transport-ready");
    let settled = false;
    const waiting = actions.waitForApplication().then(ok => { settled = true; return ok; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    assert.deepEqual(calls, ["init", "prepare", "peer-open"]);
    if (end === "stop" || end === "shutdown") await desktop[end]();
    else await notify({ kind: end });
    assert.equal(await waiting, false);
    assert.equal(await actions.waitForApplication(), false);
  });
}

test("pending open coalesces, local settings do not ready the service, edits do not submit", async t => {
  const { desktop, calls, init, entered } = ordering(t);
  const opening = desktop.open();
  assert.equal(desktop.open(), opening);
  const { actions } = await entered.promise;
  assert.deepEqual(desktop.state, {
    settingsReady: true, composer: "pending", preparation: "idle", session: "closed",
  });
  assert.equal(actions.edit("test"), false);
  assert.equal(await actions.submit(), "ignored");
  assert.throws(() => actions.connect(), /not initialized/);
  init.resolve();
  await opening;
  assert.equal(desktop.state.composer, "visible");
  assert.equal(actions.edit("test"), true);
  await desktop.open();
  assert.equal(actions.edit("test"), false);
  assert.equal(actions.edit("changed"), true);
  assert.deepEqual(calls, ["init"]);
  assert.equal(desktop.state.session, "closed");
});

test("early preparation is single, warm open retains it, submission cannot send on transport alone", async t => {
  const { desktop, init, entered, prep, preparing, peer, calls, notify } = ordering(t);
  const opening = desktop.open();
  const { actions } = await entered.promise;
  const work = actions.prepare();
  assert.equal(actions.prepare(), work);
  await preparing.promise;
  assert.equal(desktop.state.composer, "pending");
  assert.equal(desktop.state.preparation, "pending");
  init.resolve();
  await opening;
  await desktop.open();
  prep.resolve(peer);
  await work;
  assert.equal(desktop.state.preparation, "prepared");
  assert.equal(desktop.state.session, "closed");
  assert.deepEqual(calls, ["init", "prepare"]);
  assert.equal(actions.edit("draft"), true);
  const submit = actions.submit();
  assert.equal(await actions.submit(), "ignored");
  assert.equal(await submit, "pending");
  assert.equal(desktop.state.session, "starting");
  await desktop.open();
  assert.equal(await notify({ kind: "transport-ready" }), "transport-ready");
  assert.equal(await actions.submit(), "pending");
  assert.equal(actions.edit("draft"), false);
  assert.deepEqual(calls, ["init", "prepare", "peer-open"]);
  const closing = desktop.shutdown();
  assert.equal(desktop.shutdown(), closing);
  assert.equal(calls.at(-1), "mute");
  await closing;
  assert.equal(await notify({ kind: "transport-ready" }), "stale");
  assert.deepEqual(calls.slice(3), ["mute", "peer-stop", "peer-shutdown", "desktop-shutdown"]);
  assert.equal(desktop.state.settingsReady, false);
  assert.throws(() => desktop.open(), { name: "AbortError" });
});

test("shutdown during initialization and preparation discards late work and closes its controller", async t => {
  const { desktop, entered, init, prep, preparing, calls, peer } = ordering(t);
  const opening = desktop.open();
  const { actions, signal } = await entered.promise;
  const work = actions.prepare();
  await preparing.promise;
  const closing = desktop.shutdown();
  assert.equal(signal.aborted, true);
  init.resolve();
  prep.resolve(peer);
  await assert.rejects(opening, { name: "AbortError" });
  await assert.rejects(work, { name: "AbortError" });
  await closing;
  assert.deepEqual(calls, ["init", "prepare", "peer-shutdown", "desktop-shutdown"]);
  assert.equal(desktop.state.composer, "closed");
  assert.equal(await actions.submit(), "ignored");
});

// Exercise LocalSession's two local state transitions only. No connection
// response is supplied. The assertion is about when the lifetime is revoked.
for (const path of ["explicit", "revoke during stop", "revoke", "transport only"]) {
  test(path + " clears presentation immediately and gives only explicit ready Stop a close interval", async t => {
    const { desktop, init, entered, prep, peer, native, calls, notify } = ordering(t);
    const drain = Promise.withResolvers();
    const interrupted = [];
    native.clearPresentation = () => calls.push("clear");
    init.resolve();
    prep.resolve(peer);
    await desktop.open();
    const { actions, signal } = await entered.promise;
    peer.controller.interruptOutput = reason => interrupted.push([reason, signal.aborted, calls.at(-1)]);
    peer.controller.stopCompanion = () => { calls.push("peer-stop"); return drain.promise; };
    await actions.connect();
    await notify({ kind: "transport-ready" });
    if (path !== "transport only") await notify({ kind: "app-ready" });
    actions.edit("unsent");
    const scheduled = actions.submit();
    const cancel = path === "revoke";
    const graceful = !cancel && path !== "transport only";
    const closing = cancel ? desktop.shutdown() : desktop.stop();
    try {
      assert.equal(desktop.stop(), closing);
      assert.equal(desktop.state.session, "closing");
      assert.equal(desktop.state.composer, "closed");
      assert.equal(signal.aborted, !graceful);
      assert.deepEqual(interrupted, [[graceful ? "stop" : "shutdown", !graceful, "clear"]]);
      if (path === "revoke during stop") {
        assert.equal(desktop.shutdown(), closing);
        assert.equal(signal.aborted, true);
      }
      if (signal.aborted) await assert.rejects(scheduled, { name: "AbortError" });
      else assert.equal(await scheduled, "pending");
      assert.equal(actions.edit("late"), false);
      assert.equal(await actions.submit(), "ignored");
      assert.equal(await notify({ kind: "closed" }), "stale");
      assert.throws(() => desktop.open());
    } finally { drain.resolve(); }
    await closing;
    assert.equal(signal.aborted, true);
    assert.equal(interrupted.length, 1);
    assert.deepEqual(calls.slice(3), ["clear", "peer-stop", "peer-shutdown", "desktop-shutdown"]);
  });
}

test("a pending submission cannot outlive close or keep shutdown waiting for abort", { timeout: 1500 }, async t => {
  const { desktop, init, entered, prep, peer, notify } = ordering(t);
  const writing = Promise.withResolvers();
  peer.submit = (_draft, signal) => new Promise(resolve => {
    signal.addEventListener("abort", () => resolve(), { once: true });
    writing.resolve();
  });
  init.resolve();
  prep.resolve(peer);
  await desktop.open();
  const { actions } = await entered.promise;
  await actions.connect();
  await notify({ kind: "transport-ready" });
  await notify({ kind: "app-ready" });
  actions.edit("local");
  const submit = actions.submit();
  await writing.promise;
  await Promise.all([desktop.stop(), assert.rejects(submit, { name: "AbortError" })]);
});

// No channel or service exists. Observe the real close deadline on a
// write that cannot finish. Even the local write must remain unconfirmed.
test("one stalled close attempt expires without holding the desktop open", { timeout: closeWaitMs + 1500 }, async t => {
  const { desktop, init, entered, prep, peer, notify } = ordering(t);
  const delayed = Promise.withResolvers();
  init.resolve();
  prep.resolve(peer);
  await desktop.open();
  const { actions, signal } = await entered.promise;
  let attempts = 0, close;
  peer.controller.interruptOutput = reason => {
    assert.equal(reason, "stop");
    close = new CloseDrain(signal, () => { attempts++; return delayed.promise; });
  };
  peer.controller.stopCompanion = async () => { await close.result; };
  await actions.connect();
  await notify({ kind: "transport-ready" });
  await notify({ kind: "app-ready" });
  const finishing = desktop.stop();
  assert.equal(desktop.stop(), finishing);
  assert.equal(attempts, 1);
  await finishing;
  assert.equal(signal.aborted, true);
  delayed.resolve();
  assert.deepEqual(await close.result, { outcome: "deadline", sent: false });
  assert.equal(attempts, 1);
});

test("peer opening can be interrupted, and late acceptance cannot install a listener", async t => {
  const { desktop, entered, init, prep, calls, peer } = ordering(t);
  const started = Promise.withResolvers(), answer = Promise.withResolvers();
  peer.controller.open = () => { started.resolve(); return answer.promise; };
  peer.listen = () => assert.fail("installed a stale event handler");
  const opening = desktop.open();
  const { actions } = await entered.promise;
  init.resolve();
  await opening;
  prep.resolve(peer);
  const start = actions.connect();
  assert.equal(actions.connect(), start);
  await started.promise;
  const closing = desktop.shutdown();
  assert.equal(calls.at(-1), "mute");
  answer.resolve();
  await assert.rejects(start, /Stopped during startup/);
  await closing;
  assert.deepEqual(calls, ["init", "prepare", "mute", "peer-stop", "peer-shutdown", "desktop-shutdown"]);
});

test("absent preparation implementation leaves an initialized local composer without a peer", async t => {
  const { desktop, entered, native, init, calls } = ordering(t);
  delete native.prepare;
  init.resolve();
  await desktop.open();
  const { actions } = await entered.promise;
  actions.edit("draft");
  await assert.rejects(actions.submit(), /Preparation unavailable/);
  assert.equal(desktop.state.session, "closed");
  assert.deepEqual(calls, ["init"]);
});

test("a listener installation failure closes the peer and never submits", async t => {
  const { desktop, init, entered, prep, peer, calls } = ordering(t);
  peer.listen = () => { throw Error("listener unavailable"); };
  init.resolve();
  prep.resolve(peer);
  await desktop.open();
  const { actions } = await entered.promise;
  actions.edit("local");
  await assert.rejects(actions.submit(), /listener unavailable/);
  await desktop.shutdown();
  assert.deepEqual(calls, ["init", "prepare", "peer-open", "mute", "peer-stop",
    "peer-shutdown", "desktop-shutdown"]);
});

// A local controller can fail or report EOF without ever being admitted.
// No test in this group supplies a server, login, grant or service readiness.
for (const terminal of ["failed", "closed"]) {
  test(terminal + " releases before an explicit retry and ignores the old peer", async t => {
    const { desktop, init, native, calls } = ordering(t);
    const handlers = [];
    const finish = Promise.withResolvers(), releasing = Promise.withResolvers();
    let reserved = 0, stopped = 0, released = 0;
    native.prepare = async () => {
      const n = ++reserved;
      return {
        controller: {
          open: async () => {}, interruptOutput() {},
          async stopCompanion() { stopped++; },
          async shutdown() {
            if (n === 1) { releasing.resolve(); await finish.promise; }
            released++;
          },
        },
        listen(receive) { handlers.push(receive); },
        submit: assert.fail,
      };
    };
    init.resolve();
    await desktop.open();
    desktop.edit("local draft");
    assert.equal(await desktop.submit(), "pending");
    const first = handlers[0]({ kind: terminal });
    await releasing.promise;
    assert.equal(desktop.state.session, "closing");
    assert.equal(reserved, 1);
    const retry = desktop.submit();
    assert.equal(await desktop.submit(), "ignored");
    assert.equal(await handlers[0]({ kind: "closed" }), "stale");
    assert.equal(reserved, 1);
    finish.resolve();
    assert.equal(await first, terminal);
    assert.equal(await retry, "pending");
    assert.deepEqual([reserved, stopped, released], [2, 1, 1]);
    assert.equal(await handlers[0]({ kind: "transport-ready" }), "stale");
    assert.equal(await handlers[0]({ kind: "failed" }), "stale");
    assert.equal(desktop.state.session, "starting");
    assert.equal(await handlers[1]({ kind: terminal }), terminal);
    assert.equal(desktop.state.session, "closed");
    assert.equal(desktop.state.preparation, "idle");
    assert.equal(desktop.edit("local draft"), false);
    assert.deepEqual([reserved, stopped, released], [2, 2, 2]);
    await desktop.shutdown();
    assert.equal(calls.at(-1), "desktop-shutdown");
  });
}

test("an interrupted retry cannot reopen a revoked desktop after the old drain", async t => {
  const { desktop, init, peer, prep, notify, calls } = ordering(t);
  const release = Promise.withResolvers();
  peer.controller.shutdown = async () => release.promise;
  init.resolve();
  prep.resolve(peer);
  await desktop.open();
  await desktop.connect();
  const terminal = notify({ kind: "failed" });
  const retry = desktop.connect();
  const closing = desktop.shutdown();
  release.resolve();
  await assert.rejects(retry, { name: "AbortError" });
  await Promise.all([terminal, closing]);
  assert.equal(calls.filter(c => c === "prepare").length, 1);
});

test("a failed preparation or open is never returned as the next attempt", async t => {
  const { desktop, init, native, peer, notify, calls } = ordering(t);
  init.resolve();
  let n = 0;
  native.prepare = async () => {
    if (++n === 1) throw Error("no resource");
    if (n === 2) return { ...peer, controller: { ...peer.controller,
      async open() { throw Error("open rejected"); } } };
    return peer;
  };
  await desktop.open();
  await assert.rejects(desktop.connect(), /no resource/);
  await assert.rejects(desktop.connect(), /open rejected/);
  assert.equal(calls.filter(c => c === "peer-shutdown").length, 1);
  await desktop.connect();
  assert.equal(n, 3);
  assert.equal(await notify({ kind: "transport-ready" }), "transport-ready");
});

test("a failed release blocks retries and surfaces on desktop teardown", async () => {
  let receive, n = 0;
  const desktop = new LocalDesktop({
    settingsReady: () => true, initialize: async () => {}, shutdown: async () => {},
    async prepare() {
      n++;
      return { controller: {
        open: async () => {}, interruptOutput() {}, stopCompanion: async () => {},
        shutdown: async () => { throw Error("cleanup failed"); },
      }, listen(handler) { receive = handler; }, submit: assert.fail };
    },
  });
  await desktop.open();
  await desktop.connect();
  await assert.rejects(receive({ kind: "failed" }), /cleanup failed/);
  assert.throws(() => desktop.connect(), { name: "AbortError" });
  assert.equal(n, 1);
  await assert.rejects(desktop.shutdown(), /cleanup failed/);
});

test("late resource cleanup failure is reported even after cancellation", async () => {
  const prep = Promise.withResolvers(), started = Promise.withResolvers();
  let closed = 0;
  const desktop = new LocalDesktop({
    async initialize() {},
    settingsReady: () => false,
    prepare() { started.resolve(); return prep.promise; },
    async shutdown() { closed++; },
  });
  await desktop.open();
  const preparing = desktop.prepare();
  await started.promise;
  const closing = desktop.shutdown();
  prep.resolve({ controller: { async shutdown() { throw Error("test teardown"); } } });
  await assert.rejects(preparing, { name: "AbortError" });
  await assert.rejects(closing, /Late preparation cleanup failed/);
  assert.equal(closed, 1);
});

test("only the original live onboarding owner may reach the native permission boundary", async () => {
  const owner = new AbortController(), other = new AbortController(), lost = new AbortController();
  let attempts = 0;
  const companion = new LinuxCompanion({
    blocker: null, lost: lost.signal,
    requestScreenPermission() { attempts++; throw Error("unavailable outside private desktop"); },
  });
  assert.equal(companion.requestScreenPermission(owner.signal), "unavailable");
  assert.equal(await companion.open(owner.signal), "onboarding");
  assert.equal(await companion.open(owner.signal), "onboarding");
  assert.equal(await companion.open(other.signal), "owned");
  assert.equal(companion.requestScreenPermission(other.signal), "unavailable");
  assert.equal(attempts, 0);
  assert.equal(companion.requestScreenPermission(owner.signal), "unavailable");
  owner.abort();
  assert.equal(companion.requestScreenPermission(owner.signal), "unavailable");
  assert.equal(await companion.open(other.signal), "onboarding");
  lost.abort();
  assert.equal(companion.requestScreenPermission(other.signal), "unavailable");
  assert.equal(attempts, 1);
  assert.equal(companion.state.session, "closed");
  await companion.shutdown();
});

test("two concurrent opens cannot both take ownership while portal discovery is pending", async () => {
  const first = new AbortController(), second = new AbortController();
  const discovery = Promise.withResolvers();
  const native = { blocker: "discovering", lost: new AbortController().signal, discover: () => discovery.promise };
  const companion = new LinuxCompanion(native);
  const a = companion.open(first.signal), b = companion.open(second.signal);
  native.blocker = null;
  discovery.resolve({ consent: "not-requested" });
  assert.equal(await a, "onboarding");
  assert.equal(await b, "owned");
  await companion.shutdown();
});
