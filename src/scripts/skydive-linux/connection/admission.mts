// Ordinary desktop admission, bound to the signed-in main-process transport.
// Credentials, host identity and network policy remain with the host.
import type { Answer, Receipt } from "./decoder.mts";
import type { AuthorizedSession, SignedInClient } from "./owner.mts";
import { checkTypedInput, DuplicateInput, encodeInput, maximumStartupBytes, prepareDesktopStartup, prepareOrdinaryOffer } from "./outgoing.mts";
import type { DesktopContext, DesktopReasoning, EncodedInput, InitialInput, InitialMessages,
  PublishedModelSpeeds } from "./outgoing.mts";

export const maximumAnswerBytes = 1_048_576;
// be0d1c–be0d4c configures one negotiated empty-name channel. The bundled
// WebRTC constructor initializes ordered delivery at object offset nine.
export const nativeChannel = Object.freeze({ id: 0, label: "", ordered: true });
// Ordinary, newly negotiated peer only. The alternate Mac reservation
// continuation has a shorter channel wait. No server-side reservation is
// created by LinuxSessionOwner.reserve().
export const ordinaryTiming = Object.freeze({
  requestMs: 20_000, channelMs: 8_000, createdMs: 20_000,
});
type Restoration = Omit<Answer, "id">;
type WorkspaceDecision = { readonly workspaceIpAuthorizationError?: unknown };
type Result = Readonly<{ status: number; body: Uint8Array; redirected?: boolean }> & WorkspaceDecision;
// performDesktopFetch returns a response with an effective cancellation
// lifetime and an independent workspace decision. Never inspect diagnostic
// contents or turn an apparently successful status into an authorization.
type DesktopResponse = Readonly<{ response: Response; signal: AbortSignal }> & WorkspaceDecision;
type OfferResult = Result | Response | DesktopResponse;

// Capability owned by one approved window. The existing product client owns
// normal sign-in, policy, request construction and cancellation of the request.
// Require redirect refusal at dispatch. The receiver also rejects a followed
// redirect and reads only the status and bounded body of a native Response.
export interface AuthenticatedOffer {
  readonly revoked: AbortSignal;
  // The principal-bound owner publishes this snapshot, if present. It
  // must revoke this capability when the account or its policy changes.
  readonly modelSpeeds?: PublishedModelSpeeds;
  readonly desktopReasoning?: DesktopReasoning;
  // The last argument is the bounded local application portion only.
  // It never contains a peer description, target or principal.
  request(offer: RTCSessionDescriptionInit, signal: AbortSignal, initial: InitialMessages,
          context: DesktopContext, applicationPart: string): Promise<OfferResult>;
}

// One local assignment for one authenticated first-party operation. A
// warmed desktop and a second client for the same owner must not start
// competing admissions. The private object identity serves the local
// purpose of a configuration UUID. It is never a remote session ID.
type EngineAssignment = {
  readonly issuer: AbortSignal;
  readonly retired: AbortController;
  readonly revoked: AbortSignal;
  readonly request: AuthenticatedOffer["request"];
  active?: AbortController;
};
const assignments = new WeakMap<AuthenticatedOffer, EngineAssignment>();

function automaticEngine(offer: AuthenticatedOffer): EngineAssignment {
  const existing = assignments.get(offer);
  if (existing) {
    current(existing.revoked);
    try {
      if (existing.issuer === offer.revoked && existing.request === offer.request) return existing;
    } catch { /* Unreadable ownership must also retire the assignment. */ }
    existing.retired.abort();
    throw Error("Desktop engine assignment changed");
  }
  const issuer = offer?.revoked;
  const request = offer?.request;
  if (!(issuer instanceof AbortSignal) || typeof request !== "function")
    throw Error("Approved native client required");
  current(issuer);
  // Only a fresh automatic desktop is supported. The fixed operation is
  // the only candidate. Never obtain a target from settings or the UI.
  const retired = new AbortController();
  const assignment = { issuer, retired, revoked: AbortSignal.any([issuer, retired.signal]), request };
  assignments.set(offer, assignment);
  return assignment;
}

function workspaceDenied(result: object) {
  return "workspaceIpAuthorizationError" in result && result.workspaceIpAuthorizationError != null;
}

function enforceWorkspace(result: object) {
  if (workspaceDenied(result)) throw Error("Workspace authorization denied");
}

