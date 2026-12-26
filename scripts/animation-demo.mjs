#!/usr/bin/env node
// Demo reel of the whole animation catalogue, built from the example in every entry, so an entry
// that cannot be drawn cannot stay in the catalogue unnoticed.
//
// usage: node scripts/animation-demo.mjs [--out <dir>] [--only slug,slug] [--format 16:9|9:16]
//          [--manifest-only] [--sheet-only] [--concurrency 4]
// Writes <dir>/project/manifest.json, <dir>/animation-moves-<format>.mp4 and the contact sheet
// <dir>/animation-moves-<format>.jpg (two frames per entry, in film order: one moving, one at rest).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { ROOT, bySlug, loadAnimations } from "./lib/animation-moves.mjs";
import { scheduleAnimation } from "./lib/animation-schedule.mjs";
import { requiredHoldMs } from "./lib/animation-gates.mjs";
import { cutFrames } from "./lib/anchors.mjs";

const ART = join(ROOT, "examples/animation-moves");
const stage = { source: "code", component: "AnimationStage" };
// what each transition reveals; the scene before it is a drawing on the plain stage
const REVEALS = {
  "push-slide": { source: "image", asset: "after.svg", shot: { motion: "static" } },
  "panel-wipe": { source: "image", asset: "bench.svg", shot: { motion: "push" } },
  "colour-dip": { source: "image", asset: "before.svg", shot: { motion: "pan" } },
  "zoom-through": { source: "image", asset: "bench.svg", shot: { motion: "handheld" } },
};
const LEAD_IN_MS = 300; // a beat of empty stage, so the reel shows the movement from its start

export function demoScene(entry) {
  const id = entry.slug;
  const ex = entry.example;
  const { kind } = entry.recipe;
  if (kind === "transition") return { id, duration_ms: 2600, visual: REVEALS[entry.slug], transition_in: { move: entry.slug, ...ex } };
  if (kind === "shot" || kind === "parallax") return { id, duration_ms: 4500, visual: ex.visual };
  if (kind === "graphic")
    return { id, duration_ms: 4600, tts_script: "now", captions: "none", visual: stage, graphics: [{ kind: entry.recipe.graphic, anchor: "now", slot: "center", props: ex.props }] };
  const anim =
    kind === "exit"
      ? { move: ex.move, at_ms: LEAD_IN_MS, props: ex.props, exit: entry.slug, hold_ms: ex.hold_ms }
      : { move: entry.slug, at_ms: LEAD_IN_MS, props: ex.props };
  const scene = { id, duration_ms: 60000, visual: stage, animations: [anim] };
  const item = scheduleAnimation(scene, anim, bySlug);
  const need = kind === "exit" ? item.at + item.spec.hold + 1100 : item.at + item.settle + Math.max(1500, requiredHoldMs(item, bySlug(anim.move)));
  return { ...scene, duration_ms: Math.ceil(need / 100) * 100 };
}

export function demoManifest({ only, format = ["16:9", "9:16"] } = {}) {
  const entries = loadAnimations().filter((a) => !only || only.includes(a.slug));
  const scenes = entries.map(demoScene);
  // the film opens on a finished frame, then plays the catalogue in order
  scenes.unshift({ id: "title", duration_ms: 3800, visual: stage, animations: [{ move: "mask-reveal", props: { lines: ["Animation moves", `${loadAnimations().length} ways to move a picture`], strong: 0 } }] });
  return {
    version: "1",
    title: "animation-moves-demo",
    intent: "Catalogue reel: every named animation once, with its own example.",
    format,
    fps: 30,
    brand: { palette: ["#10141f", "#ffb43a", "#f5f1e8"], font: "Inter, system-ui, sans-serif" },
    hook: { type: "bold_claim", text: "Animation moves" },
    // a reel names what it shows; a story would carry one device instead
    through_line: { kind: "tag", position: "bl", states: [{ scene: "title", value: "catalogue" }, ...entries.map((e) => ({ scene: e.slug, value: `${e.id} ${e.slug}` }))] },
    scenes,
  };
}

