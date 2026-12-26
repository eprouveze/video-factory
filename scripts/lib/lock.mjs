// Exclusive file lock for per-project serialization. Zero dependencies.
// Uses atomic O_CREAT|O_EXCL (`wx`) and reclaims stale locks only when the recorded
// owner matches and the recorded PID no longer exists (ESRCH).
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
  { owner = "video-factory", busyError = (info) => new Error(`lock already held: ${lockPath}${info?.pid ? ` (pid ${info.pid})` : ""}`) } = {},
) {
  const token = randomBytes(8).toString("hex");
  const payload = JSON.stringify({ owner, pid: process.pid, token, started_at: new Date().toISOString() }) + "\n";

  let acquired = false;
  for (let attempt = 0; attempt < 2 && !acquired; attempt++) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeFileSync(fd, payload);
      } finally {
        closeSync(fd);
      }
      acquired = true;
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      const existing = readLock(lockPath);
      if (attempt === 0 && existing?.owner === owner && isProcessDead(existing.pid)) {
        try {
          // Only reclaim if the exact same stale lock record is still in place
          const check = readLock(lockPath);
          if (check?.owner === owner && check?.token === existing.token && check?.pid === existing.pid) {
            unlinkSync(lockPath);
            continue;
          }
        } catch {
          // another process raced us; fall through to busyError
        }
      }
      throw busyError(existing);
    }
  }

  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        const cur = readLock(lockPath);
        if (cur?.owner === owner && cur?.token === token) unlinkSync(lockPath);
      } catch {
        // lock already gone
      }
    }
  }
}