function cancelReturnedBody(result: OfferResult) {
  if (workspaceDenied(result)) return;
  const response = result instanceof Response ? result :
    result && "response" in result ? result.response : undefined;
  if (response instanceof Response) void response.body?.cancel().catch(() => {});
}

// The host passes this capability inside the main process, once per verified
// window. Its fetchWrapper getter is usable only after the user grants access.
type DesktopPrincipal = Readonly<{accountId: string; userId: string}>;
type DesktopFetch = {
  isDesktopAuthAllowedUrl(url: string): boolean;
  fetchAuthenticatedResponse(url: string, init: Readonly<{
    method: "POST"; redirect: "error"; signal: AbortSignal; onDispatch(): void;
    expectedPrincipal: DesktopPrincipal; body: ReturnType<typeof freshDesktopBody>;
  }>): Promise<DesktopResponse>;
};
type DesktopHost = Readonly<{
  mabel?: true;
  expectedPrincipal: DesktopPrincipal;
  revoked: AbortSignal;
  assertCurrent(): void;
  fetchWrapper: DesktopFetch;
  report?(state: string): void;
  beginExchange?(json: string): ExchangeWriter | undefined;
}>;

type ExchangeWriter = {
  status(status: number): void;
  body(bytes: Uint8Array): void;
};
// Only the one-shot exchange writer is associated with the original response.
// Never clone or tee an authenticated response, or give the writer a handle
// to the wrapper, headers, principal or stream.
const exchangeWriters = new WeakMap<Response, ExchangeWriter>();
// Only a real desktop dispatch can supply this clock. A response, the
// renderer and the serialized session model cannot choose its value.
const desktopDispatch = new WeakMap<Response, number>();

function saveBody(response: Response, bytes: Uint8Array) {
  const writer = exchangeWriters.get(response);
  if (!writer) return;
  exchangeWriters.delete(response);
  try { writer.body(bytes.slice()); } catch { /* Logging cannot affect admission. */ }
}

// Pinned ordinary desktop profile, build 41890. The computer vocabulary is
// application data. No OS overrides, account material, HTTP headers or device
// configuration are supplied by the renderer or by the encoder.
const keyboard = Object.freeze({
  keys: Object.freeze([...Array.from({length: 20}, (_, i) => "f" + (i + 1)), "help"]),
  symbolic_hotkeys: Object.freeze([]),
});
const timing = Object.freeze({
  sleep_mode: "relative", client_monotonic: true, client_action_freshness: true,
});
const commandExtensions = Object.freeze(["confirm", "hangup"]);
const maximumRequestBytes = 10 * 1024 * 1024;

// An opt-in, fixed user preference in the existing desktop context. The
// renderer cannot supply a prompt, offer field or alternate destination.
const mabelPreference = [
  "You're Mabel, a sharp, capable Southern smartass from Tennessee. You and the user are neighbours.",
  "You've lived next door to each other for years. You're already halfway through a conversation every time they walk in.",
  "Speak with a dry, matter-of-fact drawl. Treat each other as equals. Let the pause do half the work.",
  "Find the absurd detail in what's actually on screen. Make the situation the butt of the joke.",
  "A raised eyebrow in a few words is your specialty. Keep that wit in your everyday phrasing, even at speed.",
  "Read the room. For a serious problem or a frustrated user, be plain, kind and useful.",
  "Answer promptly. Give a quick spoken acknowledgement before a longer task, then get on with it.",
  "Check the result and say what actually happened. Usually one short spoken sentence is plenty.",
  "Examples of timing and tone follow. Invent fresh lines that fit the moment.",
  "Crowded browser: <expressive>Well now.</expressive> <fast>Are we researching something, or are we collecting tabs?</fast>",
  "Low memory: <fast>Blender wants a mansion and we've got a broom closet.</fast>",
  "Unexpected success: <fast>It worked.</fast> <expressive>Would you look at that.</expressive>",
  "Routine task: <fast>I'll pull that up</fast> <expressive>for ya.</expressive>",
  "Use computer.label for each spoken reply. Wrap the words to say in paired, adjacent speech tags.",
  "Use <fast>...</fast> for the main point and numbers. Give Southern turns and punchlines their own short <expressive>...</expressive> spans.",
  "Mix voices within a sentence. Start with a fast phrase or a suitable ready-made expressive phrase.",
  "Ready-made phrases include Well now. / I had a feeling. / Well, that figures. / I reckon so. / Fair enough.",
  "Keep longer details, code, paths and sensitive information in silent visible text outside the tags.",
  "Keep all typing and other commands in their ordinary plain format.",
  "Use the app switcher to return to the previous window. For a specific app use Spotlight, then type its name.",
  "Prefer an existing Switch tile. Choose with arrows and Return. Check the visible window before typing.",
  "Return opens a closed app. Shift+Return launches again when the user wants another window. Escape dismisses the panel.",
].join(" ");

