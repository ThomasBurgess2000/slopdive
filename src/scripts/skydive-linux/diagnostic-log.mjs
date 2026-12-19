import {createWriteStream,constants as F,existsSync,fstatSync,openSync,closeSync,renameSync} from "node:fs";
import {join} from "node:path";
import schema from "./native-trace.cjs";

// The launcher owns the writer. File I/O stays off the audio and session threads.
export function diagnosticLog(profile,build,run) {
  const file=join(profile,"skydive-debug.jsonl");
  function open() {
    const fd=openSync(file,F.O_WRONLY|F.O_CREAT|F.O_APPEND|F.O_NOFOLLOW|F.O_NONBLOCK,0o600);
    const stat=fstatSync(fd);
    if(!stat.isFile() || stat.nlink!==1 || stat.uid!==process.getuid() || stat.mode&0o077) {
      closeSync(fd);
      throw Error("Expected a private Skydive log");
    }
    return {fd,size:stat.size};
  }
  let {fd,size}=open();
  if(size>16*1024*1024 && existsSync(file)){
    closeSync(fd);
    renameSync(file,file+".previous");
    ({fd}=open());
  }
  const out=createWriteStream(file,{fd,autoClose:true});
  out.on("error",e=>console.warn("Skydive diagnostic file unavailable:",e.code));
  const start=performance.now();
  function write(stage,fields={}) {
    const data=schema.event(stage,fields);
    if(!data || out.destroyed || out.writableLength>1048576)return;
    const row={time:new Date().toISOString(),build,run,elapsedMs:Math.round(performance.now()-start),...data};
    out.write(JSON.stringify(row)+"\n");
    if(!["audio","data-channel","verified-video","availability","preflight","portal-current"].includes(stage)) {
      const notes=[data.type,data.result,data.cause,data.reason,data.state,
        data.usedPercent==null?null:data.usedPercent+"%",data.errorId].filter(Boolean);
      console.log("[Skydive "+row.time.slice(11,19)+"]",stage,...notes);
    }
  }
  console.log("Local diagnostics:",file);
  console.log("Full service errors:",join(profile,"skydive-errors.jsonl"));
  write("launch");
  return {write,receive(line) {
    const selected=/^CONDUX_SKYDIVE_WORKER ([0-9a-f]{64})$/.exec(line);
    if(selected){
      build=selected[1];
      write("worker-selected");
      return;
    }
    if(!line.startsWith(schema.prefix)||line.length>2048)return;
    try{
      const data=JSON.parse(line.slice(schema.prefix.length));
      write(data.stage,data);
    }catch{ /* ignore malformed output */ }
  },close(){return new Promise(resolve=>out.end(resolve));}};
}

// Diagnostics describe observed events only. A successful portal submission
// cannot confirm what happened in the target application.
export function summarise(rows,build) {
  let submitted=0,shown=0,attempts=0,closed=0,failures=0;
  for(const row of rows) {
    if(row?.build!==build)continue;
    if(row.stage==="open-portal")attempts++;
    if(row.stage==="submitted")submitted++;
    if(row.stage==="label-shown")shown++;
    if(["display-timeout","desktop-error","input-failed","rejected","unsupported","invalid-event","peer-failed",
        "renderer-check-failed","audio-transport-ended","unmatched-picture","label-failed",
        "mic-unavailable","no-response","not-sent"].includes(row.stage) ||
       /^http-[45]/.test(row.stage) || (row.stage==="data-channel" && row.type==="error") ||
       (row.stage==="app-exit" && row.code!==0) ||
       (row.stage==="peer-exit" && !row.ok) ||
       (row.stage==="session-end" && (!row.ok || !row.removed))) {
      failures++;
    }
    if(row.stage!=="session-end"||!row.ok||!row.removed||!row.frame||!row.microphone||!row.action)continue;
    closed++;
  }
  return {attempts,submitted,shown,closed,failures};
}

export async function readDiagnostics(root,build,channel="canary") {
  if(channel!=="canary" && channel!=="stable")throw Error("Unknown Skydive channel");
  const {readFile}=await import("node:fs/promises");
  const main=join(root,channel+"-profile","skydive-debug.jsonl");
  const rows=[];
  for(const file of [main+".previous",main]){
    let text;
    try{text=await readFile(file,"utf8");}catch(e){if(e.code==="ENOENT")continue;throw e;}
    for(const line of text.split("\n")) {
      if(!line || line.length>3000)continue;
      try{const row=JSON.parse(line);if(row?.build===build)rows.push(row);}catch{/* incomplete write */}
    }
  }
  return {summary:summarise(rows,build),last:rows.at(-1)?.stage};
}
