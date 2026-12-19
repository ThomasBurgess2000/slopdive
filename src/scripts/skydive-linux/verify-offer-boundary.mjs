// Static ownership check on 26.1212.32238, build 41890. No application code
// runs. Output is restricted to counts and conclusions about known call sites.
// Never emit literals, request arguments, user state or service destinations.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { openSync, readSync, closeSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

const [macPath, compiler, bridgePath, linuxResources = "/usr/lib/chatgpt/resources"] = process.argv.slice(2);
assert.ok(macPath, "Supply the retained Mac bootstrap member and optional local TypeScript module");
const ts = createRequire(import.meta.url)(compiler || "typescript");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function archive(name, expectedHash) {
  const fd = openSync(linuxResources + "/" + name + ".asar", "r");
  const digest = createHash("sha256"), block = Buffer.alloc(1024 * 1024);
  let size;
  while ((size = readSync(fd, block)) > 0) digest.update(block.subarray(0, size));
  assert.equal(digest.digest("hex"), expectedHash, "Unsupported " + name + " archive");
  const files = new Map();
  function bytes(start, size) {
    const result = Buffer.alloc(size);
    assert.equal(readSync(fd, result, 0, size, start), size);
    return result;
  }
  const header = bytes(0, 16);
  const base = header.readUInt32LE(4) + 8;
  function index(node, prefix) {
    if (node.files) {
      for (const [entry, file] of Object.entries(node.files)) index(file, prefix ? prefix + "/" + entry : entry);
    } else if (/\.(?:mjs|cjs|js)$/.test(prefix)) {
      assert.ok(!node.unpacked && node.offset !== undefined, "An executable member is outside the pinned archive");
      files.set(prefix, node);
    }
  }
  index(JSON.parse(bytes(16, header.readUInt32LE(12))), "");
  function read(path) {
    const entry = files.get(path);
    assert.ok(entry, "Missing member");
    const content = bytes(base + Number(entry.offset), entry.size);
    assert.equal(hash(content), entry.integrity.hash, "ASAR integrity mismatch");
    return content;
  }
  return { files, read, close: () => closeSync(fd) };
}

