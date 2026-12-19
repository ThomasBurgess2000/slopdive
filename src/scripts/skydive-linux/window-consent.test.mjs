// Refusal and lifecycle tests only. No account, portal request or peer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { WindowAccess } from "./window-consent.cjs";
import { attachSignedInClient } from "./launch-host.cjs";

test("diagnostic and observer builds reject client registration before inspecting any client", () => {
  const origin = {};
  const access = new Map([[origin, { attach() { assert.fail("unexpected registration"); } }]]);
  for (const mode of ["diagnostic", "observe", "closed"]) {
    assert.throws(() => attachSignedInClient({ access, [mode]: true }, origin, undefined, undefined),
      /cannot accept/);
  }
  assert.throws(() => attachSignedInClient({ access }, {}, undefined, undefined), /cannot accept/);
});

test("a missing product operation cannot resolve a wrapper, signal readiness or acquire consent", async () => {
  const login = new AbortController(), owner = new AbortController();
  const slot = new WindowAccess({
    current: () => assert.fail("owner read"),
    getFetchWrapper: () => assert.fail("transport read"),
    attachOffer: () => assert.fail("client registration"),
    changed: () => assert.fail("readiness published"),
    chooser: { start: () => assert.fail("permission request") },
  });
  assert.equal(slot.bindFresh(login.signal, undefined, undefined, owner.signal), undefined);
  assert.equal(slot.current(login.signal), undefined);
  await slot.dispose();
});

test("missing or revoked login, client and window cannot establish an assignment", async () => {
  const login = new AbortController(), portal = new AbortController();
  const slot = new WindowAccess({
    connection: {
      getConfirmedLoginSignal: () => login.signal, getConnectionState: () => "connected",
      getPendingAccountChange: () => null, getCachedAuthenticatedPrincipal: () => undefined,
    },
    current: () => true, lost: portal.signal, changed: () => assert.fail("no live assignment"),
  });
  for (const client of [undefined, {}, { revoked: AbortSignal.abort(), exchange: () => assert.fail() }]) {
    assert.throws(() => slot.attach(login.signal, client), /current signed-in window/);
  }
  const noAccount = { revoked: new AbortController().signal, exchange: () => assert.fail("no exchange") };
  assert.throws(() => slot.attach(login.signal, noAccount), /No confirmed principal/);
  assert.throws(() => slot.attach(new AbortController().signal, noAccount), /current signed-in window/);
  login.abort();
  assert.throws(() => slot.attach(login.signal, noAccount), /current signed-in window/);
  assert.equal(slot.current(login.signal), undefined);
  await slot.dispose();
  await slot.dispose();
  assert.throws(() => slot.attach(login.signal, noAccount), /current signed-in window/);
});

test("an absent or replaced publication cannot register a window operation", async () => {
  const login = new AbortController(), portal = new AbortController();
  const evaluator = Object.freeze({});
  const evaluations = { getReadyClient: () => null, getClientForPrincipal: () => evaluator };
  const slot = new WindowAccess({
    connection: {
      getConfirmedLoginSignal: () => login.signal, getConnectionState: () => "connected",
      getPendingAccountChange: () => null,
      getCachedAuthenticatedPrincipal: () => ({
        accountId: "UNIT-ACCOUNT", userId: "UNIT-USER", expiresAtMs: 4102444800000,
      }),
    },
    evaluations, current: () => true, lost: portal.signal, changed: () => assert.fail("no assignment"),
  });
  const unavailable = { revoked: new AbortController().signal, exchange: () => assert.fail("no exchange") };
  const attach = () => slot.attach(login.signal, unavailable);
  assert.throws(attach, /No current configuration client/);
  evaluations.getReadyClient = () => ({});
  assert.throws(attach, /No current configuration client/);
  evaluations.getReadyClient = () => evaluator;
  evaluations.getClientForPrincipal = () => {
    evaluations.getReadyClient = () => null;
    return evaluator;
  };
  assert.throws(attach, /No current configuration client/);
  assert.equal(slot.current(login.signal), undefined);
  await slot.dispose();
});

test("the trusted registration and grant cannot be supplied through renderer RPC", () => {
  const source = name => readFileSync(new URL(name, import.meta.url), "utf8");
  const host = source("launch-host.cjs");
  const rpc = host.slice(host.indexOf("class Availability"), host.indexOf("const services ="));
  assert.match(host, /access\.set\(origin, access\)/);
  assert.match(rpc, /setup\(revision\) \{ return guard\.requestScreenPermission\(revision\); \}/);
  for (const code of [rpc, source("renderer-patch.mjs"), source("launcher-ui.mjs")]) {
    assert.doesNotMatch(code, /attachSignedInClient|attachOffer|createDesktopOffer|bindFresh|fetchWrapper|expectedPrincipal|WindowAccess|\.desktopGrant\(|\.onboardingComplete\(|\.exchange\(|portal-consent\.py/i);
  }
  const helper = source("portal-consent.py");
  assert.doesNotMatch(helper, /OpenPipeWireRemote|NotifyPointer|NotifyKeyboard|SelectDevices|\.do_action\(|\.get_text\(/);
  assert.match(helper, /not request\.selected or not live\(\)/);
  assert.match(helper, /wait_for\(invalid,/);
  assert.match(source("run-host.mjs"), /stageConsent = launcherOnly && privatePortal/);
});
