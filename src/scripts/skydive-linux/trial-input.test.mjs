import assert from "node:assert/strict";
import { test } from "node:test";
import inputs from "./trial-input.cjs";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

import { generated } from "./trial-wav-fixture.mjs";

test("the private Calculator passes only its own socket even when Electron already holds fd 4", () => {
  const check = spawnSync("/usr/bin/python3", ["-IB", "-c", `
import os, runpy, subprocess, sys
move = runpy.run_path("calculator-sandbox.py")["private_socket"]
assert os.fstat(3) and os.fstat(4)
previous = os.fstat(4)
original = os.fstat(3)
assert not os.path.samestat(original, previous)
assert move() == 4 and not os.get_inheritable(4)
assert os.path.samestat(original, os.fstat(4))
assert not os.path.exists('/proc/self/fd/3')
subprocess.run([sys.executable, "-IB", "-c",
    "import os, stat; assert stat.S_ISSOCK(os.fstat(4).st_mode); assert os.write(4,b'private') == 7"],
    pass_fds=(4,), check=True)
`], { cwd: new URL(".", import.meta.url), stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], timeout: 4000 });
  assert.equal(check.status, 0, check.stderr?.toString());
  assert.equal(check.output[3].toString(), "private");
  assert.equal(check.output[4].length, 0);
});

test("the WAV loader accepts only complete, bounded mono PCM and copies no container data", () => {
  const wav = generated();
  const bytes = inputs.decodeWav(wav);
  assert.ok(Buffer.from(bytes).equals(wav.subarray(44)));
  wav.fill(0);
  assert.ok(bytes.some(Boolean));
  bytes.fill(0);
  for (const offset of [0,4,8,12,16,20,22,24,28,32,34,36,40]) {
    const bad = generated();
    bad[offset] ^= 1;
    assert.throws(() => inputs.decodeWav(bad), /Unsupported/);
  }
  for (const bad of [Buffer.alloc(0), generated().subarray(0, 46), Buffer.alloc(700000), null, "1.wav"])
    assert.throws(() => inputs.decodeWav(bad), /Unsupported/);
});

test("the renderer requests only a fresh choice and never provides media or a Calculator action", () => {
  const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
  const host = read("launch-host.cjs");
  const rpc = host.slice(host.indexOf("class Availability"), host.indexOf("const services ="));
  assert.match(rpc, /chooseVoicePair\(revision, step\) \{ return guard.chooseVoicePair\(revision, step\); \}/);
  for (const src of [rpc, read("launcher-ui.mjs")])
    assert.doesNotMatch(src, /CalculatorOwner|showMessageBox|\.press\(|\.wav|readPair|guestMounts|selectCalculatorTrial|confirmVisible|calculatorTicket|continueToCalculator/);
  const chooser = read("calculator-owner.cjs");
  assert.match(chooser, /await context\.selectCalculatorTrial\(owner.client,/);
  assert.match(chooser, /choice\.response !== 1[\s\S]*await verify\(\)[\s\S]*inputs\.readPair\(approved\)/);
  assert.match(chooser, /signal\.removeEventListener\("abort", cancel\)/);
  assert.match(read("launch-preflight.cjs"), /active !== true \|\| !current\(\)/);
});
