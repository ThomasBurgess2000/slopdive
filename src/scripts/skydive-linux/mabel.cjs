"use strict";

// Only the Mabel launcher supplies this private, per-process socket.
// No new renderer, input, session or network capability.
const {createConnection} = require("node:net");
function enabled(env = process.env) {
  return ["canary","preview"].includes(env.CONDUX_SKYDIVE_CHANNEL) &&
    /^\/[^\0\n]+\/mabel-[A-Za-z0-9]{6}\/speech$/.test(env.CONDUX_SKYDIVE_MABEL ?? "");
}

const token = /<\/?(?:expressive|fast)>/g;
function caption(text, preview = false) {
  const plain = text.replace(token, "");
  if (preview) {
    const at = plain.lastIndexOf("<");
    if (at >= 0 && ["<expressive>", "</expressive>", "<fast>", "</fast>"]
        .some(tag => tag.startsWith(plain.slice(at)))) return plain.slice(0, at);
  }
  return plain;
}

// The only speech source is an accepted, displayed computer.label. Parse
// the complete label atomically. Do not infer speech from unmarked text.
function spans(text) {
  if (typeof text !== "string" || text.length > 4096 || /[\0-\x1f]/.test(text)) return [];
  const parts = [];
  let mode, start;
  for (const match of text.matchAll(token)) {
    const tag = match[0];
    if (!mode && tag[1] !== "/") {
      mode = tag.slice(1,-1);
      start = match.index + tag.length;
    } else if (mode && tag === "</" + mode + ">") {
      const value = text.slice(start, match.index).trim();
      if (/[<>]/.test(value) || value.length > 320 || parts.length >= 12) return [];
      if (value) parts.push({mode, text:value});
      mode = undefined;
    } else return [];
  }
  return mode ? [] : parts;
}

function greet(speaking){
  if(!enabled())return;
  const socket=createConnection(process.env.CONDUX_SKYDIVE_MABEL);
  socket.on("error",()=>{});
  socket.once("connect",()=>socket.write("greet\n"));
  socket.on("data",data=>speaking(data.at(-1)===1));
  socket.once("close",()=>speaking(false));
  return ()=>socket.destroy();
}

function open(signal, trace, path = process.env.CONDUX_SKYDIVE_MABEL, speaking, job=0) {
  if (signal.aborted) return;
  const socket = createConnection(path);
  socket.write(JSON.stringify({start:true,job})+"\n");
  // Output state only, never media or text, comes back from the player.
  socket.on("data", data=>{
    if(!signal.aborted && data.length) speaking?.(data.at(-1)===2?"pending":data.at(-1)===1);
  });
  const end = () => socket.destroy();
  signal.addEventListener("abort", end, {once:true});
  socket.on("error", () => trace("mabel-unavailable"));
  socket.once("close", () => {
    signal.removeEventListener("abort",end);
    speaking?.(false);
  });
  return text => {
    if (signal.aborted || socket.destroyed) return;
    const parts = spans(text);
    if(typeof text!=="string" || text.length>4096)return trace("mabel-skipped");
    if (socket.writableLength > 65536) return trace("mabel-busy");
    socket.write(JSON.stringify({label:text,parts}) + "\n");
    if(!parts.length)return trace("mabel-silent");
    trace("mabel-queued",{updates:parts.length});
  };
}

async function apply(command, send, speak, signal) {
  if (command.type !== "computer.label" || typeof command.text !== "string") return send(command);
  const result = await send({...command, text:caption(command.text)});
  if (result === "displayed" && !signal.aborted) speak?.(command.text);
  return result;
}
module.exports = {enabled, caption, spans, open, apply, greet};
