"use strict";

const { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync,
  openSync, readFileSync, realpathSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

const onlineRevision = "/run/condux-guest-revision";
const scratchParent = "/var/tmp";
const scratchPrefix = scratchParent + "/condux-online-";
const persistentStage = scratchPrefix + "persistent";
const guestHome = "/home/trial";
const privateName = ".skydive-codex";
const statePaths = ["codex", "chromium", "config", "data", "state", ".mozilla"];
const read = path => readFileSync(path, "ascii").trim();

// The guest boot command line and revision come from the VM, never from
// renderer input, a login URL, process arguments or an environment override.
function onlineBoot(cmdline, revision, persistent = false) {
  const words = cmdline.trim().split(/\s+/);
  const tagged = name => words.filter(w => w === name || w.startsWith(name + "="));
  return /^[0-9a-f]{40}$/.test(revision) &&
    tagged("skydive_persistent").length === (persistent ? 1 : 0) &&
    words.includes("skydive_persistent") === persistent &&
    ["skydive_visible", "skydive_online", "kit_revision"].every(key => tagged(key).length === 1) &&
    words.includes("skydive_visible") && words.includes("skydive_online") &&
    words.includes("kit_revision=" + revision);
}

// Both an explicit guest-console choice and its matching sealed boot are
// required. The ordinary persistent console never mounts a Pulse socket.
function voiceBoot(cmdline, revision) {
  if (!onlineBoot(cmdline, revision, true)) return false;
  const markers = cmdline.trim().split(/\s+/).filter(s =>
    s === "skydive_voice" || s.startsWith("skydive_voice="));
  return markers.length === 1 && markers[0] === "skydive_voice";
}

const guestPulse = "/run/user/1000/pulse/native";
const privatePulse = "/fixture-home/runtime/pulse/native";

function guestVoiceArgs(scriptURL) {
  requireOnlineGuest(scriptURL, true);
  if (!voiceBoot(read("/proc/cmdline"), read("/opt/check/REVISION")))
    throw Error("Separate voice guest boot required");
  const socket = lstatSync(guestPulse);
  if (!socket.isSocket() || socket.uid !== process.getuid() || realpathSync(guestPulse) !== guestPulse)
    throw Error("Dedicated guest audio service unavailable");
  return ["--ro-bind", guestPulse, privatePulse, "--setenv", "PULSE_SERVER", "unix:" + privatePulse];
}

function voicePermitted() {
  try {
    if (!persistentPermitted() || !voiceBoot(read("/proc/cmdline"), read(onlineRevision)) ||
        process.env.PULSE_SERVER !== "unix:" + privatePulse) return false;
    const rows = read("/proc/self/mountinfo").split("\n").map(line => line.split(" "))
      .filter(row => row[4] === privatePulse);
    if (rows.length !== 1 || !rows[0][5].split(",").includes("ro") ||
        rows[0][rows[0].indexOf("-") + 1] !== "tmpfs") return false;
    const socket = lstatSync(privatePulse);
    return socket.isSocket() && socket.uid === process.getuid() && realpathSync(privatePulse) === privatePulse;
  } catch { return false; }
}

function sealedMount(mounts, target) {
  const rows = mounts.split("\n").filter(line => line.split(" ")[4] === target);
  return rows.length === 1 && rows[0].split(" ")[5].split(",").includes("ro") &&
    rows[0].includes(" - iso9660 ");
}

function interfaces(devices) {
  return devices.trimEnd().split("\n").slice(2).filter(line => line.includes(":"))
    .map(line => line.split(":")[0].trim());
}

function guestInterface(devices, routes) {
  const names = interfaces(devices);
  if (names.length !== 2 || !names.includes("lo")) return;
  const nic = names.find(name => name !== "lo");
  if (!nic || !/^[a-zA-Z0-9_.-]{1,15}$/.test(nic) || nic.startsWith(".")) return;
  const routed = routes.split("\n").some(line => {
    const [device, dest, , flags, , , , mask] = line.trim().split(/\s+/);
    return device === nic && dest === "00000000" && mask === "00000000" &&
      /^[0-9a-f]+$/i.test(flags) && (Number.parseInt(flags, 16) & 1) === 1;
  });
  return routed ? nic : undefined;
}

function rootSerial(serial, persistent) {
  return persistent ? serial === "SKYDIVE_PERSISTENT" :
    ["SKYDIVE_SCRATCH", "SKYDIVE_ONLINE"].includes(serial);
}

function requireOnlineGuest(scriptURL, persistent = false) {
  const deny = () => { throw Error("Online launch requires the dedicated networked guest"); };
  if (process.platform !== "linux" || process.arch !== "x64" || process.getuid() !== 1000 ||
      scriptURL !== "file:///opt/check/src/scripts/skydive-linux/run-host.mjs") deny();
  try {
    if (!rootSerial(read("/sys/block/vda/serial"), persistent) ||
        read("/sys/block/vdb/ro") !== "1" || read("/sys/block/vdc/ro") !== "1") deny();
    const mounts = read("/proc/self/mountinfo");
    if (!sealedMount(mounts, "/usr/lib/chatgpt") || !sealedMount(mounts, "/opt/check") ||
        !onlineBoot(read("/proc/cmdline"), read("/opt/check/REVISION"), persistent)) deny();
    if (persistent) {
      if (process.env.HOME !== guestHome ||
          !persistentRoot(mounts, read("/sys/block/vda/dev"))) deny();
      const parent = lstatSync("/home");
      if (!parent.isDirectory() || parent.uid !== 0 || (parent.mode & 0o022)) deny();
      verifyHome(guestHome);
    }
    const nic = guestInterface(read("/proc/net/dev"), read("/proc/net/route"));
    if (!nic || !realpathSync("/sys/class/net/" + nic + "/device/driver").endsWith("/drivers/virtio_net")) deny();
  } catch { deny(); }
}

// Only the verified virtio root can hold public application code. Never
// follow a separate /var, /var/tmp or scratch mount, including a bind mount
// from the same device. Do not accept a RAM filesystem or an arbitrary path.
function rootScratch(mounts, device) {
  const lines = mounts.trim().split("\n").map(line => line.split(" "));
  const roots = lines.filter(row => row[4] === "/");
  if (!/^\d+:\d+$/.test(device) || roots.length !== 1) return false;
  const row = roots[0];
  return row[2] === device && row[3] === "/" && row[5].split(",").includes("rw") &&
    row[row.indexOf("-") + 1] === "ext4" &&
    !lines.some(r => r[4] === "/var" || r[4] === scratchParent || r[4]?.startsWith(scratchPrefix));
}

function requireScratchRoot() {
  const parent = lstatSync(scratchParent);
  if (!rootScratch(read("/proc/self/mountinfo"), read("/sys/block/vda/dev")) ||
      !parent.isDirectory() || parent.uid !== 0 || !(parent.mode & 0o1000) ||
      realpathSync(scratchParent) !== scratchParent) {
    throw Error("Online bundles require the verified guest disk");
  }
}

function persistentRoot(mounts, device) {
  const profile = join(guestHome, privateName);
  return rootScratch(mounts, device) && !mounts.split("\n").some(line => {
    const target = line.split(" ")[4];
    return target === "/home" || target === guestHome || target === profile ||
      target?.startsWith(profile + "/");
  });
}

function verifyHome(home) {
  const dir = lstatSync(home);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o022) ||
      realpathSync(home) !== home) throw Error("Guest home must belong to its user");
  return dir.dev;
}

