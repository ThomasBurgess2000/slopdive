// This optional canary launcher owns the engines and speaker. Electron gets
// only a private local pipe for speech. Neither engine sees the desktop,
// account, microphone, session transport or user profile.
import {spawn} from "node:child_process";
import {PassThrough} from "node:stream";
import {constants as flags,openSync,closeSync,fstatSync,renameSync,writeFileSync} from "node:fs";
import {spokenWords} from "./mabel-words.mjs";
import {createServer} from "node:net";
import {createInterface} from "node:readline";
import {once} from "node:events";
import {dirname,join} from "node:path";
import {mkdtemp,readFile,lstat,rmdir,realpath,access,writeFile} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";

const sampleRate = 24000;
const limit = 30 * sampleRate * 2;
const short = s => s.toLowerCase().replaceAll("’","'").replace(/[.!?,…]+$/u,"").trim();
const baseEnv = {PATH:"/usr/bin:/bin",LANG:"C.UTF-8",OPENBLAS_NUM_THREADS:"1"};

export async function assets(root) {
  const folder = join(root,"mabel");
  const info = await lstat(folder);
  if(!info.isDirectory() || info.uid!==process.getuid() || info.mode&0o077) throw Error("Expected private mabel folder");
  const config = JSON.parse(await readFile(join(folder,"voice.json"),"utf8"));
  if(config.image!==undefined && !/^sha256:[0-9a-f]{64}$/.test(config.image))
    throw Error("Expected pinned offline Qwen image");
  for(const name of ["__init__.py","_ptts.abi3.so"]){
    const bytes=await readFile(join(folder,"lib/ptts",name));
    if(createHash("sha256").update(bytes).digest("hex")!==config.ptts[name])throw Error("Phonon installation changed");
  }
  const qwen = config.image ? await realpath(join(folder,"qwen")) : undefined;
  for (const file of ["reference.wav","reference.txt","voice.safetensors","phonon/model.q8.gguf"])
    await access(join(folder,file));
  await access("/usr/bin/paplay");
  const clips = new Map();
  for(const [key,file] of Object.entries(config.clips)){
    if(!/^[a-z0-9-]+\.pcm$/.test(file))throw Error("Invalid phrasebook file");
    const bytes=await readFile(join(folder,file));
    if(!bytes.length || bytes.length>limit || bytes.length%2)throw Error("Invalid phrasebook audio");
    clips.set(short(key),bytes);
  }
  const greetings=Object.entries(config.clips).filter(([,file])=>file.startsWith("welcome-"))
      .map(([phrase])=>[phrase,clips.get(short(phrase))]);
  return {clips,greetings,folder,qwen,image:config.image};
}

function engine(command,args,env,mode,signal,log) {
  const child=spawn(command,args,{env,stdio:["pipe","pipe","ignore"]});
  let closed=false, waiting, timer;
  function finish(pcm){
    if(!waiting)return;
    clearTimeout(timer);
    const {audio,resolve,done}=waiting;
    waiting=undefined;
    if(audio){
      audio.incomplete=!pcm;
      audio.end();
    }else resolve(pcm);
    done();
  }
  const failed=reason=>{
    if(closed)return;
    closed=true;
    if(!signal.aborted)log("mabel-engine-failed",{type:mode,reason});
    finish(null);
    child.stdin.destroy();
    child.kill("SIGTERM");
  };
  signal.addEventListener("abort",()=>failed("stopped"),{once:true});
  child.on("error",()=>failed("spawn"));
  child.on("exit",()=>failed("exit"));
  child.stdin.on("error",()=>failed("pipe"));
  createInterface({input:child.stdout}).on("line",line=>{
    if(line==="ready"){log("mabel-ready",{type:mode});return}
    if(!waiting||closed)return;
    if(line.startsWith("error ")){
      log("mabel-phrase-failed",{type:mode,reason:line.slice(6)});
      return finish(null);
    }
    if(line==="end")return finish(waiting.audio??null);
    const chunk=line.startsWith("+");
    const pcm=Buffer.from(chunk?line.slice(1):line,"base64");
    waiting.bytes+=pcm.length;
    if(!pcm.length||pcm.length%2||waiting.bytes>limit)return failed("invalid-audio");
    if(!chunk)return finish(pcm);
    if(!waiting.audio){
      waiting.audio=new PassThrough();
      waiting.resolve(waiting.audio);
    }
    waiting.audio.write(pcm);
  });
  // A phrase becomes playable on its first chunk. The worker remains busy
  // through the end marker so later requests can never steal its samples.
  let tail=Promise.resolve();
  return text=>{
    const {promise,resolve}=Promise.withResolvers();
    tail=tail.then(()=>new Promise(done=>{
      if(closed){resolve(null);done();return}
      waiting={resolve,done,bytes:0};
      timer=setTimeout(()=>failed("timeout"),mode==="fast"?15000:90000);
      child.stdin.write(JSON.stringify(text)+"\n");
    }));
    return promise;
  };
}

