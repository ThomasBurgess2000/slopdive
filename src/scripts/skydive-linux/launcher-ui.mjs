// Serialized into the pinned webview. No owner, gate, grant or native
// callback crosses this boundary. The renderer may send only user intent.
// Local drafts have no send or permission controls. A warm open reuses
// the current window's editor until the host retires its owner.
export function launcherLayout(stage, expandedSetup, canRequest, permission) {
  if (!["launcher", "setup-only", "local", "onboarding", "pending", "starting", "composer"].includes(stage)) return null;
  const missing = stage === "setup-only";
  return {
    missing, expanded: missing ? expandedSetup : stage !== "launcher",
    composing: stage === "composer", permission: stage === "onboarding" && canRequest === true,
    // A missing binding changes through the host's notification, never
    // through a repeat Open. Only a real onboarding can be resumed.
    retry: stage === "onboarding" && (permission === "selected" || permission === "unavailable"),
  };
}

// The builder supplies the encoder's byte limit. HTML maxLength counts
// UTF-16 code units and would truncate pasted text before validation.
export function draftFeedback(text, maximum) {
  if (typeof text !== "string" || /[\ud800-\udfff]/u.test(text)) {
    return { valid: false, message: "Replace invalid Unicode characters before sending." };
  }
  if (!text.trim()) return { valid: false, message: "Enter a message before sending." };
  const limit = maximum.toLocaleString("en-US");
  if (text.length > maximum) {
    return { valid: false, message: "Shorten your message to " + limit + " UTF-8 bytes or fewer." };
  }
  const used = new TextEncoder().encode(text).byteLength;
  if (used > maximum) {
    const extra = used - maximum;
    return { valid: false, message: "Remove at least " + extra.toLocaleString("en-US") +
      " UTF-8 byte" + (extra === 1 ? "" : "s") + " to fit the " + limit + "-byte limit." };
  }
  return { valid: true, message: used.toLocaleString("en-US") + " / " + limit + " UTF-8 bytes" };
}

