#!/usr/bin/env node
// An opt-in profile for the Linux-native upgrade flow. State points at entire
// immutable builds. Testing never writes to the stable profile or changes it.
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {homedir} from "node:os";
import {join,resolve} from "node:path";
import {stdin,stdout} from "node:process";
import {createInterface} from "node:readline/promises";
import {randomUUID} from "node:crypto";
import {cp, mkdir, mkdtemp, rename, rm, readFile, realpath, stat, writeFile} from "node:fs/promises";
import {acquireRuntimeOperationLock} from "../runtime-operation-lock.mjs";
import {build,verify} from "./native-build.mjs";
import {launch} from "./native-launch.mjs";
import {readDiagnostics} from "./diagnostic-log.mjs";
import {retireUnused} from "./retirement.mjs";

const valid=id=>typeof id==="string" && /^[a-f0-9]{64}$/.test(id);
const short=id=>id?.slice(0,16)??"none";
export function transition(state,action,id) {
  if (!valid(id)) throw Error("Invalid build identity");
  if(action==="prepare") return {...state,canary:id,trial:null};
  if(action==="rollback" && state.previous===id)
    return {...state,stable:id,previous:state.stable};
  if(id!==state.canary)throw Error("Canary changed, re-test the current build");
  if(action==="trial")return {...state,trial:id};
  if(action==="promote" && state.trial===id && state.stable!==id)
    return {...state,previous:state.stable??null,stable:id,trial:null};
  throw Error("Run a live canary voice session and stop it cleanly before promotion");
}

export async function stores(root) {
  await mkdir(root,{recursive:true,mode:0o700});
  root=await realpath(root);
  const info=await stat(root);
  if(info.uid!==process.getuid() || (info.mode&0o077)) throw Error("Use a private, user-owned Skydive release directory");
  const record=join(root,"channels.json");
  const read=async()=>{
    try {
      const state=JSON.parse(await readFile(record,"utf8"));
      if(!state || typeof state!=="object" || Array.isArray(state) ||
        Object.values(state).some(x=>x!==null&&!valid(x)))throw Error("Invalid channel file");
      return state;
    } catch(e){if(e.code==="ENOENT")return {};throw e;}
  };
  const dir=id=>{
    if(!valid(id))throw Error("This channel has no prepared release");
    return join(root,id);
  };
  const locked=async(name,op)=>{
    const lock=await acquireRuntimeOperationLock(root,{operation:name,timeoutMs:3000});
    try{return await op(await read());}finally{await lock.release();}
  };
  const commit=async state=>{
    const tmp=record+"."+randomUUID();
    await writeFile(tmp,JSON.stringify(state,null,2)+"\n",{mode:0o600,flag:"wx"});
    await rename(tmp,record);
  };
  return {root,read,dir,locked,commit};
}

async function prepare(store) {
  await store.locked("Skydive preparation",async state=>{
    const stage=await mkdtemp(join(store.root,".build-"));
    let scratch;
    try{
      // An optional fast working directory keeps repacking off slow drives.
      // The published files are always checked in the destination filesystem.
      if(process.env.SKYDIVE_BUILD_SCRATCH) {
        scratch=await mkdtemp(join(resolve(process.env.SKYDIVE_BUILD_SCRATCH),"condux-build-"));
      }
      const id=await build(store.root,scratch??stage,state.canary);
      if(id===state.canary){
        const previous=await verify(store.dir(id),id,{launch:true,report:console.log});
        console.log("Already prepared",short(id),"source",previous.sourceCommit,"trial preserved.");
        return;
      }
      if(scratch){
        console.log("Copying the completed build to the release drive…");
        await cp(scratch,stage,{recursive:true,preserveTimestamps:true});
      }
      const meta=await verify(stage,id,{report:console.log,reuseBase:true});
      try{await rename(stage,store.dir(id));}
      catch(e){
        if(!["EEXIST","ENOTEMPTY"].includes(e.code))throw e;
        await verify(store.dir(id),id,{launch:true});
      }
      const prior=state.canary ? JSON.parse(await readFile(join(store.dir(state.canary),"release.json"),"utf8")) : null;
      if(state.canary!==id)await store.commit(transition(state,"prepare",id));
      if(meta.shell && prior?.bridge===meta.bridge)console.log("Compatible media update. The next canary call will use it.");
      else console.log("Open a fresh canary window for the new application code.");
      console.log("Source commit:",meta.sourceCommit,"Base version:",meta.package.version);
      console.log("Host:",meta.host,"Webview:",meta.webview);
      console.log("Doctor: passed. Canary:",store.dir(id));
      console.log("Activation unchanged. Test with ./dev test");
    } finally {
      await Promise.all([stage,scratch].filter(Boolean).map(dir=>rm(dir,{force:true,recursive:true})));
    }
  });
}

export async function channel(store,state,name,{full=false}={}) {
  const id=state[name], dir=store.dir(id);
  const start=performance.now();
  console.log(full?"Running doctor on":"Checking for changes to",name,short(id));
  const manifest=await verify(dir,id,{launch:!full,report:console.log});
  console.log(name,short(id),"Linux",manifest.package.version,"commit",manifest.sourceCommit,
    full?"doctor passed":"ready",Math.round(performance.now()-start)+" ms");
  return {id,runtime:join(store.dir(manifest.shell??id),"runtime")};
}

