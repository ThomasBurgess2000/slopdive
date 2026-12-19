import { createHash } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rmdir, statfs, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { rewriteMatchingAsarFiles, assertAsarJavaScriptSyntax } from "../asar-patch.mjs";

export const hostHash = "e62e3ba46221831aede741a99d03a9b0ef33b688673f3244d7b9f6ff921a100f";
export const installed = "/usr/lib/chatgpt/resources/app.asar";
export const webview = "/usr/lib/chatgpt/resources/webview.asar";

// The online parent stays up for the entire desktop session. Hash the
// archives with one reusable buffer instead of leaving a stream of retired
// chunks to V8's external memory collector.
export async function boundedDigest(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const handle = await open(file, "r");
  try {
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) return hash.digest("hex");
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally { await handle.close(); }
}

const member = ".vite/build/early-bootstrap-916-4f4944c883d1272a.js";
const server = ".vite/build/app-server-host.js";
// Same byte-for-byte in the 26.1212.21740 and 26.1212.32238 Linux releases.
const expected = "d3ff51426f8aa4e410a840a2ce9b436bbc24827c92edaa0316ee59e471139f74";
const media = "mediaTransportPolicy:new eIt(k),";
const flag = 'process.argv.includes("--condux-skydive-fixture")';
const construct = "this.nightlyCompanionController=null,this.skyController=null";
const publish = "modelReviewComments:this.modelReviewComments,diamond:void 0,...!1,...!1,applicationState:";
const dispose = "this.managedWorktrees.stopArchives(),this.chatSearch.dispose()";

// Linux 26.1215.22330 and 26.1215.40051 split the owner from its RPC level, renamed the
// identity subscription and introduced a separate upstream Spot service.
// Pin both changed members. Never patch Spot, the login flow or its gates.
const newerHost=".vite/build/early-bootstrap-134-6290eb278b386a54.js";
const newerConstruct="this.nightlyCompanion=null,this.skyController=null";
// The two signed-package revisions differ here only in the debug ID.
const newerServerHashes=new Set([
  "7b35a83a5cb2790d8567e93bc0255ce8c346fb0b86078830ebef3e4bd6cf5705",
  "0f0440360bff62edbb9300e1ba690b25d5b472e5df3ea645e0d7431fcb8f48ed",
]);
function patch1215(text,bridge,enabled) {
  assert.equal(createHash("sha256").update(text).digest("hex"),
    "e2c6dbfabe26683a1d19672d9c559485052b55747805cffbd2006154186d6c41");
  for(const key of [
    "get login(){return this.#td.signal}","this.#td.abort(),this.#td=new AbortController",
    "getCachedAuthenticatedPrincipal=()=>this.state.snapshot?.account","getConfirmedLoginSignal=()=>this.state.login",
    "beforeAccountPublication=e=>this.state.beforePublication(e)","getPendingAccountChange=()=>this.state.pendingAccountChange",
    "getReadyClient=()=>this.disposed?null:this.client","getClientForPrincipal=e=>null==e?null:",
    "t.customIDs?.account_id??null","expectedPrincipal:t.expectedPrincipal,headers:n,method:t.method",
    "class eRy extends i5.T{network;constructor(e){super(),this.network=e}async canUseWebRtc(){return this.network.isUnrestricted()}}",
    "esV.O(t,()=>e.setPortReady(!1))","k.accountWindows.isCovered(t)","new Ca(this.options.messageChannel",
  ]) assert(text.includes(key),"Missing native contract: "+key);
  const hooks=[
    'let E=this.createAppServerConnection("local")','let _=e=>eli(E,e);',
    "this.publishedStatsig=new kD(",newerConstruct,
    'this.appServerConnectionRegistry.addConnection("local",E)',"this.fetchWrapper=new kN.s(",
    "this.fetchWrapper.fetchAuthenticatedResponse(","createViewHostServices(e,t,r,n,i,s){",
    "windowManager:k,applicationNetwork:A","let O=this.appServerConnectionRegistry.getConnection(\"local\")",
    'desktopRpc:k2("public")',"mediaTransportPolicy:new eRy(A),",
    "this.skyController?.spotServices(en)","this.managedWorktrees.stopArchives();let e=this.skyController?.shutdown()",
  ];
  let cursor=-1;
  for(const hook of hooks) {
    cursor=text.indexOf(hook,cursor+1);
    assert(cursor>=0,"Unexpected host binding order: "+hook);
  }
  const controller="this.conduxSkydive";
  let source=replaceOne(text,newerConstruct,newerConstruct+","+
    controller+"="+enabled+"?"+bridge+'.create(E,_,this.publishedStatsig,()=>this.appServerConnectionRegistry.getMaybeConnection("local"),"launcher"):null');
  source=replaceOne(source,"mediaTransportPolicy:new eRy(A),",
    "...("+controller+"?"+bridge+".publish("+controller+",t,i5.T,tR.app,O,A,new eRy(A),esV.O,"+
    "()=>k.getPrimaryWebContents()===t&&!k.accountWindows.isCovered(t),()=>this.fetchWrapper):{mediaTransportPolicy:new eRy(A)}),");
  return replaceOne(source,"this.managedWorktrees.stopArchives();let e=this.skyController?.shutdown()",
    "this.managedWorktrees.stopArchives();if("+controller+")await "+bridge+".dispose("+controller+");let e=this.skyController?.shutdown()");
}

