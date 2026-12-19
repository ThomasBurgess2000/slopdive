// Shared by the source checkout and the standalone installer.
import {createHash,randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import {createReadStream,lstatSync,readdirSync,mkdtempSync,rmSync} from "node:fs";
import {readFile,readdir,lstat,writeFile,rm,rename} from "node:fs/promises";
import {join,dirname} from "node:path";
import assert from "node:assert/strict";
import workers from "./worker-paths.cjs";
const digest = data => createHash("sha256").update(data).digest("hex");

export async function treeHash(root,onProgress) {
  let bytes=0,last=performance.now();
  const sum = createHash("sha256");
  async function visit(relative) {
    for (const name of (await readdir(join(root,relative))).sort()) {
      const key = join(relative,name), item = join(root,key);
      const info = await lstat(item);
      sum.update(JSON.stringify([key,info.mode,info.isDirectory()?0:info.size]));
      if (info.isDirectory()) await visit(key);
      else {
        assert(info.isFile() && info.nlink === 1, "Unsupported link or device in release: "+key);
        for await (const data of createReadStream(item,{highWaterMark:1024*1024})) {
          sum.update(data);
          bytes+=data.length;
          if(onProgress && performance.now()-last>3000) {
            last=performance.now();
            onProgress(bytes);
          }
        }
      }
    }
  }
  await visit("");
  return sum.digest("hex");
}

export function doctorMedia(runtime) {
  const dir=join(runtime,"resources/skydive-linux");
  execFileSync(process.execPath,["--input-type=commonjs","-e",`
    const entry = require("./launch-host.cjs");
    // Older immutable shells can also be checked during a worker upgrade.
    if(require("node:fs").existsSync("./usage.cjs") &&
       typeof require("./usage.cjs").monitor!=="function")process.exit(1);
    const rtc = require("./connection/session.mjs");
    require("./window-desktop.mjs"); require("./local-companion.mjs");
    if (typeof entry.publish !== "function" || typeof rtc.createDesktopOffer !== "function") process.exit(1);
  `],{cwd:dir,timeout:12000});
  const home=mkdtempSync(join(tmpdir(),"slopdive-media-"));
  try {
    execFileSync("/usr/bin/python3",["-IB","native-check.py"],{cwd:dir,timeout:20000,
      env:{HOME:home,LD_LIBRARY_PATH:join(dir,"connection/ice"),PATH:"/usr/bin:/bin",LANG:"C.UTF-8",
        GST_REGISTRY:"/dev/null",GST_REGISTRY_FORK:"no",OPENBLAS_NUM_THREADS:"1"}});
  } finally { rmSync(home,{recursive:true,force:true}); }
}

// A successful full verification seals the filesystem metadata as well as
// the bytes. The mark is outside runtime/ and the user profiles. Ignore atime:
// launching an unchanged application must never invalidate its own check.
// Keep the full checksum authoritative at every release boundary.
export function snapshot(runtime,id) {
  const hash=createHash("sha256").update("condux-launch-v1:"+id);
  let bytes=0;
  function walk(path) {
    const info=lstatSync(path,{bigint:true});
    const dir=info.isDirectory();
    if (!dir && (!info.isFile() || info.nlink!==1n))
      throw Error("Unsupported link or device in release: "+path);
    hash.update(JSON.stringify([path.slice(runtime.length),info.dev,info.ino,info.uid,info.gid,info.mode,
      info.nlink,info.size,info.ctimeNs,info.mtimeNs],(_,v)=>typeof v==="bigint"?String(v):v));
    if(dir) {
      for (const name of readdirSync(path).sort()) walk(join(path,name));
    } else bytes+=Number(info.size);
  }
  walk(runtime);
  return {key:hash.digest("hex"),bytes};
}

async function readStamp(path) {
  try {
    const info=await lstat(path);
    if (!info.isFile() || info.nlink!==1 || info.uid!==process.getuid() ||
        (info.mode&0o077) || info.size!==64) return null;
    return await readFile(path,"ascii");
  } catch(e) {
    if (e.code!=="ENOENT") throw e;
    return null;
  }
}

async function writeStamp(path,key) {
  const temporary=path+"."+randomUUID();
  await writeFile(temporary,key,{flag:"wx",mode:0o600});
  try{await rename(temporary,path);}
  finally{await rm(temporary,{force:true});}
}

// Retiring a release must never launch its code or rewrite its stamp.
// Older releases have no seal. Check the actual tree once in that case.
export async function checkRetirementTree(dir,id,expected) {
  const runtime=join(dir,"runtime");
  assert((await lstat(runtime)).isDirectory(),"Unexpected runtime");
  const before=snapshot(runtime,id);
  if(await readStamp(join(dir,".verified-v1"))===before.key)return;
  assert.equal(await treeHash(runtime),expected,"Preserving modified Skydive build");
  assert.equal(snapshot(runtime,id).key,before.key,"Build changed during retirement");
}

export async function verify(dir,id,{media=true,launch=false,report=()=>{},reuseBase=false}={}) {
  assert((await lstat(dir)).isDirectory(),"Invalid release directory");
  const file=join(dir,"release.json");
  assert((await lstat(file)).isFile(),"Invalid release manifest");
  const raw=await readFile(file);
  assert.equal(digest(raw),id,"Release identity changed");
  const manifest=JSON.parse(raw);
  assert.equal(manifest.schema,1);
  if(manifest.shell!==undefined) {
    const root=dirname(dir);
    const base=workers.record(root,manifest.shell);
    assert(!base.shell && base.shellKey && base.shellKey===manifest.shellKey &&
      base.packageSHA256===manifest.packageSHA256 && base.baseHash===manifest.baseHash,"Skydive shell is incompatible");
    await verify(join(root,manifest.shell),manifest.shell,{media,launch:launch||reuseBase,report});
  }
  const runtime=join(dir,"runtime");
  const stamp=join(dir,".verified-v1");
  const before=snapshot(runtime,id);
  if(launch && media && await readStamp(stamp)===before.key) {
    report("Unchanged build. Using the previous full check.");
    return manifest;
  }
  const size=bytes=>Math.ceil(bytes/1048576);
  report((launch?"No matching verification on file. ":"")+"Full check of "+size(before.bytes)+" MiB…");
  const hash=await treeHash(runtime,bytes=>report("Checked "+size(bytes)+" of "+size(before.bytes)+" MiB…"));
  assert.equal(hash,manifest.tree,"Prepared runtime changed since packaging");
  if(media) doctorMedia(runtime);
  assert.equal(snapshot(runtime,id).key,before.key,"Runtime changed during verification");
  if(media) await writeStamp(stamp,before.key);
  return manifest;
}
