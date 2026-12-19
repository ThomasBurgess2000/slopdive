import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, mkdirSync, openSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import guest from "./disposable.cjs";

const cwd = fileURLToPath(new URL(".", import.meta.url));
const env = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" };
const revision = "a".repeat(40);
const boot = "skydive_visible skydive_online kit_revision=" + revision;
const mount = "36 32 254:32 /REVISION /run/condux-guest-revision ro,nosuid - iso9660 /dev/vdc ro";
const devices = "Inter-| Receive | Transmit\n face | bytes | bytes\n   lo: 0\n enp0s3: 0\n";
const route = "enp0s3\t00000000\t0202000A\t0003\t0\t0\t0\t00000000\t0\t0\t0\n";

test("only a unique visible online boot matching the sealed revision qualifies", () => {
  assert.equal(guest.onlineBoot("quiet " + boot, revision), true);
  for (const line of [boot.slice(16), boot.replace("skydive_online", "skydive_online=1"),
    boot + " skydive_online", boot + " kit_revision", boot + " skydive_visible=0",
    boot + " kit_revision=" + revision, boot.slice(0, -1), boot.replace("online", "offline")]) {
    assert.equal(guest.onlineBoot(line, revision), false);
  }
  assert.equal(guest.onlineBoot(boot, "b".repeat(40)), false);
  assert.equal(guest.onlineBoot(boot.toUpperCase(), revision.toUpperCase()), false);
  assert.equal(guest.sealedMount(mount, guest.onlineRevision), true);
  for (const line of [mount.replace("ro,", "rw,"), mount.replace("iso9660", "tmpfs"),
    mount.replace("revision", "revisions"), mount + "\n" + mount]) {
    assert.equal(guest.sealedMount(line, guest.onlineRevision), false);
  }
});

test("one guest NIC with a live default route and the original loopback are required", () => {
  assert.equal(guest.guestInterface(devices, route), "enp0s3");
  for (const dev of [devices + " eth0: 1\n", devices.replace("lo:", "lan:"),
    devices.replace("enp0s3", "lo"), devices.replace("enp0s3", "../bad"), ""]) {
    assert.equal(guest.guestInterface(dev, route), undefined);
  }
  for (const line of ["", route.replace("enp0s3", "eth1"), route.replace("0003", "0002"),
    route.replace("00000000", "FFFFFFFF"), route.replace("00000000\t0", "00FFFFFF\t0")]) {
    assert.equal(guest.guestInterface(devices, line), undefined);
  }
});

