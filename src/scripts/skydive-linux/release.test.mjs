import {test} from "node:test";
import assert from "node:assert/strict";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,mkdtemp,readFile,rm,writeFile,symlink} from "node:fs/promises";
import {createHash} from "node:crypto";
import {transition,stores} from "./release.mjs";
import {treeHash,verify} from "./native-build.mjs";
import {launch,launchPlan} from "./native-launch.mjs";
import {requestRestart} from "./app-restart.cjs";
import {EventEmitter} from "node:events";
import {patchPreflightRenderer} from "./renderer-patch.mjs";

const a="a".repeat(64),b="b".repeat(64),c="c".repeat(64);
async function temporary(t) {
  const dir=await mkdtemp(join(tmpdir(),"condux-release-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
test("live trial is specific to one candidate and publication is explicit",()=>{
  const first=transition({stable:a},"prepare",b);
  assert.throws(()=>transition(first,"promote",b));
  const tested=transition(first,"trial",b);
  assert.equal(tested.stable,a);
  const replacement=transition(tested,"prepare",c);
  assert.throws(()=>transition(replacement,"trial",b));
  assert.throws(()=>transition(replacement,"promote",c));
  const published=transition(tested,"promote",b);
  assert.equal(published.stable,b);
  assert.equal(published.previous,a);
  assert.throws(()=>transition(published,"rollback",c));
  assert.equal(transition(published,"rollback",a).stable,a);
});
test("doctor rejects changed runtime, links and manifest substitution",async t=>{
  const dir=await temporary(t),runtime=join(dir,"runtime");
  await mkdir(runtime);
  const app=join(runtime,"app.asar");
  await writeFile(app,"abc");
  const data=JSON.stringify({schema:1,tree:await treeHash(runtime)});
  const id=createHash("sha256").update(data).digest("hex");
  await writeFile(join(dir,"release.json"),data);
  await verify(dir,id,{media:false});
  await assert.rejects(verify(dir,b,{media:false}),/identity/);
  await writeFile(app,"xyz");
  await assert.rejects(verify(dir,id,{media:false}),/changed/);
  await symlink("app.asar",join(runtime,"linked"));
  await assert.rejects(treeHash(runtime),/Unsupported link/);
});
test("failed preparation leaves the previous channel file untouched",async t=>{
  const s=await stores(await temporary(t));
  await s.commit({canary:a,stable:b});
  await assert.rejects(s.locked("fail",async()=>{throw Error("mismatch");}));
  assert.deepEqual(await s.read(),{canary:a,stable:b});
  assert.throws(()=>s.dir("../stable"));
});
test("launcher keeps sandbox, profile, and login independent",()=>{
  const source={DISPLAY:":1",XDG_RUNTIME_DIR:"/run/user/123", DBUS_SESSION_BUS_ADDRESS:"unix:path=/run/user/123/bus",
    CODEX_HOME:"/main",OPENAI_API_KEY:"sentinel",ELECTRON_RUN_AS_NODE:"1"};
  const {args,env}=launchPlan("/package","/trial","nonce",source);
  assert(!args.includes("--no-sandbox")&&!args.some(x=>x.includes("debugging")));
  assert.equal(env.CODEX_HOME,"/trial/.codex");
  assert(!env.OPENAI_API_KEY&&!env.ELECTRON_RUN_AS_NODE);
  assert.equal(env.CODEX_ELECTRON_USER_DATA_PATH,"/trial/electron");
  const smoke=launchPlan("/package","/temporary","test",source,{offline:true});
  assert.equal(smoke.command,"/usr/bin/unshare");
  assert(smoke.args.includes("--net"));
  assert.equal(launchPlan("/package","/trial","id",source).command,"/package/ChatGPT");
});
test("missing or ambiguous renderer hooks fail before writing an archive",async t=>{
  const dir=await temporary(t);
  const path=join(dir,"webview.asar");
  const contents=Buffer.from("setAppServices:function(e){f=e}");
  for (const count of [1,2]){
    const files={};
    for(let i=0;i<count;i++)files[i+".js"]={offset:String(i*contents.length),size:contents.length};
    const json=Buffer.from(JSON.stringify({files:{webview:{files:{assets:{files}}}}}));
    const header=Buffer.alloc(16);header.writeUInt32LE(json.length+8,4);header.writeUInt32LE(json.length,12);
    const original=Buffer.concat([header,json,contents,contents]);
    await writeFile(path,original);
    await assert.rejects(patchPreflightRenderer(path,true,true),count===1?/Missing Skydive/:/Ambiguous Skydive/);
    assert.deepEqual(await readFile(path),original);
  }
});

test("native channel handles status messages and only records a complete session",async t=>{
  const {createRequire}=await import("node:module");
  const {EventEmitter,once}=await import("node:events");
  const {PassThrough}=await import("node:stream");
  const {setImmediate:turn}=await import("node:timers/promises");
  const require=createRequire(import.meta.url);
  const dir=await temporary(t);
  // Private test doubles for the child and the packaging context. No actual
  // microphone, portal or network. Exercise the same duplex and frame path.
  for(const file of ["guest-consent.cjs","native-trace.cjs"])
    await writeFile(join(dir,file),await readFile(new URL("./"+file,import.meta.url)));
  await writeFile(join(dir,"disposable.cjs"),"module.exports={persistentPermitted:()=>true,nativeDesktop:true};");
  let child, delay=0;
  t.mock.timers.enable({apis:["setTimeout"]});
  t.mock.method(require("node:child_process"),"spawn",()=>{
    child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()});
    child.stdin.on("data",data=>{
      const answer=JSON.parse(data).op==="frame"?{ns:"10",pixels:Buffer.alloc(345600).toString("base64")}:{result:"submitted"};
      const reply=()=>child.stdout.write(JSON.stringify(["DESKTOP",{answer}])+"\n");
      if(delay)setTimeout(reply,delay);
      else reply();
    });
    child.stdin.once("finish",()=>{
      child.stdout.write('["REVOKED",{}]\n["SESSION_CLOSED",{"removed":true}]\n');
      child.emit("close",0);
    });
    return child;
  });
  const env={...process.env};
  t.after(()=>{process.env=env;});
  const run="1".repeat(36);
  process.env={...env,HOME:dir,CONDUX_SKYDIVE_RUN:run};
  const receipt=join(dir,".skydive-trial-"+run);
  const chooser=require(join(dir,"guest-consent.cjs")).connect();
  t.after(()=>chooser.stop());
  await turn();
  chooser.report("opened");
  await turn();
  assert.equal(chooser.state,"available");
  for(const stage of ["no-mic","no-action","complete"]){
    const job=chooser.start();
    await turn();
    const selection=once(job.events,"data");
    child.stdout.write('["SELECTED",{}]\n');
    await selection;
    let stops=0;
    const display=chooser.openDesktop(new AbortController().signal,()=>{stops++;});
    // Native cold startup may outlast the 3.8 s per-operation limit.
    delay=stage==="complete"?8500:0;
    const first=display.read(0);
    await turn();
    t.mock.timers.tick(delay);
    assert.equal((await first).pixels.length,345600);
    delay=0;
    assert(!display.signal.aborted);
    if(stage!=="no-mic")chooser.report("mic-live");
    if(stage!=="no-action")assert.equal(await display.apply({type:"computer.click"}),"submitted");
    assert.equal(stops,0);
    if(stage==="complete"){
      child.stdout.write('["DESKTOP_STOP",{}]\n');
      await turn();
      assert.equal(stops,1,"the floating button must reach the call owner's Stop callback");
    }
    await display.close();
    assert(await job.closed);
    if(stage!=="complete")await assert.rejects(readFile(receipt),{code:"ENOENT"});
  }
  assert.equal(await readFile(receipt,"utf8"),"desktop-live-closed\n");
});

async function candidateFixture(t,{appScript}={}) {
  const dir=await temporary(t), runtime=join(dir,"runtime");
  const helpers=join(runtime,"resources","skydive-linux");
  await mkdir(join(helpers,"connection"),{recursive:true});
  // Minimal, offline staged imports. The marker is outside the runtime so
  // the test can distinguish a media check from a metadata-only launch.
  await writeFile(join(helpers,"launch-host.cjs"),"exports.publish = () => {}");
  await writeFile(join(helpers,"connection/session.mjs"),"export function createDesktopOffer() {}");
  for(const name of ["window-desktop.mjs","local-companion.mjs"])await writeFile(join(helpers,name),"");
  const marker=join(await temporary(t),"calls");
  await writeFile(join(helpers,"native-check.py"),'with open('+JSON.stringify(marker)+',"a") as f: f.write("x")');
  const app=join(runtime,"app.asar");
  await writeFile(app,"abc");
  if(appScript)await writeFile(join(runtime,"ChatGPT"),appScript,{mode:0o700});
  const meta=JSON.stringify({schema:1,tree:await treeHash(runtime),package:{version:"test"}});
  const id=createHash("sha256").update(meta).digest("hex");
  await writeFile(join(dir,"release.json"),meta);
  return {dir,runtime,app,marker,id};
}

test("restart requires a supervised idle foreground window, fresh input and a permitted quit",async t=>{
  const saved=process.env;
  process.env={...saved,CONDUX_SKYDIVE_RUN:"a".repeat(36),CONDUX_SKYDIVE_RESTART:"0"};
  t.after(()=>{process.env=saved;});
  let quits=0;
  const app=new EventEmitter();
  app.quit=()=>{quits++;app.emit("before-quit",{defaultPrevented:true});};
  const origin={executeJavaScriptInIsolatedWorld:async()=>true};
  assert.equal(await requestRestart(app,origin,()=>true),false);
  process.env.CONDUX_SKYDIVE_RESTART="1";
  assert.equal(await requestRestart(app,origin,()=>false),false);
  let active=true;
  origin.executeJavaScriptInIsolatedWorld=async()=>{active=false;return true;};
  assert.equal(await requestRestart(app,origin,()=>active),false);
  origin.executeJavaScriptInIsolatedWorld=async()=>false;
  assert.equal(await requestRestart(app,origin,()=>true),false);
  assert.equal(quits,0);
  origin.executeJavaScriptInIsolatedWorld=async()=>true;
  assert.equal(await requestRestart(app,origin,()=>true),false);
  assert.equal(quits,1);
  assert.deepEqual(app.eventNames(),[],"cancelled quit cannot relaunch later");
});

test("supervisor ignores stale requests, failures and unverified replacements",async t=>{
  const saved=process.env;
  const profile=await temporary(t);
  process.env={...saved,DISPLAY:":999",XDG_RUNTIME_DIR:profile,DBUS_SESSION_BUS_ADDRESS:"unix:path="+profile+"/bus"};
  t.after(()=>{process.env=saved;});
  const run=async(script,verifyRestart)=>{
    const {runtime,id}=await candidateFixture(t,{appScript:"#!/bin/sh\nset -eu\n"+
      "echo CONDUX_SKYDIVE_HOST_ATTACHED\necho CONDUX_SKYDIVE_RENDERER_READY\n"+script});
    return launch(runtime,profile,{id,verifyRestart});
  };
  const valid='echo "CONDUX_SKYDIVE_RESTART $CONDUX_SKYDIVE_RUN"\n';
  assert.equal(await run('echo "CONDUX_SKYDIVE_RESTART stale"\n'+valid.trim()+' >&2\n',assert.fail),false);
  await assert.rejects(run(valid+"exit 1\n",assert.fail),/did not complete normally/);
  await assert.rejects(run(valid,()=>{throw Error("changed release");}),/changed release/);
});

test("normal launches reuse a full check, explicit doctor and missing records repeat it",async t=>{
  const {dir,id,marker}=await candidateFixture(t);
  const messages=[];
  await verify(dir,id,{launch:true});
  const moved=join(await temporary(t),id);
  const {rename}=await import("node:fs/promises");
  await rename(dir,moved);
  await verify(moved,id,{launch:true,report:s=>messages.push(s)});
  assert.match(messages[0],/Unchanged build/);
  await verify(moved,id,{launch:true});
  assert.equal(await readFile(marker,"utf8"),"x");
  await verify(moved,id);
  assert.equal(await readFile(marker,"utf8"),"xx");
  await rm(join(moved,".verified-v1"));
  await verify(moved,id,{launch:true});
  assert.equal(await readFile(marker,"utf8"),"xxx");
});

test("same-size edits with restored mtime cannot use a cached verification",async t=>{
  const {dir,app,id,marker}=await candidateFixture(t);
  const {utimes,stat}=await import("node:fs/promises");
  const when=new Date("2025-03-12T10:11:00Z");
  await utimes(app,when,when);
  await verify(dir,id);
  await writeFile(app,"xyz");
  await utimes(app,when,when);
  assert.equal((await stat(app)).mtimeMs,when.getTime());
  await assert.rejects(verify(dir,id,{launch:true}),/changed since packaging/);
  await assert.rejects(verify(dir,b,{launch:true}),/identity/);
  assert.equal(await readFile(marker,"utf8"),"x");
});

test("added, missing, linked and permission-changed runtime files invalidate the fast path", async t=>{
  const {dir,id,runtime,app}=await candidateFixture(t);
  const {chmod}=await import("node:fs/promises");
  await verify(dir,id);
  const extra=join(runtime,"unexpected");
  await writeFile(extra,"extra");
  await assert.rejects(verify(dir,id,{launch:true}),/changed since packaging/);
  await rm(extra);
  await chmod(app,0o700);
  await assert.rejects(verify(dir,id,{launch:true}),/changed since packaging/);
  await rm(app);
  await assert.rejects(verify(dir,id,{launch:true}),/changed since packaging/);
  await symlink(join(dir,"calls"),app);
  await assert.rejects(verify(dir,id,{launch:true}),/Unsupported link/);
});

test("diagnostics keep event kinds, drop payloads and distinguish delivery from a request",async t=>{
  const {diagnosticLog,readDiagnostics}=await import("./diagnostic-log.mjs");
  const root=await temporary(t),dir=join(root,"canary-profile");
  await mkdir(dir);
  const log=diagnosticLog(dir,a,"test");
  log.receive('CONDUX_SKYDIVE_EVENT {"stage":"requested","type":"computer.text","text":"SECRET","token":"SECRET"}');
  log.receive('CONDUX_SKYDIVE_EVENT {"stage":"data-channel","direction":"in","type":"computer.commands","updates":2,"raw":"SECRET"}');
  log.write("label-shown",{type:"computer.label",text:"SECRET"});
  await log.close();
  const text=await readFile(join(dir,"skydive-debug.jsonl"),"utf8");
  assert(!text.includes("SECRET"));
  assert(text.includes("computer.commands"));
  const {summary}=await readDiagnostics(root,a);
  assert.equal(summary.shown,1);
  assert.equal(summary.submitted,0);
  assert.equal(summary.closed,0);
  assert.equal((await readDiagnostics(root,a,"stable")).summary.shown,0);
});

test("promotion needs the tested ID and confirmation, never log history or elapsed time",async t=>{
  const {rename}=await import("node:fs/promises");
  const {readDiagnostics}=await import("./diagnostic-log.mjs");
  const root=await temporary(t),store=await stores(root);
  // This fake app can only write to the private profile of the temporary slot.
  const appScript=`#!/bin/sh
set -eu
test "$CONDUX_SKYDIVE_DEBUG" = 1
echo CONDUX_SKYDIVE_HOST_ATTACHED
echo CONDUX_SKYDIVE_RENDERER_READY
echo 'CONDUX_SKYDIVE_EVENT {"stage":"submitted","type":"computer.click"}'
printf 'desktop-live-closed\n' > "$HOME/.skydive-trial-$CONDUX_SKYDIVE_RUN"
`;
  const {dir,id}=await candidateFixture(t,{appScript});
  await rename(dir,store.dir(id));
  await store.commit({canary:id,stable:a,trial:null});
  const command=async(...args)=>promisify(execFile)(process.execPath,[
    fileURLToPath(new URL("../condex-upgrade.mjs",import.meta.url)),"--skydive",...args
  ],{env:{PATH:"/usr/bin:/bin",HOME:root,SKYDIVE_DEV_ROOT:root,SKYDIVE_PREVIEW_DEBUG:"1",
           DISPLAY:":999",XDG_RUNTIME_DIR:root,DBUS_SESSION_BUS_ADDRESS:"unix:path="+root+"/bus"}});
  const key=id.slice(0,16);
  await assert.rejects(command("promote",key),/live canary/);
  await command("test");
  assert.equal((await store.read()).trial,id);
  assert.equal((await readDiagnostics(root,id)).summary.submitted,1);
  await assert.rejects(command("promote","invalid"),/confirm/);
  assert.equal((await store.read()).stable,a);
  // Promotion must still work if a log was rotated away after the trial.
  await rm(join(root,"canary-profile","skydive-debug.jsonl"));
  await command("promote",key);
  assert.deepEqual(await store.read(),{canary:id,stable:id,previous:a,trial:null});
  await command("run");
  assert.equal((await readDiagnostics(root,id,"stable")).summary.submitted,1);
  assert.equal((await readDiagnostics(root,id)).summary.submitted,0);
  const {stdout}=await command("status");
  assert.match(stdout,/stable diagnostics: .*1 inputs submitted/);
  assert.doesNotMatch(stdout,/full day|24.hour|span of action/i);
});

test("diagnostic summaries retain failure signals without imposing a reliability timer",async()=>{
  const {summarise}=await import("./diagnostic-log.mjs");
  const action={stage:"session-end",build:a,ok:true,removed:true,microphone:true,frame:true,action:true};
  const rows=[action,{stage:"input-failed",build:a},{...action,build:b},{...action,action:false}];
  assert.deepEqual(summarise(rows,a),{attempts:0,submitted:0,shown:0,closed:1,failures:1});
});

test("logging and the Mabel button are independent opt-ins outside the app profile",async t=>{
  const home=await temporary(t),folder=join(home,".config","slopdive");
  const file=join(folder,"config.json");
  const session={HOME:home,DISPLAY:":99",XDG_RUNTIME_DIR:home,DBUS_SESSION_BUS_ADDRESS:"test",
    CONDUX_SKYDIVE_DEBUG:"1",CONDUX_MABEL_BUTTON:"1"};
  const flags=(extra={},options={})=>{
    const {env,buttonRequested}=launchPlan("/package",join(home,"private"),"test",{...session,...extra},options);
    assert.equal(env.SKYDIVE_PREVIEW_DEBUG,undefined);
    return [env.CONDUX_SKYDIVE_DEBUG==="1",buttonRequested];
  };
  const off=[false,false];
  assert.deepEqual(flags(),off);
  await mkdir(folder,{recursive:true});
  for(const raw of ["","null","[]","not json","{}",'{"debugLogging":1}','{"debugLogging":"true"}',
    JSON.stringify({debugLogging:true,pad:"x".repeat(16384)})]){
    await writeFile(file,raw);
    assert.deepEqual(flags(),off);
  }
  for(const debugLogging of [false,true])for(const showMabelButton of [false,true]){
    await writeFile(file,JSON.stringify({showMabelButton,debugLogging}));
    assert.deepEqual(flags(),[debugLogging,showMabelButton]);
    assert.deepEqual(flags({SKYDIVE_PREVIEW_DEBUG:"1"}),[true,showMabelButton]);
    assert.deepEqual(flags({SKYDIVE_PREVIEW_DEBUG:"0"}),[false,showMabelButton]);
    assert.deepEqual(flags({XDG_CONFIG_HOME:join(home,"private")}),off);
    assert.deepEqual(flags({XDG_CONFIG_HOME:join(home,".config")}),[debugLogging,showMabelButton]);
    for(const mode of [{offline:true},{preview:true}])assert.deepEqual(flags({SKYDIVE_PREVIEW_DEBUG:"1"},mode),off);
  }
});

test("enabling diagnostics starts a timeline and disabling them preserves existing logs",async t=>{
  const original=process.env, home=await temporary(t), profile=join(home,"profile");
  process.env={PATH:original.PATH,HOME:home,DISPLAY:":99",XDG_RUNTIME_DIR:home,DBUS_SESSION_BUS_ADDRESS:"test"};
  t.after(()=>{process.env=original});
  const {runtime,id}=await candidateFixture(t,{appScript:[
    "#!/bin/sh","set -eu","echo CONDUX_SKYDIVE_HOST_ATTACHED","echo CONDUX_SKYDIVE_RENDERER_READY",
    'echo "CONDUX_SKYDIVE_EVENT {\\"stage\\":\\"session-end\\"}"',
    'echo "${CONDUX_SKYDIVE_DEBUG:-0}" > "$HOME/debug-mode"',
  ].join("\n")});
  const folder=join(home,".config","slopdive"), file=join(profile,"skydive-debug.jsonl");
  await mkdir(folder,{recursive:true});
  const run=async flag=>{
    await writeFile(join(folder,"config.json"),JSON.stringify({debugLogging:flag}));
    await launch(runtime,profile,{id});
    assert.equal((await readFile(join(profile,"debug-mode"),"utf8")).trim(),flag?"1":"0");
  };
  await run(false);
  await assert.rejects(readFile(file),{code:"ENOENT"});
  await run(true);
  const log=await readFile(file,"utf8");
  assert.match(log,/session-end/);
  await run(false);
  assert.equal(await readFile(file,"utf8"),log);
});