function replaceOne(source, old, updated) {
  if (source.split(old).length !== 2) throw new Error("Ambiguous Codex fixture seam");
  return source.replace(old, () => updated);
}

// Original member offsets on build 41890. The server constructs account
// values, the window reads replaceable snapshots, and the login signal and
// selected evaluation client have stable references until invalidation.
function verifyPrincipalContract(content, filePath, relocatable) {
  const anchors = filePath === server ? [
    [1234287, "return{accountId:n,userId:i,expiresAtMs:1e3*e.exp}"],
    [1352629, "getCachedAuthenticatedPrincipal(){"],
    [1352702, "void 0===e?void 0:um(e)"],
    [1458004, "account:e.getCachedAuthenticatedPrincipal()"],
  ] : [
    [889350, "getReadyClient=()=>this.disposed?null:this.client"],
    [889886, "this.client.getContext().user,e))return this.client"],
    [892629, "t.userID??null"],
    [892658, "t.customIDs?.account_id??null"],
    [935336, "return this.#tt.signal"],
    [935969, "update(e){let t=this.#tr;if(this.#tr=e"],
    [936335, "this.#tt.abort(),this.#tt=new AbortController"],
    [938269, "getCachedAuthenticatedPrincipal=()=>this.state.snapshot?.account"],
    [938378, "getConfirmedLoginSignal=()=>this.state.login"],
    [3811223, "this.fetchWrapper=new ml("],
    [3843526, "this.fetchWrapper.fetchAuthenticatedResponse("],
    [3848481, "createViewHostServices(e,t,r,i,n){"],
    [3857495, "fetchWrapper,voice:this.realtime.voice"],
    [3914339, "new bW(this.options.messageChannel"],
  ];
  for (const [offset, anchor] of anchors) {
    // Native releases can move an unchanged function. Never guess a renamed
    // variable or synthesize a different authentication or policy owner.
    if (relocatable ? !content.includes(anchor) :
        content.toString("ascii", offset, offset + anchor.length) !== anchor) {
      throw new Error(`Principal contract drift in ${filePath} at byte ${offset}`);
    }
  }
}

// Check the binding order in the pinned package, including the delayed
// registry lookup. Parsing the rebuilt JS alone cannot catch early reads.
function verifyPreflightBindings(source, bridge, mode) {
  let cursor = -1;
  const owner = mode === '"launcher"' ? ",()=>this.fetchWrapper" : "";
  for (const anchor of [
    'let T=this.createAppServerConnection("local")',
    "let R=e=>etL(T,e);this.publishedStatsig=new yR(",
    bridge + '.create(T,R,this.publishedStatsig,()=>this.appServerConnectionRegistry.getMaybeConnection("local"),' + mode + ')',
    'this.appServerConnectionRegistry.addConnection("local",T)',
    "this.fetchWrapper=new ml(",
    "this.fetchWrapper.fetchAuthenticatedResponse(",
    "createViewHostServices(e,t,r,i,n){",
    "applicationNetwork:k",
    'let M=this.appServerConnectionRegistry.getConnection("local")',
    'desktopRpc:{family:"public"',
    bridge + ".publish(this.nightlyCompanionController,e,tC.T,tk.app,M,k,new eIt(k),mu.O,()=>S.getPrimaryWebContents()===e&&!S.accountWindows.isCovered(e)" + owner + ")",
    publish, // Leave upstream product visibility and launcher publication untouched.
    bridge + ".dispose(this.nightlyCompanionController)",
  ]) {
    cursor = source.indexOf(anchor, cursor + 1);
    if (cursor < 0) throw new Error("Unexpected Linux preflight binding order at " + anchor);
  }
}

