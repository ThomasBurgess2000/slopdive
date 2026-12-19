import assert from "node:assert/strict";

function checkExit(proof) {
  assert.equal(proof.stop_reason, "stop");
  assert.equal(proof.forced, false);
  assert.equal(proof.exit, 0);
  assert.ok(proof.launcher_pid > 0);
  assert.equal(proof.probe_group, proof.launcher_pid, "Peer outside fallback signal group");
  assert.equal(proof.tree.event, "tree_empty");
  assert.equal(proof.tree.role, "peer");
}

function verifyRendererViews(lines, quitActive) {
  const closed = ["closed", false, null, "Start", "Closed"];
  const starting = ["starting", false, null, "Stop", "Starting"];
  const expected = [
    closed, "open",
    ["starting", true, null, "Stop", "Starting · Muted"],
    ["transport-ready", true, null, "Stop", "Transport ready · Muted"],
    ["app-ready", true, 0, "Stop", "Ready · Muted"],
    "stop", closed, "open", starting, starting,
    ["app-ready", false, 1, "Stop", "Ready"],
  ];
  if (!quitActive) expected.push("stop", closed);
  const actual = [];
  let index = 0;
  for (const line of lines) {
    if (line.startsWith("CONDUX_RENDERER_CALL ")) actual.push(line.split(" ")[1]);
    if (!line.startsWith("CONDUX_RENDERER_VIEW ")) continue;
    const { view, launcher, state, muted, value, action, text, dot, ink } =
      JSON.parse(line.slice("CONDUX_RENDERER_VIEW ".length));
    assert.equal(view, ++index);
    assert.equal(launcher, state === "closed" ? "closed" : "working");
    assert.ok(ink > 50, "Missing painted text");
    const color = muted ? [223, 91, 18] : state === "closed" ? [100, 116, 139]
      : state === "app-ready" ? [0, 134, 91] : [22, 119, 170];
    assert.ok(dot.length === 3 && dot.every((v, i) => Math.abs(v - color[i]) <= 3));
    actual.push([state, muted, value, action, text]);
  }
  assert.deepEqual(actual, expected);
}

function verifyRestart(lines, first, record) {
  const { proof, quitActive, states } = record;
  checkExit(first);
  assert.notEqual(first.launcher_pid, proof.launcher_pid);
  assert.notEqual(first.child_pid, proof.child_pid);
  assert.ok(first.tree.monotonic_ms <= record.quit_monotonic_ms);
  const cycle = [["visible", false], ["working", true], ["closed", false]];
  assert.deepEqual(states, [["closed", false], ...cycle, ...cycle]);
  const sessions = lines.filter(line => line.startsWith("CONDUX_SESSION ")).map(line => {
    const { stage, result, state } = JSON.parse(line.slice("CONDUX_SESSION ".length));
    return [stage, result, state];
  });
  verifySessions(sessions, quitActive);
}

