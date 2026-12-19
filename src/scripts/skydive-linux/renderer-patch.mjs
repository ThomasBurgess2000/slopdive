import { createLauncher, launcherLayout, draftFeedback, paintGeneratedStrip } from "./launcher-ui.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { rewriteMatchingAsarFiles, assertAsarJavaScriptSyntax } from "../asar-patch.mjs";
import microphone from "./browser-microphone.cjs";

export const macHash = "1e1290b835735baed2759f63a8c9deaacf1d25755ce2c1a8babe89abecec3917";
export const linuxHash = "326150c70041b600da85ab498a1da9eef7e52066f98d003b43a2eb3dd8c5225d";
const member = "webview/assets/348410.a5575df165.js";
const worklet = "webview/" + microphone.audioModule;
const sidebar = "webview/assets/async/832345.f4d66994e4.js";

// Mac 26.1212.21740 webview.asar, absolute byte ranges. No upstream code is stored here.
// 96686.93cdeb83d5.js (onClick), 276681.9a38b12394.js (geometry, dispatch).
const ranges = [
  [269940054, 52, "a89237b0fa6a108aa684c27f08551069a818a817447efc5993d9814689f0b6a9"],
  [67699110, 168, "02717d41043a180fdef3434eccfcbe91f97c72265752a3a0d0651931ff0cb659"],
  [67700592, 59, "fa72e171fea263946d1ce0070add2abe682a7d49086b22a685ee5f126e5b82b4"],
];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

export function extract(bytes) {
  const compact = bytes.length === ranges.reduce((sum, [, size]) => sum + size, 0);
  if (!compact) assert.equal(sha(bytes), macHash, "Unsupported Mac renderer");
  let cursor = 0;
  return ranges.map(([offset, size, hash]) => {
    const start = compact ? cursor : offset;
    cursor += size;
    const body = bytes.subarray(start, start + size);
    assert.equal(sha(body), hash, "Unsupported Mac function");
    return body.toString("utf8");
  });
}

// Serialized into the disposable Linux renderer. B, S, Z and e are the lexical
// bindings of the original compiled callbacks. No production service is invoked.
async function exercise(services, lifecycle, localMedia) {
  const target = services?.conduxSkydiveFixture;
  if (!target) return;
  try {
    const mode = await target.claim(services.nightlyCompanion == null);
    if (!mode) return;
    const S = { $: MEASURE_FUNCTION };
    const mutation = e => (DISPATCH_FUNCTION);
    const button = document.createElement("button");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("data-no-autosize", "");
    svg.style.cssText = "position:fixed;left:40px;top:50px;width:24px;height:24px";
    button.style.cssText = "position:fixed;opacity:0;pointer-events:none;left:0;top:0";
    button.type = "button";
    button.tabIndex = -1;
    button.append(svg);
    async function press(implementation, Z) {
      let pending;
      const B = args => { pending = mutation(implementation)(args); };
      button.addEventListener("click", CLICK_FUNCTION, { once: true });
      button.click();
      if (!pending) throw Error("No renderer dispatch");
      await pending;
    }
    try {
      if (lifecycle) {
        await (SESSION_FLOW)(target, button, svg, press, mode, localMedia, S.$);
        await target.quit();
        return;
      }
      document.documentElement.append(button);
      await press(undefined, "closed");
      if (await target.current() !== "closed") throw Error("Unbound dispatch changed state");
      await press(target, "closed");
      if (await target.current() !== "working") throw Error("Peer did not start");
      if (mode === "stop") {
        await press(target, "working");
        if (await target.current() !== "closed") throw Error("Peer did not stop");
      }
    } finally {
      button.remove();
    }
    await target.quit();
  } catch (error) {
    await target.problem(String(error).slice(0, 200));
  }
}

