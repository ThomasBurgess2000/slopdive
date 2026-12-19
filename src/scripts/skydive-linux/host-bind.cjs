"use strict";

// Only used in a staged package inside a no-network Linux fixture.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { permitted } = require("./disposable.cjs");
const { writeFileSync } = require("node:fs");
const { FixtureController } = require("./host-controller.cjs");

const fromRenderer = process.env.CONDUX_FIXTURE_RENDERER === "1";
const quitActive = process.env.CONDUX_FIXTURE_QUIT === "1";
const lifecycle = process.env.CONDUX_FIXTURE_LIFECYCLE === "1";
const localMedia = process.env.CONDUX_FIXTURE_LOCAL_MEDIA === "1";
const sessionMode = lifecycle || localMedia;
let test;

function sessionEvent(stage, result) {
  console.log("CONDUX_SESSION", JSON.stringify({ stage, result, state: test.session.state }));
}

async function blocked(stage) {
  await assert.rejects(test.session.sample(), /Session is not ready/);
  sessionEvent(stage, "blocked");
}

async function rejectPrevious(stage, previous) {
  const results = {};
  for (const signal of Object.values(test.signals)) {
    const result = await previous(signal);
    assert.equal(result, "stale");
    results[signal.kind] = result;
  }
  sessionEvent(stage, results);
}

async function openSession(controller) {
  if (!test.session) {
    const { LocalSession } = await import("./local-session.mjs");
    const { signals } = await import("./session-inputs.mjs");
    Object.assign(test, { session: new LocalSession(controller), signals });
  }
  if (test.session.state !== "closed") {
    await controller.open(); // Reopen retains the current callback.
    return;
  }

  const opening = test.session.start();
  assert.equal(test.states.at(-1)[0], "visible");
  assert.equal(controller.settings(), null);
  if (lifecycle && !test.first) controller.interruptOutput("startup");
  test.receive = await opening;
  assert.equal(test.states.at(-1)[0], "working");
  assert.notEqual(test.receive, test.previous);
  test.step = 0;
  if (!test.first) await blocked("first-child-ready");
}

// The driver may request the next checkpoint, but the host owns all
// synthetic signals. Neither an RPC payload nor a child supplies an event.
async function advanceSession(controller) {
  const { session, signals, receive, previous, first } = test;
  const { "transport-ready": transport, "app-ready": app } = signals;
  if (test.step === 0) {
    if (!first) {
      sessionEvent("first-transport", await receive(transport));
      await blocked("transport-only");
    } else {
      sessionEvent("second-app", await receive(app));
      await rejectPrevious("old-before-ready", previous);
      await blocked("app-only");
    }
    test.step = 1;
    return;
  }
  assert.equal(test.step, 1);
  if (!first) {
    sessionEvent("first-app", await receive(app));
  } else {
    sessionEvent("second-transport", await receive(transport));
    sessionEvent("repeat-transport", await receive(transport));
    await rejectPrevious("old-after-ready", previous);
  }
  const sample = await session.sample();
  assert.equal(controller.proof, null);
  assert.notEqual(sample.child_pid, first?.child_pid);
  assert.equal(sample.step, 1);
  if (localMedia) assert.ok(!sample.muted && sample.peak > 1000);
  else {
    assert.equal(sample.muted, !first);
    assert.equal(sample.value, first ? 1 : 0);
  }
  test.last = sample;
  test.step = 2;
}

async function stopSession(controller) {
  const stopping = test.session.stop();
  if (!test.first) sessionEvent("during-stop", await test.receive(test.signals["app-ready"]));
  await stopping;
  assert.equal(controller.settings(), null);
  test.last = null;
  test.step = null;
  if (!test.first) {
    test.previous = test.receive;
    test.first = controller.proof;
    console.log("CONDUX_FIRST_PEER_CLOSED", JSON.stringify(test.first));
  }
}

async function shutdownSession() {
  const { session, receive, signals } = test;
  // Queue a real request right before revocation. Its response will arrive
  // over stdio but must never escape to a caller once ownership is revoked.
  const late = quitActive ? assert.rejects(session.sample(), /Stale sample/) : null;
  const closing = session.shutdown();
  assert.equal(session.shutdown(), closing);
  const stale = await receive(signals.closed);
  await Promise.all([closing, late]);
  sessionEvent("shutdown", { stale, pending: late ? "rejected" : "none" });
  await assert.rejects(session.start(), /disposed/);
  await blocked("after-disposal");
}

