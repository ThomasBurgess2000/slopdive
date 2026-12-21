"use strict";
// Main process only. See NATIVE-USAGE.md for the pinned Skydive.app sites.
const {spawn} = require("node:child_process");
const {join} = require("node:path");
const {trace,saveError,onLimit} = require("./native-trace.cjs");

const usageURL = "https://chatgpt.com/backend-api/wham/usage";
const actions = new Map([
  ["View usage","https://chatgpt.com/settings/usage"],
  ["Add credits","https://chatgpt.com/pricing/credits?source=skydive"],
  ["Add workspace credits","https://chatgpt.com/pricing/credits?audience=workspace"],
  ["Get more usage","https://chatgpt.com/admin/members?tab=requests"],
  ["Request more","https://chatgpt.com/settings/usage"],
]);

// Mac 14430 / 145d4. The destination comes from local code, never a URL
// supplied by the service. Scope the user-initiated action to this account.
function recoveryURL(action,accountId) {
  if (!actions.has(action) || !accountId) return;
  const url=new URL(actions.get(action));
  url.searchParams.set("account_id",accountId);
  if (action==="Get more usage") url.searchParams.set("manage_usage","1");
  return url.href;
}

function period(s) {
  if (s === 86400) return "Daily";
  if (s === 604800) return "Weekly";
  if (s === 2592000) return "Monthly";
  if (s % 3600 === 0) return s/3600+"-hour";
  if (s % 60 === 0) return s/60+"-minute";
  return s+"-second";
}

function reset(at) {
  return new Date(at*1000).toLocaleString(undefined,{weekday:"short",day:"numeric",
    month:"short",hour:"numeric",minute:"2-digit"});
}

function recovery(upsell) {
  if (upsell?.blocked_model_slug || upsell?.model_slug) return "View usage";
  if (Array.isArray(upsell?.ctas) && upsell.ctas.some(item=>item?.action==="request_increase"))
    return "Request more";
  switch (upsell?.banner_type) {
    case "workspace_owner_credits_depleted": return "Add workspace credits";
    case "workspace_owner_usage_limit_reached": return "Get more usage";
    case "workspace_member_credits_depleted":
    case "workspace_member_usage_limit_reached":
      if (upsell.request_url===actions.get("Request more")) return "Request more";
      break;
    case "plus_rate_limit_reached":
    case "pro_rate_limit_reached":
    case "prolite_rate_limit_reached": return "Add credits";
  }
  return "View usage";
}

function parseUsage(data,principal,now=Date.now()/1000) {
  if (!data || data.account_id!==principal.accountId || data.user_id!==principal.userId)
    throw Error("Unmatched usage account");
  const limit=data.rate_limit;
  const windows=[];
  for (const raw of [limit?.primary_window,limit?.secondary_window]) {
    if (!raw) continue;
    const {used_percent:percent,limit_window_seconds:seconds,reset_at:resetAt}=raw;
    if (!Number.isSafeInteger(percent) || percent<0 || !Number.isSafeInteger(seconds) || seconds<=0 ||
        !Number.isSafeInteger(resetAt) || resetAt<=now || resetAt>8640000000000) continue;
    windows.push({seconds,resetAt,usedPercent:Math.min(100,percent)});
  }
  windows.sort((a,b)=>b.usedPercent-a.usedPercent);
  const upsell=data.rate_limit_upsell;
  const globalUpsell=upsell && !upsell.blocked_model_slug && !upsell.model_slug;
  const reached=limit?.limit_reached===true || limit?.allowed===false ||
    (globalUpsell && upsell.banner_type==="workspace_owner_credits_depleted");
  const byModel=data.sidebar_usage_warnings?.by_model;
  const model=data.ambient_usage?.model_slug ?? data.ambient_usage?.default?.model_slug;
  function banner(value) {
    if (value?.banner_type!=="credits" || typeof value.description!=="string" || !value.description.trim()) return;
    return {text:value.description.trim(),id:typeof value.dismissal_id==="string" ?
      value.dismissal_id : value.description};
  }
  const specific=new Map();
  const legacy=data.rate_limit_warning;
  if (legacy?.model_slug && banner(legacy)) specific.set(legacy.model_slug,banner(legacy));
  if (byModel && typeof byModel==="object") {
    for (const [slug,value] of Object.entries(byModel)) {
      const item=banner(value);
      if (item) specific.set(slug,item);
    }
  }
  const ambient=data.ambient_usage?.default?.source?.kind==="credits";
  const credits=data.credits?.has_credits===true || data.credits?.unlimited===true || ambient;
  const shared=banner(data.sidebar_usage_warnings?.default) ??
    (legacy?.model_slug?undefined:banner(legacy)) ?? (ambient?{text:"Using credits",id:"credits"}:undefined);
  const exhausted=windows.filter(w=>w.usedPercent>=100);
  const fallback=globalUpsell && Number.isSafeInteger(upsell.reset_at) && upsell.reset_at>now &&
    upsell.reset_at<=8640000000000 ? upsell.reset_at : 0;
  const until=Math.max(0,...exhausted.map(w=>w.resetAt)) || (reached?fallback:0);
  return {windows,reached:!!reached,credits,shared,specific,model,until,action:recovery(upsell)};
}