function parse(bytes, expected) {
  if (expected) assert.equal(hash(bytes), expected, "Unsupported member");
  const root = ts.createSourceFile("member.js", bytes.toString("utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  assert.equal(root.parseDiagnostics.length, 0, "Parser rejected member");
  return root;
}

function enclosing(root, offset, test) {
  let node = root;
  while (true) {
    const child = ts.forEachChild(node, n => n.pos <= offset && offset < n.end ? n : undefined);
    if (!child) break;
    node = child;
  }
  while (node && !test(node)) node = node.parent;
  assert.ok(node, "Missing structural anchor at byte " + offset);
  return node;
}

function select(root, predicate) {
  const found = [];
  function visit(n) {
    if (predicate(n)) found.push(n);
    ts.forEachChild(n, visit);
  }
  visit(root);
  return found;
}

const keys = obj => obj.properties.filter(ts.isPropertyAssignment).map(p => p.name.text).sort();
const calls = (node, name) => select(node, n => ts.isCallExpression(n) && n.expression.name?.text === name);
const field = (node, name) => select(node, n => ts.isPropertyAssignment(n) && n.name.text === name);
const uses = (node, name) => select(node, n => ts.isIdentifier(n) && n.text === name);
const method = (root, pos) => enclosing(root, pos, ts.isMethodDeclaration);
function at(root, pos, type) {
  const node = enclosing(root, pos, type);
  assert.equal(node.getStart(), pos);
  return node;
}

const mac = parse(readFileSync(macPath), "d9ea4f52fc953072b8a5c9e23775fe3da48513d19aa33b2bef1522ee7a89feaf");
const app = archive("app", "e62e3ba46221831aede741a99d03a9b0ef33b688673f3244d7b9f6ff921a100f");
const web = archive("webview", "326150c70041b600da85ab498a1da9eef7e52066f98d003b43a2eb3dd8c5225d");
const linux = parse(app.read(".vite/build/early-bootstrap-916-4f4944c883d1272a.js"),
  "d3ff51426f8aa4e410a840a2ce9b436bbc24827c92edaa0316ee59e471139f74");

const macSurface = at(mac, 3887031, ts.isObjectLiteralExpression);
const linuxSurface = at(linux, 3856889, ts.isObjectLiteralExpression);
assert.equal(keys(macSurface).length, 193);
assert.ok(JSON.stringify(keys(macSurface)) === JSON.stringify(keys(linuxSurface)), "Direct service key drift");
assert.equal(field(macSurface, "nightlyCompanion").length, 1);
assert.equal(field(linuxSurface, "nightlyCompanion").length, 0);
assert.ok(ts.isPropertyAccessExpression(at(mac, 3889445, ts.isPropertyAccessExpression)));
const target = at(mac, 3472576, ts.isClassDeclaration);
assert.equal(field(macSurface, "nightlyCompanion")[0].initializer.expression.text, target.name.text);
assert.ok(target.members.filter(ts.isMethodDeclaration).map(m => m.name.text).join() ===
  "subscribeLauncher,settings,stop,open,screenPoint");
assert.equal(at(mac, 3474216, ts.isPropertyDeclaration).name.text, "measureLauncher");
assert.equal(calls(method(mac, 3474440), "open").length, 1);
assert.equal(calls(method(mac, 3474308), "stopCompanion").length, 1);
const omitted = at(linux, 3727995, n => ts.isBinaryExpression(n) && n.left.name?.text === "nightlyCompanionController");
assert.equal(omitted.right.kind, ts.SyntaxKind.NullKeyword);
console.log("Window services: 193 matching direct properties. Conditional native companion target on Mac only.");

const launch = at(mac, 3754666, ts.isPropertyAssignment).initializer;
assert.equal(calls(method(mac, 3462759), "launchManaged").length, 1);
for (const op of ["runningNativeApp", "reopenNativeApp", "openNativeApp", "spawnManagedNativeApp"]) {
  assert.ok(calls(launch, op).length > 0);
}
const objects = select(launch, ts.isObjectLiteralExpression);
const outputs = objects.filter(n => keys(n).includes("pid"));
assert.equal(outputs.length, 3);
for (const obj of outputs) {
  assert.ok(["helper,pid,settings", "helper,independentBundle,pid,settings"].includes(keys(obj).join()));
}
assert.equal(objects.filter(n => keys(n).includes("socket")).length, 2);
const local = at(mac, 3467566, ts.isFunctionDeclaration);
assert.ok(calls(local, "listen").length && calls(local, "write").length);
assert.ok(uses(local, "observeLauncher").length && uses(local, "setLauncherMeasurement").length);
for (const k of ["sdp", "offerSdp", "answerSdp", "initialMessages", "WebRTCReservation", "RTCPeerConnection"]) {
  assert.equal(uses(launch, k).length + uses(local, k).length, 0);
}
console.log("Mac managed path: native open/reopen/spawn and local control. Process results carry local handles.");

// Follow the two similarly named services back to their actual owners.
// No account publication, stored preference or native payload is loaded.
const stableId = at(linux, 3494297, ts.isClassDeclaration);
assert.equal(at(linux, 3721631, ts.isNewExpression).expression.text, stableId.name.text);
assert.ok(stableId.members.some(m => m.name?.text === "getStableId"));
const service = key => linuxSurface.properties.find(p => p.name?.text === key).initializer.name.text;
assert.equal(service("statsig"), "statsig");
assert.equal(service("statsigEvaluations"), "publishedStatsig");
const publications = at(linux, 886944, ts.isClassDeclaration);
assert.equal(at(linux, 3723671, ts.isNewExpression).expression.text, publications.name.text);
const hydrate = at(linux, 889706, ts.isMethodDeclaration);
for (const pos of [889400, 889512]) {
  const entry = at(linux, pos, ts.isPropertyDeclaration);
  assert.equal(calls(entry, hydrate.name.text).length, 1);
}
const ready = at(linux, 889350, ts.isPropertyDeclaration);
assert.equal(ready.initializer.body.whenFalse.name.text, "client");
const evict = at(linux, 892485, ts.isMethodDeclaration);
assert.ok(calls(hydrate, evict.name.text).length >= 2);
assert.equal(calls(evict, "shutdown").length, 1);
assert.equal(uses(evict, "listeners").length, 0);
const sdk = at(linux, 891504, ts.isNewExpression);
assert.equal(sdk.expression.name.text, "StatsigClient");
for (const key of ["disableStorage", "preventAllNetworkTraffic"])
  assert.equal(field(sdk, key)[0].initializer.getText(), "!0");
assert.equal(calls(hydrate, "setData")[0].arguments[0].name.text, "payload");
assert.equal(field(calls(hydrate, "initializeSync")[0], "disableBackgroundCacheRefresh")[0].initializer.getText(), "!0");
const renderer = parse(web.read("webview/assets/async/785732.71676b84e6.js"),
  "c24c2782b06190cd410dc3d59ea4da1206fd05c96a4c528ac6c854e7b4783f7e");
// No permission values, origin inspection or actual media access. Look at
// the platform branch that publishes permissions, not just the method.
const permissions = at(linux, 3848874, ts.isPropertyAssignment);
const system = enclosing(linux, 3848844, ts.isVariableDeclaration);
assert.equal(permissions.name.text, "systemPermissions");
assert.equal(permissions.initializer.text, system.name.text);
assert.ok(ts.isConditionalExpression(system.initializer));
assert.equal(system.initializer.condition.getText(), '"darwin"===process.platform||"win32"===process.platform');
assert.equal(system.initializer.whenFalse.kind, ts.SyntaxKind.NullKeyword);
const audioPermission = at(linux, 2773942, ts.isMethodDeclaration);
assert.equal(audioPermission.name.text, "requestMicrophoneAccess");
assert.equal(system.initializer.whenTrue.expression.text, audioPermission.parent.name.text);
assert.equal(calls(audioPermission, "askForMediaAccess").length, 1);
const branch = at(linux, 2774144, ts.isIfStatement);
assert.equal(branch.expression.getText(), '"darwin"!==process.platform');
assert.ok(branch.getText().includes('requestResult:"not_requested"'));
assert.equal(enclosing(renderer, 5276152, ts.isPropertyAccessExpression).name.text, "microphoneCapture");
assert.equal(at(renderer, 8481223, ts.isNewExpression).expression.text, "MediaStreamTrackProcessor");
for (const offset of [8515207, 8515921])
  assert.equal(enclosing(renderer, offset, ts.isCallExpression).expression.getText(), "navigator.mediaDevices.getUserMedia");
for (const path of app.files.keys()) {
  const data = app.read(path);
  assert.ok(!data.includes("microphoneCapture"), "Recheck native capture service publication");
}
console.log("Linux systemPermissions is null. Browser owns capture and track processing. No main-process microphoneCapture publication.");
const publication = at(renderer, 4887697, ts.isPropertyAssignment);
const context = enclosing(renderer, 4887627, ts.isVariableStatement);
assert.equal(calls(context, "getContext").length, 1);
const values = context.declarationList.declarations[0].name.elements.find(p => p.propertyName?.text === "values");
const spread = calls(publication, "stringify")[0].arguments[0].properties[0];
assert.ok(ts.isSpreadAssignment(spread) && spread.expression.text === values.name.text);
assert.equal(enclosing(renderer, 4888020, ts.isCallExpression).expression.name.text, "publish");
// The SDK can read a known configuration from the hydrated account. The
// same-named gate is a different lookup, even with the same principal.
for (const [pos, lookup] of [[4421886, "getGate"], [4422379, "getConfig"], [4422918, "getConfig"],
  [4423683, "getLayer"], [4424249, "getParamStore"]])
  assert.equal(calls(at(linux, pos, ts.isMethodDeclaration), lookup).length, 1);
for (const [name, v1, v2] of [["feature_gates", 4426831, 4427530], ["dynamic_configs", 4426905, 4427772],
  ["layer_configs", 4426983, 4428186], ["param_stores", 4427058, 4428720]]) {
  for (const pos of [v1, v2])
    assert.equal(calls(at(linux, pos, ts.isMethodDeclaration), "_getResultFromLookup")[0].arguments[0].name.text, name);
}
const macOptions = at(mac, 3754226, ts.isObjectLiteralExpression);
const macClient = at(mac, 3753764, ts.isBinaryExpression);
assert.equal(macClient.right.name.text, "publishedStatsig");
assert.equal(field(macOptions, "statsig")[0].initializer.text, macClient.left.text);
const managedClass = at(mac, 3451188, ts.isClassDeclaration);
assert.equal(calls(at(mac, 3458282, ts.isMethodDeclaration), "checkGate").length, 1);
assert.ok(uses(at(mac, 3455815, ts.isMethodDeclaration), "payload").length >= 3);
for (const name of ["getDynamicConfig", "getLayer", "getExperiment", "getParameterStore", "getConfigList"]) {
  assert.equal(calls(managedClass, name).length + calls(macOptions, name).length, 0);
}
// The eight non-SDK dynamic config call sites in each main bootstrap
// use the same literal selectors. The model router has a closed output.
const configSelectors = (root, end) => {
  assert.equal(at(root, end, ts.isMethodDeclaration).name.text, "2214"); // SDK store module
  return calls(root, "getDynamicConfig").filter(c => c.getStart() < end)
    .map(c => { assert.ok(ts.isStringLiteral(c.arguments[0])); return hash(c.arguments[0].text); });
};
const selectors = configSelectors(linux, 4399061);
assert.equal(selectors.length, 8);
assert.deepEqual(configSelectors(mac, 4429498), selectors);
assert.equal(at(linux, 301756, ts.isCallExpression).arguments[0].text, "codex-app-model-routing");
const core = parse(app.read(".vite/build/early-bootstrap.js"),
  "bbf626139f48c75861ba63602686a56f1fb517f843495d37062331d384d7c252");
assert.equal(method(core, 229407).name.text, "80096");
assert.equal(keys(at(core, 229407, ts.isObjectLiteralExpression)).join(),
  "ambientSuggestionsModel,ambientSuggestionsSafetyModel,automationModel,ephemeralGenerationModel,ephemeralVisualizationModel");
const draft = at(renderer, 5543809, ts.isObjectLiteralExpression);
assert.ok(keys(draft).includes("modelSpeeds") && keys(draft).includes("serviceTier"));
assert.equal(uses(linux, "modelSpeeds").length, 0);
console.log("Published client: separate gates, configs, layers and parameter stores. No managed engine selector in these readers.");

// The main-process transport is constructed later than the companion.
// It returns policy and lifetime information alongside the response.
const transport = enclosing(linux, 3811228, ts.isBinaryExpression);
assert.equal(transport.left.name.text, "fetchWrapper");
assert.equal(transport.right.expression.text, enclosing(linux, 662056, ts.isClassDeclaration).name.text);
assert.ok(enclosing(linux, 3811228, ts.isConstructorDeclaration) === enclosing(linux, 3727995, ts.isConstructorDeclaration));
assert.equal(enclosing(linux, 3843544, ts.isCallExpression).expression.expression.name.text, "fetchWrapper");
assert.equal(method(linux, 3857495).name.text, "createViewHostServices");
assert.equal(enclosing(linux, 3857495, ts.isPropertyAssignment).name.text, "fetchWrapper");
const authenticated = at(linux, 662050, ts.isMethodDeclaration);
assert.equal(authenticated.name.text, "fetchAuthenticatedResponse");
for (const key of ["stringify", "performDesktopFetch", "expectedPrincipal", "onDispatch", "redirect", "signal", "ensureAbsoluteUrl"])
  assert.ok(uses(authenticated, key).length);
const principalCheck = enclosing(linux, 674508, ts.isIfStatement);
for (const key of ["accountId", "userId"]) assert.equal(uses(principalCheck.expression, key).length, 4);
for (const key of ["getCachedAuthenticatedPrincipal", "throwIfAborted", "AbortSignal", "isWorkspaceBackendUrl"])
  assert.ok(uses(method(linux, 669440), key).length);
assert.equal(keys(enclosing(linux, 677383, ts.isObjectLiteralExpression)).join(),
  "metrics,response,signal,workspaceIpAuthorizationError");
console.log("Main-process transport: expected principal, destination checks, effective signal and separate workspace result.");

// Only structural checks on the public desktop handoff. Do not print
// arguments, service addresses, socket material or account values.
const controller = at(mac, 3453470, ts.isMethodDeclaration);
assert.equal(controller.name.text, "open");
for (const op of ["enqueue", "reconcile", "setLauncherMeasurement", "reopen"])
  assert.ok(calls(controller, op).length);
const settings = at(mac, 3455395, ts.isMethodDeclaration);
assert.ok(uses(settings, "settingsReady").length && calls(settings, "request").length);
const managed = at(mac, 3463513, ts.isObjectLiteralExpression);
for (const k of ["source", "signal", "onExit", "mode", "account", "openFromHelper"])
  assert.equal(field(managed, k).length, 1);
for (const pos of [3755398, 3757653]) {
  const handoff = at(mac, pos, ts.isObjectLiteralExpression);
  assert.equal(field(handoff, "userID")[0].initializer.name.text, "userId");
  assert.equal(field(handoff, "accountID")[0].initializer.name.text, "accountId");
  assert.equal(field(handoff, "socket").length, 1);
}
assert.equal(field(at(mac, 3757653, ts.isObjectLiteralExpression), "mode")[0].initializer.text, "open");
assert.ok(calls(at(mac, 3465392, ts.isMethodDeclaration), "reopenNativeApp").length);
assert.ok(calls(at(mac, 3465831, ts.isMethodDeclaration), "publishLauncher").length);
if (bridgePath) {
  const bridge = readFileSync(bridgePath);
  assert.equal(hash(bridge), "de32536850ebcb429d3b6907dde901b6922fdb75703906e1f0c1716a00adab55");
  for (const [offset, symbol] of [[636145, "spawnManagedNativeApp"], [636238, "runningNativeApp"],
    [636278, "openNativeApp"], [636292, "reopenNativeApp"], [675194, "openApplicationAtURL:configuration:completionHandler:"],
    [679402, "setAppleEvent:"], [678885, "sendEventWithOptions:timeout:error:"]])
    assert.equal(bridge.indexOf(symbol), offset);
  console.log("Matched sky.node operations and local open / reopen intent. No native code executed.");
}

const server = parse(app.read(".vite/build/app-server-host.js"),
  "60679b2264959f276887339d7e41ebdc2f7df76d9573a44d726bec0246472ac0");
const extension = parse(app.read(".vite/build/app-server-host-525-4e1bd219c5848b40.js"),
  "aaa34c12bb410dae44884ce863d138bdc2d188217f583444172650c833e2bbe9");
for (const [root, offset] of [[mac, 1196855], [linux, 1196850], [extension, 769408]]) {
  const voice = method(root, offset);
  assert.equal(voice.name.text, "sendThreadRealtimeStartExtensionRequest");
  assert.ok(field(voice, "voiceSessionId").length);
}
assert.ok(uses(method(server, 57327), "sendThreadRealtimeStartExtensionRequest").length);
assert.ok(ts.isVoidExpression(field(linuxSurface, "voiceBackendClient")[0].initializer));
assert.ok(calls(method(linux, 3296192), "requestStart").length);
assert.ok(uses(method(linux, 1593701), "inactivityTimeoutSeconds").length);
assert.ok(uses(method(linux, 3026577), "subscribeStartupProgress").length);
assert.equal(at(linux, 3715525, ts.isNewExpression).parent.name.text, "networkOnline");
assert.equal(field(linuxSurface, "pageCompanionTasks")[0].initializer.text, "J");
assert.equal(at(linux, 3855062, ts.isVariableDeclaration).initializer.expression.text, "ePO");
assert.ok(uses(at(linux, 3853884, ts.isVariableDeclaration), "createHttpFetchService").length);
assert.ok(calls(method(linux, 664881), "fetchHttp").length);
assert.equal(field(linuxSurface, "sidebarSectionPrediction")[0].initializer.text, "ee");
assert.equal(at(linux, 3856332, ts.isVariableDeclaration).initializer.expression.text, "eFY");
console.log("Linux candidates: voice-specific start, client activity, network startup, page tasks, sidebar prediction and generic HTTP.");

const counters = ["skydive", "nightlycompanion", "webrtcreservation", "livekit", "rtcpeerconnection",
  "createoffer", "setremotedescription", "offersdp", "answersdp", "sendthreadrealtimestartextensionrequest"];
const descriptions = [];
for (const [archive, size, expected] of [[app, 312, [0,2,0,0,0,0,0,0,0,4]], [web, 9582, [5,1,0,0,28,28,31,10,21,3]]]) {
  const counts = counters.map(() => 0);
  for (const path of archive.files.keys()) {
    const data = archive.read(path).toString("latin1").toLowerCase();
    if (data.includes("offersdp") || data.includes("answersdp")) descriptions.push(path);
    for (const [i, term] of counters.entries()) {
      let at = -1;
      while ((at = data.indexOf(term, at + 1)) !== -1) counts[i]++;
    }
  }
  assert.equal(archive.files.size, size);
  console.log(archive === app ? "app.asar" : "webview.asar", size, "scripts",
    JSON.stringify(Object.fromEntries(counters.map((key, i) => [key, counts[i]]))));
  assert.deepEqual(counts, expected);
}
// Inspect every renderer member with either offer/answer field, not just a
// single example. Anchor the relevant object and its surrounding operation.
const candidates = [
  ["814243.e9863ae4af", 21315, ["answerSdp", "rtcCallId"], 20847, ["createCall"], "initializeVoiceDsp"],
  ["832345.f4d66994e4", 1349012, ["answerSdp", "callId"], 1347519, ["offerSdp", "isWorkCall", "initialItems"], "realtimeVoice"],
  ["89655.f753f612a5", 13452, ["answerSdp", "voiceSessionParams"], 11926, ["voiceSessionParams"], "voiceSessionParams"],
  ["969394.15b5c3af40", 22722, ["session", "offerSdp", "earlyPreparedAnswer"], 15866, ["earlyPreparedAnswer"], "realtimeVoice"],
];
const pathFor = id => "webview/assets/async/" + id + ".js";
assert.deepEqual(descriptions.sort(), candidates.map(([id]) => pathFor(id)).sort());
for (const [id, pos, fields, op, inputs, voice] of candidates) {
  const root = parse(web.read(pathFor(id)));
  const result = at(root, pos, ts.isObjectLiteralExpression);
  for (const key of fields) assert.ok(uses(result, key).length > 0);
  const outer = at(root, op, ts.isFunctionLike);
  assert.ok(outer.getStart() < pos && outer.end >= result.end);
  for (const key of inputs) assert.ok(uses(outer, key).length > 0);
  assert.ok(uses(root, voice).length > 0);
  assert.equal(uses(root, "nightlyCompanion").length, 0);
}
console.log("All four renderer offerSdp/answerSdp members have call or voice context.");
app.close();
web.close();
for (const path of ["host-patch.mjs", "launch-host.cjs", "launch-preflight.cjs", "window-consent.cjs",
  "renderer-patch.mjs", "launcher-ui.mjs"]) {
  const source = parse(readFileSync(new URL("./" + path, import.meta.url)));
  const references = uses(source, "attachSignedInClient");
  if (path === "launch-host.cjs") {
    assert.equal(references.length, 3);
    assert.equal(references.filter(n => ts.isCallExpression(n.parent)).length, 1);
    assert.equal(calls(source, "openManaged").length, 1);
    assert.equal(calls(source, "attachOffer").length, 1);
    assert.equal(calls(source, "bindFresh").length, 1);
    const target = select(source, n => ts.isClassDeclaration(n) && n.name?.text === "Availability")[0];
    assert.ok(target);
    for (const name of ["getFetchWrapper", "fetchWrapper", "createDesktopOffer", "attachOffer", "bindFresh",
      "expectedPrincipal", "fetchAuthenticatedResponse"]) assert.equal(uses(target, name).length, 0);
    assert.equal(select(source, n => ts.isNewExpression(n) && n.expression.text === "LinuxSignallingClient").length, 1);
  } else assert.equal(references.length, 0, "Revisit signed-in ownership in " + path);
}
console.log("Guarded Open has a private host registration path. No fetch wrapper or attachment method published through its RPC.");
console.log("Static check only. No stock Linux Skydive offer provider. No account or admission result.");
