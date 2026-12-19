// Linux package identification and ELF validation from Condux, without unrelated patch modules.
import { constants } from "node:fs";
import { access, open, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const linuxElfMachines = {
  arm64: 0xb7,
  x64: 0x3e,
};

export async function assertLinuxNativeExecutable(path, { label, arch = process.arch } = {}) {
  const executableLabel = label || path;
  const expectedMachine = linuxElfMachines[arch];
  if (expectedMachine == null) throw new Error(`Unsupported Linux executable architecture: ${arch}`);

  try {
    await access(path, constants.R_OK | constants.X_OK);
  } catch {
    throw new Error(
      `${executableLabel} is missing or not executable: ${path}. ` +
        "Voice and Code Mode require this host to execute project tools.",
    );
  }

  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(20);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const isElf64LittleEndian =
      bytesRead === header.length &&
      header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) &&
      header[4] === 2 &&
      header[5] === 1;
    const machine = isElf64LittleEndian ? header.readUInt16LE(18) : null;
    if (!isElf64LittleEndian || machine !== expectedMachine) {
      throw new Error(
        `${executableLabel} is not a Linux ${arch} ELF executable: ${path}. ` +
          "Voice and Code Mode require this host to execute project tools.",
      );
    }
  } finally {
    await handle.close();
  }

  return path;
}

export function resolveLinuxPackageRoot() {
  return resolve(process.env.CONDUX_NATIVE_LINUX_APP_ROOT || "/usr/lib/chatgpt");
}

export function readLinuxPackageIdentity() {
  const override = process.env.CONDUX_NATIVE_LINUX_PACKAGE_IDENTITY;
  if (override) {
    const parsed = JSON.parse(override);
    assertPackageIdentity(parsed);
    return parsed;
  }

  const executable = process.env.CONDUX_DPKG_QUERY_EXECUTABLE || "dpkg-query";
  const result = spawnSync(executable, ["-W", "-f=${Package}\t${Version}\t${Architecture}", "chatgpt"], {
    encoding: "utf8",
  });
  if (result.error) throw new Error(`Could not inspect the official Linux package: ${result.error.message}`);
  if (result.status !== 0) throw new Error("The official Linux package 'chatgpt' is not installed.");
  const [name, version, architecture] = result.stdout.trim().split("\t");
  const identity = { name, version, architecture };
  assertPackageIdentity(identity);
  return identity;
}

export async function assertLinuxPackageBase({ packageRoot, packageIdentity }) {
  await assertDirectory(packageRoot, "official Linux ChatGPT package");
  const expectedArchitecture = process.arch === "x64" ? "amd64" : process.arch;
  if (packageIdentity.architecture !== expectedArchitecture) {
    throw new Error(`Installed chatgpt architecture ${packageIdentity.architecture} does not match ${process.arch}.`);
  }
  await assertLinuxNativeExecutable(join(packageRoot, "ChatGPT"), { label: "official Linux ChatGPT executable" });
  await assertFile(join(packageRoot, "resources", "app.asar"), "official Linux app.asar");
  await assertDirectory(join(packageRoot, "resources", "app.asar.unpacked"), "official Linux app.asar.unpacked");

  const metadataPath = join(packageRoot, "resources", "linux-package-metadata.json");
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  if (metadata.version !== packageIdentity.version) {
    throw new Error(
      `Linux package metadata version ${metadata.version || "(missing)"} does not match dpkg ${packageIdentity.version}.`,
    );
  }
  return metadata;
}

function assertPackageIdentity(identity) {
  if (identity?.name !== "chatgpt" || !identity.version || !identity.architecture) {
    throw new Error("Could not identify the official Linux chatgpt package.");
  }
}

async function assertFile(path, label) {
  try {
    if ((await stat(path)).isFile()) return;
  } catch {}
  throw new Error(`Missing ${label}: ${path}`);
}

async function assertDirectory(path, label) {
  try {
    if ((await stat(path)).isDirectory()) return;
  } catch {}
  throw new Error(`Missing ${label}: ${path}`);
}
