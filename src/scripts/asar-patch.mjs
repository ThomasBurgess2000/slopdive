import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Script } from "node:vm";

const asarHeaderPrefixSize = 16;

export async function appendTextToAsarFile({ archivePath, filePath, marker, text }) {
  return rewriteAsarFile({
    archivePath,
    filePath,
    rewrite: (content) => {
      const existingText = content.toString("utf8");

      if (existingText.includes(marker)) return { content, changed: false };

      const separator = existingText.endsWith("\n") ? "" : "\n";
      return {
        content: Buffer.from(`${existingText}${separator}${text}`, "utf8"),
        changed: true,
      };
    },
  });
}

export async function appendOrReplaceMarkedTextInAsarFile({ archivePath, filePath, marker, text }) {
  return rewriteAsarFile({
    archivePath,
    filePath,
    rewrite: (content) => {
      const replacement = appendOrReplaceMarkedText(content.toString("utf8"), marker, text);
      return {
        content: Buffer.from(replacement.text, "utf8"),
        changed: replacement.changed,
      };
    },
  });
}

export async function replaceTextInAsarFile({ archivePath, filePath, replacements }) {
  return rewriteAsarFile({
    archivePath,
    filePath,
    rewrite: (content) => {
      const result = replaceText(content.toString("utf8"), filePath, replacements);

      return { content: Buffer.from(result.text, "utf8"), changed: result.changed };
    },
  });
}

export async function appendOrReplaceMarkedTextInMatchingAsarFiles({
  archivePath,
  shouldRewrite,
  marker,
  text,
  validateMatchedPaths,
}) {
  return rewriteMatchingTextAsarFiles({
    archivePath,
    shouldRewrite,
    rewrite: ({ text: existingText }) => appendOrReplaceMarkedText(existingText, marker, text),
    validateMatchedPaths,
  });
}

export async function appendOrReplaceMarkedIifeInMatchingAsarFiles({ archivePath, shouldRewrite, marker, text }) {
  return rewriteMatchingTextAsarFiles({
    archivePath,
    shouldRewrite,
    rewrite: ({ text: existingText }) => appendOrReplaceMarkedIife(existingText, marker, text),
  });
}

export async function replaceTextInMatchingAsarFiles({ archivePath, shouldRewrite, replacements }) {
  return rewriteMatchingTextAsarFiles({
    archivePath,
    shouldRewrite,
    rewrite: ({ text, filePath }) => replaceText(text, filePath, replacements),
  });
}

export async function rewriteMatchingAsarFiles({ archivePath, shouldRewrite, rewrite, validateMatchedPaths }) {
  const archive = await readFile(archivePath);
  const headerSize = archive.readUInt32LE(4);
  const headerJsonLength = archive.readUInt32LE(12);
  const dataStart = 8 + headerSize;
  const header = JSON.parse(archive.subarray(asarHeaderPrefixSize, asarHeaderPrefixSize + headerJsonLength));

  const patchResult = rebuildMatchingFileData({
    archive,
    dataStart,
    header,
    shouldRewrite,
    rewrite,
  });
  validateMatchedPaths?.(patchResult.matchedPaths);

  if (patchResult.matchedPaths.length === 0 || !patchResult.changed) {
    return {
      changed: false,
      changedPaths: patchResult.changedPaths,
      matchedPaths: patchResult.matchedPaths,
    };
  }

  const nextArchive = Buffer.concat([buildAsarHeader(header), ...patchResult.fileData]);
  const temporaryArchivePath = `${archivePath}.tmp-${process.pid}`;

  await writeFile(temporaryArchivePath, nextArchive);
  await rename(temporaryArchivePath, archivePath);

  return {
    changed: true,
    changedPaths: patchResult.changedPaths,
    matchedPaths: patchResult.matchedPaths,
  };
}

