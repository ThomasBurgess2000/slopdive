"use strict";

// One inherited socket pair, no listener. Only the launcher can spawn the
// verified guest helper. Desktop traffic belongs to its one approved job.
// The renderer has no handle to this descriptor or to the control channel.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const { fstatSync } = fs;
const { Socket } = require("node:net");
const { join } = require("node:path");
const { PassThrough } = require("node:stream");
const { persistentPermitted, nativeDesktop } = require("./disposable.cjs");
const workers=nativeDesktop && process.env.CONDUX_SKYDIVE_RELEASE ? require("./worker-paths.cjs") : null;

const mabel = nativeDesktop && process.env.CONDUX_SKYDIVE_MABEL ? require("./mabel.cjs") : null;
const community = nativeDesktop && process.env.CONDUX_SKYDIVE_CHANNEL === "preview" ? require("./community.cjs") : null;
const descriptor = 9; // stdin/out/err followed by the six pinned directory descriptors
const readiness = new Set(["missing-portal", "missing-media", "available"]);

function lines(source, accept, invalid, limit = 320) {
  let pending = "";
  source.setEncoding("utf8");
  source.on("data", chunk => {
    try {
      pending += chunk;
      for (let end; (end = pending.indexOf("\n")) >= 0;) {
        if (end > limit) throw Error();
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        accept(line);
      }
      if (pending.length > limit) throw Error();
    } catch { invalid(); }
  });
  source.once("error", invalid);
  source.once("end", invalid);
}

