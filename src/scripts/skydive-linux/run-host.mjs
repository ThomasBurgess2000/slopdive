#!/usr/bin/env node
import { access, cp, mkdir, mkdtemp, rm, copyFile, writeFile, readFile, realpath, stat, lstat, readdir } from "node:fs/promises";
import requireGuestFS, { constants, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { parseArgs, promisify } from "node:util";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile, spawn } from "node:child_process";
import assert from "node:assert/strict";
import { boundedDigest, installed, webview, hostHash, patchStagedHost,
  reserveBundleStage, retireBundleStage } from "./host-patch.mjs";
import { patchStagedRenderer, patchPreflightRenderer, linuxHash } from "./renderer-patch.mjs";
import { verifyHost } from "./verify-host.mjs";
import guest from "./disposable.cjs";
import chooserLink from "./guest-consent.cjs";

// Private 46.2 build with upstream dialog lifetime fixes. Never fall back to
// the installed backend for a chooser request. See build-portal.py.
const guestPortalHash = "430df04e35ac867db8d46db2fd85cd507b462ae212af3654bc275478bd65762a";
const portalHash = "9943e053c461b793ff5834281250143461f8f861b798f27a2b1c84e5ba17b23e";
// Reject mixed invocations before option parsing, readiness probes or
// archive access. Do not echo arbitrary additional arguments.
const onlineOptions = ["--guest-online", "--guest-persistent", "--guest-voice"];
if (process.argv.slice(2).some(arg => onlineOptions.includes(arg.split("=")[0])) &&
    (process.argv.length !== 3 || !onlineOptions.includes(process.argv[2]))) {
  throw Error("The online guest launcher must run alone");
}
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  "cancel-chooser": { type: "boolean", default: false },
  "portal-backend": { type: "string" },
  "virtual-desktop": { type: "boolean", default: false },
  preflight: { type: "boolean", default: false },
  "stage-only": { type: "boolean", default: false },
  "nice-plugin": { type: "string" },
  "stage-launcher": { type: "boolean", default: false },
  "sandboxed-launcher": { type: "boolean", default: false },
  "guest-console": { type: "boolean", default: false },
  "guest-online": { type: "boolean", default: false },
  "guest-persistent": { type: "boolean", default: false },
  "guest-voice": { type: "boolean", default: false },
  "sandbox-readiness": { type: "boolean", default: false },
  renderer: { type: "string" }, "quit-active": { type: "boolean", default: false },
  lifecycle: { type: "boolean", default: false },
  "local-media": { type: "string" },
  views: { type: "string" },
} });
const voiceGuest = values["guest-voice"];
const persistent = values["guest-persistent"] || voiceGuest;
const online = values["guest-online"] || persistent;
if (online) guest.requireOnlineGuest(import.meta.url, persistent);
const isolation = guest.isolationArgs(online);
const voiceArgs = voiceGuest ? guest.guestVoiceArgs(import.meta.url) : [];
if (values["sandbox-readiness"]) {
  assert.equal(process.argv.length, 3, "--sandbox-readiness runs alone");
  // Measure only. No desktop, app launch, account, writable host mount or
  // temporary archive. This uses exactly the desktop's outer namespaces.
  const source = fileURLToPath(new URL("./supervise.py", import.meta.url));
  const script = "/fixture/skydive-linux/supervise.py";
  const { stdout } = await promisify(execFile)("/usr/bin/bwrap", [
    ...isolation, "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--ro-bind", source, script, "--chdir", "/tmp",
    "/usr/bin/python3", "-IB", script, "readiness",
  ], { timeout: 12000, maxBuffer: 8192 });
  const facts = JSON.parse(stdout);
  const ready = ["user", "userPid", "userNetwork", "nested"].every(k => facts[k] === "ok") &&
    facts.parent.noNewPrivileges && !facts.parent.effectiveCaps;
  await new Promise(resolve => process.stdout.write(
    "CONDUX_SANDBOX_READINESS " + JSON.stringify({ ...facts, ready }) + "\n", resolve));
  process.exit(ready ? 0 : 78);
}
const lifecycle = values.lifecycle;
const localMedia = values["local-media"] !== undefined;
const cancelChooser = values["cancel-chooser"];
const sandboxedLauncher = values["sandboxed-launcher"];
const guestConsole = values["guest-console"] || online;
const virtualDesktop = values["virtual-desktop"] || cancelChooser || sandboxedLauncher || guestConsole;
if (values["guest-console"]) {
  assert.equal(process.argv.length, 3, "The offline console runs alone");
  assert.equal(import.meta.url, "file:///opt/check/src/scripts/skydive-linux/run-host.mjs");
  assert.equal(process.getuid(), 1000);
  const fixed = async (path, expected) => assert.equal((await readFile(path, "ascii")).trim(), expected);
  await fixed("/sys/block/vda/serial", "SKYDIVE_SCRATCH");
  for (const disk of ["vdb", "vdc"]) await fixed(`/sys/block/${disk}/ro`, "1");
  const boot = (await readFile("/proc/cmdline", "ascii")).trim().split(/\s+/);
  assert.ok(boot.includes("skydive_visible"));
  const revision = (await readFile("/opt/check/REVISION", "ascii")).trim();
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.ok(boot.includes("kit_revision=" + revision));
  const mounts = (await readFile("/proc/self/mountinfo", "ascii")).split("\n");
  for (const target of ["/usr/lib/chatgpt", "/opt/check"]) {
    assert.ok(mounts.some(line => line.split(" ")[4] === target &&
      line.split(" ")[5].split(",").includes("ro") && line.includes(" - iso9660 ")));
  }
  const devices = (await readFile("/proc/net/dev", "ascii")).trimEnd().split("\n").slice(2);
  assert.deepEqual(devices.map(line => line.split(":")[0].trim()), ["lo"]);
}
const browser = online ? await onlineBrowser() : undefined;
const backend = values["portal-backend"];
const privatePortal = backend !== undefined;
const launcherOnly = values["stage-launcher"];
const stageConsent = launcherOnly && privatePortal;
assert.ok(!cancelChooser || privatePortal, "Cancellation requires --portal-backend=PATH");
assert.ok(!privatePortal || (backend && (cancelChooser || sandboxedLauncher || launcherOnly) &&
  process.argv.some(arg => arg.startsWith("--portal-backend="))), "Unexpected portal mode or path");
