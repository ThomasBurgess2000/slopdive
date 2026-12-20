"use strict";
// Run under test-workspace.py on a private Xvfb display. The fixture
// supplies account state, never a device, authenticated request or grant.
const {app,BrowserWindow}=require("electron");
const fs=require("node:fs"),assert=require("node:assert/strict");
const {join}=require("node:path");
const {setTimeout:wait}=require("node:timers/promises");
assert(/^:\d+$/.test(process.env.DISPLAY) && process.env.XAUTHORITY?.startsWith(process.env.HOME+"/xvfb-run."));
const source=process.argv[2] || __dirname;
const {attach}=require(join(source,"mabel-home.cjs"));
const {installGate}=require(join(source,"browser-microphone.cjs"));
app.disableHardwareAcceleration();
async function verify(){
  // Exercise the actual scene to player socket with synthetic local clips.
  // No system audio, real voice assets, microphone or model is needed.
  const {serveSpeech}=await import("./mabel-host.mjs");
  const played=[];
  const host=await serveSpeech({root:process.env.XDG_RUNTIME_DIR,
    voice:{folder:process.env.HOME,greetings:[["first",1],["second",2]]},
    connect:assert.fail,log:()=>{},report:()=>{},
    output:async ([clip],signal)=>{
      played.push({clip,signal});
      if(played.length===2)await new Promise(resolve=>signal.addEventListener("abort",resolve,{once:true}));
    }});
  process.env.CONDUX_SKYDIVE_CHANNEL="preview";
  process.env.CONDUX_SKYDIVE_MABEL=host.path;
  const {createLauncher,launcherLayout,draftFeedback,paintGeneratedStrip}=await import("./launcher-ui.mjs");
  const w=new BrowserWindow({width:1280,height:800,useContentSize:true,autoHideMenuBar:true,show:false,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  const p=w.webContents;
  const ev=s=>p.executeJavaScript(s,false);
  const spin=async(fn,name)=>{for(let n=0;n<75;n++){if(await fn())return;await wait(80)}throw Error("Failed "+name)};
  const capture=async(name)=>{
    if(process.env.MABEL_PREVIEW)fs.writeFileSync(join(process.env.MABEL_PREVIEW,name+".png"),(await p.capturePage()).toPNG());
  };
  const click=async(x,y)=>{
    const pos={x:Math.round(x),y:Math.round(y)};
    p.sendInputEvent({type:"mouseMove",...pos});
    for(const type of ["mouseDown","mouseUp"])p.sendInputEvent({type,button:"left",clickCount:1,...pos});
    await wait(360);
  };
  const button=()=>ev('(()=>{const b=document.querySelector("[slot=voice-launch]");const r=b.getBoundingClientRect();return [r.x+16,r.y+16,document.elementFromPoint(r.x+16,r.y+16)===b]})()');
  await w.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent('<!doctype html><html data-theme="dark"><style>html{color-scheme:dark}body{font:16px system-ui;background:#162334;margin:0;color:white}footer{position:fixed;bottom:0;left:20px;display:flex;height:40px}</style><body>Codex window<footer><span data-skydive-anchor></span></footer></body></html>'));
  w.show();w.focus();
  const reports=[];
  const home=attach(p,()=>true,s=>reports.push(s),false,true);
  home.update(false);
  assert(await ev('!document.querySelector("[data-mabel-scene]")'));
  await p.executeJavaScriptInIsolatedWorld(10333,[{code:"("+installGate.toString()+")(()=>true,1)"}]);
  await ev("("+function fixture(make,layout,feedback,paint){
    const f=window.fixture={starts:0,live:false,typed:false};
    const target={desktopAccess:async()=>{},watch:epoch=>epoch===-1?1:new Promise(()=>{}),
      availability:async()=>({visible:true}),cancel:async()=>{},voiceProgress:async()=>null,
      view:async()=>({stage:f.live?"composer":"launcher",guestDesktop:true,nativeDesktop:true,
        voice:f.live?f.typed?"text":"listening":undefined,session:f.live?"app-ready":"closed"}),
      startVoice:async()=>{f.starts++;return new Promise(resolve=>{f.connected=()=>{f.live=true;resolve(true)}})},
      startText:async()=>{f.typed=true;f.live=true;return true},stop:async()=>{f.live=f.typed=false}};
    void make(target,layout,feedback,8192,paint).start();
  }.toString()+")("+[createLauncher,launcherLayout,draftFeedback,paintGeneratedStrip].map(f=>f.toString()).join(",")+")");
  home.update(true);
  await spin(()=>ev('!!document.querySelector("[data-mabel-scene]")'),"icon");
  await wait(450);
  assert(!home.selected);
  const initial=await button();
  const footer=await p.capturePage({x:0,y:735,width:156,height:65});
  if(process.env.MABEL_PREVIEW)fs.writeFileSync(join(process.env.MABEL_PREVIEW,"Mabel-footer.png"),footer.toPNG());
  await click(initial[0]+32,initial[1]);
  await spin(()=>home.visible,"mount");
  await spin(()=>played.length===1,"first greeting");
  await click(67,42);
  await spin(()=>!home.selected,"back to Codex");
  await click(initial[0]+32,initial[1]);
  await spin(()=>played.length===2,"greet again without restarting");
  assert.notEqual(played[0].clip,played[1].clip);
  await click(67,42);
  await spin(()=>played[1].signal.aborted,"cancel unfinished greeting in Codex");
  await click(initial[0]+32,initial[1]);
  await spin(()=>played.length===3,"greet after cancellation");
  await wait(1850);
  await capture("Mabel-home");
  assert.deepEqual(reports,[]);
  await click(1236,42);
  assert(await ev("document.fullscreenElement===document.documentElement"));
  await click(w.getContentSize()[0]-44,42);
  assert(await ev("!document.fullscreenElement"));
  await wait(300);
  const [x,y,hit]=await button();
  console.log("voice button",x,y,hit);
  assert(Math.abs(x-671)<=2 && hit);
  assert(await ev("document.body.inert && fixture.starts===0"));
  await click(x,y);
  assert.equal(await ev("fixture.starts"),1);
  assert(await p.executeJavaScriptInIsolatedWorld(10333,[{code:"globalThis.__privateMicGate.reserve('call')"}]));
  assert(await p.executeJavaScriptInIsolatedWorld(10333,[{code:"globalThis.__privateMicGate.resume('call')"}]));
  await ev("fixture.connected()");
  await wait(380);
  home.speaking(true);await wait(320);
  await capture("Mabel-speaking");
  const other=new BrowserWindow({width:400,height:220,show:false,webPreferences:{sandbox:true}});
  await other.loadURL("data:text/plain,Second window");
  other.show();other.focus();await spin(()=>!home.visible,"dock on blur");
  home.show();await spin(()=>home.visible,"return on avatar");
  other.destroy();
  home.speaking(false);
  await click(67,42);
  assert(!home.visible);
  assert(await ev("!document.body.inert && fixture.live"));
  assert((await button())[0]<185);
  home.show();await spin(()=>home.visible,"return from Codex");
  await wait(460);
  const stop=await button();
  assert(stop[2]);await click(...stop);
  await spin(()=>ev("!fixture.live"),"stop");
  await wait(480);
  assert.equal(played.length,3,"no extra greetings on refocus, live return or Stop");
  const talk=await button();
  await click(talk[0]-62,talk[1]);
  assert(await ev("fixture.typed && fixture.live"));
  w.setContentSize(780,545);
  await wait(620);await capture("Mabel-typing");
  assert((await button())[2],"visible Stop beside an open composer");
  await click(...await button());
  await spin(()=>ev("!fixture.live"),"typed stop");
  home.update(false);
  await spin(()=>ev('!document.querySelector("[data-mabel-scene]") && !document.body.inert && document.querySelectorAll("[data-skydive-anchor]").length===1'),"disposal");
  assert(!home.visible);
  const direct=attach(p,()=>true,s=>reports.push(s),true,false);
  direct.update(true);
  await spin(()=>direct.visible,"dedicated Mabel launch");
  await spin(()=>played.length===4,"dedicated greeting");
  await click(67,42);
  await spin(()=>!direct.selected,"entry without footer opt-in");
  assert.equal(await ev('getComputedStyle(document.querySelector("body [data-skydive-anchor]")).marginRight'),"0px");
  await spin(async()=>{const [x,,ok]=await button();return ok && x<185},"original footer");
  const [normalX,normalY,regular]=await button();
  assert(regular);
  await click(normalX+32,normalY);
  assert(!direct.selected,"the disabled third button must not open Mabel");
  direct.dispose();
  await host.close();
  console.log("PASS idle re-entry, clip rotation, cancellation and quiet live return");
  console.log("PASS home artwork, trusted voice gesture, focus handoff, Codex, Stop, typing and teardown");
  w.destroy();
}
app.whenReady().then(verify).then(()=>app.exit(0),e=>{console.error(e.stack);app.exit(1)});