// Pin each new or existing directory, never read its contents. The guest
// sandbox inherits only the selected directory descriptors, never the
// guest home, the lock or the parent profile directory.
function openGuestState(home) {
  const dev = verifyHome(home);
  const descriptors = [];
  function close() {
    while (descriptors.length) closeSync(descriptors.pop());
  }
  function directory(path) {
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    descriptors.push(fd);
    const info = fstatSync(fd);
    if (info.uid !== process.getuid() || info.dev !== dev || (info.mode & 0o7777) !== 0o700) {
      throw Error("Unsafe guest directory");
    }
    return fd;
  }
  try {
    const lock = directory(join(home, privateName));
    // flock locks the shared open file description. The parent keeps it
    // open until both the desktop process and staging cleanup have ended.
    const result = spawnSync("/usr/bin/flock", ["--nonblock", "3"], {
      stdio: ["ignore", "ignore", "ignore", lock], env: {}, timeout: 3000,
    });
    if (result.error || result.status !== 0) throw Error("Guest state unavailable or in use");
    const args = [], fds = [];
    for (const name of statePaths) {
      const fd = directory("/proc/self/fd/" + lock + "/" + name);
      args.push("--bind-fd", String(3 + fds.length), "/fixture-home/" + name);
      fds.push(fd);
    }
    args.push("--symlink", "config", "/fixture-home/.config",
      "--symlink", "cache", "/fixture-home/.cache",
      "--symlink", "codex", "/fixture-home/.codex",
      "--setenv", "XDG_STATE_HOME", "/fixture-home/state");
    return { args, fds, close };
  } catch (error) { close(); throw error; }
}

