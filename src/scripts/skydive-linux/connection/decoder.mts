// Project the arm64 application's Decodable witnesses into presentation
// updates. Only a bound guest portal can consume verified desktop actions.

export const maximumBytes = 65_536;
const [width, height] = (process.env.SLOPDIVE_SIZE || "640x360").split("x").map(Number);
export const syntheticFrame = Object.freeze({width, height});
// Only these classifications cross the presentation boundary.
export type Unavailable = "keyboard" | "pointer" | "inspection" | "drawing" |
  "task" | "control" | "outside-image" | "inconsistent-kind" | "unrecognized";
export type History = Readonly<{
  id: string; number: number; resume: boolean; retentionDays: number;
  remainingItems: number; lastItemSequence?: number;
}>;
export type Answer = Readonly<{ id: string; stateRevision?: number; history?: History }>;
export type Receipt = Readonly<{ clientEventID: string; submissionID?: string }>;
export type Update =
  | { kind: "unavailable"; id: string; reason: Unavailable; begin?: true }
  | { kind: "begin"; id: string; visual: boolean; role?: "label" | "task" }
  | { kind: "delta"; id: string; append?: string }
  | { kind: "cancelled"; id: string }
  | { kind: "ready"; id: string; content?: string; taskFinished?: number };

export type Event =
  | { kind: "created"; session: Answer; windowIndex?: number }
  | { kind: "accepted"; receipt: Receipt }
  | { kind: "commands"; batch: number; updates: Update[] }
  | { kind: "label"; id: string; title?: string }
  | { kind: "closed"; reason: "client_closed" | "expired" | "protocol_error" | "server_closed" }
  | { kind: "error"; deferred: boolean }
  | { kind: "control" | "unsupported" }
  | { kind: "rejected"; reason: "oversized" | "invalidJSON" | "invalidEvent" };

type Dict = Record<string, unknown>;

// Describe wire shapes without recording microphone, text, clipboard or
// screen data. Capture unfamiliar fields too, so a new variant is visible.
function fieldTypes(value: Dict) {
  return Object.entries(value).filter(([name]) => /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(name))
    .slice(0,32).map(([k,v]) => k+"="+(Array.isArray(v) ? "array" : v === null ? "null" : typeof v)).sort();
}

export type DesktopOutcome = "succeeded" | "failed" | "skipped";
type Report = (id: string, status: DesktopOutcome, current: () => boolean) => Promise<void>;
export type GuestDisplay = {
  kind: "guest";
  nativeDesktop?: boolean;
  signal: AbortSignal;
  read(level: number, typed?: boolean): Promise<{pixels: Uint8Array; capturedNs: bigint} | undefined>;
  apply(command: Dict): Promise<string>;
  trace(stage: string, detail?: Dict): void;
  close(): Promise<void>;
};

// Private side table for the active, authenticated reservation only. No
// arguments, screen contents or executable objects enter a presentation.
export class GuestInput {
  #display?: GuestDisplay;
  #report?: Report;
  #frames = new Set<number>();
  #permitted?: () => boolean;
  #pending = new WeakMap<Update, { command: Dict; stamp: number; batch: number }>();
  #begun = new Map<string, string>();
  #cancelled = new Set<string>();
  #tail = Promise.resolve();

