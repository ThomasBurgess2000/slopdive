# Working on Slopdive

## First steps

1. Read README.md, docs/PORTING.md and the relevant section of docs/ARCHITECTURE.md. Inspect the working tree and preserve the user's edits. Use a topic branch for changes.
2. Start with `python3 -IB scripts/compatibility.py --json`. Check the actual distribution, architecture, desktop, session type, free space and download tools. A sandbox may hide the host display. Say which environment you checked.
3. Report the first incompatible capability with evidence. If the user requested a port, implement the relevant change and a focused regression test. Do not silently weaken a check to make an unsupported release appear compatible.

## Boundaries

- Work in this repository, a private test workspace or a dedicated Slopdive development slot. Never modify the system installation or use a regular Codex profile as staging. Never mutate, promote, restart or roll back a user's stable build. Never copy credentials or force account eligibility.
- Prefer the desktop's normal signed-in operation, permission prompts and supported Linux interfaces. Preserve principal matching, network policy, renderer sandbox, window ownership, grant revocation, explicit actions and Stop. Do not send speculative service requests or replay captured payloads.
- A successful package build is not consent for a live session. Obtain explicit permission before focusing the user's windows, moving their pointer, sending keys, sharing the screen, opening a mic, starting a real call or interrupting an existing session or guest. Keep automated input on a private display. Never fall back to the real desktop.
- For the optional managed VM, first verify the configured guest through `src/scripts/skydive-linux/guest-command.py`. Stop guest actions if the helper cannot verify the target. Never redirect a guest command to the host or use shared viewer shortcuts.
- No telemetry upload. Keep private paths, account details, tokens, real diagnostic errors, screenshots, personal recordings, machine identifiers, extracted app resources and third-party binaries out of Git and public reports. Only the exact synthetic assets pinned in `scripts/mabel-pack.py` are allowed under `assets/mabel`. Never copy a whole local voice folder. Inspect staged files and commit identity before committing. Only use synthetic test data.

## Implementation

- The main code is under `src/scripts/skydive-linux/`. Preserve the layout. The optional guest builder uses those exact relative paths. Edit the original TypeScript, JS, Python or native test sources, then regenerate the kit. Do not edit generated package files to defeat the integrity check.
- Keep support detection separate from package installation. Check whether a capability already works. Derive missing providers from the target distro's package metadata, and ask before package installation or system changes. Never mix distro libraries by default or disable the sandbox.
- Keep one base for developer and preview builds. Use scripts/upstream.json and scripts/upstream.py. Never substitute a system Codex or an unpinned release. Limit host changes to a verified version and unique integration sites. Confirm both modified archives. Cover changed or ambiguous inputs with rejection tests. Keep permission, account, usage and disconnect behavior aligned across voice and text.
- Preserve Linux-specific affordances, keyboard navigation, dark and light themes, clear mic state, and a working Stop control that stays clear of desktop panels.
- Use `src/scripts/skydive-linux/test-workspace.py run COMMAND ...` for disposable work. The directory is available as `SKYDIVE_TEST_DIR`. Store only intentional outputs outside it.

## Verify and contribute

- Run `pnpm run check` and `pnpm test` or their Python equivalents. See docs/DEVELOPMENT.md for media, Xvfb, loopback-only and reference-dependent checks. Report skipped checks and missing fixtures. Keep real user trials distinct from isolated evidence.
- A clean branch can build an installer using `pnpm run pack:preview`. For a release canary, integrate reviewed source on this project's main branch, rerun source checks there, then use `pnpm run prepare:canary --skydive`. Keep development slots separate from the original Condux project and user previews. Check the resolved root, selected commit, both archives, doctor and isolated smoke startup. Only a real user trial can qualify a release for promotion.
- Return a reviewable diff with reproduction details, environment summary, tests and limits. Follow CONTRIBUTING.md. Do not push, publish, add a remote, send files, or create a pull request without the user's authorization. Do not include private logs or user identifiers in patch metadata.
- Distinguish a local send, service receipt, visible reply, observed desktop effect, Stop and release of all grants. Report activation and whether an actual live test ran. Give one user-facing test step.
