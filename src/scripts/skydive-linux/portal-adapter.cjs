"use strict";

const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { ScreenPermission } = require("./portal-permission.cjs");
const { launcherPermitted, nativeDesktop } = require("./disposable.cjs");

// Mask bits are the XDG portal's monitor, keyboard and pointer types.
// Capability discovery can only identify a blocker or a need for consent.
function blocker(report) {
  const { screenCast, remoteDesktop, pipeWireSocket } = report;
  if (screenCast === null) return "screen-cast-unavailable";
  if (remoteDesktop === null) return "remote-desktop-unavailable";
  const usable = part => Number.isInteger(part?.version) && part.version > 0 &&
    Number.isInteger(part.types) && part.types >= 0 && part.types <= 0xffffffff && part.methods === true;
  if (!usable(screenCast) || !usable(remoteDesktop)) return "capabilities-unknown";
  if (!(screenCast.types & 1)) return "monitor-unavailable";
  if ((remoteDesktop.types & 3) !== 3) return "input-unavailable";
  if (pipeWireSocket !== true) return "pipewire-unavailable";
  return null;
}

// Discovery is read-only. The cancellation-only native operation has a
// separate owner and is not available through a renderer service.
class PortalAdapter {
  #loss = new AbortController();
  #permission = new ScreenPermission(this.#loss.signal);
  #ready = Promise.withResolvers();
  #child;
  #closed;
  #report;
  #reason;
  #observerClosed;

  constructor(observerClosed = result => console.log("CONDUX_PREFLIGHT_PORTAL_CLOSED", JSON.stringify(result))) {
    this.#observerClosed = observerClosed;
  }

  get lost() { return this.#loss.signal; }
  get blocker() {
    if (this.lost.aborted) return "portal-lost";
    return this.#report ? blocker(this.#report) : "discovering";
  }

  async discover() {
    if (!launcherPermitted()) throw Error("Disposable profile required");
    if (!this.#child && !this.lost.aborted) this.#start();
    await this.#ready.promise;
    if (!this.#report || this.lost.aborted) throw Error("Portal unavailable");
    return { ...this.#report, blocker: this.blocker, consent: "not-requested" };
  }

  #retire(reason) {
    if (this.lost.aborted) return;
    this.#reason = reason;
    this.#loss.abort();
    this.#ready.resolve();
  }

  #start() {
    const { DBUS_SESSION_BUS_ADDRESS, HOME, XDG_RUNTIME_DIR } = process.env;
    const args = nativeDesktop ? [__dirname + "/native-portal.py", "watch"] : ["/fixture/skydive-linux/portal-watch.py"];
    const child = this.#child = spawn("/usr/bin/python3", ["-IB", ...args], {
      env: { DBUS_SESSION_BUS_ADDRESS, HOME, XDG_RUNTIME_DIR, LANG: "C.UTF-8" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const timeout = setTimeout(() => {
      this.#retire("timeout");
      child.stdin.end();
    }, 5500);
    this.#closed = new Promise(resolve => {
      child.once("close", code => {
        clearTimeout(timeout);
        this.#retire("observer-closed");
        this.#observerClosed({ code, reason: this.#reason });
        resolve({ code, reason: this.#reason });
      });
    });
    child.once("error", () => this.#retire("spawn-error"));
    child.stdin.on("error", () => this.#retire("pipe-error"));
    createInterface({ input: child.stdout }).on("line", line => {
      try {
        const { event, ...data } = JSON.parse(line);
        if (event === "discovery" && !this.#report && !this.lost.aborted) {
          clearTimeout(timeout);
          this.#report = data;
          this.#ready.resolve();
          return;
        }
        if (event === "retired" && typeof data.reason === "string") {
          this.#retire(data.reason);
          return;
        }
      } catch { /* Reject malformed helper output without logging its contents. */ }
      this.#retire("invalid-observation");
      child.stdin.end();
    });
  }

  requestScreenPermission(owner) {
    if (this.blocker !== null) throw Error("Desktop access unavailable");
    return this.#permission.request(owner);
  }

  async shutdown() {
    await this.#permission.shutdown();
    if (!this.#child) {
      this.#retire("unused");
      return;
    }
    if (!this.#child.stdin.writableEnded) this.#child.stdin.end();
    return this.#closed;
  }
}

module.exports = { PortalAdapter, blocker };
