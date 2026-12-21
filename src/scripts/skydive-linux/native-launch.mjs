import {randomUUID} from "node:crypto";
import {existsSync,lstatSync,readFileSync,realpathSync} from "node:fs";
import {mkdir, readFile, rm} from "node:fs/promises";
import {basename,dirname,isAbsolute,join} from "node:path";
import {diagnosticLog} from "./diagnostic-log.mjs";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";

// Ubuntu can deny Chromium's unprivileged namespace sandbox to apps outside
// distro package paths. Chromium also supports Chrome's stock sandbox helper.
// Only refer to the existing root-owned one. Never copy or chmod a helper.
export function packagedSandbox() {
  const path="/opt/google/chrome/chrome-sandbox";
  try {
    const file=lstatSync(path);
    if(file.isFile() && file.uid===0 && (file.mode & 0o7777)===0o4755 && realpathSync(path)===path)
      return path;
  }catch(e){if(e.code!=="ENOENT")throw e;}
}

function configDirectory(session) {
  const config=session.XDG_CONFIG_HOME;
  return config && isAbsolute(config) ? config : session.HOME && join(session.HOME,".config");
}

// KWin publishes one scale for the XWayland desktop, even with mixed-DPI
// outputs. Read the host setting before switching to the private profile.
function xwaylandScale(session) {
  const base=configDirectory(session);
  if (!base || session.SLOPDIVE_HIDPI==="0") return;
  try {
    const file=join(base,"kwinrc");
    const info=lstatSync(file);
    if (!info.isFile() || info.size>1024*1024) return;
    let xwayland=false;
    for (const line of readFileSync(file,"utf8").split("\n")) {
      if (line.trimStart().startsWith("[")) xwayland=line.trim()==="[Xwayland]";
      if (!xwayland) continue;
      const match=/^\s*Scale\s*=\s*(\d+(?:\.\d+)?)\s*$/.exec(line);
      if (match) {
        const scale=Number(match[1]);
        return scale>1 && scale<=4 ? scale : undefined;
      }
    }
  } catch {
    // Missing or unreadable settings leave toolkit defaults intact.
  }
}

// Read user choices once per app launch, before switching HOME to the
// private profile. Explicit setup opts into the local voice, and an
// explicit showMabelButton setting always takes precedence.
function launchFlags(session, profile) {
  const base=configDirectory(session);
  let settings;
  if (base) {
    try {
      const file=join(base,"slopdive","config.json");
      const info=lstatSync(file);
      settings=info.isFile() && info.size<=16384 ? JSON.parse(readFileSync(file,"utf8")) : null;
    } catch(error){if(error.code!=="ENOENT")settings=null;}
  }
  const root=profile ? dirname(profile) : session.HOME && join(session.HOME,".slopdive-preview");
  const automatic=settings===undefined ||
    (settings && typeof settings==="object" && !Array.isArray(settings) && !Object.hasOwn(settings,"showMabelButton"));
  const override=session.SKYDIVE_PREVIEW_DEBUG;
  return {
    showMabelButton:settings?.showMabelButton===true ||
      Boolean(automatic && root && existsSync(join(root,"mabel/.slopdive-voice-v1"))),
    debugLogging:override===undefined ? settings?.debugLogging===true : override==="1",
  };
}

export async function showMabelButton(session=process.env) {
  return launchFlags(session).showMabelButton;
}

