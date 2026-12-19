import type { LocalDesktop } from "../local-companion.mts";
import type { Receipt, Unavailable } from "./decoder.mts";
import { calculatorInput } from "./decoder.mts";
export type { GuestDisplay, CalculatorFrame, CalculatorButton } from "./decoder.mts";
import type { CloseObservation } from "./close.mts";
import { DuplicateInput, validateDraft } from "./outgoing.mts";
import type { Served } from "./outgoing.mts";
export type { Served } from "./outgoing.mts";
export { encodeInput, prepareInitialMessages, prepareDesktopStartup, prepareOrdinaryOffer } from "./outgoing.mts";
export type { DesktopContext, DesktopReasoning, PublishedModelSpeeds } from "./outgoing.mts";
import { observeChannel } from "./channel.mts";
import { Receiver } from "./receiver.mts";
import type { NativeCallbacks, Presentation } from "./receiver.mts";
export { passiveText } from "./presenter.mts";
export { LinuxSessionOwner } from "./owner.mts";
export { createDesktopOffer, LinuxSignallingClient, desktopApplicationPlan } from "./admission.mts";
export type { ApplicationPlan, AuthenticatedOffer } from "./admission.mts";
export type { SignedInClient, AuthorizedSession, SyntheticSurface, MicrophoneSink, CalculatorLease } from "./owner.mts";

type Desktop = ConstructorParameters<typeof LocalDesktop>[0];
type Prepare = NonNullable<Desktop["prepare"]>;
type Peer = Awaited<ReturnType<Prepare>>;

type Subscription = NativeCallbacks & {
  // If the native peer exposes an existing WebRTC channel, pass it here
  // instead of forwarding transportReady/message manually.
  applicationChannel(channel: RTCDataChannel): void;
};

// Only the approved native owner can supply this capability. No renderer RPC,
// raw credentials, service address, feature decision or SDP crosses this API.
export interface NativeReservation {
  // open starts the reserved peer, stopCompanion closes it and shutdown must
  // also release a reservation that never reached open.
  controller: Peer["controller"];
  // Attach before open. Revocation must detach callbacks, abort work and
  // prevent new sends. The answer comes independently from trusted signalling.
  subscribe(callbacks: Subscription, lifetime: AbortSignal): void;
  // The receiver has matched the admission and the current LocalSession has
  // accepted application readiness. Invocation is local to this claim.
  applicationReady?(lifetime: AbortSignal): Receipt | void;
  flushInitial?(lifetime: AbortSignal, reserve: (receipt: Receipt) => () => void): Promise<void> | void;
  requestClose?(lifetime: AbortSignal): Promise<void>;
  serviceClose?(reason: NonNullable<CloseObservation["serviceReason"]>): void;
  observePresentation?(event: Presentation, lifetime: AbortSignal): void | Served;
  unavailable?(reason: Unavailable, lifetime: AbortSignal, stage: "begin" | "ready"): void;
  presentationFailed?(kind: "preview" | "content", lifetime: AbortSignal): void;
  // Register the native event/submission identifiers BEFORE dispatch. Never
  // infer either from an incoming receipt or generate an identifier here.
  submit(draft: string, register: (receipt: Receipt) => symbol, lifetime: AbortSignal): Promise<void>;
}

export interface SessionOwner {
  reserve(lifetime: AbortSignal): Promise<NativeReservation>;
}

// Supply the returned function as Desktop.prepare behind the existing
// per-window eligibility, onboarding and revocable desktop grant.
type Present = (view: Presentation, served?: Served) => void;
export function preparePeer(owner: SessionOwner | undefined, present: Present): Prepare {
  return async lifetime => {
    lifetime.throwIfAborted();
    if (!owner) throw Error("Native Skydive session owner unavailable");
    const reservation = await owner.reserve(lifetime);
    if (lifetime.aborted) {
      await reservation.controller.shutdown();
      lifetime.throwIfAborted();
    }
    return bind(reservation, present, lifetime);
  };
}