  bind(display: GuestDisplay, live: () => boolean, report?: Report) {
    if (this.#display || display.signal.aborted || !live()) throw Error("Guest grant unavailable");
    this.#display = display;
    this.#report = report;
    this.#permitted = live;
    display.signal.addEventListener("abort", () => this.close(), {once:true});
  }

  captured(ms: number) {
    if (!this.#display || !this.#permitted?.() || !Number.isSafeInteger(ms) || ms <= 0) return false;
    if (this.#frames.size === 1024) this.#frames.delete(this.#frames.values().next().value!);
    this.#frames.add(ms);
    return true;
  }

  diagnostic(stage: string, event: Dict) {
    if (!this.#display || !this.#permitted?.()) return;
    const type = typeof event.type === "string" && /^[a-zA-Z][a-zA-Z0-9._-]{0,79}$/.test(event.type) ?
      event.type : "unknown";
    this.#display.trace(stage, {type, fields:fieldTypes(event)});
  }

  project(updates: Update[], raw: unknown[], batch: number) {
    if (!this.#display || !this.#permitted?.()) return;
    for (const [i, update] of updates.entries()) {
      const item = raw[i] as Dict;
      if (item.op === "begin" && typeof item.command_type === "string") {
        this.#pending.set(update, {command:{type:item.command_type}, stamp:0, batch});
      } else if (item.op === "ready" && item.command && typeof item.command === "object") {
        const stamp = item.input_video_capture_ntp_ms;
        this.#pending.set(update, {command:item.command as Dict,
          stamp:typeof stamp === "number" && this.#frames.has(stamp) ? stamp : 0, batch});
      }
    }
  }

  accept(update: Update, fresh: boolean, continuation: boolean) {
    const display = this.#display;
    if (!display || !this.#permitted?.()) return;
    const item = this.#pending.get(update);
    this.#pending.delete(update);
    const id = update.id;
    if (update.kind === "cancelled") {
      this.#cancelled.add(id);
      this.#begun.delete(id);
      display.trace("command-cancelled");
      return;
    }
    if (!item) return;
    const {command,stamp,batch} = item;
    const type = command.type;
    if (typeof type !== "string" || !/^computer\.[a-z0-9_.-]{1,64}$/.test(type)) {
      this.diagnostic("unsupported", command);
      return;
    }
    if (update.kind === "begin" || (update.kind === "unavailable" && update.begin)) {
      if (fresh) this.#begun.set(id,type);
      return;
    }
    const continued = continuation && this.#begun.get(id) === type;
    this.#begun.delete(id);
    const info = {batch,type,frame:stamp || null,fields:fieldTypes(command)};
    if (!fresh && !continued) { display.trace("command-retired",info); return; }
    const visual = ["computer.label","computer.clear","computer.annotations.clear","computer.rect",
      "computer.box","computer.fill","computer.line","computer.circle","computer.polyline"].includes(type);
    const input = ["computer.move","computer.click","computer.drag","computer.scroll","computer.text",
      "computer.press","computer.hold","computer.release","computer.hotkey"].includes(type);
    if (!input && !visual) {
      // An inspection or review has its own output contract. Never pretend
      // that an unknown command was handled as an ordinary input.
      display.trace("unsupported",info);
      return;
    }
    const label = type === "computer.label";
    if (visual) display.trace(label ? "reply" : "annotation",info);
    else display.trace(stamp ? "requested" : "unmatched-picture",info);
    const current = () => display === this.#display && !display.signal.aborted &&
      !this.#cancelled.has(id) && this.#permitted?.() === true;
    // Only the receiver's accepted final command reaches this queue. Keep
    // the completion fence inside it, after the whole portal operation.
    this.#tail = this.#tail.then(async () => {
      if (!current()) return;
      let outcome: DesktopOutcome;
      if (input && (!stamp || !this.#frames.has(stamp))) {
        outcome = "skipped";
      } else if (label && update.kind !== "ready") {
        display.trace("label-failed",info);
        outcome = "failed";
      } else {
        const result = await display.apply(command);
        if (!current()) return;
        if (visual) {
          const clear = type === "computer.clear" || type === "computer.annotations.clear";
          const ok = result === (clear ? "cleared" : "displayed");
          display.trace(!ok ? "label-failed" : clear ? "label-cleared" : label ? "label-shown" : "annotation-shown",info);
          outcome = ok ? "succeeded" : "failed";
        } else {
          display.trace(result === "submitted" ? "submitted" : result === "unsupported" ? "unsupported" : "rejected",info);
          outcome = result === "submitted" ? "succeeded" : "failed";
        }
      }
      if (!this.#report || !current()) return;
      try {
        await this.#report(id,outcome,current);
        if (current()) display.trace("result-sent",{batch,type,result:outcome});
      } catch {
        if (current()) {
          display.trace("result-send-failed",{batch,type,result:outcome});
          this.close();
        }
      }
    }).catch(() => { display.trace(visual ? "label-failed" : "input-failed",info); this.close(); });
  }

  close() {
    this.#report = undefined;
    this.#display = this.#permitted = undefined;
    this.#pending = new WeakMap();
    this.#begun.clear();
    this.#cancelled.clear();
    this.#frames.clear();
  }
}

export type CalculatorButton = "launch" | "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "*" | "=";
type Box = readonly [number, number, number, number];
export type CalculatorFrame = Readonly<{
  pixels: Uint8Array;
  open: boolean;
  // Same Linux monotonic clock as the media child. No wall time, RPC
  // value, local receipt timestamp or frame counter can replace it.
  capturedNs?: bigint;
  buttons?: Readonly<Partial<Record<CalculatorButton, Box>>>;
}>;
type Picture = {
  frame: CalculatorFrame;
  targets: Map<CalculatorButton, Box>;
  references: Set<number>;
  active: boolean;
  arithmeticOnly?: boolean;
};
type Step = { picture: Picture; stamp: number; id: string; button?: CalculatorButton;
  keypad?: readonly CalculatorButton[]; enter?: true };

// A private, passive reducer for one reservation. A normalized update
// never exposes a position, arbitrary action or frame reference to a
// presenter. No platform input or outgoing result is generated here.
export class CalculatorInput {
  readonly guest = new GuestInput();
  #picture?: Picture;
  #retired = 0;
  #latest = 0;
  #move?: Step;
  #textBegin?: Step;
  #candidate?: Step & { clickID: string };
  #lease?: { move: string; click: string; cancel: AbortController };
  #steps = new WeakMap<Update, Step>();
  #stopped = false;

  publish(frame: CalculatorFrame, defer = false, replacement?: AbortSignal): ((ms: number) => boolean) | undefined {
    if (replacement) {
      if (this.#lease?.cancel.signal !== replacement || replacement.aborted || this.#picture) return;
    } else this.interrupt();
    if (this.#stopped || !frame.buttons || typeof frame.open !== "boolean") return;
    const required = frame.open ? "0123456789*=".split("") : ["launch"];
    const targets = new Map<CalculatorButton, Box>();
    if (Object.keys(frame.buttons).length !== required.length) return;
    for (const name of required as CalculatorButton[]) {
      if (!Object.hasOwn(frame.buttons, name)) return;
      const box = frame.buttons[name];
      if (!Array.isArray(box) || box.length !== 4 || !Array.from(box).every(Number.isSafeInteger)) return;
      const [l, t, r, b] = box;
      if (!(0 <= l && l < r && r <= syntheticFrame.width && 0 <= t && t < b && b <= syntheticFrame.height))
        return;
      for (const [x, y, right, bottom] of targets.values())
        if (l < right && r > x && t < bottom && b > y) return;
      targets.set(name, [l, t, r, b]);
    }
    const picture: Picture = { frame, targets, references: new Set(), active: !defer && !replacement };
    this.#picture = picture;
    // Only the local encoded-frame observer owns this closure. Inbound
    // timestamps and host frame fields can never populate the reference set.
    return ms => {
      if (picture !== this.#picture) return false;
      if (!Number.isSafeInteger(ms) || ms <= this.#latest) {
        this.interrupt(); // ambiguous/reused millisecond or clock regression
        return false;
      }
      this.#latest = ms;
      if (picture.references.size === 1024) {
        const oldest = picture.references.values().next().value!;
        picture.references.delete(oldest);
        this.#retired = oldest;
      }
      picture.references.add(ms);
      return true;
    };
  }

  // A timestamp may be observed while the host is still publishing
  // the image. Only current voice intent unlocks subsequent decoding.
  activate(arithmeticOnly = false) {
    if (this.#picture && !this.#lease) {
      this.#picture.active = true;
      this.#picture.arithmeticOnly = arithmeticOnly;
    }
  }

  confirmed(frame: CalculatorFrame) {
    return this.#picture?.frame === frame && this.#picture.references.size === 1;
  }

  // Called synchronously at decode. An observation arriving while a
  // command is queued cannot retroactively authorize it.
  project(update: Update, raw: Dict, command: Dict) {
    const picture = this.#picture;
    const stamp = raw.input_video_capture_ntp_ms;
    if (!picture?.active || picture.arithmeticOnly || update.kind !== "unavailable" ||
        update.reason !== "pointer" || update.begin ||
        typeof stamp !== "number" || stamp <= this.#retired ||
        !picture.references.has(stamp) || Object.keys(raw).length !== 4) return;
    if (command.type === "computer.click" && command.button === "left" && Object.keys(command).length === 2) {
      this.#steps.set(update, { picture, stamp, id: update.id });
    } else if (command.type === "computer.move" && Object.keys(command).length === 3) {
      const axis = (value: unknown) => {
        if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1) return;
        const absolute = (value as Dict).absolute;
        return typeof absolute === "number" && Number.isSafeInteger(absolute) ? absolute : undefined;
      };
      const x = axis(command.x), y = axis(command.y);
      if (x === undefined || y === undefined) return;
      for (const [button, [l, t, r, b]] of picture.targets) {
        if (l <= x && x < r && t <= y && y < b)
          this.#steps.set(update, { picture, stamp, id: update.id, button });
      }
    }
  }

  textBegin(update: Update, raw: Dict) {
    const picture = this.#picture, stamp = raw.input_video_capture_ntp_ms;
    if (picture?.active && picture.frame.open && typeof stamp === "number" &&
        stamp > this.#retired && picture.references.has(stamp))
      this.#steps.set(update, { picture, stamp, id: update.id });
  }

  continuesText(update: Update) {
    const start = this.#textBegin, step = this.#steps.get(update);
    return !!start && !!step?.keypad && step.id === start.id &&
      step.picture === start.picture && start.stamp === step.stamp;
  }

  // The native service can express a multiplication as text and Enter
  // in one command batch. Map that narrow grammar onto this Calculator's
  // existing buttons. No general text insertion, key dispatch or eval.
  multiplication(raw: unknown[], updates: Update[]) {
    const picture = this.#picture;
    if (!picture?.active || !picture.frame.open || raw.length < 2) return;
    const [text, enter] = updates.slice(-2);
    if ([text, enter].some(u => u.kind !== "unavailable" || u.reason !== "keyboard" || u.begin) ||
        updates.slice(0, -2).some(u => u.id !== text.id || (u.kind !== "delta" &&
          !(u.kind === "unavailable" && u.begin && this.#steps.has(u))))) return;
    const [a, b] = raw.slice(-2) as Dict[], stamp = a.input_video_capture_ntp_ms;
    if (typeof stamp !== "number" || stamp <= this.#retired || !picture.references.has(stamp) ||
        stamp !== b.input_video_capture_ntp_ms || text.id === enter.id ||
        Object.keys(a).length !== 4 || Object.keys(b).length !== 4) return;
    const first = a.command as Dict, second = b.command as Dict;
    if (first.type !== "computer.text" || second.type !== "computer.press" || second.key !== "enter" ||
        Object.keys(first).length !== 2 || Object.keys(second).length !== 2 ||
        typeof first.text !== "string" || !/^[0-9]{1,4}[*][0-9]{1,4}$/.test(first.text)) return;
    const keypad = Object.freeze([...(first.text + "=")] as CalculatorButton[]);
    this.#steps.set(text, { picture, stamp, id: text.id, button: "=", keypad });
    this.#steps.set(enter, { picture, stamp, id: enter.id, enter: true });
  }

  // Only adjacent, distinct, complete operations on the exact same
  // observed picture qualify. A subsequent passive label can accompany
  // the finished arithmetic batch while clip playback drains.
  observe(update?: Update, labelOnly = false) {
    const moved = this.#move;
    this.#move = undefined;
    if (this.#candidate?.keypad && labelOnly) return;
    if (this.#candidate) return this.interrupt();
    if (!update) return;
    const step = this.#steps.get(update);
    this.#steps.delete(update);
    if (!step || this.#picture !== step.picture || step.stamp <= this.#retired) return;
    if (update.kind === "unavailable" && update.begin) {
      this.#textBegin = step;
      return;
    }
    if (step.keypad) this.#textBegin = undefined;
    if (step.button !== undefined) this.#move = step;
    else if (moved?.picture === step.picture && moved.stamp === step.stamp && moved.id !== step.id &&
             !!moved.keypad === !!step.enter)
      this.#candidate = { ...moved, clickID: step.id };
  }

  // Bind the two accepted operations to a single private attempt until
  // its image is confirmed, even after the host takes the button.
  lease(frame: CalculatorFrame) {
    const candidate = this.#candidate;
    if (!candidate?.button || candidate.picture !== this.#picture || candidate.picture.frame !== frame) return;
    const current = candidate.stamp > this.#retired && candidate.picture.references.has(candidate.stamp);
    this.interrupt();
    if (!current) return;
    const cancel = new AbortController();
    this.#lease = { move: candidate.id, click: candidate.clickID, cancel };
    return Object.freeze({ button: candidate.button, signal: cancel.signal,
      ...(candidate.keypad ? { keypad: candidate.keypad } : {}) });
  }

  cancelOperation(id: string) {
    if (this.#textBegin?.id === id) this.#textBegin = undefined;
    if (this.#lease?.move === id || this.#lease?.click === id) this.interrupt();
  }

  confirmFrame(frame: CalculatorFrame, signal: AbortSignal) {
    const lease = this.#lease;
    if (!lease || lease.cancel.signal !== signal || signal.aborted || !this.confirmed(frame)) return false;
    this.#lease = undefined;
    lease.cancel.abort();
    return true;
  }

  interrupt() {
    const lease = this.#lease;
    this.#lease = undefined;
    this.#retired = this.#latest;
    this.#picture = this.#move = this.#textBegin = this.#candidate = undefined;
    this.#steps = new WeakMap();
    lease?.cancel.abort();
  }

  stop() { this.#stopped = true; this.interrupt(); this.guest.close(); }
}

const inputs = new WeakMap<object, CalculatorInput>();
export function calculatorInput(reservation: object) {
  let input = inputs.get(reservation);
  if (!input) inputs.set(reservation, input = new CalculatorInput());
  return input;
}
function valid(ok: unknown): asserts ok {
  if (!ok) throw new TypeError("Invalid application event");
}
function object(value: unknown): Dict {
  valid(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Dict;
}
function string(value: unknown) {
  valid(typeof value === "string" && !/[\ud800-\udfff]/u.test(value));
  return value;
}
function id(value: unknown) {
  const result = string(value);
  valid(result.length > 0);
  return result;
}
function int(value: unknown) {
  // Swift accepts wider Int64 and UInt64 values. Never round an identifier.
  valid(typeof value === "number" && Number.isSafeInteger(value));
  return value;
}
function optional<T>(value: unknown, read: (v: unknown) => T): T | undefined {
  return value == null ? undefined : read(value);
}
function history(value: unknown): History {
  const h = object(value);
  valid(typeof h.resume === "boolean");
  return {
    id: id(h.id), number: int(h.number), resume: h.resume,
    retentionDays: int(h.retention_days), remainingItems: int(h.remaining_items),
    lastItemSequence: optional(h.last_item_sequence, int),
  };
}

// Compare an independent native answer and the actual requested restoration
// state with the peer's first decoded event. No caller-provided success bit.
export function matchesAnswer(answer: Answer, event: Extract<Event, { kind: "created" }>) {
  const session = event.session;
  if (!answer.id || answer.id !== session.id || answer.stateRevision !== session.stateRevision) return false;
  const a = answer.history, b = session.history;
  if (!a || !b) return a === undefined && b === undefined;
  return event.windowIndex !== undefined && event.windowIndex >= 0 &&
    a.id === b.id && a.number === b.number && a.resume === b.resume &&
    a.retentionDays === b.retentionDays && a.remainingItems === b.remainingItems &&
    a.lastItemSequence === b.lastItemSequence;
}

function inImage(value: unknown) {
  valid(Array.isArray(value) && value.length === 2);
  const x = int(value[0]), y = int(value[1]);
  return x >= 0 && x < syntheticFrame.width && y >= 0 && y < syntheticFrame.height;
}

function unsupported(type: unknown): Unavailable {
  switch (type) {
    case "computer.press": case "computer.hold": case "computer.hotkey":
    case "computer.text": return "keyboard";
    case "computer.move": case "computer.click": case "computer.drag":
    case "computer.scroll": case "computer.angle": return "pointer";
    case "computer.inspect": return "inspection";
    case "computer.box": case "computer.fill": case "computer.rect": case "computer.line":
    case "computer.platter": case "computer.circle": case "computer.arc": case "computer.polyline":
    case "computer.canvas": case "computer.ink": case "computer.canvas.list":
    case "computer.annotations.clear": return "drawing";
    case "computer.task.activate": case "computer.task.dismiss": return "task";
    case "computer.sleep": case "computer.wait": case "computer.stop":
    case "computer.hangup": case "computer.release": case "computer.confirm":
    case "computer.confirm.cancel": return "control";
    default: return "unrecognized";
  }
}

function update(value: unknown, calculator?: CalculatorInput): Update {
  const u = object(value);
  const key = id(u.command_id);
  // ba4e84 and ba4ef0 use try? for capture time and command. A missing
  // timestamp can never establish a Calculator target.
  switch (u.op) {
    case "begin": {
      // A placement preview is distinct from a typing or ink stream. Project
      // only the plain visual preview subset, never arbitrary input text.
      const kind = optional(u.command_type, string);
      if (kind !== undefined && kind !== "computer.label" && kind !== "computer.task.finish") {
        const pending: Update = { kind: "unavailable", id: key, reason: unsupported(kind), begin: true };
        if (kind === "computer.text") calculator?.textBegin(pending, u);
        return pending;
      }
      if (kind === "computer.task.finish") return { kind: "begin", id: key, visual: false, role: "task" };
      if (u.preview == null)
        return { kind: "begin", id: key, visual: false, role: kind === "computer.label" ? "label" : undefined };
      const p = object(u.preview);
      if (p.at != null && !inImage(p.at))
        return { kind: "unavailable", id: key, reason: "outside-image", begin: true };
      return { kind: "begin", id: key, visual: p.at != null && p.style == null,
        role: kind === "computer.label" || p.at != null ? "label" : undefined };
    }
    case "delta":
      return { kind: "delta", id: key, append: u.field === "text" ? optional(u.append, string) : undefined };
    case "cancelled": return { kind: "cancelled", id: key };
    case "ready": {
      const result = { kind: "ready", id: key } as const;
      if (u.command == null) return result;
      const command = object(u.command);
      if (command.type === "computer.label") {
        if (!inImage(command.at)) return { kind: "unavailable", id: key, reason: "outside-image" };
        const text = string(command.text);
        valid(!/[\r\n]/.test(text));
        return { ...result, content: text };
      }
      if (command.type === "computer.task.finish") {
        const task = int(command.task_id);
        valid(task > 0);
        return { ...result, taskFinished: task };
      }
      const unavailable: Update = { kind: "unavailable", id: key, reason: unsupported(command.type) };
      if (unavailable.reason === "pointer") calculator?.project(unavailable, u, command);
      return unavailable;
    }
    default: throw new TypeError("Unknown update operation");
  }
}

function project(value: unknown, calculator?: CalculatorInput): Event {
  const e = object(value);
  switch (string(e.type)) {
    case "session.created": {
      const s = object(e.session);
      return {
        kind: "created", windowIndex: optional(s.window_index, int),
        session: { id: id(s.id), stateRevision: optional(s.state_revision, int), history: optional(s.history, history) },
      };
    }
    case "input.accepted":
      valid(e.delivery === "inference_transport");
      return { kind: "accepted", receipt: {
        clientEventID: id(e.client_event_id), submissionID: optional(e.submission_id, id),
      }};
    case "computer.commands": {
      const batch = int(e.batch_seq);
      valid(batch >= 0 && Array.isArray(e.updates));
      const updates = e.updates.map(value => update(value, calculator));
      calculator?.guest.project(updates, e.updates, batch);
      calculator?.multiplication(e.updates, updates);
      return { kind: "commands", batch, updates };
    }
    case "computer.label.updated":
      return { kind: "label", id: id(e.label_id), title: optional(e.title, string) };
    case "session.closed": {
      const reason = string(e.reason);
      valid(reason === "client_closed" || reason === "expired" || reason === "protocol_error" || reason === "server_closed");
      return { kind: "closed", reason };
    }
    case "error": {
      const issue = object(e.error);
      const code = string(issue.code);
      const kind = optional(issue.type, string);
      optional(issue.client_event_id, string);
      string(issue.message);
      // The native receive boundary has already recorded the original error.
      // Keep peer-supplied text out of the presenter and transport state.
      // 393270 -> bba924 -> bbae5c. Startup still fails immediately.
      return { kind: "error", deferred: kind === "service_unavailable_error" &&
        (code === "internal_error" || code === "model_busy") };
    }
    // Recognized non-presentation classes. Do not expose their contents or
    // mistake a control event during startup for an unsupported extension.
    case "computer.safety.started": case "computer.safety.finished":
    case "computer.inspect.started": case "telemetry.frame": case "tool.call":
    case "memory.attachment.request": case "memory.attachment.chunk":
    case "memory.attachment.unavailable": case "memory.history.request": case "memory.update":
      return { kind: "control" };
    default:
      calculator?.guest.diagnostic("unsupported-event",e);
      return { kind: "unsupported" };
  }
}

export function decode(bytes: Uint8Array, calculator?: CalculatorInput): Event {
  if (bytes.byteLength > maximumBytes) return { kind: "rejected", reason: "oversized" };
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { kind: "rejected", reason: "invalidJSON" };
  }
  try { return project(raw, calculator); }
  catch {
    if (raw && typeof raw === "object" && !Array.isArray(raw))
      calculator?.guest.diagnostic("invalid-event",raw as Dict);
    return { kind: "rejected", reason: "invalidEvent" };
  }
}
