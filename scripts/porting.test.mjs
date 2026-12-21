// OS detection is read-only. Exercise unsupported environments without
// opening a display, installing packages, or reading a personal profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const cwd=fileURLToPath(new URL('.',import.meta.url));
function python(script, extra={}) {
  return execFileSync('/usr/bin/python3',['-IB','-c',script],
    {cwd,encoding:'utf8',env:{LANG:'C.UTF-8',PATH:'/usr/bin:/bin',...extra}});
}

test('an X display in a Wayland session does not qualify as a native X11 session',()=>{
  python(`
import runpy
probe=runpy.run_path('compatibility.py')
assert probe['desktop']('wayland',True)=='wayland-with-x-display'
assert probe['desktop']('wayland',False)=='wayland'
assert probe['desktop']('x11',False)=='unknown'
assert probe['desktop']('x11',True)=='x11'
`);
});

test('tools, storage, architecture and desktop have independent results',()=>{
  python(`
import runpy
p=runpy.run_path('compatibility.py')
report=dict(architecture='x86_64',missingTools=[],freeMiB=3072,desktop='ubuntu:GNOME',session='x11')
assert p['classify'](report)==[]
for k,v in [('architecture','aarch64'),('missingTools',['curl']),('freeMiB',3071),('desktop','KDE'),('session','wayland')]:
 assert len(p['classify']({**report,k:v}))==1
assert p['field']('untrusted/path')=='unknown'
`);
});

test('the compatibility summary never includes user paths, display addresses or account material',()=>{
  const result=python(`
import runpy,json
print(json.dumps(runpy.run_path('compatibility.py')['collect']()))
`,{HOME:'/example/sensitive',USER:'sensitive',DISPLAY:':447',XDG_CURRENT_DESKTOP:'GNOME',XDG_SESSION_TYPE:'x11',
     CODEX_HOME:'/example/sensitive',OPENAI_API_KEY:'sensitive'});
  assert.doesNotMatch(result,/sensitive|:447|\/example/);
  assert.equal(JSON.parse(result).session,'x11');
});

test('source screening catches local paths, secrets, binaries and private profiles without printing them',()=>{
  python(`
from pathlib import Path
import runpy
scan=runpy.run_path('check-source.py')['issues']
sample='/ho'+'me/'+'sample_account'+'/Downloads'
for name,body in [('demo.md',sample.encode()),('demo.md',b'sk-'+b'x'*52),('file.py',bytes(4)),('auth.json',b'{}'),('sample.asar',b'app'),('demo.md',b'contact@' + b'private.test')]:
 errors=list(scan(Path(name),body))
 assert errors and sample not in str(errors)
assert not list(scan(Path('demo.md'),b'Only a fixture'))
`);
});

test('KDE maps logical monitor origins to connectors and rejects ambiguous selections',()=>{
  python(`
import runpy
select = runpy.run_path('../src/scripts/skydive-linux/native-portal.py')['selected_connector']
outputs = [dict(name=name, enabled=True, connected=True, pos=dict(x=x,y=y))
           for name,x,y in [('left',0,400),('center',1920,240),('portrait',4480,0)]]
assert select(outputs,[1920,240]) == 'center'
assert select(outputs,[4480,0]) == 'portrait'
assert select(outputs[:1],None) == 'left'
for layout,position in [(outputs,None),(outputs,[3072,1088]),(outputs+outputs,[0,400])]:
    try:
        select(layout,position)
    except RuntimeError:
        continue
    raise AssertionError('ambiguous selection')
`);
});

test('KDE combined stream matches the full logical workspace including the rotated output',()=>{
  python(`
import runpy
port = runpy.run_path('../src/scripts/skydive-linux/native-portal.py')
outputs = [dict(connected=True,enabled=True,pos=dict(x=x,y=y),size=dict(width=w,height=h),scale=scale)
           for x,y,w,h,scale in [(0,400,1920,1080,1),(1920,240,3840,2160,1.5),(4480,0,1600,3000,1.25)]]
assert port['workspace_size'](outputs) == (5760,2400)
matches = port['workspace_stream']
assert matches(outputs,dict(size=[5760,2400]))
assert not matches(outputs,dict(size=[1920,1080]))
assert not matches(outputs,dict(size=[5760,2400],position=[0,0]))
assert not matches(outputs,{})
`);
});

