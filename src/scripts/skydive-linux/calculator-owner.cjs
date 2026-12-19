"use strict";

// One disposable child per selected pair or explicit voice attempt. No listener,
// transport forwarding, application selector or raw input interface.
const { spawn, spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const inputs = require("./trial-input.cjs");
const buttons = ["launch", ..."0123456789*="];
const size = 640 * 360;
const header = 13; // generation, launch state, monotonic nanoseconds

class CalculatorOwner {
  #process;
  #channel;
  #cancel = new AbortController();
  #pending;
  #generation = 0;
  #lastCapture = 0n;
  #frame;
  #product;
  #closed = Promise.withResolvers();
  #timer;
  #failed = false;
  #parent;
  #report;

  get signal() { return this.#cancel.signal; }
  get product() { return this.signal.aborted ? undefined : this.#product; }
  get closed() { return this.#closed.promise; }

  constructor(parent, report = () => {}) {
    parent.throwIfAborted();
    this.#report = report;
    this.#parent = parent;
    const child = this.#process = spawn("/usr/bin/python3", ["-IB", join(__dirname, "calculator-sandbox.py")], {
      stdio: ["ignore", "ignore", "ignore", "pipe"], env: {}, cwd: "/tmp",
    });
    this.#channel = child.stdio[3];
    child.on("error", () => { report("spawn"); this.#fail(); });
    this.#channel.on("error", this.#fail);
    this.#channel.on("data", chunk => {
      if (this.signal.aborted) return;
      const pending = this.#pending;
      if (!pending || pending.offset + chunk.length > pending.buffer.length) return this.#fail();
      chunk.copy(pending.buffer, pending.offset);
      pending.offset += chunk.length;
      if (pending.image && pending.offset >= 5) {
        const open = pending.buffer[4];
        if (open > 1) return this.#fail();
        pending.length = header + (open ? 12 : 1) * 8 + size;
      }
      if (pending.offset > pending.length) return this.#fail();
      if (pending.offset === pending.length) {
        this.#pending = undefined;
        pending.resolve(pending.buffer);
      }
    });
    child.once("close", code => {
      clearTimeout(this.#timer);
      const expected = this.signal.aborted;
      if (!expected || code !== 0)
        report(Number.isInteger(code) && code >= 0 && code <= 255 ? "exit-" + code : "signal");
      this.#cancel.abort();
      this.#frame = undefined;
      this.#pending?.reject(Error("Private Calculator closed"));
      this.#pending = undefined;
      parent.removeEventListener("abort", this.#retire);
      this.#closed.resolve(expected && !this.#failed && code === 0);
    });
    parent.addEventListener("abort", this.#retire, { once: true });
  }

  #fail = () => { this.#failed = true; this.#retire(); };

  #retire = () => {
    if (this.signal.aborted) return;
    this.#cancel.abort();
    this.#frame = undefined;
    this.#pending?.reject(Error("Retired Calculator"));
    this.#pending = undefined;
    this.#channel.end();
    this.#timer = setTimeout(() => {
      if (this.#process.exitCode === null) {
        this.#failed = true;
        this.#process.kill("SIGKILL");
      }
    }, 4500);
  };

  close() { this.#retire(); return this.closed; }

  async #request(code, signal) {
    if (this.signal.aborted || this.#pending || signal.aborted) throw Error("No current observation");
    const bytes = Buffer.alloc(5);
    bytes[0] = code;
    bytes.writeUInt32BE(code ? this.#generation : 0, 1);
    const wait = Promise.withResolvers();
    const limit = code ? (code === buttons.length ? 5 : 1) : header + 12 * 8 + size;
    this.#pending = { ...wait, image: !code, offset: 0, length: limit, buffer: Buffer.alloc(limit) };
    const timeout = setTimeout(() => { this.#report("timeout"); this.#fail(); }, 6000);
    // A request can use the parent signal itself. EventTarget deduplicates
    // identical callbacks, so removing that listener would disarm Stop.
    if (signal !== this.#parent) signal.addEventListener("abort", this.#retire, { once: true });
    try {
      this.#channel.write(bytes);
      const reply = await wait.promise;
      signal.throwIfAborted();
      this.signal.throwIfAborted();
      return reply;
    } finally {
      clearTimeout(timeout);
      if (signal !== this.#parent) signal.removeEventListener("abort", this.#retire);
    }
  }

  async observe(signal) {
    this.#frame = undefined;
    const before = process.hrtime.bigint();
    const bytes = await this.#request(0, signal);
    const capturedNs = bytes.readBigUInt64BE(5);
    if (bytes.readUInt32BE(0) !== ++this.#generation || capturedNs < before ||
        capturedNs > process.hrtime.bigint() || capturedNs <= this.#lastCapture) {
      this.#report("clock");
      this.#fail();
      throw Error("Stale Calculator frame");
    }
    this.#lastCapture = capturedNs;
    const open = bytes[4] === 1;
    const keys = open ? buttons.slice(1) : buttons.slice(0, 1);
    const map = {};
    let offset = header;
    for (const key of keys) {
      map[key] = Object.freeze([0, 2, 4, 6].map(i => bytes.readUInt16BE(offset + i)));
      offset += 8;
    }
    const pixels = new Uint8Array(bytes.subarray(offset, offset + size));
    return this.#frame = Object.freeze({ open, pixels, buttons: Object.freeze(map), capturedNs });
  }

  async press(frame, button, signal, correction = false) {
    if (this.signal.aborted || signal.aborted || !this.#frame || frame !== this.#frame ||
        !buttons.includes(button) || !Object.hasOwn(frame.buttons, button)) return false;
    if (correction && (this.product === undefined || !/^[0-9]$/.test(button))) return false;
    this.#frame = undefined;
    this.#product = undefined;
    const reply = await this.#request(correction ? buttons.length + 1 + Number(button) :
      buttons.indexOf(button) + 1, signal);
    if (reply[0] !== 1 || this.signal.aborted || signal.aborted) return false;
    if (button === "=") {
      const number = reply.readUInt32BE(1);
      if (number > 9999 * 9999) return false;
      this.#product = String(number);
    }
    return true;
  }
}
// A missing dependency affects only this opt-in path. Keep the default
// synthetic voice entry independent of GTK, Xvfb and private files.
function available() {
  return existsSync("/fixture-calculator") && existsSync("/usr/bin/gnome-calculator") &&
    spawnSync("/usr/bin/python3", ["-IB", join(__dirname, "calculator-sandbox.py"), "--dependencies"],
      { env: {}, stdio: "ignore", timeout: 6500 }).status === 0;
}

// Called only by trusted owners. The voice guest never mounts clip files.
function openFixture(context, lifetime) {
  if (context.closed || lifetime.aborted) return;
  const fixture = new CalculatorOwner(lifetime, stage => context.chooser?.report?.("trial-" + stage));
  const drain = fixture.closed.then(clean => { if (!clean) context.drainFailed = true; })
    .finally(() => context.drains.delete(drain));
  context.drains.add(drain);
  return fixture;
}

// The only path from the actual main-process window to a clip selection.
// This runs below a revalidated user gesture and current desktop grant.
async function selectPair(context, origin, owner, { current, ticket, verify, signal }) {
  const report = stage => context.chooser?.report?.("trial-" + stage);
  if (signal.aborted || !available() || !current()) return false;
  const { BrowserWindow, dialog } = require("electron");
  const parent = BrowserWindow.fromWebContents(origin);
  if (!parent || parent.isDestroyed() || !parent.isFocused()) return false;
  const grant = owner.binding.desktopGrant();
  if (!(grant instanceof AbortSignal) || grant.aborted) return false;
  const pending = new AbortController();
  const lifetime = AbortSignal.any([owner.signal, owner.login, owner.client.revoked, grant, pending.signal]);
  const same = () => !signal.aborted && !lifetime.aborted && current() && parent === BrowserWindow.fromWebContents(origin) &&
    !parent.isDestroyed() && parent.isFocused() && owner.binding.desktopGrant() === grant;
  const approved = inputs.selectionVersion();
  if (!approved) return false;
  report("prompt");
  const choice = await dialog.showMessageBox(parent, {
    type: "question", title: "Private Calculator trial", defaultId: 0, cancelId: 0,
    buttons: ["Cancel", "Select both clips"], signal: AbortSignal.any([signal, lifetime]),
    message: "Use the two voice clips staged in this guest for this session?",
    detail: "Only the two private WAV files will be loaded. You choose when to send each clip. " +
      "The test uses a separate Calculator window. It cannot operate your desktop.",
  });
  if (choice.response !== 1) { report("declined"); return false; }
  // On Wayland the dialog can resolve before focus is restored. Wait
  // for the originating WebContents without activating any window.
  if (!origin.isFocused() && !signal.aborted && !lifetime.aborted) {
    report("refocus");
    await new Promise(resolve => {
      const timeout = setTimeout(done, 1000);
      function done() {
        clearTimeout(timeout);
        origin.removeListener("focus", done);
        signal.removeEventListener("abort", done);
        lifetime.removeEventListener("abort", done);
        resolve();
      }
      origin.once("focus", done);
      signal.addEventListener("abort", done, { once: true });
      lifetime.addEventListener("abort", done, { once: true });
    });
  }
  if (!same()) { report("stale"); return false; }
  report("approved");
  const fixture = openFixture(context, lifetime);
  if (!fixture) return false;
  // A newer decision invalidates the chooser immediately. After selection
  // the exact trial lifetime, not the spent UI revision, owns the child.
  const cancel = () => pending.abort();
  signal.addEventListener("abort", cancel, { once: true });
  let clips, selected = false;
  try {
    const start = await fixture.observe(lifetime);
    report("captured");
    if (!same() || !context.validCalculatorObservation(start, false)) { report("invalid"); return false; }
    report("launcher");
    // The native modal may have covered the label or lost the window.
    // Verify its actual paint again before touching either private clip.
    if (!await verify() || !same() || fixture.signal.aborted) { report("unverified"); return false; }
    report("verified");
    clips = inputs.readPair(approved);
    if (!same() || fixture.signal.aborted) return false;
    report("loaded");
    await context.selectCalculatorTrial(owner.client, {
      intent: fixture.signal, format: "s16le", channels: 1, sampleRate: 48000, clips,
      observe: signal => fixture.observe(signal),
      press: (frame, button, signal, correction) => fixture.press(frame, button, signal, correction),
      product: () => fixture.product,
      release: () => { void fixture.close(); },
    }, ticket);
    selected = !signal.aborted && !lifetime.aborted && !fixture.signal.aborted;
    report(selected ? "selected" : "retired");
    return selected;
  } catch {
    report("failed");
    return false;
  } finally {
    signal.removeEventListener("abort", cancel);
    for (const pcm of clips ?? []) pcm.fill(0);
    if (!selected) await fixture.close();
  }
}

module.exports = { CalculatorOwner, available, openFixture, clipsAvailable: inputs.ready, selectPair };
