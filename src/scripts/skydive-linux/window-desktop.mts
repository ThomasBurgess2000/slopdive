// Main process only. The resolver is supplied by the native session binding,
// never by RPC, a profile file, an environment variable or a test signal.
import { desktopApplicationPlan, LinuxSessionOwner, passiveText, preparePeer } from "./connection/session.mts";
import { AttemptEvidence, validateDraft } from "./connection/outgoing.mts";
import type { Served, SignedInClient, SyntheticSurface } from "./connection/session.mts";
import type { LinuxCompanion, LocalDesktop } from "./local-companion.mts";
import { ManualTrial } from "./manual-trial.mts";
import type { Selection } from "./manual-trial.mts";
import { LiveVoice } from "./live-voice.mts";
import type { MicrophoneSource, OpenDesktop } from "./live-voice.mts";

type Desktop = ConstructorParameters<typeof LocalDesktop>[0];
type Actions = Parameters<Desktop["initialize"]>[1];
type Voice = {
  owner: AbortSignal;
  grant: AbortSignal;
  sessionOwner: LinuxSessionOwner;
  phase: "available" | "connecting" | "mic-ready" | "started" | "unavailable";
  trial?: ManualTrial;
  mic?: LiveVoice;
  text?: LiveVoice;
};

// Main-process selection only. No renderer is handed this object. A private
// launcher must own the current account client, clip selection and display.
const selections = new WeakMap<SignedInClient, (input: Selection, ticket?: object) => Promise<ManualTrial>>();
const usedIntents = new WeakSet<AbortSignal>();
export function selectCalculatorTrial(client: SignedInClient, input: Selection, ticket?: object) {
  const select = selections.get(client);
  if (!select || usedIntents.has(input.intent)) throw Error("No current trial owner");
  usedIntents.add(input.intent);
  return select(input, ticket).then(trial => Object.freeze({
    changed: () => trial.changed(), cancel: () => trial.cancel(),
  }));
}

type Field = {
  owner: AbortSignal;
  grant: AbortSignal;
  sessionOwner: LinuxSessionOwner;
  ticket: object;
  phase: "available" | "opening" | "active" | "withdrawing" | "failed";
  surface?: SyntheticSurface;
  preview?: string;
  reading?: boolean;
  nextRead?: number;
  withdrawOwner?: () => void;
};

// Only a trusted host holding the assigned client can retrieve the latest
// frozen snapshot. There is no renderer service, account lookup or log.
const attempts = new WeakMap<SignedInClient, AttemptEvidence>();
type Result = "observed" | "not-visible" | "failed" | "unverified" | "discarded";
type VerifyLabel = (stamp: string, text: string, signal: AbortSignal) => Promise<Result>;
type Observation = { source: "typed" | "voice" | "unattributed"; round: number;
  kind: "preview" | "content"; candidate: boolean; state: Result | "read" };
const presentations = new WeakMap<AttemptEvidence, Observation[]>();
export function latestAttempt(client: SignedInClient) {
  const proof = attempts.get(client);
  if (!proof) return;
  return Object.freeze({ ...proof.snapshot(), presentation: Object.freeze(
    (presentations.get(proof) ?? []).map(row => Object.freeze({ ...row }))) });
}

export interface NativeWindow {
  login: AbortSignal;
  client: SignedInClient;
  onboardingComplete(): boolean;
  desktopGrant(): AbortSignal | undefined;
  permissionState(): string;
  requestScreenPermission?(owner: AbortSignal): {
    shown: Promise<boolean>;
    finished: Promise<{status: "cancelled" | "unavailable" | "selected"}>;
  };
}