export async function run(args) {
  const root=resolve(process.env.SKYDIVE_DEV_ROOT || join(homedir(),".local","share","slopdive","dev"));
  const store=await stores(root);
  let [action,key]=args;
  if(action==="smoke"||action==="preview") {
    const checkLock=await acquireRuntimeOperationLock(join(store.root,"check-lock"),{operation:action,timeoutMs:500});
    try {
      // Give D-Bus activated services the same private runtime as the app.
      // No access to the interactive keyring or display is required for startup.
      const {runtime,id}=await channel(store,await store.read(),"canary");
      const profile=await mkdtemp(join(store.root,".offline-"));
      try {
        await mkdir(join(profile,"run"),{mode:0o700});
        execFileSync("/usr/bin/xvfb-run",["-a","-s","-screen 0 1280x800x24 -nolisten tcp",
          "/usr/bin/dbus-run-session","--",process.execPath,fileURLToPath(import.meta.url),
          action==="smoke"?"--offline":"--preview",runtime,id],
          {stdio:"inherit",env:{PATH:"/usr/bin:/bin",HOME:profile,LANG:"C.UTF-8",USER:process.env.USER,
             LOGNAME:process.env.LOGNAME, XDG_RUNTIME_DIR:join(profile,"run")}});
      }finally{await rm(profile,{recursive:true,force:true});}
    }finally{await checkLock.release();}
    // Retry any retirement deferred during this session.
    return retireUnused(store);
  }
  const state=await store.read();
  if(!action||action==="status") {
    console.log("Slopdive developer builds  ·  "+root);
    console.log("Canary",short(state.canary),"Live trial",short(state.trial));
    console.log("Stable",short(state.stable),"Rollback",short(state.previous));
    for(const name of ["canary","stable"]) {
      if(!state[name]) continue;
      try {
        const {summary:s,last}=await readDiagnostics(store.root,state[name],name);
        console.log(name,"diagnostics:",s.attempts,"display requests,",s.shown,"labels shown,",s.submitted,"inputs submitted,",s.closed,"portal closures after input.");
        console.log("Logged failure signals:",s.failures,"Last stage:",last??"none");
      } catch (e) {
        console.warn("Could not read",name,"diagnostics:",e.code??"unavailable");
      }
    }
    if(action==="status"||!stdin.isTTY)return;
    const rl=createInterface({input:stdin,output:stdout});
    try{
      console.log("1  Prepare update\n2  Test canary\n3  Promote tested canary\n4  Open stable\n5  Roll back\n6  Check canary\n7  Preview unused releases");
      action=({1:"prepare",2:"test",3:"promote",4:"run",5:"rollback",6:"doctor",7:"prune"})[await rl.question("Choice: ")];
      if(action==="promote" || action==="rollback") {
        const id=action==="promote"?state.canary:state.previous;
        if(!id)throw Error("Channel not available");
        if(action==="promote" && state.trial!==id)throw Error("Test the canary first");
        console.log(action==="promote"?"Confirm the canary worked as expected and you want it as stable. Diagnostic preferences are unchanged.":"Use the previous build on next launch.");
        key=await rl.question("Type "+short(id)+" to confirm: ");
      }
    }finally{rl.close();}
  }
  if(action==="prepare"){
    await prepare(store);
    return retireUnused(store);
  }
  if(action==="prune"){
    if(args.length>2 || (key && !["--trash","--dry-run"].includes(key)))throw Error("Expected prune [--dry-run | --trash]");
    const result=await retireUnused(store,{preview:key!=="--trash"});
    if(result.deferred)throw Error("Unused releases retained. Retry when Skydive is idle.");
    return;
  }
  if(action==="doctor") {await channel(store,state,"canary",{full:true});return;}
  if(action==="promote"||action==="rollback"){
    return store.locked(action,async current=>{
      const id=action==="promote"?current.canary:current.previous;
      if(!id||key!==short(id))throw Error("Use the current 16-character build ID to confirm");
      const next=transition(current,action,id);
      await verify(store.dir(id),id,{report:console.log});
      await store.commit(next);
      console.log("Selected for next stable launch:",short(id),"(no running app changed)");
    });
  }
  if(action==="test"||action==="run"){
    const name=action==="run"?"stable":"canary";
    const profile=join(store.root,name+"-profile");
    const sessionLock=await acquireRuntimeOperationLock(join(store.root,name+"-lock"),{operation:action,timeoutMs:500});
    try{
      const {runtime,id}=await channel(store,await store.read(),name);
      if(action==="test"){
        await store.locked("start test",s=>{
          if(s.canary!==id)throw Error("Candidate changed before launch");
          return store.commit({...s,trial:null});
        });
        console.log("Use Skydive, verify the result, press Stop, then quit this canary. No automatic promotion.");
      }
      const tested=await launch(runtime,profile,{id,
        verifyRestart:()=>verify(store.dir(id),id,{launch:true,report:console.log})});
      if(action==="test"&&tested)await store.locked("record trial",async current=>{
        if(current.canary!==tested){
          console.log("Your session used a previous version. Test the selected release before promoting it.");
          return;
        }
        await verify(store.dir(tested),tested,{launch:true,report:console.log});
        await store.commit(transition(current,"trial",tested));
        console.log("Action session recorded for "+short(tested)+". You can promote this build when ready. Stable remains unchanged.");
      });
      else if(action==="test")console.log("No closed live session with a desktop input recorded. Check skydive-debug.jsonl. Stable remains unchanged.");
    }finally{await sessionLock.release();}
    // Retry any retirement deferred during this session.
    return retireUnused(store);
  }
  throw Error("Expected prepare | test | doctor | status | prune [--trash] | promote ID | run | rollback ID");
}

if(import.meta.main && ["--offline","--preview"].includes(process.argv[2])) {
  if(!process.env.XAUTHORITY?.includes("/xvfb-run.") || !homedir().includes("/.offline-"))
    throw Error("Private display required");
  await launch(process.argv[3],homedir(),{offline:process.argv[2]==="--offline",preview:process.argv[2]==="--preview",id:process.argv[4]});
}
