"use strict";
// Render the actual serialized launcher against a disposable, local window.
// Send input only to this WebContents. Never target the user's X server.
const {app,BrowserWindow}=require("electron");
const assert=require("node:assert/strict");
const {setTimeout:wait}=require("node:timers/promises");
const {join}=require("node:path");
const fs=require("node:fs");
assert(/^:\d+$/.test(process.env.DISPLAY) &&
  process.env.XAUTHORITY?.startsWith(process.env.HOME+"/xvfb-run."),"Private Xvfb required");
app.disableHardwareAcceleration();
async function run(){
  const {createLauncher,launcherLayout,draftFeedback,paintGeneratedStrip}=await import("./launcher-ui.mjs");
  const {useAvailabilityRefresh,availabilityBridge}=await import("./renderer-patch.mjs");
  const win=new BrowserWindow({width:870,height:530,show:false,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
  const page=win.webContents;
  const evaluate=js=>page.executeJavaScript(js,false);
  await win.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(
    '<!doctype html><html data-theme="dark"><style>html{color-scheme:dark}body{background:Canvas;color:CanvasText;margin:0}'+
    'footer{position:fixed;left:0;bottom:5px;height:38px;width:255px;display:flex;align-items:center;justify-content:flex-end}</style>'+
    '<footer><span data-skydive-anchor></span></footer>'));
  win.show();
  await evaluate('('+function fixture(make,layout,feedback,paint,hook,bridge) {
    const state=window.fixture={sent:[],voice:0,stops:0,live:false,reads:0,notice:"account",refreshes:0};
    const access=bridge();
    hook(()=>({loadingStatus:"Ready",async refreshValuesAsync({timeoutMs}) {
      if (timeoutMs!==2000) throw Error("Missing SDK timeout");
      state.refreshes++;
      if (state.failure) throw Error("Unavailable");
      if (state.allowOnRefresh) state.notice=null;
      return {success:true};
    }}),effect=>effect(),access.bind);
    // Capture only the test element for hit-testing the closed shadow.
    const real=Element.prototype.attachShadow;
    Element.prototype.attachShadow=function(...args){
      const root=real.apply(this,args);
      window.inside=root;
      return root;
    };
    const target={desktopAccess:async()=>{},watch:async epoch=>epoch===-1?1:new Promise(resolve=>{
        state.changed=()=>resolve(epoch+1);
      }),
      availability:async result=>{
        state.result=result;
        state.reads++;
        return state.notice?{visible:false,status:"unavailable",notice:state.notice}:{visible:true};
      },cancel:()=>Promise.resolve(),
      view:async()=>({stage:state.live?"composer":"launcher",guestDesktop:true,nativeDesktop:true,
        voice:state.live?"text":undefined,session:state.live?"app-ready":"closed",reply:state.live?"Calculator is open.":""}),
      startVoice:async()=>{state.voice++;return false;},voiceProgress:async()=>"text-connect",
      sendText:async draft=>{
        if (!navigator.userActivation.isActive || !document.hasFocus() ||
            !document.activeElement.matches("aside[data-condux-skydive][data-typing]")) throw Error("Missing text action");
        state.sent.push(draft);
        state.live=true;
        return true;
      },stop:async()=>{state.stops++;state.live=false;}};
    void make(target,layout,feedback,8192,paint,access.refresh).start();
  }.toString()+')('+[createLauncher,launcherLayout,draftFeedback,paintGeneratedStrip,useAvailabilityRefresh,availabilityBridge].map(f=>f.toString()).join(",")+')');
  await wait(300);
  async function click(selector) {
    const [x,y,hit]=await evaluate('(()=>{const b='+(selector==="voice"?'document':'inside')+'.querySelector('+JSON.stringify(selector==="voice"?'[slot="voice-launch"]':selector)+
      ');const r=b.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);'+
      'return [x,y,b.contains(b.getRootNode().elementFromPoint(x,y))]})()');
    assert(hit,selector+" should receive the click");
    for(const type of ["mouseDown","mouseUp"])page.sendInputEvent({type,x,y,button:"left",clickCount:1});
    await wait(120);
  }
  const press=async(keyCode,modifiers=[])=>{
    for(const type of ["keyDown","keyUp"])page.sendInputEvent({type,keyCode,modifiers});
    await wait(100);
  };
  async function capture(suffix) {
    if (!process.env.COMPOSER_PREVIEW) return;
    const image=await page.capturePage({x:0,y:230,width:470,height:300});
    fs.writeFileSync(join(process.env.COMPOSER_PREVIEW,"composer-"+suffix+".png"),image.toPNG());
  }
  assert(await evaluate('!inside.querySelector(".type-key").hidden && inside.querySelector(".notice").hidden'));
  assert(await evaluate('!document.querySelector("[slot=voice-launch]").hasAttribute("data-skydive-launcher")'));
  const colors='[inside.querySelector(".type-key"),document.querySelector("[slot=voice-launch]")].map(b=>getComputedStyle(b).color)';
  assert.deepEqual(await evaluate(colors),["rgb(255, 170, 170)","rgb(255, 170, 170)"]);
  const reads=await evaluate("fixture.reads");
  await wait(550);
  assert.equal(await evaluate("fixture.reads"),reads,"no periodic availability checks");
  await click("voice");
  assert.equal(await evaluate("fixture.reads"),reads+1);
  assert(await evaluate('fixture.refreshes===1 && fixture.result==="refreshed"'));
  assert(await evaluate('!inside.querySelector(".notice").hidden && inside.querySelector(".explain").textContent.includes("account")'));
  await capture("unavailable");
  await evaluate('document.documentElement.dataset.theme="light";document.documentElement.style.colorScheme="light"');
  await wait(350);
  assert.deepEqual(await evaluate(colors),["rgb(174, 57, 57)","rgb(174, 57, 57)"]);
  await capture("unavailable-light");
  await evaluate('document.documentElement.dataset.theme="dark";document.documentElement.style.colorScheme="dark";fixture.failure=true');
  await click(".retry");
  assert(await evaluate('fixture.result==="refresh-failed" && inside.querySelector(".explain").textContent.includes("refresh access")'));
  await press("Escape");
  assert(await evaluate('inside.querySelector(".notice").hidden'));
  await evaluate('fixture.failure=false;fixture.notice="policy";fixture.changed()');
  await wait(120);
  const blockedReads=await evaluate("fixture.refreshes");
  await click(".type-key");
  assert(await evaluate('inside.querySelector(".explain").textContent.includes("policy")'));
  await evaluate('fixture.notice="checking"');
  await press("Space",["control","shift"]);
  assert.equal(await evaluate("fixture.refreshes"),blockedReads,"no settings request on a policy block");
  assert(await evaluate('inside.querySelector(".explain").textContent.includes("confirmed")'));
  await evaluate('fixture.notice=null');
  await click(".retry");
  const ready='!inside.querySelector(".notice") && document.querySelector("[slot=voice-launch]").dataset.skydiveLauncher==="true"';
  assert(await evaluate(ready));
  assert(await evaluate('inside.querySelector(".availability-ready").textContent.includes("ready")'));
  await evaluate('fixture.notice="account"; fixture.changed()');
  await wait(120);
  assert(await evaluate('inside.querySelector(".notice").hidden'));
  await evaluate('fixture.allowOnRefresh=true;window.dispatchEvent(new Event("online"));window.dispatchEvent(new Event("online"))');
  const before=await evaluate("fixture.reads");
  await wait(1000);
  assert.equal(await evaluate("fixture.reads"),before+1);
  assert.equal(await evaluate("fixture.refreshes"),blockedReads+1,"online bursts share one refresh");
  assert(await evaluate(ready));
  assert(await evaluate('!inside.host.hasAttribute("data-unavailable")'));
  assert(await evaluate("fixture.voice===0 && fixture.stops===0 && !fixture.sent.length && !fixture.live"));
  console.log("PASS blocked voice, keyboard and shortcut retry, account change and online recovery without a call");
  await click(".type-key");
  assert(await evaluate('inside.activeElement===inside.querySelector(".entry textarea")'));
  await page.insertText("Open my calculator");
  assert.deepEqual(await evaluate("fixture.sent"),[]);
  await capture("idle");
  await press("Enter");
  assert.deepEqual(await evaluate("fixture.sent"),["Open my calculator"]);
  assert(await evaluate('inside.querySelector(".entry textarea").value===""'));
  await page.insertText("Multiply 420 by 69");
  await wait(300);
  await capture("live");
  await evaluate('document.documentElement.dataset.theme="light";document.documentElement.style.colorScheme="light"');
  await wait(90);
  await capture("light");
  await click(".send");
  assert.deepEqual(await evaluate("fixture.sent"),["Open my calculator","Multiply 420 by 69"]);
  await press("Escape");
  assert(await evaluate('inside.querySelector(".write").hidden && fixture.live'));
  await press("Space",["control","shift"]);
  assert(await evaluate('!inside.querySelector(".write").hidden'));
  await click(".end");
  assert(await evaluate("fixture.stops===1 && !fixture.live && fixture.voice===0"));
  console.log("PASS isolated Electron composer, deliberate sends, collapse, shortcut, Stop and no voice launch");
  win.destroy();
}
app.whenReady().then(run).then(()=>app.exit(0),err=>{console.error(err.stack);app.exit(1);});
