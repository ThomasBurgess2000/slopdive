import type { Signal } from './local-session.mjs';

// The disposable host is the sole producer. Keep each callback probe
// exhaustive without accepting data from a renderer, child or service.
export const signals = Object.freeze({
  'transport-ready': Object.freeze({ kind: 'transport-ready' }),
  'app-ready': Object.freeze({ kind: 'app-ready' }),
  failed: Object.freeze({ kind: 'failed' }),
  closed: Object.freeze({ kind: 'closed' }),
} satisfies { [K in Signal['kind']]: Extract<Signal, { kind: K }> });
