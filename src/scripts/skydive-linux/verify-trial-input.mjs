// Execute this test inside private namespaces only. No path arguments.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, linkSync, unlinkSync, chmodSync } from "node:fs";

import inputs from "./trial-input.cjs";
import { generated } from "./trial-wav-fixture.mjs";

assert.equal(import.meta.url, "file:///kit/verify-trial-input.mjs");
assert.ok(!["/home", "/sys", "/dev/snd", "/dev/input"].some(existsSync));
assert.ok(readFileSync("/proc/net/dev","utf8").trim().split("\n").slice(2).every(l=>l.trim().startsWith("lo:")));
assert.ok(readFileSync("/proc/self/mountinfo","utf8").split("\n").some(s=>s.includes(" /run ") && s.includes(" - tmpfs ")));
if (process.argv[2] === "read") {
  assert.ok(inputs.ready());
  const selected = inputs.selectionVersion();
  assert.throws(() => inputs.readPair(), /unavailable/);
  assert.throws(() => inputs.readPair([...selected].reverse()), /load private pair/);
  const [a,b] = inputs.readPair(selected);
  assert.ok(Buffer.from(a).equals(generated(510).subarray(44)) && Buffer.from(b).equals(generated(730).subarray(44)));
  a.fill(0); b.fill(0);
  assert.ok(!existsSync("/run/user"));
  console.log("PASS both generated clips in exact read-only mounts; no source directory");
} else {
  const root = "/run/user/" + process.getuid() + "/skydive-trial";
  const a = root + "/1.wav", b = root + "/2.wav";
  mkdirSync(root, {recursive:true,mode:0o700});
  writeFileSync(a,generated(510),{mode:0o600});
  assert.equal(inputs.guestMounts(10),undefined);
  symlinkSync(a,b);
  assert.equal(inputs.guestMounts(10),undefined);
  unlinkSync(b); linkSync(a,b);
  assert.equal(inputs.guestMounts(10),undefined);
  unlinkSync(b); writeFileSync(b,generated(730),{mode:0o600});
  chmodSync(b,0o644);
  assert.equal(inputs.guestMounts(10),undefined);
  chmodSync(b,0o600);
  assert.equal(inputs.guestMounts(9),undefined);
  const source = inputs.guestMounts(10);
  assert.equal(source.fds.length,2);
  try {
    const pinned = readFileSync("/proc/self/fd/" + source.fds[0]);
    assert.ok(pinned.equals(generated(510)));
    unlinkSync(a);
    symlinkSync(b, a);
    assert.ok(readFileSync("/proc/self/fd/" + source.fds[0]).equals(pinned));
    assert.equal(inputs.guestMounts(10), undefined);
    assert.deepEqual(source.args, ["--ro-bind-fd", "10", "/run/skydive-trial/1.wav",
      "--ro-bind-fd", "11", "/run/skydive-trial/2.wav"]);
  } finally { source.close(); }
  assert.equal(source.fds.length,0);
  console.log("PASS optional pair, missing/linked/overshared refusals, reserved descriptor and cleanup");
}
