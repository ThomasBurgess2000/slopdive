// Check only the matching build's character and paste routing with inert
// DOM shapes. No browser session, focus changes, clipboard or draft access.
import { openSync, readSync, closeSync } from "node:fs";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { createLauncher } from "./launcher-ui.mjs";

const fd = openSync(process.argv[2], "r");
const read = (offset, size) => {
  const bytes = Buffer.alloc(size);
  assert.equal(readSync(fd, bytes, 0, size, offset), size);
  return bytes;
};
const header = read(0, 16);
const index = JSON.parse(read(16, header.readUInt32LE(12)));
function pinned(name, digest) {
  const entry = ("webview/assets/async/" + name + ".js").split("/").reduce((n, k) => n.files[k], index);
  const bytes = read(8 + header.readUInt32LE(4) + Number(entry.offset), entry.size);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), digest);
  return bytes;
}
const member = pinned("785732.71676b84e6", "c24c2782b06190cd410dc3d59ea4da1206fd05c96a4c528ac6c854e7b4783f7e");
const closed = process.argv[3] === "--closed-dom";
assert.equal(process.argv.length, closed ? 4 : 3);
const helper = closed && pinned("832345.f4d66994e4", "6d2c7fc24ca84a6a688d861535360015c23d877c65dc59ad2a0e0b835cfc81e1");
closeSync(fd);
const slice = (start, end) => member.subarray(start, end).toString();
const mark = createLauncher.toString().match(/host\.setAttribute\("(data-codex-character-input-boundary)", ""\)/)?.[1];
assert.ok(mark);
assert.ok(slice(5022417, 5022563).includes('addEventListener("keydown",I,!0)'));

class Element {
  constructor(tag, boundary) { this.tagName = tag; this.boundary = boundary; }
  closest(list) { return this.boundary && list.includes("[" + this.boundary + "]") ? this : null; }
  matches() { return false; }
}
const original = new Element("div");
const document = { querySelector: () => null };
const context = { document, HTMLElement: Element, i: { E: (tag, ...names) => names.includes(tag) },
  o: "", d: [{ input: original }], S: () => original, w: t => v => v.input === t };
// Only the three pinned functions are executed. Stop before any focus or edit.
const end = member.indexOf("function T(){", 5016673);
const routes = context.u = new Map();
const handlers = runInNewContext(
  slice(5016378, 5016673) + ";" + slice(5018471, 5018949) + ";" + slice(5016673, end) +
  ";({route:I,paste:A,key:" + slice(5023947, 5024174) + "})", context);
function intercepted(target, extra = {}, paste = false) {
  document.activeElement = target;
  const sentinel = {};
  const event = { key: "7", ...extra, composedPath: () => [target], preventDefault() { throw sentinel; } };
  try {
    if (paste) handlers.paste(event);
    else handlers.key({ event, composerController: { insertTextAtSelection: () => assert.fail() } });
    return false;
  } catch (error) { if (error === sentinel) return true; throw error; }
}
const host = new Element("aside", mark);
let edits = 0;
routes.set(original, [event => handlers.key({ event, composerController: {
  insertTextAtSelection() { ++edits; },
} })]);
function route(target, key, mods = {}) {
  document.activeElement = target;
  let cancelled = false;
  handlers.route({ key, target, ...mods, composedPath: () => [target],
    get defaultPrevented() { return cancelled; }, preventDefault() { cancelled = true; } });
  return cancelled;
}
assert.equal(route(new Element("aside"), "4"), true);
assert.equal(edits, 1);
for (const key of ["4", "x", "é", "漢", "Enter", "Backspace"]) assert.equal(route(host, key), false);
for (const mods of [{ ctrlKey: true }, { isComposing: true }, { metaKey: true }])
  assert.equal(route(host, "4", mods), false);
assert.equal(edits, 1);
assert.equal(route(new Element("div"), "4"), true);
assert.equal(edits, 2);
console.log("PASS original window listener redirected digit 4 before and outside, zero composer calls inside.");

for (const paste of [false, true]) {
  assert.equal(intercepted(new Element("aside"), {}, paste), true);
  assert.equal(intercepted(host, {}, paste), false);
  assert.equal(intercepted(new Element("textarea"), {}, paste), false);
  assert.equal(intercepted(new Element("div"), {}, paste), true);
}
for (const extra of [{key: "x"}, {isComposing:true}, {ctrlKey:true}, {metaKey:true}, {key:"Backspace"}])
  assert.equal(intercepted(host, extra), false);
console.log("PASS stock capture route intercepts the old host and skips the marked host for typing and paste.");

if (closed) {
  const { verifyClosedDom } = await import("./verify-guest-dom.mjs");
  const start = helper.indexOf("E:function(", 1673521) + 2;
  const stop = helper.indexOf(",d:function(", start);
  assert.ok(start > 1673521 && stop > start && stop < 1673650);
  // Supply the original selector, maps, composer registration, resolver,
  // character handler and capturing listener. No vendor source is copied
  // into the checkout or generated guest kit.
  verifyClosedDom(`(() => {
    const i = { E: ${helper.subarray(start, stop).toString()} };
    ${slice(5015188, 5015392)}
    ${slice(5016378, 5018949)}
    return { composer: ${slice(5019034, 5019383)}, register: ${slice(5022432, 5022646)},
             character: ${slice(5023947, 5024174)} };
  })()`, mark);
}