const nicePlugin = values["nice-plugin"];
const argCount = process.argv.length - (nicePlugin ? 1 : 0);
assert.ok(!virtualDesktop || argCount === (privatePortal ? 4 : 3), "Private desktop checks run alone");
assert.ok(nicePlugin === undefined || (nicePlugin && (launcherOnly || virtualDesktop) &&
  process.argv.some(arg => arg.startsWith("--nice-plugin="))), "Use --nice-plugin=PATH with a launcher or virtual desktop");
assert.ok(!launcherOnly || argCount === (privatePortal ? 4 : 3), "--stage-launcher is a standalone offline build");
const launcher = launcherOnly || sandboxedLauncher || guestConsole;
const preflight = values.preflight || virtualDesktop || launcherOnly;
const stageOnly = values["stage-only"] || launcherOnly;
assert.ok(!stageOnly || preflight, "--stage-only needs --preflight");
assert.ok(!preflight || (values.renderer === undefined && !localMedia && !lifecycle && !values["quit-active"] && !values.views),
  "--preflight is independent of the peer and UI fixtures");
const fromRenderer = preflight || values.renderer !== undefined;
assert.ok(!localMedia || (fromRenderer && !lifecycle && !values["quit-active"]),
  "--local-media needs --renderer and uses its own explicit stop sequence");
assert.ok(!values.views || ((lifecycle || localMedia) && fromRenderer), "--views needs a visible renderer check");
const quitActive = values["quit-active"];
assert.ok(positionals.length <= (fromRenderer ? 0 : 1), "Unexpected archive arguments");
const input = positionals[0] ?? installed;
const dir = dirname(fileURLToPath(import.meta.url));
// A candidate contains a sealed, fixed backend. The live desktop must
// independently prove it owns the name. File presence never grants access.
const guestBackend = join(dir, "native", "xdg-desktop-portal-gnome");
const guestFiles = ["portal-request.py", "portal-consent.py", "guest-portal.py", "guest-portal-start.py", "guest-media.py"];
async function completeCandidate() {
  try {
    for (const name of guestFiles) if (!(await lstat(join(dir, name))).isFile()) return false;
    return (await lstat(guestBackend)).isFile() && await boundedDigest(guestBackend) === guestPortalHash;
  } catch { return false; }
}
const candidate = (persistent || (launcherOnly && !privatePortal)) && await completeCandidate();
let readiness = "missing-portal";
let mediaMounts = [];
async function digest(file) {
  if (online) return boundedDigest(file);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
const files = fromRenderer ? [installed, webview, ...(privatePortal ? [backend] : [])] : [input];
const before = await Promise.all(files.map(digest));
if (privatePortal) assert.equal(before[2], portalHash, "Unverified private GNOME backend");
if (preflight) assert.equal(before[0], hostHash, "Unsupported Linux account and policy services");
if (sandboxedLauncher || guestConsole) {
  assert.equal(await digest("/usr/lib/chatgpt/ChatGPT"),
    "a021c951fbd9fa31d439b4263b34ec1af85345b3dc07f77d3e04d3865c8f11b1", "Unsupported Electron executable");
}
if (fromRenderer) assert.equal(before[1], linuxHash, "Unsupported Linux renderer");
console.log("CONDUX_INPUT_HASHES", ...before);
let interrupted = false, sandbox;
function interrupt() {
  interrupted = true;
  sandbox?.kill("SIGKILL");
}
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, interrupt);
const root = await mkdtemp(launcherOnly ? "/tmp/condux-skydive-launcher-" : "/tmp/condux-skydive-host-");
let bundleRoot = root, guestState, voiceInputs;

