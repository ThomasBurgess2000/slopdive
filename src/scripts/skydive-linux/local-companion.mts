// Local ownership only. No wire messages, sign-in, synthetic signals or device
// access. Only a native implementation may supply consent and a peer.
import { LocalSession } from "./local-session.mts";
import { validateDraft } from "./connection/outgoing.mts";

type Peer = {
  controller: ConstructorParameters<typeof LocalSession>[0];
  listen(receive: Awaited<ReturnType<LocalSession["start"]>>, signal: AbortSignal): void;
  submit(draft: string, signal: AbortSignal): Promise<void>;
};
type Desktop = {
  settingsReady(): boolean;
  clearPresentation?(): void;
  initialize(signal: AbortSignal, actions: Pick<LocalDesktop, "prepare" | "connect" | "waitForApplication" | "edit" | "submit">): Promise<void>;
  prepare?(signal: AbortSignal): Promise<Peer>;
  shutdown(): Promise<void>;
};
type PermissionTicket = {
  shown: Promise<boolean>;
  finished: Promise<{ status: "cancelled" | "unavailable" | "selected" }>;
};
type Native = {
  readonly lost: AbortSignal;
  readonly blocker: string | null;
  discover(): Promise<{ blocker: string | null; consent: string }>;
  requestScreenPermission?(owner: AbortSignal): PermissionTicket;
  readonly provider?: DesktopProvider;
};
type DesktopProvider = {
  // The grant must cover the selected capture/input capabilities. Optional
  // voice needs its own permission. Nothing here prompts on a user's behalf.
  onboardingComplete(): boolean;
  desktopGrant(): AbortSignal | undefined;
  createDesktop(): Desktop;
  requestScreenPermission?(owner: AbortSignal): PermissionTicket;
};

// This is the native side of the boundary. No methods on this class are RPCs.
export class LocalDesktop {
  readonly #desktop: Desktop;
  readonly #lifetime = new AbortController();
  #initializing?: Promise<void>;
  #composer: "closed" | "pending" | "visible" = "closed";
  #draft = "";
  #preparing?: Promise<void>;
  #peer?: Peer;
  #session?: LocalSession;
  #ready?: { session: LocalSession; promise: Promise<boolean>; finish: (ready: boolean) => void };
  #starting?: Promise<void>;
  #submitting?: Promise<string>;
  #retiring?: Promise<void>;
  #closing?: Promise<void>;
  #lateFailure = false;