export async function patchStagedHost(archivePath, { preflight = false, launcher = false, observe = false, desktop = false } = {}) {
  const mode = JSON.stringify(observe ? "observe" : launcher ? "launcher" : "diagnostic");
  const binding = preflight ? "launch-host" : "host-bind";
  if (desktop && !(launcher && preflight && !observe)) throw Error("Native patch needs the normal launcher");
  const enabled = desktop ? 'process.argv.includes("--condux-skydive-linux")' : flag;
  const bridge = desktop ? 'require(process.resourcesPath+"/skydive-entry.cjs")' :
    `require("/fixture/skydive-linux/${binding}.cjs")`;
  // The registry is created *after* the controller in this build. Only the
  // connection T and its identity subscription R are ready at construction.
  const inputs = preflight ? 'T,R,this.publishedStatsig,()=>this.appServerConnectionRegistry.getMaybeConnection("local"),' + mode : "";
  // The wrapper does not exist at controller construction. Only the
  // ordinary launcher's private window closure may resolve the host owner.
  const transport = launcher && !observe ? ",()=>this.fetchWrapper" : "";
  const patched = await rewriteMatchingAsarFiles({
    archivePath,
    shouldRewrite: ({ filePath, content }) => (preflight && filePath === server) ||
      (desktop ? filePath===newerHost || (/^\.vite\/build\/[^/]+\.js$/.test(filePath) && content.includes(construct)) : filePath === member),
    rewrite: ({ content, filePath }) => {
      if (desktop && filePath===newerHost)
        return {changed:true,content:Buffer.from(patch1215(content.toString("utf8"),bridge,enabled))};
      if (desktop && filePath===server && newerServerHashes.has(createHash("sha256").update(content).digest("hex"))) {
        for (const part of ["return{accountId:n,userId:i,expiresAtMs:1e3*e.exp}",
          "getCachedAuthenticatedPrincipal(){let e=this.getCachedAuthToken();return void 0===e?void 0:uC(e)}",
          "account:e.getCachedAuthenticatedPrincipal()"])assert(content.includes(part));
        return {changed:false,content};
      }
      if (preflight) verifyPrincipalContract(content, filePath, desktop);
      if (filePath === server) return { changed: false, content };
      const text = content.toString("utf8");
      if (!desktop && createHash("sha256").update(text).digest("hex") !== expected) {
        throw new Error("Unsupported upstream Linux host bytes; no changes made");
      }
      let source = replaceOne(text, construct,
        `this.nightlyCompanionController=${enabled}?${bridge}.create(${inputs}):null,this.skyController=null`);
      // In preflight mode the existing per-window policy instance is shared
      // by the original public service and the host's launch check.
      if (preflight) {
        source = replaceOne(source, media,
          `...(this.nightlyCompanionController?${bridge}.publish(this.nightlyCompanionController,e,tC.T,tk.app,M,k,new eIt(k),mu.O,()=>S.getPrimaryWebContents()===e&&!S.accountWindows.isCovered(e)${transport}):{${media}}),`);
      } else source = replaceOne(source, publish,
        `modelReviewComments:this.modelReviewComments,diamond:void 0,...!1,...(this.nightlyCompanionController?${bridge}.publish(this.nightlyCompanionController,e,tC.T,tk.app):{}),applicationState:`);
      source = replaceOne(source, dispose,
        `this.managedWorktrees.stopArchives(),this.nightlyCompanionController&&await ${bridge}.dispose(this.nightlyCompanionController),this.chatSearch.dispose()`);
      if (preflight) verifyPreflightBindings(source, bridge, mode);
      return { changed: true, content: Buffer.from(source, "utf8") };
    },
    validateMatchedPaths: (paths) => {
      if (paths.length !== (preflight ? 2 : 1) || (preflight && !paths.includes(server)))
        throw new Error("Expected one Codex host bootstrap and its account services");
    },
  });
  const result = await assertAsarJavaScriptSyntax({
    archivePath, shouldCheck: (name) => patched.changedPaths.includes(name),
  });
  return { patched, syntax: result };
}

const MiB = 1024 * 1024;

