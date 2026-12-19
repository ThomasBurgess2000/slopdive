"use strict";

// This module runs in the main process. Only the following closed
// functions are serialized into a dedicated isolated world. They never
// expose message handlers or ports to the page, log audio or read a device list.
const { randomUUID } = require("node:crypto");
const WORLD = 10333;
const audioModule = "assets/workers/vad-audio-frame-processor.e7dc648d.js";

function supported() {
  return window === window.top && location.origin === "app://-" && isSecureContext &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof navigator.permissions?.query === "function" &&
    typeof AudioWorkletNode === "function" && typeof AudioContext === "function" &&
    "sinkId" in AudioContext.prototype && "audioWorklet" in AudioContext.prototype;
}

// A recent click elsewhere must not authorize capture. Consume the click
// from this isolated world exactly once, independently of the app RPC.
function installGate(check, owner) {
  if (!check()) return false;
  let armed, launch;
  function clear() { armed = undefined; }
  function visible(node, shortcut = false) {
    const launcher = node instanceof HTMLButtonElement && node.slot === "voice-launch";
    const selector = launcher ? 'aside[data-condux-skydive] > button[slot="voice-launch"]' :
      'aside[data-condux-skydive] > button[slot="private-voice"]';
    if (!(node instanceof HTMLButtonElement) || !node.isConnected || node.disabled || node.hidden ||
        (launcher ? node.getAttribute("aria-label") !== "Open Skydive" || node.dataset.skydiveLauncher !== "true" :
                    node.textContent !== "Start microphone") ||
        !document.hasFocus() || document.visibilityState !== "visible" ||
        (!shortcut && node !== document.activeElement) || !node.matches(selector) || document.querySelectorAll(selector).length !== 1)
      return false;
    const r = node.getBoundingClientRect(), style = getComputedStyle(node);
    return r.height >= 20 && r.width >= (launcher ? 30 : 80) && r.x >= 0 && r.y >= 0 && r.right <= innerWidth &&
      r.bottom <= innerHeight && style.visibility === "visible" && style.opacity === "1" &&
      document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === node;
  }
  function click(event) {
    clear();
    if (event.isTrusted && event.button === 0 && navigator.userActivation?.isActive && visible(event.target))
      armed = { element: event.target, at: performance.now() };
  }
  function shortcut(event) {
    if (!event.isTrusted || event.repeat || !event.ctrlKey || event.code !== "Space" || event.altKey || event.metaKey || event.shiftKey) return;
    clear();
    const element = document.querySelector('aside[data-condux-skydive] > button[slot="voice-launch"]');
    if (navigator.userActivation?.isActive && visible(element,true)) armed = {element,at:performance.now(),shortcut:true};
  }
  globalThis.__privateMicGate?.dispose();
  window.addEventListener("click", click, true);
  window.addEventListener("keydown", shortcut, true);
  window.addEventListener("blur", clear);
  document.addEventListener("visibilitychange", clear);
  globalThis.__privateMicGate = Object.freeze({
    owner,
    // Consume an actual click on the microphone-enabled launcher immediately.
    // The host keeps the key private while the OS chooser takes focus. This
    // reserves an intent, never a device, stream or system permission.
    reserve(key) {
      const item = armed;
      if (!navigator.userActivation?.isActive || item?.element.slot !== "voice-launch" ||
          !this.take()) return false;
      launch = {key, element:item.element};
      return true;
    },
    revoke(key) {
      if (launch?.key === key) launch = undefined;
    },
    resume(key) {
      const item = launch;
      if (!item || item.key !== key) return false;
      launch = undefined;
      return item.element.isConnected && !item.element.hidden && document.hasFocus() &&
        document.visibilityState === "visible";
    },
    take() {
      const item = armed;
      clear();
      return !!item && performance.now() - item.at < 4000 && visible(item.element, item.shortcut);
    },
    dispose() {
      clear();
      launch = undefined;
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", shortcut, true);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", clear);
      delete globalThis.__privateMicGate;
    },
  });
  // Exercise the same binary and promise boundary without opening a stream.
  const probe = new Uint8Array(960);
  probe[0] = 71;
  probe[959] = 93;
  return Promise.resolve(probe.buffer);
}

