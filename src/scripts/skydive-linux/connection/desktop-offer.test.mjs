// No service, credentials or successful response. Dispatch and failure handling only.
import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopOffer, LinuxSignallingClient, prepareDesktopStartup, prepareOrdinaryOffer } from "./session.mts";
const offer = Object.freeze({type: "offer", sdp: "local-untransmitted-description"});
const principal = Object.freeze({accountId: "offline-account", userId: "offline-user"});

function fixture(intercept, policy = () => true, report, beginExchange, mabel) {
  const revoke = new AbortController();
  let permitted = false, lookups = 0, attempts = 0;
  const wrapper = {
    isDesktopAuthAllowedUrl: policy,
    fetchAuthenticatedResponse(url, init) {
      attempts++;
      return intercept(url, init);
    },
  };
  const transport = createDesktopOffer({
    mabel, expectedPrincipal: principal, revoked: revoke.signal, report, beginExchange,
    assertCurrent() { if (!permitted) throw Error("no permission"); },
    get fetchWrapper() { lookups++; return wrapper; },
  });
  return { transport, client: new LinuxSignallingClient(transport), revoke,
    get attempts() { return attempts; }, get lookups() { return lookups; },
    allow() { permitted = true; }, withdraw() { permitted = false; } };
}
function send(f, signal = new AbortController().signal) {
  const {initial, context} = prepareDesktopStartup();
  const prepared = prepareOrdinaryOffer(offer, signal, initial, context);
  return f.transport.request(prepared.offer, signal, initial, context, prepared.applicationPart);
}

test("registration reads no transport and an ungranted start never reaches it", async () => {
  const f = fixture(assert.fail);
  assert.equal(f.transport.revoked, f.revoke.signal);
  assert.equal(f.lookups, 0);
  await assert.rejects(send(f), /no permission/);
  assert.equal(f.lookups, 0);
  f.allow();
  f.revoke.abort();
  await assert.rejects(send(f), {name: "AbortError"});
  assert.equal(f.attempts, 0);
});

test("the main-process API receives one object with the native fresh voice envelope", async () => {
  let body, target, options;
  const f = fixture((url, init) => {
    init.onDispatch();
    target = url;
    body = JSON.parse(JSON.stringify(init.body)); // same operation as the pinned host
    options = init;
    throw Error("local stop before IO");
  });
  f.allow();
  await assert.rejects(f.client.exchange(offer, new AbortController().signal), /signalling operation failed/);
  assert.equal(f.attempts, 1);
  assert.equal(new URL(target).protocol, "https:");
  assert.equal(new URL(target).search, "");
  assert.equal(target.includes("?"), false);
  assert.deepEqual(options.expectedPrincipal, principal);
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "error");
  assert.equal(options.signal.aborted, true);
  assert.equal(options.headers, undefined);
  assert.deepEqual(Object.keys(body), ["session","transport"]);
  assert.deepEqual(body.transport, {type:"webrtc",dcid:0,sdp:offer.sdp});
  assert.equal(body.session.type, "skydive");
  assert.equal(body.session.frame_telemetry, true);
  assert.equal(body.session.computer.inspect, undefined);
  assert.deepEqual(body.session.input, []);
  assert.equal(body.session.model, undefined);
  assert.equal(body.session.context, prepareDesktopStartup().context.description);
  const c = body.session.computer;
  assert.equal(c.platform, "macos");
  assert.deepEqual(c.timing, {sleep_mode:"relative",client_monotonic:true,client_action_freshness:true});
  assert.deepEqual(c.command_extensions, ["confirm","hangup"]);
  assert.deepEqual(c.keyboard.keys, [...Array.from({length:20},(_,i)=>"f"+(i+1)),"help"]);
  assert.deepEqual(c.keyboard.symbolic_hotkeys, []);
  assert.deepEqual(c.drawing.supported, []);
  assert.deepEqual(c.previews, ["label_text"]);
  assert.doesNotMatch(JSON.stringify(body), /offline-account|offline-user|authorization|token/i);
});

test("the ordinary destination check cannot be skipped", async () => {
  const f = fixture(assert.fail, () => false);
  f.allow();
  await assert.rejects(send(f), /not permitted/);
  assert.equal(f.attempts, 0);
});

test("malformed, reused and changed-owner dispatches cannot proceed", async () => {
  const f = fixture((_url, init) => { f.withdraw(); init.onDispatch(); assert.fail(); });
  f.allow();
  const s = prepareDesktopStartup(), signal = new AbortController().signal;
  await assert.rejects(f.transport.request(offer, signal, s.initial, s.context, "{}"), /Unexpected desktop/);
  await assert.rejects(f.transport.request(offer, signal, [], s.context, "{}"), /Mismatched/);
  assert.equal(f.lookups, 0);
  await assert.rejects(send(f), /no permission/);
  const replay = fixture((_url, init) => { init.onDispatch(); init.onDispatch(); assert.fail(); });
  replay.allow();
  await assert.rejects(send(replay), /Stale desktop dispatch/);
});

test("workspace denial takes precedence even before transport dispatch", async () => {
  const f = fixture(() => ({
    workspaceIpAuthorizationError: {}, get response() { assert.fail("response read"); },
  }));
  f.allow();
  await assert.rejects(send(f), /Workspace authorization denied/);
});

async function rejected(response, expected) {
  const events = [];
  const f = fixture((_url, init) => {
    init.onDispatch();
    return { response, signal: init.signal };
  }, undefined, stage => events.push(stage));
  f.allow();
  await assert.rejects(f.client.exchange(offer, new AbortController().signal),
    /Admission unsuccessful|Authentication rejected|Admission refused/);
  assert.equal(f.attempts, 1);
  assert.deepEqual(events, ["prepared", "dispatch", "http-" + response.status, ...expected]);
}