function verifyLifecycle(lines, first, record) {
  const { proof, quitActive } = record;
  if (record.fromRenderer) verifyRendererViews(lines, quitActive);

  // Check the host's trace independently of the child's final self-report.
  const events = [];
  const order = [];
  const acks = [];
  for (const line of lines) {
    const [tag] = line.split(" ", 1);
    const payload = line.slice(tag.length + 1);
    if (tag === "CONDUX_LIFECYCLE_EVENT") {
      const event = JSON.parse(payload);
      order.push(event.event);
      events.push(event);
    } else if (tag === "CONDUX_SESSION") {
      const event = JSON.parse(payload);
      order.push(event.stage);
    } else if (tag === "CONDUX_OUTPUT_MUTED") {
      order.push("ack");
      acks.push(JSON.parse(payload));
    } else if (tag === "CONDUX_FIRST_PEER_CLOSED") order.push("reaped");
    else if (tag === "CONDUX_QUIT_REQUESTED") order.push("quit");
  }
  assert.deepEqual(order, [
    "waiting", "muted", "ack", "ready", "first-child-ready", "first-transport", "transport-only",
    "first-app", "status", "during-stop", "stopped", "reaped",
    "waiting", "ready", "second-app", "old-before-ready", "app-only", "second-transport",
    "repeat-transport", "old-after-ready", "status", ...(quitActive ? ["quit", "status", "status"] : []),
    "muted", "ack", "stopped", ...(quitActive ? [] : ["quit"]),
    "shutdown", "after-disposal",
  ]);
  assert.deepEqual(acks, [first.mute, proof.mute]);
  for (const [peer, early] of [[first, true], [proof, false]]) {
    const subset = events.filter(e => e.child_pid === peer.child_pid);
    assert.ok(peer.lifecycle && peer.child_pid > 0 && peer.mute.roundtrip_us >= 0);
    assert.equal(peer.mute.reason, early ? "startup" : quitActive ? "shutdown" : "stop");
    assert.equal(peer.mute.child_pid, peer.child_pid);
    assert.equal(peer.mute.before_ready, early);
    assert.deepEqual(peer.events, subset.map(e => e.event));
    assert.equal(subset.find(e => e.event === "muted").before_ready, early);
    assert.equal(subset.find(e => e.event === "ready").muted, early);
    const checks = subset.filter(e => e.event === "status");
    // During active quit step two is read normally and step three is
    // deliberately revoked in flight. The child must really have answered.
    assert.equal(checks.length, !early && quitActive ? 3 : 1);
    for (const [i, status] of checks.entries()) {
      assert.equal(status.muted, early);
      assert.equal(status.step, i + 1);
      assert.equal(status.value, early ? 0 : i + 1);
    }
    if (!early && quitActive) assert.equal(record.sample.child_pid, peer.child_pid);
  }
}

function verifySessions(sessions, quitActive) {
  const stale = { "transport-ready": "stale", "app-ready": "stale", failed: "stale", closed: "stale" };
  assert.deepEqual(sessions, [
    ["first-child-ready", "blocked", "starting"],
    ["first-transport", "transport-ready", "transport-ready"],
    ["transport-only", "blocked", "transport-ready"],
    ["first-app", "app-ready", "app-ready"],
    ["during-stop", "stale", "closing"],
    ["second-app", "starting", "starting"],
    ["old-before-ready", stale, "starting"],
    ["app-only", "blocked", "starting"],
    ["second-transport", "app-ready", "app-ready"],
    ["repeat-transport", "unchanged", "app-ready"],
    ["old-after-ready", stale, "app-ready"],
    ["shutdown", { stale: "stale", pending: quitActive ? "rejected" : "none" }, "disposed"],
    ["after-disposal", "blocked", "disposed"],
  ]);
}