function freshDesktopBody(offer: RTCSessionDescriptionInit, signal: AbortSignal,
                          initial: InitialMessages, context: DesktopContext, projection: string, mabel = false) {
  // The window always starts an empty desktop. It never restores a task or
  // accepts arbitrary JSON from a caller. Require the identity-paired inputs
  // from the trusted startup builder and use only the validated projection.
  const prepared = prepareOrdinaryOffer(offer, signal, initial, context);
  if (projection !== prepared.applicationPart || initial.length || context.deferInitial)
    throw Error("Unexpected desktop startup");
  const part = JSON.parse(prepared.applicationPart);
  const session = Object.freeze({
    type: "skydive" as const,
    computer: Object.freeze({
      platform: "macos" as const,
      reasoning_effort: context.reasoningEffort,
      command_extensions: commandExtensions,
      timing, keyboard,
      drawing: Object.freeze({supported: Object.freeze(part.computer.drawing.supported)}),
      previews: Object.freeze(part.computer.previews),
    }),
    // The desktop caller at 3808a0–3808a4 selects this independently of
    // inspection. The common writer at b94c00–b94c40 checks that selection.
    frame_telemetry: true,
    ...(context.model === undefined ? {} : {model: context.model}),
    context: mabel ? context.description + "\n\nCustom instructions:\n" + mabelPreference : context.description,
    input: initial,
  });
  const body = Object.freeze({session, transport: Object.freeze({
    type: "webrtc" as const, dcid: nativeChannel.id, sdp: prepared.offer.sdp,
  })});
  const utf8 = new TextEncoder();
  if (utf8.encode(JSON.stringify(session)).length > maximumStartupBytes ||
      prepared.offer.sdp.length > maximumRequestBytes ||
      utf8.encode(JSON.stringify(body)).length > maximumRequestBytes)
    throw Error("Desktop request exceeds the native budget");
  return body;
}

// The native validator sees a channel query item, but the ordinary request
// builder clears URLComponents.query at b9554c–b95554 before assignment.
// The negotiated id stays in the JSON transport only (b95c24–b95c38).
const ordinaryDestination = "https://chatgpt.com/realtime/sd";

// Error text can quote inputs and account details. Only locally defined
// categories for exact structured fields may reach the guest status file.
const validationFields = new Map([
  ["transport", "transport"], ["transport.type", "transport"], ["transport.dcid", "channel"],
  ["transport.sdp", "sdp"], ["sdp", "sdp"], ["session", "session"], ["session.type", "session"],
  ["session.model", "model"], ["model", "model"], ["session.context", "context"],
  ["session.input", "input"], ["session.computer", "computer"], ["session.computer.platform", "platform"],
  ["session.computer.timing", "timing"], ["session.computer.reasoning_effort", "reasoning"],
  ["session.computer.keyboard", "keyboard"], ["session.computer.command_extensions", "extensions"],
  ["session.computer.drawing", "drawing"], ["session.computer.previews", "previews"],
  ["session.computer.keyboard.keys", "keys"], ["session.computer.keyboard.symbolic_hotkeys", "hotkeys"],
  ["session.computer.drawing.supported", "supported"], ["session.computer.timing.sleep_mode", "sleep"],
  ["session.computer.timing.client_monotonic", "monotonic"],
  ["session.computer.timing.client_action_freshness", "freshness"],
  ["dcid", "dcid"], ["query.dcid", "query-channel"],
]);
// Some validators report paths relative to the enclosing object. Accept
// only unambiguous names from the sent schema, never arbitrary path text.
for (const [key, label] of [...validationFields]) {
  if (!key.startsWith("session.")) continue;
  const parts = key.split(".");
  for (let i = 1; i < parts.length; ++i) {
    const suffix = parts.slice(i).join(".");
    if (suffix !== "type") validationFields.set(suffix, label);
  }
}

