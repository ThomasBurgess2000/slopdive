// The launcher and the reader run in separate new private sandboxes. This
// verifies actual read-only fd delivery without requiring nested namespaces
// or accessing any guest or user runtime directory on the development host.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { closeSync, mkdtempSync, openSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { generated } from "./trial-wav-fixture.mjs";
const root = fileURLToPath(new URL(".", import.meta.url));
const files = ["trial-input.cjs", "verify-trial-input.mjs", "trial-wav-fixture.mjs"];
function check(args, fds = []) {
  const result = spawnSync("/usr/bin/bwrap", [
    "--unshare-all", "--new-session", "--die-with-parent", "--clearenv", "--ro-bind", "/usr", "/usr",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/bin", "/bin",
    "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/run", "--chdir", "/tmp",
    "--ro-bind", process.execPath, "/node", ...files.flatMap(n => ["--ro-bind", join(root, n), "/kit/" + n]),
    ...args, "/node", "/kit/verify-trial-input.mjs", ...(fds.length ? ["read"] : []),
  ], { env: {}, stdio: ["ignore", "inherit", "inherit", ...Array(7).fill("ignore"), ...fds], timeout: 12000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0);
}
check([]);
const dir = mkdtempSync("/dev/shm/condux-tone-");
const paths = [], fds = [], args = [];
try {
  for (const frequency of [510, 730]) {
    const path = join(dir, String(frequency));
    writeFileSync(path, generated(frequency), { mode: 0o600, flag: "wx" });
    paths.push(path);
    fds.push(openSync(path, 0x200000));
    args.push("--ro-bind-fd", String(fds.length + 9), "/run/skydive-trial/" + fds.length + ".wav");
  }
  check(args, fds);
} finally {
  for (const fd of fds) closeSync(fd);
  for (const path of paths) unlinkSync(path);
  rmdirSync(dir);
}
