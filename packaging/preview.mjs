// Executed by the verified Node from the pinned package.
import {homedir} from 'node:os';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {treeHash,verify} from './integrity.mjs';
import {patchStagedHost} from './host-patch.mjs';
import {patchPreflightRenderer} from './renderer-patch.mjs';
import {launch} from './native-launch.mjs';
import workers from '../helpers/worker-paths.cjs';

const dir=dirname(fileURLToPath(import.meta.url)),bundle=dirname(dir);
const home=fs.realpathSync(homedir());
const sourceCommit='@@SOURCE_COMMIT@@';
const root=join(home,'.slopdive-preview'),buildRoot=join(root,'app'),profile=join(root,'profile');
const pin=JSON.parse(fs.readFileSync(join(dir,'upstream.json'),'utf8'));
const digest=s=>createHash('sha256').update(s).digest('hex');
const exists=p=>!!fs.lstatSync(p,{throwIfNoEntry:false});
const run=(exe,args,extra={})=>execFileSync(exe,args,{encoding:'utf8',timeout:30000,...extra});
function currentId() {
  const ids=fs.readdirSync(buildRoot);
  assert(ids.length===1 && /^[a-f0-9]{64}$/.test(ids[0]),'Unexpected application folder');
  return ids[0];
}
async function prepare(staging) {
  assert(dirname(staging)===root && staging.startsWith(join(root,'.stage-')));
  const tmp=join(staging,'candidate'),runtime=join(tmp,'runtime'),resources=join(runtime,'resources');
  assert.equal(process.execPath,join(resources,'node'));
  console.log('Checking the extracted desktop and applying both patches…');
  const baseHash=await treeHash(runtime);
  fs.copyFileSync(join(dir,'skydive-entry.cjs'),join(resources,'skydive-entry.cjs'),fs.constants.COPYFILE_EXCL);
  const host=await patchStagedHost(join(resources,'app.asar'),{preflight:true,launcher:true,desktop:true});
  const view=await patchPreflightRenderer(join(resources,'webview.asar'),true,true);
  assert.equal(host.syntax.checkedPaths.length,1);
  assert.equal(view.checkedPaths.length,3);
  const helpers=join(resources,'skydive-linux');
  assert(!exists(helpers));
  fs.cpSync(join(bundle,'helpers'),helpers,{recursive:true});
  const plugin=join(staging,'libgstnice.so');
  if(exists(plugin))fs.renameSync(plugin,join(helpers,'connection/libgstnice.so'));
  const manifest={schema:1,package:pin.package,packageSHA256:pin.sha256,sourceCommit,baseHash,host:host.syntax.checkedPaths,
    webview:view.checkedPaths,...workers.files(helpers),tree:await treeHash(runtime)};
  const data=JSON.stringify(manifest,null,2)+'\n',id=digest(data);
  fs.writeFileSync(join(tmp,'release.json'),data,{mode:0o600,flag:'wx'});
  await verify(tmp,id,{media:true});
  const verified=join(staging,'verified');
  fs.mkdirSync(verified,{mode:0o700});
  fs.renameSync(tmp,join(verified,id));
}
async function main() {
  const command=process.argv[2];
  assert(process.getuid()!==0,'Do not use sudo');
  if(command==='prepare')return prepare(process.argv[3]);
  assert(['doctor','run','smoke','remove'].includes(command),'Use ./slopdive help');
  const id=currentId(),candidate=join(buildRoot,id),runtime=join(candidate,'runtime');
  const record=workers.record(buildRoot,id);
  assert.equal(record.sourceCommit,sourceCommit,'Different preview installed. Keep its matching launcher.');
  if(command==='remove'){
    assert(!exists(join(profile,'electron/SingletonLock')),'Quit the preview app before removing it.');
    run('/usr/bin/gio',['trash','--',buildRoot]);
    console.log('Preview application sent to Trash. The separate profile was retained.');
    return;
  }
  assert.equal(record.packageSHA256,pin.sha256,'Different desktop package');
  assert.deepEqual(record.package,pin.package);
  await verify(candidate,id,{launch:command!=='doctor'});
  if(command==='doctor')return console.log('Preview verified: '+id.slice(0,16));
  if(command==='smoke'){
    const test=fs.mkdtempSync(join(root,'.smoke-'));
    try{
      fs.mkdirSync(join(test,'run'),{mode:0o700});
      run('/usr/bin/xvfb-run',['-a','-s','-screen 0 1280x800x24 -nolisten tcp',
        '/usr/bin/dbus-run-session','--',process.execPath,fileURLToPath(import.meta.url),'--isolated',test],
        {timeout:90000,stdio:'inherit',env:{HOME:test,PATH:'/usr/bin:/bin',LANG:'C.UTF-8',
           USER:process.env.USER,LOGNAME:process.env.LOGNAME,XDG_RUNTIME_DIR:join(test,'run')}});
    }finally{fs.rmSync(test,{recursive:true,force:true});}
    return;
  }
  const session=process.env;
  const kde=session.XDG_SESSION_TYPE==='wayland' && session.XDG_CURRENT_DESKTOP==='KDE';
  assert(session.DISPLAY && (session.XDG_SESSION_TYPE==='x11' || kde),
    'Use X11 or KDE Wayland with XWayland.');
  if(kde){
    assert(session.WAYLAND_DISPLAY && session.XDG_RUNTIME_DIR && session.DBUS_SESSION_BUS_ADDRESS,
      'Missing Wayland session');
    assert(fs.statSync(join(session.XDG_RUNTIME_DIR,'pipewire-0')).isSocket(),'Missing PipeWire');
    run('/usr/bin/xdpyinfo',[]);
    run('/usr/bin/kscreen-doctor',['-j']);
  }
  await launch(runtime,profile,{id,verifyRestart:()=>verify(candidate,id,{launch:true})});
}
async function smoke(){
  const test=process.argv[3];
  assert(test===home && /^\.smoke-[a-zA-Z0-9]{6}$/.test(test.split('/').at(-1)) &&
    dirname(test).endsWith('/.slopdive-preview') && process.env.XAUTHORITY?.includes('/xvfb-run.'));
  const apps=join(dirname(test),'app');
  const [id]=fs.readdirSync(apps);
  assert(/^[a-f0-9]{64}$/.test(id));
  await verify(join(apps,id),id,{launch:true});
  await launch(join(apps,id,'runtime'),home,{id,offline:true});
}
try {await (process.argv[2]==='--isolated'?smoke():main());}
catch(e){console.error('Slopdive:',e.message);process.exitCode=1;}