test("only the guest shares its VM's loopback, while PID, IPC, UTS and clean environment stay private", () => {
  const offline = guest.isolationArgs(false);
  assert.equal(offline[0], "--unshare-net");
  for (const value of [undefined, "true", 1]) assert.deepEqual(guest.isolationArgs(value), offline);
  const online = guest.isolationArgs(true);
  assert.deepEqual(online, offline.slice(1));
  for (const item of ["--unshare-pid", "--unshare-ipc", "--unshare-uts", "--clearenv", "--die-with-parent"]) {
    assert.ok(online.includes(item));
  }
  const runner = readFileSync(join(cwd, "run-host.mjs"), "utf8");
  assert.match(runner, /if \(online\) guest\.requireOnlineGuest\(import\.meta\.url, persistent\);\s*const isolation = guest\.isolationArgs\(online\)/);
  assert.match(runner, /const guestConsole = values\["guest-console"\] \|\| online;/);
  assert.match(runner, /sandboxedLauncher \|\| guestConsole \? \[\] : \["--no-sandbox"\]/);
  assert.match(runner, /if \(online\) \{\s*await runOnlineConsole\(args\);\s*return;/);
  assert.match(runner, /const stdio = persistent \? \["ignore", "ignore", "ignore", \.\.\.guestState\.fds\] : "ignore";/);
  assert.match(runner, /spawn\("\/usr\/bin\/bwrap", args, \{ stdio \}\)/);
});

test("the actual entry point rejects the checkout and any mixed invocation before staging", t => {
  assert.ok(!cwd.startsWith("/opt/check/"));
  const root = mkdtempSync("/tmp/skydive-cli-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, "rejection");
  const modes = ["--guest-online", "--guest-persistent"];
  for (const mode of modes) for (const extra of [[], ["--guest-console"], ["--sandbox-readiness"],
    ...modes.map(value => [value]), ["--cancel-chooser"], ["--stage-launcher"],
    ["--portal-backend=private-marker"], ["private-marker"]]) {
    // No IPC sockets or pipes required, including in a network-isolated test runner.
    const fd = openSync(output, "w", 0o600);
    let attempt;
    try {
      attempt = spawnSync(process.execPath, ["run-host.mjs", mode, ...extra],
        { cwd, env, stdio: ["ignore", fd, fd], timeout: 5000 });
    } finally { closeSync(fd); }
    assert.ifError(attempt.error);
    assert.equal(attempt.status, 1);
    const diagnostic = readFileSync(output, "utf8");
    assert.match(diagnostic, extra.length ? /must run alone/ : /dedicated networked guest/);
    assert.doesNotMatch(diagnostic, /private-marker|CONDUX_INPUT_HASHES|CONDUX_STAGING/);
  }
});

function python(source, extra = {}) {
  return execFileSync("/usr/bin/python3", ["-IB", "-c", source],
    { cwd, env: { ...env, ...extra }, stdio: ["ignore", "ignore", "inherit"], timeout: 5000 });
}

test("observer accepts only a verified online kit, chooser stays offline, no D-Bus call", () => {
  const facts = { devices: ["lo", "enp0s3"], mounts: [mount], observing: true, uid: 1000,
    revision, boot: boot.split(" ") };
  const denied = [{ observing: false }, { uid: 0 }, { devices: ["lo", "lo"] }, { devices: ["lo"] },
    { devices: ["lo", "enp0s3", "tap0"] }, { mounts: [] }, { mounts: [mount.replace("ro,", "rw,")] },
    { mounts: [mount, mount] }, { revision: null }, { revision: "b".repeat(40) },
    { boot: [...facts.boot, "skydive_visible=1"] }, { boot: [...facts.boot, "kit_revision"] },
    { boot: facts.boot.filter(w => w !== "skydive_online") }];
  const durable = { ...facts, boot: [...facts.boot, "skydive_persistent"] };
  denied.push({ boot: [...durable.boot, "skydive_persistent"] },
    { boot: [...facts.boot, "skydive_persistent=1"] }, { ...durable, observing: false });
  const checks = [facts, durable, { ...facts, devices: ["lo"], revision: null, observing: false, mounts: [] },
    ...denied.map(update => ({ ...facts, ...update }))];
  python([
    "import json, runpy",
    "watch = runpy.run_path('portal-watch.py')",
    "assert watch['private_address'].__kwdefaults__ == {'observing': False}",
    "facts = json.loads('" + JSON.stringify(checks) + "')",
    "assert [watch['observer_network'](**case) for case in facts] == [True] * 3 + [False] * (len(facts) - 3)",
  ].join("\n"));
});

test("both real GIO scheme lookups must select one URI-capable application with the right executable", t => {
  const home = mkdtempSync("/tmp/skydive-handlers-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const apps = join(home, "applications");
  mkdirSync(apps);
  const profile = { HOME: home, XDG_CONFIG_HOME: home, XDG_CONFIG_DIRS: home, XDG_CACHE_HOME: home,
    XDG_DATA_HOME: home, XDG_DATA_DIRS: home, XDG_CURRENT_DESKTOP: "GNOME", GSETTINGS_BACKEND: "memory" };
  // Inert desktop entries in a private XDG directory. Never launch anything.
  const check = expected => python([
    "import runpy, pathlib",
    "guard = runpy.run_path('supervise.py')",
    "assert guard['handlers_match'](pathlib.Path('/usr/bin/false')) is " + (expected ? "True" : "False"),
  ].join("\n"), profile);
  const mime = guest.browserDefaults("firefox-esr.desktop");
  assert.throws(() => guest.browserDefaults("other.desktop"));
  assert.ok(mime.includes("x-scheme-handler/https=firefox-esr.desktop;"));
  const defaults = mime.replaceAll("firefox-esr.desktop", "false.desktop");
  const set = (name, exec) => writeFileSync(join(apps, name + ".desktop"),
    "[Desktop Entry]\nName=Inert\nType=Application\nExec=" + exec +
    "\nMimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;\n");
  set("false", "/usr/bin/false %u");
  set("true", "/usr/bin/true %u");
  writeFileSync(join(home, "mimeapps.list"), defaults);
  check(true);
  writeFileSync(join(home, "mimeapps.list"), defaults.replace("https=false", "https=true"));
  check(false);
  writeFileSync(join(home, "mimeapps.list"), defaults);
  for (const exec of ["/usr/bin/true %u", "/usr/bin/false %f"]) {
    set("false", exec);
    check(false);
  }
});

test("resolver checks are local and reject missing and unspecified addresses", () => {
  python([
    "import runpy",
    "check = runpy.run_path('supervise.py')['resolver_configured']",
    "assert check('nameserver 192.0.2.1') and check('nameserver 2001:db8::1')",
    "assert not any(map(check, ['', 'nameserver 0.0.0.0', 'nameserver ::', '# nameserver 192.0.2.1', 'nameserver invalid']))",
  ].join("\n"));
});
