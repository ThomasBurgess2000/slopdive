"use strict";

const { permitted } = require("./disposable.cjs");

// Never staged with the non-driving launcher.
module.exports = function diagnostic(context, origin, RpcTarget, app, guard, detach, primary) {
  const { windows } = context;
  // Diagnostic controls are kept separate from the window launch service.
  class Completion extends RpcTarget {
    async verifyConnection() {
      if (windows.get(origin) !== detach || !permitted()) throw new Error("Stale probe");
      await context.verifyDisconnected();
      if (guard.view() !== null || context.companion.state.openRequests !== 0) throw Error("Unexpected native open");
      const primaryWindow = primary();
      if (typeof primaryWindow !== "boolean") throw Error("Unavailable window ownership check");
      console.log("CONDUX_PREFLIGHT_CONNECTION", JSON.stringify({
        adapter: "loaded", native: "missing-client", preparation: "missing-owner", surface: "empty", primaryWindow,
      }));
    }
    async disconnectObserver() {
      if (windows.get(origin) !== detach || !permitted()) throw new Error("Stale probe");
      const result = await context.portal.shutdown();
      return result?.code === 0 && result.reason === "disconnect" && context.portal.lost.aborted;
    }
    async finish(ok) {
      if (windows.get(origin) !== detach || !permitted()) throw new Error("Stale probe");
      const empty = await origin.executeJavaScript(
        'document.querySelector("[data-condux-skydive]") === null');
      if (windows.get(origin) !== detach || !empty || guard.view() !== null) ok = false;
      setImmediate(() => {
        console.log("CONDUX_PREFLIGHT_RENDERER", ok === true ? "hidden" : "failed");
        app.quit();
      });
    }
  }
  return new Completion();
};