export class WindowDesktop {
  readonly #resolve?: (login: AbortSignal) => NativeWindow | undefined;
  readonly #primary: () => boolean;
  #binding?: NativeWindow;
  #client?: SignedInClient;
  #owner?: AbortSignal;
  #text = "";
  #served?: Served;
  #label?: { stamp: string; kind: "preview" | "content"; cancel: AbortController; read: boolean;
    observed?: { proof: AttemptEvidence; row: Observation } };
  readonly #verify?: VerifyLabel;
  readonly #foreground?: () => boolean;
  readonly #microphone?: MicrophoneSource;
  readonly #openDesktop?: OpenDesktop;
  #sequence = 0;
  #actions?: Actions;
  #grant?: AbortSignal;
  #field?: Field;
  #voice?: Voice;
  #local?: { owner: AbortSignal; login: AbortSignal; edit?: Actions["edit"];
    settings?: Readonly<{ media: typeof desktopApplicationPlan.media; portal: string }> };

  constructor(primary: () => boolean, resolve?: (login: AbortSignal) => NativeWindow | undefined,
              verify?: VerifyLabel, foreground?: () => boolean, microphone?: MicrophoneSource,
              openDesktop?: OpenDesktop) {
    this.#primary = primary;
    this.#resolve = resolve;
    this.#verify = verify;
    this.#foreground = foreground;
    this.#microphone = microphone;
    this.#openDesktop = openDesktop;
  }

  primary() {
    try { return this.#primary() === true; }
    catch { return false; }
  }

  // This resolves the optional authenticated operation, never a prerequisite
  // for opening the window's local composer.
  current(login: AbortSignal) {
    try {
      if (!this.#resolve || login.aborted || !this.primary()) return;
      const next = this.#resolve(login);
      if (next?.login !== login || !(next.client?.revoked instanceof AbortSignal) || next.client.revoked.aborted ||
          typeof next.client.exchange !== "function" || !next.client.channel ||
          !Number.isSafeInteger(next.client.startupMs) || next.client.startupMs <= 0 ||
          next.client.startupMs > 2147483647 || typeof next.onboardingComplete !== "function" ||
          typeof next.desktopGrant !== "function" || typeof next.permissionState !== "function") return;
      return next;
    } catch { return; }
  }

  bind(owner: AbortSignal, binding: NativeWindow) {
    if (owner.aborted || this.current(binding.login) !== binding) throw Error("Native owner unavailable");
    if (this.#owner === owner && this.#binding === binding) return;
    if (this.#owner && !this.#owner.aborted) throw Error("Window already bound");
    this.#binding = binding;
    this.#client = binding.client;
    attempts.delete(binding.client);
    this.#discardLabel();
    this.#served = undefined;
    this.#text = "";
    this.#owner = owner;
    owner.addEventListener("abort", () => {
      if (this.#owner !== owner) return;
      this.#discardLabel();
      this.#text = "";
      this.#served = undefined;
      this.#field = undefined;
      this.#voice = undefined;
      this.#actions = this.#binding = this.#client = this.#owner = this.#grant = undefined;
    }, { once: true });
  }

  // Both first Open and warm re-open enter here after host revalidation.
  // Keep the binding and local editor distinct. No missing-operation path
  // constructs a SignedInClient, calls preparePeer or requests permission.
  async openManaged(companion: LinuxCompanion, owner: AbortSignal, login: AbortSignal,
                    binding?: NativeWindow) {
    if (owner.aborted || login.aborted || !this.primary() || this.current(login) !== binding)
      return "retired";
    if (binding) {
      this.bind(owner, binding);
      return companion.open(owner, this);
    }
    if (this.#owner && !this.#owner.aborted) return "owned";
    if (this.#local && (this.#local.owner !== owner || this.#local.login !== login)) return "owned";
    const warm = this.#local;
    const local = this.#local ??= { owner, login };
    const live = () => this.#local === local && !owner.aborted && !login.aborted &&
      this.primary() && this.current(login) === undefined;
    const release = () => {
      owner.removeEventListener("abort", release);
      login.removeEventListener("abort", release);
      if (this.#local === local) this.#local = undefined;
      local.settings = local.edit = undefined;
    };
    if (!warm) {
      owner.addEventListener("abort", release, { once: true });
      login.addEventListener("abort", release, { once: true });
    }
    const result = await companion.open(owner, {
      createSetup: () => ({
        settingsReady: () => live() && !!local.settings,
        initialize: async (signal, actions) => {
          const report = await companion.desktopAccess();
          if (signal.aborted || !live() || report.blocker !== null) throw Error("Retired during initialization");
          local.settings = Object.freeze({ media: desktopApplicationPlan.media, portal: report.consent });
          local.edit = actions.edit;
        },
        clearPresentation: release,
        shutdown: async () => release(),
      }),
    });
    if (result !== "local" || !live()) {
      release();
      return "retired";
    }
    return "local-setup";
  }

  localSettings(owner: AbortSignal) {
    const local = this.#local;
    if (local?.owner === owner && !owner.aborted && !local.login.aborted && this.primary() &&
        this.current(local.login) === undefined) return local.settings;
  }

  editLocal(owner: AbortSignal, draft: string) {
    if (!this.localSettings(owner)) return false;
    if (draft !== "") {
      try { validateDraft(draft); } catch { return false; }
    }
    return this.#local?.edit?.(draft) ?? false;
  }

  #live() {
    const binding = this.#binding;
    if (binding && this.#owner && !this.#owner.aborted && binding.client === this.#client &&
        this.current(binding.login) === binding) return binding;
    return undefined;
  }

  onboardingComplete() { return this.#live()?.onboardingComplete() === true; }
  desktopGrant() {
    const grant = this.#live()?.desktopGrant();
    return grant instanceof AbortSignal && !grant.aborted ? grant : undefined;
  }

  permissionState() { return this.#live()?.permissionState() ?? "unavailable"; }
  get canRequest() {
    return !this.desktopGrant() && typeof this.#live()?.requestScreenPermission === "function";
  }
  requestScreenPermission(owner: AbortSignal) {
    const binding = this.#live();
    if (owner.aborted || !binding?.requestScreenPermission) throw Error("Permission service unavailable");
    return binding.requestScreenPermission(owner);
  }

  voiceState(owner: AbortSignal) {
    const voice = this.#voice;
    if (voice?.owner === owner && this.#owner === owner && !owner.aborted && this.active &&
        this.#grant === voice.grant && !voice.grant.aborted &&
        typeof voice.sessionOwner.startSyntheticVoice === "function") {
      if (voice.text) return voice.text.phase==="listening"?"text":
        voice.text.phase==="stopped"?"text-stopped":"text-starting";
      if (voice.mic?.phase === "requesting") return "requesting";
      if (voice.mic?.phase === "preparing") return "mic-preparing";
      if (voice.phase === "connecting") return voice.phase;
      if (voice.mic) return voice.mic.phase === "listening" ? "listening" : "mic-stopped";
      return voice.trial?.phase ?? voice.phase;
    }
  }

  generatedReplyVerified(owner: AbortSignal) {
    const voice = this.#voice;
    if (!voice || voice.owner !== owner || this.#owner !== owner || owner.aborted ||
        voice.grant.aborted || !this.active) return false;
    const round = voice.sessionOwner.evidence?.voiceChallenges.at(-1);
    return !!round && round.playbackEnded && round.candidateVisible && round.comparison === "match" &&
      !!voice.sessionOwner.calculatorTicket(voice.grant);
  }

  // The connection owns comparison and playback. The window owns the
  // exact label and its independent foreground observation. Neither alone
  // can supply this one-use local continuation.
  calculatorTicket(owner: AbortSignal) {
    const voice = this.#voice, label = this.#label, client = this.#client;
    if (!voice || voice.owner !== owner || this.voiceState(owner) !== "started" || voice.mic ||
        voice.trial || this.#field?.phase !== "available" ||
        this.#field.sessionOwner !== voice.sessionOwner || !this.#foreground?.() ||
        !client || !label?.observed || label.cancel.signal.aborted) return;
    const { proof, row } = label.observed;
    if (attempts.get(client) !== proof || !presentations.get(proof)?.includes(row) ||
        row.state !== "observed" || row.kind !== "content" || row.source !== "voice" || !row.candidate) return;
    const evidence = voice.sessionOwner.evidence, round = evidence?.voiceChallenges.at(-1);
    if (!evidence?.applicationReady || evidence.attempt !== proof.snapshot().attempt ||
        !round || round.round !== row.round || !round.candidateVisible || !round.playbackEnded ||
        round.comparison !== "match" || round.continued) return;
    return voice.sessionOwner.calculatorTicket(voice.grant);
  }

  async verifyCalculatorTicket(owner: AbortSignal, ticket: object) {
    const label = this.#label;
    if (!ticket || !label || !this.#verify || this.calculatorTicket(owner) !== ticket) return false;
    const result = await this.#verify(label.stamp, this.#text, label.cancel.signal);
    return result === "observed" && this.#label === label && this.calculatorTicket(owner) === ticket;
  }

  dismissTrial() { this.#voice?.trial?.cancel(); }

  calculatorProduct(owner: AbortSignal) {
    if (this.voiceState(owner) === "result") return this.#voice?.trial?.product;
  }


  interruptMicrophone() {
    this.#voice?.mic?.stop(true);
    this.#voice?.text?.stop(true);
  }

  // Text uses the same signed-in connection and authorized desktop as
  // voice. It has no reference to a microphone source or recorded media.
  async startText(owner: AbortSignal,current: () => boolean) {
    const actions=this.#actions, voice=this.#voice, open=this.#openDesktop;
    if (!actions || !open || !voice || voice.owner!==owner || voice.phase!=="available" ||
        voice.trial || voice.mic || voice.text || !current()) return false;
    const live=()=>this.#voice===voice && this.#actions===actions && this.active &&
      !owner.aborted && !voice.grant.aborted;
    voice.phase="connecting";
    try {
      await actions.connect();
      if (!current() || !await actions.waitForApplication() || !current() ||
          !live() || !voice.sessionOwner.evidence?.applicationReady) return false;
      const display=voice.text=new LiveVoice(owner,voice.grant,undefined,live);
      if (!await display.startText(voice.sessionOwner,open) || !live() || !current()) return false;
      voice.phase="started";
      return true;
    } finally {
      if (voice.phase!=="started") {
        voice.text?.stop(true);
        voice.phase="unavailable";
      }
    }
  }

  canUseMicrophone(owner: AbortSignal) {
    const voice = this.#voice;
    return typeof this.#openDesktop === "function" && this.#microphone?.available === true && typeof this.#microphone.request === "function" &&
      this.#foreground?.() === true && voice?.owner === owner && !voice.trial && !voice.mic &&
      typeof voice.sessionOwner.startMicrophone === "function" &&
      ((this.voiceState(owner) === "available" && !voice.sessionOwner.evidence) ||
       (this.voiceState(owner) === "mic-ready" && voice.sessionOwner.evidence?.applicationReady === true));
  }

  // Never carry a stale transient activation across connection startup.
  // The second focused click is exclusively for the browser permission.
  async connectForMicrophone(owner: AbortSignal, current: () => boolean) {
    const actions = this.#actions, voice = this.#voice;
    if (!actions || !voice || voice.phase !== "available" || !current() || !this.canUseMicrophone(owner))
      return false;
    voice.phase = "connecting";
    try {
      await actions.connect();
      if (!current() || !await actions.waitForApplication() || !current() ||
          voice !== this.#voice || owner.aborted || !this.active || !voice.sessionOwner.evidence?.applicationReady)
        return false;
      voice.phase = "mic-ready";
      return true;
    } finally {
      if (voice.phase === "connecting") voice.phase = "unavailable";
    }
  }

  // The normal browser capture owner must request and maintain permission
  // for this specific stream. Guest audio availability is not permission.
  async startMicrophone(owner: AbortSignal, current: () => boolean, launchSignal?: AbortSignal) {
    const actions = this.#actions, voice = this.#voice, source = this.#microphone;
    if (!voice || voice.phase !== "mic-ready" || !source || !this.#openDesktop || !actions || !current() ||
        !this.canUseMicrophone(owner)) return false;
    const live = () => this.#voice === voice && this.#actions === actions && this.active &&
      !owner.aborted && !voice.grant.aborted;
    const mic = voice.mic = new LiveVoice(owner, voice.grant, source, live);
    voice.phase = "connecting";
    try {
      if (!await mic.start(voice.sessionOwner, this.#openDesktop, launchSignal) || !live() || !current()) return false;
      voice.phase = "started";
      return true;
    } finally {
      if (voice.phase !== "started") {
        mic.stop(true);
        voice.phase = "unavailable";
      }
    }
  }

  async startManualVoice(owner: AbortSignal, step: "first" | "second", current: () => boolean) {
    const voice = this.#voice, trial = voice?.trial, actions = this.#actions;
    if (!voice || !trial || !actions || !current() || this.voiceState(owner) !== step) return false;
    const live = () => current() && this.#voice === voice && this.#actions === actions &&
      this.active && !owner.aborted && !voice.grant.aborted && voice.trial === trial;
    voice.phase = "connecting";
    try {
      // Only a new standalone trial may allocate a connection. A continued
      // trial must still have the original ready session, even on clip one.
      if (step === "first" && !trial.sameSession) await actions.connect();
      if (!live() || !await actions.waitForApplication() || !live()) return false;
      if (!await trial.play(step, live) || !live()) return false;
      voice.phase = "started";
      return true;
    } finally {
      if (voice.phase === "connecting") {
        voice.phase = "unavailable";
        trial.cancel();
      }
    }
  }

  // One explicit intent, no renderer-supplied audio, text or device.
  // The owner still checks the actual applied answer, claim and grant.
  async startSyntheticVoice(owner: AbortSignal, current: () => boolean) {
    const voice = this.#voice, actions = this.#actions;
    if (!voice || !actions || !current() || this.voiceState(owner) !== "available") return false;
    const live = () => current() && this.#voice === voice && actions === this.#actions &&
      this.voiceState(owner) === "connecting";
    voice.phase = "connecting";
    try {
      await actions.connect();
      if (!live() || !await actions.waitForApplication() || !live()) return false;
      const started = await voice.sessionOwner.startSyntheticVoice(voice.grant);
      if (started !== true || !live()) return false;
      voice.phase = "started";
      return true;
    } finally {
      if (voice.phase === "connecting") voice.phase = "unavailable";
    }
  }

  #currentField(owner: AbortSignal) {
    const field = this.#field;
    if (!this.#voice?.trial && !this.#voice?.mic && this.#voice?.phase !== "mic-ready" &&
        field && field.owner === owner && this.#owner === owner && !owner.aborted &&
        this.active && field.grant === this.#grant && !field.grant.aborted) return field;
  }

  // The ticket never leaves the host. A new reservation or interruption
  // must not inherit an earlier click that is still awaiting validation.
  fieldIntent(owner: AbortSignal) {
    const field = this.#currentField(owner);
    if (field?.phase === "available") return field.ticket;
  }

  fieldView(owner: AbortSignal) {
    const field = this.#currentField(owner);
    if (!field || field.phase === "failed" || field.phase === "withdrawing") return;
    if (field.phase === "active" && !field.reading && performance.now() >= (field.nextRead ?? 0))
      void this.#readStrip(field);
    return { phase: field.phase, preview: field.preview };
  }

  // An unresponsive child cannot leave an editor in the outgoing image.
  // Retire only this attempt's owner if an operation cannot be confirmed.
  async #bounded<T>(field: Field, operation: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([operation, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          if (this.#field === field) field.withdrawOwner?.();
          reject(Error("Generated field timed out"));
        }, 5000);
      })]);
    } finally { clearTimeout(timer); }
  }

  async #readStrip(field: Field) {
    const surface = field.surface;
    if (!surface || field.reading) return;
    field.reading = true;
    try {
      const bytes = await this.#bounded(field, surface.pixels());
      if (field !== this.#currentField(field.owner) || field.surface !== surface) return;
      if (!(bytes instanceof Uint8Array) || bytes.length !== 640 * 64) throw Error("Invalid strip");
      // Only the generated luma strip is allowed across this boundary.
      // No full-frame fallback, text, audio or interactive object.
      field.preview = btoa(String.fromCharCode(...bytes));
    } catch {
      if (field === this.#field && field.surface === surface) this.hideGeneratedField(true);
    } finally {
      field.reading = false;
      field.nextRead = performance.now() + 500;
    }
  }

  async showGeneratedField(owner: AbortSignal, ticket: object, withdrawOwner: () => void) {
    const field = this.#currentField(owner);
    if (!field || field.ticket !== ticket || field.phase !== "available") return false;
    field.withdrawOwner = withdrawOwner;
    field.phase = "opening";
    try {
      const handle = await this.#bounded(field, field.sessionOwner.openSyntheticSurface(field.grant));
      if (field !== this.#currentField(owner) || field.ticket !== ticket) {
        await this.#withdraw(field, handle, false);
        return false;
      }
      field.surface = handle;
      field.phase = "active";
      await this.#readStrip(field);
      return field === this.#currentField(owner) && field.surface === handle && !!field.preview;
    } catch {
      if (field === this.#field) field.phase = "failed";
      return false;
    }
  }

  hideGeneratedField(failed = false) {
    const field = this.#field;
    if (!field) return;
    field.ticket = {};
    field.preview = undefined;
    const handle = field.surface;
    field.surface = undefined;
    if (handle) void this.#withdraw(field, handle, failed);
    else if (field.phase === "opening") field.phase = "withdrawing";
  }

  async #withdraw(field: Field, handle: SyntheticSurface, failed: boolean) {
    field.phase = "withdrawing";
    let cleared = false;
    try { cleared = await this.#bounded(field, handle.interrupt()); } catch { /* Fail closed below. */ }
    if (field !== this.#field) return;
    if (cleared && !failed) {
      // A previous read may still resolve or time out after interruption.
      // Give a later Open its own cache, timer ownership and intent.
      const { owner, grant, sessionOwner } = field;
      this.#field = { owner, grant, sessionOwner, ticket: {}, phase: "available" };
    } else {
      field.phase = "failed";
      if (!cleared) field.withdrawOwner?.();
    }
    field.withdrawOwner = undefined;
  }

  createDesktop(): Desktop {
    const binding = this.#live(), owner = this.#owner, grant = this.desktopGrant();
    if (!binding || !owner || !grant || !this.onboardingComplete()) throw Error("Native desktop unavailable");
    const surface = this;
    let retired = false;
    const live = () => !retired && surface.#owner === owner && surface.#live() === binding &&
      !grant.aborted && surface.desktopGrant() === grant && surface.onboardingComplete();
    // The decoder owns the only write path. The renderer receives a copy of
    // the current plain string, never an operation ID, receipt or native handle.
    let pendingRead: Served | undefined;
    let kind: "preview" | "content" | undefined;
    const present = passiveText({
      set textContent(value: string) {
        if (live() && actions && surface.#actions === actions) {
          surface.#discardLabel();
          surface.#text = value ?? "";
          surface.#served = surface.#text ? pendingRead : undefined;
          if (surface.#text && kind) surface.#label = {
            stamp: crypto.randomUUID(), cancel: new AbortController(), kind, read: false,
          };
        }
      },
    });
    // Construct the real single-reservation owner only after live consent.
    // The native side also observes the window, grant and client lifetime.
    const client = binding.client;
    // Optional on a headless client, mandatory on this window's client.
    const windowClient: SignedInClient & { readonly desktopGrant: AbortSignal | undefined } = {
      channel: client.channel, startupMs: client.startupMs,
      // The reservation compares the exact chooser lifetime by identity.
      // Close removes access immediately, while the combined cancellation
      // signal can still allow an already-authorized close frame to drain.
      get desktopGrant() { return live() ? grant : undefined; },
      get microphoneGrant() { return live() ? surface.#voice?.mic?.permission : undefined; },
      revoked: AbortSignal.any([client.revoked, owner, grant]),
      exchange(offer, signal) {
        if (!live() || binding.client !== client || signal.aborted) throw Error("Window retired before exchange");
        return client.exchange(offer, signal);
      },
    };
    const sessionOwner: LinuxSessionOwner = new LinuxSessionOwner(windowClient, () => {
      if (!live() || !actions || surface.#actions !== actions) throw Error("Desktop retired");
      surface.hideGeneratedField();
      surface.#field = { owner, grant, sessionOwner, ticket: {}, phase: "available" };
      const proof = new AttemptEvidence(++surface.#sequence);
      surface.#discardLabel();
      presentations.set(proof, []);
      attempts.set(client, proof);
      surface.#text = "";
      surface.#served = undefined;
      return proof;
    });
    const prepare = preparePeer(sessionOwner, (event, served) => {
      if (event.kind === "clear" && surface.#voice?.sessionOwner === sessionOwner) {
        surface.dismissTrial();
        surface.hideGeneratedField();
        surface.interruptMicrophone();
      }
      // Only install a read marker if this presentation actually changed
      // the authorized surface. A discarded write must leave no marker.
      pendingRead = served;
      kind = event.kind === "preview" || event.kind === "content" ? event.kind : undefined;
      try { present(event); } finally { pendingRead = kind = undefined; }
    });
    let actions: Actions | undefined;
    const retire = () => {
      retired = true;
      if (selections.get(client) === choose) selections.delete(client);
      if (surface.#voice?.sessionOwner === sessionOwner) surface.#voice.mic?.stop();
      if (surface.#voice?.sessionOwner === sessionOwner) surface.#voice.trial?.cancel();
      if (surface.#voice?.sessionOwner === sessionOwner) surface.#voice = undefined;
      // The session's Stop/revoke path closes the native media source.
      // Discard the field immediately without delaying its close drain.
      if (surface.#field?.sessionOwner === sessionOwner) surface.#field = undefined;
      if (actions && surface.#actions === actions) {
        surface.#discardLabel();
        surface.#actions = surface.#grant = undefined;
        surface.#text = "";
        surface.#served = undefined;
      }
    };
    const choose = async (input: Selection, ticket?: object) => {
      const voice = surface.#voice, proof = ticket && attempts.get(client);
      const current = () => live() && surface.active && surface.#voice === voice &&
        surface.#foreground?.() === true && (!ticket || (!!proof && attempts.get(client) === proof &&
          sessionOwner.evidence?.applicationReady === true));
      if (!current() || !voice || voice.sessionOwner !== sessionOwner || voice.trial || voice.mic || !actions)
        throw Error("No authorized desktop");
      if (!ticket) {
        if (voice.phase !== "available" || surface.#field || sessionOwner.evidence)
          throw Error("Fresh authorized desktop required");
        return voice.trial = new ManualTrial(input, sessionOwner, grant, owner, current);
      }
      // The private chooser rechecks paint before reading the pair.
      // Bind synchronously to the same ticket before yielding control.
      if (surface.calculatorTicket(owner) !== ticket) throw Error("Voice round retired");
      const trial = voice.trial = new ManualTrial(input, sessionOwner, grant, owner, current, ticket);
      if (!await trial.continueFromVoice() || !current() || voice.trial !== trial) {
        trial.cancel();
        throw Error("Voice continuation retired");
      }
      // Retain the immutable measurements, never reuse the old answer.
      surface.#discardLabel();
      surface.#text = "";
      return trial;
    };
    return {
      settingsReady: () => !!actions && live(),
      clearPresentation: retire,
      async initialize(signal, next) {
        signal.throwIfAborted();
        if (!live()) throw Error("Native desktop retired");
        actions = surface.#actions = next;
        surface.#grant = grant;
        surface.#voice = { owner, grant, sessionOwner, phase: "available" };
        selections.set(client, choose);
        signal.addEventListener("abort", retire, { once: true });
      },
      async prepare(signal) {
        if (!live() || !actions) throw Error("Native preparation unavailable");
        return prepare(signal);
      },
      async shutdown() {
        retire();
        actions = undefined;
      },
    };
  }

  get active() {
    return !!this.#actions && !!this.#grant && this.#grant === this.desktopGrant() && this.onboardingComplete();
  }

  #discardLabel() {
    this.#label?.cancel.abort();
    this.#label = undefined;
    this.#served = undefined;
  }

  reply() { return this.active ? this.#text : ""; }

  // Only called when serving the originating renderer. Internal view
  // checks (including Stop) never produce a read or a paint observation.
  readReply() {
    const reply = this.reply();
    const label = this.#label, client = this.#client;
    if (!label || !reply || !client) return { reply };
    const result = { reply, labelStamp: label.stamp };
    const proof = attempts.get(client);
    if (!proof || label.read) return result;
    label.read = true;
    const served = this.#served;
    this.#served = undefined;
    const before = proof.snapshot();
    const confirmVisible = served?.();
    const after = proof.snapshot();
    const voice = after.voiceStarts > 0;
    const previous = (voice ? before.voiceChallenges : before.challenges).at(-1);
    const current = (voice ? after.voiceChallenges : after.challenges).at(-1);
    const row: Observation = { kind: label.kind, state: "read",
      source: !served ? "unattributed" : voice ? "voice" : "typed",
      round: served ? current?.round ?? 0 : 0,
      candidate: !!confirmVisible || (!!served && !previous?.candidateServed && !!current?.candidateServed) };
    const history = presentations.get(proof)!;
    // Preserve the latest evidence by kind and round. Frequent previews
    // must not displace the exact candidate with a different completion.
    const older = history.findIndex(r => r.source === row.source && r.round === row.round &&
      r.kind === row.kind && r.candidate === row.candidate);
    if (older !== -1) history.splice(older, 1);
    if (history.length >= 12) history.shift();
    history.push(row);
    if (!this.#verify) { row.state = "unverified"; return result; }
    const signal = label.cancel.signal;
    void this.#verify(label.stamp, reply, signal).then(state => {
      row.state = !signal.aborted && this.#label === label && this.active &&
        this.#client === client && attempts.get(client) === proof ? state : "discarded";
      if (confirmVisible && row.state === "observed" && row.source === "voice" &&
          row.kind === "content" && row.candidate && this.#foreground?.() === true) {
        confirmVisible();
        label.observed = { proof, row };
      }
    }).catch(() => { row.state = signal.aborted ? "discarded" : "failed"; });
    return result;
  }

  async submit(owner: AbortSignal, draft: string) {
    try { validateDraft(draft); }
    catch { return "invalid-draft"; }
    if (owner !== this.#owner || !this.active || !this.#actions) return "unavailable";
    if (this.#voice?.text) {
      if (this.voiceState(owner)!=="text" || this.#voice.phase!=="started") return "unavailable";
    } else {
      if (this.#voice?.trial || this.#voice?.mic || this.#voice?.phase === "mic-ready" || this.#voice?.phase === "connecting" ||
          this.#voice?.phase === "started") return "unavailable";
      if (this.#voice) this.#voice.phase = "unavailable";
    }
    this.#discardLabel();
    this.#text = "";
    this.#actions.edit(draft);
    const result = await this.#actions.submit();
    if (owner !== this.#owner || !this.active) return "retired";
    return result;
  }
}

// Exercised only by the offline verifier before any user action. No
// reservation, channel, synthetic message or native capability is supplied.
export async function verifyDisconnected() {
  let rejected = false;
  try { Reflect.construct(LinuxSessionOwner, []); }
  catch (error) { rejected = error instanceof Error && error.message === "Signed-in Skydive client unavailable"; }
  if (!rejected) throw Error("Session owner accepted a missing client");
  const surface = { textContent: "" };
  const prepare = preparePeer(undefined, passiveText(surface));
  try { await prepare(new AbortController().signal); }
  catch (error) {
    if (error instanceof Error && error.message === "Native Skydive session owner unavailable" &&
        surface.textContent === "") return;
  }
  throw Error("Unexpected native session preparation");
}
