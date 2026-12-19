import {test} from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {WindowPreflight} from "./launch-preflight.cjs";
import {installGate} from "./browser-microphone.cjs";
import {LinuxCompanion} from "./local-companion.mts";
import {WindowDesktop} from "./window-desktop.mts";
import {desktopApplicationPlan} from "./connection/session.mts";
import {nativeChannel} from "./connection/admission.mts";

const tick=()=>new Promise(resolve=>setImmediate(resolve));

test("one visible, trusted launcher click is consumed once before the chooser takes focus",async()=>{
  class Button {
    slot="voice-launch"; dataset={skydiveLauncher:"true"}; isConnected=true;
    getAttribute(){return "Open Skydive"}
    getBoundingClientRect(){return {x:5,y:5,right:37,bottom:37,width:32,height:32}}
    matches(){return true}
  }
  const target=new Button(),listeners=new Map();
  let now=1,focused=true;
  const userActivation={isActive:true};
  const events={addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
  const world={window:events,document:{...events,activeElement:target,hasFocus:()=>focused,
    visibilityState:"visible",querySelectorAll:()=>[target],elementFromPoint:()=>target},
    navigator:{userActivation},HTMLButtonElement:Button,innerWidth:800,innerHeight:600,
    performance:{now:()=>now},getComputedStyle:()=>({opacity:"1",visibility:"visible"})};
  await runInNewContext("("+installGate.toString()+")(()=>true,'test')",world);
  const gate=world.__privateMicGate;
  const click=(isTrusted=true)=>listeners.get("click")({isTrusted,button:0,target});
  click(false);
  assert(!gate.reserve("synthetic"));
  click();
  assert(gate.reserve("current"));
  assert(!gate.reserve("duplicate"));
  focused=false;
  listeners.get("blur")();
  now+=9000;
  userActivation.isActive=false;
  focused=true;
  assert(!gate.resume("another"));
  assert(gate.resume("current"));
  assert(!gate.resume("current"));
  userActivation.isActive=true;
  click();
  assert(gate.reserve("cancelled"));
  gate.revoke("cancelled");
  assert(!gate.resume("cancelled"));
  gate.dispose();
  assert.equal(listeners.size,0);
});

// No real account, network, microphone or portal. Exercise the production
// owner, consent state machine and per-step revalidation with local doubles.
function harness(t,native) {
  const calls=[],audit=[],login=new AbortController(),lost=new AbortController();
  const principal={accountId:"local-test",userId:"local-test-user",expiresAtMs:Date.now()+60000};
  const noop=()=>()=>{};
  const state={allowed:true,gesture:true,focus:true,wait:async()=>true};
  const config={getContext:()=>({user:{userID:principal.userId,customIDs:{account_id:principal.accountId}},values:{}}),
    checkGate:()=>state.allowed};
  const portal={lost:lost.signal,blocker:null,discover:async()=>({blocker:null,consent:"not-requested"})};
  const companion=new LinuxCompanion(portal);
  let binding,grant,step,actions;
  const desktop=new WindowDesktop(()=>true,()=>binding,undefined,()=>state.focus,
    native?{available:false,request:assert.fail}:undefined,native?.open);
  if (!native) {
  // Replace only the I/O side of the window abstraction.
  desktop.voiceState=()=>step;
  desktop.createDesktop=()=>({
    settingsReady:()=>true,
    initialize:async(signal,controls)=>{step="available";actions=controls},
    prepare:async()=>({
      controller:{open:async()=>{},interruptOutput(){},stopCompanion:async()=>{},shutdown:async()=>{}},
      listen:async accept=>{
        state.failPeer=()=>accept({kind:"failed"});
        await accept({kind:"transport-ready"});
        await accept({kind:"app-ready"});
      },
    }),
    shutdown:async()=>{step=undefined},
  });
  Object.defineProperty(desktop,"active",{get:()=>!!grant&&!grant.signal.aborted&&!!step});
  desktop.canUseMicrophone=()=>true;
  desktop.connectForMicrophone=async(signal,current)=>{
    calls.push("connection");
    await state.connection?.();
    if(!current()||signal.aborted)return false;
    await actions.connect();
    if(!await actions.waitForApplication())return false;
    step="mic-ready";
    return true;
  };
  desktop.startMicrophone=async(signal,current,intent)=>{
    if(signal.aborted||!current()||intent?.aborted||!intent)return false;
    state.disconnect=()=>{grant?.abort();guard.invalidate()};
    calls.push("microphone");
    step="listening";
    return true;
  };
  desktop.startText=async(signal,current)=>{
    if(signal.aborted || !current()) return false;
    calls.push("text-connect");
    await state.connection?.();
    if(signal.aborted || !current())return false;
    await actions.connect();
    if(!await actions.waitForApplication() || !current())return false;
    step="text";
    return true;
  };
  desktop.submit=async(signal,draft)=>{
    if(signal.aborted || step!=="text")return "unavailable";
    calls.push("sent "+draft);
    return "handed-off";
  };
  }
  const services={
    connection:{beforeAccountPublication:noop,registerInternalConnectionStateHandler:noop,
      getConfirmedLoginSignal:()=>login.signal,getCachedAuthenticatedPrincipal:()=>principal,
      getAuthMethod:()=>"chatgpt",getConnectionState:()=>"connected",getPendingAccountChange:()=>null},
    onIdentity:noop,policy:{canUseWebRtc:()=>true},network:{onDidChange:noop,isUnrestricted:()=>true},
    evaluations:{onDidChange:noop,getClient:()=>config,getClientForPrincipal:()=>config,getReadyClient:()=>config},
    owns:()=>true,portal,companion,desktop,voiceDesktop:true,dependency:()=>"available",
    audit:e=>audit.push(e),fieldFocused:()=>state.focus,confirmGesture:()=>false,
    reserveLaunch:()=>{calls.push("gesture");return state.gesture},
    confirmTextGesture:()=>{calls.push("text-gesture");return state.gesture},
    authorizeUsage:owner=>state.usage?state.usage(owner):()=>{},
    waitForFocus:()=>state.focus,waitForLaunch:()=>companion.readyForLaunch(),
    openManaged:(owner,login,client)=>desktop.openManaged(companion,owner,login,client),
    bindFresh:(login,who,evaluator,lifetime)=>{
      const client={channel:{...nativeChannel,...desktopApplicationPlan.media},startupMs:5000,
        revoked:lifetime,exchange:native?.exchange??assert.fail};
      lifetime.addEventListener("abort",()=>{
        binding=undefined;grant?.abort();grant=undefined;
        state.onDetach?.();
      },{once:true});
      return binding={login,client,onboardingComplete:()=>!!grant&&!grant.signal.aborted,
        desktopGrant:()=>grant?.signal,permissionState:()=>grant?"selected":"idle",
        requestScreenPermission:owner=>{
          calls.push("portal");
          return {shown:Promise.resolve(true),finished:(async()=>{
            const ok=await state.wait();
            if(!ok||owner.aborted)return {status:"cancelled"};
            grant=new AbortController();
            return {status:"selected"};
          })()};
        }};
    },
  };
  const guard=new WindowPreflight(services);
  t.after(async()=>{guard.dispose();await companion.shutdown()});
  return {guard,calls,state,login,audit,companion,services};
}

test("native access notices can recheck but cannot issue a launch or carry a gesture",async t=>{
  const {guard,calls,state,services,audit}=harness(t);
  services.nativeDesktop=true;
  state.allowed=false;
  const blocked=async notice=>{
    const result=await guard.availability();
    assert.deepEqual(result,{visible:false,status:"unavailable",notice});
    assert.equal(guard.view(true),null);
    assert.deepEqual(calls,[]);
  };
  await blocked("account");
  await blocked("account");
  assert.deepEqual(audit.map(e=>e.gateReads),[1,1]);
  services.policy.canUseWebRtc=()=>false;
  await blocked("policy");
  assert.equal(audit.at(-1).gateReads,0);
  services.policy.canUseWebRtc=()=>true;
  const get=services.evaluations.getClient;
  services.evaluations.getClient=()=>null;
  await blocked("checking");
  services.evaluations.getClient=get;
  state.allowed=true;
  services.portal.blocker="missing-portal";
  await blocked("desktop");
  services.portal.blocker=null;
  const available=await guard.availability();
  assert.equal(available.visible,true);
  assert.equal(typeof available.revision,"string");
  assert.deepEqual(calls,[]);
  state.allowed=false;
  await blocked("account");
  assert.equal((await guard.checkLaunch(available.revision)).status,"stale");
  assert.deepEqual(calls,[]);
});

test("typed desktop reuses the approved display, never opens audio, and requires deliberate sends",async t=>{
  const {guard,calls,state,audit}=harness(t);
  assert(!await guard.sendText("   "));
  assert(!await guard.sendText("too early"));
  assert.deepEqual(calls,[]);
  state.gesture=false;
  assert(!await guard.startText());
  assert.deepEqual(calls.splice(0),["text-gesture"]);
  state.gesture=true;
  assert(await guard.startText(),JSON.stringify(audit));
  assert.deepEqual(calls.splice(0),["text-gesture","portal","text-connect"]);
  assert.equal(guard.view().voice,"text");
  assert(!await guard.startText());
  assert(!await guard.startVoice());
  assert(await guard.sendText("first"),JSON.stringify(audit));
  assert.deepEqual(calls.splice(0),["text-gesture","sent first"]);
  state.gesture=false;
  assert(!await guard.sendText("ignored"));
  state.gesture=true;
  assert(await guard.sendText("second"));
  assert.deepEqual(calls.splice(0),["text-gesture","text-gesture","sent second"]);
  await guard.stop();
  assert(!await guard.sendText("after stop"));
  assert(await guard.startVoice());
  assert(!await guard.startText());
  assert(!await guard.sendText("during voice"));
  assert.deepEqual(calls,["gesture","portal","connection","microphone"]);
  await guard.stop();
});

test("typed launch respects usage denial before desktop access",async t=>{
  const {guard,calls,state}=harness(t);
  state.usage=()=>undefined;
  assert(!await guard.startText());
  assert(!await guard.sendText("blocked"));
  assert.deepEqual(calls,["text-gesture"]);
});

test("a declined display releases the setup without clearing the editor, external changes still revoke",async t=>{
  const {guard,calls,state}=harness(t);
  const epoch=await guard.watch(-1);
  state.onDetach=()=>guard.bindingChanged();
  state.wait=async()=>false;
  assert(!await guard.startText());
  assert.equal(await guard.watch(-1),epoch);
  assert(!await guard.sendText("not ready"));
  assert.deepEqual(calls,["text-gesture","portal"]);
  state.wait=async()=>true;
  assert(await guard.startText());
  assert.deepEqual(calls.slice(2),["text-gesture","portal","text-connect"]);
  guard.bindingChanged();
  assert.notEqual(await guard.watch(-1),epoch);
  assert(!await guard.sendText("stale"));
});

test("typed setup never queues an early send, and Stop supersedes late readiness",async t=>{
  const {guard,calls,state}=harness(t);
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  state.connection=()=>{entered.resolve();return release.promise;};
  const start=guard.startText();
  await entered.promise;
  assert(!await guard.sendText("before frame"));
  assert(!await guard.startText());
  await guard.stop();
  release.resolve();
  assert(!await start);
  assert(!await guard.sendText("late"));
  assert.deepEqual(calls,["text-gesture","portal","text-connect"]);
});

test("typed preparation starts usage monitoring once and sending revalidates eligibility",async t=>{
  const {guard,calls,state}=harness(t);
  state.usage=()=>{calls.push("usage");return ()=>calls.push("monitor");};
  assert(await guard.startText());
  assert.deepEqual(calls,["text-gesture","usage","portal","text-connect","monitor"]);
  state.allowed=false;
  assert(!await guard.sendText("blocked"));
  assert.deepEqual(calls.slice(5),["text-gesture"]);
});

test("usage denial precedes display and mic, an accepted call starts monitoring only after capture",async t=>{
  const {guard,calls,state}=harness(t);
  state.usage=()=>{calls.push("usage");};
  assert.equal(await guard.startVoice(),false);
  assert.deepEqual(calls.splice(0),["gesture","usage"]);
  state.usage=()=>{calls.push("usage");return ()=>calls.push("monitor");};
  assert(await guard.startVoice());
  assert.deepEqual(calls,["gesture","usage","portal","connection","microphone","monitor"]);
  await guard.stop();
});

test("one launch reaches the mic with an approved display, then Stop and a fresh click repeat",async t=>{
  const {guard,calls,audit}=harness(t);
  for(let i=0;i<2;i++){
    assert(await guard.startVoice(),JSON.stringify(audit));
    assert.deepEqual(calls.splice(0),["gesture","portal","connection","microphone"]);
    await guard.stop();
    await tick();
  }
});
test("a terminal peer event and released portal allow a fresh click without reloading",async t=>{
  const {guard,calls,state}=harness(t);
  assert(await guard.startVoice());
  await state.failPeer();
  state.disconnect();
  await tick();
  assert(await guard.startVoice());
  assert.deepEqual(calls,["gesture","portal","connection","microphone","gesture","portal","connection","microphone"]);
});
test("denial and policy changes cannot open the mic",async t=>{
  for(const reason of ["gesture","policy","display","focus","account"]){
    const {guard,calls,state,login}=harness(t);
    if(reason==="gesture")state.gesture=false;
    if(reason==="policy")state.allowed=false;
    if(reason==="display")state.wait=async()=>false;
    if(reason==="focus")state.focus=false;
    if(reason==="account")state.wait=async()=>{login.abort();return true};
    assert.equal(await guard.startVoice(),false,reason);
    assert(!calls.includes("microphone"),reason);
    if(reason==="gesture"||reason==="policy")assert(!calls.includes("portal"));
  }
});
test("double click cannot allocate a second session, Stop retires a delayed grant",async t=>{
  const {guard,calls,state}=harness(t);
  const permission=Promise.withResolvers(),prompt=Promise.withResolvers();
  state.wait=()=>{prompt.resolve();return permission.promise};
  const attempt=guard.startVoice();
  await prompt.promise;
  assert(!await guard.startVoice());
  await guard.stop();
  permission.resolve(true);
  assert(!await attempt);
  assert.deepEqual(calls,["gesture","portal"]);
});
test("policy changes during connection are checked again before mic capture",async t=>{
  const {guard,calls,state}=harness(t);
  state.connection=async()=>{state.allowed=false};
  assert(!await guard.startVoice());
  assert.deepEqual(calls,["gesture","portal","connection"]);
});

// Preserve the full native path from preflight to channel receipts. Replace
// only OS capture, the private media pipes and the signed-in exchange.
test("text desktop sends after the first real-sized frame and handles receipts, actions and Stop",{timeout:8000},async t=>{
  const {syncBuiltinESMExports}=await import("node:module");
  const childProcess=(await import("node:child_process")).default;
  const {EventEmitter}=await import("node:events");
  const {Duplex,PassThrough}=await import("node:stream");
  const {encodeInput,prepareDesktopStartup}=await import("./connection/outgoing.mts");
  const child=new EventEmitter(),input=new PassThrough(),replies=new PassThrough();
  const ops=[],received=[],results=[],applied=[],events=[];
  let frame=0;
  child.stdio=[null,null,null,Duplex.from({readable:replies,writable:input}),new PassThrough()];
  child.stdio[4].on("data",()=>assert.fail("unexpected audio"));
  const reply=(kind,detail={})=>replies.write(JSON.stringify({kind,...detail})+"\n");
  const message=payload=>reply("message",{data:Buffer.from(JSON.stringify(payload)).toString("base64")});
  const expected={id:"local-fixture"};
  input.on("data",chunk=>{
    const {op,data}=JSON.parse(chunk);
    ops.push(op);
    switch(op) {
      case "prepare": {
        const {width,height}=prepareDesktopStartup().context;
        reply("prepared",{width,height,audio:1,video:1,media:["audio","video","application"]});
        break;
      }
      case "gather": reply("local");reply("gathered");break;
      case "offer": reply("description",{sdp:"local-offer"});break;
      case "answer":
        reply("applied");reply("transport");
        message({type:"session.created",session:expected});break;
      case "display-start":reply(op,{started:true});break;
      case "trial-image":
        reply(op,{accepted:true,generation:++frame});reply("captured",{ms:frame,generation:frame});break;
      case "send": {
        const body=JSON.parse(Buffer.from(data,"base64"));
        reply("sent");
        if(body.type==="computer.command.results"){
          results.push(body);
          break;
        }
        assert.equal(body.type,"input.text.append");
        received.push(body);
        message({type:"input.accepted",client_event_id:body.event_id,delivery:"inference_transport"});
        message({type:"computer.commands",batch_seq:received.length,updates:[
          {op:"ready",command_id:"move-"+received.length,input_video_capture_ntp_ms:frame,
            command:{type:"computer.move",at:[31,27]}},
          {op:"ready",command_id:"reply-"+received.length,command:{type:"computer.label",at:[20,20],text:"Ready"}}]});
        break;
      }
      case "stream-stop": reply(op);break;
      case "application-close": reply("close-sent");message({type:"session.closed",reason:"client_closed"});break;
      case "stop":reply("stopped");setImmediate(()=>child.emit("close",0));break;
      default: assert.fail("unexpected operation "+op);
    }
  });
  const mock=t.mock.method(childProcess,"spawn",()=>child);
  syncBuiltinESMExports();
  t.after(()=>{mock.mock.restore();syncBuiltinESMExports();});
  const native={
    open(signal) {
      return {kind:"guest",nativeDesktop:true,signal,trace:stage=>events.push(stage),
        read:async (level,typed)=>{
          assert.equal(level,0);assert.equal(typed,true);
          return {pixels:new Uint8Array(345600),capturedNs:process.hrtime.bigint()};
        },
        apply:async command=>{applied.push(command.type);return command.type==="computer.label"?"displayed":"submitted";},
        close:async()=>events.push("display-closed")};
    },
    exchange:async()=>({remote:{type:"answer",sdp:"local-answer"},emptyDesktop:true,expected,close:async()=>{},
      submit:async (draft,reserve,scope,send)=>{
        const item=encodeInput(draft,scope);
        reserve(item.receipt);
        await send(item.frame);
      }})
  };
  const {guard,audit}=harness(t,native);
  assert(await guard.startText(),JSON.stringify({ops,events,audit:audit.slice(-3)}));
  assert.equal(guard.view().voice,"text");
  assert(ops.includes("trial-image"));
  assert(!ops.includes("send"));
  assert.deepEqual(received,[]);
  for (const draft of ["Open Calculator","Multiply 420 by 69"]) {
    assert(await guard.sendText(draft),JSON.stringify({ops,events,audit:audit.slice(-3)}));
    await tick();
    assert.equal(received.at(-1).type,"input.text.append");
    assert.equal(received.at(-1).source,"typed");
    assert.equal(received.at(-1).text,draft);
    assert.equal(results.length,2*received.length);
    const ids=["move-"+received.length,"reply-"+received.length];
    for(const [i,packet] of results.slice(-2).entries()){
      assert.equal(packet.results.length,1);
      const [result]=packet.results;
      assert.equal(result.command_id,ids[i]);
      assert.equal(result.status,"succeeded");
      assert(result.timestamp>0 && result.timestamp<=Number(process.hrtime.bigint())/1e9);
      assert.deepEqual(Object.keys(result).sort(),["command_id","status","timestamp"]);
    }
    assert.equal(guard.view().voice,"text");
  }
  assert(ops.indexOf("trial-image")<ops.indexOf("send"));
  assert.deepEqual(applied,["computer.move","computer.label","computer.move","computer.label"]);
  assert.equal(events.filter(stage=>stage==="result-sent").length,4);
  assert.equal(new Set([...results,...received].map(x=>x.event_id)).size,6);
  await guard.stop();
  assert(ops.includes("application-close") && ops.includes("stop"),JSON.stringify(ops));
  assert(events.includes("display-closed"));
});
