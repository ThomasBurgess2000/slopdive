// Optional renderer regression only. No external window, clipboard, browser
// profile, input device, real account decision, or session transport.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createLauncher, draftFeedback, launcherLayout, paintGeneratedStrip } from "./launcher-ui.mjs";
import { maximumDraftBytes } from "./connection/outgoing.mts";

// This function runs only on about:blank in the private offscreen page.
async function exercise(create, layout, feedback, paint, limit, stock, mark) {
  const check = (condition, step) => { if (!condition) throw Error(step); };
  // Detached canvas only, no launcher, permission or readiness transition.
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 64;
  const sample = "W".repeat(640 * 64 - 1) + "x";
  paint(canvas, btoa(sample));
  const ctx = canvas.getContext("2d");
  const image = ctx.getImageData(0, 0, 640, 64).data;
  for (let i = 0; i < sample.length; ++i) {
    const x = i * 4;
    check(image[x] === sample.charCodeAt(i) && image[x + 1] === image[x] &&
      image[x + 2] === image[x] && image[x + 3] === 255, "strip-luma");
  }
  for (const bytes of [btoa(sample + "x"), btoa(sample.slice(1)), btoa(" ".repeat(640 * 360)), null]) {
    let refused = false;
    try { paint(canvas, bytes); } catch { refused = true; }
    check(refused, "strip-overflow");
  }
  const composer = document.createElement("textarea");
  composer.value = "existing";
  document.body.append(composer);
  let redirected = 0, sent = 0, cancelled = 0, edits = 0, last = "", seen;
  const unregister = stock.composer(composer, { composerId: "unit", isPrimaryComposer: true });
  const composerController = {
    insertTextAtSelection(text) {
      ++redirected;
      composer.focus();
      composer.setRangeText(text, composer.selectionStart, composer.selectionEnd, "end");
    },
  };
  const release = stock.register(composer, event => stock.character({ event, composerController }));
  const inspect = event => {
    seen = { target: event.target, path: event.composedPath(), trusted: event.isTrusted };
  };
  window.addEventListener("keydown", inspect, true);

  // Presentation data only. Exercise the real launcher below the host
  // decision without clicking through a permission or dispatching a request.
  let view;
  const launcher = create({
    async availability() { return { visible: view !== null }; },
    async view() { return view; },
    async editLocal(id, draft) {
      check(id === view.editId, "stale-editor");
      ++edits;
      last = draft;
    },
    async submit() { ++sent; },
    async cancel() { ++cancelled; },
  }, layout, feedback, limit, paint);
  async function open(id) {
    let root;
    const attach = Element.prototype.attachShadow;
    // Retain a test-only reference to the browser-created root. Leave
    // native closed mode, event dispatch and retargeting unchanged.
    Element.prototype.attachShadow = function(options) {
      root = attach.call(this, options);
      return root;
    };
    view = { stage: "local", settingsReady: true, session: "closed", editId: id };
    try { await launcher.refresh(); }
    finally { Element.prototype.attachShadow = attach; }
    const host = document.querySelector("[data-condux-skydive]");
    check(host && host.hasAttribute(mark) && root.host === host &&
      root.mode === "closed" && host.shadowRoot === null, "closed-root");
    const draft = root.querySelector("textarea");
    check(!root.querySelector("canvas") && !root.textContent.includes("Add field to generated image"),
      "no-local-field-control");
    check(host.querySelector('button[slot="private-voice"]')?.hidden === true,
      "no-local-microphone");
    check(Array.from(root.querySelectorAll("button")).find(node =>
      node.textContent === "Choose private voice clips")?.hidden === true &&
      !root.textContent.includes("Continue with Calculator"), "no-local-calculator-choice");
    const send = Array.from(root.querySelectorAll("button")).find(el => el.textContent === "Send");
    check(!draft.hidden && draft.value === "" && send.hidden && send.disabled, "local-only");
    return { host, root, draft, send };
  }
  function dispatch(node, key, options = {}) {
    seen = undefined;
    const event = new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true, ...options });
    const allowed = node.dispatchEvent(event);
    check(seen && !seen.trusted, "capture");
    return allowed;
  }
  const { host, root, draft, send } = await open("first");
  draft.focus();
  const localFocus = () => document.activeElement === host && root.activeElement === draft;
  check(localFocus(), "initial-focus");
  // Negative control on the same DOM tree. The original listener must
  // reach the ordinary composer when the production boundary is absent.
  host.removeAttribute(mark);
  composer.setSelectionRange(8, 8);
  check(!dispatch(draft, "4") && redirected === 1 && composer.value === "existing4" &&
    document.activeElement === composer && draft.value === "", "unmarked-control");
  composer.setRangeText("", 8, 9, "end");
  host.setAttribute(mark, "");
  draft.focus();
  function edit(key) {
    check(dispatch(draft, key), "intercepted");
    check(seen.target === host && seen.path.includes(host) && !seen.path.includes(root) &&
      !seen.path.includes(draft) && localFocus(), "retarget");
    // Untrusted DOM events have no browser default typing action. Exercise
    // the engine's own editing commands only when the route allowed it.
    const before = edits;
    const ok = key === "Backspace" ? document.execCommand("delete") :
      document.execCommand("insertText", false, key);
    check(ok && edits === before + 1 && last === draft.value, "native-edit");
    check(redirected === 1 && composer.value === "existing" && localFocus(), "composer-changed");
  }
  edit("4");
  check(last === "4", "single");
  for (const key of "0175926384") edit(key);
  check(last === "40175926384", "long");
  draft.setSelectionRange(1, 4);
  edit("8");
  check(last === "485926384", "replace");
  edit("Backspace");
  check(last === "45926384", "delete");
  check(dispatch(draft, "Enter") && dispatch(draft, "4", { isComposing: true }) &&
    dispatch(draft, "v", { ctrlKey: true }), "editing-keys");
  await Promise.resolve();
  check(send.hidden && send.disabled && sent === 0 && last === "45926384" && localFocus(), "submission");
  view = null;
  await launcher.refresh();
  check(launcher.absent() && !host.isConnected && draft.value === "", "close");
  const next = await open("second");
  check(next.host !== host && next.draft !== draft && next.draft.value === "" &&
    composer.value === "existing" && sent === 0, "reopen");
  const outside = document.createElement("div");
  outside.tabIndex = 0;
  document.body.append(outside);
  outside.focus();
  check(!dispatch(outside, "4") && redirected === 2 && composer.value === "existing4" &&
    next.draft.value === "", "outside");
  window.dispatchEvent(new Event("pagehide"));
  check(cancelled === 1 && launcher.absent() && sent === 0, "pagehide");
  release();
  unregister();
  window.removeEventListener("keydown", inspect, true);
  return "pass";
}

