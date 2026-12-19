import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePcm, frameDb, findSilences, planSegments, addPunchIns, verifyCuts, plannedDurationS } from "../scripts/talking-head-cut.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "../scripts/talking-head-cut.mjs");

// Synthetic "speech": 1 kHz bursts (words) separated by silence; total 16 s.
function makeClip(dir) {
  const f = join(dir, "raw.mp4");
  const expr = "if(lt(mod(t,2),1.5),0.5*sin(2*PI*220*t),0)";
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=1920x1080:r=25:d=16", "-f", "lavfi", "-i", `aevalsrc=exprs=${expr.replace(/,/g, "\\,")}:s=16000:d=16`, "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", f]);
  return f;
}

test("cuts land in silence, durations within 0.5s of plan, both aspect ratios", () => {
  const dir = mkdtempSync(join(tmpdir(), "thc-"));
  const f = makeClip(dir);
  const db = frameDb(decodePcm(f));
  const sil = findSilences(db);
  assert.ok(sil.length >= 6);
  const segs = addPunchIns(planSegments(sil, db.length * 10, { targetS: 10, minSegMs: 2000 }));
  assert.ok(segs.length >= 2);
  assert.equal(verifyCuts(db, segs).ok, true);
  assert.ok(segs.some((s) => s.punch_in > 1));
  // negative control: a cut in the middle of a burst is rejected
  assert.equal(verifyCuts(db, [{ start_ms: 0, end_ms: 500 }]).ok, false);

  const planFile = join(dir, "plan.json");
  execFileSync("node", [CLI, "plan", f, "--out", planFile, "--target-s", "10"]);
  const plan = JSON.parse(readFileSync(planFile, "utf8"));
  const out = JSON.parse(execFileSync("node", [CLI, "render", planFile, "--out-dir", join(dir, "o"), "--bleep", "--overlay", "Teaser"]).toString());
  for (const k of ["9x16", "16x9"]) assert.ok(Math.abs(out[k].duration_s - plan.planned_s) <= 0.5, k);
  const dim = (p) => execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", "-select_streams", "v", p]).toString().trim();
  assert.equal(dim(out["9x16"].path), "1080,1920");
  assert.equal(dim(out["16x9"].path), "1920,1080");
  execFileSync("node", [CLI, "verify", planFile]);
});
