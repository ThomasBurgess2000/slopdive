// No identity, permission result, remote operation, service event or peer.
// Exercise the actual managing components below the account decision.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LinuxCompanion } from "./local-companion.mts";
import { WindowDesktop } from "./window-desktop.mts";
import { launcherLayout } from "./launcher-ui.mjs";
import { desktopApplicationPlan } from "./connection/session.mts";

function local(t, inspect = async () => ({ blocker: null, consent: "not-requested" })) {
  const lost = new AbortController(), login = new AbortController(), cancel = new AbortController();
  const owner = AbortSignal.any([login.signal, lost.signal, cancel.signal]);
  let reads = 0;
  const companion = new LinuxCompanion({
    blocker: null, lost: lost.signal,
    discover() { ++reads; return inspect(); },
    requestScreenPermission() { assert.fail("unrequested chooser"); },
  });
  t.after(() => companion.shutdown());
  const desktop = new WindowDesktop(() => true);
  return { companion, desktop, owner, lost, login, cancel, reads: () => reads,
    open: () => desktop.openManaged(companion, owner, login.signal) };
}

test("a real local desktop opens without an assigned client and a warm open reuses it", async t => {
  const { companion, desktop, owner, login, reads, open } = local(t);
  assert.equal(desktop.current(login.signal), undefined);
  assert.equal(await open(), "local-setup");
  const settings = desktop.localSettings(owner);
  assert.equal(settings.media, desktopApplicationPlan.media);
  assert.equal(settings.portal, "not-requested");
  assert.equal(companion.state.settingsReady, true);
  assert.equal(companion.stage(owner), "local");
  assert.equal(desktop.editLocal(owner, "draft"), true);
  assert.equal(await open(), "local-setup");
  assert.equal(desktop.editLocal(owner, "draft"), false);
  assert.equal(desktop.localSettings(owner), settings);
  assert.equal(reads(), 1);
  assert.equal(desktop.editLocal(new AbortController().signal, "other"), false);
  assert.equal(desktop.canRequest, false);
  assert.equal(companion.requestScreenPermission(owner), "unavailable");
  assert.equal(await desktop.submit(owner, "draft"), "unavailable");
  assert.equal(companion.state.session, "closed");
  assert.equal(companion.state.preparation, "idle");
  assert.equal(desktop.desktopGrant(), undefined);
  assert.equal(desktop.reply(), "");
  assert.deepEqual(launcherLayout("local", false, false),
    { missing: false, expanded: true, composing: false, permission: false, retry: false });
});

for (const loss of ["login", "lost", "cancel"]) {
  test(loss + " preempts cold initialization and prevents late open", async t => {
    const pending = Promise.withResolvers(), entered = Promise.withResolvers();
    const window = local(t, () => { entered.resolve(); return pending.promise; });
    const first = window.open(), second = window.open();
    await entered.promise;
    assert.equal(window.reads(), 1);
    window[loss].abort();
    pending.resolve({ blocker: null, consent: "not-requested" });
    assert.deepEqual(await Promise.all([first, second]), ["retired", "retired"]);
    assert.equal(window.companion.stage(window.owner), "closed");
    assert.equal(window.desktop.editLocal(window.owner, "late"), false);
    assert.equal(window.desktop.localSettings(window.owner), undefined);
  });
}

test("a cold open after close starts with empty local state", async t => {
  const x = local(t);
  await x.open();
  assert.equal(x.desktop.editLocal(x.owner, "sample"), true);
  x.cancel.abort();
  await new Promise(resolve => setImmediate(resolve));
  const next = new AbortController();
  assert.equal(await x.desktop.openManaged(x.companion, next.signal, x.login.signal), "local-setup");
  assert.equal(x.desktop.editLocal(next.signal, "sample"), true);
  assert.equal(x.reads(), 2);
  assert.equal(x.desktop.editLocal(x.owner, "stale"), false);
  next.abort();
});

test("explicit Open reaches the production handoff independently of service registration", () => {
  const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
  assert.match(read("./launcher-ui.mjs"), /target\.checkLaunch\(state\.revision\)/);
  assert.match(read("./launch-host.cjs"), /desktop\.openManaged\(context\.companion, owner, login, binding\)/);
  assert.doesNotMatch(read("./launcher-ui.mjs"), /attachOffer|attachSignedInClient|requestScreenPermission|\.exchange\(/);
  assert.match(read("./launch-preflight.cjs"), /if \(!request\.visible \|\| !this\.#platformReady\(\)\)/);
});
