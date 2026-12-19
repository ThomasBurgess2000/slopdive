import {test} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {mkdtemp,rm,readFile,stat,symlink,rename,access} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import trace from "./native-trace.cjs";
import usage from "./usage.cjs";
const {Notices,parseUsage,period,readUsage,monitor}=usage;
const principal={userId:"ordinary-user",accountId:"fixture-workspace"};
const reset=Math.floor(Date.now()/1000)+14400;
const window=(used_percent=0,limit_window_seconds=18000,reset_at=reset)=>
  ({used_percent,limit_window_seconds,reset_at});
const response=(primary,secondary,more={})=>({
  user_id:principal.userId,account_id:principal.accountId,
  rate_limit:{allowed:true,limit_reached:false,primary_window:primary,secondary_window:secondary,...more}
});
const status=(primary,secondary)=>parseUsage(response(primary,secondary),principal);

async function privateLog(t) {
  const home=await mkdtemp("/tmp/skydive-errors-");
  const saved=process.env,rows=[];
  process.env={...saved,HOME:home,CONDUX_SKYDIVE_DEBUG:"1",CONDUX_SKYDIVE_RUN:"12345678-abcdef"};
  t.mock.method(console,"log",line=>rows.push(JSON.parse(line.slice(trace.prefix.length))));
  t.after(async()=>{process.env=saved;await rm(home,{recursive:true,force:true});});
  return {path:join(home,"skydive-errors.jsonl"),rows};
}

test("inbound error is lossless even above the decoder and launcher ceilings",async t=>{
  const {path,rows}=await privateLog(t);
  const raw='{\n "type": "error", "error":{"message":"hello ☘ '+ "x".repeat(68000)+
    '","code":"limit_exceeded","extra":{"retry":53}},"id":"00001" }\n';
  trace.channel("out",Buffer.from(raw));
  trace.channel("in",Buffer.from('{"type":"computer.commands","updates":[{"text":"PRIVATE"}]}'));
  trace.channel("in",Buffer.from('{"type":"session.created"}'));
  await assert.rejects(access(path));
  trace.channel("in",Buffer.from(raw));
  const record=JSON.parse(await readFile(path,"utf8"));
  assert.equal(record.raw,raw);
  assert.equal(record.run,"12345678");
  assert.equal(record.bytes,Buffer.byteLength(raw));
  assert.equal(record.errorId,rows.at(-1).errorId);
  assert.equal(rows.at(-1).reason,"limit_exceeded");
  assert(!JSON.stringify(rows).includes("hello"));
  assert(!JSON.stringify(rows).includes("PRIVATE"));
  assert.equal((await stat(path)).mode&0o777,0o600);
  await rename(path,path+".keep");
  await symlink(path+".keep",path);
  trace.channel("in",Buffer.from(raw));
  assert.equal(JSON.parse(await readFile(path+".keep","utf8")).errorId,record.errorId);
  assert.equal(rows.at(-2).stage,"error-log-failed");
});

test("HTTP error bodies are exact, with neither offer nor successful answer",async t=>{
  const {path}=await privateLog(t);
  const good=trace.errorWriter();
  good.status(201);good.body(Buffer.from("PRIVATE"));
  await assert.rejects(access(path));
  const body='{"detail":[{"loc":["body","nested"],"msg":"unknown"}]}\n';
  const failed=trace.errorWriter();
  failed.status(400);failed.body(Buffer.from(body));
  const saved=JSON.parse(await readFile(path,"utf8"));
  assert.equal(saved.raw,body);
  assert.equal(saved.status,400);
  assert.equal(saved.component,"admission");
});

test("Mac periods, threshold buckets, midpoint priority, drift and independent resets",()=>{
  assert.deepEqual([60,18000,86400,604800,2592000].map(period),["1-minute","5-hour","Daily","Weekly","Monthly"]);
  const notices=new Notices();
  assert.equal(notices.next(status(window(9))),undefined);
  const first=notices.next(status(window(19)));
  assert.equal(first.threshold,10);
  assert.equal(first.title,"5-hour usage · 19%");
  notices.acknowledge(first);
  assert.equal(notices.next(status(window(19,18000,reset+59))),undefined);
  const pause=notices.next(status(window(42),window(53,604800)));
  assert.equal(pause.threshold,50);
  assert.equal(pause.title,"Paused at 53% weekly usage");
  notices.acknowledge(pause);
  assert.equal(notices.next(status(window(42),window(53,604800))).threshold,40);
  assert.equal(notices.next(status(window(58,604800))),undefined);
  const next=notices.next(status(window(100,604800)));
  assert.equal(next.threshold,90);
  assert.equal(next.title,"<1% of weekly limit left");
  assert.equal(notices.next(status(window(57,604800,reset+61))).kind,"pause");
  assert.equal(notices.next(status(window(91,604800,1))),undefined);
});