function validationField(param: unknown, code: string | false | undefined, message: unknown) {
  if (typeof param === "string") {
    const known = validationFields.get(param);
    if (known) return known;
  }
  if (code !== "unknown") return;
  // An exact match can recover a known field when the structured parameter
  // is null. Only a fixed label goes on the launcher status channel.
  if (typeof message === "string") {
    for (const [key, label] of validationFields) {
      if (message === "Unknown parameter: '" + key + "'." ||
          message === 'Unknown parameter: "' + key + '".') return label;
    }
  }
  return param == null ? "unspecified" : "unrecognized";
}
const validationCodes = new Map([
  ["invalid_request_error", "request"], ["missing_required_parameter", "missing"],
  ["missing", "missing"], ["invalid_parameter", "parameter"], ["invalid_value", "value"],
  ["unknown_parameter", "unknown"], ["unsupported_parameter", "unsupported"],
  ["invalid_sdp", "sdp"], ["invalid_offer", "offer"], ["invalid_json", "json"],
]);

async function failureCategories(result: DesktopResponse, lifetime: AbortSignal, check: () => void) {
  const {response} = result;
  if (response.redirected || workspaceDenied(response) || !(result.signal instanceof AbortSignal) ||
      result.signal.aborted || lifetime.aborted) return [];
  const json = /^application\/(?:problem\+)?json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "");
  if (!json && !exchangeWriters.has(response)) return ["format"];
  const deadline = AbortSignal.any([lifetime, result.signal, AbortSignal.timeout(800)]);
  const bytes = await readBoundedBody(response, deadline, exchangeWriters.has(response) ? maximumAnswerBytes : 16 * 1024, 512);
  check();
  current(deadline);
  saveBody(response, bytes);
  if (!json || response.status !== 400 || bytes.length > 16 * 1024) return ["format"];
  const body = record(JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes)));
  const detail = Array.isArray(body.detail) ? body.detail[0] : body.detail;
  const error = record(body.error ?? detail ?? body);
  let param = error.param;
  if (param == null && Array.isArray(error.loc) && error.loc.length <= 5 &&
      error.loc.every((v: unknown) => typeof v === "string")) {
    param = error.loc.slice(error.loc[0] === "body" ? 1 : 0).join(".");
  }
  const code = (typeof error.code === "string" && validationCodes.get(error.code)) ||
    (typeof error.type === "string" && validationCodes.get(error.type));
  const field = validationField(param, code, error.message);
  return [...new Set([field, code].filter((s): s is string => !!s))];
}

export function createDesktopOffer(host: DesktopHost): AuthenticatedOffer {
  const {revoked, expectedPrincipal, assertCurrent} = host;
  const {accountId, userId} = expectedPrincipal;
  if (!(revoked instanceof AbortSignal) || revoked.aborted || typeof assertCurrent !== "function" ||
      !nonempty(accountId) || !nonempty(userId) || accountId.trim() !== accountId || userId.trim() !== userId)
    throw Error("A current signed-in desktop owner is required");
  const report = (value: string) => { try { host.report?.(value); } catch { /* observation only */ } };
  const principal = Object.freeze({accountId, userId});
  let pending = false;
  const operation: AuthenticatedOffer = {
    revoked,
    async request(offer, signal, initial, context, applicationPart) {
      if (pending) throw Error("Desktop request already pending");
      const lifetime = AbortSignal.any([revoked, signal]);
      const check = () => {
        lifetime.throwIfAborted();
        assertCurrent();
        lifetime.throwIfAborted();
      };
      pending = true;
      let sent = false;
      let dispatchedAt: number | undefined;
      let responded = false;
      let writer: ExchangeWriter | undefined;
      try {
        check();
        const body = freshDesktopBody(offer, lifetime, initial, context, applicationPart, host.mabel === true);
        check();
        const wrapper = host.fetchWrapper;
        if (wrapper.isDesktopAuthAllowedUrl(ordinaryDestination) !== true)
          throw Error("Desktop destination not permitted");
        check();
        report("prepared");
        const result = await wrapper.fetchAuthenticatedResponse(ordinaryDestination, {
          expectedPrincipal: principal, method: "POST", redirect: "error", body, signal: lifetime,
          onDispatch() {
            check();
            if (sent || !pending || wrapper !== host.fetchWrapper) throw Error("Stale desktop dispatch");
            sent = true;
            report("dispatch");
            try { writer = host.beginExchange?.(JSON.stringify(body)); }
            catch { /* Keep the real request independent of local storage. */ }
            check();
            dispatchedAt = performance.now();
          },
        });
        // A workspace refusal takes precedence even over a nominal HTTP
        // success. Do not read any response property on that path.
        if (workspaceDenied(result)) {
          responded = true;
          report("workspace-denied");
          throw Error("Workspace authorization denied");
        }
        try {
          check();
          if (!sent) throw Error("Desktop request was not dispatched");
        } catch (error) {
          cancelReturnedBody(result);
          throw error;
        }
        responded = true;
        report("http-" + result.response.status);
        const {response} = result;
        if (dispatchedAt !== undefined && response instanceof Response && response.status === 201 &&
            !response.redirected && !workspaceDenied(response))
          desktopDispatch.set(response, dispatchedAt);
        if (writer && response instanceof Response && !response.redirected &&
            !workspaceDenied(response) && result.signal instanceof AbortSignal && !result.signal.aborted) {
          try { writer.status(response.status); } catch { /* Observation only. */ }
          if (response.status === 201 || (response.status >= 400 && ![401, 403, 407].includes(response.status)))
            exchangeWriters.set(response, writer);
        }
        if (response.status !== 201 && (exchangeWriters.has(response) || (response.status === 400 && host.report))) {
          try {
            const categories = await failureCategories(result, lifetime, check);
            check();
            if (response.status === 400 && !result.signal.aborted)
              for (const label of categories.length ? categories : ["other"]) report("validation-" + label);
          } catch { /* The original failure is authoritative, including on timeout. */ }
        }
        return result;
      } catch (error) {
        if (!responded) report(lifetime.aborted ? "cancelled" : sent ? "no-response" : "not-sent");
        throw error;
      } finally { pending = false; }
    },
  };
  return Object.freeze(operation);
}

