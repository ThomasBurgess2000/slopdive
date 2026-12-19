import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { promisify } from "node:util";
import { extract } from "./renderer-patch.mjs";
import { verifyHost } from "./verify-host.mjs";

const cwd = import.meta.dirname;
const exec = promisify(execFile);

test("reject unrecognized archives and compact inputs", () => {
  assert.throws(() => extract(Buffer.alloc(10)), /Unsupported Mac renderer/);
  assert.throws(() => extract(Buffer.alloc(279)), /Unsupported Mac function/);
});

test("a detached orphan prevents the monitor from claiming an empty tree", async () => {
  // The grandchild lives beyond the deadline. The monitor must reject it even
  // though its immediate parent exits successfully. Reap it after the check.
  const source = [
    "import os, sys",
    "from supervise import supervise",
    "try:",
    "    supervise('host', [sys.executable, '-c', " +
      "\"import subprocess; subprocess.Popen(['/usr/bin/sleep', '.5'], start_new_session=True)\"], grace=.05)",
    "finally:",
    "    os.waitpid(-1, 0)",
  ].join("\n");
  await assert.rejects(exec("/usr/bin/python3", ["-B", "-c", source], { cwd, timeout: 5000 }),
    error => !error.stdout.includes("CONDUX_HOST_TREE") && /descendants still alive/.test(error.stderr));
});

test("an unresponsive peer cannot reopen or pass graceful shutdown", async () => {
  const dir = await mkdtemp("/tmp/condux-peer-test-");
  try {
    await copyFile(join(cwd, "host-controller.cjs"), join(dir, "host-controller.cjs"));
    await writeFile(join(dir, "run"), [
      "#!/usr/bin/python3 -B",
      "import json, signal, time",
      "signal.signal(signal.SIGTERM, signal.SIG_IGN)",
      "print(json.dumps(dict(event='ready',fixture=True)), flush=True)",
      "time.sleep(8)",
    ].join("\n"), { mode: 0o700 });
    const { FixtureController } = createRequire(import.meta.url)(join(dir, "host-controller.cjs"));
    const controller = new FixtureController();
    await controller.open();
    const start = performance.now();
    const stopping = controller.stopCompanion();
    await assert.rejects(controller.open(), /stopping/);
    await assert.rejects(stopping, /graceful/);
    assert.ok(performance.now() - start < 7500, "Failed to terminate the hung peer");
    assert.equal(controller.settings(), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SIGTERM during staging leaves no temporary archive", async () => {
  const child = spawn(process.execPath, ["run-host.mjs"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const done = once(child, "close");
  let root, error = "";
  child.stderr.on("data", chunk => { error += chunk; });
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith("CONDUX_STAGING ")) {
      root = line.split(" ")[1];
      child.kill("SIGTERM");
    }
  }
  assert.notEqual((await done)[0], 0);
  assert.match(error, /Interrupted/);
  assert.ok(root);
  await assert.rejects(access(root), { code: "ENOENT" });
});

test("real active quit requires pre-teardown evidence, explicit stop and live media", async () => {
  const { stdout } = await exec(process.execPath, ["run-host.mjs", "--quit-active"],
    { cwd, timeout: 80000, maxBuffer: 8 * 1024 * 1024 });
  const verify = text => verifyHost(text, { fromRenderer: false, quitActive: true });
  const times = verify(stdout);
  console.log("Active quit timings", times);
  assert.match(stdout, /^CONDUX_STAGING_REMOVED /m);
  for (const marker of ["STREAMING_AT_DISPOSAL", "FIXTURE_PROOF", "FIXTURE_CONTEXT_DISPOSED",
    "HOST_TREE", "SANDBOX_TREE"]) {
    assert.throws(() => verify(stdout.replace("CONDUX_" + marker, "removed")), /Expected one/);
  }
  for (const [original, invalid] of [
    ['"stop_reason":"stop"', '"stop_reason":"eof"'],
    ['"forced":false', '"forced":true'],
    ['"stream_after_stop":"quiet"', '"stream_after_stop":"active"'],
  ]) {
    assert.throws(() => verify(stdout.replace(original, invalid)), assert.AssertionError);
  }
});