test("denial, credit warning and model-specific notice do not guess a cap",()=>{
  const fixture=response(window(100),window(100,604800,reset+100),{allowed:false,limit_reached:true});
  const notices=new Notices();
  const denied=notices.next(parseUsage(fixture,principal));
  assert.equal(denied.kind,"denied");
  assert.equal(parseUsage(fixture,principal).until,reset+100);
  assert(!denied.confirm);
  fixture.credits={has_credits:true};
  fixture.ambient_usage={model_slug:"fixture"};
  fixture.sidebar_usage_warnings={default:{banner_type:"credits",description:"Shared"},
    by_model:{fixture:{banner_type:"credits",description:"Using credits",dismissal_id:"local"}}};
  const credited=parseUsage(fixture,principal);
  const midpoint=notices.next(credited);
  assert.equal(midpoint.kind,"pause");
  notices.acknowledge(midpoint);
  notices.acknowledge(notices.next(credited));
  const warning=notices.next(credited);
  assert.equal(warning.title,"Using credits");
  assert(warning.confirm);
  notices.acknowledge(warning);
  assert(!notices.next(credited));
  assert.throws(()=>parseUsage({...fixture,user_id:"different"},principal));
  assert.throws(()=>parseUsage({...fixture,account_id:"different"},principal));
});

test("ambient credits and exhausted reset fallback handle accounts without usage windows",()=>{
  const fixture=response();
  fixture.ambient_usage={default:{source:{kind:"credits"}}};
  const notices=new Notices();
  const warning=notices.next(parseUsage(fixture,principal));
  assert.equal(warning.title,"Using credits");
  assert(warning.confirm);
  notices.acknowledge(warning);
  assert(!notices.next(parseUsage(fixture,principal)));
  delete fixture.ambient_usage;
  fixture.rate_limit.allowed=false;
  fixture.rate_limit_upsell={reset_at:reset,banner_type:"workspace_owner_credits_depleted"};
  const block=parseUsage(fixture,principal);
  assert.equal(block.until,reset);
  assert.equal(notices.next(block).action,"Add workspace credits");
});

test("only the pinned signed-in GET is used, guarding dispatch, response and workspace revocation",async()=>{
  const {signal}=new AbortController();
  let active=false, dispatched=0;
  const wrapper={
    isDesktopAuthAllowedUrl:url=>url==="https://chatgpt.com/backend-api/wham/usage",
    fetchAuthenticatedResponse(url,options){
      dispatched++;
      assert(wrapper.isDesktopAuthAllowedUrl(url));
      assert.equal(options.method,"GET");
      assert.equal(options.redirect,"error");
      assert.deepEqual(options.expectedPrincipal,principal);
      assert.equal(options.headers.authorization,undefined);
      assert.equal(options.body,undefined);
      options.onDispatch();
      return {signal,response:Response.json(response(window(38)))};
    }
  };
  const read=()=>readUsage(wrapper,principal,signal,()=>active);
  await assert.rejects(read());
  assert.equal(dispatched,0);
  active=true;
  assert.equal((await read()).windows[0].usedPercent,38);
  assert.equal(dispatched,1);
  wrapper.fetchAuthenticatedResponse=()=>({workspaceIpAuthorizationError:{},get response(){assert.fail()}});
  await assert.rejects(read(),/Workspace/);
  wrapper.fetchAuthenticatedResponse=()=>{active=false;return {get response(){assert.fail()}};};
  await assert.rejects(read(),/owner/);
});

function fixture(t,values,reply="dismiss") {
  const call=new AbortController(),login=new AbortController(),wrapper={},seen=[];
  const owner={principal,login:login.signal,signal:call.signal};
  const instance=monitor({interval:10,current:o=>o===owner,getFetchWrapper:()=>wrapper,openExternal:assert.fail,
    read:async()=>{const value=values.shift();if (!value) throw Error();return value;},
    show:async(note,signal)=>{seen.push({note,signal});return reply;},
    stop:async()=>{call.abort();seen.push("stop");}});
  t.after(()=>{instance.dispose();call.abort();login.abort();});
  return {instance,call,login,seen,owner};
}

test("no credit or midpoint confirmation via dismissal, cancellation or failed display",async t=>{
  const {instance,owner,seen}=fixture(t,[status(window(50))]);
  assert.equal(await instance.authorize(owner),undefined);
  assert.equal(seen[0].note.kind,"pause");
});
test("actual inbound limit persists past media teardown, never invents a reset time",async t=>{
  const {instance,owner,seen,call,login}=fixture(t,[status(window(2))]);
  const started=await instance.authorize(owner);
  started();
  trace.channel("in",Buffer.from('{"type":"error","error":{"code":"limit_exceeded","message":"not for UI"}}'));
  call.abort();
  assert.equal(seen.length,1);
  assert.equal(seen[0].note.title,"Limit reached");
  assert.equal(seen[0].signal.aborted,false);
  login.abort();
  assert(seen[0].signal.aborted);
});
test("live midpoint closes the call before asking and never auto-reconnects",async t=>{
  const {instance,owner,seen,call}=fixture(t,[status(window(4)),status(window(51))],"continue");
  const started=await instance.authorize(owner);
  started();
  await delay(50);
  assert(call.signal.aborted);
  assert.equal(seen[0],"stop");
  assert.equal(seen[1].note.kind,"pause");
  assert.equal(seen.length,2);
});

