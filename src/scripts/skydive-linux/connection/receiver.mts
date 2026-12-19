import { decode, matchesAnswer } from "./decoder.mts";
import { DuplicateInput, maximumPendingInputs } from "./outgoing.mts";
import type { Answer, CalculatorInput, Event, Receipt, Unavailable, Update } from "./decoder.mts";
import type { Signal } from "../local-session.mts";

// A presenter may replace plain text on its own surface. It gets no native
// handles, command body, placement, input or service diagnostics. Render
// strings as text, never HTML. An operation ID is not a submission ID.
export type Presentation =
  | { kind: "preview" | "content"; id: string; text: string; attribution: "unverified" }
  | { kind: "retire"; id: string }
  | { kind: "clear" }
  | { kind: "receipt"; ticket: symbol }
  | { kind: "task-finished"; task: number; attribution: "unverified" }
  | { kind: "status" };

export type NativeCallbacks = {
  answer(answer: Answer): void;
  transportReady(): void;
  message(bytes: Uint8Array): void;
  interrupted(): void;
  startupTimeout(): void;
  transportFailed(): void;
  end(): void;
};

type Observation =
  | { type: "answer"; value: Answer }
  | { type: "transport" | "eof" | "timeout" | "transport-failed" }
  | { type: "event"; value: Event; epoch: number };
type Receive = (signal: Signal) => Promise<unknown>;
type Phase = "starting" | "ready" | "failed" | "closed" | "retired";

// Local bounds, independent of the peer's own stream capacity.
const maxPending = maximumPendingInputs;
const maxPreviewChars = 65_536;
// Keep terminal IDs until owner revocation. A sliding cache can re-admit a
// delayed operation once it falls off the end. Bound both count and storage.
const maxIDs = 4096;
const maxIDChars = 262_144;

// One instance per native peer. No renderer or stdin entry point. Receipt
// tracking, readiness and revocation carry over from the research receiver.
export class Receiver {
  #phase: Phase = "starting";
  readonly #calculator?: CalculatorInput;
  #receive?: Receive;
  #present: (output: Presentation) => void;
  #fail: (kind?: "preview" | "content") => void;
  #failedKind?: "preview" | "content";
  #unavailable?: (reason: Unavailable, stage: "begin" | "ready") => void;
  #queue: Observation[] = [];
  #running = false;
  #answer?: Answer;
  #creation?: Extract<Event, {kind: "created"}>;
  #transport = false;
  #deferred = false;
  #batch = 1;
  #receipts = new Map<string, { submissionID?: string; ticket: symbol }>();
  #writing?: { receipt: Receipt; ticket: symbol };
  #paused = false;
  #open = new Map<string, { preview?: string; role?: "label" | "task" }>();
  // Terminal for presentation. A withheld begin can still be followed
  // by its own ready update. Keep only its category, never its body.
  #terminal = new Map<string, Unavailable | undefined>();
  #submitted = new Set<string>();
  #idChars = 0;
  #epoch = 0;
  #cleared = false;
  #completedLabel?: string;
  #reason?: string;
  #serviceReason?: Extract<Event, { kind: "closed" }>["reason"];