// Render only a single fixed-size generated luma strip. Never resize a
// submitted image or interpret its bytes as text, markup or a URL.
export function paintGeneratedStrip(canvas, strip) {
  if (canvas.width !== 640 || canvas.height !== 64 ||
      typeof strip !== "string" || strip.length !== 54616) throw Error("Invalid generated strip");
  const bytes = atob(strip);
  if (bytes.length !== 640 * 64) throw Error("Invalid generated strip");
  const ctx = canvas.getContext("2d", { alpha: false });
  const image = ctx.createImageData(640, 64);
  for (let i = 0; i < bytes.length; ++i) {
    const offset = i * 4;
    image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = bytes.charCodeAt(i);
    image.data[offset + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

export function createLauncher(target, layout, feedback, maximum, paintStrip) {
  let host, ui, stopped = false, pending = false, setupOnly = false, generation = 0, timer;
  let voiceClick = 0, lastEscape = 0, folded = false;
  const quick = () => voiceClick > 0 && performance.now()-voiceClick < 3850 &&
    navigator.userActivation.isActive && document.hasFocus();
  let closing = false, awaitingDisplay = false, launching;
  let fieldTurn = 0, opening;
  const selector = "[data-condux-skydive]";
  const absent = () => !host && !ui && !document.querySelector(selector);
  function remove() {
    voiceClick = 0;
    launching = undefined;
    folded = false;
    if (host) document.querySelector("[data-skydive-anchor]")?.style.removeProperty("width");
    awaitingDisplay = false;
    if (ui) {
      ++fieldTurn;
      opening = undefined;
      renderField(null);
      ui.output.textContent = "";
      ui.draft.value = "";
    }
    host?.remove();
    setupOnly = false;
    host = ui = null;
  }
  function cancel() {
    ++generation;
    clearTimeout(timer);
    remove();
    void target.cancel().catch(() => {});
  }
  function element(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  }
  function build() {
    host = document.createElement("aside");
    host.dataset.conduxSkydive = "";
    // The host is a sibling of body. Honor a shell that sets the system
    // color scheme on body rather than the document root.
    if (document.body) host.style.colorScheme=getComputedStyle(document.body).colorScheme;
    // The stock capture listener sees the host in composedPath(), not the
    // closed shadow's textarea. Use its own typing and paste boundary.
    host.setAttribute("data-codex-character-input-boundary", "");
    host.setAttribute("aria-label", "Skydive");
    const root = host.attachShadow({ mode: "closed" });
    element(root, "style", [
      ":host{all:initial;position:fixed;right:20px;bottom:20px;z-index:900;color-scheme:inherit;",
      "font:14px/1.5 system-ui;color:CanvasText;",
      "--skydive-ink:var(--app-color-text-foreground,CanvasText);",
      "--skydive-panel:var(--app-color-background-elevated-primary-opaque,Canvas)}",
      ":host-context([data-theme=dark]){color-scheme:dark}",
      ":host-context([data-theme=light]){color-scheme:light}",
      "[hidden]{display:none!important}",
      "button,textarea,::slotted(button){font:inherit;color:inherit;border:1px solid color-mix(in srgb,CanvasText 20%,transparent);",
      "border-radius:10px;background:Canvas;padding:8px 13px}button{cursor:pointer}",
      "button:disabled{opacity:.55;cursor:default}button:focus-visible,textarea:focus-visible{outline:2px solid Highlight}",
      ".main,::slotted(button){background:CanvasText;color:Canvas;font-weight:550;border-radius:22px;cursor:pointer;",
      "background:light-dark(var(--skydive-ink),color-mix(in srgb,var(--skydive-ink) 11%,var(--skydive-panel)));",
      "color:light-dark(Canvas,var(--skydive-ink))}",
      ".main:enabled:hover,::slotted(button:enabled:hover){filter:brightness(1.14)}",
      ".main:enabled:active,::slotted(button:enabled:active){filter:brightness(.92)}",
      // The microphone lives in the outer document so the isolated
      // gesture observer can verify the exact element. Keep the global
      // app button reset from collapsing its real pointer target.
      "::slotted(button[slot=private-voice]){min-height:38px!important;min-width:128px!important;",
      "padding:8px 13px!important;border-radius:22px!important;cursor:pointer!important;",
      "background:light-dark(var(--skydive-ink),color-mix(in srgb,var(--skydive-ink) 11%,var(--skydive-panel)))!important;",
      "color:light-dark(Canvas,var(--skydive-ink))!important;",
      "border:1px solid color-mix(in srgb,CanvasText 20%,transparent)!important}",
      "::slotted(button[hidden]){display:none!important}",
      ":host([data-voice]){inset:0 auto auto 0;z-index:9999}",
      ":host([data-voice]) section{position:fixed;top:54px;left:50%;transform:translateX(-50%);",
      "box-shadow:0 8px 28px #0003;background:var(--skydive-panel);padding:12px 16px;border-radius:20px}",
      "::slotted(button[slot=voice-launch]){position:fixed!important;display:inline-flex!important;",
      "align-items:center!important;justify-content:center!important;cursor:pointer!important;",
      "height:32px!important;width:32px!important;box-sizing:border-box!important;",
      "padding:0!important;border:none!important;border-radius:50%!important;box-shadow:none!important;",
      "background:transparent!important;color:var(--skydive-ink)!important;-webkit-app-region:no-drag!important}",
      "::slotted(button[slot=voice-launch]:hover){background:color-mix(in srgb,var(--skydive-ink) 9%,transparent)!important}",
      "::slotted(button[slot=voice-launch][hidden]){display:none!important}",
      "::slotted(button[slot=voice-launch][aria-busy=true]){cursor:progress!important;",
      "border:2px solid color-mix(in srgb,currentColor 20%,transparent)!important;",
      "border-top-color:currentColor!important;animation:skydive-connect 1s linear infinite}",
      "@keyframes skydive-connect{to{transform:rotate(360deg)}}",
      "section{background:Canvas;padding:16px;border-radius:18px;box-shadow:0 4px 24px #0002;",
      "border:1px solid color-mix(in srgb,CanvasText 16%,transparent);width:min(335px,calc(100vw - 76px))}",
      "header{display:flex;align-items:center;justify-content:space-between;font-size:16px}",
      "header button{border:0;font-size:13px}p{margin:10px 0;opacity:.85}",
      "::slotted(output){display:block;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;max-height:32vh;margin:12px 0}",
      "::slotted(output[hidden]){display:none!important}",
      "textarea{display:block;width:100%;box-sizing:border-box;resize:vertical;margin:10px 0}",
      ".type-key,.write button{display:inline-grid;place-items:center;background:transparent;color:var(--skydive-ink);",
      "border:0;box-sizing:border-box;padding:0;border-radius:50%;width:32px;height:32px;-webkit-app-region:no-drag}",
      ".type-key{position:fixed;z-index:2;opacity:.72}",
      ".type-key[aria-busy=true] svg{visibility:hidden}",
      ".type-key[aria-busy=true]:after,.write[data-connecting] .quiet:before{content:'';display:inline-block;",
      "width:14px;height:14px;border:2px solid color-mix(in srgb,currentColor 22%,transparent);",
      "border-top-color:currentColor;border-radius:50%;animation:skydive-connect 1s linear infinite}",
      ".type-key[aria-busy=true]:after{position:absolute}.write[data-connecting] .quiet{display:flex;align-items:center;gap:6px}",
      ".write[data-connecting] .quiet:before{width:10px;height:10px}",
      ".write .retry-text{width:auto;border-radius:14px;padding:0 10px;background:color-mix(in srgb,currentColor 9%,transparent)}",
      ".type-key:hover,.type-key[aria-expanded=true],.write button:hover{opacity:1;background:color-mix(in srgb,currentColor 9%,transparent)}",
      ":host([data-unavailable]) .type-key,:host([data-unavailable]) ::slotted(button[slot=voice-launch]){",
      "color:light-dark(#ae3939,#ffaaaa)!important;opacity:1;cursor:help!important;",
      "background:color-mix(in srgb,currentColor 9%,transparent)!important}",
      ":host([data-unavailable]) .type-key:hover,:host([data-unavailable]) ::slotted(button[slot=voice-launch]:hover){",
      "background:color-mix(in srgb,currentColor 17%,transparent)!important}",
      ".write{position:fixed;bottom:64px;left:14px;box-sizing:border-box;width:min(428px,calc(100vw - 28px));",
      "padding:12px 14px 13px;border-radius:22px;background:var(--skydive-panel);color:var(--skydive-ink);",
      "box-shadow:0 12px 34px #0002,0 2px 6px #0001;border:1px solid color-mix(in srgb,currentColor 15%,transparent);",
      "max-height:calc(100vh - 80px);overflow:auto;-webkit-app-region:no-drag;line-height:1.45}",
      ".write header,.tools,.entry{display:flex;align-items:center;gap:8px}.write header{justify-content:flex-start;font-size:14px}",
      ".write strong{font-weight:600}.quiet{font-size:12px;opacity:.72}.write .x{margin-left:auto;width:26px;height:26px}",
      ".write .entry{align-items:flex-end;margin:8px -3px 10px;border-radius:14px;padding:7px 7px 7px 12px;",
      "background:color-mix(in srgb,currentColor 5%,transparent);border:1px solid transparent}",
      ".write .entry:focus-within{border-color:color-mix(in srgb,currentColor 25%,transparent)}",
      ".entry textarea{font:inherit;line-height:21px;min-width:0;resize:none;margin:0;padding:5px 0;",
      "background:none;color:inherit;border:0;outline:none;max-height:130px}.entry textarea::placeholder{color:inherit;opacity:.56}",
      ".entry .send{flex-shrink:0;background:var(--skydive-ink);color:var(--skydive-panel)}",
      ".entry .send:hover{background:var(--skydive-ink);filter:brightness(.86)}.entry .send:disabled{opacity:.34}",
      ".write .end{margin-left:auto;width:auto;height:26px;border-radius:16px;color:light-dark(#b32520,#ff9990);",
      "background:color-mix(in srgb,#e74943 12%,transparent);font-size:12px;padding:0 12px}",
      ".write.notice{width:min(360px,calc(100vw - 28px));padding:14px 16px;border-radius:16px}",
      ".notice .explain{font-size:13px;margin:6px 0 12px;line-height:1.55}",
      "::slotted(button[slot=restart-app]){display:inline-flex!important;align-items:center!important;",
      "width:auto!important;height:32px!important;padding:0 14px!important;cursor:pointer!important;",
      "border-radius:16px!important;border:0!important;font:500 13px system-ui!important;",
      "background:var(--skydive-ink)!important;color:var(--skydive-panel)!important;-webkit-app-region:no-drag!important}",
      "::slotted(button[slot=restart-app]:hover){filter:brightness(.88)}",
      "::slotted(button[slot=restart-app]:disabled){opacity:.6;cursor:progress!important}",
      ".availability-ready{position:fixed;bottom:64px;left:14px;padding:8px 14px;pointer-events:none;",
      "font-size:13px;border-radius:14px;background:var(--skydive-panel);box-shadow:0 3px 20px #0002}",
      ".write .reply{white-space:pre-wrap;overflow-wrap:anywhere;max-height:20vh;overflow:auto;margin:8px 0}",
      ".tools{font-size:12px;min-height:19px}.tools span{opacity:.76}.write[data-live] strong:before{",
      "content:'';display:inline-block;width:7px;height:7px;background:#29b17e;border-radius:50%;margin:0 7px 2px 0}",
    ].join(""));
    const button = (parent, title, command, primary = false) => {
      const node = element(parent, "button", title);
      node.type = "button";
      if (primary) node.className = "main";
      node.addEventListener("click", event => {
        if (!event.isTrusted) return;
        if (ui?.notice) {
          if (node === ui.launch) toggleNotice(ui.notice.box.hidden);
          return;
        }
        if (node.slot === "voice-launch" && ui?.nativeDesktop) {
          if (launching || node.dataset.state === "working") return void act("stop");
          toggleText(false);
          return void startVoice();
        }
        if (node.slot === "voice-launch" && node.dataset.state === "working") return void act("stop");
        if (node.slot === "voice-launch" && ui?.expanded) {
          folded = !folded;
          ui.panel.hidden = folded;
          return;
        }
        if (node.slot === "voice-launch" || command === "microphone") voiceClick = performance.now();
        void act(command);
      });
      return node;
    };
    const open = button(root, "Skydive", "open", true);
    const launchSlot = element(root,"slot");
    launchSlot.name = "voice-launch";
    const launch = button(host, "", "open");
    launch.slot = launchSlot.name;
    launch.dataset.skydiveLauncher = "true";
    // Original waveform mark for the Linux launcher.
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 20 20");
    icon.setAttribute("data-no-autosize", "");
    icon.setAttribute("aria-hidden","true");
    icon.style.cssText = "width:20px;height:20px;pointer-events:none;display:block";
    const mark = document.createElementNS(icon.namespaceURI, "path");
    mark.setAttribute("fill-rule", "evenodd");
    icon.append(mark);
    launch.append(icon);
    const glyphs = {
      closed: "M8.8 1h2.4v18H8.8zM4.6 4H7v12H4.6zM13 4h2.4v12H13zM.5 7h2.4v6H.5zM17.1 7h2.4v6h-2.4z",
      visible: "M4.4 7.6 5.6 6.4 10 10.8 14.4 6.4 15.6 7.6 10 13.2Z",
      working: "M10 1.25a8.75 8.75 0 1 1 0 17.5a8.75 8.75 0 1 1 0-17.5M7.8 6.8h4.4q1 0 1 1v4.4q0 1-1 1H7.8q-1 0-1-1V7.8q0-1 1-1Z"
    };
    launch.hidden = true;
    const panel = element(root, "section");
    panel.hidden = true;
    const header = element(panel, "header");
    element(header, "strong", "Skydive");
    button(header, "Close", "stop");
    const status = element(panel, "p");
    status.setAttribute("role", "status");
    const setup = button(panel, "Choose test display", "setup", true);
    const resume = button(panel, "Check again", "open");
    const voice = button(panel, "Start generated voice test", "voice", true);
    voice.hidden = true;
    const micSlot = element(panel, "slot");
    micSlot.name = "private-voice";
    const microphone = button(host, "Start microphone", "microphone", true);
    microphone.slot = micSlot.name;
    microphone.hidden = true;
    const selectPair = button(panel, "Choose private voice clips", "choose");
    selectPair.hidden = true;
    const slot = element(panel, "slot");
    slot.name = "companion-reply";
    const output = element(host, "output");
    output.slot = slot.name;
    output.dir = "auto";
    output.setAttribute("aria-live", "polite");
    output.setAttribute("aria-label", "Session text");
    const draft = element(panel, "textarea");
    draft.hidden = true;
    draft.placeholder = "Message Skydive";
    draft.setAttribute("aria-label", draft.placeholder);
    const hint = element(panel, "p");
    hint.id = "draft-status";
    hint.setAttribute("role", "status");
    hint.style.cssText = "margin:4px 0 12px;font-size:12px";
    draft.setAttribute("aria-describedby", hint.id);
    draft.addEventListener("input", () => {
      const valid = checkDraft();
      if (ui?.local && ui.draft === draft && (valid || !draft.value)) {
        void target.editLocal(ui.editId, draft.value).catch(() => {});
      }
    });
    draft.rows = 2;
    const submit = button(panel, "Send", "submit", true);
    const interrupt = button(panel, "Stop", "stop");
    draft.addEventListener("keydown", event => {
      if (!ui?.local && event.isTrusted && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void act("submit");
      }
    });
    ui = { open, launch, mark, glyphs, panel, status, setup, resume, voice, microphone, selectPair, output, draft, hint, submit, interrupt };
    const iconButton=(parent,name,title,path)=>{
      const b=element(parent,"button");
      b.type="button";
      b.className=name;
      b.title=title;
      b.setAttribute("aria-label",title);
      const svg=document.createElementNS(icon.namespaceURI,"svg");
      svg.setAttribute("viewBox","0 0 24 24");
      svg.setAttribute("width",name==="x"?"16":"19");
      svg.setAttribute("height",name==="x"?"16":"19");
      svg.setAttribute("aria-hidden","true");
      const p=document.createElementNS(icon.namespaceURI,"path");
      for(const [key,val] of Object.entries({d:path,fill:"none",stroke:"currentColor","stroke-width":"1.8",
        "stroke-linecap":"round","stroke-linejoin":"round"}))p.setAttribute(key,val);
      svg.append(p);b.append(svg);return b;
    };
    const textTitle="Share screen and type to Skydive · Mic off · Ctrl+Shift+Space";
    const key=iconButton(root,"type-key",textTitle,
      "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 9h.2M10 9h.2M14 9h.2M18 9h.2M6 12h.2M10 12h.2M14 12h.2M18 12h.2M8 15.5h8");
    const box=element(root,"div");
    key.hidden=box.hidden=true;
    box.className="write";
    box.setAttribute("role","dialog");
    box.setAttribute("aria-label","Type to Skydive");
    key.setAttribute("aria-expanded","false");
    const heading=element(box,"header");
    element(heading,"strong","Skydive");
    const indicator=element(heading,"span","Mic off");indicator.className="quiet";
    const x=iconButton(heading,"x","Hide composer","M6 6l12 12M6 18 18 6");
    const reply=element(box,"div");reply.className="reply";reply.hidden=true;
    reply.setAttribute("aria-live","polite");reply.dir="auto";
    const entry=element(box,"div");entry.className="entry";
    const field=element(entry,"textarea");
    field.rows=1;field.dir="auto";field.spellcheck=false;
    field.placeholder="Ask Skydive to do something…";
    field.setAttribute("aria-label","Message Skydive");
    const send=iconButton(entry,"send","Send to Skydive · Enter","M12 19V5m-6 6 6-6 6 6");
    send.disabled=true;
    const tools=element(box,"div");tools.className="tools";
    const note=element(tools,"span");note.setAttribute("role","status");
    const end=element(tools,"button","Stop");end.className="end";end.hidden=true;
    const retry=element(tools,"button","Retry");
    retry.className="retry-text";retry.hidden=true;
    retry.addEventListener("click",e=>{if(e.isTrusted)void connectText();});
    ui.text={key,box,field,send,indicator,reply,note,end,retry,textTitle,live:false,busy:false,connecting:false};
    key.addEventListener("click",e=>{
      if (!e.isTrusted) return;
      if (ui?.notice) return toggleNotice(ui.notice.box.hidden);
      toggleText(box.hidden);
    });
    x.addEventListener("click",e=>{if(e.isTrusted)toggleText(false);});
    end.addEventListener("click",e=>{if(e.isTrusted)void act("stop");});
    send.addEventListener("click",e=>{if(e.isTrusted)void sendText();});
    field.addEventListener("input",()=>updateText());
    field.addEventListener("keydown",e=>{
      if (!e.isTrusted || e.isComposing || e.repeat) return;
      if (e.key==="Enter" && !e.shiftKey) { e.preventDefault();void sendText(); }
    });
    // Mount the control only on an authorized, ready view. Neither the
    // local draft nor the ordinary Codex composer creates a preview.
    ui.fieldControl = () => {
      const box = element(panel, "div");
      box.style.cssText = "margin-top:12px";
      const toggle = button(box, "Add field to generated image", "field");
      const caption = element(box, "p", "Generated image only. Your desktop stays separate.");
      const canvas = element(box, "canvas");
      canvas.width = 640;
      canvas.height = 64;
      canvas.style.cssText = "width:100%;pointer-events:none";
      canvas.setAttribute("aria-label", "Read-only preview of the generated field");
      return { box, toggle, caption, canvas };
    };
    document.documentElement.append(host);
  }
  function updateText(message) {
    const t=ui.text, check=feedback(t.field.value,maximum);
    t.field.style.height="auto";
    t.field.style.height=Math.min(130,Math.max(31,t.field.scrollHeight))+"px";
    t.send.disabled=!t.live || t.connecting || t.busy || !check.valid;
    t.field.readOnly=t.busy;
    t.box.toggleAttribute("data-live",t.live);
    t.box.toggleAttribute("data-connecting",t.connecting);
    t.key.setAttribute("aria-busy",String(t.connecting));
    t.key.title=t.connecting?"Cancel connection":t.live?"Type to Skydive · Ctrl+Shift+Space":t.textTitle;
    t.key.setAttribute("aria-label",t.key.title);
    t.indicator.textContent=t.connecting?"Connecting… · Mic off":t.live?"Sharing screen · Mic off":"Mic off";
    t.end.hidden=!(t.live || t.connecting || t.busy);
    t.end.textContent=t.connecting?"Cancel":"Stop";
    t.retry.hidden=t.live || t.connecting || t.busy;
    t.note.textContent=message || (t.field.value && !check.valid ? check.message :
      t.connecting?"Setting up screen sharing and control…":
      t.busy?"Sending…":t.live?"Enter to send · Shift+Enter for a new line":"Not connected. Your draft hasn’t been sent.");
  }
  function toggleText(show) {
    const t=ui?.text;
    if (!t || (show && (!ui.nativeDesktop || t.key.hidden || (launching && !t.live)))) return;
    if (!show && t.connecting) return void act("stop");
    t.box.hidden=!show;
    host.toggleAttribute("data-typing",show);
    t.key.setAttribute("aria-expanded",String(show));
    if (show) {
      t.box.getRootNode().querySelector(".availability-ready")?.remove();
      t.field.focus({preventScroll:true});
      if (!t.live && !t.busy) void connectText();
      else updateText();
    }
  }
  async function connectText() {
    const t=ui?.text;
    if (!t || t.box.hidden || t.live || t.busy || stopped || closing || launching ||
        !ui.nativeDesktop || !document.hasFocus()) return;
    // Focus the composer within the trusted opener gesture. No field value
    // is passed with the launch. Enter during setup must never queue a send.
    t.field.focus({preventScroll:true});
    const ticket=launching={};
    ++generation;
    clearTimeout(timer);
    t.connecting=true;
    updateText();
    let ready=false;
    try {
      ready=await target.startText()===true;
    } catch { /* Retry stays an explicit action. */ }
    finally {
      if (launching===ticket && ui?.text===t) {
        launching=undefined;
        t.connecting=false;
        t.live=ready;
        updateText(ready?undefined:"Couldn’t connect. Your draft hasn’t been sent.");
        await update();
      }
    }
  }
  async function sendText() {
    const t=ui?.text;
    if (!t || !t.live || t.connecting || t.box.hidden || t.busy || stopped || closing ||
        launching || !ui.nativeDesktop || !document.hasFocus() || !feedback(t.field.value,maximum).valid) return;
    t.field.focus({preventScroll:true});
    const draft=t.field.value;
    const ticket=launching={};
    ++generation;
    clearTimeout(timer);
    t.busy=true;
    updateText();
    let ok=false;
    try {
      ok=await target.sendText(draft)===true;
    } catch { /* Keep the draft for an explicit retry. */ }
    finally {
      if (launching===ticket && ui?.text===t) {
        launching=undefined;
        t.busy=false;
        if (ok) t.field.value="";
        updateText(ok?"Sent · Shift+Enter for a new line":"Couldn’t send. Your message is still here.");
        await update();
      }
    }
  }
  function renderField(field) {
    if (!field || !["available", "opening", "active"].includes(field.phase)) {
      if (ui.field) {
        ui.field.canvas.width = 640;
        ui.field.box.remove();
        ui.field = undefined;
      }
      return;
    }
    const control = ui.field || (ui.field = ui.fieldControl());
    const { toggle, caption, canvas } = control;
    control.phase = field.phase;
    toggle.textContent = field.phase === "available" ? "Add field to generated image" :
      field.phase === "opening" ? "Cancel adding field" : "Remove field from generated image";
    caption.textContent = field.phase === "active" ? "Read-only preview of the generated field" :
      "Generated image only. Your desktop stays separate.";
    const strip = field.phase === "active" ? field.preview : null;
    if (!strip) {
      if (!canvas.hidden) canvas.width = 640;
      canvas.hidden = true;
      control.last = undefined;
      return;
    }
    if (strip === control.last) return;
    try { paintStrip(canvas, strip); }
    catch { withdraw(); return; }
    control.last = strip;
    canvas.hidden = false;
  }
  function withdraw() {
    ++fieldTurn;
    const hide = opening !== undefined || (ui?.field && ui.field.phase !== "available");
    opening = undefined;
    if (ui?.field) renderField(null);
    if (hide) void target.hideGeneratedField().catch(() => { if (!stopped) cancel(); });
  }
  function checkDraft(rejected = false, attempted = false) {
    if (!ui || ui.draft.hidden) return false;
    const result = feedback(ui.draft.value, maximum);
    const valid = result.valid && !rejected;
    ui.submit.disabled = ui.local || !valid;
    ui.draft.setAttribute("aria-invalid", String(!valid && (attempted || rejected || ui.draft.value.length > 0)));
    ui.hint.textContent = rejected && result.valid ? "Your message was not sent. Edit it and try again." :
      !ui.draft.value && !attempted && !rejected ? "" : result.message;
    return valid;
  }
  function placeButtons(withKeyboard, listening=false) {
    // The inactive footer only updates its layout, not the session view.
    // Follow the same app theme in either state, including live changes.
    if (withKeyboard && document.body) {
      const theme=document.documentElement.dataset.theme || document.body.dataset.theme;
      const scheme=["dark","light"].includes(theme)?theme:getComputedStyle(document.body).colorScheme;
      if (scheme!==host.style.colorScheme) host.style.colorScheme=scheme;
    }
    const anchor = document.querySelector("[data-skydive-anchor]");
    const width=withKeyboard?"64px":"32px";
    if (anchor && anchor.style.width !== width) anchor.style.width = width;
    const box = anchor?.getBoundingClientRect();
    const docked = box && box.x >= 0 && box.width >= 30 && box.right <= innerWidth &&
      box.y > innerHeight / 2 && box.y < innerHeight;
    ui.launch.hidden = !docked;
    if (docked) {
      ui.launch.style.left = Math.round(box.right-32) + "px";
      ui.launch.style.top = Math.round(Math.min(innerHeight-32,box.top+box.height/2-16)) + "px";
      ui.text.key.style.left=Math.round(box.left)+"px";
      ui.text.key.style.top=ui.launch.style.top;
    }
    ui.text.key.hidden=!withKeyboard || !docked || box.width<60 || listening;
  }

  // A notice is local UI only. It never has a launch revision, a draft
  // or a microphone gesture. A successful retry needs a new, explicit click.
  const messages = {
    account: "Skydive isn’t available for this account right now. Check your plan, workspace and region. If you use a VPN, its location may affect availability.",
    "sign-in": "Sign in to Codex with an account that has Skydive access.",
    policy: "Your current network policy doesn’t allow Skydive calls. Check with your workspace administrator.",
    desktop: "Skydive can’t reach desktop sharing. Check your Linux desktop portal and PipeWire.",
    checking: "Codex hasn’t confirmed Skydive access yet. Check your connection and allow a moment for sign-in."
  };
  function showNotice(reason) {
    if (!ui?.notice) {
      if (host) remove();
      build();
      host.setAttribute("data-voice","");
      host.setAttribute("data-unavailable","");
      ui.open.hidden=true;
      const root=ui.status.getRootNode();
      const box=element(root,"div");
      box.className="write notice";
      box.hidden=true;
      box.setAttribute("role","dialog");
      box.setAttribute("aria-label","Skydive availability");
      const heading=element(box,"header");
      element(heading,"strong","Skydive availability");
      const close=element(heading,"button","×");
      close.className="x";
      close.setAttribute("aria-label","Close");
      const body=element(box,"div");
      body.className="explain";
      body.setAttribute("role","status");
      const slot=element(box,"slot");
      slot.name="restart-app";
      const restart=element(host,"button","Restart Skydive app");
      restart.type="button";
      restart.slot=slot.name;
      ui.notice={box,body,restart};
      close.addEventListener("click",()=>toggleNotice(false));
      restart.addEventListener("click",event=>{
        if (event.isTrusted && document.hasFocus() && navigator.userActivation.isActive &&
            ui?.notice?.restart===restart && !box.hidden) void restartApp(ui.notice);
      });
      for (const button of [ui.launch,ui.text.key]) {
        button.title=button===ui.launch?"Check Skydive voice availability":"Check Skydive text availability";
        button.setAttribute("aria-label",button.title);
        button.setAttribute("aria-haspopup","dialog");
        button.setAttribute("aria-expanded","false");
      }
      // The isolated microphone listener only accepts the actual launcher.
      delete ui.launch.dataset.skydiveLauncher;
      ui.mark.setAttribute("d",ui.glyphs.closed);
      ui.mark.setAttribute("fill","currentColor");
      ui.mark.setAttribute("fill-opacity","1");
    }
    const n=ui.notice;
    if (!n.busy) n.body.textContent=messages[reason] || messages.checking;
    placeButtons(true);
  }
  function toggleNotice(show) {
    if (!ui?.notice) return;
    const n=ui.notice;
    if (show) n.opener=document.activeElement===ui.launch ? ui.launch : ui.text.key;
    n.box.hidden=!show;
    for (const button of [ui.launch,ui.text.key]) button.setAttribute("aria-expanded",String(show));
    if (show) n.box.querySelector(".x").focus({preventScroll:true});
    else (n.opener || ui.text.key).focus({preventScroll:true});
  }
  async function restartApp(n) {
    if (n.busy || stopped || closing || launching || pending) return;
    n.busy=true;
    n.restart.focus({preventScroll:true});
    n.restart.textContent="Restarting Skydive app…";
    try {
      const accepted=await target.restartApp();
      if (accepted===true || ui?.notice!==n || stopped) return;
    } catch { /* A closed renderer will no longer use this notice. */ }
    if (ui?.notice!==n || stopped) return;
    n.busy=false;
    n.restart.textContent="Restart Skydive app";
    n.body.textContent="The app didn’t restart. You can quit this copy of Codex and reopen it from the Skydive launcher.";
  }
  function render(view, turn) {
    const announce=ui?.notice && !ui.notice.box.hidden;
    if (ui?.notice) remove();
    const state = view && layout(view.stage, setupOnly, view.canRequest, view.permission);
    if (!state) return remove();
    if (!host) build();
    const { missing, expanded, composing } = state;
    const desktop = view.guestDesktop === true;
    ui.nativeDesktop = view.nativeDesktop === true;
    if (announce && ui.nativeDesktop) {
      const ready=element(ui.status.getRootNode(),"div","Skydive is ready. Choose voice or text to start.");
      ready.className="availability-ready";
      ready.setAttribute("role","status");
      setTimeout(()=>ready.remove(),3500);
    }
    host.toggleAttribute("data-voice", desktop);
    ui.expanded = expanded;
    if (!expanded) folded = false;
    if (!desktop) ui.launch.hidden = true;
    if (desktop) {
      placeButtons(ui.nativeDesktop,view.voice==="listening");
      const t=ui.text,live=view.voice==="text" && view.session==="app-ready";
      if (t.live!==live) {
        t.live=live;
        updateText(live?undefined:"Sharing stopped. Reconnect to send your message.");
      }
      const textReply=live?view.reply||"":"";
      if (t.reply.textContent!==textReply) t.reply.textContent=textReply;
      t.reply.hidden=!textReply;
      const phase = view.voice === "listening" || live ? "working" :
        expanded && !folded && !quick() ? "visible" : "closed";
      if (phase !== ui.launch.dataset.state) {
        ui.launch.dataset.state = phase;
        ui.launch.title = ({closed:"Open Skydive",visible:"Hide Skydive",working:"Stop Skydive"})[phase];
        ui.launch.setAttribute("aria-label",ui.launch.title);
        ui.mark.setAttribute("d",ui.glyphs[phase]);
        ui.mark.setAttribute("fill",phase==="closed" ? "light-dark(#303238,white)" : "currentColor");
        ui.mark.setAttribute("fill-opacity",phase==="closed" ? ".44" : "1");
      }
    }
    if (turn === fieldTurn && opening === undefined) renderField(composing &&
      view.session === "app-ready" && view.field && document.hasFocus() ? view.field : null);
    const failed = Number.isInteger(view.lastStatus) && view.lastStatus >= 400 && view.lastStatus <= 599;
    const timedOut = view.noReply === "voice" || view.noReply === "calculator";
    ui.open.textContent = timedOut ? "Skydive · " + (view.noReply === "voice" ? "No reply" : "No action") :
      failed ? "Skydive · HTTP " + view.lastStatus : missing ? "Skydive setup" : "Skydive";
    ui.open.title = timedOut ? "The test stopped because the expected response did not arrive in time." :
      failed ? "The last session could not start. Open Skydive to try again." :
      view.nativeDesktop ? "Choose a display to share with Skydive." : "Open Skydive with the guest display. GNOME may ask you to choose it.";
    ui.open.hidden = desktop || expanded;
    ui.panel.hidden = ui.nativeDesktop || !expanded || folded || (desktop && view.voice === "listening");
    ui.setup.hidden = !state.permission;
    ui.setup.textContent = view.nativeDesktop ? "Share desktop" : view.guestDesktop ? "Share VM desktop" : "Choose test display";
    ui.resume.hidden = !state.retry;
    ui.manual = ["switching", "first", "second", "waiting", "sending", "complete", "result", "retired"].includes(view.voice);
    ui.voiceStep = view.voice;
    const readyMic = view.voice === "mic-ready" && view.session === "app-ready";
    ui.microphone.hidden = !(quick() && document.activeElement === ui.microphone) &&
      (!composing || view.canUseMicrophone !== true || (!readyMic && (view.voice !== "available" || view.session !== "closed")));
    ui.microphone.textContent = desktop || readyMic ? "Start microphone" : "Connect for voice";
    const continuation = view.voice === "started" && view.session === "app-ready";
    ui.selectPair.hidden = !composing || view.canChooseVoice !== true ||
      (!continuation && (view.voice !== "available" || view.session !== "closed"));
    ui.selectPair.textContent = continuation ? "Continue with Calculator" : "Choose private voice clips";
    ui.voice.hidden = view.guestDesktop || !composing || !["available", "first", "second"].includes(view.voice) ||
      view.session === "closing";
    ui.voice.textContent = view.voice === "first" ? "Send selected clip 1" :
      view.voice === "second" ? "Send selected clip 2" : "Start generated voice test";
    const selected = view.stage === "onboarding" && view.permission === "selected";
    if (selected && awaitingDisplay) {
      awaitingDisplay = false;
      const ticket = generation;
      queueMicrotask(() => { if (ticket === generation && !stopped && ui) void act("open"); });
    }
    if (view.stage === "onboarding" && !selected && view.permission !== "pending") awaitingDisplay = false;
    ui.interrupt.hidden = view.stage !== "pending" && !composing && !selected;
    ui.resume.textContent = selected ? "Continue" : "Check again";
    ui.interrupt.textContent = view.stage === "pending" ? "Cancel request" : "Stop";
    const wasHidden = ui.draft.hidden;
    const local = view.stage === "local" && view.settingsReady === true;
    const voiceOnly = view.guestDesktop || ui.manual || ["connecting", "mic-ready", "started", "requesting", "mic-preparing",
      "listening", "mic-open", "mic-result", "mic-stopped"].includes(view.voice);
    if (ui.local && (!local || ui.editId !== view.editId)) ui.draft.value = "";
    ui.local = local;
    ui.editId = local ? view.editId : undefined;
    ui.draft.placeholder = local ? "Local draft" : "Message Skydive";
    ui.draft.setAttribute("aria-label", ui.draft.placeholder);
    ui.draft.hidden = ui.hint.hidden = voiceOnly || (!composing && !local);
    ui.submit.hidden = voiceOnly || !composing;
    if (!composing && !local) {
      ui.draft.value = ui.hint.textContent = "";
      ui.submit.disabled = true;
    } else if (wasHidden) checkDraft();
    const reply = composing && view.session === "app-ready" && typeof view.reply === "string" ? view.reply : "";
    if (reply && view.labelStamp && view.labelStamp !== ui.stamp) {
      // Even identical preview and completed text require separate native
      // paint entries. Never reuse a previous operation's output element.
      const next = ui.output.cloneNode(false);
      next.setAttribute("elementtiming", view.labelStamp);
      next.hidden = false;
      next.textContent = reply;
      ui.output.replaceWith(next);
      ui.output = next;
      ui.stamp = view.labelStamp;
    }
    if (ui.output.textContent !== reply) ui.output.textContent = reply;
    ui.output.hidden = !reply;
    ui.status.textContent = local ?
      "Local draft only. No Skydive session client is connected. Microphone unavailable. Closing clears the draft. " +
      (view.dependency === "missing-media" ? "The media packages are missing or incompatible." :
       view.dependency === "missing-portal" ? "The display chooser is unavailable." :
       "No screen access has been requested.") :
      missing ? "This build has no signed-in Skydive session client." :
      selected ? "Your display is selected. Continue or stop to release access." :
      view.stage === "onboarding" ?
      (view.permission === "missing-media" ? "This system needs the Linux media packages before setup can continue." :
        view.permission === "missing-portal" ? "The display chooser is unavailable." :
        view.canRequest ? (view.permission === "declined" ? "You cancelled the request. " : "") +
        (view.nativeDesktop ? "Choose a display and allow keyboard and pointer control in the system dialog." : view.guestDesktop ? "Choose the VM display and allow keyboard and pointer control in the GNOME dialog." :
          "Choose the guest display in the Linux dialog. This test sends generated video and audio only. " +
          "No screen pixels are read. Remote control and microphone access stay off.") :
        "Desktop sharing setup is unavailable in this environment.") :
      view.stage === "pending" ? "Waiting for your choice in the Linux sharing dialog." :
      view.stage === "starting" ? "Opening Skydive…" :
      view.voice === "switching" ? "Finishing the generated test. Your clips are paused." :
      continuation && !ui.selectPair.hidden ?
        "The displayed answer matched. You can select two private clips for this same session." :
      view.voice === "first" ? "Send the first selected clip through the voice session." :
      view.voice === "waiting" ? "Clip 1 finished locally. Waiting for Calculator to open visibly." :
      view.voice === "second" ? "Calculator is visible. Send the second selected clip when ready." :
      view.voice === "complete" ? "Clip 2 finished locally. Waiting for Calculator to show a verified result." :
      view.voice === "result" && typeof view.product === "string" && /^(0|[1-9][0-9]{0,7})$/.test(view.product) ?
        "Calculator shows " + view.product + " on the private test desktop." :
      view.voice === "result" ? "Calculator changed. The displayed number could not be verified." :
      view.voice === "retired" ? "Voice selection expired. Close to release this session." :
      view.voice === "mic-ready" ? (view.nativeDesktop ? "Connected. Start microphone to share this desktop and control its apps by voice." : "Connected. Start microphone to share this VM desktop and control its apps by voice.") :
      view.voice === "requesting" ? "Waiting for microphone permission. Stop cancels." :
      view.voice === "mic-preparing" ? (view.nativeDesktop ? "Preparing your desktop and microphone…" : "Preparing your VM desktop and microphone…") :
      view.voice === "listening" ? (view.nativeDesktop ? "Sharing this desktop and microphone. You can switch apps. Stop ends sharing." : "Sharing this VM desktop and microphone. You can switch apps. Stop ends sharing.") :
      view.voice === "mic-stopped" ? "Microphone stopped. Close to release this session." :
      view.voice === "connecting" || view.voice === "sending" ? "Starting voice input. Your microphone is off." :
      view.voice === "started" && view.session === "app-ready" ?
        "Generated speech started. Your microphone is off. Stop ends this session." :
      view.voice === "started" ? "The voice test ended. Close and reopen to try again." :
      !ui.microphone.hidden ? (view.nativeDesktop ? "Control the visible desktop by voice. Your microphone is off." : "Control the visible VM desktop by voice. Your microphone is off.") :
      view.guestDesktop && view.voice === "available" ? "Preparing the microphone…" :
      view.voice === "available" ? "Start with generated speech. No typing required. Your microphone is off." :
      view.session === "app-ready" ? "Connected" :
      view.session === "closed" ? "Voice unavailable. You can send a message instead." : "Connecting…";
  }
  async function refresh() {
    const token = ++generation;
    const state = await target.availability();
    if (stopped || token !== generation) return state;
    const turn = fieldTurn;
    const view = await target.view();
    if (stopped || token !== generation) return state;
    if (state.visible===false && state.notice) showNotice(state.notice);
    else render(state.visible === true ? view : null, turn);
    return state;
  }
  // During an explicit start only, read the existing operation's progress.
  // No account refresh, permission request or second launch here.
  async function startVoice() {
    if (stopped || closing || launching || !ui?.nativeDesktop) return;
    const button = ui.launch;
    const ticket = launching = {};
    ++generation;
    clearTimeout(timer);
    button.setAttribute("aria-busy","true");
    button.title = "Connecting Skydive · Click to cancel";
    const hint = element(ui.status.getRootNode(),"span","Starting Skydive…");
    hint.setAttribute("role","status");
    const box=button.getBoundingClientRect();
    hint.style.cssText="pointer-events:none;position:fixed;white-space:nowrap;color:var(--skydive-ink);background:var(--skydive-panel);box-shadow:0 2px 12px #0002;padding:6px 10px;border-radius:9px;font-size:13px;bottom:"+
      Math.max(12,innerHeight-box.top+6)+"px;left:"+Math.max(10,Math.min(innerWidth-215,box.left-80))+"px";
    let progressTimer;
    async function progress(){
      if(launching!==ticket||stopped)return;
      try {
        const stage=await target.voiceProgress();
        if(launching!==ticket||stopped)return;
        const message=({"release":"Finishing previous call…","display":"Waiting for display…",
          "screen-permission":"Requesting display…","focus":"Waiting for Codex…",
          "mic-connect":"Connecting to Skydive…","microphone":"Starting microphone…",
          "first-frame":"Waiting for first frame…"})[stage];
        if(message)hint.textContent=message;
        progressTimer=setTimeout(progress,350);
      }catch{ /* The active attempt still owns its result. */ }
    }
    let started = false;
    try {
      const request=target.startVoice();
      progressTimer=setTimeout(progress,300);
      started = await request === true;
    }
    catch { /* The host retires the failed launch. Refresh the same button. */ }
    finally {
      clearTimeout(progressTimer);
      if (launching === ticket && !stopped && !started) {
        hint.textContent="Couldn’t start · Click to retry";
        setTimeout(()=>hint.remove(),3000);
      }else hint.remove();
      if (launching === ticket && !stopped) {
        launching = undefined;
        button.removeAttribute("aria-busy");
        button.title = started ? "Stop Skydive" : "Skydive could not start · Click to retry";
        await update();
      }
    }
  }
  async function act(command) {
    if (stopped || closing) return;
    if (command === "stop") {
      voiceClick = 0;
      ++generation;
      closing = true;
      clearTimeout(timer);
      remove();
      try { await target.stop(); }
      catch { if (!stopped) cancel(); }
      finally { closing = false; }
      if (!stopped) await update();
      return;
    }
    if (command === "field" && ui?.field && ui.field.phase !== "available") return withdraw();
    if (pending || opening !== undefined || !ui) return;
    if (command === "voice" && (ui.voice.hidden || !document.hasFocus())) return;
    if (command === "microphone" && (ui.microphone.hidden || !document.hasFocus())) return;
    if (command === "choose" && (ui.selectPair.hidden || !document.hasFocus())) return;
    if (command === "field") {
      if (ui.field?.phase !== "available" || !document.hasFocus()) return;
      const turn = ++fieldTurn;
      opening = turn;
      const token = generation;
      renderField({ phase: "opening" });
      try {
        await target.showGeneratedField();
        if (turn !== fieldTurn || stopped || token !== generation) return;
        const view = await target.view();
        if (turn === fieldTurn && !stopped && token === generation) {
          opening = undefined;
          render(view, ++fieldTurn);
        }
      } catch { if (turn === fieldTurn && !stopped) withdraw(); }
      finally { if (opening === turn) opening = undefined; }
      return;
    }
    if (command === "submit" && (ui.local || ui.submit.hidden || !checkDraft(false, true))) return;
    const openingPanel = command === "open" && ui.panel.hidden;
    pending = true;
    const token = ++generation;
    const draft = command === "submit" ? ui.draft.value : undefined;
    const manual = command === "voice" && ui.manual ? ui.voiceStep : null;
    const selectionStep = command === "choose" ? ui.voiceStep : undefined;
    const micReady = command === "microphone" && ui.voiceStep === "mic-ready";
    try {
      const state = await target.availability();
      if (token !== generation || stopped) return;
      if (!state.visible || !state.revision) return remove();
      if (command === "submit" && ui?.draft.value !== draft) return;
      if (state.status === "setup-only" && command !== "open") return remove();
      let result = await (command === "setup" ? target.setup(state.revision) :
        micReady ? target.startMicrophone(state.revision) :
        command === "microphone" ? target.connectForMicrophone(state.revision) :
        command === "choose" ? target.chooseVoicePair(state.revision, selectionStep) :
        manual ? target.startManualVoice(state.revision, manual) :
        command === "voice" ? target.startSyntheticVoice(state.revision) :
        command === "submit" ? target.submit(state.revision, draft) : target.checkLaunch(state.revision));
      if (token === generation && !stopped && command === "microphone" && !micReady &&
          result.status === "microphone-ready" && quick()) {
        const fresh = await target.availability();
        if (token === generation && !stopped && fresh.visible && fresh.revision && quick())
          result = await target.startMicrophone(fresh.revision);
      }
      if (token !== generation || stopped) return;
      if (command === "submit" && result.status === "invalid-draft") {
        if (ui?.draft.value === draft) checkDraft(true);
        return;
      }
      if (!result.visible) return remove();
      const turn = fieldTurn;
      const view = await target.view();
      if (token !== generation || stopped) return;
      if (command === "setup" && result.status === "pending") awaitingDisplay = true;
      render(view, turn);
      if (command === "open" && view?.guestDesktop && view.voice === "available" && view.canUseMicrophone && quick()) {
        queueMicrotask(() => { if (token === generation && !stopped && ui && quick()) void act("microphone"); });
      }
      if (openingPanel && view?.stage === "onboarding" && view.canRequest === true &&
          view.permission === "idle" && document.hasFocus() && navigator.userActivation.isActive) {
        queueMicrotask(() => { if (token === generation && !stopped && ui) void act("setup"); });
      }
      if (command === "submit" && ui && result.status === "handed-off" && ui.draft.value === draft) {
        ui.draft.value = "";
        checkDraft();
      }
    } catch {
      if (token !== generation || stopped) return;
      cancel();
    } finally { pending = false; }
  }
  async function follow() {
    if (stopped) return;
    const token = generation;
    // Only read the passive view while mounted. A hidden window never
    // polls the app server or repeats a gate evaluation on a timer.
    if (ui?.notice) {
      // The sidebar can mount or move after the account result arrives.
      // Only position the icons here, never poll the host for access.
      placeButtons(true);
    } else if (host && (!pending || !ui.panel.hidden)) {
      try {
        const turn = fieldTurn;
        const view = await target.view();
        if (token === generation && !stopped) render(view, turn);
      } catch { if (!stopped && token === generation) cancel(); }
    }
    if (!stopped && host) timer = setTimeout(follow, 250);
  }
  async function update() {
    if (closing || stopped || launching) return;
    clearTimeout(timer);
    const read = refresh();
    const token = generation;
    try { await read; }
    catch {
      if (token === generation && !stopped) cancel();
      return;
    }
    if (token === generation && !stopped && host) timer = setTimeout(follow, 250);
  }
  async function start() {
    await target.desktopAccess();
    let epoch = await target.watch(-1);
    // Codex publishes account and policy changes through watch(). Network
    // changes and window focus never trigger a settings fetch or a restart.
    const focus = () => { if (!host && !pending && !stopped) void update(); };
    const shortcut = event => {
      if (!event.isTrusted || event.repeat || !ui || !host?.hasAttribute("data-voice")) return;
      if (ui.notice) {
        if (event.ctrlKey && event.code==="Space" && !event.altKey && !event.metaKey) {
          event.preventDefault();
          toggleNotice(ui.notice.box.hidden);
        } else if (event.key==="Escape" && !ui.notice.box.hidden) {
          event.preventDefault();
          toggleNotice(false);
        }
        return;
      }
      if (event.ctrlKey && event.code === "Space" && !event.altKey && !event.metaKey) {
        event.preventDefault();
        if (event.shiftKey && ui.nativeDesktop) {
          toggleText(ui.text.box.hidden);
          return;
        }
        if (ui.nativeDesktop) {
          if (launching || ui.launch.dataset.state === "working") void act("stop");
          else { toggleText(false);void startVoice(); }
        } else if (!ui.expanded) void act("open");
        else { folded = !folded; ui.panel.hidden = folded; }
      }
      if (event.key === "Escape") {
        if (!ui.text.box.hidden) {
          if (!event.isComposing) {event.preventDefault();toggleText(false);}
          return;
        }
        const now = performance.now();
        if (lastEscape && now-lastEscape < 1000) { lastEscape = 0; void act("stop"); }
        else lastEscape = now;
      }
    };
    window.addEventListener("keydown", shortcut, true);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", withdraw);
    try {
      while (!stopped && epoch !== null) {
        await update();
        if (stopped) break;
        epoch = await target.watch(epoch);
        ++generation;
        if (!ui?.notice) remove();
      }
    } finally {
      window.removeEventListener("keydown", shortcut, true);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", withdraw);
      stop();
    }
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    cancel();
  }
  window.addEventListener("pagehide", stop, { once: true });
  return { absent, refresh, start };
}
