// Local, typed application events only. No service address, account,
// credentials, feature decision, offer, desktop action or retry logic.
import type { Receipt, DesktopOutcome } from "./decoder.mts";
import type { Presentation } from "./receiver.mts";
import type { CloseObservation } from "./close.mts";
import { maximumBytes, syntheticFrame } from "./decoder.mts";
import type { Unavailable } from "./decoder.mts";

export const maximumDraftBytes = 8192;
export const maximumStartupBytes = 8 * 1024 * 1024;
export const maximumContextBytes = 32 * 1024;
export const maximumPendingInputs = 64; // local receiver capacity
export const closeWaitMs = 1000;
export type EncodedInput = Readonly<{ receipt: Receipt; frame: string }>;
export class DuplicateInput extends Error {
  constructor() { super("Input already submitted"); }
}
export type InitialInput = Readonly<{ messages: readonly string[]; submissionID?: string }>;

type UserMessage = Readonly<{
  type: "message";
  role: "user";
  content: readonly Readonly<{ type: "input_text"; text: string }>[];
  submission_id?: string;
}>;

// Only the non-sensitive projection consumed by the ordinary bootstrap.
// The request owner supplies the product context and original restoration.
export type InitialMessages = readonly UserMessage[];
const inlineForContext = new WeakMap<DesktopContext, InitialMessages>();

// The native SessionPreference initializer passes case five at 3deb9c.
// A valid current preference or an explicit task choice supersedes it.
const efforts = Object.freeze({
  none: "none", xlow: "xlow", low: "low", medium: "medium", high: "high",
  xhigh: "xhigh", twoXHigh: "2xhigh", threeXHigh: "3xhigh", max: "max",
} as const);
export type DesktopReasoning = keyof typeof efforts;
export const initialDesktopReasoning: DesktopReasoning = "xhigh";

type ModelOption = Readonly<{ id: string; model: string }>;
// Only the trusted, current desktop settings publication supplies this
// selection. No model constant, renderer setting or machine preference is
// consulted here. The publishing account owns the catalog and default.
export type PublishedModelSpeeds = Readonly<{
  options: readonly ModelOption[];
  defaultOption: ModelOption;
  preferredID?: string;
}>;

function selectedModel(speeds?: PublishedModelSpeeds): string | undefined {
  if (speeds === undefined) return;
  if (!speeds) throw Error("Invalid desktop model options");
  const { options, preferredID, defaultOption } = speeds;
  if (!Array.isArray(options)) throw Error("Invalid desktop model options");
  if (preferredID !== undefined && !nonempty(preferredID)) throw Error("Invalid desktop preference");
  const models = new Map<string, string>();
  function record(option: ModelOption) {
    const id = option?.id;
    const model = option?.model;
    if (!nonempty(id) || typeof model !== "string" || /[\ud800-\udfff]/u.test(model))
      throw Error("Invalid desktop model option");
    const trimmed = model.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
    if (models.has(id) && models.get(id) !== trimmed) throw Error("Ambiguous desktop model option");
    models.set(id, trimmed);
    return trimmed;
  }
  for (const option of options) record(option);
  const fallback = record(defaultOption);
  // A stale preference cannot introduce a value outside the publication.
  // Native model insertion omits both an absent option and a blank name.
  const value = preferredID === undefined ? fallback : models.get(preferredID) ?? fallback;
  return value || undefined;
}

// Only synthetic geometry and explicit host choices. No real display,
// account, folder, custom instructions or remote inspection capability.
export type DesktopContext = Readonly<{
  width: number; height: number; description: string; reserving: false;
  deferInitial: boolean;
  model?: string;
  reasoningEffort: (typeof efforts)[DesktopReasoning];
}>;

function generatedDesktopContext(deferInitial: boolean, reasoning: DesktopReasoning,
                                 speeds?: PublishedModelSpeeds): DesktopContext {
  // Match challenge.py and the corresponding raw video caps in linux-rtc.py.
  // The single-image, no-inspection branch at 20e194 uses image pixels.
  const { width, height } = syntheticFrame;
  const description = "Screen: " + width + " x " + height + ". Coordinates are pixels in the image.";
  if (new TextEncoder().encode(description).byteLength > maximumContextBytes)
    throw Error("Desktop context too large");
  if (typeof reasoning !== "string" || !Object.hasOwn(efforts, reasoning))
    throw Error("Invalid desktop reasoning choice");
  const model = selectedModel(speeds);
  return Object.freeze({ width, height, description, reserving: false, deferInitial,
    ...(model === undefined ? {} : { model }),
    reasoningEffort: efforts[reasoning] });
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\ud800-\udfff]/u.test(value);
}

