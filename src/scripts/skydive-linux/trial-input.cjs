"use strict";

// No file argument is accepted from a renderer, picker callback or RPC.
// Only these optional files, staged by the user in guest-only tmpfs.
const fs = require("node:fs");
const { join } = require("node:path");
const { O_RDONLY, O_CLOEXEC = 0, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const names = ["1.wav", "2.wav"];
const guest = "/run/user/" + process.getuid() + "/skydive-trial";
const inside = "/run/skydive-trial";
const maxPCM = 7 * 48000 * 2;
const maxFile = maxPCM + 4096;

function valid(info) {
  return info.isFile() && info.uid === process.getuid() && (info.mode & 0o077) === 0 && info.nlink === 1 &&
    info.size >= 46 && info.size <= maxFile;
}

function pair(root) {
  const files = names.map(name => join(root, name));
  return files.every(name => valid(fs.lstatSync(name)) && fs.realpathSync(name) === name) ? files : null;
}

function guestMounts(first) {
  const fds = [], args = [];
  let folder;
  const close = () => { while (fds.length) fs.closeSync(fds.pop()); };
  try {
    if (first !== 10) return;
    const pathOnly = 0x200000; // Linux O_PATH. No file contents are read here.
    folder = fs.openSync(guest, pathOnly | fs.constants.O_DIRECTORY | O_NOFOLLOW);
    const dir = fs.fstatSync(folder);
    const pinned = "/proc/self/fd/" + folder;
    if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o777) !== 0o700 ||
        fs.realpathSync(pinned) !== guest || fs.statfsSync(pinned).type !== 0x01021994) return;
    for (const name of names) {
      const fd = fs.openSync(join(pinned, name), pathOnly | O_NOFOLLOW);
      fds.push(fd);
      const info = fs.fstatSync(fd);
      if (!valid(info) || info.dev !== dir.dev ||
          fs.realpathSync("/proc/self/fd/" + fd) !== join(guest, name)) throw Error("Unexpected guest input");
      args.push("--ro-bind-fd", String(first + fds.length - 1), join(inside, name));
    }
    return { fds, args, close };
  } catch { close(); }
  finally { if (folder !== undefined) fs.closeSync(folder); }
}

function ready() {
  try {
    const files = pair(inside);
    const mounts = fs.readFileSync("/proc/self/mountinfo", "utf8").split("\n");
    return !!files && files.every(path => mounts.some(line => {
      const parts = line.split(" ");
      return parts[4] === path && parts[5].split(",").includes("ro") && line.includes(" - tmpfs ");
    }));
  } catch { return false; }
}

function version(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
}

function selectionVersion() {
  if (!ready()) return;
  return names.map(name => version(fs.lstatSync(join(inside, name), { bigint: true })));
}

function decodeWav(bytes) {
  const deny = () => { throw Error("Unsupported voice file"); };
  if (!Buffer.isBuffer(bytes) || bytes.length < 46 || bytes.length > maxFile ||
      bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) !== bytes.length - 8 ||
      bytes.toString("latin1", 8, 12) !== "WAVE") deny();
  let format = false, pcm;
  for (let i = 12; i < bytes.length;) {
    if (i + 8 > bytes.length) deny();
    const name = bytes.toString("latin1", i, i + 4), n = bytes.readUInt32LE(i + 4);
    i += 8;
    if (i + n + n % 2 > bytes.length) deny();
    if (name === "fmt ") {
      if (format || n !== 16 || bytes.readUInt16LE(i) !== 1 ||
          bytes.readUInt16LE(i + 2) !== 1 || bytes.readUInt32LE(i + 4) !== 48000 ||
          bytes.readUInt32LE(i + 8) !== 96000 || bytes.readUInt16LE(i + 12) !== 2 ||
          bytes.readUInt16LE(i + 14) !== 16) deny();
      format = true;
    } else if (name === "data") {
      if (pcm || !format || n < 2 || n > maxPCM || n % 2) deny();
      pcm = bytes.subarray(i, i + n);
    } else if (!["LIST", "JUNK", "bext"].includes(name)) deny();
    i += n + n % 2;
  }
  if (!pcm || bytes.length - pcm.length > 4096) deny();
  return new Uint8Array(pcm);
}

// Synchronous bounded read avoids retaining a path while waiting for a
// session. Inspect the opened descriptor again before accepting its bytes.
function readPair(approved) {
  if (!Array.isArray(approved) || approved.length !== 2 || !ready())
    throw Error("Private selection unavailable");
  const clips = [];
  try {
    for (const name of names) {
      const fd = fs.openSync(join(inside, name), O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
      let data;
      try {
        const before = fs.fstatSync(fd);
        const selected = approved[clips.length];
        if (!valid(before) || version(fs.fstatSync(fd, { bigint: true })) !== selected) throw Error();
        data = Buffer.alloc(before.size);
        let offset = 0;
        while (offset < data.length) {
          const count = fs.readSync(fd, data, offset, data.length - offset, offset);
          if (!count) throw Error();
          offset += count;
        }
        const after = fs.fstatSync(fd);
        if (!valid(after) || version(fs.fstatSync(fd, { bigint: true })) !== selected) throw Error();
        clips.push(decodeWav(data));
      } finally {
        data?.fill(0);
        fs.closeSync(fd);
      }
    }
    return clips;
  } catch {
    for (const clip of clips) clip.fill(0);
    throw Error("Could not load private pair");
  }
}

module.exports = { guestMounts, ready, decodeWav, selectionVersion, readPair };