function verifyLocalMedia(lines, first, record) {
  const second = record.proof;
  assert.deepEqual(lines.filter(l => l.startsWith("CONDUX_OUTPUT_MUTED "))
    .map(l => JSON.parse(l.slice("CONDUX_OUTPUT_MUTED ".length))), [first.mute, second.mute]);
  const events = lines.filter(line => /^CONDUX_RENDERER_(VIEW|CALL) |^CONDUX_FIRST_PEER_CLOSED /.test(line));
  let index = 0;
  function paint(text, action = "Stop") {
    const line = events.shift();
    assert.ok(line?.startsWith("CONDUX_RENDERER_VIEW "), "Expected UI view " + text);
    const view = JSON.parse(line.slice("CONDUX_RENDERER_VIEW ".length));
    assert.equal(view.view, ++index);
    assert.equal(view.action, action);
    assert.equal(view.text, text);
    assert.equal(view.launcher, action === "Start" ? "closed" : "working");
    assert.ok(view.ink > 50);
    assert.ok(view.maxError >= 0 && view.maxError <= 3);
    if (!text.startsWith("Streaming")) {
      assert.equal(view.state, { Closed: "closed", Starting: "starting", "Transport ready": "transport-ready" }[text]);
      assert.equal(view.media, null);
      assert.equal(view.muted, false);
      assert.equal(view.meter, "Audio idle");
      assert.equal(view.canInterrupt, false);
    }
    return view;
  }
  paint("Closed", "Start");
  for (const peer of [first, second]) {
    const initial = peer === first;
    assert.equal(peer.local_media, true);
    assert.equal(peer.mute.reason, initial ? "interrupt" : "stop");
    assert.equal(peer.stream_after_stop, "quiet");
    assert.equal(peer.pcm.leaked, 0);
    assert.ok(peer.pcm.active > 0 && peer.pcm.control > 480 && peer.pcm.silent > 480);
    assert.equal(peer.samples + 480, peer.pcm.active + peer.pcm.silent);
    assert.equal(events.shift(), "CONDUX_RENDERER_CALL open 52 62 24");
    paint("Starting");
    paint(initial ? "Transport ready" : "Starting");
    let last;
    const distinct = new Set();
    for (let step = 1; step <= (initial ? 7 : 4); step++) {
      if (step === 5) assert.equal(events.shift(), "CONDUX_RENDERER_CALL interrupt 270 159 0");
      const mute = step > 4;
      const view = paint(mute ? "Streaming · Muted" : "Streaming");
      const m = view.media;
      assert.equal(view.state, "app-ready");
      assert.equal(view.muted, mute);
      assert.equal(m.muted, mute);
      assert.equal(view.canInterrupt, !mute);
      assert.equal(m.child_pid, peer.child_pid);
      assert.equal(m.pid, peer.launcher_pid);
      assert.equal(m.step, step);
      assert.ok(m.new_frames >= 6 && m.new_samples >= 9600 && m.control > 1000);
      assert.ok(m.hz >= 420 && m.hz <= 460);
      assert.ok(mute ? m.peak === 0 : m.peak > 1000);
      assert.equal(view.meter, mute ? "Silent · Peak 0" : m.hz + " Hz · Peak " + m.peak);
      assert.match(m.digest, /^[0-9a-f]{64}$/);
      distinct.add(m.digest);
      if (last) {
        for (const field of ["frames", "samples", "video_pts", "audio_pts", "changes"]) {
          assert.ok(m[field] > last[field], field + " stalled");
        }
        for (const field of ["audio_rtp", "video_rtp"]) {
          assert.ok(m.packets[field] > last.packets[field], field + " stalled");
        }
      }
      last = m;
    }
    assert.ok(distinct.size >= 3 && peer.frames >= last.frames && peer.samples > last.samples);
    assert.equal(events.shift(), "CONDUX_RENDERER_CALL stop 52 62 24");
    if (initial) assert.ok(events.shift().startsWith("CONDUX_FIRST_PEER_CLOSED "));
    paint("Closed", "Start");
  }
  assert.equal(events.length, 0);
}

