// Main process only. Own one permission-bound Linux WebRTC child. Control and
// application messages travel on an anonymous private pipe, never stdout.
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join,dirname } from "node:path";
import { createRequire } from "node:module";
const diagnostic = process.env.CONDUX_SKYDIVE_DEBUG==="1" || process.env.CONDUX_SKYDIVE_RELEASE ?
  createRequire(import.meta.url)("../native-trace.cjs") : undefined;

const helper = fileURLToPath(new URL("./linux-rtc.py", import.meta.url));
const maxFrame = 1 << 20;

// CLOCK_MONOTONIC, shared with the Linux private fixture and media child.
export const monotonicNs = () => process.hrtime.bigint();

export function validPCM(pcm) {
  return pcm instanceof Uint8Array && pcm.buffer instanceof ArrayBuffer &&
    pcm.byteOffset === 0 && pcm.byteLength === 960 && pcm.buffer.byteLength === 960;
}

// The software field has seven actions. Only actual named keys in the
// desktop lookup can select one, with the existing two local arrow names
// preserved. No layout fallback, arbitrary text, modifiers or held keys.
const editNames = Object.freeze({
  left: "ArrowLeft", right: "ArrowRight", home: "Home", end: "End",
  backspace: "Backspace", delete: "Delete", escape: "Escape", esc: "Escape",
});

export function editorKey(name) {
  if (name === "ArrowLeft" || name === "ArrowRight") return name;
  if (typeof name !== "string" || !/^[A-Za-z]{2,9}$/.test(name)) return;
  const normalized = name.toLowerCase();
  if (Object.hasOwn(editNames, normalized)) return editNames[normalized];
}

export class NativePeer {
  #child;
  #frameFd;
  #frameBytes = 640 * 360 * 3 / 2;
  #pipe;
  #audio;
  #mic = "idle";
  #applied = false;
  #transport = false;
  #stoppingMic;
  #pending = new Map();
  #sendTail = Promise.resolve();
  #buffer = Buffer.alloc(0);
  #failure;
  #nativeFailure;
  #voice;
  #capture;
  #callbacks;
  #stopped = false;
  #exited = false;
  #closing = false;
  #drain = Promise.withResolvers();
  #signal;
  #kill;
  #abort = () => { void this.close(); };

