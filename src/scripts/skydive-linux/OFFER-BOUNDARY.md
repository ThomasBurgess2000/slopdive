# Who opens a Skydive session on build 41890?

The Mac Codex window opens a native application. Its local handoff
provides no active remote session or reusable authenticated offer
operation. In the matching Linux package the host provides account,
policy and feature services. The patched host supplies the
[fresh desktop constructor](connection/admission.mts) separately.
The fallback local editor cannot start a session.

## Reproduce the static check

Use the retained Mac member from Codex 26.1212.32238 build 41890,
`.vite/build/early-bootstrap-916-9df7c52764eb9540.js`, and a local
TypeScript compiler. The check was run with Node 22.22.1 and TypeScript
5.9.3. Supply the matching Mac bridge and Linux resources explicitly when
the installed package has moved on. Only the pinned builds are accepted.

```sh
node src/scripts/skydive-linux/verify-offer-boundary.mjs "$MAC_BOOTSTRAP_MEMBER" "$TYPESCRIPT_JS" "$MAC_BRIDGE" "$LINUX_RESOURCES"
```

The [checker](verify-offer-boundary.mjs) pins the Mac member to SHA-256
`d9ea4f52fc953072b8a5c9e23775fe3da48513d19aa33b2bef1522ee7a89feaf`.
It pins the Linux archives (default `/usr/lib/chatgpt/resources`)
and verifies each JavaScript member against its archive integrity entry.
It parses source without executing vendor code or reading profile data.
Replacing the Mac member with the Linux member must fail before analysis.

| Linux input | SHA-256 |
| --- | --- |
| app.asar | `e62e3ba46221831aede741a99d03a9b0ef33b688673f3244d7b9f6ff921a100f` |
| webview.asar | `326150c70041b600da85ab498a1da9eef7e52066f98d003b43a2eb3dd8c5225d` |
| .vite/build/early-bootstrap-916-4f4944c883d1272a.js | `d3ff51426f8aa4e410a840a2ce9b436bbc24827c92edaa0316ee59e471139f74` |
| .vite/build/app-server-host.js | `60679b2264959f276887339d7e41ebdc2f7df76d9573a44d726bec0246472ac0` |

## What the call sites establish

Offsets refer to the original early bootstrap members unless indicated.

* The per-window service objects at Mac 3887031 and Linux 3856889
  have the same 193 direct property assignments. The conditional spread
  at Mac 3889442 adds `nightlyCompanion`. The Linux controller is set
  to null at 3727995 and the Linux surface omits that target.
* The Mac target at 3472576 exposes launcher subscription, measurement,
  settings, open, stop and screen position. The managed launch at
  3754666 opens, reopens or spawns the native application. The successful
  process results carry a PID, settings and helper, with an optional
  independent bundle marker. Local socket handling at 3467566 handles
  launcher state and control. None of these objects provides an offer
  and response operation.
* The Linux principal selector at 889400 and WebRTC policy check at
  3017599 support launch checks. The published evaluation client
  supplies the feature decision. These operations grant no authority to
  exchange an offer or create a reservation.
* The Linux realtime extension at 1196745 uses `voiceSessionId`.
  The same method is referenced in `app-server-host.js` at 57327 and
  defined in `app-server-host-525-4e1bd219c5848b40.js` near 769408.
  The per-window `voiceBackendClient` is unset. The separate voice
  runtime calls `requestStart` at 3296192.
* The Linux HTTP service at 3853884 delegates to generic fetching
  at 664881. A parameterized fetch or app-server request does not
  specify a Skydive operation, how a product client authorizes it, or
  which application context to supply. Other nearby services cover
  client activity (1593701), network startup (3026577), page tasks
  (3855062) and sidebar prediction (3856332).

The fixed-term scan covers 312 Linux host scripts and 9,582 renderer
scripts. All four renderer members containing `offerSdp` or `answerSdp`
have voice or call context. The checker verifies the local object and
enclosing operation for each. The Linux main process calls `openManaged`
independently. Its private `attachOffer` receiver constructs the signalling
client and calls `attachSignedInClient` when given an authorized operation.
The producer is part of the patch described below. Static evidence is
limited to these packages and call sites. Other versions, dynamically
provided capabilities and unexamined native services remain unknown.

## What the published client can supply

The Mac controller receives the host's published evaluation service at
3753764 and 3754226. It uses a gate at 3458282. Its shortcut check at
3455815 compares the current publication with the previous decision.
Neither the controller nor the launch options query an engine configuration.
Settings requests go to the running child at 3455395.

