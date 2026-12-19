// Only generated input and refusals. No getUserMedia, guest startup, live
// sign-in, capture permission, actual session or positive gate is supplied.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { LiveVoice, pumpMicrophone } from "./live-voice.mts";
import { WindowDesktop } from "./window-desktop.mts";
import guest from "./disposable.cjs";

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const turn = () => new Promise(r => setImmediate(r));

test("private voice boot token is unique, scoped to its kit, and insufficient to enable capture", () => {
  const hash = "d".repeat(40);
  const base = "skydive_visible skydive_online skydive_persistent kit_revision=" + hash;
  assert.equal(guest.voiceBoot(base, hash), false);
  const selected = base + " skydive_voice";
  assert.equal(guest.voiceBoot(selected, hash), true);
  for (const boot of [selected + " skydive_voice", selected + "=1", selected + " skydive_voice=1",
                      selected.replace("skydive_persistent", ""), selected.replace(hash, hash.slice(2))])
    assert.equal(guest.voiceBoot(boot, hash), false);
  assert.equal(guest.voicePermitted(), false);
  const runner = read("run-host.mjs");
  assert.match(runner, /voiceGuest \? guest\.guestVoiceArgs\(import\.meta\.url\) : \[\]/);
  assert.match(runner, /!voiceGuest && persistent && candidate/);
  const launcher = read("open-voice");
  assert.match(launcher, /codex-guest\.lock .*--guest-voice/);
  assert.doesNotMatch(launcher, /device|sudo|no-sandbox|permission|disable-/);
});

test("generated binary chunks yield ordered mono 10 ms frames with only one pending write", async () => {
  const bytes = new Uint8Array(960 * 10 + 77);
  for (let i=0; i<bytes.length; i++) bytes[i]=(i*29+37)%256;
  let n=0, pending=false;
  const pieces = [bytes.slice(0,71), bytes.slice(71,1895), bytes.slice(1895,5000),
    bytes.slice(5000,8550), bytes.slice(8550)];
  const input = new ReadableStream({ start(c) { for (const part of pieces) c.enqueue(part); c.close(); } });
  await pumpMicrophone(input, async pcm => {
    assert.equal(pending, false);
    pending=true;
    assert.equal(pcm.byteLength,960);
    assert.equal(pcm.buffer.byteLength,960);
    assert.equal(pcm.byteOffset,0);
    assert.ok(pcm.every((v,i) => v===bytes[n*960+i]));
    await turn();
    pending=false;
    n++;
    return true;
  }, () => true, new AbortController().signal);
  assert.equal(n,10);
  assert.ok(pieces.every(part=>part.every(v=>v===0)));
  assert.equal(input.locked,false);
});

test("interruption during a pending write drops the remaining queue and prevents late writes", async () => {
  const abort = new AbortController(), pending = Promise.withResolvers(), entered = Promise.withResolvers();
  let count=0, stopped=0;
  const piece = new Uint8Array(2880).fill(8);
  const input = new ReadableStream({ start(c) { c.enqueue(piece); }, cancel() { stopped++; } });
  const work = pumpMicrophone(input, pcm => { count++; entered.resolve(pcm); return pending.promise; },
    () => true, abort.signal);
  const first = await entered.promise;
  abort.abort();
  await assert.rejects(work);
  assert.ok(first.every(v=>!v) && piece.every(v=>!v));
  pending.resolve(true);
  await turn();
  assert.equal(count,1);
  assert.equal(stopped,1);
});

test("unsupported blocks and stale source cannot reach the binary sink", async () => {
  for (const chunk of [new Uint8Array(0), new Uint8Array(3841), new Uint8Array(963).subarray(3),
                       new Uint8Array(new SharedArrayBuffer(960)), "not audio"]) {
    const input = new ReadableStream({start(c){c.enqueue(chunk);c.close();}});
    await assert.rejects(pumpMicrophone(input, assert.fail, () => true, new AbortController().signal));
  }
  await pumpMicrophone(new ReadableStream(), assert.fail, () => false, new AbortController().signal);
});

