// Offline host pump test with one dedicated audio pipe in each direction.
// No launcher, stream permissions, real microphone, user clips or network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { pumpMicrophone } from "./live-voice.mts";

const dir = fileURLToPath(new URL(".", import.meta.url));
const child = spawn("/usr/bin/bwrap", [
  "--unshare-all","--new-session","--die-with-parent","--clearenv","--ro-bind","/usr","/usr",
  "--ro-bind","/etc/fonts","/etc/fonts",
  "--symlink","usr/lib","/lib","--symlink","usr/lib64","/lib64","--symlink","usr/bin","/bin",
  "--proc","/proc","--dev","/dev","--tmpfs","/tmp","--chdir","/tmp",
  "--setenv","PATH","/usr/bin:/bin","--setenv","HOME","/tmp","--setenv","LANG","C.UTF-8",
  "--setenv","OPENBLAS_NUM_THREADS","1","--setenv","OMP_NUM_THREADS","1",
  "--setenv","GST_REGISTRY","/dev/null","--setenv","GST_REGISTRY_FORK","no",
  ...["connection/linux-rtc.py","connection/challenge.py","verify-voice-stream.py"].flatMap(n=>["--ro-bind",dir+n,"/check/"+n]),
  ...["libblas.so.3","liblapack.so.3","libopenblas.so.0"].flatMap(name=>{
    const link = "/etc/alternatives/" + name + "-x86_64-linux-gnu";
    return ["--ro-bind",link,link];
  }),
  "/usr/bin/python3","-IB","/check/verify-voice-stream.py",
],{env:{},stdio:["ignore","inherit","inherit","pipe","pipe","pipe"],timeout:15000});
const [input,audio,ack] = child.stdio.slice(3);
const exited=once(child,"close");
const read=input[Symbol.asyncIterator]();
const stream=new ReadableStream({
  async pull(c) {
    const {value,done}=await read.next();
    if (done) c.close();
    else {c.enqueue(new Uint8Array(value));value.fill(0);}
  },
  cancel(){input.destroy();}
},{highWaterMark:0});
let writes=0, busy=false;
const stop=AbortSignal.timeout(14000);
try {
  await pumpMicrophone(stream,async pcm=>{
    assert.ok(!busy && pcm.length===960 && pcm.buffer.byteLength===960);
    busy=true;
    const block=Buffer.alloc(968);
    block.writeBigUInt64BE(process.hrtime.bigint());
    block.set(pcm,8);
    const done=once(ack,"data",{signal:stop});
    audio.write(block,()=>block.fill(0));
    const [receipt]=await done;
    assert.ok(receipt.length===1 && receipt[0]===49);
    writes++;
    busy=false;
    return true;
  },()=>!stop.aborted,stop);
  assert.equal((await exited)[0],0);
  assert.equal(writes,120);
  console.log("PASS bounded binary pump, one in-flight block, 480 mono samples per write, private child closed");
} finally {if (child.exitCode==null) child.kill();}
