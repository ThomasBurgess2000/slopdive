"use strict";
const fs = require("node:fs");
const {join} = require("node:path");
const {randomUUID} = require("node:crypto");
// Only fixed diagnostic fields cross the process boundary. Never forward a
// command object, URL, label body, transcript, token, SDP or raw media here.
const prefix = "CONDUX_SKYDIVE_EVENT ";
const flags = ["visible", "removed", "restored", "matched", "accepted", "ok", "device",
  "frame", "microphone", "action", "hasReference", "focused", "ready", "available","hasCredits","typed"];
const counts = ["width","height","job","frames","blocks","peak","updates","bytes","dropped","batch",
  "line","code","status","ms","received","sent","rejected","commands","replies",
  "seconds","resetAt","usedPercent","threshold"];
const labels = ["phase","account","evaluation","eligibility","network","result","type",
  "cause","reason","component","during","state","signal","direction","operation","permission","errorId"];
const label = /^[a-zA-Z][a-zA-Z0-9._-]{0,74}$/;
function event(stage, detail={}) {
  if(typeof stage!=="string" || !label.test(stage))return;
  const e={stage};
  for (const key of flags) if(typeof detail[key]==="boolean") e[key]=detail[key];
  for (const key of counts) if(Number.isSafeInteger(detail[key])) e[key]=detail[key];
  for (const key of labels)
    if(typeof detail[key]==="string" && label.test(detail[key])) e[key]=detail[key];
  return e;
}
function trace(stage,detail){
  if(process.env.CONDUX_SKYDIVE_DEBUG!=="1")return;
  try{
    const e=event(stage,detail);
    if(e)console.log(prefix+JSON.stringify(e));
  }catch{ /* never keep a grant alive or take down a session for logging */ }
}
// Save the original UTF-8 text (including whitespace and unknown fields) at
// the receive boundary, before decoding can fail or retire the peer. Keep
// this independent of the launcher's line length and field allowlist.
function saveError(component,bytes,status) {
  if(process.env.CONDUX_SKYDIVE_DEBUG!=="1")return;
  const errorId="e-"+randomUUID();
  const info={component,errorId,status,bytes:bytes.length};
  let fd;
  try {
    const home=process.env.HOME, dir=fs.lstatSync(home);
    if(!dir.isDirectory() || dir.uid!==process.getuid() || dir.mode&0o077 ||
       fs.realpathSync(home)!==home)throw Error("Private profile required");
    const path=join(home,"skydive-errors.jsonl");
    const F=fs.constants;
    const open=()=>{
      fd=fs.openSync(path,F.O_WRONLY|F.O_CREAT|F.O_APPEND|F.O_NOFOLLOW|F.O_NONBLOCK,0o600);
      const s=fs.fstatSync(fd);
      if(!s.isFile() || s.nlink!==1 || s.uid!==process.getuid() || s.mode&0o077)
        throw Error("Private error log required");
      return s.size;
    };
    if(open()>=16*1024*1024){
      fs.closeSync(fd); fd=undefined;
      fs.renameSync(path,path+".previous");
      open();
    }
    const data=Buffer.from(bytes);
    const raw=data.toString("utf8");
    const row={time:new Date().toISOString(),build:process.env.CONDUX_SKYDIVE_RELEASE,
      run:process.env.CONDUX_SKYDIVE_RUN?.slice(0,8),...info,
      ...(Buffer.from(raw).equals(data)?{raw}:{base64:data.toString("base64")})};
    fs.writeFileSync(fd,JSON.stringify(row)+"\n");
    trace("service-error",info);
    return errorId;
  }catch(e){ trace("error-log-failed",{...info,reason:e.code}); }
  finally{ if(fd!==undefined)try{fs.closeSync(fd);}catch{} }
}

function errorWriter() {
  let status;
  return {
    status(value){status=value;},
    body(bytes){
      if(status<400 || status>599 || !Number.isInteger(status))return;
      saveError("admission",bytes,status);
      try{notifyLimit(JSON.parse(Buffer.from(bytes).toString("utf8")).error);}
      catch{ /* A non-JSON error is still recorded byte for byte. */ }
    },
  };
}

// The native desktop has a single microphone owner. Only notify the active
// call, and never pass arbitrary peer text to UI or across renderer IPC.
let limitListener, unavailableListener;
function onUnavailable(listener,signal) {
  if(signal.aborted)return;
  unavailableListener=listener;
  signal.addEventListener("abort",()=>{
    if(unavailableListener===listener)unavailableListener=undefined;
  },{once:true});
}
function notifyLimit(error) {
  // The service uses limit_exceeded for several unrelated limits.
  // Only classify the error here. Never display arbitrary peer text.
  const code=error?.code;
  if(code==="limit_exceeded" && error.type==="invalid_request_error"){
    const backlog=typeof error.message==="string" &&
      /^too many desktop commands are awaiting results\b/i.test(error.message);
    limitListener?.(backlog ? "command_backlog" : "request_limit");
  }else if(["limit_exceeded","rate_limit_exceeded"].includes(code))limitListener?.(code);
}
function onLimit(listener,signal) {
  if(signal.aborted)return;
  limitListener=listener;
  signal.addEventListener("abort",()=>{
    if(limitListener===listener)limitListener=undefined;
  },{once:true});
}
module.exports={prefix,event,trace,saveError,errorWriter,onLimit,onUnavailable};

// Ordinary frames contribute only the type and counts. The private error
// file is the sole exception and accepts inbound service errors only.
function channel(direction,bytes) {
  const info={direction,bytes:bytes.length,type:"binary"};
  try {
    if(bytes.length<=(1<<20)) {
      const frame=JSON.parse(bytes.toString("utf8"));
      if(typeof frame?.type==="string" && label.test(frame.type))info.type=frame.type;
      if(Array.isArray(frame?.updates))info.updates=frame.updates.length;
      if(frame?.type==="error"){
        info.reason=frame.error?.code;
        if(direction==="in"){
          info.errorId=saveError("data-channel",bytes);
          notifyLimit(frame.error);
          if(frame.error?.type==="service_unavailable_error")unavailableListener?.();
        }
      }
      if(frame?.type==="session.closed")info.reason=frame.reason;
    }
  }catch{ /* keep only the size */ }
  trace("data-channel",info);
}
module.exports.channel=channel;