export function engines(script,voice,signal,log) {
  const {folder,qwen,image}=voice;
  const fast=engine("/usr/bin/python3",["-IBu",script,folder],baseEnv,"fast",signal,log);
  // The distributed pack uses one streaming CPU engine for both kinds of
  // speech. A separately configured local Qwen setup retains both voices.
  if(!qwen || !image)return {fast,expressive:fast};
  const expressive=engine("/usr/bin/docker",["run","--rm","--init","-i","--pull=never",
    "--network=none","--read-only","--cap-drop=ALL","--security-opt=no-new-privileges",
    "--user",process.getuid()+":"+process.getgid(),"--memory","9g","--pids-limit","360",
    "--device","nvidia.com/gpu=all","--shm-size","512m","--tmpfs","/tmp:rw,nosuid,size=384m",
    "-e","HOME=/tmp","-e","HF_HUB_OFFLINE=1","-e","TRANSFORMERS_OFFLINE=1","-e","TOKENIZERS_PARALLELISM=false",
    "-v",script+":/speak.py:ro","-v",qwen+":/models:ro",
    "-v",join(folder,"reference.wav")+":/reference.wav:ro","-v",join(folder,"reference.txt")+":/reference.txt:ro",
    "--entrypoint","python",image,"-Bu","/speak.py","expressive"],{...baseEnv,HOME:process.env.HOME},"expressive",signal,log);
  return {fast,expressive};
}

export async function play(buffers,signal,log) {
  if(signal.aborted)return;
  const proc=spawn("/usr/bin/paplay",["--raw","--format=s16le","--channels=1","--rate=24000",
    "--latency-msec=100","--client-name=Skydive","--stream-name=Mabel"],
    {env:{...baseEnv,XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR,HOME:process.env.HOME,
      PULSE_SERVER:process.env.PULSE_SERVER},stdio:["pipe","ignore","ignore"]});
  const end=()=>proc.kill();
  signal.addEventListener("abort",end,{once:true});
  const done=once(proc,"close").then(([code])=>code===0,()=>false);
  proc.stdin.on("error",end);
  try{
    // Keep one continuous stream across speakers, including a lead-in for
    // a sleeping audio sink. Never cut a cached clip to fit a time slot.
    proc.stdin.write(Buffer.alloc(9600));
    for(const item of buffers){
      const pcm=await item;
      if(signal.aborted || !pcm || proc.stdin.destroyed){end();break}
      for await(const chunk of Buffer.isBuffer(pcm)?[pcm]:pcm){
        if(signal.aborted || proc.stdin.destroyed){end();return}
        if(!proc.stdin.write(chunk))await Promise.race([once(proc.stdin,"drain",{signal}),done]);
      }
      if(pcm.incomplete){end();break}
    }
    proc.stdin.end(Buffer.alloc(4800));
    const ok=await done;
    if(!signal.aborted)log(ok?"mabel-played":"mabel-output-failed");
  }finally{
    signal.removeEventListener("abort",end);
    if(proc.exitCode===null)end();
  }
}