// Launch the verified copy directly. Keep Chromium's normal sandbox and
// give each channel a separate profile. This is not a whole-system sandbox.
export function launchPlan(runtime,home,nonce,session=process.env,{offline=false,preview=false}={}) {
  if (!session.DISPLAY || !session.XDG_RUNTIME_DIR || !session.DBUS_SESSION_BUS_ADDRESS)
    throw Error("Run from the graphical Linux desktop session");
  const env={PATH:"/usr/local/bin:/usr/bin:/bin",LANG:"C.UTF-8", HOME:home,
    CODEX_HOME:join(home,".codex"), CODEX_SQLITE_HOME:join(home,".codex"),
    CODEX_ELECTRON_USER_DATA_PATH:join(home,"electron"),
    XDG_CACHE_HOME:join(home,".cache"),XDG_CONFIG_HOME:join(home,".config"),
    XDG_DATA_HOME:join(home,".local/share"),XDG_STATE_HOME:join(home,".local/state"),
    CONDUX_SKYDIVE_RUN:nonce};
  for(const k of ["DISPLAY","XAUTHORITY","XDG_RUNTIME_DIR","DBUS_SESSION_BUS_ADDRESS",
    "XDG_SESSION_TYPE","XDG_CURRENT_DESKTOP","USER","LOGNAME","LANG","LC_ALL","PULSE_SERVER","WAYLAND_DISPLAY"])
    if(session[k])env[k]=session[k];
  const flags=offline || preview ? undefined : launchFlags(session,home);
  if(flags?.debugLogging)env.CONDUX_SKYDIVE_DEBUG="1";
  const helper=packagedSandbox();
  if(helper)env.CHROME_DEVEL_SANDBOX=helper;
  const app=join(runtime,"ChatGPT");
  const args=offline ? ["--user","--map-current-user","--net","--",app] : [];
  args.push("--condux-skydive-linux","--no-first-run","--user-data-dir="+env.CODEX_ELECTRON_USER_DATA_PATH);
  if(!offline && !preview && session.XDG_SESSION_TYPE==="wayland" && session.XDG_CURRENT_DESKTOP==="KDE") {
    args.push("--ozone-platform=x11");
    const scale=xwaylandScale(session);
    if (scale) {
      args.push(`--force-device-scale-factor=${scale}`);
      // GTK 3 only accepts integer window scales. Keep this local to GTK
      // helpers so Electron doesn't also inherit a second scale factor.
      const gtk=Math.round(scale);
      if (gtk>1) env.SLOPDIVE_GTK_SCALE=String(gtk);
    }
  }
  // Keep the existing default for normal launches and disposable checks.
  if (!offline && !preview && session.SLOPDIVE_SIZE) {
    const sizes = ["1280x720", "1920x1080", "2560x1440", "1280x520", "1920x780", "2560x1040"];
    if (!sizes.includes(session.SLOPDIVE_SIZE)) throw Error("Unsupported SLOPDIVE_SIZE");
    env.SLOPDIVE_SIZE = session.SLOPDIVE_SIZE;
  }
  if(offline||preview){
    env.XDG_RUNTIME_DIR=join(home,"run");
    delete env.WAYLAND_DISPLAY;
    delete env.PULSE_SERVER;
    args.push("--disable-gpu","--disable-background-networking");
  }
  return {command:offline?"/usr/bin/unshare":app,args,env,buttonRequested:flags?.showMabelButton===true};
}

export async function launch(runtime,profile,options={}) {
  let trial=false;
  for (;;) {
    const result=await launchOnce(runtime,profile,options);
    trial=result.trial || trial;
    if (!result.restart) return trial;
    // Keep the existing operation lock, release and private profile. Only
    // the supervisor can choose a path. Reverify before every fresh process.
    await options.verifyRestart();
  }
}

