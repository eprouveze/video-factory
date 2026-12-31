#!/usr/bin/env node
// 3D previs: shot JSON (same file as scripts/cpp-greybox) -> one previs.html you can open,
// look around in and scrub, and optionally the same page rendered to MP4 by HyperFrames.
//
//   node scripts/previs.mjs --spec shots.json --out previs.html [--three three.min.js] [--limb-free] [--mp4 out.mp4]

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { probeMp4, validateAndSerializeSpec } from "./cpp-greybox/render-greybox.mjs";
import { safeInlineJson } from "../providers/compositor/paper-shaders.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(HERE, "lib", "previs-page.html");
// Same pinned versions as providers/compositor/hyperframes.mjs.
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.149.0/build/three.min.js";
const GSAP_URL = "https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js";
const DURATION_TOLERANCE_S = 0.5;

// ---- Camera math. Copied into the page as source text, so page, clip and tests share it.
// Must stay equal to main() in cpp-greybox/greybox_render.cpp.

export function shotIndexAt(shots, frame) {
  const i = shots.findIndex((s) => frame >= s.start && frame < s.end);
  return i < 0 ? shots.length - 1 : i;
}

export function poseAt(shots, frame) {
  const index = shotIndexAt(shots, frame);
  const s = shots[index];
  const t = Math.min(1, Math.max(0, (frame - s.start) / Math.max(1, s.end - s.start - 1)));
  const u = t * t * (3 - 2 * t);
  const mix = (a, b) => a.map((v, i) => v + (b[i] - v) * u);
  return { index, pos: mix(s.camFrom, s.camTo), target: mix(s.targetFrom, s.targetTo), fov: s.fov };
}

// Nearest frame, so a seek time rounded to milliseconds still lands on the frame it was meant for.
export function frameAtTime(timeS, fps, totalFrames) {
  return Math.min(totalFrames - 1, Math.max(0, Math.round(timeS * fps)));
}

// ---- Scene

// Reads back the exact lines the C++ renderer is given: same defaults, same limits, same numbers.
export function buildScene(spec) {
  const { text, width, height, fps, totalFrames } = validateAndSerializeSpec(spec);
  const expected = { CONFIG: 4, ACTOR: 5, BOX: 10, SHOT: 18 };
  const scene = { width, height, fps, totalFrames, actor: null, props: [], shots: [] };
  for (const line of text.trim().split("\n")) {
    const [kind, ...raw] = line.split(" ");
    const n = raw.map((v) => (v === "" ? NaN : Number(v)));
    const where = kind === "SHOT" ? `shots[${scene.shots.length}]` : kind === "BOX" ? `props[${scene.props.length}]` : kind.toLowerCase();
    if (n.length !== expected[kind] || !n.every(Number.isFinite)) {
      throw new Error(`${where}: positions, sizes and angles must be finite numbers, three per position (got "${line}")`);
    }
    if (kind === "ACTOR" && n[0]) scene.actor = { pos: n.slice(1, 4), yaw: n[4] };
    if (kind === "BOX") {
      const name = spec.props[scene.props.length].name;
      scene.props.push({ name: name ? String(name) : "", center: n.slice(0, 3), size: n.slice(3, 6), color: n.slice(6, 9), yaw: n[9] });
    }
    if (kind === "SHOT") {
      const i = scene.shots.length;
      if (n[14] <= 0 || n[14] >= 180) throw new Error(`${where}.fov must be between 0 and 180 degrees, got ${n[14]}`);
      scene.shots.push({
        name: String(spec.shots[i].name || `shot ${i + 1}`),
        start: n[0], end: n[1],
        camFrom: n.slice(2, 5), camTo: n.slice(5, 8),
        targetFrom: n.slice(8, 11), targetTo: n.slice(11, 14),
        fov: n[14], tint: n.slice(15, 18),
      });
    }
  }
  return scene;
}