In Linux the window's `statsig` service handles stable IDs (3494297).
`statsigEvaluations` at 3859193 is the separate published service created
at 3723671. The renderer serializes the current evaluation set at 4887697
in `785732.71676b84e6.js`. The main process selects a matching principal,
hydrates an offline client and disables background refresh at 889706.
The SDK reads gates, dynamic configurations, layers and parameter stores
from distinct tables in both supported publication formats. A known
configuration can be read if published for that user. The static package
cannot establish what any signed-in account received.

A lookup for another principal can clear the cached evaluator at 892485
without notifying subscribers. The Linux guard binds a revision, its
window operation and the resulting owner to the same evaluator instance.
Replacement makes the old action stale even if the login and account
fields match. The host stores no extra copy of the publication payload.

The eight direct application calls to `getDynamicConfig` in each main
bootstrap have matching selectors. The apparent model router at 301756
uses module 80096 in `early-bootstrap.js`. Its result at 229407 covers
automation, ephemeral generation and visualization, and ambient suggestions
and safety. The renderer draft's `modelSpeeds` at 5543809 is tied to
service tiers. Neither establishes the native app's engine assignment.
The native trace of a fresh unselected desktop resolves one local
candidate. Its local identifier does not identify a remote session.
This removes the need to obtain an extra engine or model choice from
the Codex publication. The remaining dependency is the fixed product
operation that this candidate represents. A gate, a list of unrelated
models or a renderer-supplied destination cannot substitute.

## Where the signed-in operation runs

The main process constructs `fetchWrapper` at 3811223, after the Linux
controller slot. It is available when the same owner publishes the
window services at 3848481. The ordinary authenticated response method
at 662050 serializes a structured body and preserves the expected
principal, redirect policy, cancellation and dispatch checks. Its result
at 677383 includes an effective signal and a separate workspace
authorization error. A caller must honor a workspace denial before
consuming a response. A compatible transport does not select an engine
or supply an approved product request. No generic request capability
is exposed to the renderer.

## Contract for a fresh desktop

The launcher passes a lazy reference to its own wrapper at the pinned
window publication site. No wrapper is passed to the diagnostic and
observer paths. The first explicit Open, after launch revalidation,
is the only point at which the preflight asks `WindowAccess.bindFresh`
to create an operation. A warm Open reuses its owner. Registering during
that synchronous Open leaves its own revision valid. Loss still cancels it.

The [fresh desktop constructor](connection/admission.mts) is exported by
`connection/session.mjs` as `createDesktopOffer`. The host creates it
without reading the lazy transport. The client checks its current owner
and the host's destination policy at exchange, submits a structured body
to the existing signed-in wrapper and checks ownership again in the
dispatch callback. The native computer profile stays fixed. The desktop
host retains its own runtime identity, authentication and policy handling.
A workspace refusal takes precedence over a nominal response.

The guest status channel reports lifecycle names, numeric HTTP status and
fixed validation categories in the user's private runtime directory.
After a failed Start, inspect the current launcher's milestones and the
[paired guest record](connection/README.md) before trying again. Never
interpret a bare 400 as a platform or account decision.
A dispatch callback alone
does not imply a response, successful admission or application readiness.

* The synchronous constructor receives a frozen object with
  `expectedPrincipal`, `revoked`, `assertCurrent` and a lazy
  `fetchWrapper` getter. It must do no I/O and must defer reading
  the getter. Return no operation when the approved path is unavailable.
* A complete [AuthenticatedOffer](connection/admission.mts) must use
  that exact revocation signal. Registration binds it to the current
  window, login, publication and owner. A second handoff cannot
  transfer it to a different window.
* The getter requires the same active grant, owner, wrapper and
  principal at use time. The fixed operation must recheck
  `assertCurrent` at dispatch, honor the exchange cancellation signal
  and keep the normal destination, redirect and network restrictions.
  It must pass through the whole host result, including the workspace
  decision. No service address or arbitrary request enters from IPC.
* Offline staging reports whether the export exists. It never calls the
  constructor. Export presence alone cannot prove admission or readiness.

## Ownership after handoff

An approved first-party integration must own the ordinary signed-in
Skydive request, product context and cancellation. It must supply a
revocable [AuthenticatedOffer and ApplicationPlan](connection/admission.mts)
or an equivalent complete [SignedInClient](connection/owner.mts).
The former takes the local offer, abort signal, prepared initial
messages and desktop context, then returns the actual response. Credential
handling stays with the original client. An eligibility result, voice
call or generic fetch cannot establish this contract.

With that capability, the main process can bind the resulting client
through [attachSignedInClient](launch-host.cjs) to the exact WebContents
and confirmed login. The existing owner checks and a fresh, revocable
desktop selection still apply. A separately authorized ordinary sign-in
on a sandbox-capable disposable desktop can test account publication,
visibility and the setup boundary first. Service admission, readiness,
receipt of generated media, replies and remote close each require
independent evidence from the supported session.
