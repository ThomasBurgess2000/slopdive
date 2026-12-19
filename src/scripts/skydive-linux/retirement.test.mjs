import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,mkdir,rename,rm,writeFile,readFile,readdir,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {basename,join} from "node:path";
import {stores} from "./release.mjs";
import {treeHash} from "./native-build.mjs";
import {retireUnused} from "./retirement.mjs";
import {acquireRuntimeOperationLock} from "../runtime-operation-lock.mjs";

const digest=text=>createHash("sha256").update(text).digest("hex");
const quiet=()=>{};
async function fixture(t) {
  const parent=await mkdtemp(join(tmpdir(),"skydive-retirement-"));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const store=await stores(join(parent,"slots"));
  const saved=join(parent,"saved");
  await mkdir(saved);
  const move=path=>rename(path,join(saved,basename(path)));
  async function build(name,shell) {
    const stage=await mkdtemp(join(store.root,".build-"));
    const runtime=join(stage,"runtime");
    await mkdir(runtime);
    await writeFile(join(runtime,"file"),name);
    const meta=JSON.stringify({schema:1,package:{name:"chatgpt"},sourceCommit:digest(name).slice(0,40),
      tree:await treeHash(runtime),baseHash:digest("base"),host:["main"],webview:["web"],
      shellKey:digest("shell"),shell});
    const id=digest(meta);
    await writeFile(join(stage,"release.json"),meta);
    await rename(stage,store.dir(id));
    return id;
  }
  const canary=await build("canary");
  await store.commit({canary});
  return {store,build,canary,saved,parent,move};
}

test("pruning preserves selected releases, trial, rollback, shared shells and non-release data",async t=>{
  const {store,build,saved,move}=await fixture(t);
  const root=store.root;
  const shell=await build("shell");
  const state={canary:await build("next",shell),trial:await build("tested",shell),
    stable:await build("live"),previous:await build("rollback")};
  await store.commit(state);
  const extra=await build("extra",shell);
  const oldShell=await build("old shell");
  const child=await build("old child",oldShell);
  for(const file of ["canary-profile","stable-profile","ice-libraries",".build-incomplete","personal"])
    await mkdir(join(root,file));
  const preview=await retireUnused(store,{preview:true,move,report:quiet});
  assert(!preview.deferred);
  assert.deepEqual(await readdir(saved),[]);
  assert.deepEqual(preview.moved,[]);
  assert(preview.planned.indexOf(child)<preview.planned.indexOf(oldShell));
  const result=await retireUnused(store,{move,report:quiet});
  assert.deepEqual(result.moved,preview.planned);
  assert(result.moved.includes(extra));
  assert.equal(result.moved.length,4);
  for(const id of [...Object.values(state),shell])await readFile(join(store.dir(id),"release.json"));
  for(const file of ["canary-profile","stable-profile","ice-libraries",".build-incomplete","personal"])
    await readdir(join(root,file));
  assert.deepEqual(await store.read(),state);
  assert.deepEqual((await retireUnused(store,{move,report:quiet})).moved,[]);
});

test("active callers defer retirement and a failed Trash move preserves the dependency",async t=>{
  const {store,build,canary}=await fixture(t);
  const base=await build("old"),worker=await build("helper",base);
  const attempted=[];
  const move=async path=>{attempted.push(basename(path));throw Error("Trash unavailable");};
  for (const name of ["canary","stable","check"]) {
    const lock=await acquireRuntimeOperationLock(join(store.root,name+"-lock"));
    try {
      assert((await retireUnused(store,{move,report:quiet})).deferred);
      assert.deepEqual(attempted,[]);
    } finally { await lock.release(); }
  }
  assert((await retireUnused(store,{move,report:quiet})).deferred);
  assert.deepEqual(attempted,[worker]);
  for(const id of [base,worker,canary])await readFile(join(store.dir(id),"release.json"));
});

test("unknown metadata, added data, a changed runtime or a symlink block the whole batch",async t=>{
  for(const kind of ["metadata","extra","changed","link","missing-channel"]){
    const {store,build,parent,saved,move}=await fixture(t);
    await build("also old");
    const dir=store.dir(await build("old"));
    if(kind==="metadata")await writeFile(join(dir,"release.json"),"{}");
    if(kind==="extra")await writeFile(join(dir,"personal"),"retain");
    if(kind==="changed")await writeFile(join(dir,"runtime/file"),"edited");
    if(kind==="link")await symlink(parent,store.dir("e".repeat(64)));
    if(kind==="missing-channel")await store.commit({canary:digest("missing")});
    assert((await retireUnused(store,{move,report:quiet})).deferred,kind);
    assert.deepEqual(await readdir(saved),[]);
  }
});

test("temporary workspace retires after a pass or failure without touching caller files",async t=>{
  const {parent}=await fixture(t);
  const wrapper=fileURLToPath(new URL("./test-workspace.py",import.meta.url));
  const run=code=>promisify(execFile)("/usr/bin/python3",["-IB",wrapper,"run","/usr/bin/python3","-IB","-c",
    "import os,pathlib; d=pathlib.Path(os.environ['SKYDIVE_TEST_DIR']); assert str(d)==os.environ['TMPDIR']; (d/'test').write_text('ok'); d.chmod(0o500); exit_code="+code+"; raise SystemExit(exit_code)"],
    {env:{...process.env,TMPDIR:parent}});
  const before=await readdir(parent);
  await run(0);
  assert.deepEqual(await readdir(parent),before);
  await assert.rejects(run(7),e=>e.code===7);
  assert.deepEqual(await readdir(parent),before);
});
