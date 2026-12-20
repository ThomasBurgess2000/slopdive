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
  const win=new BrowserWindow({width:870,height:530,show:false,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
  const page=win.webContents;
  const evaluate=js=>page.executeJavaScript(js,false);
  await win.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(
    '<!doctype html><html data-theme="dark"><style>html{color-scheme:dark}body{background:Canvas;color:CanvasText;margin:0}'+
    'footer{position:fixed;left:0;bottom:5px;height:38px;width:255px;display:flex;align-items:center;justify-content:flex-end}</style>'+
    '<footer><span data-skydive-anchor></span></footer>'));
  win.show();
  await evaluate('('+function fixture(make,layout,feedback,paint) {
    const state=window.fixture={sent:[],voice:0,stops:0,live:false,reads:0,notice:"account",restarts:0,starts:0};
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
      restartApp:async()=>{
        state.restarts++;
        return new Promise(resolve=>{state.finishRestart=resolve;});
      },
      availability:async()=>{
        state.reads++;
        return state.notice?{visible:false,status:"unavailable",notice:state.notice}:{visible:true};
      },cancel:()=>Promise.resolve(),
      view:async()=>({stage:state.live?"composer":"launcher",guestDesktop:true,nativeDesktop:true,
        voice:state.live?"text":undefined,session:state.live?"app-ready":"closed",reply:state.live&&state.sent.length?"Calculator is open.":""}),
      startVoice:async()=>{state.voice++;return false;},voiceProgress:async()=>"text-connect",
      startText:async (...args)=>{
        if (args.length || !navigator.userActivation.isActive || !document.hasFocus() ||
            !document.activeElement.matches("aside[data-condux-skydive][data-typing]")) throw Error("Missing text opener");
        state.starts++;
        const stops=state.stops;
        return new Promise(resolve=>{
          state.ready=ok=>{state.live=ok && stops===state.stops;resolve(state.live);};
        });
      },
      sendText:async draft=>{
        if (!state.live || !navigator.userActivation.isActive || !document.hasFocus() ||
            !document.activeElement.matches("aside[data-condux-skydive][data-typing]")) throw Error("Missing text action");
        state.sent.push(draft);
        state.live=true;
        return true;
      },stop:async()=>{state.stops++;state.live=false;}};
    void make(target,layout,feedback,8192,paint).start();
  }.toString()+')('+[createLauncher,launcherLayout,draftFeedback,paintGeneratedStrip].map(f=>f.toString()).join(",")+')');
  await wait(300);
  if (process.argv.includes("--verify-restart") || process.argv.includes("--verify-reopen")) {
    assert(await evaluate('!!inside.querySelector(".notice")'));
    fs.appendFileSync(join(process.env.HOME,"test-processes"),JSON.stringify({
      pid:process.pid,run:process.env.CONDUX_SKYDIVE_RUN,profile:process.env.CODEX_ELECTRON_USER_DATA_PATH,
      release:process.env.CONDUX_SKYDIVE_RELEASE})+"\n");
    // Fixture equivalents of the host and renderer startup notifications.
    console.log("CONDUX_SKYDIVE_HOST_ATTACHED");
    console.log("CONDUX_SKYDIVE_RENDERER_READY");
    if (process.argv.includes("--verify-reopen")) {win.destroy();return;}
  }
  async function click(selector) {
    const slot={voice:"voice-launch",restart:"restart-app"}[selector];
    const [x,y,hit]=await evaluate('(()=>{const b='+(slot?'document':'inside')+'.querySelector('+JSON.stringify(slot?'[slot="'+slot+'"]':selector)+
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
  assert.equal(await evaluate("fixture.reads"),reads);
  assert(await evaluate('!inside.querySelector(".notice").hidden && inside.querySelector(".explain").textContent.includes("account")'));
  assert.equal(await evaluate('document.querySelector("[slot=restart-app]").textContent'),"Restart Skydive app");
  assert(await evaluate('!inside.querySelector(".scope")'));
  await capture("unavailable");
  await evaluate('document.documentElement.dataset.theme="light";document.documentElement.style.colorScheme="light"');
  await wait(350);
  assert.deepEqual(await evaluate(colors),["rgb(174, 57, 57)","rgb(174, 57, 57)"]);
  await capture("unavailable-light");
  await evaluate('document.documentElement.dataset.theme="dark";document.documentElement.style.colorScheme="dark"');
  await press("Escape");
  assert(await evaluate('inside.querySelector(".notice").hidden'));
  await click(".type-key");
  await evaluate('document.querySelector("[slot=restart-app]").click(); window.dispatchEvent(new Event("online")); window.dispatchEvent(new Event("focus"))');
  await wait(850);
  assert.equal(await evaluate("fixture.restarts"),0);
  assert.equal(await evaluate("fixture.reads"),reads,"focus and network changes cannot request a refresh");
  await click("restart");
  assert.equal(await evaluate("fixture.restarts"),1);
  if (process.argv.includes("--verify-restart")) {
    const {requestRestart}=require("./app-restart.cjs");
    assert(await requestRestart(app,page,()=>page.isFocused()));
    await wait(1000);
    throw Error("App did not quit");
  }
  await click("restart");
  assert.equal(await evaluate("fixture.restarts"),1);
  await evaluate('fixture.finishRestart(false)');
  await wait(100);
  assert(await evaluate('inside.querySelector(".explain").textContent.includes("didn’t restart")'));
  await press("Escape");
  await press("Space",["control","shift"]);
  assert.equal(await evaluate("fixture.restarts"),1);
  await evaluate('fixture.notice=null;fixture.changed()');
  await wait(150);
  assert(await evaluate('!inside.querySelector(".notice") && document.querySelector("[slot=voice-launch]").dataset.skydiveLauncher==="true"'));
  assert(await evaluate('inside.querySelector(".availability-ready").textContent.includes("ready")'));
  assert(await evaluate('!inside.host.hasAttribute("data-unavailable")'));
  assert(await evaluate("fixture.voice===0 && fixture.stops===0 && !fixture.sent.length && !fixture.live"));
  console.log("PASS app-only restart wording, trusted click, duplicate rejection and normal account publication");
  await click(".type-key");
  assert(await evaluate('inside.activeElement===inside.querySelector(".entry textarea")'));
  assert.equal(await evaluate("fixture.starts"),1);
  await page.insertText("Open my calculator");
  const connecting='inside.querySelector(".write").hasAttribute("data-connecting") && inside.querySelector(".send").disabled && !inside.querySelector(".entry textarea").readOnly';
  assert(await evaluate(connecting));
  assert.equal(await evaluate('getComputedStyle(inside.querySelector(".type-key"),":after").animationName'),"skydive-connect");
  await capture("connecting");
  await press("Enter");
  await click(".send");
  assert.deepEqual(await evaluate("fixture.sent"),[]);
  await evaluate("fixture.ready(false)");
  await wait(150);
  assert(await evaluate('!inside.querySelector(".retry-text").hidden && inside.querySelector(".send").disabled'));
  await click(".retry-text");
  assert.equal(await evaluate("fixture.starts"),2);
  await evaluate("fixture.ready(true)");
  await wait(150);
  assert(await evaluate('inside.querySelector(".entry textarea").value==="Open my calculator" && !inside.querySelector(".send").disabled'));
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
  assert.equal(await evaluate("fixture.starts"),2,"reopen must reuse the existing session");
  await click(".end");
  assert(await evaluate("fixture.stops===1 && !fixture.live && fixture.voice===0"));
  await press("Space",["control","shift"]);
  assert(await evaluate(connecting));
  assert.equal(await evaluate("fixture.starts"),3);
  await click(".end");
  await evaluate("fixture.ready(true)");
  await wait(120);
  assert(await evaluate('fixture.stops===2 && !fixture.live && fixture.voice===0 && fixture.sent.length===2 && inside.querySelector(".write").hidden'));
  console.log("PASS typed setup before send, input during connection, no early queue, draft retry, shortcut reuse and cancellation");
  console.log("PASS isolated Electron composer, deliberate sends, collapse, shortcut, Stop and no voice launch");
  // Inspect the closed shadow only in this private test window. The callback
  // records a destination in memory and never invokes a browser or network.
  const {invitation}=require("./community.cjs");
  const isolated=code=>page.executeJavaScriptInIsolatedWorld(10338,[{code}],false);
  await isolated(`{
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow=function(options) {
      const root=attach.call(this,options);
      if (this.hasAttribute("data-slopdive-invite")) window.card=root;
      return root;
    };
    true;
  }`);
  const opened=[];
  for (const mode of ["dark","light","synthetic"]) {
    await evaluate('document.documentElement.style.colorScheme='+JSON.stringify(mode==="light"?"light":"dark"));
    const profile=fs.mkdtempSync(join(process.env.HOME,"test-invite-"));
    const ask=invitation(page,()=>page.isFocused(),url=>opened.push(url),profile);
    const pending=ask.afterStop(Promise.resolve(),{current:()=>true,closed:Promise.resolve(true)});
    await wait(150);
    assert(await isolated('card.host.isConnected && !card.activeElement'));
    if(process.env.COMPOSER_PREVIEW && mode!=="synthetic"){
      const image=await page.capturePage({x:480,y:304,width:390,height:226});
      fs.writeFileSync(join(process.env.COMPOSER_PREVIEW,"community-"+mode+".png"),image.toPNG());
    }
    if(mode==="synthetic")await isolated('card.querySelector("button").click()');
    else {
      const [x,y]=await isolated('(()=>{const r=card.querySelector("button:'+
        (mode==="light"?"first-of-type":"last-of-type")+'").getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()');
      for(const type of ["mouseDown","mouseUp"])page.sendInputEvent({type,x,y,button:"left",clickCount:1});
    }
    await pending;
    assert.equal(await isolated('card.host.isConnected'),false);
    assert.deepEqual(opened,mode==="dark"?[]:["https://github.com/gerrywastaken/slopdive"]);
  }
  console.log("PASS isolated post-Stop invitation, dismissal, trusted link and synthetic rejection");
  win.destroy();
}
app.whenReady().then(run).then(()=>app.exit(0),err=>{console.error(err.stack);app.exit(1);});
