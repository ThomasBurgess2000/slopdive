// A single-use synthetic-media reservation for the trusted Linux window.
// The host retains login, per-account policy, onboarding and desktop grants.
// This module has no URLs, tokens, renderer IPC or fallback remote peer.
import { monotonicNs, NativePeer, validPCM } from "./native-peer.mjs";
import { ordinaryTiming, withinLifetime } from "./admission.mts";
import { AttemptEvidence, encodeDesktopResult, scheduleStartupTiming, prepareDesktopStartup, ReplyObservation, writeDeferredInputs } from "./outgoing.mts";
import type { InitialMessages } from "./outgoing.mts";
import { CloseDrain } from "./close.mts";
import type { CloseObservation } from "./close.mts";
import type { ChannelPlan, SurfaceEdit } from "./native-peer.mjs";
import { calculatorInput, syntheticFrame } from "./decoder.mts";
import type { GuestDisplay, Answer, CalculatorButton, CalculatorFrame, CalculatorInput, Receipt, Unavailable } from "./decoder.mts";
export type { CalculatorFrame } from "./decoder.mts";
import type { Presentation } from "./receiver.mts";
import type { NativeReservation, SessionOwner } from "./session.mts";

type Subscription = Parameters<NativeReservation["subscribe"]>[0];

// A single clock for a single claim, rearmed only at a new boundary. The
// Linux preparation/gather and exchange watchdogs are local upper bounds.
// Channel and application waits begin only after applying the answer.
export class StartupDeadlines {
  readonly #limit: number;
  readonly #expired: () => void;
  #stage: "idle" | "gather" | "exchange" | "channel" | "application" | "done" = "idle";
  #timer?: ReturnType<typeof setTimeout>;

  constructor(limit: number, expired: () => void) {
    this.#limit = limit;
    this.#expired = expired;
  }

