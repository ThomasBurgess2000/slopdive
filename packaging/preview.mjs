// Local, opt-in preview. Every build input comes from the distribution
// manifest or this user's existing, supported system package.
import {homedir, tmpdir} from 'node:os';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {treeHash,verify} from './integrity.mjs';
import {patchStagedHost,boundedDigest} from './host-patch.mjs';
import {patchPreflightRenderer} from './renderer-patch.mjs';
import {launch} from './native-launch.mjs';
import {acquireRuntimeOperationLock} from '../runtime-operation-lock.mjs';
import workers from '../helpers/worker-paths.cjs';

const dir=dirname(fileURLToPath(import.meta.url)),bundle=dirname(dir);
const home=fs.realpathSync(homedir());
const app='/usr/lib/chatgpt', version='26.1215.22330',sourceCommit='@@SOURCE_COMMIT@@';
const root=join(home,'.slopdive-preview'),buildRoot=join(root,'app'),profile=join(root,'profile');
const marker='slopdive-preview/v1\n';
const packageId={name:'chatgpt',version,architecture:'amd64'};
const digest=s=>createHash('sha256').update(s).digest('hex');
const read=path=>fs.readFileSync(path,'utf8');
const exists=p=>!!fs.lstatSync(p,{throwIfNoEntry:false});
const run=(exe,args,extra={})=>execFileSync(exe,args,{encoding:'utf8',timeout:30000,...extra});
const pin={
 'ChatGPT':'3099eb5d61c10911e145c3ac0e02d9f33ed360e621ee91194036fdc7eda7fe4d',
 'resources/app.asar':'752afc6c3b68b8576cfb07b4b9025090d82663f4e66cb3411c2aba795c167d94',
 'resources/webview.asar':'b9e3f932130058078dcd0d9eb421c8212f2a6aedbcd3f748116015a1e1151c16'
};
function privateDirectory(p) {
  const s=fs.lstatSync(p);
  assert(s.isDirectory() && fs.realpathSync(p)===p && s.uid===process.getuid() && !(s.mode&0o077),
    'Expected a private, user-owned directory at '+p);
}
function ownRoot(make=false){
  if(!exists(root)) {
    if(!make)return false;
    fs.mkdirSync(root,{mode:0o700});
    fs.writeFileSync(join(root,'owner'),marker,{flag:'wx',mode:0o600});
  }
  privateDirectory(root);
  const flag=join(root,'owner');
  assert(fs.lstatSync(flag).isFile() && read(flag)===marker,'Unrelated directory at '+root);
  if(exists(profile))privateDirectory(profile);
  return true;
}
async function assertBase() {
  assert(process.platform==='linux' && process.arch==='x64','Only Linux amd64 is tested');
  const actual=run('/usr/bin/dpkg-query',['-W','-f='+'$'+'{Status} '+'$'+'{Version} '+'$'+'{Architecture}','chatgpt']).trim();
  assert.equal(actual,'install ok installed '+version+' amd64','Unsupported ChatGPT package: '+actual);
  assert.equal(fs.realpathSync(app),app);
  for(const [name,hash] of Object.entries(pin)){
    const p=join(app,name);
    assert(fs.lstatSync(p).isFile() && fs.realpathSync(p)===p && await boundedDigest(p)===hash,
      'Unsupported upstream file: '+name+'. No installation attempted.');
  }
  assert.equal(JSON.parse(read(join(app,'resources/linux-package-metadata.json'))).version,version);
}
const iceDeb=process.env.SKYDIVE_ICE_DEB;
function addICE(target,tmp) {
  if(!iceDeb)return;
  assert(fs.lstatSync(iceDeb).isFile() && fs.lstatSync(iceDeb).size===19466,'Expected the original Ubuntu gstreamer1.0-nice package');
  const dest=join(tmp,'ice');
  // Extract a verified copy without root and without running maintainer scripts.
  const copy=join(tmp,'verified.deb');
  const data=fs.readFileSync(iceDeb);
  assert.equal(digest(data),'bb0db77e4e70372d3b0a9e1dd8c2bb7095ac765e5b3af3569fd7f73ec4f31065','Wrong optional Ubuntu ICE package');
  fs.writeFileSync(copy,data,{flag:'wx',mode:0o600});
  run('/usr/bin/dpkg-deb',['-x',copy,dest]);
  const src=join(dest,'usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstnice.so');
  assert.equal(digest(fs.readFileSync(src)),'46714fa16066feca125028908b481c5234ba64897eb649f553d24503247dc400');
  fs.copyFileSync(src,join(target,'connection/libgstnice.so'),fs.constants.COPYFILE_EXCL);
  fs.rmSync(copy);fs.rmSync(dest,{recursive:true});
}
function media() {
  const tmp=fs.mkdtempSync(join(tmpdir(),'skydive-compat-'));
  try{
    const modules=join(tmp,'modules');
    fs.cpSync(join(bundle,'helpers'),modules,{recursive:true});
    addICE(modules,tmp);
    const env={HOME:tmp,PATH:'/usr/bin:/bin',LANG:'C.UTF-8',GST_REGISTRY:'/dev/null',GST_REGISTRY_FORK:'no',OPENBLAS_NUM_THREADS:'1'};
    run('/usr/bin/python3',['-IB','-c',[
      'import gi, numpy, PIL, ctypes',
      'for api in ("Gst","GstWebRTC","GstSdp","GstAudio","GstVideo","GstRtp"): gi.require_version(api,"1.0")',
      'gi.require_version("Gtk","3.0")',
      'from gi.repository import Gst, Gtk, Gio, Gdk, GdkPixbuf',
      'ctypes.CDLL("libxkbcommon.so.0")',
      'Gst.init(None)',
      'assert Gst.ElementFactory.find("nicesrc") is not None or __import__("pathlib").Path("connection/libgstnice.so").is_file(), "Missing gstreamer1.0-nice."'
    ].join('\n')],{cwd:modules,env,stdio:['ignore','pipe','pipe']});
    run('/usr/bin/python3',['-IB','native-check.py'],{cwd:modules,env,stdio:['ignore','pipe','pipe']});
    assert(/\bflite\b/.test(run('/usr/bin/ffmpeg',['-hide_banner','-filters'],{env})),'Missing FFmpeg flite filter');
  } catch(e) {
    const message=String(e.stderr??e.message).trim().split('\n').at(-1);
    throw Error('Media check failed. '+message.replace(/^AssertionError: /,'')+' See the dependency list in README.md.');
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}
function checkFiles() {
  const listed=new Set(read(join(bundle,'SHA256SUMS')).trim().split('\n').map(s=>s.slice(66)));
  function walk(p,rel='') {
    for(const e of fs.readdirSync(p,{withFileTypes:true})){
      const n=rel+e.name;
      if(e.isDirectory())walk(join(p,e.name),n+'/');
      else assert(e.isFile() && (n==='SHA256SUMS'||listed.delete(n)),'Unlisted or linked file: '+n);
    }
  }
  walk(bundle);
  assert.equal(listed.size,0,'Incomplete package');
}
function currentId() {
  privateDirectory(buildRoot);
  const ids=fs.readdirSync(buildRoot);
  assert(ids.length===1 && /^[a-f0-9]{64}$/.test(ids[0]),'Unexpected application folder');
  return ids[0];
}
async function prepare(){
  if(exists(buildRoot)) {
    console.log('A separate preview already exists. Use doctor, run or remove. No overwrite.');
    return;
  }
  const s=fs.statfsSync(root);
  assert(s.bavail*s.bsize>=3*1024**3,'3 GiB free space required on the home drive');
  const staging=fs.mkdtempSync(join(root,'.stage-'));
  try {
    const tmp=join(staging,'candidate'),runtime=join(tmp,'runtime'),resources=join(runtime,'resources');
    fs.mkdirSync(tmp,{mode:0o700});
    console.log('Checking and copying the local desktop package...');
    const baseHash=await treeHash(app);
    fs.cpSync(app,runtime,{recursive:true,preserveTimestamps:true});
    assert.equal(await treeHash(runtime),baseHash,'Incomplete copy');
    fs.copyFileSync(join(dir,'skydive-entry.cjs'),join(resources,'skydive-entry.cjs'),fs.constants.COPYFILE_EXCL);
    console.log('Applying the launcher and controls inside the new copy...');
    const host=await patchStagedHost(join(resources,'app.asar'),{preflight:true,launcher:true,desktop:true});
    const view=await patchPreflightRenderer(join(resources,'webview.asar'),true,true);
    assert.equal(host.syntax.checkedPaths.length,1);
    assert.equal(view.checkedPaths.length,3);
    const helpers=join(resources,'skydive-linux');
    assert(!exists(helpers));
    fs.cpSync(join(bundle,'helpers'),helpers,{recursive:true});
    addICE(helpers,staging);
    const manifest={schema:1,package:packageId,sourceCommit,baseHash,host:host.syntax.checkedPaths,
      webview:view.checkedPaths,...workers.files(helpers),tree:await treeHash(runtime)};
    const data=JSON.stringify(manifest,null,2)+'\n',id=digest(data);
    fs.writeFileSync(join(tmp,'release.json'),data,{mode:0o600,flag:'wx'});
    await verify(tmp,id,{media:true});
    await assertBase();
    assert.equal(await treeHash(app),baseHash,'Desktop package changed during setup');
    fs.renameSync(tmp,join(staging,id));
    assert(!exists(buildRoot));
    fs.renameSync(staging,buildRoot);
    console.log('Ready. Run ./slopdive run to sign in to the isolated copy.');
  } finally {
    if(exists(staging))fs.rmSync(staging,{recursive:true,force:true});
  }
}
async function main() {
  const command=process.argv[2];
  assert(process.getuid()!==0,'Do not use sudo');
  assert(['check','prepare','doctor','run','smoke','remove'].includes(command),'Use ./slopdive help');
  checkFiles();
  if(command==='remove' && !ownRoot())return console.log('Nothing installed.');
  if(command!=='remove'){
    await assertBase();
    console.log('Supported local ChatGPT package '+version+' · Linux amd64');
    if(command==='check'||command==='prepare')media();
    if(command==='check'){
      ownRoot();
      console.log('Media checks passed. No installation or sign-in performed.');
      if(!process.env.DISPLAY || process.env.XDG_SESSION_TYPE!=='x11')console.log('Use GNOME on X11 for the live test.');
      return;
    }
  }
  assert(ownRoot(command==='prepare'),'Run ./slopdive prepare first.');
  const lock=await acquireRuntimeOperationLock(root,{operation:command,timeoutMs:0});
  try{
    if(command==='prepare')return await prepare();
    if(command==='remove' && !exists(buildRoot))return console.log('No installed preview app.');
    const id=currentId(),candidate=join(buildRoot,id),runtime=join(candidate,'runtime');
    privateDirectory(candidate);
    const record=workers.record(buildRoot,id);
    assert.equal(record.sourceCommit,sourceCommit,'Different preview installed. Keep its matching launcher.');
    if(command==='remove'){
      assert(!exists(join(profile,'electron/SingletonLock')),'Quit the preview app before removing it.');
      run('/usr/bin/gio',['trash','--',buildRoot]);
      console.log('Preview application sent to Trash. The separate profile was retained.');
      return;
    }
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
    assert(process.env.DISPLAY && process.env.XDG_SESSION_TYPE==='x11','Use a GNOME X11 session for this preview.');
    await launch(runtime,profile,{id});
  }finally{await lock.release();}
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
