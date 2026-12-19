// Only the production worklet and block reader enter the offline browser.
// No launch, input device, application services, permission or live context.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import capture from "./browser-microphone.cjs";
const input = [capture.processor, capture.consumeBlock].map(fn => fn.toString()).join("\n---\n");
assert.doesNotMatch(input, /getUserMedia|mediaDevices|MediaRecorder|enumerateDevices/);
const python = String.raw`
import sys, os, struct, math
from pathlib import Path
from PyQt5 import sip
from PyQt5.QtCore import QTimer,QUrl
from PyQt5.QtWebEngine import QtWebEngine
from PyQt5.QtWidgets import QApplication
from PyQt5.QtWebEngineWidgets import QWebEnginePage,QWebEngineProfile
assert all(line.split(':')[0].strip()=='lo' for line in Path('/proc/net/dev').read_text().splitlines()[2:])
assert not any(Path(p).exists() for p in ('/dev/snd','/run/user','/home','/sys'))
assert not any(p in os.environ for p in ('DISPLAY','WAYLAND_DISPLAY','QTWEBENGINE_DISABLE_SANDBOX','QTWEBENGINE_CHROMIUM_FLAGS'))
QtWebEngine.initialize()
app=QApplication(['private-audio'])
profile=QWebEngineProfile()
page=QWebEnginePage(profile,None)
assert page.profile() is profile and profile.isOffTheRecord() and app.platformName()=='offscreen'
source,consume=sys.stdin.read().split("\n---\n")
count=0
def received(block):
    global count
    if block is None or len(block)!=960:
        app.exit(4)
        return
    samples=struct.unpack('<480h',bytes(block))
    tone=sum(sample*math.sin(2*math.pi*i*700/48000) for i,sample in enumerate(samples))
    if tone<480*14000:
        app.exit(5)
        return
    count+=1
    if count<3:
        page.runJavaScript('privateBlocks.shift()',42,received)
    else:
        print('PASS three dedicated 960-byte blocks from a sealed 700 Hz Web Audio oscillator')
        app.exit(0)
def isolated(ok):
    if ok is not True:
        app.exit(6)
        return
    page.runJavaScript('privateBlocks.shift()',42,received)
def checked(result):
    if not result:
        QTimer.singleShot(50,check)
        return
    if result!='ready':
        print('Worklet unavailable',result,flush=True)
        app.exit(1)
        return
    page.runJavaScript("typeof globalThis.privateBlocks==='undefined' && typeof globalThis.captured==='undefined'",0,isolated)
def check():
    page.runJavaScript("globalThis.verdict",42,checked)
def loaded(ok):
    if not ok:app.exit(1);return
    setup="""(async function(){
        if(typeof OfflineAudioContext!=='function')return 'offline-unsupported';
        const ctx=new OfflineAudioContext(1,2400,48000);
        if(!ctx.audioWorklet)return 'worklet-unsupported';
        const url=URL.createObjectURL(new Blob(['('+SOURCE+')()'],{type:'text/javascript'}));
        try{await ctx.audioWorklet.addModule(url)}finally{URL.revokeObjectURL(url)}
        const src=ctx.createOscillator();
        src.frequency.value=700;
        const node=new AudioWorkletNode(ctx,'private-mono-frame',{numberOfInputs:1,numberOfOutputs:0,channelCount:1,channelCountMode:'explicit'});
        globalThis.captured=[];
        node.port.onmessage=event=>captured.push(event.data);
        src.connect(node);
        src.start();
        await ctx.startRendering();
        await new Promise(resolve=>setTimeout(resolve,250));
        if(captured.length!==3) return 'credit limit';
        const consume=CONSUME;
        if(consume(captured[0].slice(0),ctx.currentTime+1)!==null) return 'stale frame';
        globalThis.privateBlocks=captured.map(v=>consume(v,ctx.currentTime));
        if(captured.some(data=>new Uint8Array(data).some(Boolean))) return 'uncleared';
        node.port.close();
        return 'ready';
    })().then(x=>globalThis.verdict=x,e=>globalThis.verdict=e.name)"""
    page.runJavaScript(setup.replace('SOURCE',"("+source+").toString()").replace('CONSUME',"("+consume+")"),42,lambda _:check())
page.loadFinished.connect(loaded)
sample=Path.cwd()/'fixture.html'
sample.write_text('<!doctype html><body></body>')
page.load(QUrl.fromLocalFile(str(sample)))
QTimer.singleShot(8000,lambda:app.exit(3))
status=app.exec_()
sip.delete(page)
sip.delete(profile)
sys.exit(status)
`;
const check = spawnSync("/usr/bin/bwrap", [
  "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
  "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
  "--symlink", "usr/lib64", "/lib64", "--ro-bind", "/etc/fonts", "/etc/fonts",
  "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
  "--perms", "0700", "--dir", "/tmp/home", "--perms", "0700", "--dir", "/tmp/run",
  "--setenv", "HOME", "/tmp/home", "--setenv", "LANG", "C.UTF-8",
  "--setenv", "QT_QPA_PLATFORM", "offscreen", "--setenv", "XDG_RUNTIME_DIR", "/tmp/run",
  "--setenv", "PATH", "/usr/bin:/bin", "--chdir", "/tmp/home", "/usr/bin/python3", "-IB", "-c", python,
], { input, env: {}, encoding: "utf8", timeout: 15000 });
assert.ifError(check.error);
process.stdout.write(check.stdout);
if (check.stderr) process.stderr.write(check.stderr);
assert.equal(check.status, 0, "Private offline audio worklet test failed");