  constructor(signal) {
    signal.throwIfAborted();
    this.#signal = signal;
    const selected=process.env.CONDUX_SKYDIVE_RELEASE && process.type==="browser" ?
      createRequire(import.meta.url)("../worker-paths.cjs").worker() : null;
    const script=selected ? join(selected.dir,"connection/linux-rtc.py") : helper;
    if (selected && process.env.SLOPDIVE_SIZE) {
      const workers = createRequire(import.meta.url)("../worker-paths.cjs");
      this.#frameFd = workers.frameSlot();
      this.#frameBytes = workers.frameBytes;
    }
    this.#child = spawn("/usr/bin/python3", ["-IB", script], {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe", this.#frameFd ?? "ignore"],
      env: {
        ...(process.env.CONDUX_SKYDIVE_DEBUG==="1" ? { CONDUX_SKYDIVE_DEBUG: "1" } : {}),
        SLOPDIVE_SIZE: this.#frameFd === undefined ? undefined : process.env.SLOPDIVE_SIZE,
        PATH: "/usr/bin:/bin", LANG: "C.UTF-8",
        GST_REGISTRY: selected ? join(process.env.HOME,".cache","skydive-rtc-"+selected.id+".bin") : "/dev/null",
        ...(selected ? {LD_LIBRARY_PATH:join(dirname(script),"ice")} : {}),
        GST_REGISTRY_FORK: "no", GST_DEBUG: "0", OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1",
      },
    });
    this.#pipe = this.#child.stdio[3];
    this.#audio = this.#child.stdio[4];
    this.#audio.on("error", () => { if (!this.#closing) this.#fail("audio-pipe"); });
    this.#drain.promise.catch(() => {}); // close() still reports failure to the owner
    this.#child.on("error", () => this.#fail("child-process"));
    this.#child.once("close", (code,signal) => {
      diagnostic?.trace("peer-exit",{code,signal,ok:code===0 && this.#stopped && this.#closing && !this.#failure});
      this.#exited = true;
      if (this.#frameFd !== undefined) {
        fs.closeSync(this.#frameFd);
        this.#frameFd = undefined;
      }
      clearTimeout(this.#kill);
      this.#signal.removeEventListener("abort", this.#abort);
      if (code !== 0 || !this.#stopped || !this.#closing) this.#fail("child-exit");
      if (this.#failure) this.#drain.reject(this.#failure);
      else this.#drain.resolve();
    });
    this.#pipe.on("error", () => this.#fail("control-pipe"));
    this.#pipe.on("data", chunk => {
      try { this.#read(chunk); }
      catch { this.#fail("control-decode"); }
    });
    signal.addEventListener("abort", this.#abort, { once: true });
  }

  get closed() { return this.#exited; }

  #read(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const index = this.#buffer.indexOf(10);
      if (index < 0) {
        if (this.#buffer.length > maxFrame) this.#fail();
        return;
      }
      if (index > maxFrame) return this.#fail();
      const item = JSON.parse(this.#buffer.subarray(0, index).toString("utf8"));
      this.#buffer = this.#buffer.subarray(index + 1);
      // Private child diagnostics never reach the service or the application decoder.
      if (diagnostic && item.kind === "peer-fault") {
        const { reason, component, operation, line, code, state } = item;
        if (!this.#nativeFailure) {
          this.#nativeFailure = {reason,component,operation,line,code,state};
          diagnostic.trace("native-fault",this.#nativeFailure);
        }
        continue;
      }
      if (this.#closing) {
        if (item.kind === "stopped") this.#stopped = true;
        continue;
      }
      if (item.kind === "transport") {
        if (!this.#callbacks) return this.#fail();
        this.#transport = true;
        diagnostic?.trace("transport-ready");
        this.#callbacks.transportReady();
      } else if (item.kind === "transport-ended") {
        this.#transport = false;
        diagnostic?.trace("transport-ended");
        this.#callbacks?.transportFailed();
      } else if (item.kind === "message") {
        if (!this.#callbacks || typeof item.data !== "string") return this.#fail();
        const bytes = Buffer.from(item.data, "base64");
        diagnostic?.channel("in",bytes);
        this.#callbacks.message(bytes);
      } else if (item.kind === "gathered") {
        diagnostic?.trace("ice-gathered");
        this.#callbacks?.gathered();
      } else if (item.kind === "spoken" || item.kind === "voice-ended") {
        const voice = this.#voice;
        if (!voice || !voice.generation || voice.generation !== item.generation) return this.#fail();
        if (item.kind === "spoken" && voice.phase === "started") {
          voice.phase = "spoken";
          voice.spoken();
        } else if (item.kind === "voice-ended" && voice.phase === "spoken") {
          voice.phase = "ended";
          voice.ended();
        } else return this.#fail();
      } else if (item.kind === "captured") {
        if (!Number.isSafeInteger(item.ms) || item.ms <= 0 ||
            !Number.isSafeInteger(item.generation) || item.generation <= 0) return this.#fail();
        if (this.#capture?.generation === item.generation) this.#capture.notify(item.ms);
      } else {
        const wait = this.#pending.get(item.kind);
        if (!wait) return this.#fail();
        if (item.kind === "voice" && item.started === true) {
          if (!this.#voice || this.#voice.phase !== "starting" ||
              !Number.isSafeInteger(item.generation) || item.generation <= 0) return this.#fail();
          this.#voice.generation = item.generation;
          this.#voice.phase = "started";
        }
        if (item.kind === "trial-image" && item.accepted === true && this.#capture) {
          if (!Number.isSafeInteger(item.generation) || item.generation <= 0) return this.#fail();
          // An observation may be coalesced with this ack in one pipe read.
          this.#capture.generation = item.generation;
        }
        this.#pending.delete(item.kind);
        wait.resolve(item);
      }
    }
  }

  #fail(reason = "control-protocol", detail = {}) {
    if (this.#failure) return;
    diagnostic?.trace("peer-failed",this.#nativeFailure ?? {reason,...detail});
    this.#failure = Error("Native WebRTC attachment failed");
    const failed = this.#callbacks?.transportFailed;
    void this.close();
    failed?.();
  }

  #request(command, reply) {
    if (this.#closing || this.#signal.aborted || this.#pending.has(reply))
      throw Error("Native WebRTC request unavailable");
    const frame = JSON.stringify(command);
    if (Buffer.byteLength(frame) >= maxFrame) throw Error("Oversized native request");
    const wait = Promise.withResolvers();
    this.#pending.set(reply, wait);
    this.#pipe.write(frame + "\n");
    return wait.promise;
  }

  async prepare(plan) {
    const { id, label, ordered, audioPT, videoPT, direction } = plan;
    const result = await this.#request({ op: "prepare", plan: { id, label, ordered, audioPT, videoPT, direction } }, "prepared");
    if (result.media?.join(",") !== "audio,video,application" || !(result.audio > 0 && result.video > 0))
      throw Error("Missing native media attachment");
    if (["consent", "keepalive"].includes(result.iceChecks))
      diagnostic?.trace("ice-checks",{state:result.iceChecks});
    const { width, height } = result;
    if (![width, height].every(n => Number.isSafeInteger(n) && n > 0))
      throw Error("Missing generated screen dimensions");
    diagnostic?.trace("video-format",{width,height});
    return { audio: result.audio, video: result.video, media: result.media, width, height };
  }

  gather(callbacks) { return this.#gather(callbacks, "gather"); }

  gatherLoopback(callbacks) { return this.#gather(callbacks, "gather-local"); }

  async #gather(callbacks, op) {
    if (this.#callbacks) throw Error("Peer already claimed");
    this.#callbacks = callbacks;
    await this.#request({ op }, "local");
  }

  async offer() {
    const result = await this.#request({ op: "offer" }, "description");
    if (typeof result.sdp !== "string" || !result.sdp) throw Error("Missing offer");
    return { type: "offer", sdp: result.sdp };
  }

  async applyDescription(description) {
    if (description.type !== "answer" || !description.sdp || typeof description.sdp !== "string")
      throw Error("Invalid remote description");
    await this.#request({ op: "answer", sdp: description.sdp }, "applied");
    this.#applied = true;
  }

  async checkMedia() {
    return this.#request({ op: "check-media" }, "checked");
  }

  async checkVoice() {
    return this.#request({ op: "check-voice" }, "checked");
  }

  async startSyntheticVoice(spoken, ended = () => {}) {
    if (typeof spoken !== "function" || typeof ended !== "function" ||
        (this.#voice && this.#voice.phase !== "ended")) return false;
    const voice = this.#voice = { spoken, ended, phase: "starting", generation: undefined };
    let started = false;
    try {
      const result = await this.#request({ op: "voice" }, "voice");
      started = !this.#closing && !this.#signal.aborted && result.started === true;
      return started;
    } finally {
      if ((!started || this.#closing) && this.#voice === voice) this.#voice = undefined;
    }
  }

  async continueToCalculator() {
    const voice = this.#voice;
    if (!voice || voice.phase !== "ended" || this.#closing || this.#signal.aborted ||
        !this.#applied || !this.#transport) return false;
    voice.phase = "retiring";
    const timer = setTimeout(() => this.#fail("continue-timeout"), 1000);
    try {
      const result = await this.#request({ op: "continue-calculator", generation: voice.generation },
        "continue-calculator");
      return result.accepted === true && this.#voice === voice && this.#transport &&
        !this.#closing && !this.#signal.aborted;
    } finally {
      clearTimeout(timer);
      this.#voice = undefined;
    }
  }

  startMicrophone() { return this.#startStream("stream-start"); }
  startTextDisplay() { return this.#startStream("display-start"); }
  async #startStream(op) {
    if (this.#mic !== "idle" || this.#closing || this.#signal.aborted || !this.#applied || !this.#transport)
      return false;
    this.#mic = "starting";
    const timer = setTimeout(() => this.#fail("start-timeout"), 1000);
    try {
      const result = await this.#request({op},op);
      if (this.#mic !== "starting" || this.#closing || this.#signal.aborted || !this.#transport) return false;
      this.#mic = result.started === true ? (op==="display-start"?"display":"open") : "closed";
      return result.started===true;
    } finally { clearTimeout(timer); }
  }

  async writeMicrophone(pcm) {
    if (this.#mic !== "open" || !this.#transport || this.#closing || this.#signal.aborted ||
        this.#pending.has("pcm") || !validPCM(pcm)) return false;
    // Only this fixed binary record crosses fd 4. Keep audio out of the
    // control protocol, including when the child or writer fails.
    const block = Buffer.alloc(968);
    block.writeBigUInt64BE(monotonicNs());
    block.set(pcm, 8);
    const wait = Promise.withResolvers();
    this.#pending.set("pcm", wait);
    const started = performance.now();
    const timer = setTimeout(() => this.#fail("pcm-ack-timeout",
      {ms: Math.round(performance.now()-started)}), 300);
    try {
      this.#audio.write(block, () => block.fill(0));
      const result = await wait.promise;
      if (result.late === true && result.accepted === false && this.#mic === "open" &&
          this.#transport && !this.#closing && !this.#signal.aborted) return "late";
      return this.#mic === "open" && this.#transport && !this.#closing && !this.#signal.aborted && result.accepted === true;
    } finally {
      clearTimeout(timer);
      block.fill(0);
      if (this.#pending.get("pcm") === wait) this.#pending.delete("pcm");
    }
  }

  stopMicrophone() {
    if (this.#stoppingMic) return this.#stoppingMic;
    const active = this.#mic === "open" || this.#mic === "display" || this.#mic === "starting";
    this.#mic = "closed";
    if (active) this.#capture = undefined;
    if (!active || this.#closing || this.#signal.aborted) return Promise.resolve();
    const timer = setTimeout(() => this.#fail("stop-timeout"), 1000);
    return this.#stoppingMic = this.#request({ op: "stream-stop" }, "stream-stop")
      .then(() => { this.#pending.get("pcm")?.resolve({ accepted: false }); })
      .finally(() => clearTimeout(timer));
  }

  // Fixed raw formats only on the anonymous child pipe. No path, codec,
  // network target, transcription, command callback or background queue.
  async #trial(op, bytes, acquired) {
    if (this.#closing || this.#signal.aborted || !(bytes instanceof Uint8Array) ||
        !(bytes.buffer instanceof ArrayBuffer)) return false;
    const data = Buffer.from(bytes);
    try {
      const pending = this.#request({ op, bytes: data.toString("base64"),
        ...(acquired === undefined ? {} : { capturedNs: acquired.toString(10) }) }, op);
      data.fill(0);
      const result = await pending;
      return result.accepted === true && !this.#closing && !this.#signal.aborted;
    } finally { data.fill(0); }
  }

  async presentCalculatorFrame(pixels, notify, acquired) {
    const liveFrame = (this.#mic === "open" || this.#mic === "display") &&
      acquired !== undefined && pixels?.byteLength === this.#frameBytes;
    if (this.#pending.has("trial-image") || (!liveFrame && pixels?.byteLength !== 640 * 360) ||
        typeof notify !== "function" || (acquired !== undefined &&
          (typeof acquired !== "bigint" || acquired <= 0n || acquired >= 1n << 63n))) return false;
    this.#capture = { generation: undefined, notify };
    if (liveFrame && this.#frameFd !== undefined) {
      if (this.#closing || this.#signal.aborted || !(pixels instanceof Uint8Array) ||
          !(pixels.buffer instanceof ArrayBuffer) ||
          fs.writeSync(this.#frameFd, pixels, 0, pixels.length, 0) !== pixels.length) return false;
      const result = await this.#request({ op:"trial-image", length:pixels.length,
        capturedNs:acquired.toString(10) }, "trial-image");
      return result.accepted === true && !this.#closing && !this.#signal.aborted;
    }
    return this.#trial("trial-image", pixels, acquired);
  }

  async manualClip(pcm) {
    if (!(pcm instanceof Uint8Array) || !pcm.length || pcm.length % 2 || pcm.length > 7 * 48000 * 2 ||
        (pcm[0] === 82 && pcm[1] === 73 && pcm[2] === 70 && pcm[3] === 70)) return false;
    return this.#trial("trial-clip", pcm);
  }

  // Local synthetic editor only. There is no data-channel or OS input
  // adapter. Accept only bounded, typed edits and fixed-size band reads.
  async surface(generation, kind, action) {
    if (!Number.isSafeInteger(generation) || generation < 0 || this.#closing || this.#signal.aborted)
      return false;
    const cmd = { op: "surface", generation, kind };
    if (kind === "edit") {
      if (action?.kind === "click" && Number.isSafeInteger(action.x) && Number.isSafeInteger(action.y) &&
          action.x >= 0 && action.x < 640 && action.y >= 0 && action.y < 360) {
        cmd.action = { kind: "click", x: action.x, y: action.y };
      } else if (action?.kind === "insert" && typeof action.text === "string" &&
                 /^[\x20-\x7e]{1,24}$/.test(action.text)) {
        cmd.action = { kind: "insert", text: action.text };
      } else if (action?.kind === "key" && Object.keys(action).length === 2 &&
                 Object.hasOwn(action, "name") && Object.hasOwn(action, "kind")) {
        const name = editorKey(action.name);
        if (name === undefined) return false;
        cmd.action = { kind: "key", name };
      } else return false;
    } else if (!["activate", "interrupt", "band"].includes(kind) || action !== undefined) return false;
    const result = await this.#request(cmd, kind === "interrupt" ? "surface-interrupted" : "surface");
    if (this.#closing || this.#signal.aborted || result.accepted !== true) return false;
    if (kind !== "band") return true;
    const pixels = Buffer.from(result.pixels, "base64");
    if (pixels.length !== 640 * 64) throw Error("Invalid editor band");
    return new Uint8Array(pixels);
  }

  async challenge() {
    const result = await this.#request({ op: "challenge" }, "challenge");
    if (!result.started) throw Error("Synthetic round is already active");
  }

  async compare(digits) {
    const result = await this.#request({ op: "compare", digits }, "compared");
    return result.matched === true;
  }

  async send(frame, current = () => true) {
    const binary = frame instanceof Uint8Array;
    if (!binary && typeof frame !== "string") throw Error("Invalid application frame");
    const bytes = Buffer.from(frame);
    if (bytes.length === 0 || bytes.length > 65536) throw Error("Invalid application frame size");
    // The child returns an unnumbered "sent". Serialize all application
    // writes so results cannot collide with typing or startup telemetry.
    const sent = this.#sendTail.then(async () => {
      if (!current()) throw Error("Retired application write");
      await this.#request({ op: "send", binary, data: bytes.toString("base64") }, "sent");
      diagnostic?.channel("out",bytes);
    });
    this.#sendTail = sent.catch(() => {});
    return sent;
  }

  async requestClose(frame) {
    if (typeof frame !== "string" || !frame.length || frame.length > 65536)
      throw Error("Invalid application close");
    await this.#request({ op: "application-close", frame }, "close-sent");
    diagnostic?.trace("close-sent");
  }

  async sample() {
    const { audio, video, standby, pictureReferences } = await this.#request({ op: "sample" }, "sample");
    return standby ? { audio, video, standby, pictureReferences } : { audio, video };
  }

  close() {
    if (!this.#closing) {
      this.#closing = true;
      this.#mic = "closed";
      this.#voice = undefined;
      this.#capture = undefined;
      this.#callbacks = undefined;
      this.#signal.removeEventListener("abort", this.#abort);
      for (const wait of this.#pending.values()) wait.reject(this.#failure ?? Error("Native peer retired"));
      this.#pending.clear();
      if (!this.#exited) {
        this.#pipe.write('{"op":"stop"}\n');
        this.#kill = setTimeout(() => {
          if (!this.#exited) this.#child.kill("SIGKILL");
        }, 3000);
      }
    }
    return this.#drain.promise;
  }
}
