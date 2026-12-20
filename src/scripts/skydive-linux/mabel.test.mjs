import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {readFile,stat} from "node:fs/promises";
import {spokenWords} from "./mabel-words.mjs";
import {createConnection,createServer} from "node:net";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setImmediate as turn} from "node:timers/promises";
import {enabled,caption,spans,apply,open} from "./mabel.cjs";
import {queue,reportWriter,delivery,serveSpeech} from "./mabel-host.mjs";
import {launchPlan,showMabelButton} from "./native-launch.mjs";
import {mkdir,writeFile} from "node:fs/promises";

const reply="<fast>I can open Blender</fast> <expressive>for ya.</expressive> Screen only.";
const fast={mode:"fast",text:"I can open Blender"}, ending={mode:"expressive",text:"for ya."};
const text="I can open Blender for ya. Screen only.";
const signal=()=>new AbortController();
const quiet=()=>{};

test("the same host rotates greetings across visits and yields immediately to a live call", {timeout:5000},async t=>{
  const folder=await mkdtemp(join(tmpdir(),"visits-"));
  const voice={folder,greetings:[["One","first"],["Two","second"]]};
  const played=[],started=Promise.withResolvers(),connected=Promise.withResolvers();
  const host=await serveSpeech({voice,root:folder,log:quiet,report:quiet,
    connect:()=>{connected.resolve();return {}},
    output:async ([clip],signal)=>{
      played.push(clip);
      if(played.length===3){
        started.resolve(signal);
        await once(signal,"abort");
      }
    }});
  t.after(async()=>{await host.close();await rm(folder,{recursive:true,force:true})});
  const visit=async()=>{
    const client=createConnection(host.path);
    const done=once(client,"close");
    client.resume();
    client.write("greet\n");
    await done;
  };
  await visit();
  await visit();
  assert.equal(played.length,2);
  assert.notEqual(played[0],played[1]);
  const greeting=visit();
  const signal=await started.promise;
  const session=createConnection(host.path);
  session.write(JSON.stringify({start:true,job:1})+"\n");
  await connected.promise;
  assert(signal.aborted);
  await greeting;
  await visit();
  assert.equal(played.length,3,"no greeting during an active call");
  const closed=once(session,"close");
  session.end();
  await closed;
  await visit();
  assert.equal(played.length,4,"the next visit after Stop is eligible");
});