async function launchOnce(runtime,profile,{offline=false,preview=false,id=basename(dirname(runtime)),verifyRestart}) {
  const check=offline||preview;
  await mkdir(profile,{recursive:true,mode:0o700});
  const stat=lstatSync(profile);
  if(!stat.isDirectory() || stat.uid!==process.getuid() || (stat.mode&0o077) || realpathSync(profile)!==profile)
    throw Error("Invalid Skydive profile");

  const nonce=randomUUID();
  const {command,args,env,buttonRequested}=launchPlan(runtime,profile,nonce,process.env,{offline,preview});
  env.CONDUX_SKYDIVE_RELEASE=id;
  const supervised=!check && typeof verifyRestart==="function";
  if (supervised) env.CONDUX_SKYDIVE_RESTART="1";
  env.CONDUX_SKYDIVE_CHANNEL=check?"check":basename(profile)==="canary-profile"?"canary":basename(profile)==="stable-profile"?"stable":"preview";
  const log=env.CONDUX_SKYDIVE_DEBUG==="1" ? diagnosticLog(profile,id,nonce.slice(0,8)) : null;
  // A single preview kit serves both layouts. The ordinary path never
  // needs the optional worker, synthesizers or private artwork.
  let voice;
  const optional=env.CONDUX_SKYDIVE_CHANNEL==="canary" || env.CONDUX_SKYDIVE_CHANNEL==="preview";
  if(optional && supervised && buttonRequested &&
      existsSync(join(dirname(profile),"mabel/scene/galaxy.png"))){
    try {
      const {supervise}=await import("./mabel-host.mjs");
      voice=await supervise(profile,runtime,id,log?.write);
      env.CONDUX_SKYDIVE_MABEL=voice.path;
      env.CONDUX_MABEL_BUTTON="1";
    } catch {
      log?.write("mabel-unavailable");
    }
  }
  const child=spawn(command,args,{stdio:["ignore","pipe","pipe"],env,cwd:profile});
  let attached=false,rendered=false,errors=[],restart=false;
  let stop;
  const capture = (line) => {
    log?.receive(line);
    if(line.includes("CONDUX_SKYDIVE_HOST_ATTACHED"))log?.write("host-attached");
    if(line.includes("CONDUX_SKYDIVE_RENDERER_READY"))log?.write("sandbox-ready");
    if(line.includes("CONDUX_SKYDIVE_SANDBOX "))log?.write("renderer-check-failed");
    if(line.includes("CONDUX_SKYDIVE_HOST_ATTACHED"))attached=true;
    if(line.includes("CONDUX_SKYDIVE_RENDERER_READY"))rendered=true;
    if(check && attached && rendered && !stop)stop=setTimeout(()=>child.kill("SIGTERM"),750);
    if(check && line.includes("CONDUX_SKYDIVE_SANDBOX")) console.error(line.slice(0,460));
    if(/^(unshare:|Error: |TypeError: |SyntaxError: |ReferenceError: |.*FATAL:|.*Failed to move to new namespace)/.test(line))
      errors=errors.slice(-3).concat(line.slice(0,200));
  };
  createInterface({input:child.stderr}).on("line",capture);
  createInterface({input:child.stdout}).on("line",line=>{
    if (supervised && attached && rendered && line==="CONDUX_SKYDIVE_RESTART "+nonce) {
      restart=true;
      return;
    }
    capture(line);
  });
  const timeout=check?setTimeout(()=>child.kill("SIGTERM"),60000):null;
  const result=await new Promise((resolve,reject)=>{
    child.once("error",reject);
    child.once("close",(code,signal)=>resolve({code,signal}));
  }).finally(async()=>{clearTimeout(timeout);clearTimeout(stop);await voice?.close();});
  if (restart && result.code===0) log?.write("app-restart");
  log?.write("app-exit",result);
  await log?.close();
  console.log("Host attached:",attached,"Sandboxed renderer handshake:",rendered);
  if(!attached || !rendered || (result.code!==0 && !(check && result.signal==="SIGTERM"))) {
    if(check)console.error(errors.join("\n"));
    throw Error("Canary launch did not complete normally ("+(result.signal??result.code)+")");
  }
  if(check)return {trial:false,restart:false};
  return {trial:await readTrial(profile,nonce,id),restart};
}

async function readTrial(profile,nonce,id) {
  const receipt=join(profile,".skydive-trial-"+nonce);
  try {
    const evidence=await readFile(receipt,"utf8");
    if(evidence==="desktop-live-closed\n")return id; // original single-package builds
    return /^desktop-live-closed ([0-9a-f]{64})\n$/.exec(evidence)?.[1]??false;
  }
  catch (e){if(e.code!=="ENOENT")throw e;return false;}
  finally {await rm(receipt,{force:true});}
}
