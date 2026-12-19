// A byte stream must come directly from one permissioned capture owner.
// No device selector, audio-bearing renderer RPC, recording, URL or path.
import type { GuestDisplay, LinuxSessionOwner, MicrophoneSink } from "./connection/session.mts";
import { withinLifetime } from "./connection/admission.mts";

export type MicrophoneStream = Readonly<{
  permission: AbortSignal;
  input: ReadableStream<Uint8Array>;
  sampleRate: 48000;
  channels: 1;
  format: "s16le";
  close(): void;
}>;
export type MicrophoneSource = Readonly<{
  readonly available: boolean;
  // Only an ordinary browser capture owner may supply these. The current
  // signal identifies that exact stream and must be revoked on stream loss.
  readonly microphoneGrant?: AbortSignal;
  request(intent: AbortSignal, launchSignal?: AbortSignal): Promise<MicrophoneStream | undefined>;
}>;

export type OpenDesktop = (intent: AbortSignal) => GuestDisplay | undefined;

const blockSize = 960;

// A decaying level for the local glass bar. No sample ever enters the UI.
export function microphoneLevel(pcm: Uint8Array, previous: number) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let squares = 0;
  for (let i = 0; i < view.byteLength; i += 2) squares += view.getInt16(i, true) ** 2;
  const rms = Math.sqrt(squares / (view.byteLength / 2)) / 32768;
  const peak = Math.max(0, Math.min(1, (20 * Math.log10(rms + 1e-8) + 57) / 45));
  return Math.max(peak, previous * .93);
}