test("Mabel is opt-in for a supervised preview or development canary",()=>{
  const env={CONDUX_SKYDIVE_CHANNEL:"canary",CONDUX_SKYDIVE_MABEL:"/run/example/mabel-abc123/speech",
    XDG_RUNTIME_DIR:"/run/example",DISPLAY:":1",DBUS_SESSION_BUS_ADDRESS:"private"};
  assert(enabled(env));
  assert(enabled({...env,CONDUX_SKYDIVE_CHANNEL:"preview"}));
  for(const channel of ["check","stable",undefined])assert(!enabled({...env,CONDUX_SKYDIVE_CHANNEL:channel}));
  assert(!enabled({...env,CONDUX_SKYDIVE_MABEL:"1"}));
  assert.equal(launchPlan("/package","/home/test","nonce",env).env.CONDUX_SKYDIVE_MABEL,undefined);
});
test("Only wrapped spans speak. Partial markup is hidden while the reply streams",()=>{
  assert.deepEqual(spans(reply),[fast,ending]);
  for(let i=0;i<=reply.length;i++)assert(text.startsWith(caption(reply.slice(0,i),true)));
  assert.equal(caption(reply),text);
  assert.equal(caption("2 < 3"),"2 < 3");
  for(const word of ["plain","<fast></fast>","<fast>one</expressive>","<fast>ok</fast><fast>oops",
    "<fast><expressive>oops</expressive></fast>","<fast><b>oops</b></fast>","<fast>"+"x".repeat(400)+"</fast>",
    "<fast>text</fast>".repeat(13),"a\n<fast>line</fast>"])assert.deepEqual(spans(word),[]);
});
test("Only a displayed final label can reach speech. Commands are passed through verbatim",async()=>{
  const owner=signal(), events=[];
  const label={type:"computer.label",text:reply,at:[1,2]};
  const submit=async command=>{events.push(command);return "displayed"};
  const speak=value=>events.push(value);
  await apply(label,submit,speak,owner.signal);
  assert.deepEqual(events,[{...label,text},reply]);
  const typed={...label,type:"computer.text"};
  await apply(typed,submit,speak,owner.signal);
  assert.equal(events[2],typed);
  await apply(label,async()=>"failed",speak,owner.signal);
  await apply(label,async()=>{owner.abort();return "displayed"},speak,owner.signal);
  assert.equal(events.length,3);
});
test("The private per-call stream distinguishes final captions from spoken parts and closes on grant loss",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"mabel-")), socket=join(dir,"speech");
  const server=createServer();
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true})});
  server.listen(socket);await once(server,"listening");
  const owner=signal(), ready=once(server,"connection");
  const say=open(owner.signal,quiet,socket);
  const [peer]=await ready;
  const input=createInterface({input:peer})[Symbol.asyncIterator]();
  say("Screen only");say(reply);
  assert.deepEqual(JSON.parse((await input.next()).value),{start:true,job:0});
  assert.deepEqual(JSON.parse((await input.next()).value),{label:"Screen only",parts:[]});
  assert.deepEqual(JSON.parse((await input.next()).value),{label:reply,parts:[fast,ending]});
  const close=once(peer,"end");owner.abort();say(reply);await close;
});
test("Both engines start early, but playback waits in order and uses saved phrases first",async()=>{
  const slow=Promise.withResolvers(), calls=[], playback=[];
  const synth={fast:async t=>{calls.push(t);return "plain"},expressive:t=>{calls.push(t);return slow.promise}};
  const speak=queue({clips:new Map([["for ya","cached"]])},synth,signal().signal,quiet,
    async parts=>{for(const item of parts)playback.push(await item)});
  const a=speak([fast,{...ending,text:"Darlin'."}]), b=speak([ending]);
  await turn();
  assert.deepEqual(calls,[fast.text,"Darlin'."]);
  assert.deepEqual(playback,["plain"]);
  slow.resolve("drawl");await Promise.all([a,b]);
  assert.deepEqual(playback,["plain","drawl","cached"]);
});
test("A late engine result after Stop cannot start playback",async()=>{
  const waiting=Promise.withResolvers(),owner=signal();
  const speak=queue({clips:new Map()},{fast:()=>waiting.promise},owner.signal,quiet,assert.fail);
  const job=speak([fast]);owner.abort();waiting.resolve("late");await job;
});

