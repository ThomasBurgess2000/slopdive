// Compatibility for the source test harness. No upstream Condux commands.
import {run} from "./skydive-linux/release.mjs";
const args=process.argv.slice(2);
if (args[0]==="--skydive") args.shift();
await run(args);
