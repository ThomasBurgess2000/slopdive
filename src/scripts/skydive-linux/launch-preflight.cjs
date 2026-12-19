"use strict";

const { randomUUID } = require("node:crypto");
const { validateDraft, closeWaitMs } = require("./connection/outgoing.mts");

// Build 41890 managed companion. The selector is never an RPC parameter.
const gate = "codex-app-skydive";
const deadlineMs = 5000;

// Only finite test turns have a reply deadline. A foreground change or
// renderer pause must not leave an unanswered peer running indefinitely.
function watchTestReply(signal, step, desktop, expire) {
  if (signal.aborted) return () => {};
  const generated = step === "voice";
  const cancel = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  };
  const timer = setTimeout(() => {
    cancel();
    if (signal.aborted) return;
    try {
      if (generated ? desktop.generatedReplyVerified(signal) :
          desktop.voiceState(signal) === (step === "first" ? "second" : "result")) return;
    } catch { /* Missing evidence cannot keep an unattended test running. */ }
    if (!signal.aborted) expire(generated ? "voice" : "calculator");
  }, generated ? 20_000 : 15_000);
  signal.addEventListener("abort", cancel, {once: true});
  return cancel;
}

function nonempty(value) {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

// The app server rebuilds this value on snapshot publication. Preserve
// unknown (undefined) and explicit absence (null) as separate cache states.
function principalSnapshot(connection) {
  const value = connection.getCachedAuthenticatedPrincipal();
  if (value === undefined || value === null) return value;
  const { userId, accountId, expiresAtMs } = value;
  if (!nonempty(userId) || !nonempty(accountId) ||
      !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw new Error("Unavailable principal");
  }
  return Object.freeze({ userId, accountId, expiresAtMs });
}

function samePrincipal(snapshot, connection) {
  try {
    const current = principalSnapshot(connection);
    if (snapshot == null || current == null) return snapshot === current;
    return current.userId === snapshot.userId && current.accountId === snapshot.accountId &&
      current.expiresAtMs === snapshot.expiresAtMs;
  } catch {
    return false;
  }
}

// Stop waiting on revocation even if an upstream read cannot be cancelled.
// Only the waiter can inspect the returned client. A late promise resolution
// cannot run a check or publish a result.
function read(signal, operation) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

// One instance per public window target. No renderer-supplied identity,
// feature state, permission, peer, URL or capability can enter this check.
class WindowPreflight {
  #services;
  #unsubscribe = [];
  #disposed = false;
  #request;
  #owner;
  #showing;
  #stopping;
  #voiceStart;
  #releasingTextSetup = false;
  #noReply;
  #epoch = 0;
  #changed = Promise.withResolvers();

  constructor(services) {
    this.#services = services;
    const { connection, onIdentity, network, evaluations } = services;
    try {
      for (const subscribe of [
        onIdentity, listener => connection.beforeAccountPublication(listener),
        listener => connection.registerInternalConnectionStateHandler(listener),
        listener => network.onDidChange(listener), listener => evaluations.onDidChange(listener),
      ]) this.#unsubscribe.push(subscribe(() => this.invalidate()));
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  #forgetRequest() {
    const old = this.#request;
    this.#request = undefined;
    old?.cancel.abort();
  }

  #retireOwner() {
    const owner = this.#owner;
    this.#owner = undefined;
    owner?.cancel.abort();
  }

  revoke() {
    this.#voiceStart?.cancel.abort();
    const hadRevision = this.#request?.issued === true;
    this.#forgetRequest();
    this.#retireOwner();
    return hadRevision;
  }

  #expectReply(owner, step) {
    owner.cancelDeadline?.();
    owner.cancelDeadline = watchTestReply(owner.signal, step, this.#services.desktop, reason => {
      if (this.#owner !== owner || this.#stopping || owner.signal.aborted) return;
      const {login, evaluator, principal} = owner;
      this.#noReply = {login, evaluator, principal, reason};
      void this.stop().catch(() => {}).finally(() => {
        if (!this.#disposed && !this.#owner) this.#notify();
      });
    });
  }

  // Both Stop and an unanswered test turn use the same bounded drain.
  stop() {
    this.#voiceStart?.cancel.abort();
    if (this.#stopping) return this.#stopping;
    this.#forgetRequest();
    const owner = this.#owner;
    owner?.cancelDeadline?.();
    try {
      if (owner && this.view()?.session === "app-ready") {
        const drain = this.#services.companion.stop(owner.signal);
        // The native close has its own deadline. Also retire the owner
        // here if the native caller stalls. No retry or remote-close claim.
        const deadline = setTimeout(() => owner.cancel.abort(), closeWaitMs);
        this.#stopping = Promise.resolve(drain).finally(() => {
          clearTimeout(deadline);
          if (this.#owner === owner) this.#retireOwner();
          this.#stopping = undefined;
        });
        return this.#stopping;
      }
    } catch { /* Any uncertainty requires immediate cancellation. */ }
    this.revoke();
    return Promise.resolve();
  }

  // A private window waits for a new publication, connection, identity or
  // policy revision. No account information is contained in this counter.
  watch(epoch) {
    if (this.#disposed || !this.#services.owns()) return null;
    return epoch === this.#epoch ? this.#changed.promise : this.#epoch;
  }

  invalidate() {
    const pending = this.revoke();
    this.#notify();
    return pending;
  }

  bindingChanged() {
    // A failed text start deliberately detaches its just-created binding.
    // The pending start result updates that same composer. An extra epoch
    // here would discard text entered while waiting for the portal. Login,
    // policy, publication and external grant changes still invalidate it.
    if (!this.#releasingTextSetup) this.invalidate();
  }

  #notify() {
    const previous = this.#changed;
    this.#changed = Promise.withResolvers();
    ++this.#epoch;
    previous.resolve(this.#disposed || !this.#services.owns() ? null : this.#epoch);
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.invalidate();
    for (const unsubscribe of this.#unsubscribe.splice(0)) unsubscribe();
  }

  #current(request) {
    const { owns, connection } = this.#services;
    return !this.#disposed && this.#request === request &&
      owns() && !request.login.aborted && request.login === connection.getConfirmedLoginSignal() &&
      this.#samePublication(request);
  }

  // A lookup for another principal can evict the ready client without a
  // publication event (build 41890, 889706). Hold the exact evaluator,
  // never the raw payload or a decision copied from a previous read.
  #samePublication(record) {
    if (record.evaluator === undefined) return true; // No signed-in decision yet.
    try { return this.#services.evaluations.getReadyClient() === record.evaluator; }
    catch { return false; }
  }

  async availability() {
    // A new freshness check supersedes a revision, not a live local owner.
    if (this.#stopping) return this.#stale("availability");
    this.#forgetRequest();
    const { connection, owns } = this.#services;
    if (this.#disposed || !owns()) return this.#stale("availability");
    const request = { revision: randomUUID(), login: connection.getConfirmedLoginSignal(),
      cancel: new AbortController() };
    this.#request = request;
    return this.#check(request, "availability");
  }

  // The footer click starts one explicit operation. It cannot authorize a
  // different window, account, retry, or later call. Each step still checks
  // policy and the live account, and only the OS can issue device grants.
  voiceProgress() {
    const intent=this.#voiceStart;
    if(!intent || intent.signal.aborted)return null;
    if(intent.stage==="microphone" && this.#owner &&
        this.#services.desktop.voiceState(this.#owner.signal)==="mic-preparing")return "first-frame";
    return intent.stage;
  }

  startVoice() { return this.#startCall("voice"); }
  startText() { return this.#startCall("text"); }

  async sendText(draft) {
    try { validateDraft(draft); } catch { return false; }
    return this.#startCall("send",draft);
  }

  async #startCall(action,draft) {
    const services = this.#services;
    const typed=action!=="voice", sending=action==="send", previous=this.#owner;
    // The keyboard gesture opens an empty, muted session. Send can only
    // use that ready session, never initiate a call or request a grant.
    if (this.#disposed || this.#voiceStart || this.#stopping ||
        !(typed ? services.confirmTextGesture : services.reserveLaunch) ||
        (sending ? !previous?.typed || !this.#interactive(previous) ||
          services.companion.state.session!=="app-ready" ||
          services.desktop.voiceState(previous.signal)!=="text" : !!previous) ||
        !services.waitForLaunch || !services.owns()) return false;
    const cancel = new AbortController();
    const login = services.connection.getConfirmedLoginSignal();
    const intent = this.#voiceStart = {
      cancel, signal: AbortSignal.any([cancel.signal, login, services.portal.lost, AbortSignal.timeout(120000)]),
    };
    const current = () => this.#voiceStart === intent && !intent.signal.aborted && !this.#disposed &&
      services.owns() && services.connection.getConfirmedLoginSignal() === login;
    intent.stage = "gesture";
    let started = false;
    const advance = async phase => {
      intent.stage = phase;
      if (!current()) throw Error("Call retired");
      const state = await this.availability();
      if (!current() || !state.visible || !state.revision) throw Error("Unavailable");
      const result = await this.#consume(state.revision, phase, phase==="text-submit"?draft:undefined, intent);
      if (!current() || !result.visible) throw Error("Launch changed");
      return result.status;
    };
    const retire = () => {
      if (this.#voiceStart === intent && !started && !previous) {
        this.#forgetRequest();
        this.#releasingTextSetup=action==="text";
        try {this.#retireOwner();}
        finally {this.#releasingTextSetup=false;}
      }
    };
    intent.signal.addEventListener("abort",retire,{once:true});
    try {
      if (!current() || !await (typed?services.confirmTextGesture(intent.signal):
          services.reserveLaunch(intent.signal)) || !current()) return false;
      if (sending) {
        if (previous!==this.#owner || !this.#interactive(previous)) return false;
        started=await advance("text-submit")==="handed-off" && this.#owner===previous;
        return started;
      }
      intent.stage = "release";
      if (!current() || !await read(intent.signal, () => services.waitForLaunch(intent.signal))) return false;
      const opening = await advance("launch");
      if (opening !== "onboarding" || !this.#owner?.binding) return false;
      const owner = this.#owner;
      owner.typed=typed;
      let observeUsage;
      if (services.authorizeUsage) {
        intent.stage="usage";
        observeUsage=await read(intent.signal,()=>services.authorizeUsage(owner,typed?"text":"voice"));
        if (!observeUsage || !current() || this.#owner!==owner) return false;
      }
      if (await advance("screen-permission") !== "pending") return false;
      intent.stage = "display";
      if (!await read(intent.signal,()=>services.companion.waitForSelection(owner.signal)) ||
          !current() || this.#owner !== owner) return false;
      intent.stage = "focus";
      if (!await services.waitForFocus(intent.signal) || this.#owner !== owner) return false;
      if (await advance("launch") !== "local" || this.#owner !== owner) return false;
      if (typed) {
        started=await advance("text-connect")==="text-ready" && this.#owner===owner;
      } else {
        if (await advance("mic-connect") !== "microphone-ready" || this.#owner !== owner) return false;
        started = await advance("microphone") === "microphone-started" && this.#owner === owner;
      }
      if (started) observeUsage?.();
      return started;
    } catch { return false; }
    finally {
      intent.signal.removeEventListener("abort",retire);
      if (this.#voiceStart === intent) {
        retire();
        this.#voiceStart = undefined;
      }
      cancel.abort();
      services.audit({phase:sending?"text-send":typed?"text-launch":"voice-launch",during:intent.stage,
        result:started?(sending?"submitted":typed?"ready":"listening"):"cancelled"});
    }
  }

  async checkLaunch(revision) {
    return this.#consume(revision, "launch");
  }

  // The renderer can request setup, never grant it. Its request needs
  // a fresh revision and the same native owner as the original open.
  async requestScreenPermission(revision) {
    return this.#consume(revision, "screen-permission");
  }

  #interactive(owner) {
    if (!owner?.binding || owner !== this.#owner || owner.signal.aborted || this.#stopping) return false;
    const { companion, desktop, fieldFocused, confirmGesture, dependency } = this.#services;
    return !!confirmGesture && fieldFocused?.() === true && dependency?.() === "available" &&
      companion.stage(owner.signal) === "composer" &&
      desktop.active && desktop.current(owner.login) === owner.binding;
  }

  #fieldReady(owner) {
    const { companion } = this.#services;
    return this.#interactive(owner) && companion.state.session === "app-ready";
  }

  startSyntheticVoice(revision) {
    return this.#consume(revision, "synthetic-voice");
  }

  chooseVoicePair(revision, step = "available") {
    if (step === "available") return this.#consume(revision, "choose-voice");
    if (step !== "started" || this.#request?.voiceStep !== step || !this.#request?.calculatorTicket)
      return this.#stale("continue-voice");
    return this.#consume(revision, "continue-voice");
  }

  startMicrophone(revision) {
    return this.#consume(revision, "microphone");
  }

  connectForMicrophone(revision) {
    return this.#consume(revision, "mic-connect");
  }

  async startManualVoice(revision, step) {
    // Compare the label that was clicked with the host-issued phase. A
    // delayed first click must never become an instruction to send clip 2.
    if (!["first", "second"].includes(step) || this.#request?.voiceStep !== step)
      return this.#stale("selected-voice");
    return this.#consume(revision, "selected-voice");
  }

  // No caller-supplied grant, session, coordinates, keys or text. Pin the
  // original attempt before any await, then recheck the host decision.
  async showGeneratedField() {
    const owner = this.#owner;
    if (this.#showing || !this.#fieldReady(owner)) return false;
    const ticket = this.#services.desktop.fieldIntent(owner.signal);
    if (!ticket) return false;
    this.#showing = ticket;
    try {
      const fresh = await this.availability();
      if (fresh.status !== "available" || this.#request?.revision !== fresh.revision ||
          !this.#fieldReady(owner) || this.#services.desktop.fieldIntent(owner.signal) !== ticket) return false;
      this.#request.fieldIntent = ticket;
      const result = await this.#consume(fresh.revision, "generated-field");
      return result.visible && result.status === "shown";
    } finally {
      if (this.#showing === ticket) this.#showing = undefined;
    }
  }

  hideGeneratedField() {
    this.#services.desktop?.hideGeneratedField?.();
  }

  async submit(revision, draft) {
    if (this.#services.confirmTextGesture) return this.#stale("submit");
    try { validateDraft(draft); }
    catch { return { visible: false, status: "invalid-draft" }; }
    return this.#consume(revision, "submit", draft);
  }

  editLocal(editId, draft) {
    const owner = this.#owner;
    if (!owner || owner.binding || editId !== owner.editId || this.view()?.stage !== "local") return false;
    return this.#services.desktop.editLocal(owner.signal, draft);
  }

  async #consume(revision, phase, draft, intent) {
    if (intent !== this.#voiceStart || intent?.signal.aborted) return this.#stale(phase);
    const request = this.#request;
    if (!request || !request.issued || revision !== request.revision) {
      return this.#stale(phase);
    }
    if (!this.#current(request)) {
      this.revoke();
      return this.#stale(phase);
    }
    // Consume before awaiting. A revision is a freshness check, never a grant.
    request.issued = false;
    if (phase === "screen-permission" && this.#services.confirmGesture) {
      const owner = this.#owner;
      if (!owner || !request.visible || owner.binding !== request.binding ||
          owner.client !== request.client || this.view()?.canRequest !== true) {
        return this.#stale(phase);
      }
      const scope = AbortSignal.any([owner.signal, request.cancel.signal]);
      let confirmed = !!intent;
      if (!confirmed) {
        try { confirmed = await this.#services.confirmGesture(scope); }
        catch { /* A failed or cancelled confirmation cannot open the portal. */ }
      }
      if (scope.aborted || !this.#current(request) || owner !== this.#owner) return this.#stale(phase);
      if (confirmed !== true) {
        this.#forgetRequest();
        return { visible: true, status: "cancelled" };
      }
    }
    return this.#check(request, phase, draft, intent);
  }

  #stale(phase = "launch") {
    this.#services.audit({ phase: "stale", during: phase });
    return { visible: false, status: "stale" };
  }

  #platformReady() {
    const { desktop, portal } = this.#services;
    return !!desktop && !!portal && !portal.lost.aborted && portal.blocker === null && desktop.primary();
  }

  #assignment(login) {
    if (this.#platformReady()) return this.#services.desktop.current(login);
  }

  view(forRenderer = false) {
    if (this.#stopping) return null;
    const owner = this.#owner;
    const { desktop, companion, connection, network, owns } = this.#services;
    if (!owner) {
      const offer = this.#request;
      if (offer?.issued && offer.visible && this.#platformReady() && this.#current(offer) &&
          this.#assignment(offer.login) === offer.binding && offer.binding?.client === offer.client &&
          network.isUnrestricted() === true &&
          samePrincipal(offer.principal, connection) && connection.getPendingAccountChange() == null &&
          connection.getConnectionState() === "connected") {
        const stage = offer.binding ? "launcher" : "setup-only";
        const missed = this.#noReply;
        if (forRenderer && missed && missed.login === offer.login && missed.evaluator === offer.evaluator &&
            samePrincipal(missed.principal, connection)) return {stage, noReply: missed.reason};
        const lastStatus = forRenderer && this.#services.lastStatus?.();
        return Number.isInteger(lastStatus) && lastStatus >= 400 && lastStatus <= 599
          ? {stage, lastStatus} : {stage};
      }
      return null;
    }
    if (!owns() || !this.#platformReady() || !this.#samePublication(owner) ||
        this.#assignment(owner.login) !== owner.binding ||
        owner.binding?.client !== owner.client || owner.signal.aborted ||
        connection.getConfirmedLoginSignal() !== owner.login || !samePrincipal(owner.principal, connection) ||
        connection.getConnectionState() !== "connected" || connection.getPendingAccountChange() != null ||
        network.isUnrestricted() !== true) {
      this.revoke();
      return null;
    }
    const stage = companion.stage(owner.signal);
    if (stage === "local") {
      const settings = desktop.localSettings(owner.signal);
      if (owner.binding || !settings || !companion.state.settingsReady) {
        this.revoke();
        return null;
      }
      return { stage, settingsReady: true, session: "closed", canRequest: false, editId: owner.editId,
        dependency: this.#services.dependency?.() ?? "missing-portal" };
    }
    if (stage === "closed" || (stage === "composer" && !desktop.active)) {
      this.revoke();
      return null;
    }
    const session = stage === "composer" ? companion.state.session : "closed";
    const voice = this.#interactive(owner) || (this.#services.voiceDesktop && session === "app-ready") ?
      desktop.voiceState(owner.signal) : undefined;
    let field;
    if (this.#fieldReady(owner)) field = desktop.fieldView(owner.signal);
    else this.hideGeneratedField();
    const presentation = session === "app-ready" && forRenderer ? desktop.readReply() :
      { reply: session === "app-ready" ? desktop.reply() : "" };
    const mabel = this.#services.mabelActive?.() && require("./mabel.cjs");
    return { stage, guestDesktop: this.#services.voiceDesktop === true, canRequest: stage === "onboarding" && desktop.canRequest, session,
      canChooseVoice: !!this.#services.selectPair && ((voice === "available" && session === "closed") ||
        (voice === "started" && session === "app-ready" && !!desktop.calculatorTicket(owner.signal))),
      canUseMicrophone: ((voice === "available" && session === "closed") ||
        (voice === "mic-ready" && session === "app-ready")) && desktop.canUseMicrophone(owner.signal),
      ...(field ? { field } : {}),
      ...(voice ? { voice } : {}),

      ...(voice === "result" && session === "app-ready" && forRenderer ?
        { product: desktop.calculatorProduct(owner.signal) } : {}),
      permission: stage === "onboarding" ? desktop.permissionState() : undefined,
      ...presentation,
      ...(mabel && mabel.enabled() ? {reply:mabel.caption(presentation.reply, true)} : {}) };
  }

  async #check(request, phase, draft, intent) {
    if (!this.#current(request)) return this.#stale(phase);
    const { connection, policy, network: applicationNetwork, evaluations, audit } = this.#services;
    const expires = performance.now() + deadlineMs;
    const signal = AbortSignal.any([request.cancel.signal, request.login, AbortSignal.timeout(deadlineMs)]);
    const current = () => !signal.aborted && performance.now() < expires && this.#current(request);
    const stale = () => {
      const retry = phase === "availability" && this.#services.nativeDesktop &&
        this.#current(request) && this.#services.desktop?.primary();
      if (this.#request === request) this.revoke();
      const result = this.#stale(phase);
      return retry ? { ...result, notice: "checking" } : result;
    };
    const connected = () => connection.getConnectionState() === "connected" &&
      connection.getPendingAccountChange() == null;
    const sameAccount = () => connected() && samePrincipal(request.principal, connection);
    if (phase !== "availability" && !sameAccount()) return stale();
    let network = "unknown", account = "unknown", evaluation = "unknown", eligibility = "unknown";
    let gateReads = 0;
    try {
      const allowed = await read(signal, () => policy.canUseWebRtc());
      if (typeof allowed === "boolean") network = allowed ? "unrestricted" : "not-unrestricted";
    } catch { /* Unknown policy cannot permit a gate read. */ }
    if (!current()) return stale();
    try {
      if (connected()) {
        // Keep only these three fields in memory for this one-use revision.
        // Refreshes can change object identity without changing the owner.
        if (phase === "availability") request.principal = principalSnapshot(connection);
        const principal = request.principal;
        if (!sameAccount()) return stale();
        const method = await read(signal, () => connection.getAuthMethod());
        if (!current() || !sameAccount()) return stale();
        if (method === null && principal == null) {
          const info = await read(signal, () => connection.getAccount());
          if (info?.account === null) account = "signed-out";
        } else if (method === "chatgpt" && principal != null) {
          account = "principal";
        }
        if (!current() || !sameAccount()) return stale();
        if (account !== "principal") {
          // The pinned selector short-circuits on null. Never use an anonymous
          // publication or query the async identity service while signed out.
          if (evaluations.getClientForPrincipal(null) === null) evaluation = "absent";
        } else if (network === "unrestricted" && applicationNetwork.isUnrestricted() === true) {
          const client = await read(signal, () => evaluations.getClient());
          const sameOwner = () => current() && sameAccount() &&
            applicationNetwork.isUnrestricted() === true;
          if (!sameOwner()) return stale();
          if (client === null) evaluation = "absent";
          else if (client && client === evaluations.getClientForPrincipal(principal)) {
            if (phase !== "availability" && request.evaluator !== client) return stale();
            const matches = () => {
              const context = client.getContext();
              return context?.values != null && context.user?.userID === principal.userId &&
                context.user.customIDs?.account_id === principal.accountId &&
                evaluations.getReadyClient() === client && sameOwner();
            };
            if (!matches()) return stale();
            gateReads++;
            const result = client.checkGate(gate);
            if (!matches()) return stale();
            request.evaluator = client;
            evaluation = "matched";
            if (result === true) eligibility = "eligible";
            else if (result === false) eligibility = "disabled";
          }
        }
      }
    } catch { /* A failed lookup or evaluation leaves the gate unknown. */ }
    if (!current()) return stale();
    // Each read starts unknown. Loading and false both revoke any prior owner.
    const checks = { account, evaluation, network, eligibility, gateReads };
    // The same independent checks apply to local and connected opens.
    const visible = eligibility === "eligible" && this.#platformReady();
    const binding = visible ? this.#assignment(request.login) : undefined;
    if (!visible || (this.#owner && (this.#owner.evaluator !== request.evaluator ||
        this.#owner.binding !== binding || this.#owner.client !== binding?.client))) this.#retireOwner();
    if (phase !== "availability" &&
        (visible !== request.visible || binding !== request.binding || binding?.client !== request.client)) return stale();
    request.client = binding?.client;
    request.binding = binding;
    request.visible = visible;
    if (phase === "availability") {
      request.voiceStep = visible && this.#interactive(this.#owner) ?
        this.#services.desktop.voiceState(this.#owner.signal) : undefined;
      if (request.voiceStep === "started" && this.#services.selectPair &&
          this.#services.companion.state.session === "app-ready")
        request.calculatorTicket = this.#services.desktop.calculatorTicket(this.#owner.signal);
      audit({ phase, ...checks, visible });
      // The native footer may explain a negative decision, but receives
      // neither an actionable revision nor any identity or evaluation data.
      if (!visible && this.#services.nativeDesktop && this.#services.desktop?.primary()) {
        const notice = account === "signed-out" ? "sign-in" :
          account !== "principal" ? "checking" :
          network === "not-unrestricted" ? "policy" :
          eligibility === "disabled" ? "account" :
          eligibility === "eligible" ? "desktop" : "checking";
        this.revoke();
        return { visible: false, status: "unavailable", notice };
      }
      if (account === "unknown" || evaluation === "unknown" || network === "unknown" ||
          (account === "principal" && eligibility === "unknown")) {
        this.revoke();
        return { visible: false, status: "unknown" };
      }
      request.issued = true;
      return { visible, status: visible ? (binding ? "available" : "setup-only") : "unavailable",
        revision: request.revision };
    }
    // Revalidation and open share the same synchronous turn. No decision is
    // retained in a revision, and no account values cross the host boundary.
    let result;
    try {
      result = await this.#handoff(request, checks, phase, draft, intent);
    } catch {
      // Retire this operation without relaying native errors or drafts.
      return stale();
    }
    // Only the first explicit open can acquire a binding in #handoff.
    // Compare with the exact result of that synchronous registration.
    if (!this.#current(request) || !sameAccount() ||
        (visible && (!this.#platformReady() || this.#assignment(request.login) !== request.binding ||
          request.client !== request.binding?.client || applicationNetwork.isUnrestricted() !== true))) return stale();
    this.#forgetRequest();
    audit({ phase, ...checks, visible, result, local: this.#services.companion.state });
    if (visible) return { visible: true, status: result };
    return { visible: false, status: "unavailable" };
  }

  async #handoff(request, checks, phase, draft, intent) {
    if (intent && (intent !== this.#voiceStart || intent.signal.aborted)) return "retired";
    // All checks come from this host read. The window can present only its
    // one-use revision. No native context exists on a blocked launch.
    const blocked = checks.account !== "principal" ? checks.account :
      checks.network !== "unrestricted" ? "network" :
      checks.evaluation !== "matched" ? "evaluation" :
      checks.eligibility !== "eligible" ? "eligibility" : null;
    if (blocked) return blocked;
    if (!request.visible || !this.#platformReady()) return "native-unavailable";
    if (!request.binding && (phase !== "launch" || !this.#services.openManaged)) return "native-unavailable";
    if (this.#owner && (this.#owner.login !== request.login || this.#owner.signal.aborted ||
        !samePrincipal(this.#owner.principal, this.#services.connection))) this.#retireOwner();
    if (phase==="text-connect" || phase==="text-submit") {
      const owner=this.#owner, {desktop,connection,network,companion}=this.#services;
      const current=()=>!!intent && this.#voiceStart===intent && !intent.signal.aborted &&
        this.#current(request) && owner?.typed && this.#interactive(owner) &&
        samePrincipal(request.principal,connection) && network.isUnrestricted()===true &&
        connection.getConnectionState()==="connected" && connection.getPendingAccountChange()==null;
      if (!current() || request.voiceStep!==desktop.voiceState(owner.signal)) return "unavailable";
      if (phase==="text-connect") return request.voiceStep==="available" &&
        await desktop.startText(owner.signal,current) && current()?"text-ready":"unavailable";
      if (request.voiceStep!=="text" || companion.state.session!=="app-ready") return "unavailable";
      return desktop.submit(owner.signal,draft);
    }
    if (["synthetic-voice", "selected-voice", "choose-voice", "continue-voice", "mic-connect", "microphone"].includes(phase)) {
      const owner = this.#owner;
      const { desktop, connection, confirmGesture, network } = this.#services;
      const current = () => this.#current(request) && this.#interactive(owner) && this.#platformReady() &&
        samePrincipal(request.principal, connection) && connection.getConnectionState() === "connected" &&
        connection.getPendingAccountChange() == null && network.isUnrestricted() === true;
      const step = request.voiceStep;
      if (!current() || desktop.voiceState(owner.signal) !== step ||
          (phase === "continue-voice" ? step !== "started" :
           phase === "microphone" ? step !== "mic-ready" :
           phase === "selected-voice" ? !["first", "second"].includes(step) : step !== "available"))
        return "unavailable";
      const scope = AbortSignal.any([owner.signal, request.cancel.signal, AbortSignal.timeout(deadlineMs)]);
      let active = !!intent && (phase === "mic-connect" || phase === "microphone");
      if (!active) {
        try { active = await read(scope, () => confirmGesture(scope)); } catch { /* refuse */ }
      }
      if (scope.aborted || active !== true || !current() || desktop.voiceState(owner.signal) !== step)
        return "cancelled";
      if (phase === "choose-voice" || phase === "continue-voice") {
        const continuing = phase === "continue-voice";
        const ticket = continuing ? request.calculatorTicket : undefined;
        const fresh = () => current() && desktop.voiceState(owner.signal) === step &&
          this.#services.companion.state.session === (continuing ? "app-ready" : "closed") &&
          (!continuing || (!!ticket && desktop.calculatorTicket(owner.signal) === ticket));
        if (!this.#services.selectPair || !fresh()) return "unavailable";
        const verify = async () => fresh() && (!continuing ||
          (await desktop.verifyCalculatorTicket(owner.signal, ticket) && fresh()));
        if (!await verify() || scope.aborted) return "cancelled";
        const choice = { current: fresh, verify, ticket, signal: request.cancel.signal };
        if (!await this.#services.selectPair(owner, choice)) return "cancelled";
        if (continuing) owner.cancelDeadline?.();
        return "pair-selected";
      }
      if (phase === "selected-voice") {
        // A revalidated second selection already proves Calculator opened.
        // Retire clip one's deadline before clip two enters "sending".
        if (step === "second") owner.cancelDeadline?.();
        if (await desktop.startManualVoice(owner.signal, step, current)) {
          this.#expectReply(owner, step);
          return "selected-clip-finished";
        }
      } else if (phase === "mic-connect") {
        if (!desktop.canUseMicrophone(owner.signal)) return "unavailable";
        if (await desktop.connectForMicrophone(owner.signal, current)) return "microphone-ready";
      } else if (phase === "microphone") {
        if (this.#services.companion.state.session !== "app-ready") return "unavailable";
        if (!desktop.canUseMicrophone(owner.signal)) return "unavailable";
        if (await desktop.startMicrophone(owner.signal, current, intent?.signal)) return "microphone-started";
      } else if (await desktop.startSyntheticVoice(owner.signal, current)) {
        this.#expectReply(owner, "voice");
        return "generated-voice-started";
      }
      if (this.#owner === owner) this.#retireOwner();
      return "unavailable";
    }
    if (phase === "generated-field") {
      const owner = this.#owner, ticket = request.fieldIntent;
      const { desktop, connection, confirmGesture } = this.#services;
      const valid = () => ticket && this.#showing === ticket && this.#current(request) &&
        this.#fieldReady(owner) && desktop.fieldIntent(owner.signal) === ticket &&
        samePrincipal(request.principal, connection) && connection.getConnectionState() === "connected" &&
        connection.getPendingAccountChange() == null && this.#services.network.isUnrestricted() === true;
      if (!valid()) return "cancelled";
      const scope = AbortSignal.any([owner.signal, request.cancel.signal, AbortSignal.timeout(deadlineMs)]);
      let active = false;
      try { active = await read(scope, () => confirmGesture(scope)); } catch { /* refuse */ }
      if (scope.aborted || active !== true || !valid()) return "cancelled";
      const shown = await desktop.showGeneratedField(owner.signal, ticket, () => {
        if (owner === this.#owner && !this.#stopping) this.revoke();
      });
      if (!shown || !this.#fieldReady(owner)) {
        if (owner === this.#owner) this.hideGeneratedField();
        return "cancelled";
      }
      return "shown";
    }
    if (phase === "submit") {
      if (!this.#owner) return "not-open";
      return this.#services.desktop.submit(this.#owner.signal, draft);
    }
    if (phase === "screen-permission") {
      if (!this.#owner) return "not-open";
      return this.#services.companion.requestScreenPermission(this.#owner.signal);
    }
    if (!this.#owner) {
      this.#noReply = undefined;
      const cancel = new AbortController();
      const expiry = AbortSignal.timeout(Math.min(2147483647, Math.max(0,
        Math.floor(request.principal.expiresAtMs - Date.now()))));
      const lifetime = AbortSignal.any([cancel.signal, request.login, this.#services.portal.lost, expiry]);
      if (lifetime.aborted) return "retired";
      if (!request.binding && this.#services.bindFresh) {
        try {
          // No RPC parameter can choose the owner, transport or operation.
          // A missing operation leaves the existing local editor available.
          const created = this.#services.bindFresh(request.login, request.principal, request.evaluator, lifetime);
          if (!this.#current(request) || !samePrincipal(request.principal, this.#services.connection) ||
              !this.#platformReady() || this.#services.network.isUnrestricted() !== true ||
              created !== this.#assignment(request.login)) throw Error("Window changed during registration");
          request.binding = created;
          request.client = created?.client;
        } catch (error) {
          cancel.abort();
          throw error;
        }
      }
      const signal = request.client ? AbortSignal.any([lifetime, request.client.revoked]) : lifetime;
      if (signal.aborted) { cancel.abort(); return "retired"; }
      this.#owner = { cancel, login: request.login, principal: request.principal, evaluator: request.evaluator,
        binding: request.binding, client: request.client, signal, editId: randomUUID() };
    }
    const owner = this.#owner;
    if (!this.#services.openManaged) return "native-unavailable";
    const opened = await this.#services.openManaged(owner.signal, owner.login, owner.binding);
    if (this.#owner !== owner || owner.signal.aborted) return "retired";
    if (!["local", "local-setup", "pending", "onboarding", "consent"].includes(opened)) this.#retireOwner();
    return opened;
  }
}

module.exports = { WindowPreflight, principalSnapshot, samePrincipal, watchTestReply };
