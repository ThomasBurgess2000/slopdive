import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import capture from "./browser-microphone.cjs";

const turn = () => new Promise(resolve => setImmediate(resolve));
const unused = () => assert.fail("Unexpected execution");
function origin(execute = unused) {
  return { session: {}, mainFrame: { url: "app://-/index.html", parent: null, detached: false },
    executeJavaScriptInIsolatedWorld: execute, isDestroyed: () => false };
}

test("no probe on a different origin, subframe, retired document or before needed", async () => {
  for (const invalid of [{ parent: {} }, { detached: true }, { url: "about:blank" },
    { url: "https://-/" }, { url: "app://other/" }, { url: "app://-:4040/" },
    { url: "app://name@-/" }]) {
    let calls = 0;
    const window = origin(() => { calls++; });
    Object.assign(window.mainFrame, invalid);
    const owner = capture.createBrowserCapture(window, unused);
    assert.equal(owner.available, false);
    assert.equal(await owner.request(new AbortController().signal), undefined);
    owner.dispose();
    assert.equal(calls, 0);
  }
  const window = origin();
  delete window.executeJavaScriptInIsolatedWorld;
  assert.equal(capture.createBrowserCapture(window, unused), undefined);
});

test("the passive binary check cannot accept a scalar, JSON, a short probe or a renderer exception", async () => {
  for (const value of [undefined, true, { byteLength: 960 }, new ArrayBuffer(959), new ArrayBuffer(960), Error()]) {
    const calls = [];
    const owner = capture.createBrowserCapture(origin((world, scripts, gesture) => {
      calls.push({ world, scripts, gesture });
      if (value instanceof Error) throw value;
      return value;
    }), unused);
    assert.equal(calls.length, 0);
    assert.equal(owner.available, false);
    await turn();
    assert.equal(owner.available, false);
    assert.equal(owner.microphoneGrant, undefined);
    assert.equal(await owner.request(new AbortController().signal), undefined);
    for (const { world, scripts, gesture } of calls) {
      assert.equal(world, 10333);
      assert.equal(gesture, false);
      assert.doesNotMatch(scripts[0].code, /getUserMedia\(|new AudioContext|acquire\(/);
    }
    assert.equal(calls.length, 2); // initial probe plus cleanup
    owner.dispose();
  }
});

test("no pending work can move to a replacement frame or session", async () => {
  for (const retire of [w => { w.mainFrame = { ...w.mainFrame }; }, w => { w.session = {}; },
    w => { w.mainFrame.detached = true; }, w => { w.isDestroyed = () => true; },
    w => { w.isDestroyed = () => { throw Error("gone"); }; }]) {
    const pending = Promise.withResolvers();
    let calls = 0;
    const window = origin(() => { calls++; return pending.promise; });
    const owner = capture.createBrowserCapture(window, unused);
    assert.equal(owner.available, false);
    retire(window);
    pending.resolve(undefined);
    await turn();
    assert.equal(owner.available, false);
    assert.equal(owner.microphoneGrant, undefined);
    assert.equal(await owner.request(new AbortController().signal), undefined);
    owner.dispose();
    assert.equal(calls, 1);
  }
});

test("isolated gate rejects page events and removes both page and window listeners", async () => {
  const listeners = new Map();
  const addEventListener = (name, fn) => listeners.set(name, fn);
  const removeEventListener = (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); };
  const target = { addEventListener, removeEventListener };
  const context = { window: target, document: target };
  await runInNewContext("(" + capture.installGate.toString() + ")(() => true, 'local')", context);
  listeners.get("click")({ isTrusted: false, button: 0 });
  assert.equal(context.__privateMicGate.take(), false);
  assert.equal(await capture.acquire("local", "local", () => false, unused, unused), false);
  context.__privateMicGate.dispose();
  assert.equal(context.__privateMicGate, undefined);
  assert.equal(listeners.size, 0);
});

test("a late frame after cancellation or a stalled read is erased", async () => {
  for (const cancel of [true, false]) {
    const pending = Promise.withResolvers(), timer = new AbortController();
    const read = capture.bounded(pending.promise, timer.signal, cancel ? 5000 : 10);
    if (cancel) timer.abort();
    await assert.rejects(read, /retired/);
    const late = new Uint8Array(960).fill(11);
    pending.resolve(late.buffer);
    await turn();
    assert.equal(late.some(Boolean), false);
  }
});

test("only fresh, exact, privately copied 10 ms blocks survive the worklet clock check", () => {
  for (const [stamp, valid] of [[0.99, true], [0.90, false], [1.01, false], [NaN, false]]) {
    const data = new Uint8Array(968).fill(73);
    new DataView(data.buffer).setFloat64(0, stamp, true);
    const block = capture.consumeBlock(data.buffer, 1);
    assert.ok(data.every(v => v === 0));
    if (!valid) assert.equal(block, null);
    else {
      assert.equal(block.byteLength, 960);
      assert.ok(new Uint8Array(block).every(v => v === 73));
    }
  }
  assert.equal(capture.consumeBlock(new ArrayBuffer(960), 1), null);
});

test("the patched window owns the sole provider, with no page audio RPC or permission setter", () => {
  const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
  assert.match(read("launch-host.cjs"), /interactive && voicePermitted\(\) \?\s+require\("\.\/browser-microphone\.cjs"\)\.createBrowserCapture\(origin, foreground,\s+stage => context\.chooser/);
  const code = read("browser-microphone.cjs");
  assert.equal(code.match(/getUserMedia\(/g)?.length, 1);
  assert.doesNotMatch(code, /ipcRenderer|ipcMain|setPermission|window\.postMessage|enumerateDevices|MediaRecorder|fetch\(|console\./);
  assert.match(code, /executeJavaScriptInIsolatedWorld\(WORLD, \[\{ code \}\], false\)/);
  assert.match(code, /status\.state !== "granted"/);
});