// Only accept evidence produced in the PID namespace before its teardown.
// A successful bwrap exit or an empty process list after the run is insufficient.
export function verifyHost(stdout, { preflight = false, virtualDesktop = false, cancelChooser = false,
  privatePortal = cancelChooser, sandboxedLauncher = false, fromRenderer, quitActive, lifecycle = false, localMedia = false }) {
  const lines = stdout.split(/\r?\n/).filter(line => line.startsWith("CONDUX_"));
  let cursor = -1;
  function expect(prefix) {
    const matches = lines.filter(line => line === prefix || line.startsWith(prefix + " "));
    assert.equal(matches.length, 1, "Expected one " + prefix);
    const index = lines.indexOf(matches[0]);
    assert.ok(index > cursor, "Out of order: " + prefix);
    cursor = index;
    return matches[0].slice(prefix.length + 1);
  }
  if (preflight) {
    const chooser = lines.filter(line => /^CONDUX_DESKTOP_(SESSION_|SOURCES |REQUEST_|CHOOSER |CANCELLED )/.test(line));
    assert.ok(!cancelChooser || virtualDesktop);
    assert.equal(chooser.length, cancelChooser ? 7 : 0);
    if (virtualDesktop) {
      assert.ok(!lines.some(line => line.startsWith("CONDUX_DESKTOP_BLOCKED")));
      assert.deepEqual(JSON.parse(expect("CONDUX_DESKTOP_ISOLATED")),
        { privateBus: true, privateHome: true, softwareOnly: true });
      assert.deepEqual(JSON.parse(expect("CONDUX_DESKTOP_PIPEWIRE")), { core: true });
      assert.deepEqual(JSON.parse(expect("CONDUX_DESKTOP_MONITOR")), { virtual: true, oneOutput: true });
      if (privatePortal) assert.deepEqual(JSON.parse(expect("CONDUX_DESKTOP_BACKEND_BOUND")), { privateCopy: true });
      const monitor = cursor;
      assert.deepEqual(JSON.parse(expect("CONDUX_DESKTOP_READY")),
        { gnomeBackend: true, screenCast: true, remoteDesktop: true });
      const layers = ["gnome-portal", "desktop-portal"];
      for (const line of lines.slice(monitor + 1, cursor)) {
        assert.ok(line.startsWith("CONDUX_DESKTOP_INTERFACES "));
        const observation = JSON.parse(line.slice("CONDUX_DESKTOP_INTERFACES ".length));
        assert.equal(observation.layer, layers[0]);
        if (observation.screenCast === true && observation.remoteDesktop === true) layers.shift();
      }
      assert.equal(layers.length, 0, "Both portal layers must export capture and input before launch");
    }
    if (sandboxedLauncher) {
      const facts = JSON.parse(expect("CONDUX_DESKTOP_SANDBOX_FACTS"));
      assert.equal(facts.parent.noNewPrivileges, true);
      assert.equal(facts.parent.effectiveCaps, false);
      assert.equal(facts.app?.noNewPrivileges, true);
      assert.equal(facts.app?.effectiveCaps, false);
      assert.ok(!lines.some(line => line.startsWith("CONDUX_DESKTOP_FAILED_DRAIN")));
    }
    expect("CONDUX_PREFLIGHT_BOUND");
    if (!sandboxedLauncher) {
      const connection = JSON.parse(expect("CONDUX_PREFLIGHT_CONNECTION"));
      assert.equal(typeof connection.primaryWindow, "boolean");
      assert.deepEqual(connection, { adapter: "loaded", native: "missing-client",
        preparation: "missing-owner", surface: "empty", primaryWindow: connection.primaryWindow });
    }
    const portal = JSON.parse(expect("CONDUX_PREFLIGHT_PORTAL"));
    assert.ok(Number.isSafeInteger(portal.portalInterfaces) && portal.portalInterfaces > 0);
    if (virtualDesktop) {
      for (const [capability, required] of [[portal.screenCast, 1], [portal.remoteDesktop, 3]]) {
        assert.ok(Number.isInteger(capability?.version) && capability.version > 0 && capability.methods === true);
        assert.ok(Number.isInteger(capability.types) && capability.types >= 0 &&
          capability.types <= 0xffffffff && (capability.types & required) === required);
      }
      assert.deepEqual(portal, {
        portalInterfaces: portal.portalInterfaces,
        screenCast: portal.screenCast, remoteDesktop: portal.remoteDesktop, pipeWireSocket: true,
        mutterScreenCast: true, mutterRemoteDesktop: true, blocker: null, consent: "not-requested",
      });
    } else assert.deepEqual(portal, {
      portalInterfaces: portal.portalInterfaces,
      screenCast: null, remoteDesktop: null, pipeWireSocket: false,
      mutterScreenCast: false, mutterRemoteDesktop: false,
      blocker: "screen-cast-unavailable", consent: "not-requested",
    });
    if (sandboxedLauncher) {
      assert.ok(virtualDesktop && !cancelChooser);
      const proof = JSON.parse(expect("CONDUX_PREFLIGHT_RENDERER"));
      assert.ok(["enabled", "default"].includes(proof.preference));
      assert.deepEqual(proof, { missingClient: true, empty: true, primary: true, hidden: true,
        unopened: true, normalSandbox: true, preference: proof.preference, noNode: true, isolated: true,
        stable: true, filtered: true, additionalFilter: true, nestedPid: true, noNewPrivileges: true, noCaps: true });
      assert.deepEqual(JSON.parse(expect("CONDUX_PREFLIGHT_SANDBOXED")),
        { signedOut: true, hidden: true, sandbox: true, isolated: true, rendererFilter: true, missingClient: true });
      expect("CONDUX_PREFLIGHT_RELEASED");
      expect("CONDUX_PREFLIGHT_DISPOSED 0");
      const { host, sandbox } = verifyTrees(expect, true, false, privatePortal);
      return { host_drain_ms: host.drain_ms, sandbox_drain_ms: sandbox.drain_ms };
    }
    const bound = cursor;
    assert.deepEqual(JSON.parse(expect("CONDUX_PREFLIGHT_ACCESS_LOST")), { hadRevision: true });
    const checks = lines.slice(bound + 1, cursor);
    assert.deepEqual(JSON.parse(expect("CONDUX_PREFLIGHT_PORTAL_CLOSED")), { code: 0, reason: "disconnect" });
    const disconnected = cursor;
    expect("CONDUX_PREFLIGHT_RENDERER hidden");
    assert.deepEqual(lines.slice(disconnected + 1, cursor), [
      'CONDUX_PREFLIGHT {"phase":"stale","during":"launch"}',
      'CONDUX_PREFLIGHT {"phase":"stale","during":"availability"}',
    ]);
    assert.ok(lines.every(line => /^CONDUX_(PREFLIGHT|HOST_TREE|SANDBOX_TREE)/.test(line) ||
      (virtualDesktop && line.startsWith("CONDUX_DESKTOP_"))),
      "Unexpected peer or fixture evidence");
    assert.equal(lines.filter(line => line.startsWith("CONDUX_PREFLIGHT ")).length, checks.length + 2);
    verifyPreflightChecks(checks);
    expect("CONDUX_PREFLIGHT_RELEASED");
    expect("CONDUX_PREFLIGHT_DISPOSED 0");
    const { host, sandbox } = verifyTrees(expect, virtualDesktop, cancelChooser);
    return { host_drain_ms: host.drain_ms, sandbox_drain_ms: sandbox.drain_ms };
  }
  expect("CONDUX_FIXTURE_CONTEXT_CREATED");
  expect("CONDUX_FIXTURE_WINDOW_BOUND");
  const first = lifecycle || localMedia ? JSON.parse(expect("CONDUX_FIRST_PEER_CLOSED")) : null;
  const calls = fromRenderer ? ["open"] : ["open", "open"];
  if (lifecycle) calls.unshift("open", "stop");
  if (localMedia) calls.unshift("open", "interrupt", "stop");
  if (!quitActive) calls.push("stop");
  assert.deepEqual(lines.filter(line => line.startsWith("CONDUX_RENDERER_CALL ")).map(line => line.split(" ")[1]),
    fromRenderer ? calls : []);
  assert.equal(expect("CONDUX_QUIT_REQUESTED"), quitActive ? "working" : "closed");
  let sample;
  if (quitActive) {
    sample = JSON.parse(expect(lifecycle ? "CONDUX_LIFECYCLE_AT_DISPOSAL" : "CONDUX_STREAMING_AT_DISPOSAL"));
    if (lifecycle) assert.ok(!sample.muted && sample.step === 2 && sample.value === 2);
    else assert.ok(sample.pid > 0 && sample.new_frames > 0 && sample.new_samples > 0);
  }
  const record = JSON.parse(expect("CONDUX_FIXTURE_PROOF"));
  assert.equal(record.fromRenderer, fromRenderer);
  assert.equal(record.quitActive, quitActive);
  assert.deepEqual(record.commands, calls);
  assert.deepEqual(record.sample, sample);
  assert.ok(record.dispose_ms >= 0 && record.quit_to_closed_ms >= record.dispose_ms &&
    record.quit_to_closed_ms < 4000, "Slow quit or invalid timings");
  const { proof } = record;
  if (localMedia || lifecycle) verifyRestart(lines, first, record);
  if (localMedia) verifyLocalMedia(lines, first, record);
  else if (lifecycle) verifyLifecycle(lines, first, record);
  else {
    assert.equal(proof.fixture_actions, 1);
    assert.equal(proof.stream_after_stop, "quiet");
  }
  checkExit(proof);
  if (sample) assert.equal(sample.pid, proof.launcher_pid);
  expect("CONDUX_FIXTURE_CONTEXT_DISPOSED");
  const { host, sandbox } = verifyTrees(expect);
  // Node hrtime and Python monotonic share CLOCK_MONOTONIC on Linux.
  const elapsed = tree => tree.monotonic_ms - record.quit_monotonic_ms;
  assert.ok(quitActive ? elapsed(proof.tree) >= 0 : elapsed(proof.tree) <= 0);
  assert.ok(elapsed(host) >= 0 && elapsed(host) <= elapsed(sandbox) && elapsed(sandbox) < 8000,
    "Invalid or slow host shutdown");
  return { peer_closed_ms: record.quit_to_closed_ms, host_tree_ms: elapsed(host),
    sandbox_tree_ms: elapsed(sandbox) };
}

