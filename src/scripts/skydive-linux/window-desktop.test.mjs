// No positive identity, permission, service events or UI controls in these checks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stageConnection } from "./connection/stage.mjs";
import { WindowDesktop, latestAttempt, verifyDisconnected } from "./window-desktop.mts";
import { createLauncher, launcherLayout } from "./launcher-ui.mjs";

test("setup-only can expand its explanation but never accepts a draft or offers consent", () => {
  for (const expanded of [false, true]) {
    assert.deepEqual(launcherLayout("setup-only", expanded, undefined),
      { missing: true, expanded, composing: false, permission: false, retry: false });
  }
  assert.equal(launcherLayout("unavailable", false, undefined), null);
  assert.equal(launcherLayout("setup-only", true, true, "unavailable").retry, false);
  assert.equal(launcherLayout("onboarding", false, false, "selected").retry, true);
  assert.equal(launcherLayout("onboarding", false, false, "unavailable").retry, true);
  assert.equal(launcherLayout("onboarding", false, true, "declined").permission, true);
  assert.equal(launcherLayout("onboarding", false, false, "missing-media").retry, false);
  assert.equal(launcherLayout("onboarding", false, false, "missing-portal").retry, false);
});

test("host consumes the actual session adapter and missing-owner rejection", async () => {
  await verifyDisconnected();
  const owner = new AbortController();
  const window = new WindowDesktop(() => false);
  assert.equal(window.current(owner.signal), undefined);
  assert.equal(window.onboardingComplete(), false);
  assert.equal(window.desktopGrant(), undefined);
  assert.equal(window.canRequest, false);
  assert.throws(() => window.requestScreenPermission(owner.signal), /unavailable/);
  assert.throws(() => window.createDesktop(), /unavailable/);
  assert.equal(await window.submit(owner.signal, "local"), "unavailable");
  assert.equal(window.reply(), "");
  assert.equal(window.fieldIntent(owner.signal), undefined);
  assert.equal(window.fieldView(owner.signal), undefined);
  assert.equal(await window.showGeneratedField(owner.signal, {}, () => assert.fail()), false);
  window.hideGeneratedField();
  assert.equal(window.fieldView(owner.signal), undefined);
  assert.equal(latestAttempt({}), undefined);
});

test("non-primary, retired and malformed bindings do not resolve a session", () => {
  const login = new AbortController();
  let calls = 0;
  const hidden = new WindowDesktop(() => false, () => { calls++; });
  assert.equal(hidden.current(login.signal), undefined);
  assert.equal(calls, 0);
  const current = new WindowDesktop(() => true, () => {
    calls++;
    return { login: login.signal, client: { revoked: AbortSignal.abort() } };
  });
  assert.equal(current.current(login.signal), undefined);
  login.abort();
  assert.equal(current.current(login.signal), undefined);
  assert.equal(calls, 1);
  assert.equal(new WindowDesktop(() => { throw Error("gone"); }).primary(), false);
});

