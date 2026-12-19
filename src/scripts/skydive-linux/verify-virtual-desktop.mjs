// Recheck a real run's diagnostic output offline. Never start a desktop or app.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyHost } from "./verify-host.mjs";

assert.equal(process.argv.length, 3, "Expected one virtual desktop or cancellation output file");
const lines = readFileSync(process.argv[2], "utf8").split(/\r?\n/).filter(l => l.startsWith("CONDUX_"));
const first = lines.findIndex(l => l.startsWith("CONDUX_DESKTOP_ISOLATED "));
const last = lines.findIndex(l => l.startsWith("CONDUX_SANDBOX_TREE "));
assert.ok(first > 0 && last > first);
assert.ok(lines.at(-1).startsWith("CONDUX_STAGING_REMOVED ") && lines.at(-1).endsWith(" inputs unchanged"));
const trace = lines.slice(first, last + 1);
const cancelChooser = trace.some(line => line.startsWith("CONDUX_DESKTOP_SESSION_CREATED "));
const sandboxedLauncher = trace.some(line => line.startsWith("CONDUX_DESKTOP_SANDBOX_FACTS "));
const privatePortal = trace.some(line => line.startsWith("CONDUX_DESKTOP_BACKEND_BOUND "));
const verify = events => verifyHost(events.join("\n"),
  { preflight: true, virtualDesktop: true, cancelChooser, sandboxedLauncher, privatePortal });
const timing = verify(trace);
let checks = 0;
for (const [index, line] of trace.entries()) {
  // Transitional states can legitimately be absent in a warm startup.
  if (line.startsWith("CONDUX_DESKTOP_INTERFACES ") && line.includes("false")) continue;
  if (line.startsWith("CONDUX_PREFLIGHT ") &&
    (line.includes('"account":"unknown"') || line.includes('"evaluation":"unknown"'))) continue;
  assert.throws(() => verify(trace.filter((_, i) => i !== index)), assert.AssertionError);
  checks++;
}
if (cancelChooser) {
  const original = trace.join("\n");
  for (const [before, after] of [
    ['"sameProcess":true', '"sameProcess":false'], ['"responsive":true', '"responsive":false'],
    ['"backend":true', '"backend":false'], ['"exitCode":null', '"exitCode":-11'],
    ['"windowGone":true', '"windowGone":false'], ['"byCaller":true', '"byCaller":false'],
    ['"privateCopy":true', '"privateCopy":false'], ['"forced":false', '"forced":true'],
    ['"clean":true', '"clean":false'], ['"reused":true', '"reused":false'],
    ['"drained":true', '"drained":false'], ['"reason":"shutdown"', '"reason":"unconfirmed"'],
  ]) {
    assert.ok(original.includes(before));
    assert.throws(() => verify(original.replace(before, after).split("\n")), assert.AssertionError);
    checks++;
  }
}
const portalIndex = trace.findIndex(line => line.startsWith("CONDUX_PREFLIGHT_PORTAL "));
for (const change of [
  p => { p.screenCast = null; }, p => { p.remoteDesktop = null; },
  p => { p.screenCast.types = 0; }, p => { p.remoteDesktop.types = 1; },
  p => { p.screenCast.methods = false; }, p => { p.remoteDesktop.version = 0; },
  p => { p.mutterScreenCast = false; }, p => { p.mutterRemoteDesktop = false; },
  p => { p.pipeWireSocket = false; }, p => { p.consent = "unknown"; },
]) {
  const reported = JSON.parse(trace[portalIndex].slice("CONDUX_PREFLIGHT_PORTAL ".length));
  change(reported);
  const altered = trace.with(portalIndex, "CONDUX_PREFLIGHT_PORTAL " + JSON.stringify(reported));
  assert.throws(() => verify(altered), assert.AssertionError);
  checks++;
}
assert.throws(() => verifyHost(trace.join("\n"), { preflight: true }), assert.AssertionError);
console.log("Verified virtual desktop trace and Xvfb separation", { checks, ...timing });
