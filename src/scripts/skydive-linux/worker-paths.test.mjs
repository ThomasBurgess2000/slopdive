import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdir,mkdtemp,rename,rm,writeFile,readFile} from "node:fs/promises";
import {treeHash,verify} from "./native-build.mjs";
import workers from "./worker-paths.cjs";
import {diagnosticLog,readDiagnostics} from "./diagnostic-log.mjs";

async function scenario(t){
  const root=await mkdtemp(join(tmpdir(),"skydive-split-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  async function make(script,base,bridge="desktop"){
    const draft=await mkdtemp(join(root,"stage-"));
    const runtime=join(draft,"runtime"),dir=join(runtime,"resources/skydive-linux");
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,"launch-host.cjs"),bridge);
    await writeFile(join(dir,"native-portal.py"),script);
    if(!base)await writeFile(join(runtime,"ChatGPT"),"test shell");
    const data=JSON.stringify({schema:1,shellKey:"local",baseHash:"test",shell:base,
      tree:await treeHash(runtime),...workers.files(dir)});
    const id=createHash("sha256").update(data).digest("hex");
    await writeFile(join(draft,"release.json"),data);
    await rename(draft,join(root,id));
    return id;
  }
  const base=await make("first");
  const resources=join(root,base,"runtime/resources");
  return {base,root,resources,make};
}

test("worker change pins each call independently and does not copy the shell",async t=>{
  const {base,resources,root,make}=await scenario(t);
  const first=workers.select(resources,base,base);
  const second=await make("second",base);
  const next=workers.select(resources,base,second);
  assert.equal(await readFile(join(first.dir,"native-portal.py"),"utf8"),"first");
  assert.equal(await readFile(join(next.dir,"native-portal.py"),"utf8"),"second");
  await assert.rejects(readFile(join(root,second,"runtime/ChatGPT")),{code:"ENOENT"});
  assert.equal((await verify(join(root,second),second,{media:false})).shell,base);
  assert.equal(workers.select(resources,second,base).id,base);
  assert.throws(()=>workers.select(resources,base,"../escape"),/Bad Skydive/);
});

test("changed JS needs an app restart and another shell cannot be substituted",async t=>{
  const {base,resources,make}=await scenario(t);
  const other=await make("second",base,"new host");
  assert.throws(()=>workers.select(resources,base,other),/Restart/);
  assert.equal(workers.select(resources,other,other).id,other);
  const foreign=await make("independent");
  assert.throws(()=>workers.select(resources,base,foreign),/Restart/);
  assert.throws(()=>workers.select(resources,foreign,foreign),/mismatch/);
});

test("worker tampering or a modified base fails verification",async t=>{
  const {base,resources,root,make}=await scenario(t);
  const next=await make("next",base);
  await writeFile(join(root,next,"runtime/resources/skydive-linux/native-portal.py"),"bad");
  assert.throws(()=>workers.select(resources,base,next),/changed/);
  await writeFile(join(root,base,"runtime/ChatGPT"),"bad");
  await assert.rejects(verify(join(root,next),next,{media:false}),/changed/);
});

test("diagnostics follow actual worker selection without reassigning an earlier call",async t=>{
  const {root,base,make}=await scenario(t);
  const next=await make("worker",base);
  const dir=join(root,"canary-profile");
  await mkdir(dir);
  const log=diagnosticLog(dir,base,"test");
  log.write("submitted");
  log.receive("CONDUX_SKYDIVE_WORKER "+next);
  log.write("label-shown");
  await log.close();
  assert.equal((await readDiagnostics(root,base)).summary.submitted,1);
  assert.equal((await readDiagnostics(root,next)).summary.submitted,0);
  assert.equal((await readDiagnostics(root,next)).summary.shown,1);
});