function processor() {
  class MonoFrames extends AudioWorkletProcessor {
    constructor() {
      super();
      this.block = new DataView(new ArrayBuffer(968));
      this.used = 0;
      this.credit = 3;
      this.active = sampleRate === 48000;
      this.port.onmessage = ({ data }) => {
        if (data === "next" && this.credit < 3) ++this.credit;
        else {
          this.active = false;
          new Uint8Array(this.block.buffer).fill(0);
        }
      };
    }
    process(inputs) {
      if (!this.active) return false;
      const mono = inputs[0]?.[0];
      if (!mono) return true;
      for (const sample of mono) {
        this.block.setInt16(8 + this.used, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true);
        this.used += 2;
        if (this.used !== 960) continue;
        this.block.setFloat64(0, currentTime, true);
        const data = this.block.buffer;
        this.block = new DataView(new ArrayBuffer(968));
        this.used = 0;
        // No backlog if the window or sink stops draining.
        if (!this.credit) { new Uint8Array(data).fill(0); continue; }
        --this.credit;
        this.port.postMessage(data, [data]);
      }
      return true;
    }
  }
  registerProcessor("private-mono-frame", MonoFrames);
}

function consumeBlock(data, now) {
  if (!(data instanceof ArrayBuffer) || data.byteLength !== 968) return null;
  const age = now - new DataView(data).getFloat64(0, true);
  const block = Number.isFinite(age) && age >= 0 && age <= 0.06 ? data.slice(8) : null;
  new Uint8Array(data).fill(0);
  return block;
}

async function acquire(key, owner, support, modulePath, consume, launch) {
  if (!support() || !document.hasFocus() || document.visibilityState !== "visible" ||
      globalThis.__privateVoice || globalThis.__privateMicGate?.owner !== owner) return false;
  if (launch ? globalThis.__privateMicGate.resume(launch) !== true :
      (!navigator.userActivation?.isActive || globalThis.__privateMicGate.take() !== true)) return false;
  let stage = "context";
  let stopped = false, ready = false, stream, track, status, ctx, node, src, timer, waiter;
  const frames = [];
  function stop() {
    if (stopped) return;
    stopped = true;
    if (globalThis.__privateVoice?.key === key) delete globalThis.__privateVoice;
    clearTimeout(timer);
    window.removeEventListener("pagehide", stop);
    status?.removeEventListener("change", stop);
    // Loss of one browser object must not skip retirement of the others.
    const release = fn => { try { fn(); } catch { /* already gone */ } };
    stream?.getTracks().forEach(t => release(() => t.stop()));
    if (node) {
      node.port.onmessage = null;
      release(() => node.port.postMessage("stop"));
      release(() => node.port.close());
      release(() => node.disconnect());
    }
    release(() => src?.disconnect());
    release(() => ctx?.close().catch(() => {}));
    for (const frame of frames) new Uint8Array(frame).fill(0);
    frames.length = 0;
    waiter?.(null);
    waiter = undefined;
  }
  const live = () => !stopped &&
    track?.readyState === "live" && track.enabled && !track.muted && status?.state === "granted" &&
    ctx?.state === "running" && ctx.sinkId?.type === "none";
  function feed() {
    if (!waiter) return;
    if (!live()) return stop();
    while (frames.length) {
      const frame = frames.shift();
      node.port.postMessage("next");
      const block = consume(frame, ctx.currentTime);
      if (!block) continue;
      const resolve = waiter;
      waiter = undefined;
      resolve(block);
      break;
    }
  }
  function read() {
    if (!ready || !live() || waiter) { stop(); return null; }
    clearTimeout(timer);
    timer = setTimeout(stop, 1000);
    return new Promise(resolve => { waiter = resolve; feed(); });
  }
  globalThis.__privateVoice = Object.freeze({ key, stop, read });
  window.addEventListener("pagehide", stop, { once: true });
  timer = setTimeout(stop, 60000);
  try {
    // No playback device, no saved permission assumption, no fallback
    // capture if the normal browser or guest policy refuses this stream.
    ctx = new AudioContext({ sampleRate: 48000, sinkId: { type: "none" } });
    if (ctx.sampleRate !== 48000 || ctx.sinkId?.type !== "none") return stage;
    const resume = ctx.resume().catch(() => {});
    stage = "device";
    const received = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
    if (stopped) { received.getTracks().forEach(t => t.stop()); return "cancelled"; }
    stream = received;
    if (stream.getTracks().length !== 1 || stream.getAudioTracks().length !== 1) return "track";
    track = stream.getAudioTracks()[0];
    track.addEventListener("ended", stop, { once: true });
    track.addEventListener("mute", stop, { once: true });
    stream.addEventListener("inactive", stop, { once: true });
    stage = "permission";
    status = await navigator.permissions.query({ name: "microphone" });
    if (stopped || status.state !== "granted") return stage;
    status.addEventListener("change", stop, { once: true });
    await resume;
    if (!live()) return "track";
    stage = "worklet";
    // The app packages its worklets as same-origin webview assets. The
    // disposable renderer registers our bounded processor in that module.
    const url = new URL("/" + modulePath, location.href);
    if (url.origin !== location.origin || url.protocol !== "app:") return stage;
    await ctx.audioWorklet.addModule(url.href);
    if (!live()) return "track";
    stage = "stream";
    node = new AudioWorkletNode(ctx, "private-mono-frame", {
      numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit",
    });
    node.onprocessorerror = stop;
    ctx.onstatechange = () => { if (!live()) stop(); };
    node.port.onmessage = ({ data }) => {
      if (!live() || !(data instanceof ArrayBuffer) || data.byteLength !== 968 || frames.length >= 3) {
        stop();
        return;
      }
      frames.push(data);
      feed();
    };
    src = ctx.createMediaStreamSource(stream);
    src.connect(node);
    clearTimeout(timer);
    timer = setTimeout(stop, 1000);
    ready = true;
    return true;
  } catch { return stage; }
  finally { if (!ready) stop(); }
}