test('native workspace uses the same frame size for capture, control and WebRTC',async()=>{
  const saved = process.env.SLOPDIVE_SIZE;
  process.env.SLOPDIVE_SIZE = '2560x1040';
  const {default:workers} = await import('../src/scripts/skydive-linux/worker-paths.cjs');
  if (saved === undefined) delete process.env.SLOPDIVE_SIZE;
  else process.env.SLOPDIVE_SIZE = saved;
  const {readSync,closeSync,fstatSync} = await import('node:fs');
  const fd=workers.frameSlot();
  try {
    assert.equal(fstatSync(fd).nlink,0);
    const dimensions=execFileSync('/usr/bin/python3',['-IB','-c',`
import runpy,os
desktop=runpy.run_path('../src/scripts/skydive-linux/guest-desktop.py')
width,height=desktop['WIDTH'],desktop['HEIGHT']
length=width*height*3//2
assert os.pwrite(3,bytes([42])*length,0)==length
print(width,height)
`], {cwd,env:{SLOPDIVE_SIZE:'2560x1040'},stdio:['ignore','pipe','inherit',fd],encoding:'utf8'});
    const [width,height]=dimensions.trim().split(' ').map(Number);
    assert.equal(workers.frameBytes,width*height*3/2);
    const data=Buffer.alloc(workers.frameBytes);
    assert.equal(readSync(fd,data,0,data.length,0),data.length);
    assert.equal(data.at(-1),42);
    const frame=execFileSync(process.execPath,['--input-type=module','-e',`
      import {syntheticFrame} from '../src/scripts/skydive-linux/connection/decoder.mts';
      console.log(JSON.stringify(syntheticFrame));
    `],{cwd,env:{SLOPDIVE_SIZE:'2560x1040'},encoding:'utf8'});
    assert.deepEqual(JSON.parse(frame),{width,height});
  } finally {
    closeSync(fd);
  }
});

test('KDE launch keeps Wayland portals and limits video to supported presets',async()=>{
  const {launchPlan}=await import('../src/scripts/skydive-linux/native-launch.mjs');
  const session={DISPLAY:':1',XDG_RUNTIME_DIR:'/run/example',DBUS_SESSION_BUS_ADDRESS:'test',
    XDG_SESSION_TYPE:'wayland',XDG_CURRENT_DESKTOP:'KDE',WAYLAND_DISPLAY:'wayland-1'};
  const plan=extra=>launchPlan('/app','/profile','test',{...session,...extra});
  assert.equal(plan({}).env.SLOPDIVE_SIZE,undefined);
  const wide=plan({SLOPDIVE_SIZE:'2560x1040'});
  assert.equal(wide.env.SLOPDIVE_SIZE,'2560x1040');
  assert.equal(wide.env.WAYLAND_DISPLAY,session.WAYLAND_DISPLAY);
  assert.ok(wide.args.includes('--ozone-platform=x11'));
  assert.throws(()=>plan({SLOPDIVE_SIZE:'99999x99999'}),/Unsupported/);
});

test('KDE Wayland reads the host XWayland scale independently of video size',async t=>{
  const {launchPlan}=await import('../src/scripts/skydive-linux/native-launch.mjs');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const home=mkdtempSync(tmpdir()+'/slopdive-scale-');
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const session={DISPLAY:':1',XDG_RUNTIME_DIR:'/run/example',DBUS_SESSION_BUS_ADDRESS:'test',
    XDG_CONFIG_HOME:home,XDG_SESSION_TYPE:'wayland',XDG_CURRENT_DESKTOP:'KDE',WAYLAND_DISPLAY:'wayland-1'};
  const plan=(extra,options)=>launchPlan('/app','/profile','test',{...session,...extra},options);
  const set=value=>writeFileSync(home+'/kwinrc',`[Other]\nScale=3\n[Xwayland]\nScale=${value}\n[Next]\nScale=2`);
  function defaults({args,env}){
    assert.ok(!args.some(arg=>arg.startsWith('--force-device-scale-factor')));
    assert.equal(env.SLOPDIVE_GTK_SCALE,undefined);
  }
  defaults(plan({}));
  for(const value of ['bad','2x','0','1','-2','5','1e3']){
    set(value);
    defaults(plan({}));
  }
  for(const [scale,gtk] of [[1.25,undefined],[1.5,'2'],[1.6,'2'],[2.75,'3']]){
    set(scale);
    const {args,env}=plan({SLOPDIVE_SIZE:'2560x1040'});
    assert.ok(args.includes(`--force-device-scale-factor=${scale}`));
    assert.equal(env.SLOPDIVE_GTK_SCALE,gtk);
    assert.equal(env.GDK_SCALE,undefined);
    assert.equal(env.SLOPDIVE_SIZE,'2560x1040');
  }
  defaults(plan({SLOPDIVE_HIDPI:'0'}));
  defaults(plan({XDG_SESSION_TYPE:'x11'}));
  defaults(plan({XDG_CURRENT_DESKTOP:'GNOME'}));
  defaults(plan({},{offline:true}));
  defaults(plan({},{preview:true}));
});
