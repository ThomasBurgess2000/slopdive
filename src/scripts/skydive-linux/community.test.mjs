import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {mkdtempSync, readdirSync, statSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setImmediate as tick} from "node:timers/promises";
import {observe, stopTicket, invitation} from "./community.cjs";

function call() {
  const job = {selected:true, frame:true, microphone:true, lifetime:new AbortController(),
    finished:Promise.withResolvers()};
  const sent = type => observe(job,"result-sent",{type,result:"succeeded"});
  return {job,sent};
}
function eligible() {
  const {job,sent} = call();
  sent("computer.click"); sent("computer.label");
  return job;
}
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),"invite-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const state={focused:true, current:true, opened:[], shown:0};
  const window=new EventEmitter();
  window.isDestroyed=()=>false;
  const choice=Promise.withResolvers();
  window.executeJavaScriptInIsolatedWorld=async (world,[{code}],gesture)=>{
    assert.equal(gesture,false);
    if (code.includes("dispatchEvent")) return choice.resolve(false);
    assert.match(code,/isTrusted/);
    state.shown++;
    return choice.promise;
  };
  const invite=()=>invitation(window,()=>state.focused,url=>state.opened.push(url),home);
  const job=eligible();
  const ticket=stopTicket(job,()=>state.current);
  const close=(ok=true,removed=true)=>{job.removed=removed;job.finished.resolve(ok);};
  return {home,window,invite,state,choice,ticket,close};
}
test("a real input result and a displayed label are both needed in one voice or typed job",()=>{
  const {job,sent}=call();
  assert.equal(stopTicket(undefined),undefined);
  for(const type of ["computer.move","computer.box","computer.clear","computer.label"]) sent(type);
  assert.equal(stopTicket(job),undefined);
  sent("computer.text");
  assert.ok(stopTicket(job));
  job.microphone=false;job.typed=true;
  assert.equal(stopTicket(job),undefined);
  job.sentText=true;
  assert.ok(stopTicket(job));
  for(const key of ["frame","selected","labelShown","inputSent","sentText"])
    assert.equal(stopTicket({...job,[key]:false}),undefined);
  job.lifetime.abort();
  assert.equal(stopTicket(job),undefined);
});
test("interruptions, unsupported input and failed results suppress the invitation",()=>{
  for(const stage of ["interrupted","input-failed","result-send-failed","result-transport-failed",
                      "rejected","unsupported","label-failed","result-sent"]) {
    const job=eligible();
    observe(job,stage,{type:"computer.text",result:"failed"});
    assert.equal(stopTicket(job),undefined,stage);
  }
});
test("failed or superseded calls leave the next call eligible",async t=>{
  for(const failure of ["portal","removal","drain","new session","released window"]) {
    const {state,home,invite,close,ticket,choice}=fixture(t);
    const ui=invite();
    const pending=ui.afterStop(failure==="drain"?Promise.reject(Error()):Promise.resolve(),ticket);
    if(failure==="released window")ui.cancel();
    if(failure==="new session")state.current=false;
    close(failure!=="portal",failure!=="removal");
    choice.resolve(true);
    await pending;
    assert.equal(state.shown,0,failure);
    assert.deepEqual(readdirSync(home),[]);
    assert.deepEqual(state.opened,[]);
  }
});
test("wait for portal removal and Stop, then prompt once across windows and launches",async t=>{
  const {state,home,invite,choice,close,ticket}=fixture(t);
  const drain=Promise.withResolvers();
  const pending=invite().afterStop(drain.promise,ticket);
  await tick();assert.equal(state.shown,0);
  close();await tick();assert.equal(state.shown,0);
  drain.resolve();await tick();assert.equal(state.shown,1);
  assert.deepEqual(state.opened,[]);
  const files=readdirSync(home);
  assert.equal(files.length,1);
  const stat=statSync(join(home,files[0]));
  assert.equal(stat.size,0);
  assert.equal(stat.mode&0o777,0o600);
  choice.resolve(false);await pending;
  await invite().afterStop(Promise.resolve(),ticket);
  assert.equal(state.shown,1);
  assert.deepEqual(state.opened,[]);
});
test("overlay stop waits for focus without taking it or stealing another call",async t=>{
  const {window,state,invite,choice,close,ticket}=fixture(t);
  state.focused=false;
  close();
  const ui=invite();
  await ui.afterStop(Promise.resolve(),ticket);
  assert.equal(state.shown,0);
  assert.equal(window.listenerCount("focus"),1);
  ui.cancel();
  assert.equal(window.listenerCount("focus"),0);
  await invite().afterStop(Promise.resolve(),ticket);
  state.focused=true;window.emit("focus");
  assert.equal(state.shown,1);
  choice.resolve(true);await tick();
  assert.deepEqual(state.opened,["https://github.com/gerrywastaken/slopdive"]);
});
test("only an explicit choice on a current focused window may open the fixed page",async t=>{
  for(const key of ["focused","current","choice","cancel"]) {
    const {state,invite,choice,close,ticket}=fixture(t);
    close();const ui=invite();
    const pending=ui.afterStop(Promise.resolve(),ticket);
    await tick();assert.equal(state.shown,1);
    state[key]=false;
    if(key==="cancel")ui.cancel();
    choice.resolve(key==="choice"?"https://example.invalid":true);
    await pending;
    assert.deepEqual(state.opened,[]);
  }
});