// Shown thresholds belong to this signed-in user, account and reset period.
// Small drift in the server's reset timestamp does not create a new period.
class Notices {
  periods=[];
  dismissed=new Set();
  state(window) {
    let p=this.periods.find(p=>p.seconds===window.seconds && Math.abs(p.resetAt-window.resetAt)<=60);
    if (!p) {
      p={seconds:window.seconds,resetAt:window.resetAt,shown:0,confirmed:false};
      this.periods.push(p);
    }
    return p;
  }
  next(snapshot,now=Date.now()/1000,model=snapshot.model) {
    const {reached,credits,until,action}=snapshot;
    const credit=snapshot.specific?.get(model) ?? snapshot.shared;
    const windows=snapshot.windows.filter(w=>w.resetAt>now);
    this.periods=this.periods.filter(p=>p.resetAt>now);
    if (until && until<=now) return;
    if (reached && !credits) return {kind:"denied",title:until?"Out of usage until "+reset(until):"Out of usage",
      action,window:windows[0],threshold:100};
    const pause=windows.find(w=>w.usedPercent>=50 && this.state(w).shown<50);
    if (pause) return {kind:"pause",window:pause,threshold:50,confirm:true,
      title:"Paused at "+pause.usedPercent+"% "+period(pause.seconds).toLowerCase()+" usage"};
    if (credit && !this.dismissed.has(credit.id)) return {kind:"credits",title:credit.text,
      confirm:credits,creditId:credit.id,window:windows[0]};
    if (reached && credits) {
      const w=windows[0];
      if (w && !this.state(w).confirmed) return {kind:"credits",confirm:true,window:w,threshold:100,
        title:period(w.seconds)+" limit reached",detail:"Continuing will use credits."};
      if (!w && !this.dismissed.has("credits")) return {kind:"credits",creditId:"credits",
        confirm:true,title:"Using credits"};
      return;
    }
    for (const w of windows) {
      const threshold=Math.min(90,Math.floor(w.usedPercent/10)*10);
      if (threshold>this.state(w).shown)
        return {kind:"notice",window:w,threshold,title:w.usedPercent===100?
          "<1% of "+period(w.seconds).toLowerCase()+" limit left":period(w.seconds)+" usage · "+w.usedPercent+"%"};
    }
  }
  acknowledge(note,now=Date.now()/1000) {
    if (note.window?.resetAt<=now) return false;
    if (note.creditId!=null) this.dismissed.add(note.creditId);
    if (note.window) {
      const p=this.state(note.window);
      if (note.kind==="credits" && note.confirm) p.confirmed=true;
      if (note.threshold) p.shown=Math.max(p.shown,note.threshold,
        Math.min(90,Math.floor(note.window.usedPercent/10)*10));
    }
    return true;
  }
}

async function readUsage(wrapper,principal,signal,current) {
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(10000)]);
  function check() {
    deadline.throwIfAborted();
    if (!current() || wrapper.isDesktopAuthAllowedUrl(usageURL)!==true)
      throw Error("Usage owner unavailable");
  }
  check();
  // Use the same signed-in desktop fetch path as admission. Never obtain,
  // reconstruct, log or forward an authentication token.
  const result=await wrapper.fetchAuthenticatedResponse(usageURL,{
    expectedPrincipal:{accountId:principal.accountId,userId:principal.userId},
    method:"GET",redirect:"error",signal:deadline,onDispatch:check,
    headers:{originator:"Codex Desktop","OAI-App-Brand":"chatgpt","x-openai-codex-pricing-chooser":"1"},
  });
  check();
  if (result.workspaceIpAuthorizationError!=null) throw Error("Workspace authorization denied");
  const {response,signal:request}=result;
  if (!(request instanceof AbortSignal) || !(response instanceof Response) || response.redirected ||
      response.workspaceIpAuthorizationError!=null || !response.body) throw Error("Invalid usage response");
  const abort=AbortSignal.any([request,deadline]);
  const reader=response.body.getReader();
  const cancel=()=>void reader.cancel().catch(()=>{});
  abort.addEventListener("abort",cancel,{once:true});
  const parts=[];
  let size=0,ended=false;
  try {
    for (;;) {
      abort.throwIfAborted();
      const {done,value}=await reader.read();
      if (done) { ended=true; break; }
      if ((size+=value.length)>1048576 || parts.length>=1024) throw Error("Invalid usage length");
      parts.push(value);
    }
    abort.throwIfAborted();
    check();
    const body=Buffer.concat(parts);
    if (!response.ok) throw Object.assign(Error("Usage request failed"),{
      errorId:saveError("usage",body,response.status),status:response.status});
    return parseUsage(JSON.parse(body.toString("utf8")),principal);
  } finally {
    abort.removeEventListener("abort",cancel);
    if (!ended) cancel();
    reader.releaseLock();
  }
}

