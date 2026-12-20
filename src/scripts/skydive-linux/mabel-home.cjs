"use strict";
// The Mabel desktop entry opts into a presentation in the primary window.
// Supply only local artwork to this isolated world. Neither page code nor
// the scene gets a handle to the session, microphone, or RPC target.
const {join,dirname}=require("node:path");
const {readFile}=require("node:fs/promises");
const WORLD=10335;
async function artwork(home) {
  const dir=join(dirname(home),"mabel","scene");
  return Promise.all(["galaxy.png", ...[0,1,2,3].map(i=>"gold-"+i+".webp")].map(async file=>{
    const bytes=await readFile(join(dir,file));
    if(!bytes.length || bytes.length>4*1024*1024)throw Error("Invalid Mabel artwork");
    return "data:image/"+(file.endsWith(".png")?"png":"webp")+";base64,"+bytes.toString("base64");
  }));
}

// Serialized into the sandbox. The existing launcher positions its actual
// voice and typing buttons on the first footer anchor. Use that same layout
// mechanism, including the existing trusted gesture and availability checks.
async function install(files,initiallyOpen,showButton) {
  globalThis.__mabelHome?.dispose();
  const [sky,...sheets]=await Promise.all(files.map(async src=>{
    const image=new Image();image.src=src;await image.decode();return image;
  }));
  const shell=document.createElement("div");
  shell.dataset.mabelScene="";
  shell.style.cssText="all:initial;position:fixed;inset:0;z-index:9998;pointer-events:none";
  const shadow=shell.attachShadow({mode:"closed"});
  function add(parent,tag,cls,label){
    const el=document.createElement(tag);el.className=cls;
    if(label)el.textContent=label;
    parent.append(el);return el;
  }
  const style=add(shadow,"style","");
  style.textContent=[
    "*{box-sizing:border-box} [hidden]{display:none!important}",
    "main,button{font:15px/1.45 system-ui,sans-serif;color:#fff;-webkit-app-region:no-drag;pointer-events:auto}",
    "main{position:absolute;inset:0;overflow:hidden;background:#030d1e;isolation:isolate;text-align:center}",
    ".sky{position:absolute;inset:-9% 0 0;background-size:cover;background-position:50% 29%;z-index:-2}",
    "main:focus{outline:none}.light .dock{background:#f3f6fbf5}.light .dock:after{background:#17253633}",
    "main.editing .legend,main.editing .intro{display:none}main.editing .dock{bottom:6px}",
    "@media(max-width:1070px){main.editing .actor{top:30%;width:min(30vmin,255px)}}",
    "main:before{content:'';position:absolute;inset:0;z-index:-1;background:radial-gradient(ellipse 37% 30% at 50% 71%,#031022fa 4%,#031022b5 37%,transparent 88%),linear-gradient(#01061333,transparent 43%,#010a1a77)}",
    "button{border:1px solid #e7efff29;background:#08142799;cursor:pointer;border-radius:25px;padding:9px 16px;display:flex;align-items:center;justify-content:center;gap:9px;font-weight:500;font-size:14px}",
    "button:hover{background:#233249cf}button:focus-visible{outline:2px solid #ffdc88;outline-offset:4px}",
    ".back,.full{position:absolute;top:22px;z-index:1;min-height:42px}.back{left:24px}.full{right:24px;width:42px;padding:0}",
    ".actor{position:absolute;top:42%;left:50%;transform:translate(-50%,-50%);width:clamp(135px,34vmin,346px);filter:drop-shadow(0 15px 18px #0006);pointer-events:none}",
    ".intro{position:absolute;top:calc(42% + min(15vmin,152px));width:100%;padding:0 10px;text-shadow:0 2px 7px #000,0 4px 18px #000a}",
    "h1{font-size:clamp(25px,5.35vmin,50px);font-weight:435;letter-spacing:-.044em;margin:3px 0 5px;line-height:1.2}",
    "p{color:#d2deef;font-size:clamp(13px,1.7vmin,16px);margin:8px 0}",
    ".dock{display:flex;position:absolute;left:50%;transform:translateX(-50%);bottom:var(--dock);height:54px;width:130px;align-items:center;justify-content:center;border-radius:32px;border:1px solid #ffffff30;background:#091427e0;box-shadow:0 12px 38px #0003}",
    ".dock:after{content:'';width:1px;height:22px;background:#fff3}.legend{position:absolute;bottom:calc(var(--dock) - 24px);left:50%;transform:translateX(-50%);display:flex;font-size:12px;color:#cad9ee}",
    ".legend span{width:62px}.live .dock{width:54px}.live .dock:after,.live .key{display:none}",
    ".mini{position:fixed;padding:0;background:none;box-shadow:none;border:none;border-radius:50%;width:32px;height:32px;opacity:.76}",
    ".mini:hover{background:color-mix(in srgb,currentColor 9%,transparent);opacity:1}",
    ".away .intro{display:none}.away .sky{filter:brightness(.53)}",
    "main{--dock:clamp(38px,7.5vh,75px)}",
    "@media(max-height:540px){.actor{top:35%;width:31vmin}.intro{top:50%}p{margin:4px 0}.full,.back{top:10px}main{--dock:30px}}",
    "@media(max-height:390px){p{display:none}.intro{top:49%}h1{font-size:22px}}",
  ].join("");
  const main=add(shadow,"main","");
  main.tabIndex=-1;
  const background=add(main,"div","sky");
  background.style.backgroundImage="url("+sky.src+")";
  function control(parent,cls,name,path,fn){
    const b=add(parent,"button",cls);
    b.type="button";b.setAttribute("aria-label",name);b.title=name;
    if(path){
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("width","19");svg.setAttribute("height","19");
      const line=document.createElementNS(svg.namespaceURI,"path");
      line.setAttribute("d",path);line.setAttribute("fill","none");line.setAttribute("stroke","currentColor");
      line.setAttribute("stroke-width","1.8");line.setAttribute("stroke-linecap","round");line.setAttribute("stroke-linejoin","round");
      svg.append(line);b.append(svg);
    }
    b.onclick=e=>{if(e.isTrusted)fn()};return b;
  }
  const back=control(main,"back","Show Codex","M20 12H4m7-7-7 7 7 7",()=>change(false));
  back.append("Codex");
  const full=control(main,"full","Enter fullscreen","M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5",async()=>{
    try{
      if(document.fullscreenElement)await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    }catch{full.title="Use the window fullscreen shortcut"}
  });
  const actor=add(main,"canvas","actor");
  actor.width=256;actor.height=224;actor.setAttribute("aria-label","Mabel");
  const intro=add(main,"div","intro");
  const heading=add(intro,"h1","","Hello.");
  const sub=add(intro,"p","","What are we working on today?");
  add(main,"div","dock");
  const legend=add(main,"div","legend");
  add(legend,"span","key","Type");
  const voice=add(legend,"span","","Talk");
  const mini=showButton ? control(shadow,"mini","Open Mabel",
    "M12 2.6c-3.6 0-6.3 5.6-8.7 11.6-1.8 4.5.2 6.9 4.8 6.9h7.8c4.6 0 6.6-2.4 4.8-6.9C18.3 8.2 15.6 2.6 12 2.6Z M9.5 11.5v1.9m5-1.9v1.9",()=>change(true)) : null;
  if(mini)mini.hidden=true;
  const footerStyle=document.createElement("style");
  footerStyle.textContent="body [data-skydive-anchor]{margin-right:32px!important}";
  function place(button){
    if(!mini)return;
    const footer=document.body.querySelector("[data-skydive-anchor]");
    const r=footer?.getBoundingClientRect(), b=button?.getBoundingClientRect();
    mini.hidden=open || live || !b || !r || b.width<30 || r.width<60 ||
      b.y<innerHeight/2 || Math.abs(b.right-r.right)>2 || r.right+32>innerWidth+1;
    if(!mini.hidden){
      mini.style.left=Math.round(r.right)+"px";
      mini.style.top=Math.round(b.top)+"px";
      mini.style.color=getComputedStyle(button).color;
    }
  }
  const anchor=document.createElement("span");
  anchor.style.cssText="position:fixed;left:50%;transform:translateX(-50%);height:54px;pointer-events:none;bottom:clamp(38px,7.5vh,75px);min-width:94px";
  anchor.setAttribute("aria-hidden","true");
  const prefers=matchMedia("(prefers-reduced-motion: reduce)");
  let typing=false,open=false,live=false,spoken=false,large=false,talking=0,initial=performance.now(),frame=-1,raf;
  let body, inert, prior, waiting, where, disposed=false, serviceDown=false, preparing=false;
  function fullscreen(){
    full.title=document.fullscreenElement?"Exit fullscreen":"Enter fullscreen";
    full.setAttribute("aria-label",full.title);
    full.querySelector("path").setAttribute("d",document.fullscreenElement?
      "M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5":"M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5");
  }
  function paint(canvas,n){
    const ctx=canvas.getContext("2d");ctx.clearRect(0,0,256,224);
    ctx.drawImage(sheets[Math.floor(n/80)],n%10*256,Math.floor(n%80/10)*224,256,224,0,0,256,224);
  }
  function animate(now){
    if(!large)return;
    const elapsed=Math.floor((now-(spoken?talking:initial))*.03);
    const n=prefers.matches?53:spoken?60+Math.max(0,elapsed)%120:elapsed<57?Math.max(0,elapsed):190+Math.floor(now*.03)%120;
    if(n!==frame){paint(actor,n);frame=n}
    if(!prefers.matches)raf=requestAnimationFrame(animate);
  }
  function sync(){
    const button=document.querySelector('aside[data-condux-skydive] > button[slot="voice-launch"]');
    const next=button?.dataset.state==="working", busy=button?.getAttribute("aria-busy")==="true";
    const editing=!!button?.parentElement?.hasAttribute("data-typing");
    typing=editing || (next && typing);
    main.classList.toggle("editing",editing);
    const scheme=button?.parentElement?.style.colorScheme;
    main.classList.toggle("light",scheme==="light" || (scheme!=="dark" && !matchMedia("(prefers-color-scheme: dark)").matches));
    live=next;
    const single=live&&!typing;
    main.classList.toggle("live",single);
    const width=single?"32px":"94px";
    anchor.style.minWidth=anchor.style.maxWidth=width;
    anchor.style.bottom=editing?"6px":innerHeight<=540?"30px":"clamp(38px,7.5vh,75px)";
    voice.textContent=live?"Stop":busy?"Cancel":"Talk";
    if(busy)serviceDown=false;
    heading.textContent=serviceDown?"Call interrupted":live?(spoken?"Speaking…":preparing?"Preparing voice…":typing?"Mic off":"Listening…"):busy?"Connecting…":"Hello.";
    sub.textContent=serviceDown?"Skydive is temporarily unavailable. Try again shortly.":live?"Sharing your screen":busy?"Waiting for Skydive":"What are we working on today?";
    const shown=open && !document.hidden && (!live || document.hasFocus());
    place(button);
    main.classList.toggle("away",live && !document.hasFocus());
    actor.hidden=!shown;
    const state=!open?"codex":!shown?"away":live||busy?"call":"home";
    if(where!==state){
      where=state;
      waiting?.(state);waiting=undefined;
    }
    if(large!==shown){
      large=shown;
      cancelAnimationFrame(raf);
      if(large){initial=performance.now();animate(initial)}

    }
  }
  function change(show){
    if(open===show)return;
    open=show;main.hidden=!show;
    if(show){
      body=document.body;prior=document.activeElement;inert=body.inert;body.inert=true;
      anchor.setAttribute("data-skydive-anchor","");
      document.documentElement.insertBefore(anchor,body);
      main.focus({preventScroll:true});
    }else{
      anchor.remove();
      if(body)body.inert=inert;
      if(document.fullscreenElement===document.documentElement)void document.exitFullscreen().catch(()=>{});
      if(prior?.isConnected)prior.focus({preventScroll:true});
    }
    sync();
  }
  const observer=new MutationObserver(sync);
  const watch=()=>{
    observer.disconnect();
    const aside=document.querySelector("aside[data-condux-skydive]");
    if(aside){
      observer.observe(aside,{attributes:true,attributeFilter:["style","data-typing"]});
      const button=aside.querySelector('[slot="voice-launch"]');
      if(button)observer.observe(button,{attributes:true,attributeFilter:["aria-busy","data-state","style","hidden"]});
    }
    sync();
  };
  const mounted=new MutationObserver(watch);
  const changes=["focus","blur","resize","visibilitychange"];
  const key=e=>{
    if(e.isTrusted && open && e.key==="Escape" && !document.fullscreenElement &&
       !document.querySelector("aside[data-condux-skydive][data-typing]"))change(false);
  };
  function dispose(){
    disposed=true;
    observer.disconnect();mounted.disconnect();
    for(const event of changes)window.removeEventListener(event,sync);
    window.removeEventListener("keydown",key,true);
    document.removeEventListener("fullscreenchange",fullscreen);
    change(false);cancelAnimationFrame(raf);waiting?.(null);waiting=undefined;
    shell.remove();anchor.remove();footerStyle.remove();
    delete globalThis.__mabelHome;
  }
  document.documentElement.append(shell);
  if(mini)document.head.append(footerStyle);
  main.hidden=true;
  mounted.observe(document.documentElement,{childList:true});
  for(const event of changes)window.addEventListener(event,sync);
  window.addEventListener("keydown",key,true);
  document.addEventListener("fullscreenchange",fullscreen);
  globalThis.__mabelHome={
    dispose, show:()=>change(true),
    unavailable(){serviceDown=true;sync()},
    voice(on){
      preparing=on==="pending";
      if(!spoken && on===true)talking=performance.now();
      spoken=on===true;
      sync();
    },
    wait(last){return disposed?null:where!==last?where:new Promise(resolve=>{waiting=resolve})},
  };
  change(initiallyOpen);watch();
  return true;
}