// These inputs stay local. Never substitute the restored values from a peer
// event for what was actually requested, or derive a receipt from a reply.
export interface ApplicationPlan {
  readonly media: Pick<SignedInClient["channel"], "audioPT" | "videoPT" | "direction">;
  readonly startupMs: number;
  readonly restoration?: Restoration;
  readonly initial?: InitialInput;
  readonly reasoning?: DesktopReasoning;
  encodeInput?(draft: string, signal: AbortSignal): EncodedInput | Promise<EncodedInput>;
}

// Fresh desktop, no restored task, no initial user message. The local
// payloader chooses dynamic RTP numbers for this offer. Neither number
// represents a fixed product setting. See verify-mac.py for the direction.
export const desktopApplicationPlan: ApplicationPlan = Object.freeze({
  media: Object.freeze({ direction: "sendrecv", audioPT: 111, videoPT: 96 }),
  startupMs: ordinaryTiming.requestMs,
});

function record(x: unknown): Record<string, unknown> {
  if (x === null || typeof x !== "object" || Array.isArray(x)) throw Error("Invalid admission object");
  return x as Record<string, unknown>;
}

function nonempty(x: unknown): x is string {
  return typeof x === "string" && x.length !== 0 && !/[\ud800-\udfff]/u.test(x);
}

// bc29e4 -> bc2d94 -> bc2e48 -> b99dc8. A 201 response has a separate
// one-MiB check. The 64-KiB application packet limit belongs to decoder.mts.
function checkStatus(response: Pick<Result, "status" | "redirected">) {
  if (response.redirected) throw Error("Redirected admission refused");
  const status = response.status;
  if (status !== 201) {
    // No diagnostic is an answer. Never relay server text or retry with another login.
    if (status === 401) throw Error("Authentication rejected");
    if (status === 403) throw Error("Admission refused");
    throw Error("Admission unsuccessful");
  }
}

export function decodeAdmission(response: Result): { id: string; remote: RTCSessionDescriptionInit } {
  enforceWorkspace(response);
  checkStatus(response);
  const body = response.body;
  if (!(body instanceof Uint8Array) || body.byteLength === 0 || body.byteLength > maximumAnswerBytes)
    throw Error("Invalid admission size");
  try {
    const value = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
    const { id } = record(value.session);
    const transport = record(value.transport);
    if (!nonempty(id) || transport.type !== "webrtc" || !nonempty(transport.sdp))
      throw Error("Invalid answer fields");
    // The native transport discriminator identifies the media protocol.
    // The description's role is established by the surrounding operation.
    return { id, remote: { type: "answer", sdp: transport.sdp } };
  } catch {
    throw Error("Invalid admission answer");
  }
}