export function archiveBudget({ bavail, bsize }, sizes) {
  const available = bavail * bsize;
  const input = sizes.reduce((sum, n) => sum + n, 0);
  // Allow for changed JS, filesystem bookkeeping and unrelated guest writes.
  if (!Number.isSafeInteger(available) || sizes.length !== 2 ||
      !sizes.every(n => Number.isSafeInteger(n) && n > 0) || available < input + 64 * MiB) {
    throw Error("Insufficient guest disk for verified bundles");
  }
  return { availableMiB: Math.floor(available / MiB), inputMiB: Math.ceil(input / MiB) };
}

// The ASAR writer reads the source and atomically renames a new file over
// the directory entry. The original lives on a read-only ISO. A temporary
// link avoids copying the original into the VM snapshot before rewriting.
// Only a verified regular file may outlive the patch step.
export async function rewriteFromSealedSource(source, target, expectedHash, patch) {
  await symlink(source, target);
  assert.equal(await boundedDigest(target), expectedHash, "Unexpected online input");
  const result = await patch(target);
  const info = await lstat(target);
  assert.ok(info.isFile() && info.nlink === 1 && info.uid === process.getuid());
  const hash = await boundedDigest(target);
  assert.notEqual(hash, expectedHash);
  return { result, hash };
}

// Only called with the exclusive profile lock held. Recover interrupted
// archive writes after a power-off, never scan a profile or the rest of
// /var/tmp. A link left before the atomic rename is unlinked, not followed.
export async function retireBundleStage(directory) {
  const dir = await lstat(directory);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o7777) !== 0o700 ||
      await realpath(directory) !== directory) throw Error("Invalid guest staging directory");
  const entries = await readdir(directory, { withFileTypes: true });
  if (!entries.every(e => /^(app|webview)\.asar(\.tmp-[0-9]+)?$/.test(e.name) &&
      (e.isFile() || e.isSymbolicLink()))) throw Error("Unexpected guest staging contents");
  for (const entry of entries) await unlink(join(directory, entry.name));
  await rmdir(directory);
}

export async function reserveBundleStage(directory) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    await retireBundleStage(directory);
    await mkdir(directory, { mode: 0o700 });
  }
  return directory;
}

// Run only the memory-intensive phase in this short-lived process. There
// are no command-line input or output paths, inherited user profiles or
// browser processes. The parent owns cleanup on success, error and signal.
if (import.meta.main) {
  const {default:guest}=await import("./disposable.cjs");
  const root = process.cwd();
  const persistent = root === guest.persistentStage;
  guest.requireOnlineGuest(new URL("./run-host.mjs", import.meta.url).href, persistent);
  guest.requireScratchRoot();
  const disposable = root.startsWith(guest.scratchPrefix) &&
    /^[a-zA-Z0-9]{6}$/.test(root.slice(guest.scratchPrefix.length));
  assert.ok(process.argv.length === 2 && (persistent || disposable) && await realpath(root) === root);
  const dir = await lstat(root);
  assert.ok(dir.isDirectory() && dir.uid === process.getuid() && (dir.mode & 0o777) === 0o700);
  assert.deepEqual(await readdir(root), []);
  const budget = archiveBudget(await statfs(root), await Promise.all([installed, webview].map(async f => {
    const entry = await lstat(f);
    assert.ok(entry.isFile());
    return entry.size;
  })));
  if (persistent) {
    // The full desktop previously used up to 1.8 GiB of temporary space.
    // Indicate launch headroom separately from the archive write check.
    budget.runtimeHeadroom = budget.availableMiB - budget.inputMiB >= Math.ceil(1.8 * 1024) + 64;
  }
  console.log("CONDUX_GUEST_BUNDLE_SPACE", JSON.stringify(budget));
  const { linuxHash, patchPreflightRenderer } = await import("./renderer-patch.mjs");
  const host = await rewriteFromSealedSource(installed, join(root, "app.asar"), hostHash,
    file => patchStagedHost(file, { preflight: true, launcher: true }));
  assert.deepEqual(host.result.patched.changedPaths, host.result.syntax.checkedPaths);
  const renderer = await rewriteFromSealedSource(webview, join(root, "webview.asar"), linuxHash,
    file => patchPreflightRenderer(file, true));
  console.log("CONDUX_PREFLIGHT_STAGED", JSON.stringify({
    members: [...host.result.syntax.checkedPaths, ...renderer.result.checkedPaths],
    hashes: [host.hash, renderer.hash],
  }));
}