test("memory and arithmetic expand only on the speech path",async()=>{
  for(const [input,expected] of [
    ["3.48 GiB","three point four eight gibibytes"], ["512 MB","five hundred and twelve megabytes"],
    ["1MB","one megabyte"],["1.00 GiB","one point zero zero gibibyte"],
    ["1,024 MiB","one thousand and twenty-four mebibytes"],
    ["−69.8 MiB/s","minus sixty-nine point eight mebibytes per second"],
    ["80%","eighty percent"],["1 GB, 8 Mb","one gigabyte, eight megabits"],
    ["420 × 69 = 28,980","four hundred and twenty times sixty-nine equals twenty-eight thousand nine hundred and eighty"],
    ["GiB and MB","gibibytes and megabytes"],["RAM","RAM"],
  ])assert.equal(spokenWords(input),expected);
  assert.equal(spokenWords("3.48 GiB","fast"),"three point four, eight gibibytes");
  assert.equal(spokenWords("3.48 GiB","expressive"),"three point four eight gibibytes");
  const spoken=[],visible=[],logs=[];
  const play=queue({clips:new Map()}, {fast:async t=>{spoken.push(t);return t}},signal().signal,quiet,async()=>{});
  let pending;
  await apply({type:"computer.label",text:"<fast>512 MB</fast> 2.5 GiB"},async c=>{
    visible.push(c.text);return "displayed";
  },text=>{pending=play(spans(text),r=>logs.push(r))},signal().signal);
  await pending;
  assert.deepEqual(visible,["512 MB 2.5 GiB"]);
  assert.deepEqual(spoken,["five hundred and twelve megabytes"]);
  assert.equal(logs[0].parts[0].text,spoken[0]);
});
test("cached Southern words at either edge can play alongside fresh speech",()=>{
  const clips=new Map([["well now",true],["for ya",true]]);
  assert.deepEqual(delivery([{text:"Well now. I can save 10 MB for ya.",mode:"fast"}],clips).map(p=>[p.text,p.cached]),
    [["Well now.",true],["I can save ten megabytes",false],["for ya.",true]]);
});
test("Mabel transcript rotates independently and records spoken details locally",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"mabel-log-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const report=reportWriter(dir,"build",assert.fail,1);
  report({event:"reply",text:reply});report({event:"playback-start",ms:90});
  const file=join(dir,"mabel-replies.jsonl");
  assert.equal(JSON.parse(await readFile(file+".previous")).text,reply);
  assert.equal(JSON.parse(await readFile(file)).ms,90);
  assert.equal((await stat(file)).mode&0o777,0o600);
});
test("service unavailable is reported only to the active owner",async()=>{
  const trace=(await import("./native-trace.cjs")).default, owner=signal();
  let notified=0;
  trace.onUnavailable(()=>{notified++},owner.signal);
  const packet=Buffer.from(JSON.stringify({type:"error",error:{type:"service_unavailable_error",code:"internal_error"}}));
  trace.channel("out",packet);assert.equal(notified,0);
  trace.channel("in",packet);assert.equal(notified,1);
  owner.abort();trace.channel("in",packet);assert.equal(notified,1);
});

test("Mabel footer requires a per-user Boolean opt-in and respects the XDG config directory",async t=>{
  const home=await mkdtemp(join(tmpdir(),"footer-"));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const session={HOME:home,CONDUX_MABEL_BUTTON:"1"};
  assert.equal(await showMabelButton(session),false);
  const folder=join(home,".config","slopdive"), path=join(folder,"config.json");
  await mkdir(folder,{recursive:true});
  for(const value of ["","bad json","null","{}",'{"showMabelButton":false}','{"showMabelButton":"true"}']){
    await writeFile(path,value);
    assert.equal(await showMabelButton(session),false);
  }
  await writeFile(path,JSON.stringify({showMabelButton:true}));
  assert.equal(await showMabelButton(session),true);
  assert.equal(await showMabelButton({...session,XDG_CONFIG_HOME:join(home,"other")}),false);
  assert.equal(await showMabelButton({...session,XDG_CONFIG_HOME:join(home,".config")}),true);
});

test("setup-voice enables only the local profile and respects an explicit opt-out",async t=>{
  const home=await mkdtemp(join(tmpdir(),"voice-install-"));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const session={HOME:home,DISPLAY:":1",XDG_RUNTIME_DIR:"/run/example",DBUS_SESSION_BUS_ADDRESS:"test"};
  const root=join(home,".slopdive-preview"), profile=join(root,"profile");
  const plan=opts=>launchPlan("/app",profile,"test",session,opts);
  assert(!plan().buttonRequested);
  await mkdir(join(root,"mabel"),{recursive:true});
  await writeFile(join(root,"mabel/.slopdive-voice-v1"),"");
  assert(await showMabelButton(session));
  assert(plan().buttonRequested);
  assert(!plan({offline:true}).buttonRequested);
  assert(!plan({preview:true}).buttonRequested);
  assert(!launchPlan("/app",join(home,"other/profile"),"test",session).buttonRequested);
  const dir=join(home,".config/slopdive");
  await mkdir(dir,{recursive:true});
  for(const s of ['{"showMabelButton":false}','{"showMabelButton":"false"}','bad','null']){
    await writeFile(join(dir,"config.json"),s);
    assert(!plan().buttonRequested);
  }
  await writeFile(join(dir,"config.json"),'{"debugLogging":true}');
  assert(plan().buttonRequested);
  assert.equal(plan().env.CONDUX_SKYDIVE_DEBUG,"1");
});
