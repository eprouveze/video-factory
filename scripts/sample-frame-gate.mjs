#!/usr/bin/env node
// Measured sample-frame gate: render ONE frame at full quality, time it, and report a
// full-render time estimate before anyone commits to the full encode. Never guess.
// usage: node scripts/sample-frame-gate.mjs <project-dir> [--at <seconds>] [--format 16:9] [--fps 30]
// Writes <project>/output/sample-frame.json (+ sample-frame.jpg). Exit 0 always on success;
// the caller shows the estimate and asks for a go before running /video-factory:render.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (k, d = null) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const target = args.find((a, i) => !a.startsWith("--") && !(args[i - 1] ?? "").startsWith("--"));
if (!target) {
  process.stderr.write("usage: node scripts/sample-frame-gate.mjs <project-dir> [--at s] [--format 16:9] [--fps 30]\n");
  process.exit(2);
}
const proj = resolve(target);
const manifest = JSON.parse(readFileSync(join(proj, "manifest.json"), "utf8"));
const scenes = manifest.scenes ?? [];
const sceneSec = (s) => (s.duration_ms ? s.duration_ms / 1000 : s.duration_estimate_s ?? 0);
const totalSec = scenes.reduce((a, s) => a + sceneSec(s), 0);
const fps = Number(opt("--fps", manifest.fps ?? 30));
const at = Number(opt("--at", Math.min(totalSec / 2, 5)));
const format = opt("--format", manifest.format?.[0] ?? "16:9");
const out = join(proj, "output");
mkdirSync(out, { recursive: true });
const jpg = join(out, "sample-frame.jpg");
const here = dirname(fileURLToPath(import.meta.url));

const t0 = Date.now();
const r = spawnSync(
  "node",
  [join(here, "render-manifest.mjs"), proj, "--preview", "--samples", "1", "--cols", "1",
   "--at", String(at), "--format", format, "--out", jpg],
  { stdio: ["ignore", "inherit", "inherit"] },
);
const sampleSec = (Date.now() - t0) / 1000;
if (r.status !== 0) {
  process.stderr.write("sample-frame-gate: sample render failed; no estimate, do not start the full render\n");
  process.exit(1);
}
const totalFrames = Math.round(totalSec * fps);
// sampleSec includes bundle/startup overhead, so this estimate is an upper bound.
const report = {
  at_s: at, format, fps, total_s: totalSec, total_frames: totalFrames,
  sample_render_s: sampleSec,
  est_full_render_s_upper_bound: Math.round(sampleSec * totalFrames),
  note: "sample time includes startup, so the estimate is an upper bound; no paid API is called by this gate",
  at_iso: new Date().toISOString(),
};
writeFileSync(join(out, "sample-frame.json"), JSON.stringify(report, null, 2) + "\n");
process.stdout.write(
  `sample frame @${at}s: ${sampleSec.toFixed(1)}s · full render (${totalFrames} frames) <= ${(report.est_full_render_s_upper_bound / 60).toFixed(1)} min · ${jpg}\n`,
);