  constructor(present: (output: Presentation) => void, onDeliveryFailure: (kind?: "preview" | "content") => void,
              unavailable?: (reason: Unavailable, stage: "begin" | "ready") => void,
              calculator?: CalculatorInput) {
    this.#calculator = calculator;
    this.#present = event => {
      try { present(event); }
      catch (error) {
        if (event.kind === "preview" || event.kind === "content") this.#failedKind = event.kind;
        throw error;
      }
    };
    this.#fail = onDeliveryFailure;
    this.#unavailable = unavailable;
  }

  get phase() { return this.#phase; }
  get reason() { return this.#reason; }
  get serviceReason() { return this.#serviceReason; }
  get #active() { return this.#phase === "starting" || this.#phase === "ready"; }

  readonly callbacks: NativeCallbacks = {
    answer: value => {
      if (!this.#active) return;
      try {
        this.#push({ type: "answer", value: { id: value.id, stateRevision: value.stateRevision,
          history: value.history && { ...value.history } } });
      } catch { this.#push({ type: "transport-failed" }); }
    },
    transportReady: () => this.#push({ type: "transport" }),
    message: bytes => {
      if (!this.#active) return;
      // Decode while the callback owns the buffer. Never retain foreign memory.
      this.#push({ type: "event", value: decode(bytes, this.#calculator), epoch: this.#epoch });
    },
    interrupted: () => {
      if (!this.#active) return;
      this.#calculator?.interrupt();
      this.#calculator?.guest.close();
      this.#epoch++;
      this.#completedLabel = undefined;
      for (const [id, pending] of this.#terminal) if (pending) this.#terminal.set(id, undefined);
      for (const id of this.#open.keys()) this.#terminal.set(id, undefined);
      this.#open.clear();
      try { this.#present({ kind: "clear" }); }
      catch { this.#deliveryFailed(); }
    },
    startupTimeout: () => this.#push({ type: "timeout" }),
    transportFailed: () => this.#push({ type: "transport-failed" }),
    end: () => this.#push({ type: "eof" }),
  };

  listen(receive: Receive) {
    if (this.#receive || !this.#active) throw Error("Receiver unavailable");
    this.#receive = receive;
    this.#drain();
  }

  expect(receipt: Receipt) {
    const ticket = this.beginWrite(receipt);
    this.commitWrite(ticket);
    return ticket;
  }

  // An identifier must be reserved before the asynchronous native call, but
  // a successful send precedes insertion into pendingInput on the Mac.
  beginWrite(receipt: Receipt) {
    if (this.#phase === "ready" && this.#submitted.has(receipt.clientEventID)) throw new DuplicateInput();
    if (this.#phase !== "ready" || this.#writing || typeof receipt.clientEventID !== "string" || !receipt.clientEventID ||
        (receipt.submissionID !== undefined && (typeof receipt.submissionID !== "string" || !receipt.submissionID)) ||
        this.#receipts.size >= maxPending ||
        !this.#remember(receipt.clientEventID.length + (receipt.submissionID?.length ?? 0)))
      throw Error("Invalid pending submission");
    this.#submitted.add(receipt.clientEventID);
    const ticket = Symbol();
    this.#writing = { receipt: { ...receipt }, ticket };
    return ticket;
  }

  commitWrite(ticket: symbol) {
    if (this.#phase !== "ready" || !this.#writing || this.#writing.ticket !== ticket)
      throw Error("Write cancelled or retired");
    const { receipt } = this.#writing;
    this.#receipts.set(receipt.clientEventID, { submissionID: receipt.submissionID, ticket });
    this.#writing = undefined;
    this.#paused = false;
    this.#drain();
  }

  #remember(chars: number) {
    if (this.#open.size + this.#terminal.size + this.#submitted.size >= maxIDs ||
        this.#idChars + chars > maxIDChars) return false;
    this.#idChars += chars;
    return true;
  }

  #push(item: Observation) {
    if (!this.#active) return;
    if (this.#writing && (item.type === "transport-failed" || item.type === "eof" ||
        (item.type === "event" && (item.value.kind === "closed" || item.value.kind === "rejected" ||
          (item.value.kind === "error" && !item.value.deferred))))) {
      this.#paused = false;
      this.#writing = undefined;
      this.#queue.length = 0;
    }
    if (this.#queue.length >= maxPending) {
      this.#paused = false;
      this.#queue.length = 0;
      this.#queue.push({ type: "transport-failed" });
    } else {
      this.#queue.push(item);
    }
    this.#drain();
  }

  #drain() {
    if (this.#running || !this.#receive || this.#paused) return;
    this.#running = true;
    void this.#run().catch(() => this.#deliveryFailed()).finally(() => {
      this.#running = false;
      if (this.#queue.length && this.#active) this.#drain();
    });
  }

  #deliveryFailed() {
    try { this.revoke(); } catch { /* cleanup still owns the peer */ }
    this.#fail(this.#failedKind);
  }

  async #run() {
    while (this.#active && this.#queue.length) {
      const item = this.#queue.shift()!;
      switch (item.type) {
        case "transport-failed": return this.#finish("failed", "transport");
        case "timeout":
          if (this.#phase === "starting") return this.#finish("failed", "startup-timeout");
          break;
        case "eof":
          if (this.#deferred) return this.#finish("failed", "deferred-error");
          return this.#finish(this.#phase === "ready" ? "closed" : "failed", "stream-ended");
        case "answer":
          if (this.#answer || typeof item.value.id !== "string" || !item.value.id)
            return this.#finish("failed", "invalid-answer");
          this.#answer = item.value;
          break;
        case "transport":
          if (!this.#transport) {
            this.#transport = true;
            await this.#receive!({ kind: "transport-ready" });
          }
          break;
        case "event": {
          const event = item.value;
          if (event.kind === "control" || event.kind === "error" || event.kind === "unsupported")
            this.#calculator?.interrupt();
          else if (event.kind !== "commands") this.#calculator?.observe();
          if (event.kind === "rejected") return this.#finish("failed", event.reason);
          if (event.kind === "unsupported") break;
          if (event.kind === "created") {
            if (this.#creation) return this.#finish("failed", "duplicate-creation");
            this.#creation = event;
            break;
          }
          if (event.kind === "error") {
            if (this.#phase !== "ready" || !event.deferred) return this.#finish("failed", "application-error");
            this.#deferred = true;
            break;
          }
          if (this.#phase !== "ready") return this.#finish("failed", "unexpected-startup-event");
          switch (event.kind) {
            case "closed":
              this.#serviceReason = event.reason;
              if (this.#deferred) return this.#finish("failed", "deferred-error");
              return this.#finish(event.reason === "protocol_error" ? "failed" : "closed", event.reason);
            case "accepted": {
              const { clientEventID, submissionID } = event.receipt;
              if (this.#writing?.receipt.clientEventID === clientEventID &&
                  this.#writing.receipt.submissionID === submissionID) {
                this.#queue.unshift(item);
                this.#paused = true;
                return;
              }
              const expected = this.#receipts.get(clientEventID);
              if (!expected || expected.submissionID !== submissionID)
                return this.#finish("failed", "unexpected-receipt");
              this.#receipts.delete(clientEventID);
              this.#present({ kind: "receipt", ticket: expected.ticket });
              break;
            }
            case "label":
              this.#present({ kind: "status" });
              break;
            case "control": break;
            case "commands":
              if (event.batch !== this.#batch++) return this.#finish("failed", "batch-order");
              for (const update of event.updates) {
                if (!this.#active) return;
                if (!this.#apply(update, item.epoch)) return this.#finish("failed", "operation-limit");
              }
          }
          break;
        }
      }
      if (this.#phase === "starting" && this.#creation && this.#answer) {
        if (!matchesAnswer(this.#answer, this.#creation)) return this.#finish("failed", "creation-mismatch");
        if (this.#transport) {
          this.#phase = "ready";
          await this.#receive!({ kind: "app-ready" });
        }
      }
    }
  }

  #apply(update: Update, epoch: number) {
    const id = update.id;
    if (epoch === this.#epoch) this.#calculator?.guest.accept(update,
      !this.#terminal.has(id) && !this.#open.has(id),
      (!!this.#terminal.get(id) && update.kind === "unavailable" && this.#terminal.get(id) === update.reason) ||
      (this.#open.get(id)?.role === "label" && update.kind === "ready" && update.content !== undefined));
    if (epoch === this.#epoch && update.kind === "cancelled") this.#calculator?.cancelOperation(id);
    const labelOnly = epoch === this.#epoch && !this.#terminal.has(id) && (
      (update.kind === "ready" && update.content !== undefined) ||
      (update.kind === "begin" && update.role === "label") ||
      (update.kind === "delta" && this.#open.get(id)?.role === "label"));
    // A text begin is terminal for presentation. Only its independently
    // verified final text + Enter can complete the private keypad action.
    const completedText = this.#terminal.get(id) === "keyboard" && this.#calculator?.continuesText(update);
    this.#calculator?.observe(epoch === this.#epoch && (!this.#terminal.has(id) || completedText) && !this.#open.has(id)
      ? update : undefined, labelOnly);
    if (this.#terminal.has(id)) {
      // A late cancellation can revoke a still-visible answer, but
      // cannot reopen the operation or retire an unrelated replacement.
      if (epoch === this.#epoch && update.kind === "cancelled" && this.#completedLabel === id) {
        this.#completedLabel = undefined;
        this.#present({ kind: "retire", id });
      }
      const pending = this.#terminal.get(id);
      if (pending && update.kind !== "delta") {
        // Any cancellation, second begin or change of role disarms this
        // observation permanently. No update can reopen the operation.
        this.#terminal.set(id, undefined);
        if (epoch === this.#epoch && update.kind === "unavailable" && !update.begin && pending === update.reason)
          this.#unavailable?.(pending, "ready");
      }
      return true;
    }
    if (!this.#open.has(id) && !this.#remember(id.length)) return false;
    if (epoch !== this.#epoch) {
      this.#open.delete(id);
      this.#terminal.set(id, undefined);
      return true;
    }
    const opened = this.#open.get(id);
    const role = update.kind === "begin" ? update.role :
      update.kind !== "ready" ? undefined : update.content !== undefined ? "label" :
        update.taskFinished !== undefined ? "task" : undefined;
    if (opened?.role && role && opened.role !== role)
      update = { kind: "unavailable", id, reason: "inconsistent-kind",
        ...(update.kind === "begin" ? { begin: true } : {}) };
    switch (update.kind) {
      case "unavailable": {
        // A control stream cannot change roles later and masquerade as
        // a reply. Retire an earlier visible preview for this ID only.
        const visual = opened?.preview !== undefined;
        this.#open.delete(id);
        this.#terminal.set(id, update.begin && !opened ? update.reason : undefined);
        this.#unavailable?.(update.reason, update.begin ? "begin" : "ready");
        if (visual) this.#present({ kind: "retire", id });
        break;
      }
      case "begin":
        if (this.#open.has(id)) break;
        if (this.#open.size >= maxPending) return false;
        this.#open.set(id, { preview: update.visual ? "" : undefined, role: update.role });
        break;
      case "delta": {
        if (!this.#open.has(id)) {
          // A delta that lacks a begin cannot establish a visual operation.
          if (this.#open.size >= maxPending) return false;
          this.#open.set(id, {});
        }
        if (opened?.preview === undefined || !update.append) break;
        const text = opened.preview + update.append;
        if (text.length > maxPreviewChars) return false;
        opened.preview = text;
        this.#completedLabel = undefined;
        this.#present({ kind: "preview", id, text, attribution: "unverified" });
        break;
      }
      case "cancelled":
        this.#open.delete(id);
        this.#terminal.set(id, undefined);
        this.#present({ kind: "retire", id });
        break;
      case "ready": {
        const visual = opened?.preview !== undefined;
        this.#terminal.set(id, undefined);
        this.#open.delete(id);
        if (visual) this.#present({ kind: "retire", id });
        if (!this.#active || epoch !== this.#epoch) break;
        if (update.content) {
          this.#completedLabel = id;
          this.#present({ kind: "content", id, text: update.content, attribution: "unverified" });
        }
        if (update.taskFinished !== undefined)
          this.#present({ kind: "task-finished", task: update.taskFinished, attribution: "unverified" });
      }
    }
    return true;
  }

  async #finish(phase: "closed" | "failed", reason: string) {
    this.#phase = phase;
    this.#reason = reason;
    this.revoke();
    await this.#receive!({ kind: phase });
  }

  revoke() {
    this.#completedLabel = undefined;
    this.#calculator?.stop();
    if (this.#active) this.#phase = "retired";
    this.#epoch++;
    this.#queue.length = 0;
    this.#receipts.clear();
    this.#writing = undefined;
    this.#paused = false;
    this.#open.clear();
    this.#terminal.clear();
    this.#submitted.clear();
    this.#idChars = 0;
    this.#creation = this.#answer = undefined;
    if (!this.#cleared) {
      this.#cleared = true;
      this.#present({ kind: "clear" });
    }
  }
}