export function validateDraft(text: string) {
  if (!nonempty(text) || !text.trim()) throw Error("Empty or invalid draft");
  if (text.length > maximumDraftBytes || new TextEncoder().encode(text).length > maximumDraftBytes)
    throw Error("Draft exceeds 8192 UTF-8 bytes");
}

function id(value: string) {
  if (!nonempty(value)) throw Error("Invalid submission identifier");
  return value;
}

function newEventID() {
  // Foundation UUID.uuidString produces an uppercase, hyphenated UUID.
  return globalThis.crypto.randomUUID().toUpperCase();
}

export function prepareInitialMessages(input: InitialInput | undefined, stateRevision?: number): InitialMessages {
  if (input === undefined) return Object.freeze([]);
  if (!Array.isArray(input.messages)) throw Error("Invalid startup messages");
  const messages = Array.from(input.messages);
  const submission = input.submissionID === undefined ? undefined : id(input.submissionID);
  if (submission !== undefined && (messages.length !== 1 || !Number.isSafeInteger(stateRevision)))
    throw Error("A task submission requires one message and its revision");
  if (submission === undefined && stateRevision !== undefined && messages.length)
    throw Error("A restored task submission requires a submission identifier");
  // Bound just the prepared message portion. Only the authenticated request
  // owner can check the total after the remaining product context is added.
  let available = maximumStartupBytes - 2;
  return Object.freeze(messages.map((text, index) => {
    validateDraft(text);
    const item = Object.freeze({ type: "input_text" as const, text });
    const message = Object.freeze({
      type: "message" as const, role: "user" as const, content: Object.freeze([item]),
      ...(submission === undefined ? {} : { submission_id: submission }),
    });
    available -= new TextEncoder().encode(JSON.stringify(message)).length + (index ? 1 : 0);
    if (available < 0) throw Error("Initial messages exceed the bootstrap budget");
    return message;
  }));
}

// b93970 returns the whole list or an empty list. b9527c skips inline
// materialization when that list is nonempty. The caller revisits the
// original messages after application readiness at 382078 and 38208c.
export function prepareDesktopStartup(input?: InitialInput, stateRevision?: number,
                                      reasoning: DesktopReasoning = initialDesktopReasoning,
                                      speeds?: PublishedModelSpeeds) {
  if (input?.messages?.length && input.messages.length > maximumPendingInputs)
    throw Error("Startup exceeds local receipt capacity");
  const messages = prepareInitialMessages(input, stateRevision);
  if (messages.length > maximumPendingInputs) throw Error("Startup exceeds local receipt capacity");
  let remaining = 2048;
  const encoder = new TextEncoder();
  const defer = messages.length > 8 || messages.some(message => {
    remaining -= encoder.encode(message.content[0].text).byteLength;
    return remaining < 0;
  });
  const empty: InitialMessages = Object.freeze([]);
  const context = generatedDesktopContext(defer, reasoning, speeds);
  const initial = defer ? empty : messages;
  inlineForContext.set(context, initial);
  return Object.freeze({ context, initial, afterReady: defer ? messages : empty });
}

