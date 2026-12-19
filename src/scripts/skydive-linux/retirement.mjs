// Run only under the release-store lock, after a successful publication
// or on explicit request. An unavailable Trash must never become a delete.
import {execFileSync} from "node:child_process";
import {lstat,readlink,readdir,readFile,realpath} from "node:fs/promises";
import {dirname,join} from "node:path";
import {homedir} from "node:os";
import {acquireRuntimeOperationLock} from "../runtime-operation-lock.mjs";
import {checkRetirementTree} from "./integrity.mjs";
import workers from "./worker-paths.cjs";

const identity=/^[0-9a-f]{64}$/;
const allowedNames=new Set(["release.json","runtime",".verified-v1"]);

async function releases(store,state) {
  const {root,dir}=store;
  if (!state.canary) return [];
  const records=new Map();
  for(const id of await readdir(root)){
    if(!identity.test(id))continue;
    const path=dir(id);
    const info=await lstat(path);
    // A malformed record could name a shared shell. Don't guess its graph.
    if(!info.isDirectory() || info.uid!==process.getuid() || (info.mode&0o077))
      throw Error("Unrecognized release directory "+id.slice(0,16));
    const m=workers.record(root,id);
    if(!/^[a-f0-9]{40}$/.test(m.sourceCommit) || !identity.test(m.baseHash) ||
       !identity.test(m.tree) || m.package?.name!=="chatgpt" ||
       !Array.isArray(m.host) || !Array.isArray(m.webview) ||
       (m.shell!==undefined && !identity.test(m.shell)))
      throw Error("Unrecognized release manifest "+id.slice(0,16));
    records.set(id,m);
  }
  const keep=new Set(Object.values(state).filter(Boolean));
  for(const [id,m] of records){
    if(!m.shell)continue;
    const shell=records.get(m.shell);
    if(!shell || shell.shell || !m.shellKey || shell.shellKey!==m.shellKey || shell.baseHash!==m.baseHash)
      throw Error("Missing or inconsistent shell for "+id.slice(0,16));
    if(keep.has(id))keep.add(m.shell);
  }
  for(const id of keep)if(!records.has(id))throw Error("Missing selected release "+id.slice(0,16));
  // Process helpers first. If a partial move fails, their base remains usable.
  return [...records].filter(([id])=>!keep.has(id))
    .sort((a,b)=>Number(!!b[1].shell)-Number(!!a[1].shell));
}

async function usingRuntime(root) {
  // A launcher can be killed while Electron or a media child is still alive.
  // A live shell can switch helpers between calls, so defer the whole batch.
  const prefix=root+"/";
  for(const pid of await readdir("/proc")){
    if(!/^\d+$/.test(pid))continue;
    const p=join("/proc",pid);
    try {
      if((await lstat(p)).uid!==process.getuid())continue;
      const exe=await readlink(join(p,"exe")).catch(e=>{
        if(e.code!=="ENOENT" && e.code!=="EACCES")throw e;
      });
      if(exe?.startsWith(prefix))return true;
      const args=await readFile(join(p,"cmdline"),"utf8");
      if(args.split("\0").some(arg=>arg.startsWith(prefix) && identity.test(arg.slice(prefix.length).split("/")[0])))
        return true;
    }catch(e){if(e.code!=="ENOENT" && e.code!=="ESRCH")throw e;}
  }
  return false;
}

async function trashRelease(path) {
  const run=(program,args)=>execFileSync(program,args,{stdio:"pipe",timeout:30000});
  const folder=join(dirname(dirname(path)),"Trash");
  const device=(await lstat(path)).dev;
  // An external volume may have a private project Trash. Its
  // mount root is owned by another user. Keep restore records on that disk.
  if(device!==(await lstat(homedir())).dev && await realpath(folder).catch(()=>null)===folder) {
    for (const name of ["","files","info"]) {
      const stat=await lstat(join(folder,name));
      if(!stat.isDirectory() || stat.dev!==device || stat.uid!==process.getuid() || stat.mode&0o077)
        throw Error("Unsafe project Trash");
    }
    run("/usr/bin/trash-put",["--trash-dir",folder,"--",path]);
  } else run("/usr/bin/gio",["trash","--",path]);
  if(await lstat(path).catch(e=>{if(e.code!=="ENOENT")throw e;}))
    throw Error("Could not move release to Trash");
}

export async function retireUnused(store,{preview=false,move=trashRelease,report=console.log}={}) {
  const moved=[],planned=[];
  try {
    await store.locked("retire unused Skydive releases",async state=>{
      const candidates=await releases(store,state);
      if(!candidates.length)return;
      const locks=[];
      try {
        for(const name of ["canary","stable","check"]){
          // Nonblocking to avoid a lock-order inversion with trial recording.
          locks.push(await acquireRuntimeOperationLock(join(store.root,name+"-lock"),
            {operation:"check idle",timeoutMs:0}));
        }
        if(await usingRuntime(store.root))throw Error("A Skydive runtime is still in use");
        for(const [id,meta] of candidates){
          const path=store.dir(id);
          if((await readdir(path)).some(n=>!allowedNames.has(n)))throw Error("Additional files in "+id.slice(0,16));
          if(workers.record(store.root,id).tree!==meta.tree)throw Error("Changed release manifest");
          await checkRetirementTree(path,id,meta.tree);
        }
        if(JSON.stringify(await store.read())!==JSON.stringify(state))throw Error("Channels changed during cleanup");
        for(const [id] of candidates){
          planned.push(id);
          if(!preview) {
            await move(store.dir(id));
            moved.push(id);
          }
          report((preview?"Would trash ":"Moved to Trash ")+id.slice(0,16));
        }
      } finally {for(const lock of locks.reverse())await lock.release();}
    });
    if(!planned.length)report("No unused Skydive releases.");
    return {planned,moved,preview,deferred:false};
  } catch(error) {
    report("Skydive cleanup deferred. "+error.message.split("\n")[0]);
    return {planned,moved,preview,deferred:true};
  }
}