test("reset during Continue rereads once, never repeats the stale confirmation",async t=>{
  let now=reset*1000-1000,reads=0,asks=0;
  const wrapper={},owner={principal,login:new AbortController().signal,signal:new AbortController().signal};
  const old=status(window(53)),fresh=status(window(2,18000,reset+18000));
  const instance=monitor({current:()=>true,getFetchWrapper:()=>wrapper,now:()=>now,
    read:async()=>++reads===1?old:fresh,
    show:async()=>{asks++;now+=2000;return asks===1?"continue":"dismiss";}});
  t.after(()=>instance.dispose());
  assert.equal(typeof await instance.authorize(owner),"function");
  assert.deepEqual({reads,asks},{reads:2,asks:1});
  assert.equal(new Notices().next(old,now/1000),undefined);
});

test("no carryover when a new period also requires confirmation",async t=>{
  let now=reset*1000-1000;
  const wrapper={},owner={principal,login:new AbortController().signal,signal:new AbortController().signal};
  const old=status(window(53)),fresh=status(window(55,18000,reset+18000));
  const periods=[];
  const instance=monitor({current:()=>true,getFetchWrapper:()=>wrapper,now:()=>now,
    read:async()=>periods.length?fresh:old,
    show:async note=>{periods.push(note.window.resetAt);now+=2000;return periods.length===1?"continue":"dismiss";}});
  t.after(()=>instance.dispose());
  assert.equal(await instance.authorize(owner,"text"),undefined);
  assert.deepEqual(periods,[reset,reset+18000]);
});

test("recovery URLs use the signed-in account, never a supplied destination",()=>{
  const url=new URL(usage.recoveryURL("Get more usage","a&b"));
  assert.equal(url.origin,"https://chatgpt.com");
  assert.equal(url.searchParams.get("account_id"),"a&b");
  assert.equal(url.searchParams.get("manage_usage"),"1");
  assert.equal(usage.recoveryURL("https://invalid.example","a"),undefined);
  assert.equal(new URL(usage.recoveryURL("View usage","ab")).searchParams.get("account_id"),"ab");
});

test("one login can reattach without repeating dismissed notices, another login cannot inherit them",async t=>{
  const ledgers=new WeakMap(), wrapper={},login=new AbortController().signal;
  let shown=0;
  for (const currentLogin of [login,login,new AbortController().signal]) {
    const instance=monitor({ledgers,current:()=>true,getFetchWrapper:()=>wrapper,read:async()=>status(window(50)),
      show:async()=>{shown++;return "continue";}});
    t.after(()=>instance.dispose());
    assert.equal(typeof await instance.authorize({principal,login:currentLogin,signal:new AbortController().signal}),"function");
    instance.dispose();
  }
  assert.equal(shown,2);
});

test("a visible paused period accepts a fresh voice action only for the same period and login",async t=>{
  for (const [mode,visible,offset,count] of [["voice",true,0,1],["text",true,0,2],
    ["voice",false,0,2],["voice",true,240,2]]) {
    const login=new AbortController().signal,call=new AbortController(),wrapper={};
    let reads=0,shown=0;
    const paused=Promise.withResolvers();
    const instance=monitor({current:()=>true,interval:5,getFetchWrapper:()=>wrapper,
      read:async()=>status(window(++reads===1?3:55,18000,reset+(reads===3?offset:0))),
      stop:async()=>call.abort(),
      show:async (note,signal,ready)=>{
        if (++shown>1) return "continue";
        if (visible) ready();
        paused.resolve();
        return new Promise(resolve=>signal.addEventListener("abort",()=>resolve("cancel"),{once:true}));
      }});
    t.after(()=>instance.dispose());
    const start=await instance.authorize({principal,login,signal:call.signal});
    start();
    await Promise.race([paused.promise,delay(200)]);
    assert.equal(shown,1);
    const next=await instance.authorize({principal,login,signal:new AbortController().signal},mode);
    assert.equal(typeof next,"function");
    assert.equal(shown,count);
    instance.dispose();
  }
});

test("queued desktop commands never produce a quota warning or a usage link",async t=>{
  const {instance,owner,seen,call}=fixture(t,[status(window(43,604800))]);
  const started=await instance.authorize(owner);
  started();
  trace.channel("in",Buffer.from(JSON.stringify({type:"error",error:{
    type:"invalid_request_error",code:"limit_exceeded",
    message:"Too many desktop commands are awaiting results. The remaining actions were skipped. Check what ran before retrying."
  }})));
  call.abort();
  const {note,signal}=seen.at(-1);
  assert.equal(note.kind,"commands");
  assert.match(note.title,/desktop results/);
  assert.match(note.detail,/skipped/);
  assert.equal(note.action,undefined);
  assert.equal(note.until,undefined);
  assert.equal(signal.aborted,false);
});