// Main-process projection of the ordinary, non-reservation offer. Keep the
// description opaque. No generic request options, target, arbitrary context,
// desktop actions, credentials, or host settings can enter through this API.
// Only the fields independently constructible for the empty voice start are
// serialized. The owning operation must still supply an honest product
// declaration, complete any restoration and enforce the full body budget.
export function prepareOrdinaryOffer(offer: RTCSessionDescriptionInit, signal: AbortSignal,
                                     initial: InitialMessages, context: DesktopContext) {
  signal.throwIfAborted();
  if (!context || !Array.isArray(initial) || inlineForContext.get(context) !== initial)
    throw Error("Mismatched desktop startup");
  const sdp = offer?.sdp;
  if (offer?.type !== "offer" || !nonempty(sdp) || sdp.includes("\0")) throw Error("Invalid local offer");
  signal.throwIfAborted();
  const encoder = new TextEncoder();
  if (encoder.encode(context.description).length > maximumContextBytes ||
      context.width !== syntheticFrame.width || context.height !== syntheticFrame.height || context.reserving !== false)
    throw Error("Invalid generated desktop");
  // b945fc, b94a28, b94a3c, b94ab0. No fabricated controls, OS name,
  // clock support or keyboard vocabulary. The context is a string. The
  // empty inline path inserts an empty array while deferral omits it.
  const applicationPart = JSON.stringify({
    computer: { reasoning_effort: context.reasoningEffort, drawing: { supported: [] }, previews: ["label_text"] },
    ...(context.model === undefined ? {} : { model: context.model }),
    context: context.description,
    ...(context.deferInitial ? {} : { input: initial }),
  });
  if (applicationPart.length > maximumStartupBytes || encoder.encode(applicationPart).length > maximumStartupBytes)
    throw Error("Desktop startup exceeds the application budget");
  signal.throwIfAborted();
  return Object.freeze({ offer: Object.freeze({ type: "offer" as const, sdp }), initial, context, applicationPart });
}

// Use the normal typed-input encoder and pending receipt table. A deferred
// bootstrap is not an explicit synthetic challenge or evidence for one.
export async function writeDeferredInputs(
  items: InitialMessages, signal: AbortSignal,
  reserve: (receipt: Receipt) => () => void, send: (frame: string) => Promise<void>,
) {
  for (const item of items) {
    signal.throwIfAborted();
    const input = encodeInput(item.content[0].text, signal, item.submission_id);
    const commit = reserve(input.receipt);
    signal.throwIfAborted();
    await send(input.frame);
    signal.throwIfAborted();
    commit();
  }
}

// A post-readiness user input is serialized as one text-frame object. The
// native app reuses an explicit submission ID for receipt correlation. It
// makes an independent event UUID only when that optional ID is absent.
export function encodeInput(text: string, signal: AbortSignal, submissionID?: string): EncodedInput {
  signal.throwIfAborted();
  validateDraft(text);
  const clientEventID = submissionID === undefined ? newEventID() : id(submissionID);
  const frame = JSON.stringify({
    text, source: "typed",
    ...(submissionID === undefined ? {} : { submission_id: submissionID }),
    type: "input.text.append", event_id: clientEventID,
  });
  // The raw draft budget is distinct from the local transport frame cap.
  if (new TextEncoder().encode(frame).length > maximumBytes) throw Error("Input frame too large");
  signal.throwIfAborted();
  return Object.freeze({ receipt: Object.freeze({ clientEventID, submissionID }), frame });
}

// Mac 26.1217.1002610, 2697d8 -> 26a0fc -> 26fb90. Ordinary
// operations report a single result. A timestamp, when available, is
// monotonic microseconds expressed as seconds, never the capture NTP time.
export function encodeDesktopResult(commandID: string, status: DesktopOutcome, completedNs?: bigint) {
  const command_id = id(commandID);
  if (status !== "succeeded" && status !== "failed" && status !== "skipped")
    throw Error("Unsupported desktop outcome");
  const micros = status === "succeeded" && completedNs !== undefined ? Number(completedNs / 1000n) : undefined;
  if (micros !== undefined && (!Number.isSafeInteger(micros) || micros <= 0))
    throw Error("Invalid desktop completion time");
  const frame = JSON.stringify({
    type: "computer.command.results", event_id: newEventID(),
    results: [{command_id, status,
      ...(micros === undefined ? {} : {timestamp:micros / 1_000_000}),
      ...(status === "failed" ? {code:"execution_failed"} :
        status === "skipped" ? {code:"stale_context"} : {})}],
  });
  if (new TextEncoder().encode(frame).length > maximumBytes) throw Error("Desktop result too large");
  return frame;
}

export function encodeClose(signal: AbortSignal) {
  signal.throwIfAborted();
  return JSON.stringify({ type: "session.close", event_id: newEventID() });
}

