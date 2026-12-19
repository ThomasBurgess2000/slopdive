"use strict";

// Native permission exercise after host exit. No host account or user
// action is synthesized. The pending chooser can only be withdrawn.
const assert = require("node:assert/strict");
const { PortalAdapter } = require("./portal-adapter.cjs");

async function check() {
  let released;
  const adapter = new PortalAdapter(result => { released = result; });
  try {
    const report = await adapter.discover();
    assert.equal(report.blocker, null);
    for (const reason of ["owner", "shutdown"]) {
      const window = new AbortController();
      const pending = adapter.requestScreenPermission(window.signal);
      const visible = await pending.shown;
      if (visible) {
        assert.equal(adapter.requestScreenPermission(window.signal), pending);
        assert.throws(() => adapter.requestScreenPermission(new AbortController().signal), /busy/);
      }
      const closing = reason === "owner" ? window.abort() : adapter.shutdown();
      const { status, events } = await pending.finished;
      await closing;
      const prefix = reason === "owner" ? "CONDUX_DESKTOP_" : "CONDUX_DESKTOP_WARM_";
      for (const [stage, data] of events) console.log(prefix + stage, JSON.stringify(data));
      assert.ok(visible);
      assert.equal(status, "cancelled");
      assert.throws(() => adapter.requestScreenPermission(window.signal));
      console.log(prefix + "WITHDRAWAL", JSON.stringify({ reason, reused: true, drained: true }));
    }
  } finally {
    await adapter.shutdown();
    assert.deepEqual(released, { code: 0, reason: "disconnect" });
    console.log("CONDUX_DESKTOP_NATIVE_OBSERVER", JSON.stringify(released));
  }
}

check().catch(() => { process.exitCode = 1; });