// Read only the test panel in this private WebContents. Check a painted
// state indicator and text pixels, in addition to the renderer's DOM checks.
async function verifyPaint(origin, status, report) {
  const { state, muted, launcher } = status;
  const action = launcher === "working" ? "Stop" : "Start";
  const color = muted ? [223, 91, 18] : state === "app-ready" ? [0, 134, 91]
    : state === "closed" ? [100, 116, 139] : [22, 119, 170];
  assert.equal(report.action, action);
  const panelHeight = localMedia ? 172 : 76;
  const image = await origin.capturePage({ x: 24, y: 24, width: 400, height: panelHeight });
  const { width, height } = image.getSize();
  assert.equal(width, 400);
  assert.equal(height, panelHeight);
  const bitmap = image.toBitmap();
  const pixel = (x, y) => {
    const p = 4 * (width * y + x);
    return [bitmap[p + 2], bitmap[p + 1], bitmap[p]];
  };
  const dot = pixel(151, 47);
  assert.ok(dot.every((v, i) => Math.abs(v - color[i]) <= 3), "Unexpected painted dot " + dot);
  assert.deepEqual(pixel(151, 8), [255, 255, 255]);
  let ink = 0;
  for (let y = 34; y < 60; ++y) {
    for (let x = 164; x < 396; ++x) {
      if (pixel(x, y).every(c => c < 110)) ink++;
    }
  }
  assert.ok(ink > 50, "No visible status text");
  const view = test.views = (test.views ?? 0) + 1;
  if (process.env.CONDUX_FIXTURE_SAVE_VIEWS === "1") {
    writeFileSync(`/fixture-home/view-${view}.png`, image.toPNG(), { flag: "wx" });
  }
  const { preview, ...fields } = status;
  if (localMedia) {
    const rgb = preview ? Buffer.from(preview, "base64") : null;
    assert.equal(Boolean(rgb), Boolean(test.last));
    if (rgb) {
      assert.equal(rgb.length, 128 * 72 * 3);
      assert.equal(createHash("sha256").update(rgb).digest("hex"), test.last.digest);
    }
    // Check both live pixels and the blank canvas between sessions.
    const idle = [226, 232, 240];
    let maxError = 0;
    for (let y = 0; y < 72; y++) {
      for (let x = 0; x < 128; x++) {
        const color = pixel(12 + x, 80 + y);
        const offset = 3 * (128 * y + x);
        for (let i = 0; i < 3; i++) {
          const expected = rgb ? rgb[offset + i] : idle[i];
          maxError = Math.max(maxError, Math.abs(color[i] - expected));
        }
      }
    }
    assert.ok(maxError <= 3, "Stale or obscured decoded preview: " + maxError);
    fields.maxError = maxError;
  }
  console.log("CONDUX_RENDERER_VIEW", JSON.stringify({ view, ...fields, ...report, dot, ink }));
}

function create() {
  if (!permitted()) throw new Error("Run only inside the private Codex fixture");
  console.log("CONDUX_FIXTURE_CONTEXT_CREATED");
  return new FixtureController({ lifecycle, localMedia });
}