function present(note,signal,visible=()=>{}) {
  if (signal.aborted) return Promise.resolve("cancel");
  const {DISPLAY,XAUTHORITY,HOME,XDG_RUNTIME_DIR}=process.env;
  return new Promise(resolve=>{
    const child=spawn("/usr/bin/python3",["-IB",join(__dirname,"usage-notice.py")],{
      stdio:["pipe","pipe","ignore"],
      env:{HOME,DISPLAY,XAUTHORITY,XDG_RUNTIME_DIR,LANG:"C.UTF-8",PATH:"/usr/bin:/bin",
        ...(process.env.SLOPDIVE_GTK_SCALE ? {
          GDK_SCALE:process.env.SLOPDIVE_GTK_SCALE, GDK_DPI_SCALE:String(1 / process.env.SLOPDIVE_GTK_SCALE)
        } : {}),
        NO_AT_BRIDGE:"1",GDK_BACKEND:"x11",GSETTINGS_BACKEND:"memory"},
    });
    const cancel=()=>child.kill();
    signal.addEventListener("abort",cancel,{once:true});
    let reply="";
    child.stdout.on("data",chunk=>{
      if(reply.length<64)reply+=chunk;
      if(reply.startsWith("visible\n")){
        reply=reply.slice(8);
        if(!signal.aborted)visible();
      }
    });
    child.on("error",()=>{reply="";});
    child.stdin.on("error",()=>{reply="";});
    child.once("close",code=>{
      signal.removeEventListener("abort",cancel);
      if (code!==0 && !signal.aborted) trace("usage-display-failed");
      resolve(!signal.aborted && code===0?reply.trim():"cancel");
    });
    const detail=note.detail || (note.window && note.kind!=="denied"?"Resets "+reset(note.window.resetAt):"");
    child.stdin.write(JSON.stringify({title:note.title,detail,commands:note.kind==="commands",confirm:!!note.confirm,
      action:note.action==="Add workspace credits"?"Add credits":note.action,
      transient:note.kind==="notice",percent:note.window?.usedPercent})+"\n");
    // Keep stdin open. Parent exit must also dismiss the floating window.
  });
}

