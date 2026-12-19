"use strict";

const { spawn } = require("node:child_process");
const { existsSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const { permitted, persistentPermitted, onlineProfile, nativeDesktop } = require("./disposable.cjs");
const { principalSnapshot, samePrincipal } = require("./launch-preflight.cjs");

const helper = "/fixture/skydive-linux/portal-consent.py";
const backend = "/fixture/skydive-linux/xdg-desktop-portal-gnome";

// Only the test guest's pinned state mount. Each dispatch gets a distinct
// private directory. No response contents enter the renderer, stdout, the
// guest command channel or the milestone file.
function beginExchange(json, notify) {
  if (!persistentPermitted()) return;
  if (nativeDesktop) return process.env.CONDUX_SKYDIVE_DEBUG==="1" ?
    require("./native-trace.cjs").errorWriter() : undefined;
  const boot = readFileSync("/run/condux-guest-revision", "ascii").trim();
  const file = "/fixture/skydive-linux/DEVELOPMENT_REVISION";
  const revision = existsSync(file) ? readFileSync(file, "ascii").trim() : boot;
  const started = new Date().toISOString();
  const dir = mkdtempSync("/fixture-home/state/skydive-exchange-" + Date.now() + "-");
  const save = (name, value) => {
    try { writeFileSync(dir + "/" + name, value, { flag: "wx", mode: 0o600 }); }
    catch (error) { notify("record-failed"); throw error; }
  };
  save("request.json", json);
  save("start.json", JSON.stringify({ revision, boot, started, method: "POST" }));
  return {
    status(status) {
      save("status.json", JSON.stringify({ status, received: new Date().toISOString() }));
    },
    body(bytes) {
      save("response.body", bytes);
      notify("record-saved");
    },
  };
}

function offlineRequest() {
  const { DBUS_SESSION_BUS_ADDRESS, HOME, XDG_RUNTIME_DIR, WAYLAND_DISPLAY } = process.env;
  const child = spawn("/usr/bin/python3", ["-IB", helper], {
    env: { DBUS_SESSION_BUS_ADDRESS, HOME, XDG_RUNTIME_DIR, WAYLAND_DISPLAY, LANG: "C.UTF-8" },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise(resolve => {
    let failed = false;
    child.once("error", () => { failed = true; });
    child.stdin.on("error", () => { failed = true; });
    child.once("close", code => resolve(!failed && code === 0));
  });
  return { events: child.stdout, closed, cancel: () => child.stdin.end(),
    force() { if (child.exitCode === null) child.kill("SIGKILL"); } };
}

// One registration in the main process. There is no renderer, environment
// or session-client setter for a grant. Only the private portal helper can
// report a selection. A grant exists only for the lifetime of that helper.
class WindowAccess {
  #host;
  #entry;
  #job;
  #registering;
  #disposed = false;
  #result = "idle";
  #failure;

  constructor(host) { this.#host = host; }

  #capability() {
    if (!nativeDesktop && (!existsSync(helper) || !existsSync(backend))) return "missing-portal";
    if (!onlineProfile()) return permitted() ? "available" : "missing-portal";
    if (!persistentPermitted()) return "missing-portal";
    return this.#host.chooser?.state ?? "missing-portal";
  }

  #valid(entry) {
    if (!entry || this.#disposed || this.#entry !== entry || entry.lost.aborted) return false;
    try {
      const { connection, current, evaluations } = this.#host;
      return current() && evaluations.getReadyClient() === entry.evaluator &&
        connection.getConfirmedLoginSignal() === entry.binding.login &&
        connection.getPendingAccountChange() == null && connection.getConnectionState() === "connected" &&
        samePrincipal(entry.principal, connection);
    } catch { return false; }
  }

  current(login) {
    const entry = this.#entry;
    if (!this.#valid(entry) || entry.binding.login !== login) return undefined;
    return entry.binding;
  }

  // A failed start retires its binding. Show the status on the collapsed
  // launcher only while the very same login and publication own the window.
  lastStatus() {
    const failed = this.#failure;
    if (!failed) return;
    const {connection, evaluations} = this.#host;
    if (!this.#disposed && !failed.login.aborted && connection.getConfirmedLoginSignal() === failed.login &&
        evaluations.getReadyClient() === failed.evaluator && samePrincipal(failed.principal, connection))
      return failed.status;
    this.#failure = undefined;
  }

  // Called synchronously by the first revalidated Open. Never a renderer
  // method. A fresh operation must be inert until the user has granted
  // access and the real desktop owner asks to exchange an offer.
  bindFresh(login, principal, evaluator, revoked) {
    const { createDesktopOffer, getFetchWrapper, attachOffer, evaluations, connection, current } = this.#host;
    if (typeof createDesktopOffer !== "function" || typeof getFetchWrapper !== "function" ||
        !persistentPermitted() || this.#capability() !== "available") return;
    const owner = () => !this.#disposed && !revoked.aborted && !login.aborted && current() &&
      !!evaluator && evaluations.getReadyClient() === evaluator &&
      connection.getConfirmedLoginSignal() === login && connection.getPendingAccountChange() == null &&
      connection.getConnectionState() === "connected" && !!principal && samePrincipal(principal, connection);
    if (this.#registering || !owner()) throw Error("Window retired before registration");
    this.#failure = undefined;
    const wrapper = getFetchWrapper();
    if (typeof wrapper?.fetchAuthenticatedResponse !== "function") return;
    let assigned;
    const assertCurrent = () => {
      if (!assigned || !owner() || this.current(login) !== assigned || this.#capability() !== "available" ||
          !assigned.desktopGrant() || getFetchWrapper() !== wrapper)
        throw Error("No current approved desktop operation");
    };
    // No generic dispatch function. The product implementation must use
    // the host's ordinary wrapper with these exact constraints. Reading
    // the wrapper at construction time fails before any registration.
    const chooser = this.#host.chooser;
    const operation = createDesktopOffer(Object.freeze({
      get mabel() { return nativeDesktop && chooser?.mabelActive === true ? true : undefined; },
      get fetchWrapper() { assertCurrent(); return wrapper; },
      expectedPrincipal: Object.freeze({ accountId: principal.accountId, userId: principal.userId }),
      beginExchange: json => {
        assertCurrent();
        const notify = stage => this.#host.chooser?.report?.(stage);
        try { return beginExchange(json, notify); }
        catch { notify("record-failed"); }
      },
      revoked, assertCurrent, report: state => {
        if (/^http-[45][0-9]{2}$/.test(state) && owner() && assigned && this.current(login) === assigned)
          this.#failure = { login, evaluator, principal, status: Number(state.slice(5)) };
        this.#host.chooser?.report?.(state);
      },
    }));
    if (operation == null) return;
    if (operation.revoked !== revoked || typeof operation.request !== "function" || !owner())
      throw Error("Invalid desktop operation");
    this.#registering = revoked;
    try {
      const detach = attachOffer(login, operation);
      assigned = this.current(login);
      if (!assigned || !owner()) {
        detach();
        throw Error("Window retired during registration");
      }
      return assigned;
    } finally { this.#registering = undefined; }
  }

  // Called only by the trusted main-process client owner, never RPC.
  attach(login, client) {
    const { connection, lost, current, changed, evaluations } = this.#host;
    if (this.#disposed || !current() || !(login instanceof AbortSignal) || login.aborted ||
        connection.getConfirmedLoginSignal() !== login || connection.getPendingAccountChange() != null ||
        connection.getConnectionState() !== "connected" || !client ||
        !(client.revoked instanceof AbortSignal) || client.revoked.aborted || lost.aborted ||
        typeof client.exchange !== "function") throw Error("No current signed-in window");
    const principal = principalSnapshot(connection);
    if (!principal) throw Error("No confirmed principal");
    // Configuration is owned by a specific publication. Never carry an
    // operation into a new client, even on the same login. The ordinary
    // eligibility and policy checks still run independently before use.
    const evaluator = evaluations?.getReadyClient();
    if (!evaluator || evaluations.getClientForPrincipal(principal) !== evaluator ||
        evaluations.getReadyClient() !== evaluator || !samePrincipal(principal, connection))
      throw Error("No current configuration client");
    if (this.current(login)?.client === client) return this.#entry.detach;
    this.#entry?.detach();
    const retired = new AbortController();
    const lifetime = AbortSignal.any([login, lost, client.revoked, retired.signal]);
    const access = this;
    const entry = {
      principal, evaluator, lost: lifetime, detach: () => retired.abort(),
      binding: Object.freeze({
        login, client,
        onboardingComplete: () => this.#grant(entry) !== undefined,
        desktopGrant: () => this.#grant(entry),
        permissionState: () => {
          if (!this.#valid(entry)) return "unavailable";
          const state = this.#capability();
          return state === "available" ? this.#result : state;
        },
        get requestScreenPermission() {
          if (access.#valid(entry) && access.#capability() === "available")
            return owner => access.#request(entry, owner);
        },
      }),
    };
    this.#entry = entry;
    this.#result = "idle";
    lifetime.addEventListener("abort", () => {
      if (this.#entry !== entry) return;
      this.#entry = undefined;
      this.#job?.withdraw();
      changed();
    }, { once: true });
    // Registering inside the same revalidated Open must not invalidate
    // its own one-use revision. Loss and external registration still do.
    if (!this.#registering) changed();
    return entry.detach;
  }

  #grant(entry) {
    const job = this.#job;
    if (job && job.entry === entry && job.grant && !job.closing && !job.owner.aborted &&
        !job.grant.signal.aborted && this.#valid(entry)) return job.grant.signal;
    return undefined;
  }

  #request(entry, owner) {
    if (!this.#valid(entry) || owner.aborted || this.#capability() !== "available") {
      throw Error("Permission unavailable");
    }
    if (this.#job) throw Error("Permission already owned");
    const request = onlineProfile() ? this.#host.chooser.start(this.#host.home) : offlineRequest();
    const shown = Promise.withResolvers(), finished = Promise.withResolvers(), drained = Promise.withResolvers();
    const job = this.#job = { entry, owner, drained: drained.promise, closing: false };
    this.#result = "pending";
    let timer, closingTimer, index = 0, failed = false, declined = false, removed = false;
    const order = ["SESSION_CREATED", "SOURCES", "REQUEST_PENDING", nativeDesktop ? "AWAITING_PORTAL" : "PRESENTED"];
    const withdraw = job.withdraw = () => {
      if (job.closing) return;
      job.closing = true;
      clearTimeout(timer);
      job.grant?.abort();
      request.cancel();
      closingTimer = setTimeout(() => {
        failed = true;
        request.force();
      }, 6000);
      if (this.#entry === entry && !declined) this.#result = "unavailable";
    };
    const fail = () => { failed = true; withdraw(); };
    const deadline = ms => { clearTimeout(timer); timer = setTimeout(fail, ms); };
    deadline(105000);
    owner.addEventListener("abort", withdraw, { once: true });
    request.events.on("error", fail);
    createInterface({ input: request.events }).on("line", line => {
      try {
        if (line.length > 256) return fail();
        const frame = JSON.parse(line);
        if (!Array.isArray(frame) || frame.length !== 2) return fail();
        const [stage, data] = frame;
        if (!data || typeof data !== "object" || Array.isArray(data)) return fail();
        if (stage === "SESSION_CLOSED") {
          removed = data?.removed === true;
          withdraw();
          return;
        }
        if (stage === "REVOKED") return withdraw();
        if (job.closing || this.#job !== job || owner.aborted || !this.#valid(entry)) return withdraw();
        if (stage === "RESTORED" && (index === 2 || index === 3) && onlineProfile() &&
            persistentPermitted() && !Object.keys(data).length) {
          index = order.length;
          shown.resolve(true);
        } else if (index < order.length) {
          if (stage !== order[index++]) return fail();
          if ((stage === "SESSION_CREATED" || stage === "REQUEST_PENDING") && data.exported !== true) return fail();
          if (stage === "SOURCES" && data.monitorOnly !== true) return fail();
          if (stage === order.at(-1)) shown.resolve(true);
        } else if (Object.keys(data).length) return fail();
        else if (stage === "DECLINED" && !job.grant) {
          declined = true;
          this.#result = "declined";
          withdraw();
        } else if (stage === "SELECTED" && !job.grant && this.#capability() === "available") {
          job.grant = new AbortController();
          this.#result = "selected";
          finished.resolve({ status: "selected" });
          // Native library/overlay setup can block the first heartbeat.
          // A cancellation or owner change still withdraws immediately.
          deadline(nativeDesktop ? 15000 : 4000);
        } else if (stage === "FIRST_FRAME" && nativeDesktop && job.grant && !job.live) {
          job.live=true;
          deadline(4000);
        } else if (stage === "CURRENT" && job.grant) {
          deadline(nativeDesktop && !job.live ? 15000 : 4000);
        } else fail();
      } catch { fail(); }
    });
    request.closed.then(ok => {
      withdraw();
      clearTimeout(closingTimer);
      owner.removeEventListener("abort", withdraw);
      if (this.#job === job) this.#job = undefined;
      const clean = !failed && ok && removed;
      if (!clean && this.#entry === entry) this.#result = "unavailable";
      shown.resolve(false);
      finished.resolve({ status: clean && declined ? "cancelled" : "unavailable" });
      drained.resolve(clean);
    });
    return Object.freeze({ shown: shown.promise, finished: finished.promise });
  }

  async readyForLaunch() {
    const previous = this.#job;
    if (previous && (!previous.closing || !await previous.drained)) return false;
    return !this.#job && !this.#disposed && this.#capability() === "available";
  }

  async dispose() {
    this.#disposed = true;
    this.#failure = undefined;
    this.#entry?.detach();
    this.#job?.withdraw();
    if (this.#job && !await this.#job.drained) throw Error("Unconfirmed portal closure");
  }
}

module.exports = { WindowAccess };