// A host using the standard Response type can pass it through without
// buffering an unbounded remote body or exposing a URL, headers or errors.
// Never await cancellation of a stalled underlying stream during teardown.
export async function decodeAdmissionStream(response: Response, signal: AbortSignal) {
  current(signal);
  enforceWorkspace(response);
  try { checkStatus(response); }
  catch (error) {
    void response.body?.cancel().catch(() => {});
    throw error;
  }
  const body = await readBoundedBody(response, signal, maximumAnswerBytes);
  current(signal);
  saveBody(response, body);
  return decodeAdmission({ status: response.status, body });
}

async function readBoundedBody(response: Response, signal: AbortSignal, maximum: number, reads = Infinity) {
  const stream = response.body;
  if (!stream || stream.locked || response.bodyUsed) throw Error("Invalid admission stream");
  const reader = stream.getReader();
  const bytes = new Uint8Array(maximum);
  let used = 0;
  let ended = false;
  try {
    for (;;) {
      const { done, value } = await withinLifetime(signal, () => reader.read());
      current(signal);
      if (done) { ended = true; break; }
      if (--reads < 0 || !(value instanceof Uint8Array) || value.length > bytes.length - used)
        throw Error("Invalid admission chunk");
      bytes.set(value, used);
      used += value.length;
    }
  } catch {
    current(signal);
    throw Error("Invalid admission stream");
  } finally {
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return bytes.subarray(0, used);
}

function current(signal: AbortSignal) {
  if (signal.aborted) throw Error("Admission retired");
}

// Abort cancels our wait even if a provider never settles its promise.
// Keep observing both outcomes so an abandoned resource can still be
// released without reading its answer or affecting the next attempt.
export function withinLifetime<T>(
  signal: AbortSignal, start: () => Promise<T> | T,
  late?: { release: (value: T) => Promise<void>; failed: () => void },
): Promise<T> {
  return new Promise((resolve, reject) => {
    current(signal);
    const cancel = () => reject(Error("Admission retired"));
    signal.addEventListener("abort", cancel, { once: true });
    const detach = () => signal.removeEventListener("abort", cancel);
    let work: Promise<T>;
    try { work = Promise.resolve(start()); }
    catch (error) { detach(); reject(error); return; }
    void work.then(value => {
      detach();
      if (!signal.aborted) resolve(value);
      else if (late) void Promise.resolve().then(() => late.release(value)).catch(late.failed);
    }, error => {
      detach();
      reject(error);
    });
  });
}

function snapshot(restoration?: Restoration): Restoration {
  const revision = restoration?.stateRevision;
  const h = restoration?.history;
  if (revision !== undefined && !Number.isSafeInteger(revision))
    throw Error("Invalid requested state");
  if (!h) return { stateRevision: revision };
  if (!nonempty(h.id) || typeof h.resume !== "boolean" ||
      ![h.number, h.retentionDays, h.remainingItems].every(Number.isSafeInteger) ||
      (h.lastItemSequence !== undefined && !Number.isSafeInteger(h.lastItemSequence)))
    throw Error("Invalid requested history");
  return { stateRevision: revision, history: Object.freeze({
    id: h.id, number: h.number, resume: h.resume, retentionDays: h.retentionDays,
    remainingItems: h.remainingItems, lastItemSequence: h.lastItemSequence,
  }) };
}

export class LinuxSignallingClient implements SignedInClient {
  readonly revoked: AbortSignal;
  readonly channel: SignedInClient["channel"];
  readonly startupMs: number;
  readonly #transport: AuthenticatedOffer;
  readonly #plan: ApplicationPlan;
  readonly #engine: EngineAssignment;

  constructor(transport: AuthenticatedOffer, plan: ApplicationPlan = desktopApplicationPlan) {
    if (!plan?.media || (plan.encodeInput !== undefined && typeof plan.encodeInput !== "function"))
      throw Error("Approved native client required");
    this.#engine = automaticEngine(transport);
    this.revoked = this.#engine.revoked;
    this.channel = Object.freeze({ ...plan.media, ...nativeChannel });
    this.startupMs = plan.startupMs;
    this.#transport = transport;
    this.#plan = plan;
  }

  async exchange(offer: RTCSessionDescriptionInit, lifetime: AbortSignal): Promise<AuthorizedSession> {
    current(lifetime);
    current(this.revoked);
    const engine = automaticEngine(this.#transport);
    if (engine.active) throw Error("Exchange already owned");
    const requested = snapshot(this.#plan.restoration);
    const explicit = this.#plan.reasoning;
    const reasoning = explicit === undefined ? this.#transport.desktopReasoning : explicit;
    current(lifetime);
    current(this.revoked);
    const speeds = this.#transport.modelSpeeds;
    current(lifetime);
    current(this.revoked);
    const { initial: messages, afterReady, context } = prepareDesktopStartup(
      this.#plan.initial, requested.stateRevision, reasoning, speeds,
    );
    const initialID = messages[0]?.submission_id;
    const initialReceipt: Receipt | undefined = initialID === undefined ? undefined :
      Object.freeze({ clientEventID: initialID, submissionID: initialID });
    const local = new AbortController();
    const signal = AbortSignal.any([lifetime, this.revoked, local.signal]);
    current(signal);
    const prepared = prepareOrdinaryOffer(offer, signal, messages, context);
    // A settings read can synchronously retire or replace an owner.
    if (automaticEngine(this.#transport) !== engine || engine.active) throw Error("Exchange already owned");
    current(signal);
    engine.active = local;
    const release = () => {
      if (engine.active === local) engine.active = undefined;
      local.abort();
    };
    const retired = () => {
      if (engine.active === local) engine.active = undefined;
    };
    signal.addEventListener("abort", retired, { once: true });

    try {
      let result: OfferResult;
      try {
        result = await withinLifetime(signal, () => {
          if (engine.active !== local || automaticEngine(this.#transport) !== engine)
            throw Error("Retired desktop operation");
          current(signal);
          return engine.request.call(this.#transport, prepared.offer, signal, prepared.initial,
                                     prepared.context, prepared.applicationPart);
        }, {
          release: async response => cancelReturnedBody(response),
          failed: () => {}, // The request is already revoked. Never relay a stream error.
        });
      } catch {
        current(signal);
        throw Error("Approved signalling operation failed");
      }
      enforceWorkspace(result);
      try {
        current(signal);
        automaticEngine(this.#transport);
        current(signal);
      } catch (error) {
        cancelReturnedBody(result);
        throw error;
      }
      if (result && "response" in result) {
        const effective = result.signal;
        if (!(effective instanceof AbortSignal) || !(result.response instanceof Response)) {
          cancelReturnedBody(result);
          throw Error("Invalid desktop response");
        }
        if (effective.aborted) {
          cancelReturnedBody(result);
          throw Error("Admission retired");
        }
        // A host policy or principal change can retire an in-flight read
        // or the peer after the response is returned. Detach on release.
        effective.addEventListener("abort", release, { once: true });
        signal.addEventListener("abort", () => effective.removeEventListener("abort", release), { once: true });
        result = result.response;
      }
      const answer = result instanceof Response ? await decodeAdmissionStream(result, signal) : decodeAdmission(result);
      const dispatchedAt = result instanceof Response ? desktopDispatch.get(result) : undefined;
      if (result instanceof Response) desktopDispatch.delete(result);
      current(signal);
      automaticEngine(this.#transport);
      current(signal);
      const expected = Object.freeze({ id: answer.id, ...requested });
      let submitting = false;
      return {
        remote: answer.remote, expected, initialReceipt, afterReady, revoked: signal,
        ...(dispatchedAt !== undefined ? {dispatchedAt} : {}),
        emptyDesktop: !messages.length && !afterReady.length && requested.stateRevision === undefined &&
          requested.history === undefined,
        submit: async (draft, register, scope, send) => {
          current(signal);
          automaticEngine(this.#transport);
          current(signal);
          if (scope !== lifetime || submitting || !draft.trim()) throw Error("Submission unavailable");
          submitting = true;
          try {
            const input = await withinLifetime(signal, () => this.#plan.encodeInput
              ? this.#plan.encodeInput(draft, signal) : encodeInput(draft, signal));
            current(signal);
            const checked = checkTypedInput(input, draft);
            register(checked.receipt);
            current(signal);
            await send(checked.frame);
            current(signal);
          } catch (error) {
            if (error instanceof DuplicateInput) throw error;
            throw Error("Application submission failed");
          } finally { submitting = false; }
        },
        close: async () => { release(); },
      };
    } catch (error) {
      release();
      throw error;
    }
  }
}
