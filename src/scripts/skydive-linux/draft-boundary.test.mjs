import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { maximumDraftBytes as max, validateDraft } from "./connection/outgoing.mts";
import { draftFeedback } from "./launcher-ui.mjs";
import { LocalDesktop } from "./local-companion.mts";
import { WindowDesktop } from "./window-desktop.mts";

const exact = ["a".repeat(max), "é".repeat(max / 2), "🌍".repeat(max / 4),
  "界".repeat(Math.floor(max / 3)) + "é", "e\u0301".repeat(Math.floor(max / 3)) + "ab"];
const rejected = [undefined, null, {}, 0, "", " \t\n", "\ud800", "x\udc00y",
  ...exact.map(value => value + "x"), exact[2] + "🌍"];

test("serialized renderer agrees with the native encoder on exact and excessive UTF-8 budgets", () => {
  const feedback = runInNewContext("(" + draftFeedback.toString() + ")", { TextEncoder });
  for (const text of exact) {
    assert.equal(Buffer.byteLength(text), max);
    validateDraft(text);
    assert.equal(feedback(text, max).valid, true);
  }
  for (const text of rejected) {
    assert.throws(() => validateDraft(text));
    const { valid, message } = feedback(text, max);
    assert.equal(valid, false);
    assert.match(message, /Enter|Shorten|Remove|Replace/);
  }
  assert.match(feedback(exact[2] + "x", max).message, /1 UTF-8 byte /);
  assert.match(feedback(exact[2] + "🌍", max).message, /4 UTF-8 bytes/);
  assert.doesNotMatch(readFileSync(new URL("./launcher-ui.mjs", import.meta.url), "utf8"), /\.maxLength\s*=/);
});

test("window rejects malformed drafts before attempting any grant or session lookup", async () => {
  const window = new WindowDesktop(() => assert.fail("unexpected access lookup"));
  const owner = new AbortController();
  for (const draft of rejected) assert.equal(await window.submit(owner.signal, draft), "invalid-draft");
  for (const draft of exact) assert.equal(await window.submit(owner.signal, draft), "unavailable");
});

test("rejected text stays editable and no peer is prepared, including when the draft changes mid-submit", async () => {
  let prepared = 0;
  const local = new LocalDesktop({
    settingsReady: () => false, async initialize() {}, async shutdown() {},
    async prepare() { prepared++; throw Error("unexpected preparation"); },
  });
  try {
    await local.open();
    for (const text of rejected.filter(value => typeof value === "string")) {
      local.edit(text);
      assert.equal(await local.submit(), "invalid-draft");
      assert.equal(local.edit(text), false);
    }
    local.edit(exact[1]);
    const submitting = local.submit();
    local.edit(exact[1] + "x");
    assert.equal(await submitting, "pending");
    assert.equal(await local.submit(), "invalid-draft");
    assert.equal(local.edit(exact[1] + "x"), false);
    assert.equal(local.state.session, "closed");
    assert.equal(prepared, 0);
  } finally { await local.shutdown(); }
});