// mode "page": the interactive previs. mode "render": the same page showing only the camera
// view at the authored size, plus the GSAP timeline HyperFrames drives.
export function buildPrevisHtml(spec, { title = "Previs", limbFree = false, threeSource = null, mode = "page" } = {}) {
  const scene = { ...buildScene(spec), limbFree };
  if (threeSource !== null && !threeSource.includes('"149"')) {
    throw new Error("--three must be build/three.min.js from three@0.149.0");
  }
  const script = (src) => `<script src="${src}"></script>`;
  const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const values = {
    MODE: mode,
    TITLE: escHtml(title),
    WIDTH: scene.width,
    HEIGHT: scene.height,
    DURATION: scene.totalFrames / scene.fps,
    THREE: threeSource === null ? script(THREE_URL) : `<script>${threeSource.replace(/<\/script/gi, "<\\/script")}</script>`,
    GSAP: mode === "render" ? script(GSAP_URL) : "",
    SCENE: safeInlineJson(scene),
    MATH: [shotIndexAt, poseAt, frameAtTime].map(String).join("\n"),
  };
  return readFileSync(TEMPLATE, "utf8").replace(/\{\{([A-Z]+)\}\}/g, (_, key) => String(values[key]));
}

// ---- MP4 through HyperFrames, invoked the way providers/compositor/hyperframes.mjs does.

export function renderPrevisMp4({ spec, outPath, limbFree = false, threeSource = null, run = spawnSync }) {
  const html = buildPrevisHtml(spec, { limbFree, threeSource, mode: "render" });
  const { width, height, fps, totalFrames } = buildScene(spec);
  const out = resolve(outPath);
  const dir = mkdtempSync(join(tmpdir(), "vf-previs-"));
  try {
    writeFileSync(join(dir, "index.html"), html);
    writeFileSync(
      join(dir, "hyperframes.json"),
      JSON.stringify({ name: "previs", entry: "index.html", compositions: { main: { width, height, fps } } }, null, 2),
    );
    mkdirSync(dirname(out), { recursive: true });
    rmSync(out, { force: true }); // an old clip must not pass for this render
    const t0 = performance.now();
    const res = run("npx", ["hyperframes", "render", "-o", out, "--fps", String(fps)], { cwd: dir, encoding: "utf8" });
    if (res.error || res.status !== 0) {
      throw new Error(`HyperFrames render failed: ${res.error?.message || res.stderr || res.stdout || `exit ${res.status}`}`);
    }
    const wallSeconds = Number(((performance.now() - t0) / 1000).toFixed(3));
    const { durationS, nbFrames, width: gotW, height: gotH } = probeMp4(out);
    const expectedDurationS = totalFrames / fps;
    // Negated so an unreadable (NaN) duration fails too.
    if (!(Math.abs(durationS - expectedDurationS) <= DURATION_TOLERANCE_S)) {
      throw new Error(`Duration fidelity failed: actual=${durationS}s expected=${expectedDurationS}s`);
    }
    return { outPath: out, wallSeconds, durationS, expectedDurationS, nbFrames, totalFrames, width: gotW, height: gotH };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function parseCli(argv) {
  const opts = { limbFree: false };
  const withValue = { "--spec": "spec", "--out": "out", "--three": "three", "--mp4": "mp4" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--limb-free") opts.limbFree = true;
    else if (withValue[argv[i]] && argv[i + 1]) opts[withValue[argv[i]]] = argv[++i];
    else throw new Error(`Unknown flag or missing value: ${argv[i]}`);
  }
  if (!opts.spec || !opts.out) {
    throw new Error("Usage: node scripts/previs.mjs --spec <shots.json> --out <previs.html> [--three <three.min.js>] [--limb-free] [--mp4 <out.mp4>]");
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseCli(process.argv.slice(2));
    const spec = JSON.parse(readFileSync(resolve(opts.spec), "utf8"));
    const threeSource = opts.three ? readFileSync(resolve(opts.three), "utf8") : null;
    const common = { limbFree: opts.limbFree, threeSource };
    const page = resolve(opts.out);
    const html = buildPrevisHtml(spec, { ...common, title: spec.title || "Previs" });
    mkdirSync(dirname(page), { recursive: true });
    writeFileSync(page, html);
    const result = { page, offline: threeSource !== null };
    if (opts.mp4) result.mp4 = renderPrevisMp4({ spec, outPath: opts.mp4, ...common });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`previs: ${err.message}`);
    process.exit(1);
  }
}