// The helper remains outside the application's PID namespace. Only there
// can the kernel identify the GNOME Shell and portal owners on the guest bus.
const observation = /^(?:local-only|opened|prepared|dispatch|http-[1-5][0-9]{2}|workspace-denied|cancelled|no-response|not-sent|voice-started|mic-(?:ready|live|closed|unavailable|request|gesture|context|device|permission|track|worklet|stream|active|read|cancelled|unsupported|error|first)|trial-(?:captured|spawn|timeout|clock|exit-[0-9]{1,3}|signal|prompt|declined|refocus|stale|approved|invalid|launcher|unverified|verified|loaded|selected|retired|failed)|record-saved|record-failed|validation-(?:transport|channel|sdp|session|model|context|input|computer|platform|timing|reasoning|keyboard|extensions|drawing|previews|keys|hotkeys|supported|sleep|monotonic|freshness|dcid|query-channel|unspecified|unrecognized|request|missing|parameter|value|unknown|unsupported|offer|json|format|other))$/;
function serve(stream, status, verifyGuest, notify, useHome, currentFrame) {
  let last = 0, active, closed = false;
  let clean = true;
  function reply(line) {
    if (!closed && !stream.destroyed) stream.write(line + "\n");
  }
  function cancel(job) {
    if (!job || job.withdrawn) return;
    job.withdrawn = true;
    job.child.stdin.end();
    job.timer = setTimeout(() => { if (job.child.exitCode === null) job.child.kill("SIGKILL"); }, 5500);
  }
  function stop() {
    closed = true;
    stream.destroy();
    cancel(active);
    return active?.finished.promise ?? Promise.resolve(clean);
  }
  if (notify && readiness.has(status)) notify(status);
  lines(stream, line => {
    if (notify && line.startsWith("observe ") && observation.test(line.slice(8))) {
      notify(line.slice(8));
      return;
    }
    if (line.startsWith("desktop ")) {
      const prefix = "desktop " + last + " ";
      if (!active?.selected || active.withdrawn || active.busy || !line.startsWith(prefix)) return stop();
      const data = line.slice(prefix.length);
      if (!["frame","action","stop"].includes(JSON.parse(data)?.op)) return stop();
      active.busy = true;
      active.child.stdin.write(data + "\n");
      return;
    }
    const match = /^(begin|cancel) ([1-9][0-9]{0,8})$/.exec(line);
    if (!match) return stop();
    const id = Number(match[2]);
    if (match[1] === "cancel") {
      if (id !== last) return stop();
      return cancel(active);
    }
    if (closed || active || id !== last + 1 || status !== "available") return stop();
    verifyGuest();
    last = id;
    const { DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR, WAYLAND_DISPLAY, HOME, DISPLAY, XAUTHORITY } = process.env;
    const args = nativeDesktop ? [join(workers?.worker()?.dir??__dirname, "native-portal.py"), "share"] :
      [join(__dirname, "portal-consent.py"), "--guest-persistent"];
    const frameFd = currentFrame?.();
    const child = spawn("/usr/bin/python3", ["-IB", ...args], {
      stdio: ["pipe", "pipe", "ignore", frameFd ?? "ignore"],
      env: { SLOPDIVE_SIZE: frameFd === undefined ? undefined : process.env.SLOPDIVE_SIZE, HOME, DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR, WAYLAND_DISPLAY, LANG: "C.UTF-8",
        ...(useHome?.() ? { CONDUX_MABEL_BAR:"1" } : {}),
        ...(nativeDesktop ? { DISPLAY, XAUTHORITY, GDK_BACKEND: "x11",
          ...(process.env.SLOPDIVE_GTK_SCALE ? {
            GDK_SCALE:process.env.SLOPDIVE_GTK_SCALE, GDK_DPI_SCALE:String(1 / process.env.SLOPDIVE_GTK_SCALE)
          } : {}),
          XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE, XDG_CURRENT_DESKTOP: process.env.XDG_CURRENT_DESKTOP,
          GST_REGISTRY: join(HOME,".cache","skydive-capture.bin"), GST_REGISTRY_FORK: "no" } : {}) },
    });
    const job = active = { child, finished: Promise.withResolvers() };
    if(nativeDesktop && process.env.CONDUX_SKYDIVE_DEBUG==="1")
      child.once("close",(code,signal)=>require("./native-trace.cjs").trace("portal-exit",{code,signal,job:id}));
    const fail = () => { job.failed = true; cancel(job); };
    child.once("error", fail);
    child.stdin.on("error", fail);
    lines(child.stdout, message => {
      if (message.startsWith('["DESKTOP",')) {
        if (!job.busy || job !== active || !job.selected) return fail();
        job.busy = false;
        if (!job.withdrawn) reply(id + " " + message);
        return;
      }
      if (message.length > 256 || !/^\["[A-Z_]+",\{/.test(message)) return fail();
      if (message === '["SELECTED",{}]') job.selected = true;
      reply(id + " " + message);
    }, () => cancel(job), 462000);
    child.once("close", code => {
      clearTimeout(job.timer);
      const ok = code === 0 && !job.failed;
      clean &&= ok;
      active = undefined;
      reply(id + (ok ? " closed" : " failed"));
      job.finished.resolve(clean);
    });
  }, stop, 131072);
  stream.once("close", stop);
  reply("state " + status);
  return { stop };
}

function inherited(identity) {
  if (!identity) return;
  try {
    // Never adopt an Electron socket merely because it uses the same fd.
    const info = fstatSync(descriptor, { bigint: true });
    if (!info.isSocket() || identity !== info.dev + ":" + info.ino) return;
    return new Socket({ fd: descriptor, readable: true, writable: true });
  } catch { return; }
}

// A desktop launch has no out-of-VM process. Use the same single-job
// protocol over two anonymous streams with no listener or renderer access.
function localPair(useHome, currentFrame) {
  const { Duplex } = require("node:stream");
  const a = new PassThrough(), b = new PassThrough();
  const owner = Duplex.from({readable:a, writable:b});
  const client = Duplex.from({readable:b, writable:a});
  const server = serve(owner, "available", () => {
    if (!persistentPermitted()) throw Error("Desktop instance retired");
  }, undefined, useHome, currentFrame);
  client.once("close", server.stop);
  return client;
}

function connect() {
  const identity = process.env.CONDUX_GUEST_CHOOSER_FD;
  delete process.env.CONDUX_GUEST_CHOOSER_FD;
  if (!persistentPermitted()) return;
  const socket = nativeDesktop ? localPair(()=>!!active?.home,()=>active?.frameFd) : inherited(identity);
  if (!socket) return;
  let active, serial = 0, status;
  const diagnostic = nativeDesktop ? require("./native-trace.cjs") : null;
  const trace = (stage, detail = {}) => {
    if (nativeDesktop) return diagnostic?.trace(stage,{...detail,job:serial});
    // Content-free diagnostic log in guest storage, separate from the
    // fixed microphone lifecycle handshake used by the host.
    try {
      const file = "/fixture-home/state/skydive-desktop.jsonl";
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT |
        fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
      try {
        const info = fs.fstatSync(fd);
        if (info.isFile() && info.nlink === 1 && info.uid === process.getuid() && !(info.mode & 0o077)) {
          if (info.size >= 8*1024*1024) {
            fs.renameSync(file, file + ".previous");
            return trace(stage,detail);
          }
          fs.writeSync(fd, JSON.stringify({ time: new Date().toISOString(), job: serial, stage, ...detail }) + "\n");
        }
      } finally { fs.closeSync(fd); }
    } catch { /* diagnostics must never extend a grant */ }
  };
  function complete(ok) {
    const job = active;
    active = undefined;
    if (nativeDesktop && job) trace("session-end",{ok,frame:!!job.frame,microphone:!!job.microphone,typed:!!job.typed,
      action:!!job.action,removed:!!job.removed,commands:job.commands??0,replies:job.replies??0});
    if (nativeDesktop && job?.frame && job.microphone && job.action && job.removed && ok) {
      const run = process.env.CONDUX_SKYDIVE_RUN;
      if (/^[0-9a-f-]{36}$/.test(run)) {
        try {
          const file=join(process.env.HOME, ".skydive-trial-" + run);
          const temp=file+"."+serial;
          fs.writeFileSync(temp, "desktop-live-closed"+(job.release?" "+job.release:"")+"\n", {mode:0o600,flag:"wx"});
          fs.renameSync(temp,file);
        } catch { /* missing evidence never makes an untested build eligible */ }
      }
    }
    if (job?.frameFd !== undefined) fs.closeSync(job.frameFd);
    job?.pending?.reject(Error("Guest display closed"));
    job?.lifetime.abort();
    job?.events.end();
    job?.finished.resolve(ok);
  }
  function stop() {
    status = "missing-portal";
    socket.destroy();
    complete(false);
  }
  socket.unref?.();
  lines(socket, line => {
    if (!status && line.startsWith("state ") && readiness.has(line.slice(6))) {
      status = line.slice(6);
      if(nativeDesktop)trace("portal-discovery",{state:status});
      return;
    }
    const prefix = serial + " ";
    if (!active || !line.startsWith(prefix)) return stop();
    const event = line.slice(prefix.length);
    if (event === "closed" || event === "failed") return complete(event === "closed");
    if (event.startsWith('["DESKTOP",')) {
      if (!active.pending) return stop();
      const pending = active.pending;
      active.pending = undefined;
      pending.resolve(JSON.parse(event)[1].answer);
      return;
    }
    if (event.length > 256) return stop();
    const [stage, details] = JSON.parse(event);
    if (stage === "MABEL_APPS" && active.speech) {
      trace("mabel-apps",details);
      return;
    }
    if (stage === "MABEL_HOME" && active.speech) {
      if (!active.speech.signal.aborted) active.home?.show();
      return;
    }
    if (stage === "DESKTOP_STOP") {
      active.speech?.abort();
      trace("overlay-stop");
      active.end?.();
      return;
    }
    if (stage === "DESKTOP_ERROR") {
      active.interrupted = true;
      trace("desktop-error", details);
      return;
    }
    if (stage === "SELECTED" && !active.selected) {
      active.selected = true;
      // Warm only after a real grant. Speech still requires a displayed
      // final label and a live session from this exact job.
      if (active.home) {
        active.speech = new AbortController();
        try {
          const job=active;
          const lifetime=AbortSignal.any([job.lifetime.signal, job.speech.signal]);
          diagnostic?.onUnavailable?.(()=>job.home?.unavailable(),lifetime);
          job.speak = mabel.open(lifetime,trace,undefined,playing=>job.home?.speaking(playing),serial);
        }
        catch { trace("mabel-unavailable"); }
      }
    }
    if (stage === "SESSION_CLOSED" && details.removed === true) active.removed = true;
    if (stage === "REVOKED") active.lifetime.abort();
    if (stage !== "CURRENT") trace("portal-" + stage.toLowerCase(), details);
    active.events.write(event + "\n");
  }, stop, 462032);
  socket.once("close", stop);
  return {
    trace,
    openDesktop(intent, end) {
      const job = active, id = serial;
      if (!job?.selected || job.claimed || intent.aborted || job.lifetime.signal.aborted) return;
      job.claimed = true;
      job.end = end;
      const signal = AbortSignal.any([intent, job.lifetime.signal]);
      let chain = Promise.resolve();
      const call = data => {
        const next = chain.then(async () => {
          if (signal.aborted || active !== job || socket.destroyed || job.pending) throw Error("Retired desktop");
          const pending = job.pending = Promise.withResolvers();
          const startup = nativeDesktop && data.op==="frame" && !job.frame;
          const timeout = startup ? 12000 : 3800;
          const deadline = setTimeout(() => {
            trace("display-timeout",{operation:data.op,ms:timeout,frame:!!job.frame});
            pending.reject(Error("Desktop request timed out"));
          },timeout);
          try {
            socket.write("desktop " + id + " " + JSON.stringify(data) + "\n");
            return await pending.promise;
          } finally { clearTimeout(deadline); }
        });
        chain = next.catch(() => { job.lifetime.abort(); });
        return next;
      };
      trace("desktop-start");
      if (job.speech) signal.addEventListener("abort", () => job.speech.abort(), {once:true});
      const send = async command => (await call({op: "action", command})).result;
      return {
        signal, kind: "guest", nativeDesktop:!!nativeDesktop,
        trace(stage, details) {
          community?.observe(job, stage, details);
          trace(stage, details);
        },
        async read(level,typed=false) {
          if (nativeDesktop && typed && !job.typed) {
            job.typed=true;
            trace("text-display-start");
          }
          const data = await call({op: "frame", level,...(job.home?.visible?{mabelHome:true}:{}),...(nativeDesktop && typed?{typed:true}:{})});
          if (!data) return;
          if (signal.aborted || !/^[0-9]{1,19}$/.test(data.ns)) throw Error("Invalid desktop time");
          let pixels;
          if (job.frameFd !== undefined) {
            if (data.length !== workers.frameBytes || job !== active) throw Error("Invalid frame slot");
            pixels = Buffer.alloc(workers.frameBytes);
            if (fs.readSync(job.frameFd, pixels, 0, pixels.length, 0) !== pixels.length)
              throw Error("Incomplete desktop frame");
          } else {
            if (typeof data.pixels !== "string" || data.pixels.length !== 460800) throw Error("Invalid desktop image");
            pixels = Buffer.from(data.pixels, "base64");
          }
          if (nativeDesktop && !job.frame) {
            trace("first-display-frame");
            job.events.write('["FIRST_FRAME",{}]\n');
          }
          job.frame = true;
          return { pixels, capturedNs: BigInt(data.ns) };
        },
        async apply(command) {
          const result = job.speech ? await mabel.apply(command, send, job.speak, signal) : await send(command);
          if (result==="submitted") {
            job.action=true;
            job.commands=(job.commands??0)+1;
          }
          if(result==="displayed")job.replies=(job.replies??0)+1;
          return result;
        },
        async close() {
          trace("desktop-stop");
          job.lifetime.abort();
          if (active === job && !socket.destroyed) socket.write("cancel " + id + "\n");
        },
      };
    },
    get state() { return status ?? "missing-portal"; },
    report(stage) {
      if (stage === "text-submitted" && active?.typed) active.sentText = true;
      if (stage === "mic-live" && active?.selected) active.microphone = true;
      if (nativeDesktop) {
        if(observation.test(stage) || stage==="mic-error")trace(stage);
        return;
      }
      if (!socket.destroyed && observation.test(stage)) {
        trace(stage);
        socket.write("observe " + stage + "\n");
      }
    },
    stopTicket() {
      const id = serial;
      return community?.stopTicket(active,
        () => !active && serial === id && !socket.destroyed);
    },
    get mabelActive() { return !!active?.home; },
    start(home) {
      if (status !== "available" || active || socket.destroyed || !persistentPermitted())
        throw Error("No current guest chooser");
      let release;
      try {release=workers?.startCall()?.id;}
      catch {trace("restart-required"); throw Error("Restart for updated Skydive bridge");}
      // Snapshot this choice for the call. Switching to an app or Codex
      // changes presentation only, never the granted session's voice mode.
      const frameFd = workers && process.env.SLOPDIVE_SIZE ? workers.frameSlot() : undefined;
      const job = active = { release, frameFd, home: mabel?.enabled() && home?.selected ? home : null, events: new PassThrough(), finished: Promise.withResolvers(), lifetime: new AbortController() };
      const id = ++serial;
      if(nativeDesktop)trace("open-portal");
      socket.write("begin " + id + "\n");
      return {
        events: job.events, closed: job.finished.promise, force: stop,
        cancel() {
          job.speech?.abort();
          if (active === job && !socket.destroyed) socket.write("cancel " + id + "\n");
        },
      };
    },
    stop,
  };
}
module.exports = { connect, serve, descriptor, inherited };
