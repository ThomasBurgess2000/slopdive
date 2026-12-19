// Real renderer-driven run followed by negative checks on that run's evidence.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { verifyHost } from "./verify-host.mjs";

const { MAC_WEBVIEW_ASAR, SKYDIVE_MEDIA_CACHE } = process.env;
test("generated media from the Codex test window, mute, stop and fresh restart", {
  skip: MAC_WEBVIEW_ASAR && SKYDIVE_MEDIA_CACHE ? false : "Supply MAC_WEBVIEW_ASAR and SKYDIVE_MEDIA_CACHE",
}, async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [
    join(import.meta.dirname, "run-host.mjs"), "--renderer", MAC_WEBVIEW_ASAR,
    "--local-media", SKYDIVE_MEDIA_CACHE,
  ], { timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
  const verify = log => verifyHost(log, { fromRenderer: true, quitActive: false, localMedia: true });
  console.log("Clean shutdown", verify(stdout));
  const root = stdout.match(/^CONDUX_STAGING (.+)$/m)[1];
  assert.ok(stdout.includes("CONDUX_STAGING_REMOVED " + root + " inputs unchanged"));
  await assert.rejects(access(root), { code: "ENOENT" });
  const views = [...stdout.matchAll(/^CONDUX_RENDERER_VIEW (.+)$/gm)].map(m => JSON.parse(m[1]));
  assert.equal(views.length, 18);
  const children = [
    JSON.parse(stdout.match(/^CONDUX_FIRST_PEER_CLOSED (.+)$/m)[1]),
    JSON.parse(stdout.match(/^CONDUX_FIXTURE_PROOF (.+)$/m)[1]).proof,
  ];
  console.log("Media observations", JSON.stringify(children));

  function corrupt(view, change) {
    const altered = structuredClone(view);
    change(altered);
    const broken = stdout.replace(JSON.stringify(view), () => JSON.stringify(altered));
    assert.notEqual(broken, stdout);
    assert.throws(() => verify(broken), assert.AssertionError);
  }
  corrupt(views[7], v => { v.media.peak = 1; }); // Muted indicator, nonzero PCM.
  corrupt(views[8], v => { v.media.control = 0; }); // The source went silent too.
  corrupt(views[9], v => { v.media.video_pts = views[8].media.video_pts; });
  corrupt(views[5], v => { v.maxError = 255; });
  corrupt(views[10], v => { v.text = "Streaming"; });
  corrupt(views[10], v => { v.maxError = 255; }); // A frame remained after stop.
  corrupt(views[13], v => { v.media.child_pid = children[0].child_pid; });
  corrupt(views[14], v => { v.media.peak = 0; });
  corrupt(children[0], p => { p.pcm.leaked = 1; });
  corrupt(children[1], p => { p.stream_after_stop = "active"; });
  assert.throws(() => verify(stdout.replace(/^CONDUX_RENDERER_CALL interrupt .+$/m, "")), assert.AssertionError);
});
