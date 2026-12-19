// Graceful shutdown is permitted only for an explicit stop on a live claim.
// An owner/grant abort always wins and cannot send a fresh close event.
import { decode } from "./decoder.mts";
import type { Event } from "./decoder.mts";
import { closeWaitMs, encodeClose } from "./outgoing.mts";

type RemoteClose = Extract<Event, { kind: "closed" }>["reason"];
export type CloseObservation = Readonly<{
  outcome: "service-close" | "deadline" | "cancelled" | "write-failed" | "transport-lost" | "application-error";
  sent: boolean;
  serviceReason?: RemoteClose;
}>;

// A data-channel write can complete in the same read as an incoming event.
// Preserve both facts independently. An expired session or server close
// never becomes a successful client-initiated close.
export class CloseDrain {
  #settle!: (result: CloseObservation) => void;
  readonly result = new Promise<CloseObservation>(resolve => { this.#settle = resolve; });
  #signal: AbortSignal;
  #sent = false;
  #done = false;
  #timer?: ReturnType<typeof setTimeout>;
  #reason?: RemoteClose;
  #cancel = () => this.#end("cancelled");

  constructor(signal: AbortSignal, write: (frame: string) => Promise<void>) {
    this.#signal = signal;
    if (signal.aborted) { this.#cancel(); return; }
    signal.addEventListener("abort", this.#cancel, { once: true });
    // Use the same one-second budget as the native finalizer, including
    // the cross-process write so a stalled native child cannot hang stop.
    this.#timer = setTimeout(() => this.#end("deadline"), closeWaitMs);
    try {
      void write(encodeClose(signal)).then(() => {
        if (this.#done) return;
        this.#sent = true;
        if (this.#reason) this.#end("service-close");
      }, () => this.#end("write-failed"));
    } catch {
      this.#end("write-failed");
    }
  }

  observe(bytes: Uint8Array) {
    if (this.#done || this.#reason) return;
    const event = decode(bytes);
    if (event.kind === "closed") {
      this.#reason = event.reason;
      if (this.#sent) this.#end("service-close");
    } else if (event.kind === "error" || event.kind === "rejected") {
      this.#end("application-error");
    }
  }

  transportLost() { this.#end("transport-lost"); }

  #end(outcome: CloseObservation["outcome"]) {
    if (this.#done) return;
    this.#done = true;
    clearTimeout(this.#timer);
    this.#signal.removeEventListener("abort", this.#cancel);
    this.#settle(Object.freeze({ outcome, sent: this.#sent,
      ...(this.#reason ? { serviceReason: this.#reason } : {}) }));
  }
}