  constructor(desktop: Desktop) { this.#desktop = desktop; }

  get state() {
    return {
      settingsReady: !this.#closing && !this.#lifetime.signal.aborted && this.#desktop.settingsReady(),
      composer: this.#composer,
      preparation: this.#peer ? "prepared" : this.#preparing ? "pending" : "idle",
      session: this.#retiring ? "closing" : this.#session?.state ?? "closed",
    };
  }

  open() {
    const signal = this.#lifetime.signal;
    signal.throwIfAborted();
    if (this.#closing) throw Error("Desktop closing");
    if (this.#initializing) return this.#initializing;
    this.#composer = "pending";
    this.#initializing = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return this.#desktop.initialize(signal, {
        prepare: () => this.prepare(), connect: () => this.connect(),
        waitForApplication: () => this.waitForApplication(),
        edit: text => this.edit(text), submit: () => this.submit(),
      });
    }).then(() => {
      signal.throwIfAborted();
      this.#composer = "visible";
    }).catch(error => {
      this.#composer = "closed";
      throw error;
    });
    return this.#initializing;
  }

  edit(text: string) {
    if (this.#composer !== "visible" || typeof text !== "string" || this.#draft === text) return false;
    this.#draft = text;
    return true;
  }

  // Native preparation may precede submission or even initialization. A
  // second open must not consume, replace or duplicate outstanding work.
  prepare(): Promise<void> {
    const signal = this.#lifetime.signal;
    signal.throwIfAborted();
    if (this.#closing) throw Error("Desktop closing");
    if (this.#retiring) return this.#retiring.then(() => this.prepare());
    if (this.#preparing) return this.#preparing;
    if (this.#composer === "closed" || !this.#desktop.prepare) throw Error("Preparation unavailable");
    this.#preparing = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return this.#desktop.prepare!(signal);
    }).then(async peer => {
      if (signal.aborted) {
        try { await peer.controller.shutdown(); }
        catch { this.#lateFailure = true; }
        signal.throwIfAborted();
      }
      this.#peer = peer;
      this.#session = new LocalSession(peer.controller);
    }).catch(error => {
      this.#preparing = undefined;
      throw error;
    });
    return this.#preparing;
  }

  // A terminal callback retires only its own peer. Keep the composer and
  // draft alive, but require a new explicit attempt to claim a new peer.
  #retire(session: LocalSession) {
    if (this.#session !== session || this.#closing) return Promise.resolve();
    if (this.#retiring) return this.#retiring;
    if (this.#ready?.session === session) {
      this.#ready.finish(false);
      this.#ready = undefined;
    }
    this.#retiring = session.shutdown().then(() => {
      if (this.#session !== session) return;
      this.#session = this.#peer = undefined;
      this.#preparing = this.#starting = undefined;
    }, error => {
      // An unconfirmed release cannot be followed by a second reservation.
      this.#lateFailure = true;
      this.#lifetime.abort();
      throw error;
    }).finally(() => { this.#retiring = undefined; });
    return this.#retiring;
  }

  connect(): Promise<void> {
    const signal = this.#lifetime.signal;
    signal.throwIfAborted();
    if (this.#composer !== "visible") throw Error("Desktop not initialized");
    if (this.#retiring) return this.#retiring.then(() => this.connect());
    if (this.#starting) return this.#starting;
    const start = this.prepare().then(async () => {
      signal.throwIfAborted();
      const session = this.#session!;
      let finish!: (ready: boolean) => void;
      const promise = new Promise<boolean>(resolve => { finish = resolve; });
      this.#ready = { session, promise, finish };
      try {
        const receive = await session.start();
        signal.throwIfAborted();
        this.#peer!.listen(async event => {
          if (this.#session !== session || this.#retiring || this.#closing) return "stale";
          const result = receive(event);
          if (event.kind === "failed" || event.kind === "closed") {
            await Promise.all([result, this.#retire(session)]);
          }
          const accepted = await result;
          if (event.kind === "app-ready" && accepted === "app-ready") {
            // Let the native receiver commit the matched application event
            // after this listener returns. Its own claim check remains final.
            setTimeout(() => finish(this.#session === session && session.state === "app-ready" &&
              !signal.aborted && !this.#closing && !this.#retiring), 0);
          }
          return accepted;
        }, signal);
      } catch (error) {
        await this.#retire(session);
        throw error;
      }
    });
    this.#starting = start;
    void start.catch(() => {
      if (this.#starting === start) this.#starting = undefined;
    });
    return start;
  }

  // No draft mutation or implicit retry. Closing or replacing this exact
  // connection releases its waiter before another attempt can take over.
  async waitForApplication() {
    const ready = this.#ready;
    return !!ready && await ready.promise && this.#ready === ready &&
      ready.session.state === "app-ready" && !this.#lifetime.signal.aborted;
  }

  submit(): Promise<string> {
    if (this.#composer !== "visible" || this.#submitting) {
      return Promise.resolve("ignored");
    }
    const draft = this.#draft;
    try { validateDraft(draft); }
    catch { return Promise.resolve("invalid-draft"); }
    const signal = this.#lifetime.signal;
    this.#submitting = Promise.resolve().then(async () => {
      signal.throwIfAborted();
      if (this.#draft !== draft) return "pending";
      await this.connect();
      signal.throwIfAborted();
      // Keep the draft for an explicit retry. Local initialization, settings
      // and a connected transport alone cannot release it.
      if (this.#session?.state !== "app-ready" || this.#draft !== draft) return "pending";
      const session = this.#session;
      await this.#peer!.submit(draft, signal);
      signal.throwIfAborted();
      if (this.#closing || session !== this.#session || session.state !== "app-ready") return "retired";
      if (this.#draft === draft) this.#draft = "";
      return "handed-off";
    }).finally(() => { this.#submitting = undefined; });
    return this.#submitting;
  }

  stop() {
    return this.#close(true);
  }

  shutdown() {
    // Revocation preempts an explicit stop even when teardown is in flight.
    if (this.#closing) this.#lifetime.abort();
    return this.#close(false);
  }

  #close(explicit: boolean) {
    if (this.#closing) return this.#closing;
    this.#composer = "closed";
    this.#ready?.finish(false);
    this.#ready = undefined;
    this.#draft = "";
    let clearFailed = false;
    try { this.#desktop.clearPresentation?.(); }
    catch { clearFailed = true; this.#lifetime.abort(); }
    // LocalSession revokes callbacks synchronously. A still-authorized
    // explicit stop lets the adapter pause media and drain one close frame.
    const graceful = explicit && this.#session?.state === "app-ready" && !this.#lifetime.signal.aborted;
    if (!graceful) this.#lifetime.abort();
    // Pending submissions may themselves be waiting for lifetime abort.
    // End their wait as soon as the dedicated close path releases the peer.
    const stopped = this.#session?.shutdown(graceful ? "stop" : "shutdown")
      .finally(() => this.#lifetime.abort());
    this.#closing = Promise.allSettled([stopped, this.#initializing, this.#preparing, this.#starting, this.#submitting,
      this.#retiring])
      .then(async results => {
        await this.#desktop.shutdown();
        if (clearFailed) throw Error("Presentation cleanup failed");
        if (this.#lateFailure) throw Error("Late preparation cleanup failed");
        const stop = results[0];
        if (stop.status === "rejected") throw stop.reason;
      });
    return this.#closing;
  }
}

// A single desktop per host, bound to the requesting window and its grant.
// The installed package has no Linux consent provider. Absence is terminal
// for this request and never falls back to generic onboarding permissions.
export class LinuxCompanion {
  readonly #native?: Native;
  #active?: { owner: AbortSignal; grant?: AbortSignal; desktop: LocalDesktop; release: () => void;
    stopping?: Promise<void> };
  #draining?: Promise<void>;
  #failure?: Error;
  #closed = false;
  #openRequests = 0;
  #setup?: AbortSignal;
  #setupProvider?: DesktopProvider;
  #permission?: { cancel: AbortController; ticket: PermissionTicket };

  constructor(native?: Native) { this.#native = native; }

  async desktopAccess() {
    if (this.#closed || !this.#native || this.#native.lost.aborted) throw Error("Portal unavailable");
    const report = await this.#native.discover();
    if (this.#closed || this.#native.lost.aborted) throw Error("Portal retired");
    return report;
  }

  get state() {
    const local = this.#active?.desktop.state ??
      { settingsReady: false, composer: "closed", preparation: "idle", session: this.#draining ? "closing" : "closed" };
    return { openRequests: this.#openRequests, ...local };
  }

  // An explicit, separately revalidated host intent is required. Opening
  // or re-opening a companion never opens a system chooser by itself.
  requestScreenPermission(owner: AbortSignal) {
    const native = this.#native;
    const authority = this.#setupProvider ?? native;
    if (this.#closed || this.#active || this.#draining || this.#setup !== owner ||
        owner.aborted || !native || !authority?.requestScreenPermission || native.lost.aborted ||
        native.blocker !== null) return "unavailable";
    if (this.#permission) return "pending";
    const cancel = new AbortController();
    const lifetime = AbortSignal.any([owner, native.lost, cancel.signal]);
    try {
      const ticket = authority.requestScreenPermission(lifetime);
      this.#permission = { cancel, ticket };
      const settle = () => {
        if (this.#permission?.ticket === ticket) this.#permission = undefined;
      };
      ticket.finished.then(settle, settle);
      return "pending";
    } catch {
      cancel.abort();
      return "unavailable";
    }
  }

  async readyForLaunch() {
    await this.#draining;
    return !this.#closed && !this.#active && !this.#draining && !this.#permission;
  }

  async waitForSelection(owner: AbortSignal) {
    if (owner !== this.#setup || owner.aborted || this.#closed) return false;
    const ticket = this.#permission?.ticket;
    if (ticket && (await ticket.finished).status !== "selected") return false;
    return this.#setup === owner && !owner.aborted && this.#setupProvider?.onboardingComplete() === true;
  }

  async open(owner: AbortSignal, windowProvider?: DesktopProvider | { createSetup(): Desktop }) {
    this.#openRequests++;
    if (this.#closed || this.#draining || this.#active?.stopping || owner.aborted) return "retired";
    if (this.#active && this.#active.owner !== owner) return "owned";
    if (this.#setup && this.#setup !== owner && !this.#setup.aborted) return "owned";
    if (!this.#native) return "native-unavailable";
    if (this.#native.blocker === "discovering") {
      try { await this.desktopAccess(); } catch { return "portal-unavailable"; }
      if (this.#closed || this.#draining || this.#active?.stopping || owner.aborted) return "retired";
      if (this.#active && this.#active.owner !== owner) return "owned";
      if (this.#setup && this.#setup !== owner && !this.#setup.aborted) return "owned";
    }
    const { lost, blocker } = this.#native;
    if (lost.aborted || blocker !== null) {
      this.#active?.release();
      this.#permission?.cancel.abort();
      this.#setup = this.#setupProvider = undefined;
      return lost.aborted ? "portal-lost" : blocker;
    }
    if (this.#permission) return this.#setup === owner ? "pending" : "retired";
    const provider = windowProvider ?? this.#native.provider;
    // The local composer has no consent or session capability. Opening it
    // does not satisfy onboarding, and an existing grant cannot be reused.
    if (provider && "createSetup" in provider) {
      if (this.#active?.grant || this.#setup === owner) return "retired";
      return this.#present(owner, lost, undefined, () => provider.createSetup());
    }
    if (!provider?.onboardingComplete()) {
      this.#active?.release();
      this.#setup = owner;
      this.#setupProvider = provider;
      return "onboarding";
    }
    const grant = provider.desktopGrant();
    if (!grant || grant.aborted || (this.#active && this.#active.grant !== grant)) {
      this.#active?.release();
      this.#setup = owner;
      this.#setupProvider = provider;
      return "consent";
    }
    this.#setup = this.#setupProvider = undefined;
    return this.#present(owner, lost, grant, () => provider.createDesktop());
  }

  async #present(owner: AbortSignal, lost: AbortSignal, grant: AbortSignal | undefined,
                 create: () => Desktop) {
    if (this.#active && (this.#active.owner !== owner || this.#active.grant !== grant)) return "retired";
    if (!this.#active) {
      const native = create();
      if (!grant && native.prepare) throw Error("Local setup cannot prepare a session");
      const desktop = new LocalDesktop(native);
      const release = () => {
        if (this.#active?.desktop !== desktop) return;
        owner.removeEventListener("abort", release);
        grant?.removeEventListener("abort", release);
        lost.removeEventListener("abort", release);
        this.#active = undefined;
        this.#draining = desktop.shutdown().catch(() => {
          this.#closed = true;
          this.#failure = new Error("Local desktop shutdown failed");
        }).finally(() => { this.#draining = undefined; });
      };
      this.#active = { owner, grant, desktop, release };
      owner.addEventListener("abort", release, { once: true });
      grant?.addEventListener("abort", release, { once: true });
      lost.addEventListener("abort", release, { once: true });
      if (owner.aborted || grant?.aborted || lost.aborted) {
        release();
        return "retired";
      }
    }
    const active = this.#active;
    try {
      await active.desktop.open();
      return this.#active === active ? "local" : "retired";
    } catch {
      if (this.#active === active) active.release();
      return "unavailable";
    }
  }

  stage(owner: AbortSignal) {
    if (owner.aborted || this.#closed || this.#draining) return "closed";
    if (this.#setup === owner) return this.#permission ? "pending" : "onboarding";
    if (this.#active?.owner !== owner || this.#active.grant?.aborted) return "closed";
    if (this.#active.desktop.state.composer !== "visible") return "starting";
    return this.#active.grant ? "composer" : "local";
  }

  stop(owner: AbortSignal) {
    const active = this.#active;
    if (!active || active.owner !== owner) return Promise.resolve();
    if (active.stopping) return active.stopping;
    if (this.#closed || owner.aborted || !active.grant || active.grant.aborted || this.#native?.lost.aborted ||
        this.#native?.blocker !== null || active.desktop.state.session !== "app-ready") {
      active.release();
      return this.#draining ?? Promise.resolve();
    }
    // Keep the revocation listeners installed until local teardown completes.
    return active.stopping = active.desktop.stop().finally(() => {
      if (this.#active === active) active.release();
    });
  }

  async shutdown() {
    this.#closed = true;
    this.#active?.release();
    this.#setup = this.#setupProvider = undefined;
    const permission = this.#permission;
    permission?.cancel.abort();
    await Promise.all([this.#draining, permission?.ticket.finished]);
    if (this.#failure) throw this.#failure;
  }
}
