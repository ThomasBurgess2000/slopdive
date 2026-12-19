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

test('package layout, revision, architecture and desktop have independent results',()=>{
  python(`
import runpy
p=runpy.run_path('compatibility.py')
report=dict(architecture='x86_64',package='dpkg',version=p['VERSION'],desktop='ubuntu:GNOME',session='x11')
assert p['classify'](report)==[]
for k,v in [('architecture','aarch64'),('package','rpm'),('version','other'),('desktop','KDE'),('session','wayland')]:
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