// Lifetime belongs to the window's confirmed login, not the renderer's
// focus. A terminal notice must outlive the transport that triggered it.
function monitor({getFetchWrapper,current,stop,openExternal,show=present,read=readUsage,interval=60000,
                  ledgers=new WeakMap(),now=Date.now}) {
  let panel,notices,disposed=false,attempt=0;
  function cancel() {
    panel?.job.abort();
    panel=undefined;
  }
  async function display(note,signal,owner,paused=false) {
    cancel();
    const job=new AbortController();
    const ticket=panel={job,note,owner,paused};
    const expires=note.kind==="denied"?note.until:note.window?.resetAt;
    const lifetime=AbortSignal.any([job.signal,signal]);
    let timer;
    function expire() {
      const left=expires*1000-now();
      if (left<=0) job.abort();
      else {
        timer=setTimeout(expire,Math.min(left,2147483647));
        timer.unref?.();
      }
    }
    if (expires) expire();
    trace(note.kind==="commands"?"session-warning":"usage-warning",{type:note.kind,threshold:note.threshold,...note.window});
    try {
      const result=await show(note,lifetime,()=>{if (!lifetime.aborted) ticket.visible=true;});
      if (signal.aborted || disposed || panel!==ticket) return false;
      if (expires && expires*1000<=now()) return "expired";
      if (lifetime.aborted) return false;
      if (result==="action" && actions.has(note.action))
        await openExternal(recoveryURL(note.action,owner.principal.accountId));
      trace(note.kind==="commands"?"session-warning-response":"usage-response",{type:note.kind,result});
      return note.confirm?result==="continue":result==="dismiss";
    } catch { trace("usage-display-failed"); return false; }
    finally { clearTimeout(timer); if (panel===ticket) panel=undefined; }
  }
  async function authorize(owner,mode="voice") {
    const previous=panel,sequence=++attempt;
    cancel();
    const {signal,principal,login}=owner;
    const key=JSON.stringify([principal.userId,principal.accountId]);
    const saved=ledgers.get(login);
    notices=saved?.key===key?saved.state:new Notices();
    ledgers.set(login,{key,state:notices});
    const state=notices;
    const wrapper=getFetchWrapper();
    const valid=()=>!disposed && !signal.aborted && !login.aborted && current(owner) &&
      sequence===attempt && state===notices && getFetchWrapper()===wrapper;
    let timer,latest,ended=false;
    signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
    async function refresh() {
      if (!valid()) return;
      try {
        const value=await read(wrapper,principal,signal,valid);
        if (!valid() || ended) return;
        latest=value;
        trace("usage-read",{state:value.reached?"reached":"available",hasCredits:value.credits});
        for (const w of value.windows) trace("usage-window",w);
        return value;
      } catch (error) {
        if (valid()) {
          const errorId=error?.errorId??saveError("usage-read",Buffer.from(JSON.stringify({
            name:error?.name,message:error?.message??String(error),stack:error?.stack})));
          trace("usage-unavailable",{reason:error?.name,status:error?.status,errorId});
        }
        // Do not invent a quota, authorize a credit prompt, or replace
        // the actual service admission decision on a failed status read.
      }
    }
    let snapshot=await refresh();
    if (!valid()) return;
    const choose=()=>snapshot && state.next(snapshot,now()/1000);
    let note=choose();
    // The launch gesture was verified before authorize(). As on the Mac,
    // a voice action can also confirm a currently visible midpoint. Never
    // apply a click to another login, a different period or a credit charge.
    if (mode==="voice" && previous?.paused && previous.visible && previous.owner.login===login &&
        previous.note.kind==="pause" && note?.kind==="pause" && saved?.key===key &&
        previous.note.window.resetAt*1000>now() &&
        state.state(previous.note.window)===state.state(note.window)) {
      state.acknowledge(note,now()/1000);
      trace("usage-response",{type:"pause",result:"confirmedWithVoice"});
      note=choose();
    }
    while (note?.confirm || note?.kind==="denied") {
      if (note.kind==="denied") { void display({...note,until:snapshot.until},login,owner); return; }
      const reply=await display(note,signal,owner);
      if (!reply || !valid()) return;
      if (reply==="expired" || !state.acknowledge(note,now()/1000)) {
        trace("usage-expired",{threshold:note.threshold});
        snapshot=await refresh();
        if (!valid() || !snapshot) return;
      }
      note=choose();
    }
    function terminal(reason) {
      if (ended || !valid()) return;
      ended=true;
      clearTimeout(timer);
      if(reason==="command_backlog" || reason==="request_limit") {
        trace("session-limit",{reason});
        const backlog=reason==="command_backlog";
        void display({kind:"commands",
          title:backlog?"Skydive was waiting for desktop results":"Skydive reached a request limit",
          detail:backlog?"Some actions were skipped. Check what ran before starting another call.":
            "Skydive stopped. Check the last action before trying again."},login,owner);
        return;
      }
      trace("usage-ended",{reason});
      const until=latest?.until;
      void display({kind:"denied",title:until>now()/1000?
        "Out of usage until "+reset(until):"Limit reached",
        until:until>now()/1000?until:undefined,detail:"Skydive stopped · "+reason,
        action:latest?.action??"View usage"},login,owner);
    }
    onLimit(terminal,signal);
    async function tick() {
      const update=await refresh();
      if (ended || !valid()) return;
      const item=update && state.next(update,now()/1000);
      if (item?.confirm || item?.kind==="denied") {
        // No background media or desktop actions while awaiting a choice.
        // A live pause releases the portal and requires a new trusted Start.
        ended=true;
        await stop(owner);
        if (login.aborted || disposed || sequence!==attempt || state!==notices) return;
        const detail=item.kind==="pause" ? "Start voice in Codex to resume, or choose Continue to acknowledge." :
          [item.detail,"Choose Continue, then start Skydive again."].filter(Boolean).join(" ");
        const paused=item.confirm?{...item,detail}:{...item,until:update.until};
        if (await display(paused,login,owner,true)===true && item.confirm) state.acknowledge(item,now()/1000);
        return;
      }
      if (item) inform(item);
      schedule();
    }
    function schedule() {
      if (!valid() || ended) return;
      const resetAt=Math.min(...(latest?.windows??[]).map(w=>w.resetAt*1000));
      const delay=resetAt>now()?Math.min(interval,resetAt-now()+250):interval;
      timer=setTimeout(()=>tick().catch(()=>trace("usage-monitor-failed")),delay);
      timer.unref?.();
    }
    function inform(item) {
      void display(item,signal,owner).then(ok=>{if(ok===true)state.acknowledge(item,now()/1000);});
    }
    return function started() {
      if (!valid() || ended) return;
      if (note) inform(note);
      schedule();
    };
  }
  return {authorize,dispose(){disposed=true;cancel();}};
}

module.exports={Notices,parseUsage,readUsage,present,period,monitor,recoveryURL};