  #arm(ms: number) {
    clearTimeout(this.#timer);
    const stage = this.#stage;
    this.#timer = setTimeout(() => {
      if (this.#stage !== stage) return;
      this.cancel();
      this.#expired();
    }, Math.min(ms, this.#limit));
  }

  gather() {
    if (this.#stage !== "idle") throw Error("Invalid gathering lifetime");
    this.#stage = "gather";
    this.#arm(this.#limit);
  }

  exchange() {
    if (this.#stage !== "gather") throw Error("Invalid offer lifetime");
    this.#stage = "exchange";
    this.#arm(ordinaryTiming.requestMs);
  }

  applied() {
    if (this.#stage !== "exchange") throw Error("Invalid answer lifetime");
    this.#stage = "channel";
    this.#arm(ordinaryTiming.channelMs);
  }

  channelOpened() {
    if (this.#stage !== "channel") return false;
    this.#stage = "application";
    this.#arm(ordinaryTiming.createdMs);
    return true;
  }

  ready() {
    if (this.#stage !== "application") throw Error("Invalid readiness lifetime");
    this.cancel();
  }

  cancel() {
    this.#stage = "done";
    clearTimeout(this.#timer);
  }
}

// These are local ownership contracts, not an assertion that a matching
// vendor API exists. Only an authorized service client may supply them.
export interface AuthorizedSession {
  readonly dispatchedAt?: number;
  readonly emptyDesktop?: boolean;
  readonly remote: RTCSessionDescriptionInit;
  readonly expected: Answer; // independent signalling result and requested restoration state
  readonly initialReceipt?: Receipt;
  readonly afterReady?: InitialMessages;
  readonly revoked?: AbortSignal;
  submit(draft: string, register: Parameters<NativeReservation["submit"]>[1], signal: AbortSignal,
         send: (frame: Uint8Array | string) => Promise<void>): Promise<void>;
  close(): Promise<void>;
}

export interface SignedInClient {
  // One capability for the current account, window, policy and permission
  // lifetime. The owning host must revoke it on any change.
  readonly revoked: AbortSignal;
  // Optional additional lifetime pinned by the trusted window after its
  // real chooser. Never supplied by a renderer, the service or the peer.
  readonly desktopGrant?: AbortSignal;
  // Live getter on the trusted window only. Derived from an authorized,
  // active host stream. A previously granted permission is insufficient.
  readonly microphoneGrant?: AbortSignal;
  readonly channel: ChannelPlan;
  readonly startupMs: number;
  // Handles admission, offer exchange and application bootstrap. Cancellation
  // must abort the request and release an unclaimed remote reservation.
  exchange(offer: RTCSessionDescriptionInit, signal: AbortSignal): Promise<AuthorizedSession>;
}

export type SyntheticSurface = Readonly<{
  click(x: number, y: number): Promise<boolean>;
  insert(text: string): Promise<boolean>;
  key(name: string): Promise<boolean>;
  pixels(): Promise<Uint8Array | undefined>;
  interrupt(): Promise<boolean>;
}>;

export type CalculatorLease = Readonly<{
  button: CalculatorButton;
  keypad?: readonly CalculatorButton[];
  correction?: true;
  signal: AbortSignal;
  complete(next: CalculatorFrame): Promise<boolean>;
  cancel(): void;
}>;

export type MicrophoneSink = Readonly<{
  write(pcm: Uint8Array): Promise<boolean>;
  bindDesktop(display: GuestDisplay): void;
  publish(pixels: Uint8Array, capturedNs: bigint): Promise<boolean>;
  stop(): Promise<void>;
  interrupt(): Promise<void>;
  closed: Promise<void>;
}>;

// Owned by one microphone sink or clip pair. No second peer, grant or intent
// can be supplied by a caller, and no unpaired result can replace a frame.
export class CalculatorFeedback {
  readonly #input: CalculatorInput;
  readonly #peer: Pick<NativePeer, "presentCalculatorFrame">;
  readonly #current: () => boolean;
  readonly #stop: () => void;
  readonly #mode: "microphone" | "clips";
  readonly #end = new AbortController();
  readonly #images = new WeakSet<CalculatorFrame>();
  #last?: { frame: CalculatorFrame; pixels: Uint8Array; acquired: bigint };
  #launcher?: Uint8Array;
  #phase: "initial" | "publishing" | "primed" | "active" | "leased" | "refresh" | "done" = "initial";
  #accepted = false;
  #actions = 0;
  #resultFrame = false;

  constructor(input: CalculatorInput, peer: Pick<NativePeer, "presentCalculatorFrame">,
              current: () => boolean, stop: () => void, mode: "microphone" | "clips") {
    this.#input = input;
    this.#peer = peer;
    this.#current = current;
    this.#stop = stop;
    this.#mode = mode;
  }

  retire() {
    if (this.#end.signal.aborted) return;
    this.#phase = "done";
    this.#last = this.#launcher = undefined;
    this.#end.abort();
    this.#input.interrupt();
  }

  #fail() {
    if (this.#end.signal.aborted) return;
    this.retire();
    this.#stop();
  }

  acceptedBlock() {
    if (this.#mode === "microphone" && !this.#accepted && this.#current()) {
      this.#accepted = true;
      if (this.#phase === "primed") this.#activate();
    }
  }

  startClip(index: number) {
    if (this.#mode !== "clips" || this.#phase !== "primed" ||
        this.#actions !== index || !this.#current()) return false;
    return this.#activate();
  }

  #activate() {
    if (!this.#last || !this.#input.confirmed(this.#last.frame)) {
      this.#fail();
      return false;
    }
    this.#phase = "active";
    this.#input.activate();
    return true;
  }

  async #publish(frame: CalculatorFrame, signal: AbortSignal, after: bigint, replacement?: AbortSignal) {
    if (signal.aborted || !this.#current()) return false;
    const previous = this.#last, acquired = frame?.capturedNs;
    if (frame?.open !== !!previous ||
        this.#images.has(frame) || typeof acquired !== "bigint" ||
        acquired <= after || acquired > monotonicNs() ||
        !(frame.pixels instanceof Uint8Array) || !(frame.pixels.buffer instanceof ArrayBuffer) ||
        frame.pixels.length !== 640 * 360) return false;
    const pixels = new Uint8Array(frame.pixels);
    // A pre-clip refresh can repeat the open view. The successor of
    // an actual button must change it. Neither can replay the launcher.
    if (previous && (acquired <= previous.acquired || this.#launcher?.every((v, i) => pixels[i] === v) ||
        (replacement && previous.pixels.every((v, i) => pixels[i] === v))))
      return false;
    this.#images.add(frame);
    const record = this.#input.publish(frame, true, replacement);
    if (!record) return false;
    // The pipe ack only queues the image. Wait for the generation-bound
    // observation of this acquisition in the local encoded access unit.
    let confirm!: (ok: boolean) => void;
    const observed = new Promise<boolean>(resolve => { confirm = resolve; });
    const ok = await withinLifetime(signal, async () => {
      if (!await this.#peer.presentCalculatorFrame(pixels, ms => {
        confirm(!signal.aborted && this.#current() && record(ms));
      }, acquired)) return false;
      return observed;
    });
    if (!ok || signal.aborted || !this.#current() || this.#end.signal.aborted || !this.#input.confirmed(frame))
      return false;
    if (!previous) this.#launcher = pixels;
    this.#last = { frame, pixels, acquired };
    return true;
  }

  async present(frame: CalculatorFrame) {
    if ((this.#phase !== "initial" && this.#phase !== "refresh") || !this.#current()) return false;
    this.#phase = "publishing";
    const signal = AbortSignal.any([this.#end.signal, AbortSignal.timeout(5000)]);
    try {
      if (await this.#publish(frame, signal, 0n) && !signal.aborted && this.#current() && this.#input.confirmed(frame)) {
        this.#phase = "primed";
        return !this.#accepted || this.#activate();
      }
    } catch { /* No retry on a lost or uncertain picture. */ }
    this.#fail();
    return false;
  }

  take(frame: CalculatorFrame): CalculatorLease | undefined {
    if (this.#phase !== "active" || this.#last?.frame !== frame || !this.#current()) return;
    const claim = this.#input.lease(frame);
    if (!claim) return;
    this.#phase = "leased";
    const after = monotonicNs();
    const signal = AbortSignal.any([claim.signal, this.#end.signal, AbortSignal.timeout(claim.keypad ? 12000 : 5000)]);
    let done = false, pending = false;
    const cancel = () => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", cancel);
      this.#fail();
    };
    signal.addEventListener("abort", cancel, { once: true });
    const complete = async (next: CalculatorFrame) => {
      if (done || pending) return false;
      pending = true;
      try {
        if (!await this.#publish(next, signal, after, claim.signal) ||
            done || signal.aborted || !this.#current()) return false;
        signal.removeEventListener("abort", cancel);
        if (!this.#input.confirmFrame(next, claim.signal) || !this.#current() || this.#end.signal.aborted)
          return false;
        done = true;
        this.#actions++;
        if (this.#mode === "clips" && claim.keypad && this.#actions === 2) {
          // A service correction must address the newly confirmed result
          // itself. It cannot reuse the input picture or grant raw clicks.
          this.#resultFrame = true;
          this.#phase = "active";
          this.#input.activate(true);
        } else if (claim.button === "=" || this.#actions === 11) {
          this.retire();
        } else if (this.#mode === "clips" && claim.button === "launch") {
          this.#phase = "refresh";
        } else return this.#activate();
        return true;
      } catch { return false; }
      finally { if (!done) cancel(); }
    };
    return Object.freeze({ button: claim.button, signal, complete, cancel,
      ...(claim.keypad ? { keypad: claim.keypad } : {}),
      ...(this.#resultFrame ? { correction: true as const } : {}) });
  }
}

// Published by the private Calculator fixture owner. Never an IPC request
// or a reference to the user's screen. One object per fresh observation.
type ManualTrial = {
  intent: AbortSignal; feedback?: CalculatorFeedback;
  playing: boolean; completed: number; detach: () => void;
};
const selectedIntents = new WeakSet<AbortSignal>();

// WindowDesktop clears its selection immediately before LocalSession
// enters explicit Stop on the same stack. A cancelled intent synchronously
// denies every clip and frame. Defer only the fallback teardown, allowing
// that Stop to take ownership of the close drain. This never observes or
// delays grant, account, policy, peer or reservation cancellation.
export function retireOnSelectionLoss(intent: AbortSignal, retire: () => void) {
  intent.throwIfAborted();
  let attached = true;
  const lost = () => queueMicrotask(() => { if (attached) retire(); });
  intent.addEventListener("abort", lost, { once: true });
  return () => {
    attached = false;
    intent.removeEventListener("abort", lost);
  };
}

type Slot = { scope: AbortSignal; prepared: Promise<NativeReservation>; consumed: boolean; local?: Reservation };

export class LinuxSessionOwner implements SessionOwner {
  readonly #client: SignedInClient;
  readonly #grant?: AbortSignal;
  readonly #beginAttempt?: () => AttemptEvidence;
  #proof?: AttemptEvidence;
  #attempt = 0;
  #slot?: Slot;
  #lastClose?: CloseObservation;

  get lastClose() { return this.#lastClose; }
  get evidence() { return this.#proof?.snapshot(); }

  constructor(client: SignedInClient, beginAttempt?: () => AttemptEvidence) {
    if (!client || typeof client.exchange !== "function" || !(client.revoked instanceof AbortSignal) ||
        !Number.isSafeInteger(client.startupMs) || client.startupMs <= 0 || client.startupMs > 2_147_483_647)
      throw Error("Signed-in Skydive client unavailable");
    const plan = client.channel;
    if (!plan || !Number.isInteger(plan.id) || plan.id < 0 || plan.id >= 65535 ||
        typeof plan.label !== "string" || plan.label.includes("\0") ||
        new TextEncoder().encode(plan.label).byteLength > 65535 || typeof plan.ordered !== "boolean" ||
        ![plan.audioPT, plan.videoPT].every(pt => Number.isInteger(pt) && pt >= 96 && pt <= 127) ||
        plan.audioPT === plan.videoPT || !["sendonly", "sendrecv"].includes(plan.direction))
      throw Error("Unsupported native media plan");
    this.#client = client;
    this.#grant = client.desktopGrant;
    if (this.#grant !== undefined && !(this.#grant instanceof AbortSignal))
      throw Error("Invalid desktop grant");
    this.#beginAttempt = beginAttempt;
  }

  #authorized(grant: AbortSignal) {
    const slot = this.#slot;
    if (!this.#grant || this.#grant !== grant || this.#client.desktopGrant !== grant ||
        grant.aborted || this.#client.revoked.aborted ||
        !slot?.local || !slot.consumed || slot.scope.aborted) return;
    return slot.local;
  }

  // Explicit trusted host actions only. Neither operation is triggered
  // by admission, a data-channel event or a text submission.
  async openSyntheticSurface(grant: AbortSignal): Promise<SyntheticSurface> {
    const reservation = this.#authorized(grant);
    if (!reservation) throw Error("No current authorized surface");
    return reservation.openSurface(grant);
  }

  async startSyntheticVoice(grant: AbortSignal): Promise<boolean> {
    return this.#authorized(grant)?.startSyntheticVoice(grant) ?? false;
  }

  calculatorTicket(grant: AbortSignal): object | undefined {
    try { return this.#authorized(grant)?.calculatorTicket(grant); }
    catch { return; }
  }

  async continueToCalculator(grant: AbortSignal, intent: AbortSignal, ticket: object): Promise<boolean> {
    try { return await this.#authorized(grant)?.continueToCalculator(grant, intent, ticket) ?? false; }
    catch { return false; }
  }

  async startMicrophone(grant: AbortSignal, intent: AbortSignal, permission: AbortSignal):
    Promise<MicrophoneSink | undefined> {
    try {
      return await this.#authorized(grant)?.startMicrophone(grant, intent, permission);
    } catch {
      // A disappearing permission owner cannot supply a usable stream.
      return undefined;
    }
  }

  async startTextDisplay(grant: AbortSignal, intent: AbortSignal) {
    return this.#authorized(grant)?.startTextDisplay(grant,intent);
  }

  async presentCalculatorFrame(grant: AbortSignal, intent: AbortSignal, frame: CalculatorFrame) {
    return this.#authorized(grant)?.presentCalculatorFrame(grant, intent, frame) ?? false;
  }

  async startManualVoice(grant: AbortSignal, intent: AbortSignal, pcm: Uint8Array) {
    return this.#authorized(grant)?.startManualVoice(grant, intent, pcm) ?? false;
  }

  takeCalculatorLease(grant: AbortSignal, intent: AbortSignal, frame: CalculatorFrame): CalculatorLease | undefined {
    return this.#authorized(grant)?.takeCalculatorLease(grant, intent, frame);
  }

  reserve(scope: AbortSignal): Promise<NativeReservation> {
    if (scope.aborted || this.#client.revoked.aborted || this.#grant?.aborted)
      return Promise.reject(Error("Retired owner"));
    if (this.#slot) {
      if (this.#slot.scope !== scope || this.#slot.consumed) return Promise.reject(Error("Reservation owned"));
      return this.#slot.prepared;
    }
    // Install before starting asynchronous work. Warm opens share one offer,
    // never another owner's in-flight request or a consumed answer.
    const proof = this.#proof = this.#beginAttempt?.() ?? new AttemptEvidence(++this.#attempt);
    const slot: Slot = {
      scope, consumed: false,
      prepared: Promise.resolve().then(() => this.#prepare(slot, proof)),
    };
    this.#slot = slot;
    this.#lastClose = undefined;
    return slot.prepared;
  }

  async #prepare(slot: Slot, proof: AttemptEvidence): Promise<NativeReservation> {
    const release = () => { if (this.#slot === slot) this.#slot = undefined; };
    let reservation: Reservation | undefined;
    try {
      const lifetime = AbortSignal.any([slot.scope, this.#client.revoked, ...(this.#grant ? [this.#grant] : [])]);
      lifetime.throwIfAborted();
      reservation = new Reservation(this.#client, lifetime, proof, () => { slot.consumed = true; }, release,
        result => { if (this.#slot === slot) this.#lastClose = result; }, this.#grant);
      await reservation.prepare();
      lifetime.throwIfAborted();
      slot.local = reservation;
      return reservation;
    } catch {
      if (reservation) await reservation.controller.shutdown();
      else {
        if (slot.scope.aborted || this.#client.revoked.aborted || this.#grant?.aborted) proof.revoked();
        release();
      }
      throw Error("Linux media reservation unavailable");
    }
  }
}

class Reservation implements NativeReservation {
  readonly #grant?: AbortSignal;
  readonly #proof: AttemptEvidence;
  readonly #report: (result: CloseObservation) => void;
  #closing?: CloseDrain;
  readonly #client: SignedInClient;
  readonly #lifetime: AbortSignal;
  readonly #cancel = new AbortController();
  readonly #peer: NativePeer;
  readonly #consumed: () => void;
  readonly #release: () => void;
  #callbacks?: Subscription;
  #claim?: AbortSignal;
  readonly #deadlines: StartupDeadlines;
  #started = false;
  #exchange?: Promise<void>;
  #remote?: AuthorizedSession;
  #drain?: Promise<void>;
  #applied = false;
  #ready = false;
  #flushed = false;
  #generation = 0;
  #input?: "voice" | "typed" | "manual" | "microphone" | "desktop-text";
  #microphone?: MicrophoneSink;
  #trial?: ManualTrial;
  readonly #calculator = calculatorInput(this);
  #startingVoice = false;
  #transitioning = false;
  #continued = false;
  #activeSurface?: number;
  readonly #reply = new ReplyObservation();
  #transport = false;
  #openedAt?: number;
  #startupReport?: ReturnType<typeof setTimeout>;
  #abort = () => {
    if (this.#lifetime.aborted || this.#client.revoked.aborted || this.#remote?.revoked?.aborted ||
        this.#trial?.intent.aborted)
      this.#proof.revoked();
    const callback = this.#callbacks;
    void this.#stop().catch(() => {});
    if (!this.#claim?.aborted) callback?.transportFailed();
  };

  constructor(client: SignedInClient, lifetime: AbortSignal, proof: AttemptEvidence, consumed: () => void, release: () => void,
              report: (result: CloseObservation) => void, grant?: AbortSignal) {
    this.#grant = grant;
    this.#proof = proof;
    this.#report = result => { proof.closed(result); report(result); };
    this.#client = client;
    this.#lifetime = lifetime;
    this.#deadlines = new StartupDeadlines(client.startupMs, () => {
      this.#proof.timeout();
      try { this.#callbacks?.startupTimeout(); }
      finally { void this.#stop().catch(() => {}); }
    });
    this.#peer = new NativePeer(this.#cancel.signal);
    this.#consumed = consumed;
    this.#release = release;
    lifetime.addEventListener("abort", this.#abort, { once: true });
  }

  async prepare() {
    const timer = setTimeout(() => {
      if (this.#cancel.signal.aborted) return;
      this.#proof.timeout();
      this.#abort();
    }, this.#client.startupMs);
    try {
      const prepared = await this.#peer.prepare(this.#client.channel);
      this.#cancel.signal.throwIfAborted();
      const { context } = prepareDesktopStartup();
      if (prepared.width !== context.width || prepared.height !== context.height)
        throw Error("Generated screen and desktop context disagree");
    } finally { clearTimeout(timer); }
  }

  subscribe(callbacks: Subscription, signal: AbortSignal) {
    this.#cancel.signal.throwIfAborted();
    signal.throwIfAborted();
    if (this.#callbacks || this.#started) throw Error("Reservation already attached");
    this.#callbacks = callbacks;
    this.#claim = signal;
    signal.addEventListener("abort", this.#abort, { once: true });
  }

  applicationReady(scope: AbortSignal) {
    this.#cancel.signal.throwIfAborted();
    if (!this.#remote || !this.#transport || !this.#applied || this.#claim !== scope || this.#ready)
      throw Error("Invalid application readiness");
    this.#deadlines.ready();
    this.#ready = true;
    this.#proof.ready();
    const grant = this.#grant, { dispatchedAt, emptyDesktop } = this.#remote;
    if (grant && emptyDesktop && dispatchedAt !== undefined && this.#openedAt !== undefined) {
      this.#startupReport = scheduleStartupTiming(dispatchedAt, this.#openedAt, performance.now(), Date.now(),
        () => this.#live(grant) && this.#flushed && this.#claim === scope && this.#input !== "typed",
        frame => this.#peer.send(frame));
    }
    return this.#remote.initialReceipt;
  }

  #live(grant: AbortSignal) {
    return grant instanceof AbortSignal && this.#grant === grant && this.#client.desktopGrant === grant &&
      !grant.aborted && !this.#client.revoked.aborted && !this.#remote?.revoked?.aborted &&
      this.#ready && this.#applied && this.#transport && !!this.#remote && !this.#closing &&
      !!this.#claim && !this.#claim.aborted && !this.#lifetime.aborted && !this.#cancel.signal.aborted;
  }

  async startSyntheticVoice(grant: AbortSignal) {
    if (!this.#live(grant) || !this.#flushed || this.#remote?.emptyDesktop !== true ||
        this.#remote.initialReceipt || this.#remote.afterReady?.length ||
        (this.#input && this.#input !== "voice") || this.#startingVoice || this.#transitioning) return false;
    this.#startingVoice = true;
    let mark: ReturnType<ReplyObservation["beginVoice"]> | undefined, queued = false, ended = false;
    try {
      const started = await this.#peer.startSyntheticVoice(() => {
        if (!this.#live(grant)) return;
        queued = true;
        mark?.("spoken");
      }, () => {
        if (!queued || !this.#live(grant)) return;
        ended = true;
        mark?.("ended");
      });
      if (!started) return false;
      if (!this.#live(grant)) {
        if (!this.#closing && !this.#cancel.signal.aborted) this.#abort();
        return false;
      }
      this.#input = "voice";
      mark = this.#reply.beginVoice(this.#proof);
      if (queued) mark("spoken");
      if (ended) mark("ended");
      return true;
    } finally { this.#startingVoice = false; }
  }

  #eligibleVoice(grant: AbortSignal) {
    return this.#live(grant) && this.#input === "voice" && !this.#trial && !this.#continued &&
      !this.#startingVoice && !this.#microphone && this.#activeSurface === undefined;
  }

  calculatorTicket(grant: AbortSignal) {
    if (!this.#transitioning && this.#eligibleVoice(grant)) return this.#reply.calculatorTicket();
  }

  async continueToCalculator(grant: AbortSignal, intent: AbortSignal, ticket: object) {
    if (!ticket || !(intent instanceof AbortSignal) || intent.aborted || selectedIntents.has(intent) ||
        [grant, this.#lifetime, this.#claim, this.#client.revoked, this.#remote?.revoked, this.#cancel.signal]
          .includes(intent) || this.calculatorTicket(grant) !== ticket) return false;
    // One local conversion on the consumed reservation. No new admission,
    // peer, data-channel write, synthetic receipt or host-controlled match.
    this.#transitioning = true;
    selectedIntents.add(intent);
    const lost = () => { if (!this.#closing && !this.#cancel.signal.aborted) this.#abort(); };
    intent.addEventListener("abort", lost, { once: true });
    try {
      if (intent.aborted || !await this.#peer.continueToCalculator() ||
          !this.#eligibleVoice(grant) || intent.aborted || !this.#reply.continued(ticket)) {
        // A late or disputed child acknowledgment cannot safely be undone.
        lost();
        return false;
      }
      this.#select(intent);
      this.#input = "manual";
      this.#continued = true;
      return true;
    } catch {
      lost();
      return false;
    } finally {
      intent.removeEventListener("abort", lost);
      this.#transitioning = false;
    }
  }

  #privateLive(grant: AbortSignal, intent: AbortSignal) {
    return this.#live(grant) && intent instanceof AbortSignal && !intent.aborted && intent !== grant &&
      this.#flushed && this.#remote?.emptyDesktop === true && !this.#remote.initialReceipt &&
      !this.#remote.afterReady?.length && !this.#startingVoice && this.#activeSurface === undefined &&
      (!this.#input || this.#input === "manual" || this.#input === "microphone" || this.#input === "desktop-text") &&
      (!this.#trial || this.#trial.intent === intent);
  }

  #select(intent: AbortSignal) {
    if (this.#trial) return this.#trial;
    selectedIntents.add(intent);
    const detach = retireOnSelectionLoss(intent, this.#abort);
    const retire = () => trial.feedback?.retire();
    const trial: ManualTrial = { intent, playing: false, completed: 0, detach: () => {
      detach();
      intent.removeEventListener("abort", retire);
      retire();
    } };
    intent.addEventListener("abort", retire, { once: true });
    return this.#trial = trial;
  }

  #trialLive(grant: AbortSignal, intent: AbortSignal) {
    return !this.#microphone && this.#privateLive(grant, intent);
  }

  async startMicrophone(grant: AbortSignal, intent: AbortSignal, permission: AbortSignal):
    Promise<MicrophoneSink | undefined> {
    if (!(permission instanceof AbortSignal) || permission === grant || permission === intent ||
        permission === this.#client.revoked || permission.aborted ||
        this.#client.microphoneGrant !== permission) return;
    return this.#startDesktop(grant,intent,permission);
  }

  async startTextDisplay(grant: AbortSignal,intent: AbortSignal) {
    if (this.#client.microphoneGrant!==undefined) return;
    return this.#startDesktop(grant,intent);
  }

  async #startDesktop(grant: AbortSignal,intent: AbortSignal,permission?: AbortSignal) {
    if (this.#microphone || this.#continued || this.#trial || selectedIntents.has(intent) ||
        !this.#privateLive(grant,intent)) return;
    const trial = this.#select(intent);
    this.#input = permission ? "microphone" : "desktop-text";
    let resolveClosed!: () => void;
    const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
    const lifetime = AbortSignal.any([...(permission?[permission]:[]), intent, grant, this.#lifetime, this.#cancel.signal]);
    let stopped = false, open = false, writing = false;
    const current = () => {
      try {
        return !stopped && !lifetime.aborted && this.#trial === trial && this.#privateLive(grant, intent) &&
          this.#client.microphoneGrant === permission && !lifetime.aborted;
      } catch { return false; }
    };
    const stop = () => {
      if (!stopped) {
        stopped = true;
        lifetime.removeEventListener("abort", stop);
        this.#calculator.guest.close();
        void this.#peer.stopMicrophone().catch(() => {
          if (!this.#cancel.signal.aborted) this.#abort();
        }).finally(resolveClosed);
      }
      return closed;
    };
    const active = () => {
      if (!open) return false;
      if (current()) return true;
      void stop();
      return false;
    };
    let attached = false, last = 0n, dropped = 0;
    let trace: GuestDisplay["trace"] | undefined;
    const bindDesktop = (display: GuestDisplay) => {
      if (!active() || attached || display.kind !== "guest") throw Error("Display unavailable");
      this.#calculator.guest.bind(display, active, display.nativeDesktop ? async (id, status, current) => {
        const writable = () => current() && this.#ready && !this.#closing;
        if (!writable()) throw Error("Desktop result retired");
        try {
          const frame = encodeDesktopResult(id, status, status === "succeeded" ? monotonicNs() : undefined);
          await this.#peer.send(frame, writable);
        } catch (error) {
          if (writable()) {
            display.trace("result-transport-failed",{result:status});
            this.#abort();
          }
          throw error;
        }
      } : undefined);
      trace = display.trace;
      attached = true;
    };
    const publish = async (pixels: Uint8Array, capturedNs: bigint) => {
      if (!attached || !active() || pixels.length !== syntheticFrame.width * syntheticFrame.height * 3 / 2 || typeof capturedNs !== "bigint" ||
          capturedNs <= last || capturedNs > monotonicNs()) return false;
      last = capturedNs;
      let confirm!: (ok: boolean) => void;
      const observed = new Promise<boolean>(resolve => { confirm = resolve; });
      const deadline = AbortSignal.any([lifetime, AbortSignal.timeout(3500)]);
      return withinLifetime(deadline, async () => {
        if (!await this.#peer.presentCalculatorFrame(pixels,
            ms => confirm(active() && this.#calculator.guest.captured(ms)), capturedNs)) return false;
        return observed;
      });
    };
    const write = async (pcm: Uint8Array) => {
      if (!permission || !active()) return false;
      if (writing || !validPCM(pcm)) return false;
      writing = true;
      try {
        const pending = this.#peer.writeMicrophone(pcm);
        pcm.fill(0);
        const accepted = await pending;
        if (!active()) return false;
        if (accepted === "late") {
          dropped++;
          if (dropped === 1 || dropped % 50 === 0) trace?.("audio-block-expired", {dropped});
          return true; // continue pumping fresh audio, never replay this block
        }
        if (!accepted) trace?.("audio-block-rejected");
        return accepted;
      } catch {
        trace?.("audio-transport-ended");
        void stop();
        return false;
      } finally { writing = false; }
    };
    const sink = Object.freeze({ write, stop, interrupt: stop, closed,
      bindDesktop, publish,
    });
    this.#microphone = sink;
    lifetime.addEventListener("abort", stop, { once: true });
    try {
      if (current() && await (permission?this.#peer.startMicrophone():this.#peer.startTextDisplay()) && current()) {
        open = true;
        return sink;
      }
    } catch { /* No fallback source. */ }
    await stop();
  }

  async presentCalculatorFrame(grant: AbortSignal, intent: AbortSignal, frame: CalculatorFrame) {
    if (!this.#trialLive(grant, intent) || this.#trial?.playing ||
        (!this.#trial && (selectedIntents.has(intent) || frame?.open !== false)))
      return false;
    const trial = this.#select(intent);
    this.#input = "manual";
    // Revoking the receiver during explicit Stop can cancel a lease on
    // this stack. Leave the normal close drain in charge in that case.
    trial.feedback ??= new CalculatorFeedback(this.#calculator, this.#peer,
      () => this.#trial === trial && this.#trialLive(grant, intent),
      () => queueMicrotask(() => {
        if (!this.#closing && !this.#cancel.signal.aborted && this.#trial === trial && !intent.aborted)
          this.#abort();
      }), "clips");
    return trial.feedback.present(frame);
  }

  async startManualVoice(grant: AbortSignal, intent: AbortSignal, pcm: Uint8Array) {
    const trial = this.#trial;
    if (!trial || this.#input !== "manual" || !this.#trialLive(grant, intent) ||
        trial.playing || trial.completed >= 2 || !trial.feedback?.startClip(trial.completed)) return false;
    trial.playing = true;
    try {
      const ended = await this.#peer.manualClip(pcm);
      if (!ended || !this.#trialLive(grant, intent) || this.#trial !== trial) {
        trial.feedback.retire();
        return false;
      }
      trial.completed++;
      return true;
    } catch {
      if (!this.#closing && !this.#cancel.signal.aborted) this.#abort();
      return false;
    } finally { trial.playing = false; }
  }

  takeCalculatorLease(grant: AbortSignal, intent: AbortSignal, frame: CalculatorFrame) {
    const trial = this.#trial;
    if (!trial || this.#input !== "manual" || !this.#trialLive(grant, intent) || trial.playing ||
        trial.completed !== (frame?.open ? 2 : 1)) return;
    return trial.feedback?.take(frame);
  }

  async openSurface(grant: AbortSignal): Promise<SyntheticSurface> {
    const live = () => this.#live(grant);
    if (!live() || this.#trial || this.#transitioning || this.#activeSurface !== undefined ||
        !Number.isSafeInteger(this.#generation))
      throw Error("Synthetic surface unavailable");
    const generation = this.#activeSurface = this.#generation++;
    let retired = false, pending = false;
    const current = () => !retired && live() && this.#activeSurface === generation;
    try {
      if (!await this.#peer.surface(generation, "activate"))
        throw Error("Synthetic surface unavailable");
      if (!current()) {
        // A retiring window may withdraw access while the peer is still
        // draining. Do not leave an orphan editor in a live media source.
        if (!this.#closing && !this.#cancel.signal.aborted) this.#abort();
        throw Error("Synthetic surface retired");
      }
    } catch (error) {
      this.#activeSurface = undefined;
      throw error;
    }
    const edit = async (action: SurfaceEdit) => {
      if (!current() || pending) return false;
      pending = true;
      try {
        const accepted = await this.#peer.surface(generation, "edit", action);
        return accepted && current();
      } catch (error) {
        if (current()) throw error;
        return false;
      } finally { pending = false; }
    };
    return Object.freeze({
      click: (x: number, y: number) => edit({ kind: "click", x, y }),
      insert: (text: string) => edit({ kind: "insert", text }),
      key: (name: string) => edit({ kind: "key", name }),
      pixels: async () => {
        if (!current() || pending) return;
        pending = true;
        try {
          const band = await this.#peer.surface(generation, "band");
          return current() && band ? band : undefined;
        } catch (error) {
          if (current()) throw error;
        } finally { pending = false; }
      },
      interrupt: async () => {
        if (!current()) return false;
        retired = true;
        try {
          const cleared = await this.#peer.surface(generation, "interrupt");
          if (!cleared && live()) this.#abort();
          return cleared && live();
        } catch {
          if (live()) this.#abort();
          return false;
        } finally { this.#activeSurface = undefined; }
      },
    });
  }

  flushInitial(scope: AbortSignal, reserve: (receipt: Receipt) => () => void) {
    if (!this.#ready || this.#claim !== scope || !this.#remote || this.#flushed)
      throw Error("Invalid initial write lifetime");
    this.#flushed = true;
    const items = this.#remote.afterReady;
    if (!items?.length) return;
    const current = AbortSignal.any([scope, this.#cancel.signal]);
    return withinLifetime(current, () => writeDeferredInputs(items, current, reserve, async frame => {
      if (!this.#ready || this.#closing) throw Error("Initial write retired");
      await this.#peer.send(frame);
      if (!this.#ready || this.#closing) throw Error("Initial write retired");
    }));
  }

  serviceClose(reason: NonNullable<CloseObservation["serviceReason"]>) {
    if (!this.#closing && !this.#cancel.signal.aborted)
      this.#report(Object.freeze({ outcome: "service-close", sent: false, serviceReason: reason }));
  }

  async requestClose(scope: AbortSignal) {
    if (scope !== this.#claim || scope.aborted || this.#lifetime.aborted || this.#cancel.signal.aborted)
      return;
    if (!this.#closing && this.#ready) {
      clearTimeout(this.#startupReport);
      void this.#microphone?.stop();
      this.#trial?.detach();
      this.#proof.stopRequested();
      this.#ready = false;
      this.#activeSurface = undefined;
      this.#reply.clear();
      this.#closing = new CloseDrain(this.#cancel.signal, frame => this.#peer.requestClose(frame));
    }
    if (this.#closing) this.#report(await this.#closing.result);
  }

  observePresentation(event: Presentation, scope: AbortSignal) {
    if (!this.#ready || this.#claim !== scope || scope.aborted) return;
    return this.#reply.observe(event, digits => this.#peer.compare(digits));
  }

  unavailable(reason: Unavailable, scope: AbortSignal, stage: "begin" | "ready") {
    if (this.#ready && this.#claim === scope && !scope.aborted) this.#proof.unavailable(reason, stage);
  }

  presentationFailed(kind: "preview" | "content", scope: AbortSignal) {
    if (this.#ready && this.#claim === scope && !scope.aborted) {
      this.#reply.clear();
      this.#proof.presentationFailed(kind);
    }
  }

  readonly controller: NativeReservation["controller"] = {
    open: async () => {
      this.#cancel.signal.throwIfAborted();
      if (!this.#callbacks || this.#started) throw Error("Invalid reservation claim");
      this.#started = true;
      this.#consumed();
      this.#deadlines.gather();
      try {
        await this.#peer.gather({
          transportReady: () => {
            if (this.#transport || this.#cancel.signal.aborted) return;
            this.#openedAt = performance.now();
            this.#transport = true;
            this.#proof.transport();
            if (this.#applied && this.#deadlines.channelOpened()) this.#callbacks?.transportReady();
          },
          message: bytes => {
            if (this.#closing) this.#closing.observe(bytes);
            else this.#callbacks?.message(bytes);
          },
          transportFailed: () => {
            if (this.#closing) this.#closing.transportLost();
            else this.#callbacks?.transportFailed();
          },
          gathered: () => {
            if (this.#exchange || this.#cancel.signal.aborted) return;
            this.#exchange = this.#activate().catch(() => {
              if (!this.#cancel.signal.aborted) this.#callbacks?.transportFailed();
            });
          },
        });
      } catch {
        await this.#stop();
        throw Error("Linux attachment failed");
      }
    },
    interruptOutput: () => { void this.#stop().catch(() => {}); },
    stopCompanion: () => this.#stop(),
    shutdown: () => this.#stop(),
    sampleActivePeer: async () => {
      const sample = await this.#peer.sample();
      return { ...sample, orderedPairMatched: await this.#reply.matched() };
    },
  };

  async #activate() {
    const signal = this.#cancel.signal;
    const offer = await this.#peer.offer();
    signal.throwIfAborted();
    this.#deadlines.exchange();
    const proof = this.#proof;
    this.#remote = await withinLifetime(signal, () => this.#client.exchange(offer, signal), {
      release: session => session.close(),
      failed: () => proof.cleanupFailed(),
    });
    // A result accepted just before abort is owned by the common drain.
    signal.throwIfAborted();
    if (this.#remote.revoked?.aborted) return this.#abort();
    this.#remote.revoked?.addEventListener("abort", this.#abort, { once: true });
    const { remote, expected } = this.#remote;
    if (remote.type !== "answer" || !expected?.id) throw Error("Incomplete signalling result");
    this.#callbacks?.answer(expected);
    signal.throwIfAborted();
    await this.#peer.applyDescription(remote);
    signal.throwIfAborted();
    this.#deadlines.applied();
    this.#applied = true;
    if (this.#transport && this.#deadlines.channelOpened()) this.#callbacks?.transportReady();
  }

  readonly submit: NativeReservation["submit"] = async (draft, register, signal) => {
    this.#cancel.signal.throwIfAborted();
    if (signal !== this.#claim || !this.#remote || !this.#transport || !this.#applied || !this.#ready ||
        this.#startingVoice || this.#input === "voice" || this.#input === "manual" || this.#input === "microphone")
      throw Error("No active signed-in session");
    const desktopText=this.#input==="desktop-text";
    if (desktopText) {
      if (!this.#grant || !this.#trial || !this.#privateLive(this.#grant,this.#trial.intent))
        throw Error("Text desktop retired");
    } else this.#input = "typed";
    // The approved client owns the application encoding. The transmitter
    // cannot escape an in-flight, registered submission or cross peer owners.
    let registered = false, active = true, sending = false, sent = false;
    let allocated: symbol | undefined;
    const current = this.#cancel.signal;
    try {
      const remote = this.#remote;
      await withinLifetime(current, () => remote.submit(draft, receipt => {
        current.throwIfAborted();
        if (!this.#ready || !active || registered) throw Error("Submission retired");
        const ticket = register(receipt);
        this.#reply.clear();
        allocated = ticket;
        registered = true;
        return ticket;
      }, current, async frame => {
        current.throwIfAborted();
        if (!this.#ready || !active || !registered || sending) throw Error("No registered submission");
        sending = true;
        // The native desktop is already publishing real, timed pictures.
        // A generated challenge belongs only to the isolated test path.
        if (!desktopText) await this.#peer.challenge();
        current.throwIfAborted();
        if (!this.#ready || !active) throw Error("Peer is closing");
        await this.#peer.send(frame);
        current.throwIfAborted();
        if (!allocated || !this.#ready || !active) throw Error("Submission retired");
        if (!desktopText) this.#reply.begin(allocated, this.#proof);
        sent = true;
      }));
      current.throwIfAborted();
      if (!sent) throw Error("Submission write not completed");
    } finally { active = false; }
  };

  #stop() {
    if (this.#drain) return this.#drain;
    clearTimeout(this.#startupReport);
    void this.#microphone?.stop();
    this.#consumed();
    this.#ready = false;
    this.#activeSurface = undefined;
    this.#reply.clear();
    this.#trial?.detach();
    this.#trial = undefined;
    this.#calculator.stop();
    this.#callbacks = undefined;
    this.#remote?.revoked?.removeEventListener("abort", this.#abort);
    this.#claim?.removeEventListener("abort", this.#abort);
    this.#lifetime.removeEventListener("abort", this.#abort);
    this.#deadlines.cancel();
    this.#drain = Promise.resolve().then(async () => {
      const remote = async () => {
        await this.#exchange;
        const session = this.#remote;
        this.#remote = undefined;
        await session?.close();
      };
      const result = await Promise.allSettled([this.#peer.close(), remote()]);
      // A failed media process rejects close() even after the OS confirms
      // exit. Keep its failure evidence, but don't poison the window for the
      // next click. An unresolved local or remote release remains terminal.
      const ended = result[0].status === "fulfilled" || this.#peer.closed;
      if (ended) this.#proof.released();
      if (result.some(r => r.status === "rejected")) this.#proof.cleanupFailed();
      if (!ended || result[1].status === "rejected") throw Error("Native session release failed");
    }).finally(this.#release);
    this.#cancel.abort();
    return this.#drain;
  }
}