// Mac 26.1214.1002552: the default desktop reporter queues this record
// once the created event matches. These are durations, not input events.
// Never report missing, reversed or implausible clocks as a zero sample.
export function scheduleStartupTiming(offer: number, channel: number, created: number, utcMs: number,
                                      current: () => boolean, send: (frame: string) => Promise<void>) {
  if (![offer, channel, created].every(t => Number.isFinite(t) && t >= 0) ||
      offer > channel || channel > created || !Number.isSafeInteger(utcMs) || utcMs <= 0) return;
  const first = Math.round(channel - offer), second = Math.round(created - channel);
  const observed = utcMs + 2_208_988_800_000;
  if (first > 1_200_000 || second > 1_200_000 || observed >= 4_294_967_296_000) return;
  // The native reporter waits one second for a lone startup record.
  return setTimeout(() => {
    try {
      if (!current()) return;
      const frame = JSON.stringify({
        type: "telemetry.report", event_id: newEventID(),
        records: [{type: "startup", observed_at_ntp_ms: observed, data: {
          offer_to_data_channel_open_ms: first, data_channel_open_to_session_created_ms: second,
        }}],
      });
      void send(frame).catch(() => {});
    } catch { /* Reporting cannot initiate a retry or change the user session. */ }
  }, 1000);
}

type ChallengeEvidence = {
  round: number;
  receipt: boolean;
  previewServed: boolean;
  completedContent: boolean;
  completedServed: boolean;
  candidateServed: boolean;
  comparison: "none" | "pending" | "match" | "mismatch" | "discarded" | "error";
};
type VoiceEvidence = Omit<ChallengeEvidence, "receipt"> & {
  utteranceQueued: boolean; playbackEnded: boolean; candidateVisible: boolean; continued: boolean;
};
export type Served = () => (() => void) | undefined;

// Trusted host only. A fresh ledger entry is created for each reservation.
// Keep only the last two written challenges and fixed observations. No
// application objects, identifiers, events, text, or peer diagnostics.
export class AttemptEvidence {
  readonly #attempt: number;
  readonly #unavailable = new Set<Unavailable>();
  readonly #unsupportedReady = new Set<Unavailable>();
  #previewFailed = false;
  #contentFailed = false;
  #written = 0;
  #rounds: ChallengeEvidence[] = [];
  #voiceStarts = 0;
  #voices: VoiceEvidence[] = [];
  #transport = false;
  #ready = false;
  #timeout = false;
  #explicit = false;
  #revoked = false;
  #sent = false;
  #serviceClosed = false;
  #ack = false;
  #deadline = false;
  #released = false;
  #cleanupFailed = false;