test("missing owner, withdrawn authority and pending cancellation never start a sink", async () => {
  const desktop=new WindowDesktop(()=>false);
  assert.equal(desktop.canUseMicrophone(AbortSignal.abort()),false);
  assert.equal(await desktop.startMicrophone(AbortSignal.abort(),assert.fail),false);
  const never={startMicrophone:()=>assert.fail("no authorized writer")};
  const expired=new LiveVoice(AbortSignal.abort(),AbortSignal.abort(),{request:assert.fail},()=>false);
  assert.equal(await expired.start(never),false);
  assert.equal(expired.permission,undefined);
  const pending=Promise.withResolvers();
  const control=new AbortController();
  const owner=new LiveVoice(control.signal,control.signal,{request:()=>pending.promise},()=>true);
  assert.equal(await owner.start(never), false);
  const waiting=owner.start(never,assert.fail);
  owner.stop(true);
  assert.equal(await waiting,false);
  let late=0;
  pending.resolve({permission:AbortSignal.abort(),close(){late++;}});
  await turn();
  assert.equal(late,1);
  assert.equal(owner.permission,undefined);
  assert.equal(owner.phase,"stopped");
  assert.equal(await owner.start(never),false);
});

test("only a voice guest can supply a portal display for microphone operation, with no dependence on clips", async () => {
  const owner = (await import("./calculator-owner.cjs")).default;
  assert.equal(owner.openFixture({closed: true}, new AbortController().signal), undefined);
  assert.equal(owner.openFixture({closed: false}, AbortSignal.abort()), undefined);
  assert.doesNotMatch(owner.available.toString(), /inputs|clips|readPair/);
  const host = read("launch-host.cjs");
  assert.match(host, /if \(voicePermitted\(\)\) context.openDesktop = \(intent, end\) => chooser.openDesktop\(intent, end\)/);
  const code = read("live-voice.mts");
  assert.match(code, /stream.permission !== this.permission[\s\S]*open\(this.#intent\)/);
  assert.match(code, /this.#share\(session,open,stream.permission\)/);
  assert.match(code, /permission \? session.startMicrophone\(this.#grant, this.#intent, permission\)/);
  assert.match(code, /sink.bindDesktop\(display\)[\s\S]*this.#frame\(display, sink\)[\s\S]*this.#phase = "listening"/);
  assert.doesNotMatch(code, /takeCalculatorButton|applyCalculatorLease|PrivateCalculator|120_000/);
  assert.doesNotMatch(code, /readPair|readFile|startManualVoice|startSyntheticVoice/);
});

test("a denied microphone request cannot open the desktop or begin a session", async () => {
  const owner = new LiveVoice(new AbortController().signal, new AbortController().signal,
    {request:async()=>undefined},()=>true);
  assert.equal(await owner.start({startMicrophone:assert.fail}, assert.fail), false);
  assert.equal(owner.phase, "stopped");
  assert.equal(owner.permission, undefined);
});

test("no renderer PCM or permission setter and no recording or devices in the guest test path", () => {
  const code=read("launch-host.cjs");
  const rpc=code.slice(code.indexOf("class Availability"),code.indexOf("const services ="));
  assert.match(rpc,/startMicrophone\(revision\) \{ return guard\.startMicrophone\(revision\); \}/);
  for (const src of [rpc,read("launcher-ui.mjs")]) {
    assert.doesNotMatch(src,/microphoneGrant|enumerateDevices|getUserMedia|MediaRecorder|AudioWorklet|\.write\(pcm|\.request\(intent/);
  }
  assert.match(read("window-desktop.mts"),/get microphoneGrant\(\)/);
  assert.doesNotMatch(read("live-voice.mts"),/JSON\.|console\.|postMessage|fs\b|base64|fetch\(/);
});

test("the local waveform follows PCM energy, releases gradually and never changes the audio", async () => {
  const {microphoneLevel} = await import("./live-voice.mts");
  const quiet = new Uint8Array(960);
  const loud = new Uint8Array(new Int16Array(480).fill(12000).buffer);
  const before = loud.slice();
  assert.equal(microphoneLevel(quiet,0),0);
  const level = microphoneLevel(loud,0);
  assert.ok(level > .95);
  assert.ok(microphoneLevel(quiet,level) < level && microphoneLevel(quiet,level) > .85);
  assert.deepEqual(loud,before);
});