// The stock test element has no visible state. Reveal that same button only
// in the disposable lifecycle test. Use the real target state for every click.
async function sessionFlow(target, button, svg, press, mode, localMedia, measure) {
  const panel = document.createElement("aside");
  panel.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:24px;top:24px;" +
    "width:400px;height:76px;background:#fff;border-radius:12px;box-shadow:0 3px 14px #0003";
  const root = panel.attachShadow({ mode: "open" });
  const heading = document.createElement("div");
  heading.textContent = "OFFLINE SESSION TEST";
  heading.style.cssText = "position:fixed;left:170px;top:37px;font:bold 11px/16px sans-serif;" +
    "letter-spacing:1.2px;color:#526278";
  const dot = document.createElement("span");
  dot.style.cssText = "position:fixed;left:170px;top:66px;width:10px;height:10px;border-radius:50%";
  const status = document.createElement("output");
  status.style.cssText = "position:fixed;left:188px;top:58px;color:#15243a;font:bold 16px/26px sans-serif";
  button.style.cssText = "position:fixed;left:36px;top:40px;width:112px;height:44px;padding:0 0 0 20px;" +
    "background:#183154;color:white;font:bold 16px sans-serif;border:0;border-radius:8px;cursor:pointer";
  const icon = document.createElementNS(svg.namespaceURI, "path");
  icon.setAttribute("fill", "white");
  svg.append(icon);
  const label = document.createElement("span");
  button.append(label);
  root.append(button, heading, dot, status);
  let canvas, meter, interrupt;
  if (localMedia) {
    panel.style.height = "172px";
    heading.textContent = "LOCAL MEDIA TEST";
    canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 72;
    canvas.style.cssText = "position:fixed;left:36px;top:104px;background:#e2e8f0";
    meter = document.createElement("output");
    meter.style.cssText = "position:fixed;left:184px;top:106px;color:#273851;font:14px/22px monospace";
    interrupt = document.createElement("button");
    interrupt.type = "button";
    interrupt.style.cssText = "position:fixed;left:184px;top:142px;width:172px;height:34px;" +
      "color:white;font:bold 14px sans-serif;border:0;border-radius:7px;cursor:pointer";
    interrupt.textContent = "Interrupt";
    root.append(canvas, meter, interrupt);
  }
  document.documentElement.append(panel);

  async function paint() {
    const { launcher, state, muted, preview, media } = await target.status();
    const running = launcher === "working";
    const names = { closed: "Closed", starting: "Starting", "transport-ready": "Transport ready", "app-ready": "Ready" };
    if (localMedia) {
      names["app-ready"] = "Streaming";
      interrupt.disabled = !media || muted;
      interrupt.style.background = interrupt.disabled ? "#778498" : "#bc4317";
      meter.textContent = media ? (media.peak ? media.hz + " Hz · Peak " + media.peak : "Silent · Peak 0") : "Audio idle";
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, 128, 72);
      if (preview) {
        const pixels = atob(preview);
        const frame = ctx.createImageData(128, 72);
        for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
          frame.data[j] = pixels.charCodeAt(i);
          frame.data[j + 1] = pixels.charCodeAt(i + 1);
          frame.data[j + 2] = pixels.charCodeAt(i + 2);
          frame.data[j + 3] = 255;
        }
        ctx.putImageData(frame, 0, 0);
      }
    }
    label.textContent = running ? "Stop" : "Start";
    icon.setAttribute("d", running ? "M6 6h12v12H6Z" : "M7 4l13 8-13 8Z");
    status.textContent = names[state] + (muted ? " · Muted" : "");
    dot.style.background = muted ? "#df5b12" : state === "app-ready" ? "#00865b"
      : running ? "#1677aa" : "#64748b";
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (document.visibilityState !== "visible" || document.elementFromPoint(90, 62) !== panel ||
        !button.contains(root.elementFromPoint(90, 62)) || root.elementFromPoint(195, 71) !== status ||
        status.getBoundingClientRect().right > 424 || !button.checkVisibility({ opacityProperty: true })) {
      throw Error("Offline control or status is hidden, covered or clipped");
    }
    if (localMedia && (root.elementFromPoint(270, 159) !== interrupt ||
        root.elementFromPoint(90, 130) !== canvas || root.elementFromPoint(188, 115) !== meter)) {
      throw Error("Media controls obscured");
    }
    await target.painted({ action: label.innerText, text: status.innerText,
      ...(localMedia ? { meter: meter.innerText, canInterrupt: !interrupt.disabled } : {}) });
    return launcher;
  }

  try {
    await press(undefined, "closed");
    let launcher = await paint();
    for (let attempt = 0; attempt < 2; attempt++) {
      await press(target, launcher);
      await paint();
      await target.advance();
      await paint();
      await target.advance();
      launcher = await paint();
      if (localMedia) {
        for (let i = 0; i < 3; i++) {
          await target.refresh();
          await paint();
        }
        if (attempt === 0) {
          let pending;
          interrupt.addEventListener("click", e => { pending = target.interrupt(measure(e.currentTarget)); },
            { once: true });
          interrupt.click();
          if (!pending) throw Error("Interrupt never reached the renderer control");
          await pending;
          await paint();
          for (let i = 0; i < 2; i++) {
            await target.refresh();
            await paint();
          }
        }
      }
      if (attempt === 0 || mode === "stop") {
        await press(target, launcher);
        launcher = await paint();
      }
    }
  } finally {
    panel.remove();
  }
}

export async function patchStagedRenderer(archivePath, macPath, lifecycle = false, localMedia = false) {
  const [click, measure, dispatch] = extract(await readFile(macPath));
  const test = exercise.toString()
    .replace("CLICK_FUNCTION", () => click)
    .replace("MEASURE_FUNCTION", () => measure)
    .replace("DISPATCH_FUNCTION", () => dispatch)
    .replace("SESSION_FLOW", () => lifecycle ? sessionFlow.toString() : "undefined");
  return patchServiceConsumer(archivePath, `(${test})(e,${lifecycle},${localMedia})`);
}

