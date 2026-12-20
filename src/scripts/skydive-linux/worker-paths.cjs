"use strict";
// One immutable shell may serve several independently checked helper builds.
// Environment and channel selection supply IDs only, never executable paths.
const fs=require("node:fs");
const {join,resolve,basename}=require("node:path");
const {createHash}=require("node:crypto");

function files(dir) {
  const js=createHash("sha256"), all=createHash("sha256");
  function visit(relative) {
    const item=join(dir,relative);
    const info=fs.lstatSync(item);
    if(info.isDirectory()){
      for(const name of fs.readdirSync(item).sort())visit(join(relative,name));
      return;
    }
    if(!info.isFile()||info.nlink!==1)throw Error("Unexpected linked Skydive component");
    const fingerprint=JSON.stringify([relative,info.mode,info.size,createHash("sha256").update(fs.readFileSync(item)).digest("hex")]);
    all.update(fingerprint);
    // The observer and in-process code are only replaced on app restart.
    if((!relative.endsWith(".py") && !relative.endsWith(".so") && !relative.includes(".so.")) ||
       relative==="portal-watch.py")js.update(fingerprint);
  }
  visit("");
  return {helpers:all.digest("hex"),bridge:js.digest("hex")};
}

function record(root,id){
  if(typeof id!=="string" || !/^[a-f0-9]{64}$/.test(id))throw Error("Bad Skydive release ID");
  const dir=join(root,id), file=join(dir,"release.json");
  if(fs.realpathSync(dir)!==dir || !fs.lstatSync(file).isFile())throw Error("Unexpected release path");
  const bytes=fs.readFileSync(file);
  if(createHash("sha256").update(bytes).digest("hex")!==id)throw Error("Changed Skydive release");
  const meta=JSON.parse(bytes);
  if(meta.schema!==1)throw Error("Unknown Skydive release");
  return meta;
}

function location(resources,id){
  const base=resolve(resources,"../.."),root=resolve(base,"..");
  const meta=record(root,id);
  if((meta.shell??id)!==basename(base))throw Error("Skydive shell mismatch");
  const dir=join(root,id,"runtime/resources/skydive-linux");
  if(fs.realpathSync(dir)!==dir)throw Error("Unexpected helper directory");
  return {id,root,meta,dir};
}

function checked(choice) {
  const current=files(choice.dir);
  if(choice.meta.helpers!==current.helpers || choice.meta.bridge!==current.bridge)
    throw Error("Skydive components changed after preparation");
  return choice;
}

function select(resources,launchId,requestedId){
  const launched=location(resources,launchId);
  if(!requestedId || launchId===requestedId)return checked(launched);
  const requested=record(launched.root,requestedId);
  if((requested.shell??requestedId)!==(launched.meta.shell??launchId) ||
     requested.bridge!==launched.meta.bridge || requested.shellKey!==launched.meta.shellKey)
    throw Error("Restart Skydive Canary for the new application code");
  return checked(location(resources,requestedId));
}

let selected;
function startCall() {
  const {CONDUX_SKYDIVE_RELEASE:id,CONDUX_SKYDIVE_CHANNEL:channel}=process.env;
  if(!id || process.type!=="browser")return;
  const root=resolve(process.resourcesPath,"../../..");
  const requested=channel==="canary"?JSON.parse(fs.readFileSync(join(root,"channels.json"),"utf8")).canary:id;
  selected=select(process.resourcesPath,id,requested);
  if (!selected) throw Error("No verified native workers");
  console.log("CONDUX_SKYDIVE_WORKER "+selected.id);
  return selected;
}
function worker(){return selected;}
function entry() {
  return select(process.resourcesPath,process.env.CONDUX_SKYDIVE_RELEASE).dir;
}
// A single frame in anonymous tmpfs per child. No pixel data is written
// until the directory entry is gone. Each frame is acknowledged before reuse.
function frameSlot() {
  const path = join("/dev/shm", "slopdive-" + require("node:crypto").randomUUID());
  const fd = fs.openSync(path, "wx+", 0o600);
  try {
    fs.unlinkSync(path);
    fs.ftruncateSync(fd, frameBytes);
    return fd;
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}
const [width, height] = (process.env.SLOPDIVE_SIZE || "640x360").split("x").map(Number);
const frameBytes = width * height * 3 / 2;
module.exports={files,record,select,worker,startCall,entry,location,frameBytes,frameSlot};