export async function assertAsarJavaScriptSyntax({ archivePath, shouldCheck, shouldCheckAsModule = () => false }) {
  const archive = await readFile(archivePath);
  const headerSize = archive.readUInt32LE(4);
  const headerJsonLength = archive.readUInt32LE(12);
  const dataStart = 8 + headerSize;
  const header = JSON.parse(archive.subarray(asarHeaderPrefixSize, asarHeaderPrefixSize + headerJsonLength));
  const checkedPaths = [];
  const checks = [];

  walkAsarFiles(header, "", (fileNode, filePath) => {
    if (fileNode.unpacked || !shouldCheck(filePath)) return;

    const fileStart = dataStart + Number(fileNode.offset);
    const content = archive.subarray(fileStart, fileStart + fileNode.size).toString("utf8");
    checks.push({ content, filePath, module: shouldCheckAsModule(filePath) });
    checkedPaths.push(filePath);
  });

  if (checkedPaths.length === 0) throw new Error("No JavaScript files matched the app.asar syntax check.");
  let moduleDirectory = "";
  try {
    for (const check of checks) {
      try {
        if (check.module) {
          moduleDirectory ||= await mkdtemp(join(tmpdir(), "condux-asar-module-syntax-"));
          const modulePath = join(moduleDirectory, `${checkedPaths.indexOf(check.filePath)}.mjs`);
          await writeFile(modulePath, check.content, "utf8");
          const result = spawnSync(process.execPath, ["--check", modulePath], { encoding: "utf8", timeout: 30_000 });
          if (result.status !== 0) {
            throw new Error((result.stderr || result.stdout || "module syntax check failed").trim());
          }
        } else {
          new Script(check.content, { filename: check.filePath });
        }
      } catch (error) {
        throw new Error(`Invalid JavaScript in app.asar file ${check.filePath}: ${error?.message || String(error)}`);
      }
    }
  } finally {
    if (moduleDirectory) await rm(moduleDirectory, { recursive: true, force: true });
  }
  return { checkedPaths };
}

async function rewriteMatchingTextAsarFiles({ archivePath, shouldRewrite, rewrite, validateMatchedPaths }) {
  return rewriteMatchingAsarFiles({
    archivePath,
    shouldRewrite: ({ content, filePath }) => shouldRewrite({ text: content.toString("utf8"), filePath }),
    rewrite: ({ content, filePath }) => {
      const result = rewrite({ text: content.toString("utf8"), filePath });

      return {
        content: Buffer.from(result.text, "utf8"),
        changed: result.changed,
      };
    },
    validateMatchedPaths,
  });
}

async function rewriteAsarFile({ archivePath, filePath, rewrite }) {
  const archive = await readFile(archivePath);
  const headerSize = archive.readUInt32LE(4);
  const headerJsonLength = archive.readUInt32LE(12);
  const dataStart = 8 + headerSize;
  const header = JSON.parse(archive.subarray(asarHeaderPrefixSize, asarHeaderPrefixSize + headerJsonLength));

  const patchResult = rebuildFileData({
    archive,
    dataStart,
    filePath,
    header,
    rewrite,
  });

  if (!patchResult.found) throw new Error(`Could not find ${filePath} in ${archivePath}`);
  if (!patchResult.changed) return { changed: false };

  const nextArchive = Buffer.concat([buildAsarHeader(header), ...patchResult.fileData]);
  const temporaryArchivePath = `${archivePath}.tmp-${process.pid}`;

  await writeFile(temporaryArchivePath, nextArchive);
  await rename(temporaryArchivePath, archivePath);

  return { changed: true };
}

function rebuildFileData({ archive, dataStart, filePath, header, rewrite }) {
  const fileData = [];
  let nextOffset = 0;
  let found = false;
  let changed = false;

  walkAsarFiles(header, "", (fileNode, currentPath) => {
    if (fileNode.unpacked) return;

    const fileStart = dataStart + Number(fileNode.offset);
    const fileEnd = fileStart + fileNode.size;
    let content = archive.subarray(fileStart, fileEnd);

    if (currentPath === filePath) {
      found = true;
      const result = rewrite(content);
      content = result.content;
      if (result.changed) {
        fileNode.size = content.byteLength;
        fileNode.integrity = buildIntegrity(content, fileNode.integrity?.blockSize);
        changed = true;
      }
    }

    fileNode.offset = String(nextOffset);
    fileData.push(content);
    nextOffset += content.byteLength;
  });

  return { changed, fileData, found };
}

function rebuildMatchingFileData({ archive, dataStart, header, shouldRewrite, rewrite }) {
  const fileData = [];
  const changedPaths = [];
  const matchedPaths = [];
  let nextOffset = 0;
  let changed = false;

  walkAsarFiles(header, "", (fileNode, currentPath) => {
    if (fileNode.unpacked) return;

    const fileStart = dataStart + Number(fileNode.offset);
    const fileEnd = fileStart + fileNode.size;
    let content = archive.subarray(fileStart, fileEnd);

    if (shouldRewrite({ content, filePath: currentPath })) {
      matchedPaths.push(currentPath);
      const result = rewrite({ content, filePath: currentPath });
      content = result.content;
      if (result.changed) {
        fileNode.size = content.byteLength;
        fileNode.integrity = buildIntegrity(content, fileNode.integrity?.blockSize);
        changedPaths.push(currentPath);
        changed = true;
      }
    }

    fileNode.offset = String(nextOffset);
    fileData.push(content);
    nextOffset += content.byteLength;
  });

  return { changed, changedPaths, fileData, matchedPaths };
}

