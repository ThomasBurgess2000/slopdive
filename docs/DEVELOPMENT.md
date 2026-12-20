# Development and verification

## Source requirements

Use Git, Node.js 22.18 or later with TypeScript stripping, Python 3.12, and a recent pnpm. The core source tests use Node built-ins and system tools. No npm dependency installation is required. The project is marked private to disable accidental npm publication.

The command-line examples assume the repository root. The documentation under `src/scripts/skydive-linux/` also covers historical experiments with separate working directories and prerequisites. For active changes start here.

| Command | What it checks |
| --- | --- |
| `pnpm run compat` | Local desktop and package summary. No account access. |
| `pnpm run check` | Tracked files, syntax for Python and JSON, documentation references and common private-data patterns. Inspect the diff manually too. |
| `pnpm test` | JS and TypeScript tests, including isolated peer and portal fixtures, plus Python checks. Requires Python GI and Bubblewrap for the Linux fixtures. |
| `pnpm run test:media` | GTK, audio and video, private Xvfb input, and optional guest composition fixtures. Needs the [media dependencies](../packaging/README.md), Xvfb, xauth, xdotool, X11 utilities and QEMU for option checks. Private fixture checks report skips when inputs are absent. |
| `pnpm run test:session` | Local controller with only loopback visible. Use a disposable network namespace. |
| `pnpm run test:ui` | Electron composer on private Xvfb. Set `SKYDIVE_TEST_ELECTRON` to an absolute trusted Electron executable. Tested with Electron 42.1.0. Requires a working Chromium sandbox. |
| `python3 -IB src/scripts/skydive-linux/test-workspace.py windows` | Checks Mabel's launcher against synthetic applications on private Xvfb and Mutter workspaces. Requires GTK 3, gir1.2-wnck-3.0, Mutter with X11, wmctrl, xauth and dbus-run-session. |
| `pnpm run pack:preview` | Rebuild a checked user installer from the current clean commit. |

Without pnpm run `python3 -IB scripts/check-source.py`, `python3 -IB scripts/test.py` and `python3 -IB scripts/package.py` directly. Run the optional isolated session checks with `unshare --user --map-current-user --net -- node src/scripts/skydive-linux/session.test.mjs`. If the system does not permit this, use a suitable isolated test environment. Do not turn off security settings.

## Source builds

On a clean, reviewed main branch, run the checks above and then:

```sh
pnpm run prepare:canary --skydive
./dev status
./dev doctor
./dev smoke
```

Both builders use [the same download and verification code](../scripts/upstream.py) and [package pin](../scripts/upstream.json). Packaging the kit requires no desktop download. Preparing a new desktop requires curl, dpkg-deb and network access. A developer helper-only rebuild can reuse its verified matching shell.

To advance the pin, verify the official signed stable amd64 package index and record the exact version, size and SHA-256. Confirm the original Node, app and both archive hashes from those same verified bytes. Update integration checks and pin tests together. Test a fresh install without a system Codex and a second install alongside another version. Do not fall back to latest or a locally installed app.

The staging and profile root defaults to `~/.local/share/slopdive/dev`. To isolate an experiment use a new empty private `SKYDIVE_DEV_ROOT`. The developer launcher never needs another project's slots. The optional Ubuntu ICE fallback may download one hash-pinned package when the system plug-in is missing. See [native upgrades](../src/scripts/skydive-linux/NATIVE-UPGRADE.md).

`./dev test` opens the selected development candidate and can take focus. A real user must verify a live call before deciding on promotion. Installation and activation are separate. Do not use developer run or promotion actions as part of tests.

## Installer builds

Use `pnpm run pack:preview` from a clean Git commit, including on a topic branch. The builder creates a disposable source snapshot, stages the Linux helpers, installer and [pinned Mabel assets](../scripts/mabel-pack.py), writes a checksum list, and creates a versioned tarball and SHA-256 file under `dist/`. This does not run the desktop app. Never publish the assembled app directory.

To set up a persistent preview from a clean source checkout, run the following from its root. The kit lives in a versioned user directory. If that directory exists, use the existing launcher or review it before proceeding.

```sh
set -e
python3 -IB scripts/package.py
kit="slopdive-$(node -p 'require("./package.json").version')-$(git rev-parse --short=12 HEAD)"
(cd dist && sha256sum --check "$kit.tar.gz.sha256")
dest="$HOME/.local/share/slopdive/$kit"
mkdir -p "$(dirname "$dest")"
mkdir -m 700 "$dest"
tar -xzf "dist/$kit.tar.gz" --strip-components=1 -C "$dest"
cd "$dest"
./slopdive check
./slopdive prepare
./slopdive doctor
```

For optional spoken responses, run `./slopdive setup-voice` from the extracted kit. Use `./slopdive run` in that folder for the normal networked desktop. The optional `./slopdive smoke` is a separate offline test and exits automatically.

Inspect the output with `tar -tzf` and verify the checksum from within `dist/`. Test extraction into a new directory and follow the [preview guide](../packaging/README.md). A source commit or archive hash does not establish account eligibility or a working session.

## Fixtures and cleanup

Use `python3 -IB src/scripts/skydive-linux/test-workspace.py run COMMAND ...` to give a command a temporary directory. It sets TMPDIR and SKYDIVE_TEST_DIR. Temporary builds and generated assets are removed on success or failure. Keep reviewed outputs elsewhere.

Guest construction, real hardware, local reference analysis, signed-in tests and the optional Rust experiments require additional inputs. Read the relevant [architecture notes](ARCHITECTURE.md). The historical guest tools require a separately prepared sealed image set and `SKYDIVE_VM_ROOT` pointing to the private directory containing `persistent/`. Do not point these tools at another user's machine. No reference app, test VM or captured session is shipped.
