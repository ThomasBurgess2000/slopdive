// Isolated regression for relaunch after a real media child fails.
// Only a process started by this check may be stopped. Never gather an
// offer, touch a signed-in profile, open a portal or send a request.
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import childProcess from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
import {once} from "node:events";
import {stageNative} from "./native-build.mjs";
assert.deepEqual((await readFile("/proc/net/dev","utf8")).trimEnd().split("\n").slice(2).map(x=>x.split(":")[0].trim()),["lo"]);
const tmp=await mkdtemp("/tmp/skydive-restart-"),target=tmp+"/skydive-linux";
const spawn=childProcess.spawn;
let helper;
childProcess.spawn=(exe,args,options)=>{
  assert.equal(exe,"/usr/bin/python3");
  assert.deepEqual(args,["-IB",target+"/connection/linux-rtc.py"]);
  helper=spawn(exe,args,options);
  return helper;
};
syncBuiltinESMExports();
try {
  await stageNative(target,process.argv[2]);
  process.env.CONDUX_SKYDIVE_DEBUG="1";
  const {LinuxCompanion}=await import(target+"/local-companion.mjs");
  const {LinuxSessionOwner,preparePeer}=await import(target+"/connection/session.mjs");
  const {nativeChannel,desktopApplicationPlan}=await import(target+"/connection/admission.mjs");
  const companion=new LinuxCompanion({lost:new AbortController().signal,blocker:null});
  let first;
  for(let i=0;i<2;i++) {
    const grant=new AbortController(), window=new AbortController();
    const signed={channel:{...nativeChannel,...desktopApplicationPlan.media},startupMs:11000,revoked:window.signal,
      desktopGrant:grant.signal,exchange:assert.fail};
    const session=new LinuxSessionOwner(signed);
    let controls;
    const view={
      onboardingComplete:()=>true,desktopGrant:()=>grant.signal,
      createDesktop:()=>({initialize:async (_,api)=>{controls=api},settingsReady:()=>true,shutdown:async()=>{},
        prepare:preparePeer(session,()=>{})}),
    };
    assert.equal(await companion.open(window.signal,view),"local");
    await controls.prepare();
    assert(helper.pid);
    if(i===0) {
      first=helper.pid;
      const exit=once(helper,"close");
      helper.kill("SIGTERM");
      await exit;
      console.log("Terminated only the first isolated media child",first);
    } else {
      assert.notEqual(helper.pid,first);
      console.log("Replacement media child",helper.pid,"ready in the original companion");
    }
    grant.abort();
    window.abort();
    assert(await companion.readyForLaunch());
    console.log("OS release and failure flags",session.evidence.localReleased,session.evidence.cleanupFailed);
    assert.equal(session.evidence.cleanupFailed,i===0);
  }
  await companion.shutdown();
}finally{
  if(helper?.exitCode===null && !helper?.signalCode)helper.kill("SIGTERM");
  await rm(tmp,{recursive:true,force:true});
}
