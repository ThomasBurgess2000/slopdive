"use strict";

// Staged only with a native desktop release. This checks the launch context.
// The signed-in account, network policy, device grants and gesture are checked
// separately in the window that owns each call.
const fs = require("node:fs");
const {join} = require("node:path");
const nativePath = process.type==="browser" && process.env.CONDUX_SKYDIVE_RELEASE ?
  require("./worker-paths.cjs").entry() : null;
function active() {
  const home = process.env.HOME;
  if (process.type !== "browser" || process.platform !== "linux" || !home ||
      !process.argv.includes("--condux-skydive-linux") ||
      process.argv.includes("--no-sandbox") || !process.resourcesPath ||
      nativePath !== __dirname ||
      process.env.CODEX_HOME !== join(home, ".codex") ||
      !process.argv.includes("--user-data-dir=" + join(home,"electron"))) return false;
  try {
    const stat = fs.lstatSync(home);
    return stat.isDirectory() && !(stat.mode & 0o077) && stat.uid === process.getuid() &&
      fs.realpathSync(home) === home && fs.existsSync(join(__dirname, "native-portal.py"));
  } catch { return false; }
}
module.exports = {
  nativeDesktop: true, launcherPermitted: active, onlineProfile: active,
  persistentPermitted: active, voicePermitted: active, permitted: () => false,
};