// Read-only diagnostic consumer of the real window service. No test button,
// launch affordance, identity, policy or visibility flag is injected.
async function inspectAvailability(services, launcher) {
  const target = services?.linuxCompanionAvailability;
  if (!target) return;
  let ok = false;
  try {
    if (services.nightlyCompanion != null || services.conduxSkydiveFixture != null ||
        services.systemPermissions != null) return;
    await services.conduxPreflightCompletion.verifyConnection();
    const hidden = result => result.visible === false && result.status === "unavailable" && launcher.absent();
    const snapshot = async () => {
      for (let i = 0; i < 20; i++) {
        const state = await launcher.refresh();
        if (hidden(state) && typeof state.revision === "string") return state;
        if (!["unknown", "stale"].includes(state.status) || state.visible !== false) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error("No current window");
    };
    const portal = await target.desktopAccess();
    if (portal.consent !== "not-requested") return;
    const first = await snapshot();
    await target.cancel();
    const old = await target.checkLaunch(first.revision);
    if (old.visible !== false || old.status !== "stale") return;
    const second = await snapshot();
    if (second.revision === first.revision || !hidden(await target.checkLaunch(second.revision))) return;
    const replay = await target.checkLaunch(second.revision);
    if (replay.visible !== false || replay.status !== "stale") return;
    // Another user intent gets a fresh host decision. Never reuse a ticket.
    const again = await snapshot();
    if (again.revision === second.revision || !hidden(await target.checkLaunch(again.revision))) return;
    const pending = await snapshot();
    const epoch = await target.watch(-1);
    if (!Number.isSafeInteger(epoch)) return;
    const loss = target.watch(epoch);
    if (!await services.conduxPreflightCompletion.disconnectObserver() || await loss !== null) return;
    const lost = await target.checkLaunch(pending.revision);
    const retired = await target.availability();
    ok = lost.status === "stale" && lost.visible === false && retired.status === "stale" &&
      retired.visible === false && retired.revision == null;
  } finally {
    await services.conduxPreflightCompletion.finish(ok && launcher.absent());
  }
}

// Serialized with the pinned footer. Use its existing React provider, the
// same refresh operation as Dot, and Codex's normal values_updated publisher.
// No account, settings payload or client object leaves this component.
export function useAvailabilityRefresh(useClient, useEffect, bind) {
  const client=useClient();
  useEffect(()=>bind(async()=>{
    if (client?.loadingStatus!=="Ready" || typeof client.refreshValuesAsync!=="function") return false;
    const result=await client.refreshValuesAsync({timeoutMs:2000});
    return result?.success===true;
  }),[client]);
}

// Scoped to one renderer's app-services module. An older unmount must
// never unregister a newer footer or return a result for its successor.
export function availabilityBridge() {
  let current;
  return {
    bind(callback) {
      current=callback;
      return ()=>{if(current===callback)current=undefined;};
    },
    async refresh() {
      const read=current;
      if (!read) return false;
      try {return await read()===true && read===current;}
      catch {return false;}
    },
  };
}

export async function patchPreflightRenderer(archivePath, launcherOnly = false, desktop = false) {
  const { maximumDraftBytes } = await import("./connection/outgoing.mts");
  assert.ok(Number.isSafeInteger(maximumDraftBytes) && maximumDraftBytes > 0);
  const run = launcherOnly ? "ui.start().catch(()=>{})" : `(${inspectAvailability.toString()})(services,ui)`;
  return patchServiceConsumer(archivePath,
    `(services=>{const target=services?.linuxCompanionAvailability;if(!target)return;const ui=(${createLauncher.toString()})(target,${launcherLayout.toString()},${draftFeedback.toString()},${maximumDraftBytes},${paintGeneratedStrip.toString()}${desktop?",typeof skydiveAccess!==\"undefined\"?skydiveAccess.refresh:undefined":""});return ${run}})(e)`, desktop);
}

async function patchServiceConsumer(archivePath, invocation, desktop = false) {
  const original = "setAppServices:function(e){f=e}";
  const seam = "leading:c,trailing:(0,r.jsxs)(r.Fragment,{children:[d,h]})";
  const newerService="setAppServices:function(e){c=e}";
  const newerSeam="leading:c,trailing:(0,a.jsxs)(a.Fragment,{children:[d,p]})";
  const targets = new Map();
  function select({filePath, content}) {
    if (!/^webview\/assets\/.*\.js$/.test(filePath)) return false;
    const role = filePath === worklet ? "audio" :
      (desktop ? content.includes(seam)||content.includes(newerSeam) : filePath === sidebar) ? "sidebar" :
      (desktop ? content.includes(original)||content.includes(newerService) : filePath === member) ? "services" : null;
    if (!role) return false;
    if (targets.has(role)) throw Error("Ambiguous Skydive integration point: " + role);
    targets.set(role, filePath);
    return true;
  }
  const patched = await rewriteMatchingAsarFiles({
    archivePath,
    shouldRewrite: select,
    validateMatchedPaths() {
      for (const role of (desktop ? ["audio","services","sidebar"] : ["services"]))
        if (!targets.has(role)) throw Error("Missing Skydive integration point: " + role);
    },
    rewrite: ({ filePath, content }) => {
      if (filePath === targets.get("sidebar")) {
        if (desktop && content.includes(newerSeam)) {
          assert.equal(sha(content),"c6c79b80004603b7651b52321619bee35e58167bc7dedf1f54ffb115d1f15e32");
          const footer="function gj(e){let t,n,i,l=(0,r.c)(11),{hideUpdate:o,profile:c,usage:d}=e,";
          const originalSource=content.toString("utf8");
          for (const site of [footer,'rl=n("hZax")','e_=n("GaA7")'])
            assert.equal(originalSource.split(site).length,2,"Unexpected availability provider binding");
          // Keep the hook in module scope. Local names inside gj shadow
          // the imports for React (c) and the app services (e_).
          const source=originalSource.replace(footer,()=>
            'function useSkydiveAccess(){('+useAvailabilityRefresh.toString()+')(rl.A,c.useEffect,e_.bindSkydiveAccess)}'+
            footer.replace("gj(e){","gj(e){useSkydiveAccess();"));
          assert.equal(source.split(newerSeam).length,2);
          return {changed:true,content:Buffer.from(source.replace(newerSeam,
            'leading:c,trailing:(0,a.jsxs)(a.Fragment,{children:[d,p,(0,a.jsx)("span",{"data-skydive-anchor":"",style:{flexShrink:0}})]})'))};
        }
        if (!desktop) assert.equal(sha(content), "6d2c7fc24ca84a6a688d861535360015c23d877c65dc59ad2a0e0b835cfc81e1");
        // The Mac 96686 footer appends its icon to the profile row, after
        // the update or usage item. Anchor it in the equivalent Linux row.
        const source = content.toString("utf8");
        assert.equal(source.split(seam).length, 2);
        return { changed:true, content:Buffer.from(source.replace(seam,
          'leading:c,trailing:(0,r.jsxs)(r.Fragment,{children:[d,h,(0,r.jsx)("span",{"data-skydive-anchor":"",style:{flexShrink:0}})]})')) };
      }
      if (filePath === worklet) {
        assert.equal(sha(content), "73deff18f7885ae5f0f797f06df437fb345f5e28bdcea9aa8df55d17e927bc43");
        // Retain the original processor. Registering a separate processor
        // class opens no source or audio context. No CSP changes.
        const extra = Buffer.from("\n;(" + microphone.processor.toString() + ")();\n");
        return { changed: true, content: Buffer.concat([content, extra]) };
      }
      let source = content.toString("utf8");
      const setter=desktop && source.includes(newerService)?newerService:original;
      if (setter===newerService) {
        // Same setter, different chunk references and source map in 40051.
        const expected={
          "webview/assets/348410.6fa0fbf1ef.js":"7396a247ff69fa6ecd6ac48a410d6d6a522842de315955daea2a1e1f607e62bd",
          "webview/assets/348410.d72f20ed96.js":"f9672db867f053d87d01fd65a0a0b259badbb17c040c7a5bb317eedc2bd6c806",
        };
        assert.equal(sha(content),expected[filePath],"Unexpected native service setter member");
        const service="GaA7(e,a,d){let f,c;d.r(a),d.d(a,{appHost:()=>f,appServices:()=>c},{setAppHost:";
        assert.equal(source.split(service).length,2,"Unexpected app services module");
        source=source.replace(service,()=>service
          .replace("let f,c;", "let f,c;const skydiveAccess=("+availabilityBridge.toString()+")();")
          .replace("{setAppHost:", "{bindSkydiveAccess:skydiveAccess.bind,setAppHost:"));
      }
      assert.equal(source.split(setter).length, 2);
      const replacement = setter.slice(0,-1)+`;queueMicrotask(()=> ${invocation})}`;
      return { changed: true, content: Buffer.from(source.replace(setter, () => replacement)) };
    },
  });
  assert.equal(patched.changedPaths.length, targets.size);
  return assertAsarJavaScriptSyntax({
    archivePath, shouldCheck: name => patched.changedPaths.includes(name), shouldCheckAsModule: () => true,
  });
}