  constructor(attempt: number) {
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw Error("Invalid attempt number");
    this.#attempt = attempt;
  }
  transport() { this.#transport = true; }
  timeout() { this.#timeout = true; }
  ready() { this.#ready = true; }
  unavailable(reason: Unavailable, stage?: "begin" | "ready") {
    this.#unavailable.add(reason);
    if (stage === "ready") this.#unsupportedReady.add(reason);
  }
  presentationFailed(kind: "preview" | "content") {
    if (kind === "preview") this.#previewFailed = true;
    else if (kind === "content") this.#contentFailed = true;
  }
  stopRequested() { this.#explicit = true; }
  revoked() { this.#revoked = true; }
  released() { this.#released = true; }
  cleanupFailed() { this.#cleanupFailed = true; }

  closed(result: CloseObservation) {
    this.#sent = result.sent === true;
    this.#deadline = result.outcome === "deadline";
    this.#serviceClosed = result.serviceReason !== undefined;
    this.#ack = !this.#revoked && this.#explicit && this.#sent &&
      result.outcome === "service-close" && result.serviceReason === "client_closed";
  }

  written() {
    const round: ChallengeEvidence = {
      round: ++this.#written, receipt: false, previewServed: false, completedContent: false,
      completedServed: false, candidateServed: false, comparison: "none",
    };
    if (this.#rounds.length === 2) this.#rounds.shift();
    this.#rounds.push(round);
    return round;
  }

  voiceStarted() {
    const round: VoiceEvidence = {
      round: ++this.#voiceStarts, utteranceQueued: false, previewServed: false,
      playbackEnded: false, candidateVisible: false, continued: false,
      completedContent: false, completedServed: false, candidateServed: false, comparison: "none",
    };
    if (this.#voices.length === 2) this.#voices.shift();
    this.#voices.push(round);
    return round;
  }

  snapshot() {
    return Object.freeze({
      attempt: this.#attempt, transportReady: this.#transport, applicationReady: this.#ready,
      unavailable: Object.freeze([...this.#unavailable]),
      unsupportedReady: Object.freeze([...this.#unsupportedReady]),
      previewFailed: this.#previewFailed, contentFailed: this.#contentFailed,
      startupTimeout: this.#timeout, written: this.#written,
      voiceStarts: this.#voiceStarts,
      voiceChallenges: Object.freeze(this.#voices.map(r => Object.freeze({
        round: r.round, utteranceQueued: r.utteranceQueued, previewServed: r.previewServed,
        playbackEnded: r.playbackEnded, candidateVisible: r.candidateVisible, continued: r.continued,
        completedContent: r.completedContent, completedServed: r.completedServed,
        candidateServed: r.candidateServed, comparison: r.comparison,
      }))),
      challenges: Object.freeze(this.#rounds.map(r => Object.freeze({
        round: r.round, receipt: r.receipt, previewServed: r.previewServed,
        completedContent: r.completedContent, completedServed: r.completedServed,
        candidateServed: r.candidateServed, comparison: r.comparison,
      }))),
      explicitStop: this.#explicit, revoked: this.#revoked, closeSent: this.#sent,
      serviceClosed: this.#serviceClosed, closeAcknowledged: this.#ack,
      closeDeadline: this.#deadline, localReleased: this.#released, cleanupFailed: this.#cleanupFailed,
    });
  }
}

// An exact answer to an independent two-part challenge is corroboration.
// A matching ticket establishes receipt of input only. Neither can promote
// application readiness, confirm turn completion, or stand in for peer close.
export class ReplyObservation {
  #ticket?: symbol;
  #accepted = false;
  #match?: Promise<boolean>;
  #candidate?: string;
  #voiceAnswer?: string;
  #round?: ChallengeEvidence | VoiceEvidence;
  #visible?: symbol;
  #visibleID?: string;
  #handoff?: object;
  #observed = false;

  begin(ticket: symbol, proof?: AttemptEvidence) {
    this.clear();
    this.#ticket = ticket;
    this.#round = proof?.written();
  }

  // A media-only turn has no submission, application write or receipt.
  // Wait for this precise source to queue the last spoken word. Never
  // promote a partial or retired utterance into a comparison candidate.
  beginVoice(proof: AttemptEvidence) {
    this.clear();
    const round = this.#round = proof.voiceStarted();
    return (phase: "spoken" | "ended" = "spoken") => {
      if (this.#round !== round) return;
      if (phase === "spoken") round.utteranceQueued = true;
      if (phase === "ended" && round.utteranceQueued) round.playbackEnded = true;
    };
  }

  calculatorTicket() {
    const r = this.#round;
    if (r && "utteranceQueued" in r && r.utteranceQueued && r.playbackEnded && r.completedContent &&
        r.completedServed && r.candidateServed && r.candidateVisible && this.#observed &&
        r.comparison === "match" && this.#match && !r.continued) return this.#handoff;
  }

  continued(ticket: object) {
    const r = this.#round;
    if (!ticket || this.calculatorTicket() !== ticket || !r || !("continued" in r)) return false;
    r.continued = true;
    this.clear();
    return true;
  }

  clear() {
    if (this.#round?.comparison === "pending") this.#round.comparison = "discarded";
    this.#round = this.#visible = this.#visibleID = undefined;
    this.#ticket = this.#candidate = this.#match = undefined;
    this.#voiceAnswer = undefined;
    this.#handoff = undefined;
    this.#observed = false;
    this.#accepted = false;
  }

  observe(event: Presentation, compare: (digits: string) => Promise<boolean>): Served | undefined {
    const round = this.#round;
    const voice = round && "utteranceQueued" in round ? round : undefined;
    if (!this.#ticket && !voice) return;
    if (event.kind === "clear" || (event.kind === "retire" && event.id === this.#candidate)) {
      this.clear();
    } else if (event.kind === "retire" && event.id === this.#visibleID) {
      this.#visible = this.#visibleID = undefined;
    } else if (event.kind === "receipt" && this.#ticket && event.ticket === this.#ticket) {
      this.#accepted = true;
      if (round && "receipt" in round) round.receipt = true;
    } else if (event.kind === "content" || event.kind === "preview") {
      // The host marks only the exact text actually served to a current view.
      this.#visible = undefined;
      this.#handoff = undefined;
      this.#observed = false;
      if (voice ? !voice.utteranceQueued : !this.#accepted) return;
      const completed = event.kind === "content";
      if (completed && round) round.completedContent = true;
      const pair = completed && /^\s*([0-9]{4})[\s,./-]+([0-9]{4})\s*$/.exec(event.text);
      // A new drawing can restate the same answer. Retire the old ticket
      // and require a new paint observation without a second comparison.
      // Only the already-received answer is kept, privately for this round.
      const repeated = !!(voice && pair && this.#match && round?.comparison === "match" &&
        this.#voiceAnswer === pair[1] + pair[2]);
      const candidate = !!pair && (!this.#match || repeated);
      if (repeated) this.#candidate = event.id;
      if (pair && !this.#match) {
        this.#candidate = event.id;
        if (voice) this.#voiceAnswer = pair[1] + pair[2];
        if (round) round.comparison = "pending";
        const ticket = this.#ticket;
        this.#match = compare(pair[1] + pair[2]).then(ok => {
          if (round && this.#round === round && this.#ticket === ticket)
            round.comparison = ok === true ? "match" : "mismatch";
          return ok === true;
        }, () => {
          if (round && this.#round === round && this.#ticket === ticket) round.comparison = "error";
          return false;
        });
      }
      if (!round) return;
      this.#visibleID = event.id;
      const visible = this.#visible = Symbol();
      const handoff = voice && candidate ? this.#handoff = Object.freeze({}) : undefined;
      return () => {
        if (this.#visible !== visible || this.#round !== round) return;
        if (completed) round.completedServed = true;
        else round.previewServed = true;
        if (candidate) round.candidateServed = true;
        this.#visible = this.#visibleID = undefined;
        // A read alone is not paint. This function stays on the trusted
        // host and may only be invoked after independent label verification.
        if (voice && handoff) return () => {
          if (this.#round === voice && this.#handoff === handoff && !this.#observed) {
            this.#observed = true;
            voice.candidateVisible = true;
          }
        };
      };
    }
  }

  async matched() {
    const ticket = this.#ticket ?? this.#round;
    const match = this.#match;
    const result = await match;
    return Boolean(ticket && (this.#ticket ?? this.#round) === ticket && this.#match === match && result);
  }
}

// The trusted application may associate a task ID through its own encoder.
// Keep the allowed frame shape narrow even for that path.
export function checkTypedInput(value: EncodedInput, draft: string) {
  validateDraft(draft);
  const { frame, receipt } = value;
  if (!nonempty(frame) || new TextEncoder().encode(frame).length > maximumBytes)
    throw Error("Invalid text frame");
  let event;
  try { event = JSON.parse(frame); }
  catch { throw Error("Malformed local input"); }
  if (!event || typeof event !== "object" || Array.isArray(event) ||
      event.type !== "input.text.append" || event.source !== "typed" || event.text !== draft ||
      !nonempty(receipt.clientEventID) || event.event_id !== receipt.clientEventID ||
      event.submission_id !== receipt.submissionID ||
      (receipt.submissionID !== undefined && receipt.submissionID !== event.event_id) ||
      Object.keys(event).length !== (receipt.submissionID === undefined ? 4 : 5))
    throw Error("Invalid typed input association");
  // Never send the original serialization supplied by a custom encoder.
  // Rebuild only checked properties, eliminating duplicate JSON names.
  const canonical = JSON.stringify({
    text: draft, source: "typed",
    ...(event.submission_id === undefined ? {} : { submission_id: event.submission_id }),
    type: "input.text.append", event_id: event.event_id,
  });
  if (new TextEncoder().encode(canonical).length > maximumBytes) throw Error("Input frame too large");
  return Object.freeze({ frame: canonical, receipt: Object.freeze({
    clientEventID: event.event_id as string, submissionID: event.submission_id as string | undefined,
  }) });
}
