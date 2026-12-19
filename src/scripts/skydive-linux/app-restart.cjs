"use strict";

// The renderer can only request a normal quit. The supervising launcher
// owns the executable, release, environment, profile and exclusive lock.
const {writeSync}=require("node:fs");
const requests=new WeakSet();
const gesture=`(()=>{
  const button=document.activeElement;
  if (!document.hasFocus() || !navigator.userActivation.isActive ||
      !button?.matches('aside[data-condux-skydive][data-unavailable] > button[slot="restart-app"]')) return false;
  const r=button.getBoundingClientRect();
  return !button.disabled && r.width>=80 && r.height>=20 &&
    document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===button;
})()`;

async function requestRestart(app,origin,idle) {
  const run=process.env.CONDUX_SKYDIVE_RUN;
  if (process.env.CONDUX_SKYDIVE_RESTART!=="1" || !/^[a-f0-9-]{36}$/.test(run??"") ||
      requests.has(app) || !idle()) return false;
  requests.add(app);
  let timer;
  const done=()=>{
    clearTimeout(timer);
    app.removeListener("quit",confirm);
    requests.delete(app);
  };
  const confirm=(_event,code)=>{
    done();
    if (code===0) {
      try { writeSync(1,"\nCONDUX_SKYDIVE_RESTART "+run+"\n"); }
      catch { /* A missing supervisor cannot restart the app. */ }
    }
  };
  try {
    const active=await origin.executeJavaScriptInIsolatedWorld(10331,[{code:gesture}],false);
    if (active!==true || !idle()) {done();return false;}
    // Preserve Codex's own quit confirmation and shutdown handlers. If
    // the user cancels, never arm a subsequent, unrelated quit.
    return await new Promise(resolve=>{
      function before(event) {
        if (event.defaultPrevented) cancel();
      }
      function cancel() {
        app.removeListener("before-quit",before);
        app.removeListener("will-quit",closing);
        done();
        resolve(false);
      }
      function closing() {
        clearTimeout(timer);
        app.removeListener("before-quit",before);
        app.once("quit",confirm);
        timer=setTimeout(done,30000);
        timer.unref();
        resolve(true);
      }
      app.once("before-quit",before);
      app.once("will-quit",closing);
      timer=setTimeout(cancel,4000);
      timer.unref();
      try { app.quit(); }
      catch { cancel(); }
    });
  } catch {
    done();
    return false;
  }
}
module.exports={requestRestart};
