"use strict";

const { launcherPermitted, onlineProfile, persistentPermitted, voicePermitted, nativeDesktop } = require("./disposable.cjs");
const { PortalAdapter } = require("./portal-adapter.cjs");
const { WindowPreflight } = require("./launch-preflight.cjs");
const { WindowAccess } = require("./window-consent.cjs");
const { readFileSync } = require("node:fs");

// The isolated launcher must prove the renderer's own kernel isolation.
// Check only the active window process, never its command line or environment.
function sandboxedRenderer(origin, facts = {}) {
  // The original primary window sets isolation and disables Node but
  // omits sandbox at bootstrap offset 4028677. Reject explicit opt-out.
  // Prove isolation independently on the renderer's actual kernel task.
  try {
    const prefs = origin.getLastWebPreferences();
    facts.preference = !Object.hasOwn(prefs, "sandbox") ? "default" :
      prefs.sandbox === true ? "enabled" : "invalid";
    facts.noNode = prefs.nodeIntegration === false;
    facts.isolated = prefs.contextIsolation === true;
  } catch { facts.preferencesUnavailable = true; }
  try {
    const pid = origin.getOSProcessId();
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return false;
    const status = readFileSync(`/proc/${pid}/status`, "ascii");
    const parent = readFileSync("/proc/self/status", "ascii");
    const count = text => Number(/^Seccomp_filters:\s+(\d+)$/m.exec(text)?.[1]);
    const depth = text => /^NSpid:[ \t]+([0-9 \t]+)$/m.exec(text)?.[1].trim().split(/\s+/).length;
    facts.stable = origin.getOSProcessId() === pid;
    facts.filtered = /^Seccomp:\s+2$/m.test(status);
    facts.additionalFilter = count(status) > count(parent);
    facts.nestedPid = depth(status) > depth(parent);
    facts.noNewPrivileges = /^NoNewPrivs:\s+1$/m.test(status);
    facts.noCaps = /^CapEff:\s+0+$/m.test(status);
  } catch { facts.rendererUnavailable = true; }
  return !!((facts.preference === "enabled" || facts.preference === "default") &&
    facts.noNode && facts.isolated && facts.stable && facts.filtered &&
    facts.additionalFilter && facts.nestedPid && facts.noNewPrivileges && facts.noCaps);
}

function create(connection, onIdentity, evaluations, currentConnection, mode) {
  if (!launcherPermitted()) throw new Error("Disposable profile required");
  const online = onlineProfile();
  if (online && mode !== "launcher") throw Error("Interactive guest requires the ordinary launcher");
  const { LinuxCompanion } = require("./local-companion.mjs");
  const { WindowDesktop, verifyDisconnected, selectCalculatorTrial } = require("./window-desktop.mjs");
  const { LinuxSignallingClient, createDesktopOffer } = require("./connection/session.mjs");
  const portal = new PortalAdapter();
  const chooser = online ? require("./guest-consent.cjs").connect() : undefined;
  const diagnostic = mode === "diagnostic";
  const observe = mode === "observe";
  if (!diagnostic && !observe && mode !== "launcher") throw Error("Unknown companion build");
  const context = { connection, onIdentity, evaluations, currentConnection, windows: new Map(),
    portal, chooser, companion: new LinuxCompanion(portal), closed: false, diagnostic, online,
    WindowDesktop, verifyDisconnected, observe, clients: new WeakSet(), access: new Map(),
    drains: new Set(), drainFailed: false };
  // Only a first-party main-process producer can supply this operation.
  // It can arrive after a local open. Never treat a login or a gate as
  // the capability and never attach an operation obtained through RPC.
  if (online && !observe && !diagnostic) {
    // Only the staged, trusted product module can provide this constructor.
    // The ordinary signalling consumer alone cannot configure a request.
    if (typeof createDesktopOffer === "function") context.createDesktopOffer = createDesktopOffer;
    if (context.createDesktopOffer && persistentPermitted()) {
      const privateOwner = nativeDesktop ? null : require("./calculator-owner.cjs");
      if (voicePermitted()) context.openDesktop = (intent, end) => chooser.openDesktop(intent, end);
      else if (privateOwner?.available()) {
        if (privateOwner.clipsAvailable()) {
          context.selectCalculatorTrial = selectCalculatorTrial;
          context.validCalculatorObservation = require("./manual-trial.mjs").validCalculatorObservation;
          context.privateOwner = privateOwner;
        }
      }
    }
    const assigned = new WeakMap();
    context.attachOffer = (origin, login, authorizedOffer) => {
      if (!context.access.has(origin) || !authorizedOffer || authorizedOffer.revoked?.aborted !== false ||
          typeof authorizedOffer.request !== "function") throw Error("Signed-in operation unavailable");
      const client = assigned.get(authorizedOffer) ?? new LinuxSignallingClient(authorizedOffer);
      const detach = attachSignedInClient(context, origin, login, client);
      assigned.set(authorizedOffer, client);
      return detach;
    };
  }
  return context;
}