// One read and one write at most. Reject a burst larger than 40 ms rather
// than accumulating audio across backpressure or dropping unreported data.
export async function pumpMicrophone(input: ReadableStream<Uint8Array>,
  write: MicrophoneSink["write"], current: () => boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  const reader = input.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let held = new Uint8Array(blockSize), used = 0;
  try {
    while (current() && !signal.aborted) {
      const { done, value } = await withinLifetime(signal, () => reader.read());
      if (done) return;
      if (!(value instanceof Uint8Array) || !(value.buffer instanceof ArrayBuffer) ||
          value.byteOffset !== 0 || value.buffer.byteLength !== value.byteLength ||
          !value.length || value.length > 4 * blockSize) throw Error("Invalid microphone block");
      try {
        for (let offset = 0; offset < value.length;) {
          if (!current() || signal.aborted) return;
          const take = Math.min(blockSize - used, value.length - offset);
          held.set(value.subarray(offset, offset + take), used);
          offset += take;
          used += take;
          if (used !== blockSize) continue;
          const frame = held;
          held = new Uint8Array(blockSize);
          used = 0;
          try {
            if (!await withinLifetime(signal, () => write(frame))) return;
          } finally { frame.fill(0); }
        }
      } finally { value.fill(0); }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    held.fill(0);
    cancel();
    reader.releaseLock();
  }
}

// A single capture attempt. Request permission only at an explicit user
// gesture. Opening the window and reaching application readiness do not
// acquire a device or start the pump.
export class LiveVoice {
  readonly #controller = new AbortController();
  readonly #intent: AbortSignal;
  readonly #grant: AbortSignal;
  readonly #owner: AbortSignal;
  readonly #source?: MicrophoneSource;
  readonly #current: () => boolean;
  #capture?: MicrophoneStream;
  #sink?: MicrophoneSink;
  #phase: "idle" | "requesting" | "preparing" | "listening" | "stopped" = "idle";
  #display?: GuestDisplay;
  #frames = 0;
  #level = 0;
  #timer?: ReturnType<typeof setTimeout>;

  constructor(owner: AbortSignal, grant: AbortSignal, source: MicrophoneSource | undefined, current: () => boolean) {
    this.#grant = grant;
    this.#owner = owner;
    this.#source = source;
    this.#current = current;
    this.#intent = AbortSignal.any([owner, grant, this.#controller.signal]);
    this.#intent.addEventListener("abort", this.#lost, { once: true });
  }

  get phase() { return this.#phase; }
  get permission() {
    const value = this.#capture?.permission;
    try {
      if (value && !value.aborted && !this.#intent.aborted && value === this.#source?.microphoneGrant &&
          this.#current()) return value;
    } catch { /* No cached permission fallback. */ }
  }

  #lost = () => this.stop(true, this.#owner.aborted ? "window-retired" :
    this.#grant.aborted ? "desktop-grant-ended" : this.#display?.signal.aborted ? "portal-ended" :
    this.#capture?.permission.aborted ? "audio-grant-ended" : "stream-ended");

  // Text mode has only the approved desktop lifetime. Never manufacture
  // an audio permission, open a device or attach a PCM pump in this mode.
  #canShare() {
    return this.#source ? !!this.permission : !this.#intent.aborted && this.#current();
  }

  async #frame(display: GuestDisplay, sink: MicrophoneSink) {
    if (!this.#canShare() || display.signal.aborted) throw Error("Lost guest grant");
    const fresh = await display.read(Math.round(this.#level * 255),!this.#source);
    if (!fresh) return false;
    try {
      if (!this.#canShare() || display.signal.aborted ||
          !await sink.publish(fresh.pixels, fresh.capturedNs)) throw Error("Unconfirmed guest frame");
      ++this.#frames;
      if (this.#frames === 1 || this.#frames % 100 === 0) display.trace("verified-video", {frames:this.#frames});
      return true;
    } finally { fresh.pixels.fill(0); }
  }

  #refresh(display: GuestDisplay, sink: MicrophoneSink) {
    if (this.#phase !== "listening" || this.#intent.aborted) return;
    this.#timer = setTimeout(async () => {
      try { await this.#frame(display, sink); this.#refresh(display, sink); }
      catch { this.stop(true, "video-ended"); }
    }, 12);
  }

  async start(session: LinuxSessionOwner, open: OpenDesktop, launchSignal?: AbortSignal) {
    const source=this.#source;
    if (!source || this.#phase !== "idle" || this.#intent.aborted || !this.#current() ||
        typeof open !== "function") return false;
    this.#phase = "requesting";
    try {
      const stream = await withinLifetime(this.#intent, () => source.request(this.#intent, launchSignal), {
        release: async late => late?.close(), failed: () => this.#lost(),
      });
      if (this.#intent.aborted) { stream?.close(); return false; }
      this.#capture = stream;
      if (!stream || !(stream.permission instanceof AbortSignal) || stream.permission === this.#grant ||
          stream.permission === this.#owner || stream.permission === this.#intent ||
          stream.sampleRate !== 48000 || stream.channels !== 1 ||
          stream.format !== "s16le" || !(stream.input instanceof ReadableStream) || stream.input.locked ||
          stream.permission !== this.permission) return false;
      stream.permission.addEventListener("abort", this.#lost, { once: true });
      this.#phase = "preparing";
      // Drain and erase early samples so browser backpressure cannot
      // queue speech while a private display is starting. No upstream
      // audio write until the sink confirms the first encoded picture.
      let blocks=0,peak=0;
      void pumpMicrophone(stream.input, async frame => {
        this.#level = microphoneLevel(frame, this.#level);
        if (this.#phase === "preparing") return true;
        if(this.#phase !== "listening" || !this.#sink)return false;
        peak=Math.max(peak,Math.round(this.#level*100));
        const ok=await this.#sink.write(frame);
        if (++blocks===1 || blocks%100===0 || !ok) {
          this.#display?.trace("audio", {blocks,peak,ok});
          peak=0;
        }
        return ok;
      }, () => this.permission === stream.permission, this.#intent).then(
        () => this.stop(true, "audio-pump-ended"), () => this.stop(true, "audio-pump-failed"));
      return await this.#share(session,open,stream.permission);
    } catch { return false; }
    finally { if (this.#phase !== "listening") this.stop(true); }
  }

  async startText(session: LinuxSessionOwner,open: OpenDesktop) {
    if (this.#source || this.#phase!=="idle" || !this.#canShare()) return false;
    this.#phase="preparing";
    try { return await this.#share(session,open); }
    catch { return false; }
    finally { if (this.#phase !== "listening") this.stop(true); }
  }

  async #share(session: LinuxSessionOwner,open: OpenDesktop,permission?: AbortSignal) {
      const display = this.#display = open(this.#intent);
      if (!display || display.signal.aborted || !this.#canShare() || (!permission && !display.nativeDesktop)) return false;
      display.signal.addEventListener("abort", this.#lost, { once: true });
      const scope = AbortSignal.any([this.#intent, display.signal, AbortSignal.timeout(display.nativeDesktop ? 15000 : 6000)]);
      const sink = await withinLifetime(this.#intent,
        () => permission ? session.startMicrophone(this.#grant, this.#intent, permission) :
          session.startTextDisplay(this.#grant,this.#intent), {
          release: async late => late?.interrupt(), failed: () => this.#lost(),
        });
      if (!sink) return false;
      if (!this.#canShare()) { await sink.interrupt(); return false; }
      this.#sink = sink;
      void sink.closed.then(() => this.stop(true, "peer-ended"), this.#lost);
      sink.bindDesktop(display);
      await withinLifetime(scope, async () => {
        while (!scope.aborted && !await this.#frame(display, sink)) { /* wait for the first real capture */ }
      });
      if (scope.aborted || !this.#frames || !this.#canShare() || display.signal.aborted)
        return false;
      this.#phase = "listening";
      this.#refresh(display, sink);
      return true;
  }

  stop(interrupted = false, cause = interrupted ? "session-interrupted" : "stop-requested") {
    if (this.#phase === "stopped") return;
    this.#phase = "stopped";
    const stream = this.#capture, sink = this.#sink, display = this.#display;
    clearTimeout(this.#timer);
    this.#capture = this.#sink = this.#display = undefined;
    display?.trace(interrupted ? "interrupted" : "stop", {frames:this.#frames, cause});
    display?.signal.removeEventListener("abort", this.#lost);
    if (stream?.permission instanceof AbortSignal) stream.permission.removeEventListener("abort", this.#lost);
    this.#intent.removeEventListener("abort", this.#lost);
    try {
      if (sink) void (interrupted ? sink.interrupt() : sink.stop()).catch(() => {});
    } finally {
      this.#controller.abort();
      if (display) void display.close().catch(() => {});
      try { stream?.close(); } catch { /* A retired handle cannot resume. */ }
    }
  }
}