function publish(controller, origin, RpcTarget, app) {
  if (!permitted() || origin.isDestroyed()) throw new Error("Unsafe fixture origin");
  const states = [], commands = [];
  function checkOwner() {
    assert.ok(permitted() && !origin.isDestroyed() && test?.states === states);
  }
  function record(verb, point) {
    checkOwner();
    if (fromRenderer) {
      const { x, y, diameter } = point;
      if (verb === "interrupt") assert.ok(Math.abs(x - 270) < .1 && Math.abs(y - 159) < .1);
      else assert.ok(Math.abs(x - 52) < .1 && Math.abs(y - 62) < .1 && Math.abs(diameter - 24) < .1);
      console.log("CONDUX_RENDERER_CALL", verb, x, y, diameter ?? 0);
    }
    commands.push(verb);
  }

  class FixtureTarget extends RpcTarget {
    settings(changes) { return controller.settings(changes); }
    subscribeLauncher(notify) { return controller.subscribeLauncher(notify); }
    claim(missing) {
      if (test) return null;
      assert.equal(missing, true, "Unexpected production companion");
      test = { controller, states, commands };
      this.subscribeLauncher((state, ready) => states.push([state, ready]));
      console.log("CONDUX_FIXTURE_WINDOW_BOUND");
      return quitActive ? "quit" : "stop";
    }
    current() { checkOwner(); return states.at(-1)[0]; }
    async open(point) {
      record("open", point);
      if (sessionMode) await openSession(controller);
      else await controller.open();
      assert.equal(this.settings().fixture, true);
    }
    async stop(point) {
      assert.ok(!quitActive || (lifecycle && !test.first), "Stop before active quit");
      record("stop", point);
      if (sessionMode) await stopSession(controller);
      else await controller.stopCompanion();
    }
    quit() {
      checkOwner();
      assert.equal(states.at(-1)[0], quitActive ? "working" : "closed");
      setImmediate(() => {
        test.quit = performance.now();
        test.monotonic_ms = Number(process.hrtime.bigint() / 1000000n);
        console.log("CONDUX_QUIT_REQUESTED", states.at(-1)[0]);
        app.quit();
      });
    }
    problem(message) {
      console.error("CONDUX_FIXTURE_FAILED", message);
      (test?.session ?? controller).shutdown().catch(() => {}).finally(() => app.exit(1));
    }
  }

  class SessionTarget extends FixtureTarget {
    async advance() {
      checkOwner();
      await advanceSession(controller);
    }
    status() {
      checkOwner();
      const { preview, ...media } = test.last ?? {};
      return {
        launcher: this.current(),
        state: test.session?.state ?? "closed",
        muted: controller.outputMuted,
        value: test.last?.value ?? null,
        ...(localMedia ? { preview: preview ?? null, media: test.last ? media : null } : {}),
      };
    }
    async painted(report) {
      checkOwner();
      assert.ok(fromRenderer);
      await verifyPaint(origin, this.status(), report);
    }
  }

  class MediaTarget extends SessionTarget {
    async refresh() {
      checkOwner();
      test.last = await test.session.sample();
    }
    async interrupt(point) {
      checkOwner();
      assert.equal(test.session.state, "app-ready");
      assert.ok(test.last?.peak > 1000 && !controller.outputMuted);
      record("interrupt", point);
      controller.interruptOutput("interrupt");
      await this.refresh();
      assert.ok(controller.outputMuted && test.last.muted && test.last.peak === 0);
    }
  }
  const target = localMedia ? new MediaTarget() : lifecycle ? new SessionTarget() : new FixtureTarget();
  if (!fromRenderer && target.claim(true)) {
    setImmediate(async () => {
      try {
        assert.equal(target.settings(), null);
        await target.open();
        if (lifecycle) {
          await target.advance();
          await target.advance();
          await target.stop();
          await target.open();
        }
        const current = test.receive;
        await target.open(); // Reopen should not start a second child.
        if (lifecycle) {
          assert.equal(test.receive, current);
          await target.advance();
          await target.advance();
        }
        assert.throws(() => target.settings({ microphone: "enable" }), /read-only/);
        if (!quitActive) await target.stop();
        target.quit();
      } catch (e) {
        target.problem(e);
      }
    });
  }
  return { conduxSkydiveFixture: target };
}

async function dispose(controller) {
  const owner = test?.controller === controller;
  const start = performance.now();
  let sample;
  try {
    if (owner && quitActive) {
      assert.ok(test.quit <= start);
      sample = lifecycle ? await test.session.sample() : await controller.sampleActivePeer();
      if (lifecycle) {
        assert.ok(!sample.muted && sample.step === 2 && sample.value === 2);
        console.log("CONDUX_LIFECYCLE_AT_DISPOSAL", JSON.stringify(sample));
      } else {
        assert.ok(sample.new_frames > 0 && sample.new_samples > 0);
        console.log("CONDUX_STREAMING_AT_DISPOSAL", JSON.stringify(sample));
      }
    }
  } finally {
    if (owner && test.session) await shutdownSession();
    else await controller.shutdown();
  }
  if (owner) {
    const { states, commands, quit } = test;
    const cycle = [["visible", false], ["working", true], ["closed", false]];
    assert.deepEqual(states, [["closed", false], ...cycle, ...(sessionMode ? cycle : [])]);
    assert.equal(controller.settings(), null);
    assert.equal(controller.proof.exit, 0);
    const now = performance.now();
    console.log("CONDUX_FIXTURE_PROOF " + JSON.stringify({
      fromRenderer, quitActive, states, commands, sample, proof: controller.proof,
      quit_monotonic_ms: test.monotonic_ms,
      dispose_ms: Math.round(now - start), quit_to_closed_ms: Math.round(now - quit),
    }));
    console.log("CONDUX_FIXTURE_CONTEXT_DISPOSED");
  }
}

module.exports = { create, publish, dispose };
