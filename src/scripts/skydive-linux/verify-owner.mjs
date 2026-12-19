// Exercise only the isolated child. No client, account or grant is constructed.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { CalculatorOwner } from "./calculator-owner.cjs";
import { validCalculatorObservation } from "./manual-trial.mts";
const cancel = new AbortController();
const owner = new CalculatorOwner(cancel.signal);
let last = 0n;
async function observe() {
  const start = process.hrtime.bigint();
  const frame = await owner.observe(cancel.signal);
  assert.ok(frame.capturedNs >= start && frame.capturedNs <= process.hrtime.bigint() &&
    frame.capturedNs > last, "A new timestamp inside the real acquisition interval is required");
  last = frame.capturedNs;
  return frame;
}
try {
  const old = await observe();
  assert.ok(validCalculatorObservation(old, false));
  const fresh = await observe();
  assert.equal(await owner.press(old, "launch", cancel.signal), false);
  assert.equal(await owner.press(fresh, "5", cancel.signal), false);
  assert.equal(await owner.press(fresh, "launch", cancel.signal), true);
  assert.equal(await owner.press(fresh, "launch", cancel.signal), false);
  let current = await observe();
  assert.ok(validCalculatorObservation(current, true));
  console.log("PASS fresh launcher, single-use frame, owned Calculator and complete button map");
  const left = randomInt(300, 900), right = randomInt(34, 99);
  for (const key of (String(left) + "*" + right + "=")) {
    assert.equal(owner.product, undefined);
    const previous = current;
    assert.equal(await owner.press(previous, "clipboard.paste", cancel.signal), false);
    assert.equal(await owner.press(previous, key, cancel.signal), true);
    current = await observe();
    assert.ok(validCalculatorObservation(current, true));
    assert.ok(!current.pixels.every((value, i) => previous.pixels[i] === value));
  }
  assert.equal(owner.product, String(left * right));
  console.log("PASS bounded product returned only after visible equality");
  console.log("PASS verified output text and changed pixels per operation; no service or user input");
  console.log("PASS strictly increasing acquisition times inside each originating read");
  cancel.abort();
  assert.equal(owner.product, undefined);
  assert.equal(owner.signal.aborted, true, "parent cancellation must survive a completed operation");
  await assert.rejects(owner.observe(cancel.signal));
  assert.equal(await owner.press(current, "1", cancel.signal), false);
  assert.ok(await owner.closed, "Unclean private desktop exit");
  console.log("PASS cancellation, no late access and child closed");
} finally { await owner.close(); }

const early = new AbortController();
const pending = new CalculatorOwner(early.signal);
const starting = pending.observe(early.signal);
early.abort();
await assert.rejects(starting);
assert.ok(await pending.close(), "early Stop leaked a child");
console.log("PASS interruption before the first frame, no late access");
