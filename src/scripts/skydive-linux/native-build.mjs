// Each release binds one immutable Linux shell and its own native helpers.
// No executable code is loaded from the source checkout at call time.
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {treeHash} from "./integrity.mjs";
export {doctorMedia,verify,treeHash,checkRetirementTree} from "./integrity.mjs";
import {copyFile, mkdir, readFile, lstat, writeFile, rm, statfs} from "node:fs/promises";
import {stripTypeScriptTypes} from "node:module";
import {join} from "node:path";
import workers from "./worker-paths.cjs";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import {patchStagedHost, boundedDigest} from "./host-patch.mjs";
import {patchPreflightRenderer} from "./renderer-patch.mjs";
import {stageConnection} from "./connection/stage.mjs";

const src = fileURLToPath(new URL("./",import.meta.url));
export const repo = fileURLToPath(new URL("../../../",import.meta.url));
const digest = data => createHash("sha256").update(data).digest("hex");
const pinFile=join(repo,"scripts/upstream.json");
const fetcher=join(repo,"scripts/upstream.py");
function download(action,stage) {
  execFileSync("/usr/bin/python3",["-IB",fetcher,action,stage],{stdio:"inherit"});
}
const git = (...args) => execFileSync("git",args,{cwd:repo,encoding:"utf8"}).trim();

async function icePlugin(stage) {
  const system="/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstnice.so";
  if(await lstat(system).catch(()=>null))return;
  download("ice",stage);
  return join(stage,"libgstnice.so");
}

// Hash-pinned copies from the signed Debian guest media set. Restrict
// their search path to the peer and its doctor, not Codex or the desktop.
const privateIce = {
  "libnice.so.10":"2890b06a77f3607088c0a13e256dfc826b234ae19f27906afb9c066d0bd0fb0f",
  "libgstwebrtcnice-1.0.so.0":"63f6e8b178af680eca3ed4a44e7856535170bb097083472c2d8f1752ebd25122",
};
async function stagePrivateIce(root,dir) {
  const source=join(root,"ice-libraries");
  if(!await lstat(source).catch(e=>{if(e.code!=="ENOENT")throw e;}))return;
  const dest=join(dir,"connection/ice");
  await mkdir(dest,{mode:0o700});
  for(const [name,sha] of Object.entries(privateIce)){
    const to=join(dest,name);
    await copyFile(join(source,name),to);
    assert.equal(await boundedDigest(to),sha,"Unexpected private "+name);
  }
}

export async function stageNative(target,plugin) {
  await mkdir(target,{mode:0o700});
  await stageConnection(target,{nicePlugin:plugin});
  for (const name of ["local-session","local-companion","manual-trial","live-voice","window-desktop"]) {
    const code=stripTypeScriptTypes(await readFile(join(src,name+".mts"),"utf8"))
      .replace(/(from "\.\/(?:connection\/)?[a-z-]+)\.mts"/g,'$1.mjs"');
    assert(!code.includes('.mts"'));
    await writeFile(join(target,name+".mjs"),code);
  }
  for(const name of ["launch-host","launch-preflight","app-restart","browser-microphone","visible-label",
    "window-consent","guest-consent","portal-permission","portal-adapter","desktop-runtime","native-trace","worker-paths","usage","mabel","mabel-home","community"]) {
    const code=await readFile(join(src,name+".cjs"),"utf8");
    await writeFile(join(target,name+".cjs"),code
      .replaceAll('require("./disposable.cjs")','require("./desktop-runtime.cjs")')
      .replace('require("./connection/outgoing.mts")','require("./connection/outgoing.mjs")'));
  }
  for(const name of ["portal-consent","portal-request","guest-desktop","native-portal","portal-watch","native-check","usage-notice","mabel-speech","mabel-apps"])
    await copyFile(join(src,name+".py"),join(target,name+".py"));
}

export async function shellKey() {
  const hash=createHash("sha256").update(await readFile(pinFile));
  for(const part of ["../asar-patch.mjs","host-patch.mjs","renderer-patch.mjs","browser-microphone.cjs","launcher-ui.mjs",
    "worker-paths.cjs","skydive-entry.cjs"])hash.update(await readFile(join(src,part)));
  return hash.digest("hex");
}

export async function build(root,stage,previous) {
  const sourceCommit=git("rev-parse","HEAD");
  assert.equal(git("rev-parse","main"),sourceCommit,"Build from integrated main");
  const paths = ["src/scripts/skydive-linux","src/scripts/asar-patch.mjs","scripts/upstream.json","scripts/upstream.py",
    "src/scripts/condex-upgrade.mjs","src/scripts/prepare-canary.mjs","src/scripts/runtime-operation-lock.mjs"];
  assert.equal(git("status","--porcelain","--",...paths),"","Commit canary source before preparation");
  const {package:identity,sha256:packageSHA256}=JSON.parse(await readFile(pinFile,"utf8"));
  const key=await shellKey();
  const prior=previous ? workers.record(root,previous) : null;
  const shell=prior?.shellKey===key && prior.packageSHA256===packageSHA256 ? prior.shell??previous : undefined;
  const room=await statfs(stage);
  const runtime=join(stage,"runtime"), resources=join(runtime,"resources");
  let original,hostPaths,viewPaths;
  if(shell){
    const base=workers.record(root,shell);
    assert(!base.shell && base.shellKey===key && base.packageSHA256===packageSHA256);
    console.log("Reusing verified Codex shell",shell.slice(0,16),"for",identity.version);
    original=base.baseHash;
    hostPaths=base.host;
    viewPaths=base.webview;
    await mkdir(resources,{recursive:true});
  }else{
    if (room.bavail*room.bsize < 3*1024**3) throw Error("Choose a SKYDIVE_DEV_ROOT with at least 3 GiB free");
    download("desktop",stage);
    original=await treeHash(runtime);
    await copyFile(join(src,"skydive-entry.cjs"),join(resources,"skydive-entry.cjs"));
    const host=await patchStagedHost(join(resources,"app.asar"),{preflight:true,launcher:true,desktop:true});
    const view=await patchPreflightRenderer(join(resources,"webview.asar"),true,true);
    hostPaths=host.syntax.checkedPaths;
    viewPaths=view.checkedPaths;
    assert.equal(hostPaths.length,1);
    assert.equal(viewPaths.length,3);
  }
  const plugin=await icePlugin(stage);
  await stageNative(join(resources,"skydive-linux"),plugin);
  if (plugin) await rm(plugin);
  const dir=join(resources,"skydive-linux");
  await stagePrivateIce(root,dir);
  assert.equal(git("status","--porcelain","--",...paths),"","Source changed during prepare");
  assert.equal(await shellKey(),key,"Application or patch inputs changed during prepare");
  assert.equal(git("rev-parse","HEAD"),sourceCommit);
  const components=workers.files(dir);
  if(shell && prior.helpers===components.helpers && prior.sourceCommit===sourceCommit)
    return previous;
  const manifest={schema:1,sourceCommit,package:identity,packageSHA256,baseHash:original,host:hostPaths,
    webview:viewPaths,shellKey:key,shell,...components,tree:await treeHash(runtime)};
  const json=JSON.stringify(manifest,null,2)+"\n";
  await writeFile(join(stage,"release.json"),json,{flag:"wx"});
  return digest(json);
}
