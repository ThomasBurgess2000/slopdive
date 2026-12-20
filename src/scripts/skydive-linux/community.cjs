"use strict";

// This runs locally after Stop. No advertising in user instructions or model
// context. No account lookup, remote images, feedback event or GitHub API.
const { writeFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const repository = "https://github.com/gerrywastaken/slopdive";
const world = 10338;

// Derived from the same in-memory command outcomes as diagnostics. Keep
// neither the contents of the commands nor the user's reply text.
function observe(job, stage, detail) {
  if (["interrupted", "input-failed", "label-failed", "result-send-failed", "result-transport-failed", "rejected", "unsupported"].includes(stage))
    job.interrupted = true;
  if (stage !== "result-sent") return;
  if (detail?.result !== "succeeded") job.interrupted = true;
  else if (detail.type === "computer.label") job.labelShown = true;
  else if (/^computer\.(click|drag|scroll|text|press|hotkey)$/.test(detail.type)) job.inputSent = true;
}

function stopTicket(job, current) {
  if (!job?.selected || !job.frame || !(job.microphone || job.sentText) ||
      !job.inputSent || !job.labelShown || job.interrupted || job.lifetime.signal.aborted)
    return;
  return {current, closed: job.finished.promise.then(ok => ok === true && job.removed === true)};
}

// Serialized into an isolated world. A genuine click may request only the
// project page. Keep keyboard focus on the current task when the card appears.
function showInvitation() {
  if (!document.hasFocus() || document.hidden || document.querySelector("[data-slopdive-invite]")) return false;
  const host = document.createElement("aside");
  host.dataset.slopdiveInvite = "";
  host.setAttribute("aria-label", "Slopdive on GitHub");
  host.style.cssText = "all:initial;position:fixed;z-index:9999;right:16px;bottom:16px";
  host.style.colorScheme = getComputedStyle(document.body).colorScheme;
  const root = host.attachShadow({mode:"closed"});
  const add = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    root.append(el);
    return el;
  };
  add("style", [
    ":host{font:14px/1.5 system-ui!important;color:CanvasText!important;background:Canvas!important;",
    "box-sizing:border-box!important;width:min(340px,100vw - 32px)!important;padding:16px 18px!important;",
    "border:1px solid color-mix(in srgb,CanvasText 15%,transparent)!important;",
    "border-radius:18px!important;box-shadow:0 6px 30px #0002!important}",
    "strong{font-size:15px}p{margin:5px 0 12px;text-wrap:balance;color:color-mix(in srgb,CanvasText 78%,Canvas)}",
    "button{font:inherit;color:inherit;cursor:pointer;background:none;border:0;padding:5px 10px;border-radius:10px}",
    "button:hover{background:color-mix(in srgb,CanvasText 9%,Canvas)}",
    "button:first-of-type{background:CanvasText;color:Canvas;font-weight:500;margin-right:5px;padding:6px 13px}",
    "button:focus-visible{outline:2px solid Highlight;outline-offset:2px}",
  ].join(""));
  add("strong", "Enjoying Slopdive?").setAttribute("role","status");
  add("p", "A star on GitHub helps other Linux users find Skydive.");
  const open = add("button", "Open GitHub ↗");
  const dismiss = add("button", "Dismiss");
  return new Promise(resolve => {
    const lifetime = new AbortController();
    const clear = (openProject = false) => {
      clearTimeout(timer);
      lifetime.abort();
      host.remove();
      resolve(openProject === true);
    };
    const timer = setTimeout(clear, 30000);
    const options = {signal:lifetime.signal};
    open.onclick = event => clear(event.isTrusted && document.hasFocus() && navigator.userActivation.isActive);
    dismiss.onclick = clear;
    window.addEventListener("blur", clear, options);
    window.addEventListener("keydown", e => { if (e.key === "Escape") clear(); }, options);
    window.addEventListener("pointerdown", e => { if (!e.composedPath().includes(host)) clear(); }, options);
    window.addEventListener("slopdive-dismiss", clear, options);
    document.documentElement.append(host);
  });
}

function invitation(origin, foreground, openExternal, home = process.env.HOME) {
  const marker = join(home, ".slopdive-community-invited");
  let waiting, showing = false, generation = 0;
  const run = code => origin.executeJavaScriptInIsolatedWorld(world, [{code}], false);
  function cancel() {
    ++generation;
    if (waiting) origin.removeListener("focus", waiting);
    waiting = undefined;
    if (showing && !origin.isDestroyed())
      void run('window.dispatchEvent(new Event("slopdive-dismiss"))').catch(() => {});
    showing = false;
  }
  // Neither portal shutdown nor another launch waits for this optional UI.
  async function afterStop(stopping, ticket) {
    const turn = generation;
    const current = () => generation === turn && ticket.current();
    const show = async () => {
      waiting = undefined;
      try {
        if (!current() || !foreground()) return;
        // Exclusive creation prevents repeats across concurrent windows and
        // upgrades. A read-only profile silently opts out.
        writeFileSync(marker, "", {flag:"wx", mode:0o600});
        showing = true;
        const choice = await run("(" + showInvitation.toString() + ")()");
        if (choice === true && current() && foreground()) await openExternal(repository);
      } catch { /* Optional, never interrupt shutdown or retry a choice. */ }
      finally { if (turn === generation) showing = false; }
    };
    try {
      const [, closed] = await Promise.all([stopping, ticket.closed]);
      if (!closed || !current() || existsSync(marker)) return;
      if (foreground()) return show();
      origin.once("focus", waiting = show);
    } catch { /* A failed drain is ineligible. */ }
  }
  return {afterStop, cancel};
}

module.exports = {observe, stopTicket, invitation, showInvitation};
