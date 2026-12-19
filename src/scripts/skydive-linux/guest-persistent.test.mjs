// No application, accounts, display, clipboard, browser or VM. The optional
// --namespace pass uses two independent network-isolated Bubblewrap runs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fstatSync, mkdtempSync, mkdirSync, chmodSync, symlinkSync, writeFileSync,
  readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import guest from "./disposable.cjs";
import { reserveBundleStage, retireBundleStage } from "./host-patch.mjs";

const names = ["codex", "chromium", "config", "data", "state", ".mozilla"];
function artificialHome(t) {
  const home = mkdtempSync("/tmp/skydive-restart-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("online modes cannot exchange boot markers, serials or disc revisions", () => {
  const rev = "f".repeat(40);
  const online = "skydive_visible skydive_online kit_revision=" + rev;
  const persistent = online + " skydive_persistent";
  assert.equal(guest.onlineBoot(persistent, rev, true), true);
  assert.equal(guest.onlineBoot(persistent, rev, false), false);
  assert.equal(guest.onlineBoot(online, rev, true), false);
  for (const boot of [persistent + "=1", persistent + " skydive_persistent", persistent.slice(16),
    persistent.replace("skydive_online", ""), persistent.replace(rev, "a".repeat(40))]) {
    assert.equal(guest.onlineBoot(boot, rev, true), false);
  }
  for (const serial of ["SKYDIVE_SCRATCH", "SKYDIVE_ONLINE", "SKYDIVE_PERSISTENT", ""]) {
    assert.equal(guest.rootSerial(serial, true), serial === "SKYDIVE_PERSISTENT");
    assert.equal(guest.rootSerial(serial, false), ["SKYDIVE_SCRATCH", "SKYDIVE_ONLINE"].includes(serial));
  }
});

test("persistent storage requires the same ext4 root and exactly the expected profile mounts", () => {
  const root = "121 1 254:0 / / rw,relatime - ext4 /dev/vda rw";
  const path = "/home/trial/.skydive-codex";
  assert.equal(guest.persistentRoot(root, "254:0"), true);
  assert.equal(guest.persistentRoot(root, "254:1"), false);
  for (const dest of ["/home", "/home/trial", path, path + "/chromium", path + "/codex/nested"]) {
    assert.equal(guest.persistentRoot(root + "\n122 121 254:0 /other " + dest + " rw - ext4 /dev/vda rw", "254:0"), false);
  }
  const lines = names.map((name, i) => (200+i) + " 121 254:0 " + path + "/" + name +
    " /fixture-home/" + name + " rw,nosuid - ext4 /dev/vda rw");
  const valid = lines.join("\n");
  assert.equal(guest.profileMounts(valid), true);
  for (const invalid of [valid.replace("254:0", "254:1"), valid.replace("ext4", "tmpfs"),
    valid.replace("rw,", "ro,"), valid.replace(path, "/other"), lines.slice(1).join("\n"),
    valid + "\n" + lines[0]]) assert.equal(guest.profileMounts(invalid), false);
});

test("pinned directories are private, exclusive and stable across a restart", t => {
  const home = artificialHome(t);
  const state = guest.openGuestState(home);
  let inodes;
  try {
    assert.equal(state.fds.length, names.length);
    inodes = state.fds.map(fd => fstatSync(fd).ino);
    assert.equal(new Set(inodes).size, names.length);
    for (const fd of state.fds) assert.equal(fstatSync(fd).mode & 0o777, 0o700);
    assert.throws(() => guest.openGuestState(home), /in use/);
    assert.equal(state.args.includes(home), false);
  } finally { state.close(); }
  const next = guest.openGuestState(home);
  try { assert.deepEqual(next.fds.map(fd => fstatSync(fd).ino), inodes); }
  finally { next.close(); }
});

test("state creation refuses aliases and shared permissions without changing them", t => {
  const home = artificialHome(t);
  const other = artificialHome(t);
  const root = join(home, ".skydive-codex");
  mkdirSync(root, { mode: 0o700 });
  symlinkSync(other, join(root, "codex"));
  assert.throws(() => guest.openGuestState(home));
  assert.deepEqual(readdirSync(other), []);
  chmodSync(root, 0o755);
  assert.throws(() => guest.openGuestState(home), /Unsafe guest directory/);
  const alias = join(other, "alias");
  symlinkSync(home, alias);
  assert.throws(() => guest.openGuestState(alias));
});

