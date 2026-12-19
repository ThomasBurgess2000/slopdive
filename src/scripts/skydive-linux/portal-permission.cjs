"use strict";

const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { existsSync } = require("node:fs");
const { permitted } = require("./disposable.cjs");

const helper = "/fixture/skydive-linux/portal-request.py";

// A pending OS request has one owner. Its only input is EOF, meaning
// withdraw. No stream, restore token or positive grant can be returned.
class ScreenPermission {
  #pending;
  #closed = false;
  #lost;
  constructor(lost) { this.#lost = lost; }

  request(owner) {
    if (this.#closed || this.#lost.aborted || owner.aborted || !permitted() || !existsSync(helper)) {
      throw Error("Permission request unavailable");
    }
    if (this.#pending) {
      if (this.#pending.owner !== owner || this.#pending.closing) throw Error("Permission request busy");
      return this.#pending.ticket;
    }
    const { DBUS_SESSION_BUS_ADDRESS, HOME, XDG_RUNTIME_DIR, WAYLAND_DISPLAY } = process.env;
    const child = spawn("/usr/bin/python3", ["-IB", helper], {
      env: { DBUS_SESSION_BUS_ADDRESS, HOME, XDG_RUNTIME_DIR, WAYLAND_DISPLAY, LANG: "C.UTF-8" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const shown = Promise.withResolvers();
    const done = Promise.withResolvers();
    const events = [];
    const ticket = Object.freeze({ shown: shown.promise, finished: done.promise });
    const pending = this.#pending = { owner, ticket, closing: false };
    const cancel = () => {
      if (pending.closing) return;
      pending.closing = true;
      child.stdin.end();
    };
    pending.cancel = cancel;
    const order = ["SESSION_CREATED", "SOURCES", "REQUEST_PENDING", "CHOOSER",
      "REQUEST_CLOSED", "CANCELLED", "SESSION_CLOSED"];
    let failed = false;
    const fail = () => { failed = true; cancel(); };
    const timeout = setTimeout(fail, 8000);
    child.once("error", fail);
    child.stdin.on("error", fail);
    owner.addEventListener("abort", cancel, { once: true });
    this.#lost.addEventListener("abort", cancel, { once: true });
    createInterface({ input: child.stdout }).on("line", line => {
      try {
        const [stage, data] = JSON.parse(line);
        if (stage !== order[events.length] || !data || typeof data !== "object") return fail();
        events.push([stage, data]);
        if (stage === "CHOOSER") shown.resolve(data.visible === true && data.backendMatched === true);
        if (stage === "CANCELLED" && (!pending.closing || data.byCaller !== true ||
            !["none", "cancelled"].includes(data.startResponse))) fail();
        if (stage === "SESSION_CLOSED" && data.removed !== true) fail();
      } catch { fail(); }
    });
    child.once("close", code => {
      clearTimeout(timeout);
      owner.removeEventListener("abort", cancel);
      this.#lost.removeEventListener("abort", cancel);
      if (this.#pending === pending) this.#pending = undefined;
      shown.resolve(false);
      const cancelled = !failed && code === 0 && pending.closing && events.length === order.length;
      done.resolve({ status: cancelled ? "cancelled" : "unavailable", events });
    });
    return ticket;
  }

  async shutdown() {
    this.#closed = true;
    const pending = this.#pending;
    if (pending) {
      pending.cancel();
      await pending.ticket.finished;
    }
  }
}

module.exports = { ScreenPermission };
