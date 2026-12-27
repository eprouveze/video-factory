// Spend control for paid adapter calls: the stop switch, the cap and the ledger live in the
// runner, so a plan cannot talk its way past them.
//   ledger.jsonl (project dir): {ts, capability, provider, scene, seconds, est_usd, real_usd, cost_basis?, request_id?}
// `est_usd` is a list-price estimate from providers.json and is never reported as spend;
// `real_usd` is filled only when the adapter returns a `cost_usd`: `cost_basis: "billed"` when the provider
// stated the amount, else it was computed from billed units and a price list.
// `scripts/cost.mjs report` joins this file with the take records and the costs written by hand.
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { withFileLock } from "./lock.mjs";

export class SpendRefused extends Error {}

const LEDGER_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0);

// writeSync may accept only part of the line on a full disk or at a quota: write until every byte is in
function writeAll(fd, line, write) {
  const buf = Buffer.from(line, "utf8");
  for (let at = 0; at < buf.length; ) {
    const n = write(fd, buf, at, buf.length - at);
    if (!(n > 0)) throw new Error(`spend ledger write stopped after ${at} of ${buf.length} bytes`);
    at += n;
  }
}

// `write` is replaceable only so a test can simulate a short write
export function makeSpend({ projDir, manifest, registry, write = writeSync }) {
  const ledgerPath = join(projDir, "ledger.jsonl");
  const lockPath = join(projDir, ".ledger.lock");
  const read = () =>
    existsSync(ledgerPath)
      ? readFileSync(ledgerPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const spent = () => read().reduce((a, r) => a + (r.real_usd ?? r.est_usd ?? 0), 0);

  // Run `fn` (the adapter call) for a capability, or throw SpendRefused before it runs.
  return function spend(capability, provider, { scene = null, seconds = 0, est_usd } = {}, fn) {
    const a = registry.capabilities?.[capability]?.adapters?.[provider];
    if (!a || a.tier === "core") return fn();
    return withFileLock(
      lockPath,
      () => {
        const b = manifest.budget ?? {};
        if (b.frozen) throw new SpendRefused(`budget.frozen is set: ${capability}:${provider} not run`);
        const est =
          typeof est_usd === "number" ? est_usd : typeof a.est_usd === "number" ? (a.est_unit === "second" ? a.est_usd * seconds : a.est_usd) : null;
        if (typeof b.cap_usd === "number") {
          if (est === null)
            throw new SpendRefused(`a cap is set but ${capability}:${provider} has no est_usd in providers.json`);
          const after = spent() + est;
          if (after > b.cap_usd)
            throw new SpendRefused(
              `${capability}:${provider} would take spend to $${after.toFixed(2)}, over the $${b.cap_usd} cap`,
            );
        }
        // Verify and open the append-only ledger descriptor BEFORE calling the paid adapter
        // so a read-only/symlinked/unwritable ledger never lets a paid call run unrecorded.
        let fd;
        try {
          fd = openSync(ledgerPath, LEDGER_FLAGS, 0o644);
          if (!fstatSync(fd).isFile()) {
            closeSync(fd);
            fd = undefined;
            throw new Error("not a regular file");
          }
        } catch (e) {
          if (fd !== undefined) {
            try { closeSync(fd); } catch { /* ignore */ }
          }
          throw new SpendRefused(`cannot open spend ledger ${ledgerPath} for writing: ${e.message}`);
        }
        // the ledger line is written even when the adapter throws: a call that failed after
        // reaching the provider may still have been billed, and the cap must count it
        let res;
        let failed = false;
        try {
          res = fn();
        } catch (e) {
          failed = true;
          throw e;
        } finally {
          const line =
            JSON.stringify({
              ts: new Date().toISOString(),
              capability,
              provider,
              scene,
              seconds: +seconds.toFixed(2),
              est_usd: typeof res?.est_usd === "number" ? res.est_usd : est,
              real_usd: typeof res?.cost_usd === "number" ? res.cost_usd : null,
              ...(res?.cost_basis ? { cost_basis: res.cost_basis } : {}),
              ...(res?.task_id ? { request_id: res.task_id } : {}),
              ...(failed ? { status: "failed" } : {}),
            }) + "\n";
          try {
            writeAll(fd, line, write);
          } finally {
            closeSync(fd);
          }
        }
        return res;
      },
      {
        owner: "spend-ledger",
        busyError: (info) =>
          new SpendRefused(
            `another paid call is already in progress for ${projDir} (lock ${lockPath}${info?.pid ? `, pid ${info.pid}` : ""})`,
          ),
        staleError: (info) =>
          new SpendRefused(
            `stale spend lock ${lockPath} left by dead process pid ${info.pid}; confirm no run is active and remove the lock file to continue`,
          ),
      },
    );
  };
}