function appFrame(origin) {
  try {
    const frame = origin.mainFrame;
    const url = new URL(frame.url);
    if (!frame.detached && frame.parent === null && url.protocol === "app:" && url.hostname === "-" &&
        !url.username && !url.password && !url.port) return frame;
  } catch { /* not yet committed or already gone */ }
}

// Renderer timers also pause on a hung page. Bound both setup and every
// read in the main process. A late buffer must never reach a later read.
function bounded(result, signal, milliseconds) {
  return new Promise((resolve, reject) => {
    let retired = false;
    function end() {
      if (retired) return;
      retired = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      reject(Error("Capture retired"));
    }
    const timer = setTimeout(end, milliseconds);
    if (signal.aborted) end();
    else signal.addEventListener("abort", end, { once: true });
    Promise.resolve(result).then(data => {
      if (retired) {
        if (data instanceof ArrayBuffer) new Uint8Array(data).fill(0);
        return;
      }
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve(data);
    }, end);
  });
}

function createBrowserCapture(origin, foreground, report = () => {}) {
  if (typeof origin.executeJavaScriptInIsolatedWorld !== "function" || !origin.session) return;
  const session = origin.session;
  const owner = JSON.stringify(randomUUID());
  let frame, available = false, active, reserved, disposed = false;
  const same = () => {
    try { return !!frame && !origin.isDestroyed() && origin.session === session && appFrame(origin) === frame; }
    catch { return false; }
  };
  const focused = () => {
    try { return same() && foreground() === true; }
    catch { return false; }
  };
  const run = async code => {
    if (!same()) throw Error("Capture window retired");
    return origin.executeJavaScriptInIsolatedWorld(WORLD, [{ code }], false);
  };
  // A capability check never requests access or constructs a media object.
  const cleanupGate = () => {
    if (!same()) return;
    void run("if(globalThis.__privateMicGate?.owner===" + owner +
      ")globalThis.__privateMicGate.dispose()").catch(() => {});
  };
  function probe() {
    // The host may publish the window before its first app navigation.
    // Pin the actual app document once, on the first guarded availability
    // check. Never rebind this object to a replacement frame or session.
    frame = appFrame(origin);
    if (!same()) return;
    void run("(" + installGate.toString() + ")(" + supported.toString() + "," + owner + ")").then(data => {
      const bytes = data instanceof ArrayBuffer && data.byteLength === 960 ? new Uint8Array(data) : null;
      available = !disposed && bytes?.[0] === 71 && bytes?.[959] === 93 && same();
      if (!available) cleanupGate();
    }).catch(() => { available = false; cleanupGate(); });
  }
  return Object.freeze({
    get available() {
      if (!disposed && !frame) probe();
      return available && !disposed && same();
    },
    get microphoneGrant() {
      return !disposed && active?.ready && same() ? active.signal : undefined;
    },
    async reserveLaunch(signal) {
      if (!available || reserved || active || signal.aborted || !focused()) return false;
      const key = randomUUID();
      const slot = reserved = {key, signal};
      const clear = () => {
        if (reserved !== slot) return;
        reserved = undefined;
        if (same()) void run("globalThis.__privateMicGate?.revoke(" + JSON.stringify(key) + ")").catch(() => {});
      };
      signal.addEventListener("abort", clear, {once:true});
      try {
        const ok = await bounded(run("globalThis.__privateMicGate?.owner===" + owner +
          " && globalThis.__privateMicGate.reserve(" + JSON.stringify(key) + ")"), signal, 3000);
        if (ok === true && reserved === slot && !signal.aborted && same()) return true;
      } catch { /* a lost click may not be replayed */ }
      clear();
      return false;
    },
    async request(intent, launchSignal) {
      report("request");
      if (!available || active || disposed || intent.aborted || !focused()) return;
      if (reserved?.signal !== launchSignal || launchSignal?.aborted) return;
      const launch = reserved?.key;
      reserved = undefined;
      const key = randomUUID(), encoded = JSON.stringify(key);
      const permission = new AbortController();
      let restoreThrottle = false;
      const invocation = method => "globalThis.__privateVoice?.key===" + encoded +
        " ? globalThis.__privateVoice." + method + "() : null";
      function close() {
        if (active !== attempt) return;
        active = undefined;
        intent.removeEventListener("abort", close);
        permission.abort();
        if (same()) void run(invocation("stop")).catch(() => {});
        if (restoreThrottle && !origin.isDestroyed()) origin.setBackgroundThrottling(true);
      }
      const attempt = active = { signal: permission.signal, close, ready: false };
      const current = () => active === attempt && !disposed && !intent.aborted && (attempt.ready ? same() : focused());
      intent.addEventListener("abort", close, { once: true });
      try {
        if (origin.getBackgroundThrottling?.() === true && origin.setBackgroundThrottling) {
          origin.setBackgroundThrottling(false);
          restoreThrottle = true;
        }
        const ok = await bounded(run("(" + acquire.toString() + ")(" + encoded + "," + owner + "," +
          supported.toString() + "," + JSON.stringify(audioModule) + "," + consumeBlock.toString() + "," + JSON.stringify(launch ?? null) + ")"), permission.signal, 60000);
        if (ok !== true || !current()) {
          report(ok === false ? "gesture" : ["context","device","permission","track","worklet","stream","cancelled"].includes(ok)
            ? ok : "unsupported");
          close();
          return;
        }
        attempt.ready = true;
        report("active");
        let first = true;
        const input = new ReadableStream({
          async pull(controller) {
            if (!current()) { close(); controller.close(); return; }
            let data;
            try {
              // One private binary return per demand, with no exposed IPC
              // channel, preload, main-world port or page acknowledgement.
              data = await bounded(run(invocation("read")), permission.signal, 900);
              if (!current() || !(data instanceof ArrayBuffer) || data.byteLength !== 960)
                throw Error("Capture unavailable");
              if (first) { first = false; report("first"); }
              controller.enqueue(new Uint8Array(data));
            } catch {
              if (current()) report("read");
              if (data instanceof ArrayBuffer) new Uint8Array(data).fill(0);
              close();
              try { controller.close(); } catch { /* already cancelled */ }
            }
          },
          cancel: close,
        }, { highWaterMark: 0 });
        return Object.freeze({ permission: permission.signal, input, sampleRate: 48000,
          channels: 1, format: "s16le", close });
      } catch { report("error"); close(); return; }
    },
    dispose() {
      disposed = true;
      available = false;
      active?.close();
      cleanupGate();
    },
  });
}

module.exports = { createBrowserCapture, supported, processor, audioModule, acquire, installGate, consumeBlock, bounded };
