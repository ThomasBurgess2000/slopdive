// Offline control-flow check on an actual private Chromium widget. No
// microphone, display grant, service or guest process is ever created.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { createLauncher, launcherLayout, draftFeedback, paintGeneratedStrip } from "./launcher-ui.mjs";
import capture from "./browser-microphone.cjs";

async function exercise(create,layout,feedback,paint,installGate) {
  const anchor=document.createElement("span");
  anchor.dataset.skydiveAnchor = "";
  anchor.style.cssText="position:fixed;left:176px;bottom:10px;height:32px";
  document.body.append(anchor);
  const calls=globalThis.calls=[];
  let view={stage:"setup-only",guestDesktop:true}, revision=0;
  const target={
    availability:async()=>({visible:true,status:revision?"available":"setup-only",revision:String(++revision)}),
    view:async()=>view,
    async checkLaunch(){
      calls.push("launch");
      view = view.stage === "setup-only" ?
        {stage:"onboarding",canRequest:true,permission:"idle",guestDesktop:true} :
        {stage:"composer",session:"closed",voice:"available",canUseMicrophone:true,guestDesktop:true};
      return {visible:true};
    },
    async setup(){
      calls.push("selection");
      view={...view,permission:"selected"};
      return {visible:true,status:"pending"};
    },
    async connectForMicrophone(){
      calls.push("connect");
      view={...view,session:"app-ready",voice:"mic-ready"};
      return {visible:true,status:"microphone-ready"};
    },
    async startMicrophone(){
      calls.push(globalThis.__privateMicGate?.take()?"gesture":"no-gesture");
      calls.push(globalThis.__privateMicGate?.take()?"replayed":"consumed");
      return {visible:true,status:"not-started"};
    },
    cancel:async()=>{}
  };
  const controller=create(target,layout,feedback,8192,paint);
  await controller.refresh();
  await installGate(()=>true, "local");
  const launch=document.querySelector("[data-skydive-launcher]");
  const box=launch.getBoundingClientRect();
  if (box.width!==32 || box.left!==176 || !launch.querySelector("svg[data-no-autosize]") ||
      launch.getAttribute("aria-label")!=="Open Skydive" || launch.textContent!=="")
    throw Error("Wrong footer anchor or icon");
  globalThis.pos=[box.x+16,box.y+16];
}

const source = "("+exercise.toString()+")("+[createLauncher,launcherLayout,draftFeedback,paintGeneratedStrip,
  capture.installGate].map(x=>"("+x.toString()+")").join(",")+").catch(e=>globalThis.fault=e.message);";
const python = String.raw`
import os, sys
from PyQt5 import sip
from PyQt5.QtCore import QTimer,QPoint,Qt
from PyQt5.QtTest import QTest
from PyQt5.QtWebEngine import QtWebEngine
from PyQt5.QtWidgets import QApplication
from PyQt5.QtWebEngineWidgets import QWebEngineView,QWebEnginePage,QWebEngineProfile
assert not any(os.path.exists(x) for x in ('/dev/input','/dev/snd','/run/user','/home'))
assert all(row.split(':')[0].strip()=='lo' for row in open('/proc/net/dev').readlines()[2:])
QtWebEngine.initialize()
app=QApplication(["test"])
profile=QWebEngineProfile()
view=QWebEngineView()
page=QWebEnginePage(profile,view)
assert app.platformName()=="offscreen" and profile.isOffTheRecord()
view.setPage(page)
view.resize(710,500)
view.show()
view.activateWindow()
view.setFocus()
script=sys.stdin.read()
def done(result):
    print("Observed launch sequence",result)
    app.exit(0 if result==["launch","selection","launch","connect","gesture","consumed"] else 1)
def click(pos):
    if not isinstance(pos,list):
        print('Missing launcher',pos)
        app.exit(1)
        return
    QTest.mouseClick(view.focusProxy(),Qt.LeftButton,Qt.NoModifier,QPoint(*map(int,pos)))
    QTimer.singleShot(350,lambda:page.runJavaScript('globalThis.fault||globalThis.calls',done))
def ready(ok):
    page.runJavaScript(script,lambda _:QTimer.singleShot(200,lambda:page.runJavaScript('globalThis.fault||globalThis.pos',click)))
page.loadFinished.connect(ready)
page.setHtml("<!doctype html><body></body>")
QTimer.singleShot(9000,lambda:app.exit(2))
status=app.exec_()
sip.delete(view)
sip.delete(profile)
sys.exit(status)
`;
const run=spawnSync("/usr/bin/bwrap",["--unshare-all","--new-session","--die-with-parent","--clearenv",
 "--ro-bind","/usr","/usr","--symlink","usr/lib","/lib","--symlink","usr/lib64","/lib64","--symlink","usr/bin","/bin",
 "--ro-bind","/etc/fonts","/etc/fonts","--proc","/proc","--dev","/dev","--tmpfs","/tmp",
 "--perms","0700","--dir","/tmp/home","--perms","0700","--dir","/tmp/run","--setenv","HOME","/tmp/home",
 "--setenv","XDG_RUNTIME_DIR","/tmp/run","--setenv","PATH","/usr/bin:/bin","--setenv","LANG","C.UTF-8",
 "--setenv","QT_QPA_PLATFORM","offscreen","--setenv","QT_QUICK_BACKEND","software","--chdir","/tmp/home",
 "/usr/bin/python3","-IB","-c",python],{env:{},input:source,encoding:"utf8",timeout:15000});
console.log(run.stdout);
if(run.stderr)console.log(run.stderr.slice(-640));
assert.equal(run.status,0,"Sidebar activation failed");