function verifyTrees(expect, virtualDesktop = false, cancelChooser = false, privatePortal = cancelChooser) {
  const host = JSON.parse(expect("CONDUX_HOST_TREE"));
  if (cancelChooser) {
    const read = key => JSON.parse(expect("CONDUX_DESKTOP_" + key));
    for (const reason of ["owner", "shutdown"]) {
      const prefix = reason === "owner" ? "" : "WARM_";
      const record = key => read(prefix + key);
      assert.deepEqual(record("SESSION_CREATED"), { exported: true });
      assert.deepEqual(record("SOURCES"), { monitorOnly: true });
      assert.deepEqual(record("REQUEST_PENDING"), { exported: true });
      assert.deepEqual(record("CHOOSER"), { visible: true, backendMatched: true });
      assert.deepEqual(record("REQUEST_CLOSED"), { closeReturned: true, removed: true });
      const cancel = record("CANCELLED");
      assert.equal(cancel.byCaller, true);
      assert.ok(["none", "cancelled"].includes(cancel.startResponse));
      assert.equal(cancel.windowGone, true);
      const session = record("SESSION_CLOSED");
      assert.equal(session.removed, true);
      assert.equal(typeof session.closeCalled, "boolean");
      assert.equal(typeof session.closedSignal, "boolean");
      assert.ok(session.closeCalled || session.closedSignal);
      assert.deepEqual(record("WITHDRAWAL"), { reason, reused: true, drained: true });
    }
    assert.deepEqual(read("NATIVE_OBSERVER"), { code: 0, reason: "disconnect" });
    assert.deepEqual(read("OWNERS"), { compositor: true, frontend: true, backend: true });
    assert.deepEqual(read("BACKEND_STATUS"), { exitCode: null });
    expect('CONDUX_DESKTOP_INTERFACES {"layer":"chooser","screenCast":true,"remoteDesktop":true}');
    assert.deepEqual(read("HEALTH"), { sameProcess: true, responsive: true });
  }
  if (privatePortal) assert.deepEqual(JSON.parse(expect("CONDUX_DESKTOP_BACKEND_REAPED")), { clean: true });
  if (virtualDesktop) {
    assert.deepEqual(JSON.parse(expect("CONDUX_DESKTOP_STOPPED")), { processesReaped: true, forced: false });
  }
  const sandbox = JSON.parse(expect("CONDUX_SANDBOX_TREE"));
  for (const [tree, role] of [[host, "host"], [sandbox, "sandbox"]]) {
    assert.equal(tree.event, "tree_empty");
    assert.equal(tree.role, role);
  }
  assert.ok(host.monotonic_ms <= sandbox.monotonic_ms);
  return { host, sandbox };
}

