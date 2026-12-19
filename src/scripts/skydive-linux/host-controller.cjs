"use strict";

// Fixture-only local peer. Not a Skydive client or a service protocol.
const { spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { createInterface } = require("node:readline");
const { join } = require("node:path");

class FixtureController {
  #state = "closed";
  #settingsReady = false;
  #events = new EventEmitter();
  #peer = null;
  #disposed = false;
  #proof = null;
  #native;
  #lifecycle;
  #gated;
  #localMedia;

  constructor({ native = false, lifecycle = false, gated = false, localMedia = false } = {}) {
    if ([native, lifecycle, localMedia].filter(Boolean).length > 1) throw new Error("Select one fixture peer");
    if (gated && !native) throw new Error("The session test requires the native peer");
    this.#native = native;
    this.#lifecycle = lifecycle;
    this.#gated = gated;
    this.#localMedia = localMedia;
  }

  subscribeLauncher(notify) {
    notify(this.#state, this.#settingsReady);
    this.#events.on("launcher", notify);
    return () => this.#events.off("launcher", notify);
  }

  #publish(state, ready) {
    if (this.#state === state && this.#settingsReady === ready) return;
    this.#state = state;
    this.#settingsReady = ready;
    this.#events.emit("launcher", state, ready);
  }

  settings(changes) {
    if (changes != null) throw new Error("Fixture settings are read-only");
    return this.#settingsReady
      ? { fixture: true, settingsReady: true, source: "generated media only" }
      : null;
  }

  async open() {
    if (this.#disposed) throw new Error("Fixture controller is closed");
    if (this.#peer?.stop) throw new Error("Fixture controller is stopping");
    if (this.#peer) return this.#peer.ready;

    const native = this.#native;
    const lifecycle = this.#lifecycle;
    const executable = lifecycle ? "/usr/bin/python3" : join(__dirname, "run");
    const args = lifecycle
      ? ["-IBS", "supervise.py", "peer", "/usr/bin/python3", "-IBS", "lifecycle-peer.py"]
      : [this.#localMedia ? "--local-media" : this.#gated ? "--native-session" : native ? "--native-managed" : "--managed"];
    const child = spawn(executable, args, {
      cwd: __dirname,
      env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
      stdio: ["pipe", "pipe", "inherit"],
      // Keep SIGTERM fallback scoped to this child and its own display.
      detached: true,
    });
    this.#proof = null;
    const ready = new EventEmitter();
    const peer = {
      child, ready: once(ready, "ready"), exit: once(child, "close"), stop: null,
      events: ready, tree: null, forced: false, canMute: native || lifecycle || this.#localMedia,
      muteRequest: null, muteAck: null,
      connecting: false, transport: null, samples: [],
    };
    peer.exit.catch(() => {});
    this.#peer = peer;
    this.#publish("visible", false);

    child.on("error", (e) => ready.emit("error", e));
    // Early exit/timeout can close stdin before the controller requests stop.
    child.stdin.on("error", () => {});
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        console.error("[skydive fixture]", line);
        return;
      }
      if (lifecycle && value.event !== "tree_empty") {
        console.log("CONDUX_LIFECYCLE_EVENT", JSON.stringify(value));
      }
      if (lifecycle && value.event === "waiting") {
        // Never release an interrupted startup until the child acknowledges.
        if (!peer.muteRequest) child.stdin.write("start\n");
      } else if (value.event === "ready" && value.fixture === true && !peer.stop) {
        this.#publish("working", true);
        ready.emit("ready");
      } else if (this.#gated && value.event === "transport-ready" && peer.connecting) {
        peer.transport = value;
        ready.emit("connected", value);
      } else if (value.event === (lifecycle ? "status" : "streaming")) {
        if (this.#gated) peer.samples.push(value);
        ready.emit("sample", value);
      } else if (value.event === "muted" && peer.canMute && peer.muteRequest) {
        peer.muteAck = {
          reason: peer.muteRequest.reason,
          roundtrip_us: Math.round(1000 * (performance.now() - peer.muteRequest.start)),
          ...(lifecycle ? { before_ready: !this.#settingsReady, child_pid: value.child_pid } : {}),
        };
        console.log("CONDUX_OUTPUT_MUTED", JSON.stringify(peer.muteAck));
        if (lifecycle && peer.muteAck.before_ready && !peer.stop) child.stdin.write("start\n");
      } else if (this.#localMedia && value.event === "pcm") {
        peer.pcm = value;
      } else if (this.#localMedia && value.event === "stopped" && value.local_media) {
        this.#proof = { ...value, pcm: peer.pcm };
      } else if (lifecycle && value.event === "stopped" && value.lifecycle === true) {
        this.#proof = value;
      } else if (native && value.native_av && value.output_nonzero_after_stop === 0) {
        this.#proof = value;
      } else if (value.event === "tree_empty" && value.role === "peer") {
        peer.tree = value;
      } else if (value.fixture_actions === 1 && value.stream_after_stop === "quiet") {
        this.#proof = value;
      }
    });
    child.once("close", (code, signal) => {
      if (code !== 0 || !this.#settingsReady) {
        ready.emit("closed-before-ready", code, signal);
      }
      if (this.#peer === peer) this.#peer = null;
      this.#publish("closed", false);
    });
    // Avoid a second-hand exception after once() removes its error listener.
    ready.on("error", () => {});
    peer.ready = Promise.race([
      peer.ready,
      once(ready, "closed-before-ready").then(([code, signal]) => {
        throw new Error(`Fixture child exited before ready: ${code ?? signal}`);
      }),
    ]);
    return peer.ready;
  }

  interruptOutput(reason) {
    const peer = this.#peer;
    if (!peer?.canMute || peer.muteRequest) return;
    peer.muteRequest = { start: performance.now(), reason };
    peer.child.stdin.write("mute\n");
  }

  async connectTransport() {
    const peer = this.#peer;
    if (!this.#gated || !this.#settingsReady || !peer || peer.stop || peer.connecting) {
      throw new Error("Cannot connect this fixture peer");
    }
    peer.connecting = true;
    const response = once(peer.events, "connected", { signal: AbortSignal.timeout(12000) });
    peer.child.stdin.write("connect\n");
    const [transport] = await response;
    if (this.#peer !== peer || peer.stop) throw new Error("Stale transport");
    return transport;
  }

  async sampleActivePeer() {
    const peer = this.#peer;
    if (!this.#settingsReady || !peer || peer.stop || this.#proof) {
      throw new Error("Expected an active peer at disposal");
    }
    // The first gated request runs the full six-marker media sequence.
    const deadline = this.#localMedia ? 4000 : this.#gated && !peer.samples.length ? 6500 : 1500;
    const response = once(peer.events, "sample", { signal: AbortSignal.timeout(deadline) });
    peer.child.stdin.write("sample\n");
    const [sample] = await response;
    return { ...sample, pid: peer.child.pid };
  }

  async stopCompanion() {
    const peer = this.#peer;
    if (!peer) return;
    if (!peer.stop) {
      peer.stop = (async () => {
        this.interruptOutput("stop");
        peer.child.stdin.end("stop\n");
        function signalGroup(signal) {
          peer.forced = true;
          try { process.kill(-peer.child.pid, signal); } catch (e) {
            if (e.code !== "ESRCH") console.error(e);
          }
        }
        const terminate = setTimeout(signalGroup, 4000, "SIGTERM");
        const kill = setTimeout(signalGroup, 5000, "SIGKILL");
        try {
          const [code, signal] = await peer.exit;
          if (peer.forced || code !== 0 || signal || !peer.tree || this.#proof?.stop_reason !== "stop" ||
              (peer.canMute && !peer.muteAck) ||
              (this.#native && !this.#proof.native_av) || (this.#lifecycle && !this.#proof.lifecycle) ||
              (this.#localMedia && this.#proof.pcm?.leaked !== 0)) {
            throw new Error("No graceful stop and child tree proof");
          }
          this.#proof = {
            ...this.#proof, tree: peer.tree, exit: code, forced: peer.forced, launcher_pid: peer.child.pid,
            ...(peer.canMute ? { mute: peer.muteAck } : {}),
            ...(this.#gated ? { transport: peer.transport, samples: peer.samples } : {}),
          };
        } finally {
          clearTimeout(terminate);
          clearTimeout(kill);
        }
      })();
    }
    await peer.stop;
  }

  async shutdown() {
    this.#disposed = true;
    try {
      this.interruptOutput("shutdown");
      await this.stopCompanion();
    } finally {
      this.#events.removeAllListeners();
    }
  }

  get proof() {
    return this.#proof;
  }

  get outputMuted() {
    return Boolean(this.#peer?.muteAck);
  }
}

module.exports = { FixtureController };
