// Denials only. verify-visible-label.py exercises actual generated page paint.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { verifyLabel } from "./visible-label.cjs";

test("an unfocused, missing or expired window gets no observation", async () => {
  const current = new AbortController();
  const never = () => assert.fail("No page inspection");
  const window = { isFocused: () => false, executeJavaScriptInIsolatedWorld: never };
  assert.equal(await verifyLabel(window, () => false, randomUUID(), "sample", current.signal), "discarded");
  assert.equal(await verifyLabel(window, () => true, randomUUID(), "sample", current.signal), "not-visible");
  current.abort();
  assert.equal(await verifyLabel(window, never, randomUUID(), "sample", current.signal), "discarded");
});

test("pending observation is revocable and never puts content in script arguments", async () => {
  const current = new AbortController(), entered = Promise.withResolvers();
  const sample = randomUUID();
  const window = {
    isFocused: () => true,
    executeJavaScriptInIsolatedWorld(world, scripts, gesture) {
      entered.resolve({ world, scripts, gesture });
      return new Promise(() => {});
    },
  };
  const pending = verifyLabel(window, () => true, randomUUID(), sample, current.signal);
  const { world, scripts, gesture } = await entered.promise;
  assert.equal(world, 10332);
  assert.equal(gesture, false);
  assert.ok(!JSON.stringify(scripts).includes(sample));
  current.abort();
  assert.equal(await pending, "discarded");
});

test("a failed page, stale result or renderer assertion cannot mark delivery", async () => {
  const current = new AbortController();
  let live = true;
  const window = { isFocused: () => true, executeJavaScriptInIsolatedWorld: async () => true };
  const check = () => verifyLabel(window, () => live, randomUUID(), "sample", current.signal);
  assert.equal(await check(), "unverified");
  window.executeJavaScriptInIsolatedWorld = async () => { throw Error("page unavailable"); };
  assert.equal(await check(), "failed");
  window.executeJavaScriptInIsolatedWorld = async () => { live = false; return null; };
  assert.equal(await check(), "discarded");
  const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
  const host = read("./launch-host.cjs");
  const rpc = host.slice(host.indexOf("class Availability"), host.indexOf("const services ="));
  assert.match(rpc, /view\(\) \{\s+const view = guard\.view\(true\);[\s\S]*return view;/);
  assert.doesNotMatch(rpc, /(?:acknowledge|painted|observed|presented|visibleLabel|evidence|readReply|latestAttempt)/i);
  assert.doesNotMatch(read("./visible-label.cjs"), /capturePage|console\.|writeFile|innerHTML/);
});
