"use strict";

// Exercise the real controller and context-disposal function without running
// an Electron app. This process exists only inside the private media sandbox.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { FixtureController } = require("./host-controller.cjs");

// Drive the native pipe directly to interrupt after real output starts
// but before open() can resolve. A delayed reader would report ready first.
async function startup() {
  const peer = spawn("/fixture/run", ["--native-managed"], {
    detached: true, stdio: ["pipe", "pipe", "inherit"],
  });
  const done = once(peer, "close");
  let sent = false;
  const events = [];
  for await (const line of createInterface({ input: peer.stdout })) {
    if (!sent && line.startsWith("received video #00ff00 ")) {
      peer.stdin.write("mute\n");
      sent = true;
    }
    if (!line.startsWith("{")) continue;
    const record = JSON.parse(line);
    if (record.event) events.push(record.event);
    if (record.event === "ready") peer.stdin.end("stop\n");
    if (record.native_av && record.output_nonzero_after_stop === 0) events.push("verified");
  }
  assert.deepEqual(await done, [0, null]);
  assert.ok(sent);
  assert.deepEqual(events, ["muted", "ready", "verified", "tree_empty"]);
  console.log("NATIVE_CONTROLLER_PASS startup", events.join(" "));
}

function verifyStop(controller, reason, start) {
  const elapsed = Math.round(performance.now() - start);
  const proof = controller.proof;
  assert.ok(proof.native_av && !proof.forced && proof.exit === 0);
  assert.equal(proof.tree.event, "tree_empty");
  assert.equal(proof.probe_group, proof.launcher_pid);
  assert.equal(proof.stop_reason, "stop");
  assert.equal(proof.stream_after_stop, "quiet");
  assert.equal(proof.output_nonzero_after_stop, 0);
  assert.equal(proof.mute.reason, reason);
  assert.ok(proof.mute.roundtrip_us >= 0 && elapsed < 4000);
  return { elapsed, proof };
}

