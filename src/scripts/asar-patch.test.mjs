import assert from "node:assert/strict";
import test from "node:test";
import { Script } from "node:vm";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendOrReplaceMarkedIife, appendOrReplaceMarkedText, assertAsarJavaScriptSyntax } from "./asar-patch.mjs";

test("marked ASAR patch replacement preserves later Condux patch regions", () => {
  const source = [
    "upstream bundle",
    "/* condux-first-patch */",
    "old first patch",
    "/*condux-second-patch*/",
    "second patch",
  ].join("\n");

  const result = appendOrReplaceMarkedText(
    source,
    "condux-first-patch",
    "/* condux-first-patch */\nnew first patch",
  );

  assert.equal(result.changed, true);
  assert.match(result.text, /new first patch/u);
  assert.doesNotMatch(result.text, /old first patch/u);
  assert.match(result.text, /\/\*condux-second-patch\*\/\nsecond patch/u);
});

test("last marked ASAR patch still replaces its previous tail", () => {
  const source = "upstream bundle\n/* condux-only-patch */\nold patch\n";
  const result = appendOrReplaceMarkedText(
    source,
    "condux-only-patch",
    "/* condux-only-patch */\nnew patch",
  );

  assert.equal(result.text, "upstream bundle\n/* condux-only-patch */\nnew patch");
});

test("marked replacement preserves a later patch whose marker is inside a helper function", () => {
  const source = [
    "let upstream = true;",
    "/* condux-first-patch */",
    "let oldPatch = true;",
    "function conduxTrustedBrowserAudioOrigin(e){/*condux-trusted-browser-audio-permission*/return Boolean(e)}",
    "/* condux-third-patch */",
    "let thirdPatch = true;",
  ].join("\n");

  const result = appendOrReplaceMarkedText(
    source,
    "condux-first-patch",
    "/* condux-first-patch */\nlet newPatch = true;",
  );

  assert.match(result.text, /function conduxTrustedBrowserAudioOrigin/u);
  assert.match(result.text, /let thirdPatch = true/u);
  assert.doesNotThrow(() => new Script(result.text));
});

test("marked IIFE replacement removes a nested-marker tail and preserves the following patch", () => {
  const source = [
    "let upstream = true;",
    "/* condux-socket-patch */",
    "(()=>{",
    "let oldPrefix = true;",
    "/* condux-live-page-host */",
    "let oldLiveTail = true;",
    "})();",
    "/* condux-following-patch */",
    "let followingPatch = true;",
  ].join("\n");
  const replacement = [
    "/* condux-socket-patch */",
    "(()=>{",
    "let newPrefix = true;",
    "/* condux-live-page-host */",
    "let newLiveTail = true;",
    "})();",
  ].join("\n");

  const result = appendOrReplaceMarkedIife(source, "condux-socket-patch", replacement);

  assert.equal(result.changed, true);
  assert.match(result.text, /let newPrefix = true/u);
  assert.match(result.text, /let newLiveTail = true/u);
  assert.doesNotMatch(result.text, /oldPrefix|oldLiveTail/u);
  assert.match(result.text, /\/\* condux-following-patch \*\/\nlet followingPatch = true/u);
  assert.equal(result.text.match(/condux-live-page-host/gu)?.length, 1);
  assert.doesNotThrow(() => new Script(result.text));
});

test("matching ASAR validation runs before an archive write", async () => {
  const source = await readFile(new URL("./asar-patch.mjs", import.meta.url), "utf8");
  const validation = source.indexOf("validateMatchedPaths?.(patchResult.matchedPaths)");
  const archiveWrite = source.indexOf("await writeFile(temporaryArchivePath, nextArchive)");

  assert.ok(validation >= 0);
  assert.ok(archiveWrite > validation);
});

test("ASAR syntax validation accepts explicitly identified ES modules", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "condux-asar-module-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const archivePath = join(directory, "app.asar");
  await writeFile(archivePath, fixtureAsar("webview/assets/app.js", "import value from 'fixture'; export { value };\n"));

  const result = await assertAsarJavaScriptSyntax({
    archivePath,
    shouldCheck: () => true,
    shouldCheckAsModule: () => true,
  });
  assert.deepEqual(result.checkedPaths, ["webview/assets/app.js"]);
});

function fixtureAsar(path, text) {
  const content = Buffer.from(text, "utf8");
  const parts = path.split("/");
  const header = { files: {} };
  let node = header;
  for (const part of parts.slice(0, -1)) {
    node.files[part] = { files: {} };
    node = node.files[part];
  }
  node.files[parts.at(-1)] = { size: content.byteLength, offset: "0" };
  const headerJson = Buffer.from(JSON.stringify(header), "utf8");
  const padding = Buffer.alloc((4 - (headerJson.byteLength % 4)) % 4);
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(headerJson.byteLength + padding.byteLength + 8, 4);
  prefix.writeUInt32LE(headerJson.byteLength + padding.byteLength + 4, 8);
  prefix.writeUInt32LE(headerJson.byteLength, 12);
  return Buffer.concat([prefix, headerJson, padding, content]);
}