function bind(native: NativeReservation, present: Present, lifetime: AbortSignal): Peer {
  const underlying = native.controller;
  const local = new AbortController();
  const signal = local.signal;
  let receive: Parameters<Peer["listen"]>[0] | undefined;
  let started = false;
  let stopping: Promise<void> | undefined;
  let graceful: Promise<void> | undefined;
  let startupWrites: Promise<void> | void = undefined;
  let shutdown: Promise<void> | undefined;
  let interrupted = false;
  let observed = false;
  const receiver = new Receiver(event => {
    const served = signal.aborted ? undefined : native.observePresentation?.(event, signal);
    present(event, served || undefined);
  }, kind => {
    if (kind && !signal.aborted) {
      try { native.presentationFailed?.(kind, signal); } catch { /* never postpone shutdown */ }
    }
    // An exception from the presenter must not leave a live peer. Ask
    // LocalSession to revoke its exact owner, with direct cleanup as fallback.
    interrupt("delivery");
    void Promise.resolve().then(() => receive?.({ kind: "failed" }))
      .catch(() => undefined).then(dispose).catch(() => undefined);
  }, (reason, stage) => {
    if (!signal.aborted) native.unavailable?.(reason, signal, stage);
  }, calculatorInput(native));

  function interrupt(reason: string) {
    if (signal.aborted) return;
    if (reason === "stop" && !lifetime.aborted) {
      if (graceful) return;
      if (receiver.phase === "ready" && native.requestClose) {
        // Retire the presenter immediately. Keep only the close drain alive.
        // The separate lifetime listener still preempts this wait on loss.
        try { receiver.revoke(); } catch { interrupted = true; }
        if (!signal.aborted) {
          try {
            graceful = native.requestClose(signal)
              .catch(() => { interrupted = true; })
              .finally(() => interrupt("finalize"));
            return;
          } catch { interrupted = true; }
        }
      }
    }
    lifetime.removeEventListener("abort", abort);
    local.abort();
    try { receiver.revoke(); } catch { interrupted = true; }
    if (started) {
      try { underlying.interruptOutput(reason); } catch { interrupted = true; }
    }
  }
  function abort() { interrupt("abort"); }
  function stop() {
    interrupt("stop");
    return stopping ??= Promise.resolve(graceful).then(() => underlying.stopCompanion()).then(() => {
      if (interrupted) throw Error("Output interruption failed");
    });
  }
  function dispose() {
    interrupt("shutdown");
    return shutdown ??= Promise.resolve().then(async () => {
      try { await (stopping ?? graceful); }
      finally { await underlying.shutdown(); }
      if (interrupted) throw Error("Output interruption failed");
    });
  }
  lifetime.addEventListener("abort", abort, { once: true });

  return {
    controller: {
      async open() {
        signal.throwIfAborted();
        if (started) throw Error("Peer already started");
        started = true;
        try {
          native.subscribe({
            ...receiver.callbacks,
            applicationChannel(channel) {
              if (signal.aborted) return;
              if (observed) return receiver.callbacks.transportFailed();
              observed = true;
              try { observeChannel(channel, receiver.callbacks, signal); }
              catch { receiver.callbacks.transportFailed(); }
            },
          }, signal);
          signal.throwIfAborted();
          return await underlying.open();
        } catch {
          await dispose();
          throw Error("Native session open failed");
        }
      },
      interruptOutput: interrupt,
      stopCompanion: stop,
      shutdown: dispose,
      async sampleActivePeer() {
        signal.throwIfAborted();
        if (receiver.phase !== "ready") throw Error("Application not ready");
        const value = await underlying.sampleActivePeer();
        signal.throwIfAborted();
        return value;
      },
    },
    listen(listener, scope) {
      if (!started || scope !== lifetime || signal.aborted || receive) throw Error("Invalid peer owner");
      receive = listener;
      receiver.listen(async event => {
        if (receiver.serviceReason && !signal.aborted) native.serviceClose?.(receiver.serviceReason);
        const state = await listener(event);
        if (event.kind === "app-ready" && state === "app-ready" && !signal.aborted) {
          const initial = native.applicationReady?.(signal);
          if (initial) receiver.expect(initial);
          startupWrites = native.flushInitial?.(signal, receipt => {
            signal.throwIfAborted();
            const ticket = receiver.beginWrite(receipt);
            return () => receiver.commitWrite(ticket);
          });
          if (startupWrites) await startupWrites;
        }
        return state;
      });
    },
    async submit(draft, scope) {
      if (scope !== lifetime || signal.aborted || receiver.phase !== "ready" || !draft.trim())
        throw Error("Native submission unavailable");
      validateDraft(draft);
      if (startupWrites) {
        await startupWrites;
        signal.throwIfAborted();
      }
      let ticket: symbol | undefined;
      let accepting = true;
      try {
        await native.submit(draft, receipt => {
          signal.throwIfAborted();
          if (!accepting || ticket) throw Error("Invalid submission registration");
          ticket = receiver.beginWrite(receipt);
          return ticket;
        }, signal);
        signal.throwIfAborted();
        if (!ticket) throw Error("Missing submission registration");
        receiver.commitWrite(ticket);
      } catch (error) {
        if (error instanceof DuplicateInput && !ticket) throw error;
        if (!signal.aborted) receiver.callbacks.transportFailed();
        throw Error("Native submission failed");
      } finally {
        accepting = false;
      }
    },
  };
}