export function appendOrReplaceMarkedText(existingText, marker, text) {
  const markerIndex = existingText.indexOf(marker);

  if (markerIndex === -1) {
    const separator = existingText.endsWith("\n") ? "" : "\n";
    return {
      text: `${existingText}${separator}${text}`,
      changed: true,
    };
  }

  const patchStart = markedRegionStart(existingText, markerIndex);
  const followingText = existingText.slice(markerIndex + marker.length);
  const nextPatchOffset = followingText.search(/\/\*\s*condux[-_]/u);
  const nextMarkerIndex =
    nextPatchOffset === -1 ? -1 : markerIndex + marker.length + nextPatchOffset;
  const nextPatchStart = nextMarkerIndex === -1 ? existingText.length : markedRegionStart(existingText, nextMarkerIndex);
  const suffix = nextPatchStart < existingText.length ? `\n${existingText.slice(nextPatchStart).trimStart()}` : "";
  const replacement = `${existingText.slice(0, patchStart).trimEnd()}\n${text}${suffix}`;
  if (replacement === existingText) return { text: existingText, changed: false };

  return {
    text: replacement,
    changed: true,
  };
}

export function appendOrReplaceMarkedIife(existingText, marker, text) {
  const markerIndex = existingText.indexOf(marker);

  if (markerIndex === -1) {
    const separator = existingText.endsWith("\n") ? "" : "\n";
    return {
      text: `${existingText}${separator}${text}`,
      changed: true,
    };
  }

  const patchStart = markedRegionStart(existingText, markerIndex);
  const closingMatch = /\r?\n\}\)\(\);/gu.exec(existingText.slice(markerIndex));
  if (!closingMatch) throw new Error(`Could not find closing IIFE for marked patch: ${marker}`);

  const patchEnd = markerIndex + closingMatch.index + closingMatch[0].length;
  const suffix = patchEnd < existingText.length ? `\n${existingText.slice(patchEnd).trimStart()}` : "";
  const replacement = `${existingText.slice(0, patchStart).trimEnd()}\n${text}${suffix}`;
  if (replacement === existingText) return { text: existingText, changed: false };

  return {
    text: replacement,
    changed: true,
  };
}

function markedRegionStart(text, markerIndex) {
  const commentStart = text.lastIndexOf("/*", markerIndex);
  if (commentStart === -1) return markerIndex;

  const lineStart = text.lastIndexOf("\n", commentStart - 1) + 1;
  return text.slice(lineStart, commentStart).trim() ? lineStart : commentStart;
}

function replaceText(text, filePath, replacements) {
  let nextText = text;
  let changed = false;

  for (const { from, to } of replacements) {
    if (nextText.includes(to)) continue;
    if (!nextText.includes(from)) throw new Error(`Could not find replacement text in ${filePath}: ${from}`);
    nextText = nextText.replace(from, to);
    changed = true;
  }

  return { text: nextText, changed };
}

function walkAsarFiles(node, currentPath, visitFile) {
  if (!node.files) {
    visitFile(node, currentPath);
    return;
  }

  for (const [name, child] of Object.entries(node.files)) {
    const childPath = currentPath ? `${currentPath}/${name}` : name;
    walkAsarFiles(child, childPath, visitFile);
  }
}

function buildAsarHeader(header) {
  const headerJson = Buffer.from(JSON.stringify(header), "utf8");
  const padding = Buffer.alloc((4 - (headerJson.byteLength % 4)) % 4);
  const headerPrefix = Buffer.alloc(asarHeaderPrefixSize);

  headerPrefix.writeUInt32LE(4, 0);
  headerPrefix.writeUInt32LE(headerJson.byteLength + padding.byteLength + 8, 4);
  headerPrefix.writeUInt32LE(headerJson.byteLength + padding.byteLength + 4, 8);
  headerPrefix.writeUInt32LE(headerJson.byteLength, 12);

  return Buffer.concat([headerPrefix, headerJson, padding]);
}

function buildIntegrity(content, blockSize = 4 * 1024 * 1024) {
  const blocks = [];

  for (let start = 0; start < content.byteLength; start += blockSize) {
    blocks.push(hash(content.subarray(start, start + blockSize)));
  }

  return {
    algorithm: "SHA256",
    hash: hash(content),
    blockSize,
    blocks,
  };
}

function hash(content) {
  return createHash("sha256").update(content).digest("hex");
}