test("only fixed categories survive a terminal bad request", async () => {
  const failure = error => Response.json({error}, {status: 400});
  await rejected(failure({param: "transport.sdp", code: "invalid_value", message: "private"}),
    ["validation-sdp", "validation-value"]);
  await rejected(Response.json({detail: [{loc:["body","session","input"], type:"missing", input:"private"}]},
    {status: 400}), ["validation-input", "validation-missing"]);
  await rejected(failure({param: "session.private", code: "constructor", type: "toString", message:"sdp"}),
    ["validation-other"]);
  await rejected(new Response("private", {status: 400}), ["validation-format"]);
  for (const status of [401, 403, 500])
    await rejected(Response.json({error: {param:"transport.sdp"}}, {status}), []);
});

test("a dispatch pairs the original JSON with the complete response bytes, without changing the result", async () => {
  const bytes = Buffer.from(' { "error": {"code":"unknown_parameter", "param":"new.field", "message":"example"} }\n');
  for (const status of [400, 422, 500, 201, 401, 403]) {
    const records = [];
    let expected;
    const f = fixture((_url, init) => {
      expected = JSON.stringify(init.body);
      assert.deepEqual(records, []);
      init.onDispatch();
      return { response: new Response(bytes, {status, headers: {"Content-Type":"application/json"}}), signal:init.signal };
    }, undefined, undefined, raw => {
      records.push(raw);
      return { status(n) { records.push(n); }, body(data) { records.push(Buffer.from(data)); } };
    });
    f.allow();
    // Invalid even for 201. A recording is never evidence of admission.
    await assert.rejects(f.client.exchange(offer, new AbortController().signal),
      /Admission unsuccessful|Authentication rejected|Admission refused|Invalid admission answer/);
    assert.deepEqual(records, [expected, status, ...([401, 403].includes(status) ? [] : [bytes])]);
    assert.equal(f.attempts, 1);
  }
});

test("a failing recorder cannot change request handling or trigger a retry", async () => {
  for (const failAt of ["start", "status", "body"]) {
    function record(step) { if (step === failAt) throw Error("test write failed"); }
    const f = fixture((_url, init) => {
      init.onDispatch();
      return { response: Response.json({error:{code:"unknown_parameter"}}, {status:400}), signal:init.signal };
    }, undefined, undefined, () => {
      record("start");
      return { status() { record("status"); }, body() { record("body"); } };
    });
    f.allow();
    await assert.rejects(f.client.exchange(offer, new AbortController().signal), /Admission unsuccessful/);
    assert.equal(f.attempts, 1);
  }
});

test("bad request diagnosis cancels stalled or oversized bodies and ignores invalid JSON", async () => {
  const response = body => new Response(body, {status: 400, headers: {"Content-Type":"application/json"}});
  await rejected(response("{"), []);
  for (const stall of [false, true]) {
    let cancelled = false;
    const stream = new ReadableStream({
      start(c) { if (!stall) c.enqueue(new Uint8Array(16 * 1024 + 1)); },
      cancel() { cancelled = true; return new Promise(() => {}); },
    });
    const timer = setTimeout(() => assert.fail("unbounded diagnostic read"), 3000);
    try { await rejected(response(stream), []); }
    finally { clearTimeout(timer); }
    assert.equal(cancelled, true);
    assert.equal(stream.locked, false);
  }
});

test("unknown parameters distinguish nested keys, unrecognized paths and absent fields", async () => {
  const check = (param, label, message = "private") => rejected(
    Response.json({error: {code: "unknown_parameter", param, message}}, {status: 400}),
    ["validation-" + label, "validation-unknown"]);
  await check("session.computer.keyboard.keys", "keys");
  await check("keyboard.symbolic_hotkeys", "hotkeys");
  await check("session.computer.drawing.supported", "supported");
  await check("computer.timing.client_monotonic", "monotonic");
  await check("sleep_mode", "sleep");
  await check("query.dcid", "query-channel");
  await check("dcid", "dcid");
  await check(null, "freshness", "Unknown parameter: 'session.computer.timing.client_action_freshness'.");
  await check(null, "unspecified", "Unknown parameter: 'private'.");
  await check(null, "unspecified", "Unknown parameter: 'session.context'. private");
  await check("private.keys", "unrecognized");
  await check("constructor", "unrecognized");
});

test("overlap and post-revocation dispatch are both rejected", async () => {
  let release;
  const f = fixture((_url, init) => new Promise((_, reject) => {
    release = () => { try { init.onDispatch(); } catch (error) { reject(error); } };
  }));
  f.allow();
  const first = send(f);
  await assert.rejects(send(f), /already pending/);
  f.revoke.abort();
  release();
  await assert.rejects(first, {name: "AbortError"});
  assert.equal(f.attempts, 1);
});

test("Mabel adds only the fixed voice preference to the existing context",async()=>{
  const requests=[];
  for(const choice of [undefined,true]){
    const f=fixture((url,init)=>{
      init.onDispatch();
      requests.push(JSON.parse(JSON.stringify({url,body:init.body})));
      throw Error("offline");
    },undefined,undefined,undefined,choice);
    f.allow();
    await assert.rejects(send(f));
  }
  const [normal,mabel]=requests;
  assert.equal(normal.body.session.context,prepareDesktopStartup().context.description);
  assert.ok(mabel.body.session.context.startsWith(normal.body.session.context));
  assert.match(mabel.body.session.context,/<fast>.*<expressive>/);
  assert.match(mabel.body.session.context,/neighbours/);
  assert.match(mabel.body.session.context,/dry, matter-of-fact drawl/);
  assert.match(mabel.body.session.context,/Spotlight/);
  mabel.body.session.context=normal.body.session.context;
  assert.deepEqual(normal,mabel);
});
