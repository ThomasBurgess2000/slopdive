// Exercise only the descriptor handoff. No profile contents, portal operation,
// production service, account, application, display or external network.
import assert from "node:assert/strict";
import { closeSync, mkdtempSync, mkdirSync, openSync, rmSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { once } from "node:events";
import guest from "./disposable.cjs";
import link from "./guest-consent.cjs";

if (process.argv[2] === "receiver") {
  assert.deepEqual(readFileSync("/proc/net/dev", "ascii").trimEnd().split("\n").slice(2)
    .map(line => line.split(":")[0].trim()), ["lo"]);
  const id = process.env.CONDUX_GUEST_CHOOSER_FD;
  assert.match(id, /^\d+:\d+$/);
  assert.equal(link.inherited(undefined), undefined); // reserved but unrelated fd
  assert.equal(link.inherited("0:0"), undefined);
  assert.equal(link.connect(), undefined); // cannot use the guest API here
  const fd = link.inherited(id);
  assert.ok(fd);
  const [data] = await once(fd, "data");
  assert.equal(data.toString(), "state missing-portal\n");
  // An unsolicited operation must retire the link with no new capability.
  fd.write("begin 1\n");
  await once(fd, "end");
  console.log("Verifier received only unavailability and rejected an unsolicited request");
} else {
  const tmp = mkdtempSync("/tmp/condux-guest-control-");
  const fds = [], binds = [];
  let verified = false;
  try {
    for (let i = 0; i < 6; i++) {
      const path = join(tmp, String(i));
      mkdirSync(path, { mode: 0o700 });
      fds.push(openSync(path, "r"));
      binds.push("--bind-fd", String(3 + i), "/fixture-home/d" + i);
    }
    const supervisor = ["/usr/bin/python3", "-IB", "/test/supervise.py"];
    const files = ["test-guest-channel.mjs", "guest-consent.cjs", "disposable.cjs", "supervise.py"];
    const child = spawn("/usr/bin/bwrap", [
      ...guest.isolationArgs(false), "--tmpfs", "/tmp", "--dev", "/dev", "--proc", "/proc",
      "--tmpfs", "/fixture-home", ...binds, "--ro-bind", process.execPath, "/test/node",
      ...files.flatMap(name => ["--ro-bind", join(import.meta.dirname, name), "/test/" + name]),
      ...supervisor, "sandbox", "--guest-chooser", ...supervisor, "host", "--guest-chooser",
      "/test/node", "/test/test-guest-channel.mjs", "receiver",
    ], { stdio: ["ignore", "pipe", "inherit", ...fds, "pipe"], env: { LANG: "C.UTF-8" }, timeout: 10000 });
    const controller = link.serve(child.stdio[link.descriptor], "missing-portal", () => { verified = true; });
    let output = "";
    child.stdout.on("data", data => { output += data; });
    const [code] = await once(child, "close");
    await controller.stop();
    assert.equal(code, 0);
    assert.equal(verified, false);
    assert.match(output, /Verifier received only unavailability/);
    for (const role of ["HOST", "SANDBOX"])
      assert.match(output, new RegExp("CONDUX_" + role + "_TREE .*tree_empty"));
    console.log("PASS six real directory binds, isolated PID and network, both supervisors, descriptor identity and EOF");
  } finally {
    for (const fd of fds) closeSync(fd);
    rmSync(tmp, { recursive: true, force: true });
  }
}