const python = String.raw`
import os, sys
from PyQt5 import sip
from PyQt5.QtCore import QTimer
from PyQt5.QtWebEngine import QtWebEngine
from PyQt5.QtWidgets import QApplication
from PyQt5.QtWebEngineWidgets import QWebEnginePage, QWebEngineProfile
assert not any(k in os.environ for k in (
    "DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "QTWEBENGINE_DISABLE_SANDBOX", "QTWEBENGINE_CHROMIUM_FLAGS"))
assert all(line.split(":")[0].strip()=="lo" for line in open("/proc/net/dev").readlines()[2:])
QtWebEngine.initialize()
app=QApplication(["private-dom"])
profile=QWebEngineProfile()
page=QWebEnginePage(profile,None)
assert app.platformName()=="offscreen" and page.profile() is profile and profile.isOffTheRecord()
source=sys.stdin.read()
def finished(result):
    if result is None:
        QTimer.singleShot(30, check)
        return
    if result=="pass":
        print("PASS bubblewrap, private offscreen Qt WebEngine page, off-the-record profile")
        app.exit(0)
    else:
        print("DOM assertion",str(result)[:42])
        app.exit(1)
def check():
    page.runJavaScript("globalThis.outcome", finished)
def loaded(ok):
    if not ok: return app.exit(2)
    page.runJavaScript(source, lambda _:check())
page.loadFinished.connect(loaded)
page.setHtml("<!doctype html><body></body>")
QTimer.singleShot(15000,lambda:app.exit(3))
status=app.exec_()
sip.delete(page)
sip.delete(profile)
sys.exit(status)
`;

export function verifyClosedDom(stock, mark) {
  assert.ok(createLauncher.toString().includes('!ui?.local && event.isTrusted && event.key === "Enter"'));
  const args = [createLauncher, launcherLayout, draftFeedback, paintGeneratedStrip].map(fn => "(" + fn.toString() + ")");
  const script = "(" + exercise.toString() + ")(" +
    args.concat(maximumDraftBytes, stock, JSON.stringify(mark)).join(",") +
    ").then(x=>globalThis.outcome=x,err=>globalThis.outcome=err.message);";
  const run = spawnSync("/usr/bin/bwrap", [
    "--unshare-all", "--new-session", "--die-with-parent", "--clearenv",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    "--symlink", "usr/bin", "/bin", "--symlink", "usr/sbin", "/sbin", "--ro-bind", "/etc/fonts", "/etc/fonts",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--perms", "0700", "--dir", "/tmp/home",
    "--perms", "0700", "--dir", "/tmp/run", "--setenv", "HOME", "/tmp/home",
    "--setenv", "XDG_RUNTIME_DIR", "/tmp/run", "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8",
    "--setenv", "QT_QPA_PLATFORM", "offscreen", "--chdir", "/tmp/home",
    "/usr/bin/python3", "-IB", "-c", python,
  ], { env: {}, input: script, encoding: "utf8", timeout: 25000 });
  assert.ifError(run.error);
  process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  assert.equal(run.status, 0, "Private DOM check failed or timed out");
  console.log("PASS detached 640x64 luma preview, rejected malformed and full images, no local editor activation control.");
  console.log("PASS real closed shadow DOM, unmarked capture, 4, 11 digits, selection replacement, deletion,");
  console.log("     no submission, blank reopen, outside composer routing and pagehide.");
}
