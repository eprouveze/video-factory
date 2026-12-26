// Exclusive file lock for per-project serialization. Zero dependencies.
// Uses atomic O_CREAT|O_EXCL (`wx`). Never removes a lock it did not create:
// a stale lock from a dead process stops with a clear error naming the lock file
// and dead PID so a person removes it safely (no concurrent-reclaim race).
import { randomBytes } from "node:crypto";
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

function isProcessDead(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e?.code === "ESRCH";
  }
}

function readLock(lockPath) {
  try {
    return JSON.parse(readFileSync(lockPath, "utf8"));
  } catch {
    return null;
  }
}

export function withFileLock(
  lockPath,
  fn,
  {
    owner = "video-factory",
    busyError = (info) =>
      new Error(`lock already held: ${lockPath}${info?.pid ? ` (pid ${info.pid})` : ""}`),
    staleError = (info) =>
      new Error(
        `stale lock ${lockPath} left by dead process pid ${info.pid}; confirm no run is active and remove the lock file to continue`,
      ),
  } = {},
) {
  const token = randomBytes(8).toString("hex");
  const payload = JSON.stringify({ owner, pid: process.pid, token, started_at: new Date().toISOString() }) + "\n";

  let fd;
  try {
    fd = openSync(lockPath, "wx", 0o600);
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
    const existing = readLock(lockPath);
    if (existing?.owner === owner && isProcessDead(existing.pid)) throw staleError(existing);
    throw busyError(existing);
  }
  try {
    writeFileSync(fd, payload);
  } catch (e) {
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore cleanup errors
    }
    throw e;
  } finally {
    closeSync(fd);
  }

  try {
    return fn();
  } finally {
    try {
      const cur = readLock(lockPath);
      if (cur?.owner === owner && cur?.token === token) unlinkSync(lockPath);
    } catch {
      // lock already gone
    }
  }
}
