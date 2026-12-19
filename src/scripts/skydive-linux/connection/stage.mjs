// Import from the disposable host builder only. Stage into a fresh directory
// beside local-companion.mjs and local-session.mjs. No app launch or patch.
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { createHash } from "node:crypto";

const modules = ["admission", "channel", "close", "decoder", "outgoing", "owner", "presenter", "receiver", "session"];

export async function stageConnection(fixture, { nicePlugin } = {}) {
  const dest = join(fixture, "connection");
  await mkdir(dest, { mode: 0o700 });
  for (const name of modules) {
    const src = await readFile(new URL("./" + name + ".mts", import.meta.url), "utf8");
    const js = stripTypeScriptTypes(src).replace(/(from "\.\/[a-z-]+)\.mts"/g, '$1.mjs"');
    if (js.includes(".mts\"")) throw Error("Unexpected runtime import in " + name);
    await writeFile(join(dest, name + ".mjs"), js, { mode: 0o600, flag: "wx" });
  }
  for (const name of ["native-peer.mjs", "linux-rtc.py", "challenge.py"]) {
    const src = await readFile(new URL("./" + name, import.meta.url));
    await writeFile(join(dest, name), src, { mode: 0o600, flag: "wx" });
  }
  // The editor is optional and lives beside connection/, never on a
  // configurable Python search path. Reject an unrelated preexisting file.
  const source = new URL("../guest-surface.py", import.meta.url);
  const target = join(fixture, "guest-surface.py");
  const optional = async path => lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  const present = await optional(source);
  if (present) {
    if (!present.isFile()) throw Error("Unexpected surface module");
    const bytes = await readFile(source);
    try { await writeFile(target, bytes, { flag: "wx", mode: 0o600 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    if (!(await lstat(target)).isFile() || !bytes.equals(await readFile(target)))
      throw Error("Mismatched surface module");
  } else if (await optional(target)) throw Error("Unverified surface module");
  // Optional private copy of the matching Ubuntu amd64 ICE plugin. Never
  // load an arbitrary library or modify the system plugin search path.
  if (nicePlugin !== undefined) {
    const bytes = await readFile(nicePlugin);
    if (createHash("sha256").update(bytes).digest("hex") !==
        "46714fa16066feca125028908b481c5234ba64897eb649f553d24503247dc400")
      throw Error("Unexpected private GStreamer ICE library");
    await writeFile(join(dest, "libgstnice.so"), bytes, { mode: 0o600, flag: "wx" });
  }
}
