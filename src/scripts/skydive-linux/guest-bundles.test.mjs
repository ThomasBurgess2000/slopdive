import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import guest from "./disposable.cjs";
import { archiveBudget, boundedDigest as digest, rewriteFromSealedSource } from "./host-patch.mjs";
import { patchPreflightRenderer } from "./renderer-patch.mjs";

const root = "121 1 254:0 / / rw,relatime - ext4 /dev/vda rw";
const MiB = 1024 * 1024;

test("online public bundles require the writable guest root and no scratch overmount", () => {
  const mounts = root + "\n130 121 0:2 / /tmp rw - tmpfs tmpfs rw";
  assert.equal(guest.rootScratch(mounts, "254:0"), true);
  assert.equal(guest.rootScratch(mounts, "254:1"), false);
  for (const invalid of [root.replace("ext4", "tmpfs"), root.replace("ext4", "overlay"),
    root.replace("rw,", "ro,"), root + "\n" + root, "", ...["/var", "/var/tmp", guest.scratchPrefix + "abc123"]
      .map(path => root + "\n122 121 254:0 /other " + path + " rw - ext4 /dev/vda rw")]) {
    assert.equal(guest.rootScratch(invalid, "254:0"), false);
  }
});

test("budget uses unprivileged free blocks and leaves 64 MiB for growth", () => {
  const sizes = [41 * MiB, 400 * MiB];
  const fs = { bsize: 4096, bavail: 505 * 256, bfree: 800 * 256 };
  assert.deepEqual(archiveBudget(fs, sizes), { availableMiB: 505, inputMiB: 441 });
  for (const bavail of [fs.bavail - 1, -1, 0, NaN, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => archiveBudget({ ...fs, bavail }, sizes), /Insufficient/);
  }
  assert.throws(() => archiveBudget(fs, [0, 400 * MiB]));
  assert.throws(() => archiveBudget(fs, [1]));
});

test("bounded hashes match SHA-256 across empty, exact and partial final blocks", async t => {
  const dir = await mkdtemp("/tmp/skydive-hashing-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const size of [0, 256 * 1024, 512 * 1024 + 7]) {
    const bytes = Buffer.alloc(size, 0x6b);
    const file = join(dir, "fixture");
    await writeFile(file, bytes);
    assert.equal(await digest(file), createHash("sha256").update(bytes).digest("hex"));
  }
});

// A tiny local ASAR with the real renderer patch seam. It has no account,
// application binary, service or launchable page.
function testRenderer() {
  const js = Buffer.from("let f;export const s={setAppServices:function(e){f=e}};");
  let node = { size: js.length, offset: "0" };
  for (const name of ["348410.a5575df165.js", "assets", "webview"]) node = { files: { [name]: node } };
  const json = Buffer.from(JSON.stringify(node));
  const padding = Buffer.alloc((4 - json.length % 4) % 4);
  const prefix = Buffer.alloc(16);
  [4, json.length + padding.length + 8, json.length + padding.length + 4, json.length]
    .forEach((n, i) => prefix.writeUInt32LE(n, i * 4));
  return Buffer.concat([prefix, json, padding, js]);
}

test("the actual renderer patch atomically replaces its temporary link and matches copy-first output", async t => {
  const dir = await mkdtemp("/tmp/skydive-archives-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "sealed.asar"), old = join(dir, "copy.asar"), target = join(dir, "new.asar");
  await writeFile(source, testRenderer(), { mode: 0o444 });
  const hash = await digest(source);
  const patch = file => patchPreflightRenderer(file, true);
  await copyFile(source, old);
  const expected = await patch(old);
  const actual = await rewriteFromSealedSource(source, target, hash, patch);
  assert.deepEqual(actual.result, expected);
  assert.equal(actual.hash, await digest(old));
  assert.equal((await lstat(target)).isFile(), true);
  assert.equal(await digest(source), hash);
  await assert.rejects(rewriteFromSealedSource(source, target, hash, patch), { code: "EEXIST" });
  await assert.rejects(rewriteFromSealedSource(source, join(dir, "bad.asar"), "wrong",
    () => assert.fail("unexpected patch")), /Unexpected online input/);
  await assert.rejects(rewriteFromSealedSource(source, join(dir, "unchanged.asar"), hash,
    () => undefined), { code: "ERR_ASSERTION" });
  assert.equal(await digest(source), hash);
});

test("the archive worker refuses direct invocation outside the online guest", () => {
  const result = spawnSync(process.execPath, ["host-patch.mjs"], {
    cwd: new URL(".", import.meta.url), env: { PATH: "/usr/bin:/bin" }, stdio: "ignore", timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
});

test("guest waits for builder exit, exposes only the two files and retires both private roots", async () => {
  const runner = await readFile(new URL("./run-host.mjs", import.meta.url), "utf8");
  assert.match(runner, /if \(online\) \{\s*guest\.requireScratchRoot\(\);[^}]*: await mkdtemp\(guest\.scratchPrefix\);\s*await prepareOnlineBundles\(bundleRoot\);/);
  assert.match(runner, /async function prepareOnlineBundles[\s\S]*?child\.once\("close", status => resolve\(status\)\)/);
  assert.match(runner, /const fixture = join\(root, "fixture"\)/);
  assert.match(runner, /"--tmpfs", "\/fixture-home"/);
  assert.match(runner, /"--ro-bind", archive, installed/);
  assert.match(runner, /"--ro-bind", staged, webview/);
  assert.doesNotMatch(runner, /"--(?:ro-)?bind", (?:bundleRoot|guest\.scratchParent)/);
  assert.match(runner, /finally \{\s*try \{\s*await Promise\.all\(\[\.\.\.new Set\(\[root, bundleRoot\]\)/);
});
