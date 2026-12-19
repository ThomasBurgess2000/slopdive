import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const lockDirectoryName = "runtime-operation.lock";
const ownerFileName = "owner.json";
const incompleteOwnerGracePeriodMs = 5000;

export async function acquireRuntimeOperationLock(
  runtimeRoot,
  { operation, timeoutMs = 120000, retryDelayMs = 100 } = {},
) {
  const runDirectory = join(runtimeRoot, "run");
  const lockDirectory = join(runDirectory, lockDirectoryName);
  const ownerPath = join(lockDirectory, ownerFileName);
  const deadline = Date.now() + timeoutMs;

  await mkdir(runDirectory, { recursive: true });

  for (;;) {
    const token = randomUUID();
    let lockDirectoryCreated = false;
    try {
      await mkdir(lockDirectory);
      lockDirectoryCreated = true;
      await writeFile(
        ownerPath,
        `${JSON.stringify({
          pid: process.pid,
          token,
          operation: operation || "runtime operation",
          startedAt: new Date().toISOString(),
        })}\n`,
        "utf8",
      );
      return createLockHandle({ lockDirectory, ownerPath, token });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    } finally {
      if (lockDirectoryCreated && !(await ownerHasToken(ownerPath, token))) {
        await rm(lockDirectory, { recursive: true, force: true }).catch(() => {});
      }
    }

    if (await removeStaleLock(lockDirectory, ownerPath)) continue;
    if (Date.now() >= deadline) {
      const owner = await readOwner(ownerPath);
      const ownerDescription = owner?.pid
        ? `pid ${owner.pid}${owner.operation ? ` (${owner.operation})` : ""}`
        : "an unknown process";
      throw new Error(`Timed out waiting for the Condux runtime operation lock held by ${ownerDescription}: ${lockDirectory}`);
    }
    await delay(retryDelayMs);
  }
}

function createLockHandle({ lockDirectory, ownerPath, token }) {
  let released = false;
  const cleanupOnExit = () => removeOwnedLockSync(lockDirectory, ownerPath, token);
  process.once("exit", cleanupOnExit);

  return {
    async release() {
      if (released) return;
      const owner = await readOwner(ownerPath);
      if (owner?.token === token) {
        await rm(lockDirectory, { recursive: true, force: true });
      }
      released = true;
      process.off("exit", cleanupOnExit);
    },
  };
}

async function removeStaleLock(lockDirectory, ownerPath) {
  const recoveryDirectory = `${lockDirectory}.recovery`;
  const recoveryOwnerPath = join(recoveryDirectory, ownerFileName);
  try {
    await mkdir(recoveryDirectory);
  } catch (error) {
    if (error?.code === "EEXIST") {
      if (!(await recoveryLockIsStale(recoveryDirectory, recoveryOwnerPath))) return false;
      await rm(recoveryDirectory, { recursive: true, force: true });
      return removeStaleLock(lockDirectory, ownerPath);
    }
    throw error;
  }

  try {
    await writeFile(
      recoveryOwnerPath,
      `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
      "utf8",
    );
    const owner = await readOwner(ownerPath);
    if (owner?.pid && processIsAlive(owner.pid)) return false;

    if (!owner) {
      try {
        const lockInfo = await stat(lockDirectory);
        if (Date.now() - lockInfo.mtimeMs < incompleteOwnerGracePeriodMs) return false;
      } catch (error) {
        if (error?.code === "ENOENT") return true;
        throw error;
      }
    }

    await rm(lockDirectory, { recursive: true, force: true });
    return true;
  } finally {
    await rm(recoveryDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

async function recoveryLockIsStale(recoveryDirectory, recoveryOwnerPath) {
  const owner = await readOwner(recoveryOwnerPath);
  if (owner?.pid) return !processIsAlive(owner.pid);

  try {
    const recoveryInfo = await stat(recoveryDirectory);
    return Date.now() - recoveryInfo.mtimeMs >= incompleteOwnerGracePeriodMs;
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }
}

async function readOwner(ownerPath) {
  try {
    return JSON.parse(await readFile(ownerPath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function ownerHasToken(ownerPath, token) {
  const owner = await readOwner(ownerPath);
  return owner?.token === token;
}

function removeOwnedLockSync(lockDirectory, ownerPath, token) {
  try {
    const owner = JSON.parse(readFileSync(ownerPath, "utf8"));
    if (owner?.token === token) rmSync(lockDirectory, { recursive: true, force: true });
  } catch {
    // Process-exit cleanup is best effort; stale locks are recovered on the next acquisition.
  }
}

function processIsAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}
