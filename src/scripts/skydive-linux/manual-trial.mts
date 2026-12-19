// Main-process only. Selection supplies exact, single-use in-memory buffers.
// No microphone, user files, paths, renderer input, network or command parser.
import type { CalculatorButton, CalculatorFrame, CalculatorLease, LinuxSessionOwner } from "./connection/session.mts";
import { withinLifetime } from "./connection/admission.mts";

export type Selection = Readonly<{
  intent: AbortSignal;
  format: "s16le";
  channels: 1;
  sampleRate: 48000;
  clips: readonly [Uint8Array, Uint8Array];
  // Supplied by the owner of the private Calculator display. A fresh
  // observation, including a new frame object, is required on every call.
  observe(signal: AbortSignal): Promise<CalculatorFrame>;
  // Exact private fixture only. It must recheck object identity, window
  // ownership and layout and retire the observation on every attempt.
  press(frame: CalculatorFrame, button: CalculatorButton, signal: AbortSignal, correction?: boolean): Promise<boolean>;
  release(): void;
  product?(): string | undefined;
}>;

type Stage = "switching" | "first" | "sending" | "waiting" | "second" | "complete" | "result" | "retired";

// Reject incomplete or unpainted maps before a frame can release audio.
// This is additional local validation, never a source of action authority.
export function validCalculatorObservation(frame: CalculatorFrame, open: boolean) {
  if (frame?.open !== open || !(frame.pixels instanceof Uint8Array) ||
      !(frame.pixels.buffer instanceof ArrayBuffer) || frame.pixels.length !== 640 * 360 || !frame.buttons)
    return false;
  const expected = open ? "0123456789*=".split("") : ["launch"];
  if (Object.keys(frame.buttons).length !== expected.length) return false;
  const seen: (readonly number[])[] = [];
  for (const name of expected) {
    if (!Object.hasOwn(frame.buttons, name)) return false;
    const rect = frame.buttons[name as CalculatorButton];
    if (!Array.isArray(rect) || rect.length !== 4 || !Array.from(rect).every(Number.isSafeInteger)) return false;
    const [l, t, r, b] = rect;
    if (l < 0 || t < 0 || r > 640 || b > 360 || r <= l || b <= t ||
        seen.some(([x, y, right, bottom]) => l < right && t < bottom && x < r && y < b)) return false;
    let low = 255, high = 0;
    for (let y = t; y < b; y++) for (let x = l; x < r; x++) {
      const value = frame.pixels[y * 640 + x];
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    if (high - low < 60) return false;
    seen.push(rect);
  }
  return true;
}

export function validClips(selection: Selection) {
  if (!selection || selection.format !== "s16le" || selection.channels !== 1 ||
      selection.sampleRate !== 48000 || !Array.isArray(selection.clips) || selection.clips.length !== 2)
    return false;
  const [a, b] = selection.clips;
  const pcm = (v: Uint8Array) => v instanceof Uint8Array && v.buffer instanceof ArrayBuffer &&
    v.byteOffset === 0 && v.byteLength === v.buffer.byteLength &&
    v.length >= 2 && v.length <= 7 * 48000 * 2 && v.length % 2 === 0 &&
    !(v[0] === 82 && v[1] === 73 && v[2] === 70 && v[3] === 70);
  return pcm(a) && pcm(b) && a.buffer !== b.buffer;
}

// Visible only to the host module and its in-memory test. No decoder,
// file or path handling. Reject shared views before clearing any buffer.
export function moveClips(selection: Selection): [Uint8Array, Uint8Array] {
  if (!validClips(selection)) throw Error("Invalid PCM selection");
  const [first, second] = selection.clips;
  const pair: [Uint8Array, Uint8Array] = [new Uint8Array(first), new Uint8Array(second)];
  first.fill(0);
  second.fill(0);
  return pair;
}

// A trusted sink leases one bounded operation on its own current image.
// Only the exact next observation can complete it. The owner consumes
// the lease signal on success, so the last await uses the parent intent.
export async function applyCalculatorLease(lease: CalculatorLease, frame: CalculatorFrame,
  fixture: Pick<Selection, "observe" | "press">, intent: AbortSignal, current: () => boolean) {
  let accepted = false;
  let cancelled = false;
  const cancel = () => { if (!cancelled) { cancelled = true; lease.cancel(); } };
  try {
    const { button, signal } = lease;
    if (intent.aborted || signal.aborted || !current() || typeof button !== "string" ||
        !validCalculatorObservation(frame, frame.open) || !frame.buttons || !Object.hasOwn(frame.buttons, button) ||
        (frame.open ? !/^[0-9*=]$/.test(button) : button !== "launch") ||
        typeof frame.capturedNs !== "bigint" || frame.capturedNs <= 0n) return;
    intent.addEventListener("abort", cancel, { once: true });
    const scope = AbortSignal.any([intent, signal]);
    const keys = lease.keypad ?? [button];
    if (lease.correction && !lease.keypad) return;
    if (lease.keypad && (!frame.open || button !== "=" || !Object.isFrozen(keys) ||
        keys.length > 10 || !keys.every(k => typeof k === "string" && k.length === 1) ||
        !/^[0-9]{1,4}[*][0-9]{1,4}=$/.test(keys.join("")))) return;
    let next = frame;
    for (const key of keys) {
      const previous = next;
      if (scope.aborted || !current() ||
          !await withinLifetime(scope, () => fixture.press(previous, key, signal, !!lease.correction && previous === frame)) ||
          scope.aborted || !current()) return;
      next = await withinLifetime(scope, () => fixture.observe(signal));
      if (scope.aborted || !current() || !validCalculatorObservation(next, true) || next === previous ||
          typeof next.capturedNs !== "bigint" || typeof previous.capturedNs !== "bigint" ||
          next.capturedNs <= previous.capturedNs ||
          next.pixels.every((v, i) => v === previous.pixels[i])) return;
    }
    if (!await withinLifetime(intent, () => lease.complete(next)) || intent.aborted || !current()) return;
    accepted = true;
    return next;
  } catch { return; }
  finally {
    intent.removeEventListener("abort", cancel);
    if (!accepted) cancel();
  }
}

export class ManualTrial {
  readonly #cancel = new AbortController();
  readonly #intent: AbortSignal;
  readonly #clips: [Uint8Array, Uint8Array];
  readonly #observe: Selection["observe"];
  readonly #press: Selection["press"];
  readonly #release: Selection["release"];
  readonly #product?: Selection["product"];
  readonly #session: LinuxSessionOwner;
  readonly #grant: AbortSignal;
  readonly #live: () => boolean;
  #phase: Stage = "first";
  readonly #sameSession: boolean;
  #ticket?: object;
  #observing = false;
  #dirty = false;
  #frame?: CalculatorFrame;
  #lastCapture = 0n;
  #acting = false;
  #actions = 0;
  #allowCorrection = false;
  #watch?: ReturnType<typeof setTimeout>;

  constructor(selection: Selection, session: LinuxSessionOwner, grant: AbortSignal,
              owner: AbortSignal, current: () => boolean, ticket?: object) {
    if (!current() || owner.aborted || grant.aborted || !(selection?.intent instanceof AbortSignal) ||
        selection.intent === owner || selection.intent === grant || selection.intent.aborted ||
        typeof selection.observe !== "function" || typeof selection.press !== "function" ||
        typeof selection.release !== "function" ||
        typeof session.takeCalculatorLease !== "function" || !validClips(selection))
      throw Error("No private voice selection");
    this.#sameSession = !!ticket;
    if (ticket) {
      this.#ticket = ticket;
      this.#phase = "switching";
    }
    this.#grant = grant;
    this.#session = session;
    this.#live = current;
    this.#observe = selection.observe.bind(selection);
    this.#press = selection.press.bind(selection);
    this.#release = selection.release.bind(selection);
    this.#product = selection.product?.bind(selection);
    this.#intent = AbortSignal.any([selection.intent, owner, grant, this.#cancel.signal,
      AbortSignal.timeout(120_000)]);
    // Transfer ownership. The caller must supply dedicated views and must
    // not retain the selection. Erase originals and every consumed copy.
    this.#clips = moveClips(selection);
    this.#intent.addEventListener("abort", () => this.#erase(), { once: true });
  }

  get phase() { return this.#phase; }
  get sameSession() { return this.#sameSession; }
  get product() {
    if (this.#phase !== "result" || !this.#current()) return;
    const number = this.#product?.();
    if (typeof number === "string" && /^(0|[1-9][0-9]{0,7})$/.test(number)) return number;
  }

  // Reuse exactly this selection's private lifetime. Do not emit a frame
  // or either clip during handoff. Failure retires both clip buffers.
  async continueFromVoice() {
    const ticket = this.#ticket;
    if (!ticket || this.#phase !== "switching") return false;
    this.#ticket = undefined;
    try {
      if (!this.#current()) return false;
      const scope = AbortSignal.any([this.#intent, AbortSignal.timeout(5000)]);
      const ready = await withinLifetime(scope,
        () => this.#session.continueToCalculator(this.#grant, this.#intent, ticket));
      if (ready !== true || scope.aborted || !this.#current()) return false;
      this.#phase = "first";
      return true;
    } catch { return false; }
    finally { if (this.#phase === "switching") this.cancel(); }
  }

  #erase() {
    if (this.#phase === "retired") return;
    this.#phase = "retired";
    this.#ticket = undefined;
    clearTimeout(this.#watch);
    this.#frame = undefined;
    for (const pcm of this.#clips) pcm.fill(0);
    this.#release();
  }

  cancel() {
    this.#erase();
    this.#cancel.abort();
  }

  #current() {
    try { return !this.#intent.aborted && this.#live(); }
    catch { return false; }
  }

  async #publishBeforeClip(open: boolean) {
    if (this.#observing || !this.#current()) return false;
    this.#observing = true;
    try {
      const scope = AbortSignal.any([this.#intent, AbortSignal.timeout(5000)]);
      const frame = await withinLifetime(scope, () => this.#observe(scope));
      if (!this.#current() || !validCalculatorObservation(frame, open)) return false;
      // A visual match alone cannot establish a usable video reference.
      // Only accept times attached by the private window acquisition.
      if (typeof frame.capturedNs !== "bigint" || frame.capturedNs <= this.#lastCapture) return false;
      if (!await this.#session.presentCalculatorFrame(this.#grant, this.#intent, frame) ||
          !this.#current()) return false;
      this.#lastCapture = frame.capturedNs;
      this.#frame = frame;
      return true;
    } finally { this.#observing = false; }
  }

  // No event, clock or pixel change can manufacture an operation. The
  // connection consumes a one-shot, frame-matched button only if one exists.
  #schedule() {
    clearTimeout(this.#watch);
    if (!this.#current()) { this.cancel(); return; }
    if (this.#phase === "waiting" || this.#phase === "complete" || (this.#phase === "result" && this.#allowCorrection))
      this.#watch = setTimeout(() => { void this.changed(); }, 120);
  }

  async changed() {
    if (this.#phase === "sending") { this.#dirty = true; return false; }
    if (this.#acting || this.#observing || !this.#frame ||
        !(["waiting", "complete"].includes(this.#phase) || (this.#phase === "result" && this.#allowCorrection))) return false;
    this.#acting = true;
    try {
      if (!this.#current()) { this.cancel(); return false; }
      const frame = this.#frame;
      const lease = this.#session.takeCalculatorLease(this.#grant, this.#intent, frame);
      if (!lease) return false;
      this.#frame = undefined;
      const button = lease.button;
      if (this.#actions >= 11 || frame.open !== (this.#phase !== "waiting") ||
          !!lease.correction !== (this.#phase === "result")) {
        lease.cancel();
        this.cancel();
        return false;
      }
      const next = await applyCalculatorLease(lease, frame, { press: this.#press, observe: this.#observe },
        this.#intent, () => this.#current());
      if (!next || !this.#current() || typeof next.capturedNs !== "bigint") {
        this.cancel();
        return false;
      }
      this.#frame = next;
      this.#lastCapture = next.capturedNs;
      this.#actions++;
      if (this.#phase === "waiting") this.#phase = "second";
      // CalculatorSurface.press independently checks the accessible result
      // and display region. This is a local observation only, never an ack.
      if (button === "=") {
        this.#phase = "result";
        this.#allowCorrection = !!lease.keypad && !lease.correction && this.#actions === 2;
      }
      return true;
    } catch { this.cancel(); }
    finally { this.#acting = false; this.#schedule(); }
    return false;
  }

  // Explicit user intent only. The second choice must still have a newly
  // observed open Calculator after the first utterance ended.
  async play(step: "first" | "second", current: () => boolean) {
    if (step !== this.#phase || this.#observing || !current() || !this.#current()) return false;
    const pcm = this.#clips[step === "first" ? 0 : 1];
    this.#phase = "sending";
    try {
      if (!await this.#publishBeforeClip(step === "second") || !current()) return false;
      if (!await this.#session.startManualVoice(this.#grant, this.#intent, pcm) ||
          !this.#current() || !current()) return false;
      this.#phase = step === "first" ? "waiting" : "complete";
      if (this.#dirty) {
        this.#dirty = false;
        await this.changed();
        if (!this.#current()) return false;
      }
      this.#schedule();
      return true;
    } finally {
      pcm.fill(0);
      if (this.#phase === "sending") this.cancel();
    }
  }
}