// Wait on visibility changes. No polling of the DOM or of account settings.
// Only a fixed scene state crosses back to the local overlay.
function attach(origin, current, trace, initiallyOpen=process.env.CONDUX_MABEL_HOME==="1",
                showButton=process.env.CONDUX_MABEL_BUTTON==="1") {
  const run=code=>origin.executeJavaScriptInIsolatedWorld(WORLD,[{code}],false);
  let mounted=false, where="codex", generation=0, endGreeting;
  const report=()=>trace?.("mabel-scene-unavailable");
  function stopGreeting(){
    if(!endGreeting)return;
    endGreeting();
    endGreeting=undefined;
  }
  function dispose(){
    where="codex";
    if(!mounted)return;
    mounted=false;
    stopGreeting();
    generation++;
    if(!origin.isDestroyed())void run("globalThis.__mabelHome?.dispose()").catch(()=>{});
  }
  async function mount(token){
    try{
      const files=await artwork(process.env.HOME);
      if(generation!==token || !current())return;
      if(!await run("("+install.toString()+")("+JSON.stringify(files)+","+initiallyOpen+","+showButton+")"))throw Error();
      while(generation===token && !origin.isDestroyed()){
        const value=await run("globalThis.__mabelHome?.wait("+JSON.stringify(where)+")");
        if(generation!==token || !["home","call","away","codex"].includes(value))return;
        const entered=where==="codex" && value==="home";
        where=value;
        // A greeting belongs to an explicit visit, never a refocus or the
        // transition back to idle at the end of a call.
        if(entered && current()){
          const cancel=require("./mabel.cjs").greet(on=>{
            if(mounted && token===generation && endGreeting===cancel){
              if(!on)endGreeting=undefined;
              void run("globalThis.__mabelHome?.voice("+on+")").catch(report);
            }
          });
          endGreeting=cancel;
        }else if(endGreeting && (where==="codex" || where==="call")){
          stopGreeting();
          void run("globalThis.__mabelHome?.voice(false)").catch(report);
        }
      }
    }catch{if(generation===token){dispose();report()}}
  }
  return {
    update(allowed){
      if(!allowed){dispose();return}
      if(!mounted&&current()){mounted=true;void mount(++generation)}
    },
    get selected(){return mounted && where!=="codex"},
    get visible(){return (where==="home" || where==="call") && !origin.isDestroyed() && origin.isFocused()},
    show(){
      if(!mounted || !current())return;
      const win=origin.getOwnerBrowserWindow?.();
      if(!win || win.isDestroyed())return;
      if(win.isMinimized())win.restore();
      win.show();win.focus();
      void run("globalThis.__mabelHome?.show()").catch(report);
    },
    unavailable(){
      if(mounted && !origin.isDestroyed())void run("globalThis.__mabelHome?.unavailable()").catch(report);
    },
    speaking(on){
      const state=on==="pending"?'"pending"':String(on===true);
      if(mounted && !origin.isDestroyed())void run("globalThis.__mabelHome?.voice("+state+")").catch(report);
    },
    dispose,
  };
}
module.exports={attach,artwork,install};