// The public timeline contains counters only. A separate bounded canary
// transcript retains exactly the display labels and how they were spoken.
export function reportWriter(profile,build,log,maximum=2*1024*1024) {
  const path=join(profile,"mabel-replies.jsonl");
  const open=()=>openSync(path,flags.O_CREAT|flags.O_APPEND|flags.O_WRONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK,0o600);
  return row=>{
    let fd;
    try{
      fd=open();
      const info=fstatSync(fd);
      if(!info.isFile()||info.uid!==process.getuid()||info.nlink!==1||info.mode&0o077)throw Error();
      if(info.size>=maximum){
        closeSync(fd);fd=undefined;renameSync(path,path+".previous");
        fd=openSync(path,flags.O_CREAT|flags.O_EXCL|flags.O_WRONLY,0o600);
      }
      writeFileSync(fd,JSON.stringify({time:new Date().toISOString(),build,...row})+"\n");
    }catch{log("mabel-transcript-failed")}
    finally{if(fd!==undefined)closeSync(fd)}
  };
}

export function delivery(parts,clips){
  const planned=[];
  function put(text,mode){
    const key=short(text);
    const cached=clips.has(key);
    planned.push({mode,text:cached?text:spokenWords(text,mode),cached});
  }
  for(const {mode,text} of parts){
    if(clips.has(short(text))){put(text,mode);continue}
    // A familiar lead-in or tail can arrive in a longer single tag.
    // Match whole words at punctuation boundaries, never invent speech.
    let rest=text;
    const prefix=/^(.{1,52}?[!?,.])\s+(.+)$/u.exec(rest);
    if(prefix && clips.has(short(prefix[1]))){
      put(prefix[1],mode);
      rest=prefix[2];
    }
    const suffix=/^(.+?)\s+(for ya|darlin['’])[.!?,…]*$/iu.exec(rest);
    if(suffix && clips.has(short(suffix[2]))){
      put(suffix[1],mode);
      put(rest.slice(suffix[1].length).trim(),mode);
    }else put(rest,mode);
  }
  return planned;
}

// Generate ahead independently on CPU and GPU. Only the player serializes
// the two voices. An exact cached phrase takes priority over either model.
export function queue(voice,models,signal,log,output=play) {
  let pending=0, tail=Promise.resolve();
  return (parts,record=()=>{})=>{
    if(signal.aborted || !Array.isArray(parts) || !parts.length || pending+parts.length>12 ||
       parts.some(p=>!p || !["fast","expressive"].includes(p.mode) || typeof p.text!=="string" ||
          !p.text.trim() || p.text.length>320 || /[<>\0-\x1f]/.test(p.text)))return log("mabel-skipped");
    const plan=delivery(parts,voice.clips);
    record({event:"plan",parts:plan});
    if(plan.some(p=>p.text.length>1200))return log("mabel-skipped");
    pending+=parts.length;
    const start=performance.now(), elapsed=()=>Math.round(performance.now()-start);
    const audio=plan.map(async ({text,mode},index)=>{
      const cached=voice.clips.get(short(text));
      if(cached){log("mabel-cache",{type:mode});return cached}
      const pcm=await models[mode](text);
      if(!signal.aborted){
        const info={type:mode,ok:!!pcm,ms:elapsed()};
        log("mabel-generated",info);
        record({event:"first-buffer",index,...info});
      }
      return pcm;
    });
    tail=tail.then(async()=>{
      if(await audio[0] && !signal.aborted){
        log("mabel-playing",{ms:elapsed()});
        record({event:"playback-start",ms:elapsed()});
        await output(audio,signal,log);
        record({event:signal.aborted?"interrupted":"playback-end",ms:elapsed()});
      }else record({event:signal.aborted?"interrupted":"no-audio",ms:elapsed()});
    }).catch(()=>{if(!signal.aborted)log("mabel-output-failed")}).finally(()=>{pending-=parts.length});
    return tail;
  };
}

export async function supervise(profile,runtime,id,diagnostics,connect=engines,output=play) {
  const log=diagnostics ?? (()=>{});
  const voice=await assets(dirname(profile));
  // A development release may share a shell with another release. Resolve
  // the selected helper from the verified build root in either layout.
  const script=join(dirname(dirname(runtime)),id,"runtime/resources/skydive-linux/mabel-speech.py");
  await access(script);
  const report=diagnostics?reportWriter(profile,id,log):()=>{};
  return serveSpeech({voice,script,connect,output,log,report,root:process.env.XDG_RUNTIME_DIR});
}

export async function serveSpeech({voice,script,connect,output,log,report,root}) {
  const dir=await mkdtemp(join(root,"mabel-"));
  const path=join(dir,"speech");
  const sockets=new Set();
  let active, cancelGreeting;
  const server=createServer(socket=>{
    sockets.add(socket);
    const control=new AbortController(), call=randomUUID();
    let send,job,reply=0,pending=0,speaking=false;
    const close=()=>{
      if(active===socket)active=undefined;
      if(cancelGreeting===close)cancelGreeting=undefined;
      sockets.delete(socket);
      control.abort();
      socket.destroy();
    };
    socket.on("error",close).once("end",close).once("close",close);
    const playing=on=>{
      speaking=on;
      if(!socket.destroyed)socket.write(Buffer.from([on?1:pending?2:0]));
    };
    const present=async (...args)=>{
      playing(true);
      try{await output(...args)}finally{playing(false)}
    };
    async function hello(){
      if(active || cancelGreeting===close || !voice.greetings.length)return close();
      // Each visit owns a new socket. Retire any greeting still draining
      // from the previous visit before handing playback to this one.
      cancelGreeting?.();
      cancelGreeting=close;
      const marker=join(voice.folder,"last-greeting");
      try{
        const last=await readFile(marker,"utf8").catch(()=>"");
        const choices=voice.greetings.filter(([text])=>text!==last);
        const [text,clip]=choices[Math.floor(Math.random()*choices.length)]??voice.greetings[0];
        if(control.signal.aborted)return;
        await writeFile(marker,text,{mode:0o600,flag:flags.O_CREAT|flags.O_NOFOLLOW|flags.O_WRONLY|flags.O_TRUNC});
        if(control.signal.aborted)return;
        report({call,event:"greeting",text});
        log("mabel-greeting");
        await present([clip],control.signal,log);
      }catch{log("mabel-greeting-failed")}finally{close()}
    }
    function handle(line){
      if(line==="greet"&&!send){void hello();return}
      const request=JSON.parse(line);
      if(!send){
        if(active || cancelGreeting===close || request?.start!==true || !Number.isSafeInteger(request.job))return close();
        cancelGreeting?.();
        active=socket;job=request.job;
        send=queue(voice,connect(script,voice,control.signal,log),control.signal,log,present);
        return;
      }
      if(typeof request.label!=="string"||request.label.length>4096||!Array.isArray(request.parts))return close();
      const fields={call,job,reply:++reply};
      const record=row=>report({...fields,...row});
      record({event:"reply",text:request.label});
      if(request.parts.length){
        pending++;
        playing(speaking);
        void Promise.resolve(send(request.parts,record)).finally(()=>{
          pending--;playing(speaking);
        });
      }
      else record({event:"silent"});
    }
    let data="";
    socket.setEncoding("utf8");
    socket.on("data",chunk=>{
      data+=chunk;
      if(data.length>65536)return close();
      let end;
      while(!socket.destroyed&&(end=data.indexOf("\n"))>=0){
        try{handle(data.slice(0,end))}catch{return close()}
        data=data.slice(end+1);
      }
    });
  });
  try{
    server.listen(path);
    await once(server,"listening");
  }catch(error){await rmdir(dir);throw error}
  return {path,async close(){
    for(const socket of sockets)socket.destroy();
    await new Promise(resolve=>server.close(resolve));
    await rmdir(dir);
  }};
}
