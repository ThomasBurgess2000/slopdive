// Private-display integration test. Both processes are real Electron windows
// running the isolated composer fixture, with no live login or service.
import assert from "node:assert/strict";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./native-launch.mjs";

const home=process.env.HOME, electron=process.argv[2];
assert(/^:\d+$/.test(process.env.DISPLAY) && home===process.env.SKYDIVE_TEST_DIR &&
  process.env.XAUTHORITY?.startsWith(home+"/xvfb-run.") && electron.startsWith("/"));
const runtime=join(home,"test-app"),id="d".repeat(64);
await mkdir(runtime);
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
const fixture=fileURLToPath(new URL("./verify-composer.cjs",import.meta.url));
await writeFile(join(runtime,"ChatGPT"),`#!/bin/sh
set -eu
mode=--verify-restart
if test -f "$HOME/test-processes"; then mode=--verify-reopen; fi
exec ${quote(electron)} ${quote(fixture)} "$mode" "$@" 2>"$HOME/test-stderr"
`,{flag:"wx",mode:0o700});
let verified=0;
const result=await launch(runtime,home,{id,verifyRestart:async()=>{assert.equal(++verified,1);}});
const rows=(await readFile(join(home,"test-processes"),"utf8")).trim().split("\n").map(JSON.parse);
assert.equal(result,false);
assert.equal(verified,1);
assert.equal(rows.length,2);
assert.notEqual(rows[0].pid,rows[1].pid);
assert.notEqual(rows[0].run,rows[1].run);
for(const row of rows) {
  assert.equal(row.profile,join(home,"electron"));
  assert.equal(row.release,id);
}
console.log("PASS one explicit restart, two Electron processes, same private profile and release, normal quit stays closed");
