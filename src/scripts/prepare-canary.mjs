import {run} from "./skydive-linux/release.mjs";
const args=process.argv.slice(2).filter(a=>a!=="--");
if (args.length>1 || (args.length && args[0]!=="--skydive"))
  throw Error("Expected prepare:canary --skydive");
await run(["prepare"]);