// Main-process handoff only. No IPC or renderer service can attach a client.
// The authentic client must be supplied by the normal signed-in integration.
function attachSignedInClient(context, origin, login, client) {
  const slot = context.access.get(origin);
  if (!slot || context.closed || context.observe || context.diagnostic || !launcherPermitted()) {
    throw Error("Window cannot accept a session client");
  }
  if (context.clients.has(client) && slot.current(login)?.client !== client) {
    throw Error("Session client already assigned");
  }
  const retire = slot.attach(login, client);
  context.clients.add(client);
  return retire;
}

function publish(context, origin, RpcTarget, app, connection, network, policy, onRelease, primary, getFetchWrapper) {
  const { currentConnection, windows } = context;
  if (!launcherPermitted() || context.closed || origin.isDestroyed() || context.connection !== connection) {
    throw new Error("Invalid window owner");
  }
  windows.get(origin)?.();
  let detach, last, inspected = false, unavailable = false;
  const owns = () => !context.closed && !context.portal.lost.aborted && !origin.isDestroyed() &&
    windows.get(origin) === detach && currentConnection() === connection &&
    (!context.online || (!app.commandLine.hasSwitch("no-sandbox") && sandboxedRenderer(origin)));
  let access;
  const interactive = context.online && !context.observe && !context.diagnostic &&
    typeof context.createDesktopOffer === "function" && typeof getFetchWrapper === "function";
  const foreground = interactive ? () => owns() && primary() && origin.isFocused() : undefined;
  const invite = nativeDesktop && interactive && process.env.CONDUX_SKYDIVE_CHANNEL === "preview"
    ? require("./community.cjs").invitation(origin, foreground, url => require("electron").shell.openExternal(url))
    : undefined;
  function userStop() {
    let ticket;
    try {
      if (invite && guard.view()?.session === "app-ready") ticket = context.chooser?.stopTicket();
    } catch { /* The invitation must never block Stop. */ }
    const stopping = guard.stop();
    if (ticket) void invite.afterStop(stopping, ticket);
    return stopping;
  }
  const capture = interactive && voicePermitted() ?
    require("./browser-microphone.cjs").createBrowserCapture(origin, foreground,
      stage => context.chooser?.report?.("mic-" + stage)) : undefined;
  const home = nativeDesktop && capture && process.env.CONDUX_SKYDIVE_MABEL && require("./mabel.cjs").enabled()
    ? require("./mabel-home.cjs").attach(origin, () => owns() && primary(), context.chooser?.trace) : undefined;
  const desktop = new context.WindowDesktop(primary, login => access?.current(login),
    interactive ? (stamp, text, signal) => require("./visible-label.cjs").verifyLabel(origin,
      () => owns() && primary() && guard.view()?.session === "app-ready", stamp, text, signal) : undefined,
    foreground, capture, capture ? intent => context.openDesktop(intent, () => {
      if (!intent.aborted && owns()) void userStop().finally(() => guard.invalidate());
    }) : undefined);
  const usage=nativeDesktop && capture ? require("./usage.cjs").monitor({
    getFetchWrapper,ledgers:context.usageLedgers??=new WeakMap(),
    current:owner=>access?.current(owner.login)===owner.binding,
    stop:async owner=>{
      if (!owner.signal.aborted && owns()) {
        try { await guard.stop(); } finally { guard.invalidate(); }
      }
    },
    openExternal:url=>require("electron").shell.openExternal(url),
  }) : undefined;
  const guard = new WindowPreflight({
    mabelActive: () => context.chooser?.mabelActive,
    desktop, portal: context.portal, nativeDesktop: !!nativeDesktop,
    connection, onIdentity: context.onIdentity, evaluations: context.evaluations, network, policy,
    companion: context.companion,
    bindFresh: context.online && !context.observe && !context.diagnostic ?
      (login, principal, evaluator, lifetime) => access?.bindFresh(login, principal, evaluator, lifetime) : undefined,
    openManaged: context.online && !context.observe && !context.diagnostic ?
      (owner, login, binding) => desktop.openManaged(context.companion, owner, login, binding) : undefined,
    dependency: () => context.chooser?.state ?? "missing-portal",
    lastStatus: () => access?.lastStatus(),
    selectPair: interactive && context.privateOwner ?
      (owner, choice) => context.privateOwner.selectPair(context, origin, owner,
        { ...choice, current: () => persistentPermitted() && choice.current() }) : undefined,
    owns,
    // Independently check Chromium's transient user activation in an
    // isolated world. Never enable synthetic user gestures on this call.
    // The system portal itself remains the only consent dialog.
    fieldFocused: foreground, voiceDesktop: !!context.openDesktop,
    reserveLaunch: nativeDesktop && capture ? signal => capture.reserveLaunch(signal) : undefined,
    authorizeUsage: usage?.authorize,
    confirmTextGesture: nativeDesktop && interactive ? async signal=>{
      if (!foreground() || signal.aborted) return false;
      const active=await origin.executeJavaScriptInIsolatedWorld(10331,[{code:
        'navigator.userActivation.isActive && document.hasFocus() && document.activeElement?.matches("aside[data-condux-skydive][data-typing]")'}],false);
      return active===true && foreground() && !signal.aborted;
    }:undefined,
    waitForLaunch: async signal => !signal.aborted && await access.readyForLaunch() &&
      await context.companion.readyForLaunch() && !signal.aborted,
    waitForFocus: signal => new Promise(resolve => {
      // The system chooser takes focus. Resume only in this same foreground
      // window, and never focus it programmatically.
      const finish = () => {
        clearTimeout(timer);
        origin.removeListener("focus",finish);
        signal.removeEventListener("abort",finish);
        resolve(!signal.aborted && foreground?.() === true);
      };
      const timer = setTimeout(finish,5000);
      if (signal.aborted || foreground?.()) return finish();
      origin.once("focus",finish);
      signal.addEventListener("abort",finish,{once:true});
    }),
    confirmGesture: context.online ? async signal => {
      if (!owns() || !primary() || signal.aborted || !origin.isFocused()) return false;
      const active = await origin.executeJavaScriptInIsolatedWorld(10331, [
        { code: "navigator.userActivation.isActive && document.hasFocus()" },
      ], false);
      return active === true && !signal.aborted && owns() && primary() && origin.isFocused();
    } : undefined,
    audit: result => {
      if (invite && result.phase === "text-send" && result.result === "submitted")
        context.chooser?.report?.("text-submitted");
      if(nativeDesktop)context.chooser?.trace(result.phase==="availability"?"availability":"preflight",result);
      if (context.observe) last = result;
      if (interactive && result.phase === "launch" && result.visible)
        context.chooser?.report?.(result.result === "local-setup" ? "local-only" : "opened");
      if (interactive && result.result === "generated-voice-started")
        context.chooser?.report?.("voice-started");
      // Report lifecycle only. The guest launcher never receives samples,
      // a permission object, or a mechanism to start a capture.
      if (interactive && capture && result.result === "microphone-ready")
        context.chooser?.report?.("mic-ready");
      if (interactive && capture && result.phase === "microphone") {
        const grant = capture.microphoneGrant;
        if (result.result === "microphone-started" && grant && !grant.aborted) {
          grant.addEventListener("abort", () => context.chooser?.report?.("mic-closed"), { once: true });
          context.chooser?.report?.("mic-live");
        } else context.chooser?.report?.("mic-unavailable");
      }
      if (context.diagnostic) console.log("CONDUX_PREFLIGHT", JSON.stringify(result));
    },
  });
  if (!context.diagnostic && !context.observe) {
    access = new WindowAccess({
      home, chooser: context.chooser, evaluations: context.evaluations,
      createDesktopOffer: context.createDesktopOffer, getFetchWrapper,
      attachOffer: (login, operation) => context.attachOffer(origin, login, operation),
      connection, lost: context.portal.lost, changed: () => guard.bindingChanged(),
      current: () => owns() && primary() && network.isUnrestricted() === true &&
        !app.commandLine.hasSwitch("no-sandbox") && sandboxedRenderer(origin),
    });
    context.access.set(origin, access);
  }
  const invalidate = () => {
    const hadRevision = guard.invalidate();
    console.log("CONDUX_PREFLIGHT_ACCESS_LOST", JSON.stringify({ hadRevision }));
  };
  context.portal.lost.addEventListener("abort", invalidate, { once: true });
  const blur = () => {
    if (capture?.microphoneGrant) context.chooser?.trace?.("guest-focus-left");
    guard.hideGeneratedField();
    desktop.dismissTrial();
  };
  if (interactive) origin.on("blur", blur);
  function release() {
    if (windows.get(origin) !== detach) return;
    windows.delete(origin);
    context.portal.lost.removeEventListener("abort", invalidate);
    if (interactive) origin.removeListener("blur", blur);
    home?.dispose();
    invite?.cancel();
    usage?.dispose();
    capture?.dispose();
    guard.dispose();
    if (access) {
      context.access.delete(origin);
      const draining = access.dispose().catch(() => { context.drainFailed = true; })
        .finally(() => context.drains.delete(draining));
      context.drains.add(draining);
    }
    console.log("CONDUX_PREFLIGHT_RELEASED");
  }
  // The host lifetime hook detaches itself on main-frame navigation,
  // renderer loss or destruction. Replacing a target also releases the old hook.
  detach = onRelease(origin, release);
  windows.set(origin, detach);
  console.log("CONDUX_PREFLIGHT_BOUND");
  if (nativeDesktop) console.log("CONDUX_SKYDIVE_HOST_ATTACHED");
  class Availability extends RpcTarget {
    async desktopAccess() {
      if (nativeDesktop && !inspected) {
        inspected = true;
        const facts = {};
        if (sandboxedRenderer(origin, facts)) console.log("CONDUX_SKYDIVE_RENDERER_READY");
        else console.warn("CONDUX_SKYDIVE_SANDBOX", JSON.stringify(facts));
      }
      if (windows.get(origin) !== detach || !launcherPermitted()) throw new Error("Stale window");
      const status = await context.companion.desktopAccess();
      if(nativeDesktop)context.chooser?.trace("desktop-capabilities",{state:status.blocker??"available"});
      if (windows.get(origin) !== detach) throw new Error("Window retired during discovery");
      if (context.diagnostic || context.observe) console.log("CONDUX_PREFLIGHT_PORTAL", JSON.stringify(status));
      return { blocker: status.blocker, consent: status.consent };
    }
    async availability() {
      unavailable=false;
      const result=await guard.availability();
      unavailable=result.visible===false && !!result.notice;
      home?.update(result.visible===true);
      return result;
    }
    async restartApp() {
      if (!nativeDesktop || !interactive) return false;
      const idle=()=>unavailable && foreground() && launcherPermitted() &&
        context.companion.state.session==="closed" && !desktop.active && !guard.view();
      if (!idle() || !await context.companion.readyForLaunch()) return false;
      return require("./app-restart.cjs").requestRestart(app,origin,idle);
    }
    watch(epoch) {
      // The launcher enters its notification wait *after* rendering a state.
      // The sandbox check is passive. It cannot issue a launch or UI command.
      if (context.observe && !inspected && epoch >= 0 && last?.phase === "availability" &&
          last.account === "signed-out" && !last.visible && last.gateReads === 0) {
        inspected = true;
        setImmediate(async () => {
          const facts = {};
          try {
            await context.verifyDisconnected();
            facts.missingClient = true;
            facts.empty = await origin.executeJavaScript('document.querySelector("[data-condux-skydive]") === null') === true;
            facts.primary = primary() === true;
            facts.hidden = guard.view() === null;
            facts.unopened = context.companion.state.openRequests === 0;
            facts.normalSandbox = !app.commandLine.hasSwitch("no-sandbox");
            if (!sandboxedRenderer(origin, facts) || !facts.empty || !facts.primary ||
                !facts.hidden || !facts.unopened || !facts.normalSandbox) throw Error("Unverified renderer sandbox");
            console.log("CONDUX_PREFLIGHT_RENDERER", JSON.stringify(facts));
            console.log("CONDUX_PREFLIGHT_SANDBOXED", JSON.stringify({
              signedOut: true, hidden: true, sandbox: true, isolated: true, rendererFilter: true, missingClient: true,
            }));
          } catch { console.log("CONDUX_PREFLIGHT_SANDBOXED_FAILED", JSON.stringify(facts)); }
          finally { app.quit(); }
        });
      }
      return guard.watch(epoch);
    }
    checkLaunch(revision) { return guard.checkLaunch(revision); }
    startVoice() { invite?.cancel(); return guard.startVoice(); }
    startText() { invite?.cancel(); return guard.startText(); }
    sendText(draft) { return guard.sendText(draft); }
    voiceProgress() { return guard.voiceProgress(); }
    view() {
      const view = guard.view(true);
      if (view && capture) return {...view, guestDesktop: true, nativeDesktop: !!nativeDesktop, micSupported: capture.available};
      return view;
    }
    setup(revision) { return guard.requestScreenPermission(revision); }
    startSyntheticVoice(revision) { return guard.startSyntheticVoice(revision); }
    chooseVoicePair(revision, step) { return guard.chooseVoicePair(revision, step); }
    startMicrophone(revision) { return guard.startMicrophone(revision); }
    connectForMicrophone(revision) { return guard.connectForMicrophone(revision); }
    startManualVoice(revision, step) { return guard.startManualVoice(revision, step); }
    showGeneratedField() { return guard.showGeneratedField(); }
    hideGeneratedField() { guard.hideGeneratedField(); }
    submit(revision, text) { return guard.submit(revision, text); }
    editLocal(editId, text) { return guard.editLocal(editId, text); }
    stop() { return userStop(); }
    cancel() { guard.revoke(); }
  }

  const services = { mediaTransportPolicy: policy, linuxCompanionAvailability: new Availability() };
  if (!context.diagnostic) return services;
  const completion = require("./launch-diagnostic.cjs")(context, origin, RpcTarget, app, guard, detach, primary);
  return { ...services, conduxPreflightCompletion: completion };
}

async function dispose(context) {
  context.closed = true;
  for (const release of context.windows.values()) release();
  try { await context.companion.shutdown(); }
  finally {
    await Promise.all(context.drains);
    context.chooser?.stop();
    await context.portal.shutdown();
  }
  if (context.drainFailed) throw Error("Native portal teardown failed");
  console.log("CONDUX_PREFLIGHT_DISPOSED", context.windows.size);
}

module.exports = { create, publish, dispose, attachSignedInClient };
