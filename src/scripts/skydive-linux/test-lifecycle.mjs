// Exercise the same entry point used by a worker. Each case launches one
// disposable Linux Codex and two successive standard-I/O children.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { access, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { verifyHost } from "./verify-host.mjs";

const cwd = import.meta.dirname;
const exec = promisify(execFile);
const mac = process.env.MAC_WEBVIEW_ASAR;

test("imported session cases use the checkout's supervised standard-I/O peer", async () => {
  const files = ["host-controller.cjs", "supervise.py", "lifecycle-peer.py",
    "local-session.mts", "session.test.mjs"];
  const { stdout } = await exec("/usr/bin/bwrap", [
    "--unshare-all", "--new-session", "--die-with-parent", "--clearenv",
    "--ro-bind", "/usr/lib", "/usr/lib", "--ro-bind", "/usr/lib64", "/usr/lib64",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    "--ro-bind", await realpath("/usr/bin/python3"), "/usr/bin/python3",
    "--ro-bind", process.execPath, "/node",
    ...files.flatMap(name => ["--ro-bind", join(cwd, name), "/case/" + name]),
    "--chdir", "/case", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--setenv", "HOME", "/tmp", "/node", "--test", "--test-reporter=tap",
    "--test-timeout=8000", "session.test.mjs",
  ], { timeout: 35000 });
  assert.match(stdout, /^# pass 7$/m);
  assert.equal(stdout.match(/CONDUX_OUTPUT_MUTED /g)?.length, 8);
  assert.equal(stdout.match(/CONDUX_LIFECYCLE_EVENT \{"event":"stopped"/g)?.length, 8);
  console.log("Session conformance passed 7 cases, 8 stops and 8 mute acknowledgements");
});

test("child rejects EOF, a premature sample and stop without mute", () => {
  for (const input of ["mute\nstart\n", "sample\n", "start\nstop\n"]) {
    const result = spawnSync("/usr/bin/python3", ["-IBS", "lifecycle-peer.py"],
      { cwd, encoding: "utf8", input, timeout: 5000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing explicit stop|Invalid lifecycle transition/);
    assert.doesNotMatch(result.stdout, /"stopped"/);
  }
});

for (const quitActive of [false, true]) {
  test("renderer session, visible reset and " + (quitActive ? "active quit" : "explicit stop"),
    { skip: mac ? false : "Set MAC_WEBVIEW_ASAR to the pinned Mac renderer or compact input" },
    async () => {
      const args = ["run-host.mjs", "--lifecycle", "--renderer", resolve(mac)];
      if (quitActive) args.push("--quit-active");
      const { stdout } = await exec(process.execPath, args,
        { cwd, timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
      const verify = text => verifyHost(text, { fromRenderer: true, lifecycle: true, quitActive });
      console.log("Renderer timings", verify(stdout));
      assert.match(stdout, /^CONDUX_STAGING_REMOVED /m);
      for (const [pattern, replacement] of [
        [/^CONDUX_RENDERER_VIEW .+$/m, ""],
        [/"text":"Starting"/, '"text":"Ready"'],
        [/"text":"Ready · Muted"/, '"text":"Ready"'],
        [/"value":1,"action":"Stop"/, '"value":0,"action":"Stop"'],
        [/"view":5,"launcher":"closed","state":"closed","muted":false/, '"view":5,"launcher":"closed","state":"closed","muted":true'],
        [/"ink":\d+/, '"ink":0'],
        [/"dot":\[[\d,]+\]/, '"dot":[0,0,0]'],
      ]) {
        const broken = stdout.replace(pattern, replacement);
        assert.notEqual(broken, stdout);
        assert.throws(() => verify(broken), assert.AssertionError);
      }
    });

  test("Codex interrupt, restart and " + (quitActive ? "active quit" : "explicit stop"), async () => {
    const args = ["run-host.mjs", "--lifecycle"];
    if (quitActive) args.push("--quit-active");
    const { stdout } = await exec(process.execPath, args,
      { cwd, timeout: 80000, maxBuffer: 8 * 1024 * 1024 });
    const verify = log => verifyHost(log, { fromRenderer: false, lifecycle: true, quitActive });
    const times = verify(stdout);
    const root = stdout.match(/^CONDUX_STAGING (.+)$/m)[1];
    assert.ok(stdout.includes("CONDUX_STAGING_REMOVED " + root + " inputs unchanged"));
    await assert.rejects(access(root), { code: "ENOENT" });
    const acks = [...stdout.matchAll(/^CONDUX_OUTPUT_MUTED (.+)$/gm)].map(m => JSON.parse(m[1]));
    console.log(JSON.stringify({ quitActive, acks, times }));

    // Corrupt real observations, one at a time. A good exit alone cannot pass.
    for (const [pattern, replacement] of [
      [/^CONDUX_OUTPUT_MUTED .+$/m, ""],
      [/^(CONDUX_OUTPUT_MUTED .+)\n(CONDUX_LIFECYCLE_EVENT .+"ready".+)$/m, "$2\n$1"],
      [/"before_ready":true/, '"before_ready":false'],
      [/"muted":true,"value":0/, '"muted":true,"value":1'],
      [/"muted":false,"value":1/, '"muted":true,"value":0'],
      [/"transport-only","result":"blocked"/, '"transport-only","result":"allowed"'],
      [/"app-only","result":"blocked"/, '"app-only","result":"allowed"'],
      [/"failed":"stale"/, '"failed":"failed"'],
      [/"during-stop","result":"stale"/, '"during-stop","result":"app-ready"'],
      [/"repeat-transport","result":"unchanged"/, '"repeat-transport","result":"starting"'],
      [/"after-disposal","result":"blocked"/, '"after-disposal","result":"allowed"'],
      ...(quitActive ? [[/"pending":"rejected"/, '"pending":"delivered"']] : []),
      [/"forced":false/, '"forced":true'],
      [/^CONDUX_FIRST_PEER_CLOSED .+$/m, ""],
      [/^CONDUX_HOST_TREE .+$/m, ""],
      [/^CONDUX_SANDBOX_TREE .+$/m, ""],
    ]) {
      const broken = stdout.replace(pattern, replacement);
      assert.notEqual(broken, stdout);
      assert.throws(() => verify(broken), assert.AssertionError);
    }
    const stale = stdout.replaceAll('"child_pid":' + acks[1].child_pid,
                                    '"child_pid":' + acks[0].child_pid);
    assert.throws(() => verify(stale), assert.AssertionError);
  });
}