async function exerciseSession() {
  const { LocalSession } = await import("./local-session.mts");
  const { signals } = await import("./session-inputs.mts");
  const controller = new FixtureController({ native: true, gated: true });
  const session = new LocalSession(controller);
  const states = [];
  controller.subscribeLauncher(state => states.push(state));
  const runs = [];
  let previous;
  try {
    // Exercise both native wait points. A cancelled attempt must not
    // output even a single generated block, or count as a media pass.
    for (const first of ["app-ready", "transport-ready"]) {
      const receive = await session.start();
      const connected = first === "transport-ready";
      if (connected) await controller.connectTransport();
      await receive(signals[first]);
      await assert.rejects(session.sample(), /not ready/);
      const start = performance.now();
      assert.equal(await receive(signals.failed), "failed");
      assert.equal(await receive(signals["app-ready"]), "stale");
      const { proof } = verifyStop(controller, "failed", start);
      assert.equal(session.state, "closed");
      assert.equal(Boolean(proof.transport), connected);
      assert.deepEqual(proof.samples, []);
      assert.equal(proof.active_samples + proof.silent_samples + proof.control_tail_samples, 0);
      console.log("NATIVE_SESSION_CANCEL", first, proof.child_pid, "output_samples=0");
    }
    for (const first of ["transport-ready", "app-ready"]) {
      const receive = await session.start();
      assert.equal(session.state, "starting");
      assert.equal(controller.outputMuted, false);
      assert.equal(controller.proof, null);
      await assert.rejects(session.sample(), /not ready/);

      // Only the application event is synthetic. The native peer reports
      // transport readiness after both WebRTC endpoints are connected.
      let child;
      let stale = 0;
      const order = first === "transport-ready" ? [first, "app-ready"] : [first, "transport-ready"];
      for (const [i, kind] of order.entries()) {
        if (kind === "transport-ready") {
          const event = await controller.connectTransport();
          assert.equal(event.event, kind);
          child = event.child_pid;
          assert.ok(child > 0);
        }
        await receive(signals[kind]);
        if (previous) {
          for (const old of Object.values(signals)) {
            assert.equal(await previous(old), "stale");
            stale++;
          }
        }
        if (i === 0) {
          assert.equal(session.state, first === "app-ready" ? "starting" : "transport-ready");
          await assert.rejects(session.sample(), /not ready/);
        }
      }
      assert.equal(session.state, "app-ready");
      assert.equal(await receive(signals["transport-ready"]), "unchanged");
      assert.equal(stale, previous ? 8 : 0);
      console.log("NATIVE_SESSION_READY", JSON.stringify({ order, child, stale }));
      const live = await session.sample();
      assert.equal(live.child_pid, child);
      assert.ok(!live.muted && live.new_frames === 6 && live.new_samples >= 48000);
      const start = performance.now();
      if (!previous) {
        controller.interruptOutput("interrupt");
        const fresh = await session.sample();
        assert.ok(fresh.muted && fresh.new_frames === 1 && fresh.new_samples > 0);
        const stopping = session.stop();
        assert.equal(await receive(signals.failed), "stale");
        await stopping;
        assert.equal(session.state, "closed");
      } else {
        // The peer must answer, but the response cannot escape the old owner.
        const pending = assert.rejects(session.sample(), /Stale sample/);
        const closing = session.shutdown();
        assert.equal(session.shutdown(), closing);
        assert.equal(await receive(signals.closed), "stale");
        await Promise.all([pending, closing]);
        assert.equal(session.state, "disposed");
        await assert.rejects(session.start(), /disposed/);
      }
      await assert.rejects(session.sample(), /not ready/);
      const run = verifyStop(controller, previous ? "shutdown" : "interrupt", start);
      const { proof } = run;
      assert.equal(proof.child_pid, child);
      assert.equal(proof.transport.child_pid, child);
      assert.equal(proof.launcher_pid, live.pid);
      assert.equal(proof.samples.length, 2);
      assert.ok(proof.samples.every(s => s.child_pid === child && s.new_samples > 0));
      assert.equal(proof.samples[0].muted, false);
      assert.equal(proof.samples[1].new_frames, 1);
      assert.ok(proof.active_samples > 0 && proof.control_tail_samples > 0 && proof.silent_samples > 0);
      assert.notEqual(runs[0]?.proof.child_pid, child);
      assert.notEqual(runs[0]?.proof.launcher_pid, live.pid);
      runs.push(run);
      previous = receive;
      console.log("NATIVE_SESSION_ATTEMPT", JSON.stringify({ order, stale, ...run }));
    }
    const cycle = ["visible", "working", "closed"];
    assert.deepEqual(states, ["closed", ...cycle, ...cycle, ...cycle, ...cycle]);
    console.log("NATIVE_CONTROLLER_PASS session", JSON.stringify({
      mediaRuns: runs.length,
      peers: runs.map(({ proof }) => proof.child_pid),
      leaked: runs.reduce((total, { proof }) => total + proof.output_nonzero_after_stop, 0),
    }));
  } finally {
    await session.shutdown();
  }
}

async function exercise(action) {
  if (action === "session") return exerciseSession();
  if (action === "startup") return startup();
  assert.ok(["stop", "interrupt", "shutdown"].includes(action));
  const controller = new FixtureController({ native: true });
  const states = [];
  controller.subscribeLauncher(state => states.push(state));
  try {
    await controller.open();
    assert.equal(controller.settings().fixture, true);
    const start = performance.now();
    if (action === "interrupt") {
      controller.interruptOutput("interrupt");
      const fresh = await controller.sampleActivePeer();
      assert.ok(fresh.muted && fresh.new_frames > 0 && fresh.new_samples > 0);
      console.log("MUTED_WHILE_STREAMING", JSON.stringify(fresh));
    }
    if (action === "stop") await controller.stopCompanion();
    await require("./host-bind.cjs").dispose(controller);
    const { elapsed, proof } = verifyStop(controller, action, start);
    assert.deepEqual(states, ["closed", "visible", "working", "closed"]);
    await assert.rejects(controller.open(), /closed/);
    console.log("NATIVE_CONTROLLER_PASS", action, JSON.stringify({ elapsed, proof }));
  } finally {
    await controller.shutdown();
  }
}

exercise(process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
