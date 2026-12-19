import {test} from "node:test";
import assert from "node:assert/strict";
import {syncBuiltinESMExports} from "node:module";
import {EventEmitter} from "node:events";
import {Duplex,PassThrough} from "node:stream";
import childProcess from "node:child_process";
import trace from "../native-trace.cjs";

// Model the two private child pipes only. Nothing touches the desktop or the network.
async function fixture(t,debug=true) {
  const old=process.env.CONDUX_SKYDIVE_DEBUG;
  const release=process.env.CONDUX_SKYDIVE_RELEASE;
  if(debug)process.env.CONDUX_SKYDIVE_DEBUG="1";
  else {
    delete process.env.CONDUX_SKYDIVE_DEBUG;
    process.env.CONDUX_SKYDIVE_RELEASE="test";
  }
  const child=new EventEmitter(), input=new PassThrough(), replies=new PassThrough();
  const lines=[],ops=[],frames=[];
  child.stdio=[null,null,null,Duplex.from({readable:replies,writable:input}),new PassThrough()];
  const reply=(kind,detail={})=>replies.write(JSON.stringify({kind,...detail})+"\n");
  input.on("data",chunk=>{
    const {op,data}=JSON.parse(chunk);
    if(op==="send")frames.push(JSON.parse(Buffer.from(data,"base64").toString()).type);
    ops.push(op);
    if(op==="display-start")reply(op,{started:true});
    if(op==="stream-stop")reply(op);
    if(op==="trial-image") {
      reply(op,{accepted:true,generation:1});
      reply("captured",{ms:25,generation:1});
    }
    if(op==="gather-local"){reply("local");reply("transport");}
    if(op==="answer")reply("applied");
    if(op==="stream-start")reply("stream-start",{started:true});
    if(op==="stop"){
      reply("stopped");
      setImmediate(()=>child.emit("close",0));
    }
  });
  const stub=t.mock.method(childProcess,"spawn",(_command,_args,options)=>{
    assert.equal(options.env.CONDUX_SKYDIVE_DEBUG,debug?"1":undefined);
    return child;
  });
  syncBuiltinESMExports();
  t.after(()=>{
    if(release===undefined)delete process.env.CONDUX_SKYDIVE_RELEASE;
    else process.env.CONDUX_SKYDIVE_RELEASE=release;
    stub.mock.restore();
    syncBuiltinESMExports();
    if(old===undefined)delete process.env.CONDUX_SKYDIVE_DEBUG;
    else process.env.CONDUX_SKYDIVE_DEBUG=old;
  });
  t.mock.method(trace,"trace",(stage,detail)=>lines.push(trace.event(stage,detail)));
  const {NativePeer}=await import("./native-peer.mjs?case="+encodeURIComponent(t.name));
  const peer=new NativePeer(new AbortController().signal);
  return {peer,reply,lines,child,ops,frames};
}

test("text display admits timed video and refuses PCM and microphone activation",async t=>{
  const {peer,ops}=await fixture(t);
  await peer.gatherLoopback({transportReady(){},transportFailed(){}});
  await peer.applyDescription({type:"answer",sdp:"fixture"});
  assert(await peer.startTextDisplay());
  assert(!await peer.startMicrophone());
  assert(!await peer.writeMicrophone(new Uint8Array(960)));
  let stamp;
  assert(await peer.presentCalculatorFrame(new Uint8Array(345600),ms=>{stamp=ms},1n));
  assert.equal(stamp,25);
  await peer.stopMicrophone();
  await peer.close();
  assert.deepEqual(ops,["gather-local","answer","display-start","trial-image","stream-stop","stop"]);
});

test("missing audio ack identifies the local deadline",async t=>{
  const {peer,lines}=await fixture(t);
  await peer.gatherLoopback({transportReady(){},transportFailed(){}});
  await peer.applyDescription({type:"answer",sdp:"fixture"});
  assert(await peer.startMicrophone());
  await assert.rejects(peer.writeMicrophone(new Uint8Array(960)),/attachment failed/);
  await assert.rejects(peer.close(),/attachment failed/);
  const fail=lines.find(e=>e.stage==="peer-failed");
  assert.equal(fail.reason,"pcm-ack-timeout");
  assert(fail.ms>=290);
});

test("child error survives subsequent exit without forwarding private payloads",async t=>{
  const {peer,reply,child,lines}=await fixture(t);
  reply("peer-fault",{reason:"gstreamer-error",component:"x264enc",code:3,message:"SENSITIVE"});
  await new Promise(resolve=>setImmediate(resolve));
  child.emit("close",1);
  await assert.rejects(peer.close(),/attachment failed/);
  assert.deepEqual(lines.find(e=>e.stage==="peer-failed"),
    {stage:"peer-failed",reason:"gstreamer-error",component:"x264enc",code:3});
  assert(!JSON.stringify(lines).includes("SENSITIVE"));
});

test("application writes serialize telemetry, desktop results and typing, rechecking the grant before each write",async t=>{
  const {peer,reply,ops,frames}=await fixture(t);
  // Unnumbered sent replies release one writer at a time.
  const first=peer.send('{"type":"telemetry.report"}');
  const second=peer.send('{"type":"computer.command.results"}');
  let valid=true;
  const third=peer.send('{"type":"retired"}',()=>valid);
  const fourth=peer.send('{"type":"input.text.append"}');
  const retired=assert.rejects(third,/Retired/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(ops,["send"]);valid=false;
  reply("sent");await first;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(ops,["send","send"]);
  reply("sent");await second;await retired;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(ops,["send","send","send"]);
  reply("sent");await fourth;await peer.close();
  assert.deepEqual(frames,["telemetry.report","computer.command.results","input.text.append"]);
});

test("the release marker alone never enables worker diagnostics",async t=>{
  const {peer}=await fixture(t,false);
  await peer.close();
});
