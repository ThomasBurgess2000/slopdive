"""Element Timing and pixel checks, only in the private test X server."""
import os
from pathlib import Path
import sys

if not sys.flags.isolated or sys.argv[1:] or Path(__file__).parent != Path("/kit/skydive-linux"):
    raise SystemExit("Use check-calculator.py --labels")
sys.path.insert(0, "/kit/skydive-linux")
from guard import require_fixture

require_fixture(calculator=True)

from PyQt5.QtWebEngine import QtWebEngine
from PyQt5 import sip
from PyQt5.QtCore import QTimer
from PyQt5.QtWidgets import QApplication
from PyQt5.QtWebEngineWidgets import QWebEnginePage,QWebEngineProfile
assert not any(x in os.environ for x in ['WAYLAND_DISPLAY','QTWEBENGINE_DISABLE_SANDBOX','QTWEBENGINE_CHROMIUM_FLAGS'])
assert all(x.split(':')[0].strip()=='lo' for x in open('/proc/net/dev').readlines()[2:])
QtWebEngine.initialize()
app=QApplication(['dom-check'])
profile=QWebEngineProfile()
page=QWebEnginePage(profile,None)
assert page.profile() is profile
assert page.profile().isOffTheRecord() and app.platformName()=='xcb'

from PyQt5.QtCore import QUrl
import json,hashlib,uuid
observer=Path('/kit/skydive-linux/observe.js').read_text()
cases=iter(['preview','completed','occluded','clipped','retired','wrong-text','changed'])
def next_case():
    case=next(cases,None)
    if not case:
        app.exit(0)
        return
    stamp=str(uuid.uuid4())
    text='Generated sample'
    expected=hashlib.sha256(text.encode()).hexdigest()
    def repeat(change):
        # A new observer must see the original painted node from Element
        # Timing's buffer, then refuse it after a covering element appears.
        def readback(value):
            if value is None:
                QTimer.singleShot(50,poll)
                return
            ok=value.get("state")=="observed" and value.get("digest")==expected
            if ok == change or (change and value.get("state")!="not-visible"):
                app.exit(5);return
            print('PASS buffered completion', 'occluded' if change else 'same painted label',flush=True)
            if change:next_case()
            else:page.runJavaScript('mask.hidden=false',0,lambda _:repeat(True))
        def poll():page.runJavaScript('globalThis.outcome',42,readback)
        page.runJavaScript("globalThis.outcome=undefined;("+observer+")("+json.dumps(stamp)+").then(v=>{globalThis.outcome=v})",42,lambda _:QTimer.singleShot(60,poll))
    def finish(value):
        if value is None:
            QTimer.singleShot(50,check)
            return
        state=value.get("state")
        matched=state=="observed" and value.get("digest")==expected
        shot=view.grab().toImage()
        ink=sum(shot.pixelColor(x,y).red()<100 for x in range(20,210) for y in range(20,70))
        if matched!=(case in ['preview','completed']) or (matched and ink<=50):
            app.exit(1);return
        print('PASS',case,state,'exact',matched,'ink',ink>50,flush=True)
        if case=='completed':repeat(False)
        else:next_case()
    def check():page.runJavaScript('globalThis.outcome',42,finish)
    def render(_):
        page.runJavaScript("window.test("+json.dumps(case)+","+json.dumps(stamp)+")",0,lambda _:QTimer.singleShot(100,check))
    page.runJavaScript("globalThis.outcome=undefined;("+observer+")("+json.dumps(stamp)+").then(v=>{globalThis.outcome=v})",42,render)
def ready(ok):
    if not ok:app.exit(2);return
    page.runJavaScript("""
    const host=document.createElement("aside");
    host.dataset.conduxSkydive="";
    document.body.append(host);
    const root=host.attachShadow({mode:'closed'});
    const css=document.createElement("style");
    css.textContent="::slotted(output){display:block;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;max-height:32vh;margin:12px 0;}";
    root.append(css);
    const slot=document.createElement("slot");slot.name="companion-reply";root.append(slot);
    const mask=document.createElement("div");
    mask.style.cssText="position:fixed;inset:0;z-index:50;background:white";
    document.body.append(mask);
    window.test=(mode,stamp)=>{
      mask.hidden=mode!=="occluded";
      const element=document.createElement("output");
      element.slot="companion-reply";
      element.setAttribute("elementtiming",stamp);
      element.textContent=mode==="wrong-text"?"Other sample":"Generated sample";
      if(mode==="clipped")element.style.height="3px";
      host.replaceChildren(element);
      if(mode==="retired")element.remove();
      if(mode==="changed")element.textContent="Changed before paint";
    }
    """,0,lambda _:next_case())
page.loadFinished.connect(ready)
from PyQt5.QtWebEngineWidgets import QWebEngineView
view=QWebEngineView()
view.setPage(page)
view.resize(640,360)
view.show()
view.activateWindow()
view.setFocus()
sample=Path.cwd()/'probe.html'
sample.write_text('<!doctype html><body style="margin:20px;font:18px sans-serif;color:black;background:white"></body>')
page.load(QUrl.fromLocalFile(str(sample)))
QTimer.singleShot(18000,lambda:app.exit(3))
status=app.exec_()
sip.delete(view)
sip.delete(page)
sip.delete(profile)
sys.exit(status)
