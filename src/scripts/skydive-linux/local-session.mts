// Local lifecycle only. Callbacks carry no service data. A callback belongs to
// the exact start() that returned it, even when the controller is reused.
export type Signal =
  | { kind: 'transport-ready' }
  | { kind: 'app-ready' }
  | { kind: 'closed' }
  | { kind: 'failed' };

interface Controller {
  open(): Promise<unknown>;
  interruptOutput(reason: string): void;
  sampleActivePeer(): Promise<unknown>;
  stopCompanion(): Promise<void>;
  shutdown(): Promise<void>;
}

type Owner = { opened: Promise<unknown>; transport: boolean; app: boolean };

export class LocalSession {
  readonly #controller: Controller;
  #owner?: Owner;
  #draining?: Promise<void>;
  #shutdown?: Promise<void>;

  constructor(controller: Controller) {
    this.#controller = controller;
  }

  get state() {
    if (this.#draining) return 'closing';
    if (this.#shutdown) return 'disposed';
    if (!this.#owner) return 'closed';
    if (!this.#owner.transport) return 'starting';
    return this.#owner.app ? 'app-ready' : 'transport-ready';
  }

  async start() {
    if (this.#shutdown || this.#draining || this.#owner) throw new Error('Cannot start: ' + this.state);
    const owner = { opened: this.#controller.open(), transport: false, app: false };
    this.#owner = owner;
    try {
      await owner.opened;
    } catch (error) {
      if (this.#owner === owner) this.#owner = undefined;
      throw error;
    }
    if (this.#owner !== owner) throw new Error('Stopped during startup');
    return (event: Signal) => this.#receive(owner, event);
  }

  async #receive(owner: Owner, event: Signal) {
    if (owner !== this.#owner) return 'stale';
    switch (event.kind) {
      case 'transport-ready':
        if (owner.transport) return 'unchanged';
        owner.transport = true;
        break;
      case 'app-ready':
        if (owner.app) {
          await this.stop('duplicate-ready');
          throw new Error('Duplicate application readiness');
        }
        owner.app = true;
        break;
      case 'failed':
      case 'closed':
        await this.stop(event.kind);
        return event.kind;
      default:
        throw new TypeError('Unknown local signal');
    }
    return this.state;
  }

  async sample() {
    const owner = this.#owner;
    if (!owner?.app || !owner.transport) throw new Error('Session is not ready');
    const value = await this.#controller.sampleActivePeer();
    if (this.#owner !== owner) throw new Error('Stale sample');
    return value;
  }

  stop(reason = 'stop'): Promise<void> {
    const owner = this.#owner;
    if (!owner) return this.#draining ?? Promise.resolve();
    this.#owner = undefined; // revoke callbacks before the first asynchronous wait
    this.#controller.interruptOutput(reason);
    // start() owns the opening result. Revocation can reject a pending open
    // even when release succeeds. Only send stop to an opened peer. The
    // shutdown finalizer still waits for (and reports) controller cleanup.
    this.#draining = owner.opened.then(() => this.#controller.stopCompanion(), () => undefined)
      .finally(() => { this.#draining = undefined; });
    return this.#draining;
  }

  shutdown(reason: 'shutdown' | 'stop' = 'shutdown'): Promise<void> {
    return this.#shutdown ??= this.stop(reason).finally(() => this.#controller.shutdown());
  }
}
