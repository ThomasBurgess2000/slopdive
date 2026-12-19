"use strict";

const { createHash } = require("node:crypto");

// Executed in the originating main frame's isolated world. Only read the
// marked light-DOM output slotted into the closed launcher. The identifier
// is a random host nonce, never an operation, account or application ID.
function observeLabel(stamp) {
  return new Promise(resolve => {
    let finished = false, observer, timer;
    const visible = () => document.visibilityState === "visible" && document.hasFocus();
    const finish = (state, digest) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener("blur", hidden);
      document.removeEventListener("visibilitychange", hidden);
      if (globalThis.__stopLabel === hidden) delete globalThis.__stopLabel;
      resolve({ state, digest });
    };
    function hidden() { finish("not-visible"); }
    globalThis.__stopLabel?.();
    if (!visible()) return hidden();
    if (!globalThis.crypto?.subtle || !globalThis.PerformanceObserver?.supportedEntryTypes?.includes("element"))
      return finish("unverified");
    globalThis.__stopLabel = hidden;
    window.addEventListener("blur", hidden, { once: true });
    document.addEventListener("visibilitychange", hidden, { once: true });
    timer = setTimeout(() => finish("unverified"), 1400);
    function inspect(node) {
      if (!visible() || !node?.isConnected || node.tagName !== "OUTPUT" ||
          node.getAttribute("elementtiming") !== stamp || node.slot !== "companion-reply" ||
          node.parentElement?.matches("aside[data-condux-skydive]") !== true ||
          document.querySelectorAll("aside[data-condux-skydive]").length !== 1 ||
          node.childNodes.length !== 1 || node.firstChild.nodeType !== Node.TEXT_NODE) return;
      const text = node.textContent;
      if (!text || text.length > 65536 || !text.trim() || node.innerText !== text) return;
      const style = getComputedStyle(node);
      if (style.visibility !== "visible" || style.display === "none" || style.opacity !== "1" ||
          style.filter !== "none" || style.textTransform !== "none" ||
          node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      const boxes = range.getClientRects();
      if (!boxes.length || boxes.length > 64) return;
      for (const rect of boxes) {
        if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight ||
            rect.width <= 0 || rect.height <= 0) return;
        for (const fraction of [0.1, 0.5, 0.9])
          if (document.elementFromPoint(rect.x + rect.width * fraction, rect.y + rect.height / 2) !== node) return;
      }
      return text;
    }
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.identifier !== stamp || entry.renderTime <= 0 || !entry.intersectionRect?.width ||
            !entry.intersectionRect?.height || !entry.element) continue;
        const node = entry.element;
        observer.disconnect();
        const text = inspect(node);
        if (!text) return hidden();
        const bytes = new TextEncoder().encode(text);
        crypto.subtle.digest("SHA-256", bytes).then(digest => {
          if (finished || inspect(node) !== text) return hidden();
          const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
          finish("observed", hex);
        }).catch(() => finish("unverified"));
        return;
      }
    });
    observer.observe({ type: "element", buffered: true });
  });
}

// No renderer acknowledgement method. A lost grant, owner, foreground or
// a superseded label invalidates even a result already on its way back.
async function verifyLabel(origin, current, stamp, text, signal) {
  if (signal.aborted || !current()) return "discarded";
  if (!origin.isFocused()) return "not-visible";
  if (!/^[0-9a-f-]{36}$/.test(stamp) || !text || text.length > 65536) return "unverified";
  const expected = createHash("sha256").update(text, "utf8").digest("hex");
  let abort, timer;
  try {
    const cancel = new Promise(resolve => {
      abort = () => resolve(null);
      signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => resolve(null), 1800);
    });
    const result = await Promise.race([cancel, origin.executeJavaScriptInIsolatedWorld(10332, [
      { code: "(" + observeLabel.toString() + ")(" + JSON.stringify(stamp) + ")" },
    ], false)]);
    if (signal.aborted || !current()) return "discarded";
    if (!origin.isFocused() || result?.state === "not-visible") return "not-visible";
    if (result?.state !== "observed") return "unverified";
    return result.digest === expected ? "observed" : "failed";
  } catch {
    return signal.aborted ? "discarded" : "failed";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
module.exports = { verifyLabel, observeLabel };