try {
  console.log("CONDUX_STAGING", root);
  if (online) {
    guest.requireScratchRoot();
    if (persistent) guestState = guest.openGuestState(guest.guestHome);
    bundleRoot = persistent ? await reserveBundleStage(guest.persistentStage) : await mkdtemp(guest.scratchPrefix);
    await prepareOnlineBundles(bundleRoot);
  }
  const archive = join(bundleRoot, "app.asar");
  const staged = join(bundleRoot, "webview.asar");
  const fixture = join(root, "fixture");
  const home = join(root, "home");
  if (!virtualDesktop) await mkdir(join(home, "runtime"), { recursive: true, mode: 0o700 });
  await mkdir(fixture);
  await writeFile(join(root, "passwd"), `fixture:x:${process.getuid()}:${process.getgid()}:Fixture:/fixture-home:/bin/sh\n`);
  await writeFile(join(root, "group"), `fixture:x:${process.getgid()}:\n`);
  await writeFile(join(root, "hosts"), "127.0.0.1 localhost skydive-fixture\n" +
    (online ? "::1 localhost ip6-localhost ip6-loopback\n" : ""));
  if (online) await writeFile(join(root, "mimeapps.list"), guest.browserDefaults(browser.desktop),
    { mode: 0o600, flag: "wx" });
  const mounts = [];
  if (!online) {
    await copyFile(input, archive);
    if (preflight) assert.equal(await digest(archive), hostHash);
    const hostPatch = await patchStagedHost(archive, { preflight, launcher, observe: sandboxedLauncher });
    assert.deepEqual(hostPatch.patched.changedPaths, hostPatch.syntax.checkedPaths);
    if (fromRenderer) {
      await copyFile(webview, staged);
      assert.equal(await digest(staged), linuxHash);
      if (preflight) {
        const rendererPatch = await patchPreflightRenderer(staged, launcher);
        const hashes = await Promise.all([archive, staged].map(digest));
        assert.ok(hashes.every((hash, i) => hash !== before[i]));
        console.log("CONDUX_PREFLIGHT_STAGED", JSON.stringify({
          members: [...hostPatch.syntax.checkedPaths, ...rendererPatch.checkedPaths], hashes,
        }));
      } else await patchStagedRenderer(staged, values.renderer, lifecycle || localMedia, localMedia);
    }
  }
  if (fromRenderer) mounts.push("--ro-bind", staged, webview);
  const peerFiles = lifecycle ? ["lifecycle-peer.py"] :
    ["run", "fixture.py", "guard.py", "linux_adapter.py", "probe.py"];
  const hostFiles = preflight ? ["launch-host.cjs", "launch-preflight.cjs", "portal-adapter.cjs", "portal-watch.py"] :
    ["host-bind.cjs", "host-controller.cjs", ...peerFiles];
  const privateTrial = ["guard.py", "calculator-owner.cjs", "calculator-sandbox.py", "calculator-process.py",
    "calculator-surface.py", "trial-input.cjs", "browser-microphone.cjs"];
  if (launcher) hostFiles.push(...privateTrial);
  if (preflight) hostFiles.push("portal-permission.cjs", "window-consent.cjs", "guest-consent.cjs", "visible-label.cjs");
  if (preflight && !launcher) hostFiles.push("launch-diagnostic.cjs");
  if (virtualDesktop) hostFiles.push("virtual-desktop.py");
  if (cancelChooser) hostFiles.push("portal-request.py", "test-portal-cancel.cjs");
  if (stageConsent) hostFiles.push("virtual-desktop.py", "portal-request.py", "portal-consent.py");
  if (candidate) hostFiles.push(...guestFiles);
  for (const name of ["disposable.cjs", "supervise.py", ...hostFiles]) {
    const target = join(fixture, "skydive-linux", name);
    if (name === "launch-preflight.cjs") {
      const source = await readFile(join(dir, name), "utf8");
      const raw = 'require("./connection/outgoing.mts")';
      assert.equal(source.split(raw).length, 2);
      await writeFile(target, source.replace(raw, 'require("./connection/outgoing.mjs")'), { flag: "wx" });
    } else await cp(join(dir, name), target, { recursive: true });
  }
  if (cancelChooser) {
    // Stage only this public Node executable, never its parent directory.
    const node = join(fixture, "skydive-linux/node");
    await copyFile(process.execPath, node, constants.COPYFILE_EXCL);
    assert.equal(await digest(node), "243fd8938011479f41b3de101842150fa990f33fbbb3f7aabd330857f2d79e1d",
      "Unexpected Node 22.22.1 executable");
  }
  if (privatePortal || candidate) {
    const target = join(fixture, "skydive-linux/xdg-desktop-portal-gnome");
    await copyFile(candidate ? guestBackend : backend, target, constants.COPYFILE_EXCL);
    assert.equal(await digest(target), candidate ? guestPortalHash : portalHash, "Staged portal mismatch");
  }
  if (localMedia) {
    const output = join(values["local-media"], "local-output");
    const pin = JSON.parse(await readFile(join(output, "build.json"), "utf8"));
    assert.equal(await digest(join(dir, "native-playback.rs")), pin.playback);
    assert.equal(await digest(join(dir, "local-output.rs")), pin.adapter);
    const library = join(fixture, "skydive-linux/local-output.so");
    await copyFile(join(output, "local-output.so"), library);
    assert.equal(await digest(library), pin.elf);
    await copyFile(join(dir, "local-media.py"), join(fixture, "skydive-linux/local-media.py"));
    console.log("CONDUX_OUTPUT_HASH", pin.elf);
  }
  if (lifecycle || localMedia || preflight) {
    // Electron loads ordinary JS. Use the same TypeScript source as the
    // conformance tests, without generating files in the checkout.
    const { stripTypeScriptTypes } = await import("node:module");
    const modules = preflight ? ["local-session", "local-companion", "manual-trial", "live-voice", "window-desktop"] :
      ["local-session", "session-inputs"];
    for (const name of modules) {
      const source = await readFile(join(dir, name + ".mts"), "utf8");
      const js = stripTypeScriptTypes(source).replace(/(from "\.\/(?:connection\/)?[a-z-]+)\.mts"/g, '$1.mjs"');
      await writeFile(join(fixture, "skydive-linux", name + ".mjs"), js);
    }
  }
  if (preflight) {
    const { stageConnection } = await import("./connection/stage.mjs");
    const destination = join(fixture, "skydive-linux");
    await stageConnection(destination, { nicePlugin });
    // The generated-frame module is local to the media child. Its parent
    // directory is shared with standalone staging, never a renderer import.
    const surfaceSource = join(dir, "guest-surface.py");
    const surface = join(destination, "guest-surface.py");
    try { await copyFile(surfaceSource, surface, constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    assert.ok((await lstat(surface)).isFile());
    assert.equal(await digest(surface), await digest(surfaceSource), "Staged surface mismatch");
    const members = (await readdir(join(destination, "connection"))).sort();
    const hashes = Object.fromEntries(await Promise.all(members.map(async name =>
      [name, await digest(join(destination, "connection", name))])));
    console.log("CONDUX_STAGED_CONNECTION", JSON.stringify(hashes));
    if (stageOnly) {
      // Load the actual CommonJS-to-ESM boundary too. Syntax checks on the
      // archived bootstrap alone do not resolve the staged sibling modules.
      const { default: binding } = await import(join(destination, "launch-host.cjs"));
      assert.equal(typeof binding.publish, "function");
      if (launcherOnly) {
        const { default: capture } = await import(join(destination, "browser-microphone.cjs"));
        assert.equal(typeof capture.createBrowserCapture, "function");
        console.log("CONDUX_STAGED_CAPTURE_PROVIDER loaded");
      }
      const { default: preflight } = await import(join(destination, "launch-preflight.cjs"));
      assert.equal(typeof preflight.WindowPreflight.prototype.stop, "function");
      const session = await import(join(destination, "connection/session.mjs"));
      assert.equal(typeof session.LinuxSignallingClient, "function");
      // Inspect the trusted module only. A constructor is never invoked by
      // staging and a signalling consumer cannot substitute for a producer.
      assert.equal(typeof session.createDesktopOffer, "function", "Missing Skydive session constructor");
      console.log("CONDUX_STAGED_OFFER_FACTORY",
        typeof session.createDesktopOffer === "function" ? "exported" : "absent");
      console.log("CONDUX_STAGED_BINDING loaded");
    }
    if (launcher) {
      const manifest = { mode: voiceGuest ? "guest-voice" : persistent ? "guest-persistent" : online ? "guest-online" : "offline-launcher",
        version: "26.1212.32238", input: before,
        app: await digest(archive), webview: await digest(staged), connection: hashes };
      const hostModules = ["launch-host.cjs", "launch-preflight.cjs", "local-session.mjs",
        "local-companion.mjs", "window-desktop.mjs", "window-consent.cjs", "guest-consent.cjs",
        "guest-surface.py", "manual-trial.mjs", "live-voice.mjs", "visible-label.cjs", ...privateTrial];
      manifest.host = Object.fromEntries(await Promise.all(hostModules.map(async name =>
        [name, await digest(join(destination, name))])));
      await assert.rejects(stat(join(destination, "launch-diagnostic.cjs")), { code: "ENOENT" });
      if (stageConsent || candidate) {
        assert.ok(persistent || (stageOnly && !virtualDesktop));
        const provider = ["portal-consent.py", "portal-request.py", "window-consent.cjs",
          "xdg-desktop-portal-gnome", ...(candidate ? ["guest-media.py", "guest-portal.py", "guest-portal-start.py"] : [])];
        manifest.provider = Object.fromEntries(await Promise.all(provider.map(async name =>
          [name, await digest(join(destination, name))])));
      } else {
        await assert.rejects(stat(join(destination, "portal-request.py")), { code: "ENOENT" });
        await assert.rejects(stat(join(destination, "portal-consent.py")), { code: "ENOENT" });
      }
      if (persistent && candidate) readiness = await inspectGuest(destination);
      if (persistent) manifest.companionDependencies = readiness;
      if (launcherOnly) {
        const { verifyDisconnected } = await import(join(destination, "window-desktop.mjs"));
        await verifyDisconnected();
      }
      console.log(online ? "CONDUX_ONLINE_BUILD" : "CONDUX_OFFLINE_LAUNCHER", JSON.stringify(manifest));
    }
  }
  if (!lifecycle && !preflight) {
    await cp(join(dir, "../linux-computer-use"), join(fixture, "linux-computer-use"), { recursive: true });
  }
  if (stageOnly) {
    console.log("CONDUX_STAGE_ONLY no host launched");
  } else {
    await runIsolatedHost({ home, fixture, archive, mounts });
  }
} finally {
  try {
    await Promise.all([...new Set([root, bundleRoot])].map(async directory => {
      if (directory === guest.persistentStage) await retireBundleStage(directory);
      else await rm(directory, { force: true, recursive: true });
      await assert.rejects(lstat(directory), { code: "ENOENT" });
    }));
  } finally { voiceInputs?.close(); guestState?.close(); }
  assert.deepEqual(await Promise.all(files.map(digest)), before);
  console.log("CONDUX_STAGING_REMOVED", root, "inputs unchanged");
}
assert.ok(!interrupted, "Interrupted");

async function guestAlternatives() {
  const alternatives = [];
  for (const name of ["awk", ...(online ? ["x-www-browser", "gnome-www-browser"] : []),
    "libblas.so.3-x86_64-linux-gnu",
    "liblapack.so.3-x86_64-linux-gnu", "libopenblas.so.0-x86_64-linux-gnu"]) {
    const link = "/etc/alternatives/" + name;
    const target = await realpath(link).catch(() => null);
    if (target?.startsWith("/usr/")) alternatives.push("--symlink", target, link);
  }
  return alternatives;
}

async function runIsolatedHost({ home, fixture, archive, mounts }) {
  const alternatives = await guestAlternatives();
  assert.ok(!interrupted, "Interrupted during staging");
  const profile = virtualDesktop ? [
    "--tmpfs", "/fixture-home", "--perms", "0700", "--dir", "/fixture-home/runtime",
    "--setenv", "XDG_CURRENT_DESKTOP", "GNOME", "--setenv", "XDG_SESSION_TYPE", "wayland",
    "--setenv", "WAYLAND_DISPLAY", "wayland-0", "--setenv", "GDK_BACKEND", "wayland",
    "--setenv", "LIBGL_ALWAYS_SOFTWARE", "1", "--setenv", "LP_NUM_THREADS", "2",
    "--setenv", "GSK_RENDERER", "cairo", "--setenv", "GSETTINGS_BACKEND", "memory",
  ] : ["--bind", home, "/fixture-home"];
  // Only positively identified guests use their own visible output.
  // Share exactly three guest-owned sockets with this private namespace.
  // No guest device, system bus, entire home or other runtime is bound.
  if (guestConsole) {
    const bus = process.env.DBUS_SESSION_BUS_ADDRESS;
    assert.ok(/^unix:path=\/tmp\/dbus-[a-zA-Z0-9]+$/.test(bus ?? ""), "Unexpected guest session bus");
    const path = bus.slice("unix:path=".length);
    for (const [source, target] of [[path, path],
      ["/run/user/1000/wayland-0", "/fixture-home/runtime/wayland-0"],
      ["/run/user/1000/pipewire-0", "/fixture-home/runtime/pipewire-0"]]) {
      const socket = await stat(source);
      assert.ok(socket.isSocket() && socket.uid === process.getuid() && await realpath(source) === source);
      profile.push("--ro-bind", source, target);
    }
    profile.push("--setenv", "DBUS_SESSION_BUS_ADDRESS", bus);
  }
  if (online) {
    guest.requireOnlineGuest(import.meta.url, persistent);
    if (persistent) profile.push(...guestState.args);
    if (voiceGuest) profile.push(...voiceArgs);
    // The ISO stays noexec. Only the verified guest boot supplies this
    // private runtime, and only the nested child merges it into /usr.
    if (persistent && candidate && readiness === "available") {
      const layer = "/run/skydive-calculator";
      const state = await lstat(layer).catch(() => null);
      if (state?.isDirectory() && state.uid === 0 && !(state.mode & 0o022) && await realpath(layer) === layer)
        profile.push("--ro-bind", layer, "/fixture-calculator");
    }
    if (!voiceGuest && persistent && candidate && readiness === "available" && guestState.fds.length === 6) {
      const { guestMounts } = await import("./trial-input.cjs");
      voiceInputs = guestMounts(chooserLink.descriptor + 1);
      if (voiceInputs) profile.push(...voiceInputs.args);
    }
    // Share only this VM's network namespace, including its ordinary
    // loopback callback. No host resolver, browser, proxy or home.
    profile.push("--ro-bind", "/opt/check/REVISION", guest.onlineRevision,
      "--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf",
      "--ro-bind", "/etc/nsswitch.conf", "/etc/nsswitch.conf",
      "--ro-bind", "/etc/ssl/certs", "/etc/ssl/certs",
      "--ro-bind-try", "/etc/ssl/openssl.cnf", "/etc/ssl/openssl.cnf",
      "--ro-bind-try", "/etc/firefox-esr", "/etc/firefox-esr",
      "--ro-bind-try", "/etc/firefox", "/etc/firefox",
      "--ro-bind-try", "/etc/mime.types", "/etc/mime.types",
      ...(persistent ? [] : ["--perms", "0700", "--dir", "/fixture-home/config"]),
      // Don't bind over files in a writable, long-lived profile. GIO
      // verifies the effective scheme handlers before running the app.
      "--ro-bind", join(root, "mimeapps.list"),
      persistent ? "/etc/xdg/mimeapps.list" : "/fixture-home/config/mimeapps.list",
      "--setenv", "BROWSER", browser.binary);
  }
  const desktop = guestConsole ? [] : virtualDesktop ? [
    "/usr/bin/dbus-run-session", "--", "/usr/bin/python3", "-IB",
    "/fixture/skydive-linux/virtual-desktop.py",
    ...(cancelChooser ? ["--cancel-chooser"] : []),
  ] : [
    "/usr/bin/xvfb-run", "-a", "-e", "/fixture-home/xvfb.log", "-s", "-screen 0 1280x720x24 -extension GLX -nolisten tcp",
    "/usr/bin/dbus-run-session", "--",
    "/usr/bin/sh", "-ec", '/usr/bin/xdpyinfo >/dev/null || { echo "Private display unavailable (DISPLAY=$DISPLAY)"; exit 91; }; exec "$@"', "host",
  ];
  const relay = persistent && candidate ? ["--guest-chooser"] : [];
  const args = [
    ...isolation,
    ...alternatives,
    ...mediaMounts,
    "--ro-bind", join(root, "passwd"), "/etc/passwd", "--ro-bind", join(root, "group"), "/etc/group",
    "--ro-bind", join(root, "hosts"), "/etc/hosts",
    "--ro-bind", "/etc/fonts", "/etc/fonts", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
    "--proc", "/proc", "--dev", "/dev", "--perms", "1777", "--tmpfs", "/tmp", "--perms", "1777", "--dir", "/tmp/.X11-unix",
    ...profile, "--ro-bind", fixture, "/fixture",
    "--ro-bind", archive, installed, ...mounts, "--chdir", "/fixture-home",
    "--setenv", "CONDUX_FIXTURE_RENDERER", fromRenderer ? "1" : "0",
    "--setenv", "CONDUX_FIXTURE_QUIT", quitActive ? "1" : "0",
    "--setenv", "CONDUX_FIXTURE_LIFECYCLE", lifecycle ? "1" : "0",
    "--setenv", "CONDUX_FIXTURE_LOCAL_MEDIA", localMedia ? "1" : "0",
    "--setenv", "CONDUX_FIXTURE_SAVE_VIEWS", values.views ? "1" : "0",
    ...guest.homeEnvironment(),
    "/usr/bin/python3", "-B", "/fixture/skydive-linux/supervise.py", "sandbox",
    ...relay,
    ...(guestConsole ? [] : ["/usr/bin/timeout", "48s"]), ...desktop,
    "/usr/bin/python3", "-B", "/fixture/skydive-linux/supervise.py", "host",
    ...relay,
    "/usr/lib/chatgpt/ChatGPT", "--condux-skydive-fixture",
    ...(sandboxedLauncher || guestConsole ? [] : ["--no-sandbox"]), "--disable-gpu",
    ...(virtualDesktop ? ["--ozone-platform=wayland"] : []),
    ...(online ? [] : ["--disable-background-networking", "--disable-component-update"]), "--no-first-run",
    ...(persistent ? ["--disk-cache-dir=/fixture-home/cache/chromium"] : []),
    "--user-data-dir=/fixture-home/chromium",
  ];
  if (online) {
    await runOnlineConsole(args);
    return;
  }
  const running = promisify(execFile)("/usr/bin/bwrap", args,
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: guestConsole ? 0 : 57000, killSignal: "SIGKILL" });
  sandbox = running.child;
  function report(stdout, stderr) {
    if (virtualDesktop) {
      // Only allow diagnostic records out of the private session.
      for (const line of stdout.split(/\r?\n/)) {
        const tree = line.match(/^(CONDUX_(?:HOST|SANDBOX)_TREE) (.+)$/);
        if (tree) {
          const { role, event, monotonic_ms, drain_ms } = JSON.parse(tree[2]);
          console.log(tree[1], JSON.stringify({ role, event, monotonic_ms, drain_ms }));
        } else if (/^CONDUX_(DESKTOP_|PREFLIGHT)/.test(line)) console.log(line);
      }
    } else {
      process.stderr.write(stderr);
      process.stdout.write(stdout);
    }
  }
  const proc = await running.catch(async error => {
    if (virtualDesktop) {
      report(error.stdout ?? "", "");
      if (error.stderr?.includes("No permissions to create new namespace")) {
        process.stderr.write("Bubblewrap could not create private namespaces\n");
      }
      if (sandboxedLauncher) {
        const log = error.stderr ?? "";
        const reason = /No usable sandbox/i.test(log) ? "no usable application sandbox" :
          /Failed to move to new namespace/i.test(log) ? "application namespace unavailable" :
          /SUID sandbox helper/i.test(log) ? "setuid sandbox unavailable" :
          /zygote_host_impl_linux/i.test(log) ? "zygote initialization failed" : "startup incomplete";
        process.stderr.write("Sandboxed launcher: " + reason + "\n");
      }
      throw new Error("Private desktop failed: " + (error.signal ?? error.code));
    }
    process.stderr.write(error.stderr ?? "");
    process.stdout.write(error.stdout ?? "");
    process.stderr.write(await readFile(join(home, "xvfb.log"), "utf8").catch(() => ""));
    throw new Error("Isolated Codex failed: " + (error.signal ?? error.code));
  }).finally(() => { sandbox = undefined; });
  report(proc.stdout, proc.stderr);
  if (guestConsole) {
    // No renderer observer, driver, simulated actions or programmatic quit.
    for (const role of ["HOST", "SANDBOX"]) {
      const tree = proc.stdout.split(/\r?\n/).find(s => s.startsWith("CONDUX_" + role + "_TREE "));
      assert.equal(JSON.parse(tree.slice(tree.indexOf(" ") + 1)).event, "tree_empty");
    }
    console.log("CONDUX_GUEST_CLOSED");
    return;
  }
  const times = verifyHost(proc.stdout, {
    preflight, virtualDesktop, cancelChooser, sandboxedLauncher, privatePortal,
    fromRenderer, quitActive, lifecycle, localMedia,
  });
  console.log("CONDUX_QUIT_TIMINGS", JSON.stringify(times));
  if (values.views) {
    // The host can only write inside its disposable profile. Export the
    // verified panel crops, never a window or desktop screenshot.
    await mkdir(values.views, { mode: 0o700 });
    const count = proc.stdout.match(/^CONDUX_RENDERER_VIEW /gm).length;
    for (let i = 1; i <= count; i++) {
      const file = `view-${i}.png`;
      await copyFile(join(home, file), join(values.views, file), constants.COPYFILE_EXCL);
    }
  }
}

async function prepareOnlineBundles(directory) {
  if (interrupted) throw Error("Interrupted before bundle preparation");
  const code = await new Promise((resolve, reject) => {
    const child = sandbox = spawn(process.execPath, [join(dir, "host-patch.mjs")], {
      cwd: directory, stdio: ["ignore", "inherit", "inherit"],
      env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8",
        ...(persistent ? { HOME: guest.guestHome } : {}) },
    });
    child.once("error", () => reject(Error("Could not start guest bundle preparation")));
    child.once("close", status => resolve(status));
  }).finally(() => { sandbox = undefined; });
  if (code !== 0 || interrupted) throw Error("Guest bundle preparation failed");
  // The archive builder has exited. Only its two regular outputs cross
  // into the sandbox, with no access to their containing directory.
  assert.deepEqual((await readdir(directory)).sort(), ["app.asar", "webview.asar"]);
  for (const name of ["app.asar", "webview.asar"]) {
    const info = await lstat(join(directory, name));
    assert.ok(info.isFile() && info.nlink === 1 && info.uid === process.getuid());
  }
}

async function onlineBrowser() {
  for (const command of ["/usr/bin/xdg-open", "/usr/bin/gio"]) {
    await access(command, constants.X_OK);
  }
  for (const name of ["firefox-esr", "firefox"]) {
    const binary = "/usr/bin/" + name;
    const desktop = name + ".desktop";
    try {
      await access(binary, constants.X_OK);
      await access("/usr/share/applications/" + desktop, constants.R_OK);
      if ((await realpath(binary)).startsWith("/usr/")) return { binary, desktop };
    } catch { /* Only the guest's packaged Firefox candidates are eligible. */ }
  }
  throw Error("A native Firefox package and its desktop entry are required in the guest");
}

async function inspectMedia(directory, mounts) {
  const read = promisify(execFile);
  try {
    // Run the check in a fresh namespace without network or any app profile.
    const { stdout } = await read("/usr/bin/bwrap", [
      ...guest.isolationArgs(false), ...mounts, "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
      "--ro-bind", directory, "/candidate", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
      "--ro-bind", "/etc/fonts", "/etc/fonts", ...await guestAlternatives(),
      "--setenv", "GST_REGISTRY", "/dev/null", "--setenv", "GST_REGISTRY_FORK", "no",
      "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8",
      "--setenv", "OPENBLAS_NUM_THREADS", "1", "--setenv", "OMP_NUM_THREADS", "1",
      "/usr/bin/python3", "-IB", "/candidate/guest-media.py",
    // The VM can still be faulting the sealed codec and font files into
    // cache on its first voice boot. A slow check must not be mistaken for
    // missing packages. Keep the original deadline for a warm launch.
    ], { timeout: voiceGuest ? 60000 : 12000, maxBuffer: 4096 });
    return stdout.trim() === "dependencies-ready";
  } catch { return false; }
}

async function inspectGuest(directory) {
  guest.requireOnlineGuest(import.meta.url, true);
  const overlay = await guest.mediaOverlay();
  // Use exactly the same three read-only overlays for the sandbox probe
  // and the app. An unsupported mount must leave ordinary Codex usable.
  if (overlay.length && await inspectMedia(directory, overlay)) mediaMounts = overlay;
  else if (!await inspectMedia(directory, [])) return "missing-media";
  try {
    const { stdout } = await promisify(execFile)("/usr/bin/python3", [
      "-IB", join(dir, "guest-portal.py"), "--check",
    ], {
      cwd: "/opt/check", timeout: 6500, maxBuffer: 4096,
      env: Object.fromEntries(["DBUS_SESSION_BUS_ADDRESS", "HOME", "XDG_RUNTIME_DIR", "WAYLAND_DISPLAY"]
        .map(key => [key, process.env[key]])),
    });
    return stdout.trim() === "desktop-verified" ? "available" : "missing-portal";
  } catch { return "missing-portal"; }
}

async function runOnlineConsole(args) {
  // Never buffer or parse signed-in app, portal or browser output, even
  // on error. The in-guest supervisors still check descendant shutdown.
  if (interrupted) throw Error("Interrupted during online staging");
  console.log("CONDUX_GUEST_ONLINE_START");
  let control;
  const code = await new Promise((resolve, reject) => {
    const stdio = persistent ? ["ignore", "ignore", "ignore", ...guestState.fds] : "ignore";
    if (persistent && candidate && stdio.length === chooserLink.descriptor) stdio.push("pipe");
    if (voiceInputs) {
      assert.equal(stdio.length, 10);
      stdio.push(...voiceInputs.fds);
    }
    const child = sandbox = spawn("/usr/bin/bwrap", args, { stdio });
    const stream = child.stdio?.[chooserLink.descriptor];
    if (persistent && candidate && stream) {
      // Fixed, non-content milestones in private guest RAM. No account,
      // media, text, request data, URL or headers are ever written.
      const statusPath = "/run/user/1000/skydive-start-" + process.pid;
      let written = 0;
      control = chooserLink.serve(stream, readiness, () => guest.requireOnlineGuest(import.meta.url, true), state => {
        if (written >= 1024 * 1024) return;
        try {
          const fs = requireGuestFS;
          const file = fs.openSync(statusPath, fs.constants.O_WRONLY | fs.constants.O_CREAT |
            fs.constants.O_NOFOLLOW | fs.constants.O_APPEND | (written === 0 ? fs.constants.O_EXCL : 0), 0o600);
          try { written += fs.writeSync(file, state + "\n"); } finally { fs.closeSync(file); }
        } catch { written = 1024 * 1024; }
      });
    }
    child.once("error", () => reject(Error("Online guest launch failed")));
    child.once("close", status => resolve(status));
  }).finally(async () => {
    sandbox = undefined;
    if (control && !await control.stop()) throw Error("Guest portal did not close cleanly");
  });
  if (code === 78) throw Error("Guest browser or network prerequisite unavailable");
  if (code !== 0) throw Error("Online guest did not exit cleanly");
  console.log("CONDUX_GUEST_ONLINE_CLOSED");
}