function verifyPreflightChecks(lines) {
  const checks = lines.map(line => {
    assert.ok(line.startsWith("CONDUX_PREFLIGHT "));
    return JSON.parse(line.slice("CONDUX_PREFLIGHT ".length));
  });
  // Login and policy publication may still be settling on a fresh profile.
  // Inconclusive reads cannot satisfy a required observation.
  const phases = [];
  for (const row of checks) {
    if (row.phase === "stale") {
      if (row.during === "availability") continue;
      assert.deepEqual(row, { phase: "stale", during: "launch" });
      phases.push("stale");
      continue;
    }
    const { account, evaluation, network, phase } = row;
    const expected = { phase, account, evaluation, network, eligibility: "unknown", gateReads: 0, visible: false };
    if (phase === "launch") {
      expected.result = "signed-out";
      expected.local = { openRequests: 0, settingsReady: false, composer: "closed", preparation: "idle", session: "closed" };
    }
    assert.deepEqual(row, expected);
    assert.ok(["signed-out", "unknown"].includes(account));
    assert.ok(["absent", "unknown"].includes(evaluation));
    assert.ok(["unrestricted", "not-unrestricted", "unknown"].includes(network));
    if ([account, evaluation, network].includes("unknown")) {
      assert.equal(phase, "availability");
      continue;
    }
    phases.push(phase);
  }
  assert.deepEqual(phases, ["availability", "stale", "availability", "launch", "stale",
    "availability", "launch", "availability"]);
}