test("generated voice requires its own Start, current grant and matched application barrier, never a draft", async () => {
  const desktop = new WindowDesktop(() => false);
  const signal = AbortSignal.abort();
  assert.equal(desktop.voiceState(signal), undefined);
  assert.equal(await desktop.startSyntheticVoice(signal, () => assert.fail()), false);
  const code = WindowDesktop.prototype.startSyntheticVoice.toString();
  assert.match(code, /await actions\.connect\(\)[\s\S]+await actions\.waitForApplication\(\)[\s\S]+await voice\.sessionOwner\.startSyntheticVoice\(voice\.grant\)/);
  assert.doesNotMatch(code, /\.submit\(|\.edit\(|getUserMedia|draft/);
  const ui = createLauncher.toString();
  assert.match(ui, /command === "voice" \? target\.startSyntheticVoice\(state\.revision\)/);
  assert.doesNotMatch(ui, /getUserMedia|MediaRecorder|\.play\(/);
});

test("a continuation has no fallback connection and cannot inherit an unobserved reply", async () => {
  const desktop = new WindowDesktop(() => false);
  const owner = new AbortController().signal;
  assert.equal(desktop.calculatorTicket(owner), undefined);
  assert.equal(await desktop.verifyCalculatorTicket(owner, {}), false);
  assert.equal(await desktop.startManualVoice(owner, "first", assert.fail), false);
  const start = WindowDesktop.prototype.startManualVoice.toString();
  assert.equal(start.match(/actions\.connect\(/g)?.length, 1);
  assert.match(start, /if \(step === "first" && !trial.sameSession\) await actions\.connect\(\)/);
  assert.match(start, /waitForApplication\(\)[\s\S]+trial\.play\(step/);
  const read = WindowDesktop.prototype.readReply.toString();
  assert.match(read, /const confirmVisible = served\?\.\(\)/);
  assert.match(read, /state === "observed"[\s\S]*row\.source === "voice"[\s\S]*row\.kind === "content" && row\.candidate[\s\S]*confirmVisible\(\)/);
  assert.doesNotMatch(createLauncher.toString(), /\bcalculatorTicket\b|\bconfirmVisible\b|continueToCalculator/);
});

test("only the private owner can see the original live grant and Stop retires its lookup", () => {
  // Verify the construction contract without fabricating a portal selection,
  // an authorized desktop or application readiness.
  const source = readFileSync(new URL("./window-desktop.mts", import.meta.url), "utf8");
  const start = source.indexOf("createDesktop(): Desktop");
  const create = source.slice(start, source.indexOf("get active()", start));
  assert.match(create, /grant = this\.desktopGrant\(\)/);
  assert.match(create, /!retired && surface\.#owner === owner && surface\.#live\(\) === binding/);
  assert.match(create, /!grant\.aborted && surface\.desktopGrant\(\) === grant/);
  assert.match(create, /const windowClient: SignedInClient & \{ readonly desktopGrant: AbortSignal \| undefined \} = \{[^}]+get desktopGrant\(\) \{ return live\(\) \? grant : undefined; \}/);
  assert.match(create, /new LinuxSessionOwner\(windowClient,/);
  assert.match(create, /revoked: AbortSignal\.any\(\[client\.revoked, owner, grant\]\)/);
  assert.match(create, /const retire = \(\) => \{\s*retired = true;/);
  assert.match(create, /clearPresentation: retire/);
  assert.match(create, /addEventListener\("abort", retire,/);
  assert.match(create, /async shutdown\(\) \{\s*retire\(\)/);
  assert.doesNotMatch(create, /\.openSyntheticSurface\(/);
  const host = readFileSync(new URL("./launch-host.cjs", import.meta.url), "utf8");
  const rpc = host.slice(host.indexOf("class Availability"), host.indexOf("const services ="));
  for (const code of [rpc, createLauncher.toString()])
    assert.doesNotMatch(code, /desktopGrant|openSyntheticSurface|\.pixels\(/);
});

test("fresh staging loads the real disconnected adapter without test artifacts", async t => {
  const dir = await mkdtemp("/tmp/condux-staged-connection-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await stageConnection(dir);
  const modules = await readdir(join(dir, "connection"));
  for (const name of ["session", "owner", "native-peer", "decoder", "presenter", "channel", "receiver", "outgoing", "close"]) {
    assert.ok(modules.includes(name + ".mjs"));
  }
  assert.ok(!modules.some(name => /test|fixture/.test(name)));
  const { preparePeer, passiveText } = await import(pathToFileURL(join(dir, "connection/session.mjs")));
  const output = { textContent: "" };
  await assert.rejects(preparePeer(undefined, passiveText(output))(new AbortController().signal),
    /Native Skydive session owner unavailable/);
  assert.equal(output.textContent, "");
  await assert.rejects(stageConnection(dir), { code: "EEXIST" });
});

test("generated field uses explicit intent and exposes neither the grant nor an input API", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const source = read("window-desktop.mts");
  const host = read("launch-host.cjs");
  const guard = read("launch-preflight.cjs");
  const ui = createLauncher.toString();
  const rpc = host.slice(host.indexOf("class Availability"), host.indexOf("const services ="));
  assert.equal(source.match(/\.openSyntheticSurface\(/g)?.length, 1);
  assert.match(source, /field\.sessionOwner\.openSyntheticSurface\(field\.grant\)/);
  assert.match(source, /event\.kind === "clear"[\s\S]+?surface\.hideGeneratedField\(\)/);
  assert.match(source, /field\.ticket !== ticket[\s\S]+?this\.#withdraw\(field, handle/);
  assert.match(source, /bytes\.length !== 640 \* 64/);
  assert.match(source, /this\.#field === field\) field\.withdrawOwner/);
  assert.match(host, /navigator\.userActivation\.isActive && document\.hasFocus\(\)/);
  assert.match(host, /origin\.on\("blur", blur\)/);
  assert.match(host, /origin\.removeListener\("blur", blur\)/);
  assert.match(guard, /companion\.state\.session === "app-ready"/);
  assert.match(guard, /active !== true \|\| !valid\(\)[\s\S]+?desktop\.showGeneratedField/);
  assert.match(ui, /if \(!event\.isTrusted\) return;[\s\S]*void act\(command\)/);
  assert.match(ui, /window\.addEventListener\("blur", withdraw\)/);
  assert.match(rpc, /showGeneratedField\(\) \{ return guard\.showGeneratedField\(\); \}/);
  assert.match(rpc, /hideGeneratedField\(\) \{ guard\.hideGeneratedField\(\); \}/);
  for (const code of [rpc, ui])
    assert.doesNotMatch(code, /openSyntheticSurface|desktopGrant|\.pixels\(|\.click\(|\.insert\(|\.key\(|\.surface\(/);
});

test("the user surface is passive and host RPC never exposes the receiver", () => {
  const ui = createLauncher.toString();
  assert.match(ui, /host\.setAttribute\("data-codex-character-input-boundary", ""\)/);
  assert.doesNotMatch(ui, /stopImmediatePropagation|stopPropagation/);
  assert.match(ui, /if \(!event.isTrusted \|\| event.repeat.*data-voice/);
  assert.match(ui, /window\.removeEventListener\("keydown", shortcut, true\)/);
  assert.match(ui, /ui\.output\.textContent = reply/);
  assert.match(ui, /event\.isTrusted/);
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|eval\(|executeJavaScript|document\.write/);
  const binding = readFileSync(new URL("./launch-host.cjs", import.meta.url), "utf8");
  const rpc = binding.slice(binding.indexOf("class Availability"), binding.indexOf("const services ="));
  assert.doesNotMatch(rpc, /latestAttempt|\.evidence|orderedPairMatched|lastClose|closeAcknowledged/);
  assert.doesNotMatch(ui, /latestAttempt|\.evidence|orderedPairMatched|lastClose|closeAcknowledged/);
  assert.match(rpc, /guard\.submit\(revision, text\)/);
  assert.match(rpc, /stop\(\) \{ return userStop\(\); \}/);
  // Both Stop controls still return the original drain. No ticket, UI
  // callback or external URL handler ever crosses the RPC boundary.
  assert.match(binding, /function userStop\(\) \{[^]*?const stopping = guard\.stop\(\);\s+if \(ticket\) void invite\.afterStop\(stopping, ticket\);\s+return stopping;/);
  assert.match(binding, /void userStop\(\)\.finally\(\(\) => guard\.invalidate\(\)\)/);
  assert.doesNotMatch(rpc, /stopTicket|openExternal|afterStop/);
  assert.match(rpc, /cancel\(\) \{ guard\.revoke\(\); \}/);
  assert.match(ui, /command === "stop"[\s\S]*?remove\(\);\s+try \{ await target\.stop\(\)/);
  assert.doesNotMatch(rpc, /\.message\(|\.answer\(|\.receipt\(|\.reserve\(|\.listen\(|\.prepare\(|\.grant\(|\.bind\(/);
});

test("a view resolving after pagehide is discarded before examining presentation data", async () => {
  const { runInNewContext } = await import("node:vm");
  const page = new EventTarget();
  const make = runInNewContext("(" + createLauncher.toString() + ")", { window: page, clearTimeout });
  const entered = Promise.withResolvers(), late = Promise.withResolvers();
  let inspected = false, stopped = 0;
  const ui = make({
    availability: async () => ({ get visible() { inspected = true; return false; },
      get notice() { inspected = true; return "checking"; } }),
    view() { entered.resolve(); return late.promise; },
    async cancel() { stopped++; },
  });
  const work = ui.refresh();
  await entered.promise;
  page.dispatchEvent(new Event("pagehide"));
  late.resolve(null);
  await work;
  assert.equal(inspected, false);
  assert.equal(stopped, 1);
});

test("a later hidden revision wins over a slow view without reading the old state", async () => {
  const { runInNewContext } = await import("node:vm");
  const make = runInNewContext("(" + createLauncher.toString() + ")", { window: new EventTarget(), clearTimeout });
  const entered = Promise.withResolvers(), late = Promise.withResolvers();
  let previous = true, inspected = false;
  const ui = make({
    availability: async () => previous ? { get visible() { inspected = true; return false; },
      get notice() { inspected = true; return "account"; } } : { visible: false },
    view() { if (!previous) return null; entered.resolve(); return late.promise; },
    async cancel() {},
  });
  const work = ui.refresh();
  await entered.promise;
  previous = false;
  await ui.refresh();
  late.resolve(null);
  await work;
  assert.equal(inspected, false);
});

test("hidden launcher waits for a host invalidation and never schedules account polling", async () => {
  const { runInNewContext } = await import("node:vm");
  const page = new EventTarget();
  const make = runInNewContext("(" + createLauncher.toString() + ")", {
    window: page, clearTimeout, setTimeout: () => assert.fail("unexpected timer"),
  });
  let reads = 0, waits = 0, cancels = 0;
  const ui = make({
    async desktopAccess() {},
    async watch(epoch) { if (epoch === -1) return 0; return ++waits === 1 ? 1 : null; },
    async availability() { reads++; return { visible: false }; },
    async view() { return null; },
    async cancel() { cancels++; },
  });
  await ui.start();
  assert.equal(reads, 2);
  assert.equal(cancels, 1);
});

test("an unavailable host view cancels immediately without a graceful close or a new read", async () => {
  const { runInNewContext } = await import("node:vm");
  const page = new EventTarget();
  const make = runInNewContext("(" + createLauncher.toString() + ")", { window: page, clearTimeout });
  const calls = [];
  const ui = make({
    async desktopAccess() {},
    async watch(epoch) { calls.push("watch"); return epoch === -1 ? 0 : null; },
    async availability() { calls.push("read"); return { visible: false }; },
    async view() { throw Error("retired window"); },
    async cancel() { calls.push("cancel"); },
    async stop() { calls.push("unexpected graceful close"); },
  });
  await ui.start();
  assert.deepEqual(calls, ["watch", "read", "cancel", "watch", "cancel"]);
});
