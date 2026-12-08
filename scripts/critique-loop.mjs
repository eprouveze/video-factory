#!/usr/bin/env node
// critique -> edit -> re-render -> re-critique, at most --max-rounds (default 3); stops as soon as
// no `high` issue remains. The edit step is YOUR editing agent / command; this script only drives it.
//
// Usage: node scripts/critique-loop.mjs <video> --edit "<cmd>" --render "<cmd>" [--out <dir>]
//          [--max-rounds 3] [--brief <file-or-text>] [--manifest <manifest.json>] [--model <m>]
// The commands run through `sh -c` with env: CRITIQUE_JSON (path to this round's critique.json),
// ROUND (1-based), VIDEO (path being critiqued). --render must (re)write <video> in place or the
// loop re-critiques a stale file; the original is copied to <out>/round-0-original.mp4 first.
// Exit: 0 converged (no high), 2 hit max rounds with high issues left, 1 error.

import { mkdirSync, copyFileSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const a = { _: [], maxRounds: 3 };
const pass = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const x = argv[i];
  if (x === "--edit") a.edit = argv[++i];
  else if (x === "--render") a.render = argv[++i];
  else if (x === "--out") a.out = argv[++i];
  else if (x === "--max-rounds") a.maxRounds = Number(argv[++i]);
  else if (["--brief", "--manifest", "--model"].includes(x)) pass.push(x, argv[++i]);
  else a._.push(x);
}
const video = a._[0] && resolve(a._[0]);
if (!video || !existsSync(video) || !a.edit || !a.render) {
  console.error('usage: critique-loop.mjs <video> --edit "<cmd>" --render "<cmd>" [--out dir] [--max-rounds 3]');
  process.exit(1);
}
const out = resolve(a.out || "critique-loop");
mkdirSync(out, { recursive: true });
copyFileSync(video, join(out, "round-0-original.mp4"));
const rounds = [];
let status = "max_rounds";
for (let round = 1; round <= a.maxRounds; round++) {
  const dir = join(out, `round-${round}`);
  const c = spawnSync("node", [join(here, "critique-video.mjs"), video, "--out", dir, ...pass], { stdio: "inherit" });
  if (c.status !== 0 && c.status !== 2) { status = "critic_error"; break; }
  const crit = JSON.parse(readFileSync(join(dir, "critique.json"), "utf8"));
  rounds.push({ round, counts: crit.counts, critique: join(dir, "critique.json") });
  if (crit.counts.high === 0) { status = "converged"; break; }
  if (round === a.maxRounds) break;
  const env = { ...process.env, CRITIQUE_JSON: join(dir, "critique.json"), ROUND: String(round), VIDEO: video };
  for (const [label, cmd] of [["edit", a.edit], ["render", a.render]]) {
    const r = spawnSync("sh", ["-c", cmd], { env, stdio: "inherit" });
    if (r.status !== 0) { status = `${label}_failed`; break; }
  }
  if (status.endsWith("_failed")) break;
}
writeFileSync(join(out, "loop-summary.json"), JSON.stringify({ status, rounds }, null, 2) + "\n");
console.log(`loop ${status} after ${rounds.length} critique round(s); see ${join(out, "loop-summary.json")}`);
process.exit(status === "converged" ? 0 : status === "max_rounds" ? 2 : 1);