function profileMounts(mounts) {
  const rows = mounts.split("\n").map(line => line.split(" "));
  let device;
  return statePaths.every(name => {
    const matches = rows.filter(r => r[4] === "/fixture-home/" + name);
    if (matches.length !== 1) return false;
    const row = matches[0];
    device ??= row[2];
    return row[2] === device && row[3] === join(guestHome, privateName, name) &&
      row[5].split(",").includes("rw") && row[row.indexOf("-") + 1] === "ext4";
  });
}

function onlineProfile() {
  return existsSync(onlineRevision);
}

function validProfile(allowOnline) {
  if (process.platform !== "linux" || process.env.HOME !== "/fixture-home" ||
      !process.argv.includes("--condux-skydive-fixture")) return false;
  try {
    const devices = read("/proc/net/dev");
    if (!onlineProfile()) return interfaces(devices).join(",") === "lo";
    // Only the online runner mounts this one revision file, directly from
    // its sealed kit. Require the same identity inside the disposable app.
    const boot = read("/proc/cmdline");
    const persistent = boot.split(/\s+/).includes("skydive_persistent");
    const mounts = read("/proc/self/mountinfo");
    return allowOnline && process.getuid() === 1000 && process.arch === "x64" &&
      !process.argv.some(s => s === "--no-sandbox" || s.startsWith("--no-sandbox=")) &&
      read("/proc/sys/kernel/hostname") === "skydive-fixture" &&
      sealedMount(mounts, onlineRevision) && (!persistent || profileMounts(mounts)) &&
      onlineBoot(boot, read(onlineRevision), persistent) &&
      !!guestInterface(devices, read("/proc/net/route"));
  } catch { return false; }
}

// Test drivers and chooser helpers keep the offline-only boundary.
function permitted() {
  return validProfile(false);
}

function launcherPermitted() {
  return validProfile(true);
}

// Separate from the observer and from all loopback-only diagnostic APIs.
function persistentPermitted() {
  try {
    return onlineProfile() && launcherPermitted() &&
      onlineBoot(read("/proc/cmdline"), read(onlineRevision), true) &&
      profileMounts(read("/proc/self/mountinfo"));
  } catch { return false; }
}

// No user-selected paths or per-profile plugins. Only the guest's boot
// archive creates the root-owned, transient layer and its fixed digest.
function mediaOverlay() {
  try {
    const root = "/run/skydive-media";
    const release = root + "/release";
    if (read(release) !== "0e63ae6b5a8fcb86d6af610e4571975513f3d0a37d19950f97c2d23aa5c75cd1") return [];
    const dirs = ["/usr/bin", "/usr/lib/x86_64-linux-gnu", "/usr/lib/python3/dist-packages"];
    for (const path of [root, release, ...dirs.map(dir => root + dir)]) {
      const st = lstatSync(path);
      if (st.uid !== 0 || (st.mode & 0o022) || realpathSync(path) !== path ||
          !(path === release ? st.isFile() : st.isDirectory())) return [];
    }
    return dirs.flatMap(dir => ["--overlay-src", dir, "--overlay-src", root + dir, "--ro-overlay", dir]);
  } catch { return []; }
}

function browserDefaults(desktop) {
  if (!["firefox-esr.desktop", "firefox.desktop"].includes(desktop)) throw Error("Unexpected handler");
  return ["[Default Applications]", "x-scheme-handler/http=" + desktop + ";",
    "x-scheme-handler/https=" + desktop + ";", "text/html=" + desktop + ";", ""].join("\n");
}

function isolationArgs(online) {
  return [
    ...(online === true ? [] : ["--unshare-net"]), "--unshare-pid", "--unshare-ipc", "--unshare-uts",
    "--new-session", "--die-with-parent", "--clearenv", "--hostname", "skydive-fixture",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
  ];
}

function homeEnvironment() {
  return [
    "--setenv", "HOME", "/fixture-home", "--setenv", "XDG_RUNTIME_DIR", "/fixture-home/runtime",
    "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8",
    "--setenv", "CODEX_HOME", "/fixture-home/codex", "--setenv", "XDG_CONFIG_HOME", "/fixture-home/config",
    "--setenv", "XDG_CACHE_HOME", "/fixture-home/cache", "--setenv", "XDG_DATA_HOME", "/fixture-home/data",
  ];
}

module.exports = { permitted, launcherPermitted, persistentPermitted, mediaOverlay, onlineProfile, requireOnlineGuest, onlineRevision,
  voiceBoot, guestVoiceArgs, voicePermitted,
  guestHome, persistentStage, openGuestState, rootSerial, persistentRoot, profileMounts, homeEnvironment,
  scratchPrefix, rootScratch, requireScratchRoot,
  onlineBoot, sealedMount, guestInterface, browserDefaults, isolationArgs };