// Two moments per scene: about 40 percent into the movement, and at rest near the end.
export function sheetTimes(manifest) {
  const fps = manifest.fps;
  let from = 0;
  return cutFrames(manifest).flatMap((cut, i) => {
    const s = manifest.scenes[i];
    const start = (from / fps) * 1000;
    from = cut.frame;
    const a = s.animations?.[0];
    const entry = bySlug(s.id);
    let mid = 0.35 * s.duration_ms;
    let rest = 0.9 * s.duration_ms;
    if (s.transition_in) mid = (s.transition_in.duration_ms ?? bySlug(s.transition_in.move).duration_ms) * 0.5;
    else if (s.graphics) mid = 220;
    else if (a) {
      const item = scheduleAnimation(s, a, bySlug);
      if (entry?.recipe.kind === "exit") {
        mid = item.at + item.spec.hold + item.spec.exit.dur * 0.6;
        rest = item.at + item.spec.hold - 300;
      } else {
        const from2 = item.moves;
        mid = from2 + (item.at + item.settle - from2) * 0.4;
      }
    }
    // an exit is at rest first and leaves after; the pair stays in film order
    return [mid, rest].sort((x, y) => x - y).map((ms) => ({ id: s.id, s: Math.round((start + ms) / (1000 / fps)) / fps }));
  });
}

// One pass over the film: 80 separate seeks are slow, and a seek can land one frame off.
function sheet(video, times, fps, out, tileWidth) {
  const pick = times.map((t) => `eq(n\\,${Math.round(t.s * fps)})`).join("+");
  const cols = 8;
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", video, "-an", "-vf", `select='${pick}',scale=${tileWidth}:-2,tile=${cols}x${Math.ceil(times.length / cols)}:padding=4:color=gray`, "-frames:v", "1", "-fps_mode", "passthrough", "-q:v", "4", out]);
}

function main() {
  const { values: o } = parseArgs({
    options: {
      out: { type: "string", default: "examples/out/animation-moves" }, only: { type: "string" }, format: { type: "string", default: "16:9" },
      concurrency: { type: "string", default: "4" }, "manifest-only": { type: "boolean" }, "sheet-only": { type: "boolean" },
    },
  });
  const only = o.only?.split(",").map((s) => s.trim());
  const strangers = (only ?? []).filter((s) => !bySlug(s));
  if (strangers.length) throw new Error(`Unknown animation: ${strangers.join(", ")}`);
  const dir = resolve(o.out);
  const project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  for (const f of readdirSync(ART).filter((x) => x.endsWith(".svg"))) copyFileSync(join(ART, f), join(project, f));
  const file = join(project, "manifest.json");
  // the sheet of a film already made needs the times of that film
  const saved = o["sheet-only"] && existsSync(file);
  const manifest = saved ? JSON.parse(readFileSync(file, "utf8")) : demoManifest({ only, format: [o.format] });
  if (!saved) {
    writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
    process.stderr.write(`Wrote ${file}\n`);
  }
  if (o["manifest-only"]) return;
  const name = join(dir, `animation-moves-${o.format.replace(":", "x")}`);
  if (!o["sheet-only"]) {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts/render-manifest.mjs"), file, "--out", `${name}.mp4`, "--format", o.format, "--concurrency", o.concurrency], { stdio: "inherit" });
    if (r.status !== 0) process.exit(r.status ?? 1);
  } else if (!existsSync(`${name}.mp4`)) throw new Error(`--sheet-only needs ${name}.mp4`);
  sheet(`${name}.mp4`, sheetTimes(manifest), manifest.fps, `${name}.jpg`, o.format === "9:16" ? 180 : 320);
  process.stdout.write(`${name}.mp4\n${name}.jpg\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
}
