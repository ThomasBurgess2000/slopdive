// Run from a clean, disposable export of the selected Git revision.
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import {stageNative} from "../src/scripts/skydive-linux/native-build.mjs";

const repo=fileURLToPath(new URL("../",import.meta.url));
const [out,revision]=process.argv.slice(2);
assert(out && /^[a-f0-9]{40}$/.test(revision),"Use scripts/package.py");
const dir=resolve(out);
await mkdir(dir,{mode:0o700});
await mkdir(join(dir,"tools"));
await stageNative(join(dir,"helpers"));
async function include(input,target,changes=[],mode=0o644) {
  let source=await readFile(join(repo,input),"utf8");
  for(const [oldText,newText] of changes){
    assert.equal(source.split(oldText).length,2,"Check the import contract for "+input);
    source=source.replace(oldText,()=>newText);
  }
  await writeFile(join(dir,target),source,{mode,flag:"wx"});
}
for (const file of ["LICENSE","THIRD_PARTY.md"]) await include(file,file);
await include("packaging/slopdive","slopdive",[],0o755);
for (const file of ["compatibility.py","upstream.py","upstream.json","mabel-pack.py"])
  await include("scripts/"+file,"tools/"+file);
await include("packaging/setup-voice.py","tools/setup-voice.py");
await include("packaging/bootstrap.py","tools/bootstrap.py");
for (const [from,to] of [["README.md","README.md"],["preview.mjs","tools/preview.mjs"]])
  await include("packaging/"+from,to,[["@@SOURCE_COMMIT@@",revision]]);
await include("src/scripts/asar-patch.mjs","asar-patch.mjs");

// Keep tooling separate from the helpers copied into the private app.
// Only the import paths change. Both builders use the same patchers.
const remap={
  "diagnostic-log.mjs":[["./native-trace.cjs","../helpers/native-trace.cjs"]],
  "integrity.mjs":[["./worker-paths.cjs","../helpers/worker-paths.cjs"]],
  "renderer-patch.mjs":[["./browser-microphone.cjs","../helpers/browser-microphone.cjs"],
    ["./connection/outgoing.mts","../helpers/connection/outgoing.mjs"]],
};
for(const file of ["diagnostic-log.mjs","native-launch.mjs","mabel-host.mjs","mabel-words.mjs","skydive-entry.cjs",
    "integrity.mjs","host-patch.mjs","renderer-patch.mjs","launcher-ui.mjs"])
  await include("src/scripts/skydive-linux/"+file,"tools/"+file,remap[file]);
