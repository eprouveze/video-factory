#!/usr/bin/env node
// image adapter: local placeholder. Contract: providers/CONTRACTS.md (image).
// stdin  {brief, aspect?, refs?, palette?, out_path}
// stdout {image_path, refs_used, mock: true}
// Draws flat blocks in `palette`, else in the main colours of the first reference; the layout comes from a hash
// of the brief, so the same request gives the same picture and two briefs give two pictures.
// No key, no network, no cost. For tests and dry runs, never a deliverable.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { extractPalette } from "../../scripts/palette-score.mjs";

const SIZES = { "16:9": [1280, 720], "9:16": [720, 1280], "1:1": [1024, 1024] };
const fail = (m) => {
  process.stderr.write(`mock-image: ${m}\n`);
  process.exit(2);
};

const req = JSON.parse(readFileSync(0, "utf8"));
if (!req.brief || !req.out_path) fail("request needs {brief, out_path}");
const [w, h] = SIZES[req.aspect ?? "16:9"] ?? fail(`unsupported aspect ${req.aspect}`);
const refs = (req.refs ?? []).filter(Boolean);
for (const r of refs) if (!existsSync(r)) fail(`ref ${r}: file not found`);

let colours = ["#202020", "#e0e0e0"];
if (req.palette?.length) colours = [...req.palette];
else if (refs.length) colours = extractPalette(refs[0]);
if (colours.length === 1) {
  // one colour would draw blocks nobody can see: add a shade of it, close enough to stay on-palette
  const rgb = [1, 3, 5].map((i) => parseInt(colours[0].slice(i, i + 2), 16));
  const light = Math.max(...rgb) + Math.min(...rgb) > 255;
  const shade = rgb.map((v) => Math.round(light ? v * 0.8 : v + (255 - v) * 0.2));
  colours.push("#" + shade.map((v) => v.toString(16).padStart(2, "0")).join(""));
}
const seed = createHash("sha256").update(req.brief).digest();
const boxes = Array.from({ length: 6 }, (_, i) => {
  const [x, y, bw, bh] = seed.subarray(i * 4, i * 4 + 4);
  const c = colours[(i + 1) % colours.length].slice(1);
  const at = (v, size) => Math.round((v / 255) * size * 0.75);
  const len = (v, size) => Math.round(size * (0.15 + (v / 255) * 0.3));
  return `drawbox=x=${at(x, w)}:y=${at(y, h)}:w=${len(bw, w)}:h=${len(bh, h)}:color=0x${c}:t=fill`;
});
const out = resolve(req.out_path);
mkdirSync(dirname(out), { recursive: true });
execFileSync("ffmpeg", [
  "-v", "error", "-y",
  "-f", "lavfi", "-i", `color=c=0x${colours[0].slice(1)}:s=${w}x${h}:d=1,format=rgb24`,
  "-vf", boxes.join(","), "-frames:v", "1", out,
]);
process.stdout.write(JSON.stringify({ image_path: out, refs_used: refs.length, mock: true }) + "\n");
