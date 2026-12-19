// Isolated one-peer regression. No relay, remote description, service, second
// peer, captured media, host eligibility result or successful session callback.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { LocalDesktop } from "../local-companion.mts";
import { desktopApplicationPlan, nativeChannel } from "./admission.mts";
import { stageConnection } from "./stage.mjs";

const dev = await readFile("/proc/net/dev", "utf8");
assert.ok(dev.trimEnd().split("\n").slice(2).every(l => l.split(":")[0].trim() === "lo"),
          "Requires a private network namespace");
const dir = await mkdtemp(join(tmpdir(), "linux-peer-"));
const plan = Object.freeze({ ...nativeChannel, ...desktopApplicationPlan.media });
let exchangeCalls = 0;
function forbidExchange() {
  exchangeCalls++;
  throw Error("A signalling exchange is forbidden in this check");
}
function counters(before, after) {
  assert.ok(before.audio > 0 && before.video > 0);
  assert.ok(after.audio > before.audio && after.video > before.video);
  return { audio: after.audio - before.audio, video: after.video - before.video };
}

async function verify() {
  await stageConnection(dir, { nicePlugin: process.argv[2] });
  const load = name => import(pathToFileURL(join(dir, "connection", name + ".mjs")));
  const { NativePeer } = await load("native-peer");
  const { LinuxSessionOwner, LinuxSignallingClient, preparePeer, prepareDesktopStartup,
    desktopApplicationPlan: stagedPlan } = await load("session");
  assert.deepEqual(stagedPlan, desktopApplicationPlan);
  const { context, initial: inline, afterReady } = prepareDesktopStartup();
  assert.equal(inline.length + afterReady.length, 0);
  const issuer = new AbortController();
  const contract = new LinuxSignallingClient({ revoked: issuer.signal, request: forbidExchange });
  assert.deepEqual(contract.channel, plan);
  assert.equal(contract.channel.direction, "sendrecv");
  const closed = new NativePeer(issuer.signal);
  try {
    const sample = new Uint8Array(960);
    assert.equal(await closed.continueToCalculator(), false);
    assert.equal(await closed.writeMicrophone(sample), false);
    assert.equal(await closed.startMicrophone(), false);
    assert.equal(await closed.continueToCalculator(), false);
    assert.equal(await closed.writeMicrophone(sample), false);
    await Promise.all([closed.stopMicrophone(), closed.stopMicrophone()]);
    assert.equal(await closed.startMicrophone(), false);
  } finally { await closed.close(); }
  assert.ok(closed.closed);
  assert.equal(await closed.continueToCalculator(), false);
  assert.equal(exchangeCalls, 0);
  console.log("PASS  Staged audio boundary refused input before setup and after Stop, zero exchanges");
  if (process.argv[3] === "--audio-boundary") return;
  assert.throws(() => new LinuxSessionOwner(), /client unavailable/);
  for (const change of [{ id: -1 }, { ordered: undefined }, { audioPT: plan.videoPT }, { label: "\0" }]) {
    assert.throws(() => new LinuxSessionOwner({ ...contract, exchange: forbidExchange,
      channel: { ...plan, ...change } }), /media plan/);
  }
  await assert.rejects(new LinuxSessionOwner(contract).reserve(AbortSignal.abort()), /Retired/);
  assert.throws(() => new LinuxSessionOwner({ ...contract, exchange: forbidExchange, desktopGrant: true }),
                /Invalid desktop grant/);
  const expired = new LinuxSessionOwner({ ...contract, exchange: forbidExchange, desktopGrant: AbortSignal.abort() });
  await assert.rejects(expired.reserve(issuer.signal), /Retired/);
  console.log("PASS  Absent client, invalid media plan and revoked owner blocked");

  for (let run = 1; run <= 3; run++) {
    // Discard only the private staged copy. The original passive path must
    // remain usable without the optional editor or its Python imports.
    if (run === 3) await rm(join(dir, "guest-surface.py"), { force: true });
    const lifetime = new AbortController();
    const timer = setTimeout(() => lifetime.abort(), run === 1 ? 60_000 : 12_000);
    const peer = new NativePeer(lifetime.signal);
    const events = [];
    try {
      const settings = run === 3 ? { ...plan, direction: "sendonly" } : plan;
      const initial = await peer.prepare(settings);
      assert.deepEqual(initial.media, ["audio", "video", "application"]);
      assert.equal(initial.width, context.width);
      assert.equal(initial.height, context.height);
      assert.equal(await peer.surface(0, "activate"), false);
      assert.equal(await peer.surface(0, "band"), false);
      assert.equal(await peer.startSyntheticVoice(assert.fail), false);
      assert.equal(await peer.surface(-1, "activate"), false);
      assert.equal(await peer.surface(0, "edit", { kind: "key", name: "Enter" }), false);
      assert.equal(await peer.surface(0, "edit", { kind: "click", x: 640, y: 0 }), false);
      await peer.gatherLoopback({
        gathered: () => events.push("local-ice-complete"),
        transportReady: () => events.push("unexpected-transport"),
        message: () => events.push("unexpected-message"),
        transportFailed: () => events.push("unexpected-failure"),
      });
      await wait(350);
      for (let i = 0; !events.length && i < 30; i++) await wait(100);
      const observed = await peer.sample();
      const delta = counters(initial, observed);
      assert.equal(observed.pictureReferences, 0);
      assert.ok(observed.standby?.audio > 0 && observed.standby?.video > 0, "Missing blank/silent standby");
      assert.deepEqual(events, ["local-ice-complete"]);
      assert.equal(await peer.surface(1, "activate"), false);
      assert.equal(await peer.surface(1, "edit", { kind: "insert", text: "inert" }), false);
      assert.equal(await peer.surface(1, "band"), false);
      assert.equal(await peer.startSyntheticVoice(assert.fail), false);
      // No offer export. Only verify that the local description was applied.
      console.log(JSON.stringify({ run, sections: initial.media, direction: settings.direction, localDescription: true,
        screenContextMatched: true,
        encodedBufferDelta: delta, iceComplete: events.length > 0, transportReady: false }));
      if (run === 1) {
        for (let round = 1; round <= 2; round++) {
          const proof = await peer.checkMedia();
          assert.ok(proof.visualMatch && proof.speechMatch && proof.modalitiesDistinct &&
            proof.ordered && proof.videoFrames === 60 && proof.audioSamples >= 6 * 48000 &&
            proof.distinctCodes === round * 2, "Local challenge failed post-codec verification");
          console.log(JSON.stringify({ round, frames: proof.videoFrames, samples: proof.audioSamples,
            matchedSpeech: true, matchedVisual: true, ordered: true, distinctCodes: proof.distinctCodes }));
          assert.deepEqual(events, ["local-ice-complete"]);
        }
        for (let round = 1; round <= 2; round++) {
          const proof = await peer.checkVoice();
          for (const field of ["instructionMatch", "visualMatch", "speechMatch", "modalitiesDistinct", "ordered"])
            assert.equal(proof[field], true, "Post-codec voice check failed at " + field);
          assert.ok(proof.visualMatch && proof.speechMatch && proof.instructionMatch &&
            proof.modalitiesDistinct && proof.ordered && proof.videoFrames === proof.expectedFrames &&
            proof.videoFrames > 60 && proof.audioSamples >= proof.expectedFrames * 4800 &&
            proof.distinctCodes === 4 + round * 2, "Spoken instruction or challenge failed after decoding");
          assert.equal((await peer.sample()).pictureReferences, 0);
          console.log(JSON.stringify({ voiceRound: round, frames: proof.videoFrames, samples: proof.audioSamples,
            instructionMatched: true, matchedSpeech: true, matchedVisual: true, ordered: true }));
          assert.deepEqual(events, ["local-ice-complete"]);
        }
      }
    } finally {
      clearTimeout(timer);
      lifetime.abort();
      await Promise.all([peer.close(), peer.close()]);
      assert.equal(peer.closed, true);
    }
  }

  const owner = new LinuxSessionOwner(contract);
  assert.equal(await owner.startSyntheticVoice(AbortSignal.abort()), false);
  await assert.rejects(owner.openSyntheticSurface(AbortSignal.abort()), /No current/);
  const first = new AbortController();
  const prep = owner.reserve(first.signal);
  assert.equal(owner.reserve(first.signal), prep);
  await assert.rejects(owner.reserve(new AbortController().signal), /owned/);
  const warm = await prep;
  try {
    assert.equal(await owner.reserve(first.signal), warm);
    assert.equal(await owner.startSyntheticVoice(first.signal), false);
    assert.equal(await warm.startSyntheticVoice(first.signal), false);
    assert.equal(owner.evidence.voiceStarts, 0);
    await assert.rejects(owner.openSyntheticSurface(first.signal), /No current/);
    await assert.rejects(warm.openSurface(first.signal), /surface unavailable/);
    assert.throws(() => warm.applicationReady(first.signal), /readiness/);
    await assert.rejects(warm.submit("offline", forbidExchange, first.signal), /No active/);
    const before = await warm.controller.sampleActivePeer();
    await wait(300);
    counters(before, await warm.controller.sampleActivePeer());
  } finally {
    await Promise.all([warm.controller.shutdown(), warm.controller.shutdown()]);
  }
  console.log("PASS  Real warm offer reuse, owner isolation, no unused-reservation leak");

  const pending = new AbortController();
  const pendingOffer = owner.reserve(pending.signal);
  await wait(5);
  pending.abort();
  await assert.rejects(pendingOffer);
  assert.equal(exchangeCalls, 0);
  console.log("PASS  Cancellation while native preparation is in flight");
  const timed = new LinuxSessionOwner({ ...contract, exchange: forbidExchange, startupMs: 1 });
  await assert.rejects(timed.reserve(new AbortController().signal));
  assert.equal(exchangeCalls, 0);
  console.log("PASS  Preparation deadline reclaims the native child");

  const output = [];
  const desktop = new LocalDesktop({
    initialize: async () => {}, settingsReady: () => true,
    prepare: preparePeer(owner, event => output.push(event.kind)), shutdown: async () => {},
  });
  try {
    await desktop.open();
    await Promise.all([desktop.prepare(), desktop.prepare()]);
    await desktop.connect();
    assert.equal(desktop.state.session, "starting");
    await assert.rejects(owner.reserve(new AbortController().signal), /owned/);
    desktop.edit("local-only");
    assert.equal(await desktop.submit(), "pending");
    issuer.abort();
    await assert.rejects(owner.reserve(new AbortController().signal), /retired/i);
  } finally {
    await desktop.shutdown();
  }
  assert.deepEqual(output, ["clear"]);
  assert.equal(exchangeCalls, 0);
  console.log("PASS  LocalDesktop, consumed reservation, pending draft, revocation, clean stop");
  console.log("PASS  No broker exchange, remote description, answer or reply");
}
try {
  await verify();
} finally {
  await rm(dir, { recursive: true, force: true });
}