test("power-off recovery removes only known archive remnants and never follows links", async t => {
  const home = artificialHome(t);
  const stage = join(home, "temporary");
  const sentinel = join(home, "keep");
  writeFileSync(sentinel, "inert");
  await reserveBundleStage(stage);
  symlinkSync(sentinel, join(stage, "webview.asar"));
  writeFileSync(join(stage, "app.asar.tmp-42"), "partial");
  await reserveBundleStage(stage);
  assert.deepEqual(readdirSync(stage), []);
  assert.equal(readFileSync(sentinel, "ascii"), "inert");
  await retireBundleStage(stage);
  assert.equal(existsSync(stage), false);
  await reserveBundleStage(stage);
  writeFileSync(join(stage, "unrelated"), "inert");
  await assert.rejects(reserveBundleStage(stage), /Unexpected/);
  assert.deepEqual(readdirSync(stage), ["unrelated"]);
  const alias = join(home, "alias");
  symlinkSync(stage, alias);
  await assert.rejects(reserveBundleStage(alias), /Invalid/);
});

if (process.argv[2] === "--namespace") test("real isolated restart retains synthetic app settings and drops transient data", t => {
  const home = artificialHome(t);
  const fixture = artificialHome(t);
  writeFileSync(join(home, "outside"), "unmounted");
  mkdirSync(join(fixture, "applications"));
  writeFileSync(join(fixture, "applications/false.desktop"),
    "[Desktop Entry]\nName=Inert\nType=Application\nExec=/usr/bin/false %u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n");
  writeFileSync(join(fixture, "defaults"), guest.browserDefaults("firefox-esr.desktop")
    .replaceAll("firefox-esr.desktop", "false.desktop"));
  const probe = [
    "import os, sys, pathlib",
    "from pathlib import Path",
    "from gi.repository import Gio",
    "assert Path.home() == Path('/fixture-home')",
    "assert not Path('/home/trial').exists() and not Path('outside').exists()",
    "assert [l.split(':')[0].strip() for l in Path('/proc/net/dev').read_text().splitlines() if ':' in l] == ['lo']",
    "for scheme in ('http', 'https'): assert Gio.AppInfo.get_default_for_uri_scheme(scheme).get_id() == 'false.desktop'",
    "env = lambda key: Path(os.environ[key])",
    "persistent = [env('CODEX_HOME'), Path('chromium'), env('XDG_CONFIG_HOME') / 'mozilla', env('XDG_DATA_HOME'), env('XDG_STATE_HOME'), Path('.mozilla')]",
    "for index, parent in enumerate(persistent):",
    "    parent.mkdir(exist_ok=True, parents=True)",
    "    p = parent / 'synthetic-setting'",
    "    if sys.argv[1] == 'write': p.write_text(str(index))",
    "    else: assert p.read_text() == str(index)",
    "assert Path('.config/mozilla/synthetic-setting').is_file() and Path('.codex/synthetic-setting').is_file()",
    "for parent in [Path('/tmp'), Path.home(), env('XDG_RUNTIME_DIR'), env('XDG_CACHE_HOME') / 'chromium']:",
    "    parent.mkdir(exist_ok=True, parents=True)",
    "    p = parent / 'ephemeral'",
    "    assert not p.exists()",
    "    p.write_text('temporary')",
  ].join("\n");
  for (const operation of ["write", "read"]) {
    const state = guest.openGuestState(home);
    try {
      const result = spawnSync("/usr/bin/bwrap", ["--unshare-all", ...guest.isolationArgs(false),
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/fixture-home",
        "--perms", "0700", "--dir", "/fixture-home/runtime", ...state.args, ...guest.homeEnvironment(),
        "--ro-bind", fixture, "/fixture", "--ro-bind", join(fixture, "defaults"), "/etc/xdg/mimeapps.list",
        "--setenv", "XDG_DATA_DIRS", "/fixture", "--setenv", "XDG_CURRENT_DESKTOP", "GNOME",
        "--chdir", "/fixture-home", "/usr/bin/python3", "-IB", "-c", probe, operation],
      { env: {}, stdio: ["ignore", "inherit", "inherit", ...state.fds], timeout: 10000 });
      assert.ifError(result.error);
      assert.equal(result.status, 0);
    } finally { state.close(); }
  }
  assert.deepEqual(readdirSync(join(home, ".skydive-codex")).sort(), [...names].sort());
});
