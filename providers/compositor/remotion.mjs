#!/usr/bin/env node
// compositor adapter — { manifest_path, format, out_path, preview?, ... } -> { video_path|preview_path, duration_ms }
// Renders the manifest with Remotion. Zero-key: code-source scenes need no assets/keys.
// When preview=true, uses renderStill() on representative frames and tiles a contact sheet via ffmpeg.
import { readFileSync, mkdirSync, copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { animationAssets } from "../../scripts/lib/animation-schedule.mjs";
import { greyBoxManifest, greyBoxSvg } from "../../scripts/lib/grey-box.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REMOTION = resolve(HERE, "../../remotion");
const PUBLIC = join(REMOTION, "public");

function readStdin() {
  return JSON.parse(readFileSync(0, "utf8"));
}

// Copy a project-relative asset into remotion/public/<same path> so staticFile() resolves it.
function stage(projDir, relPath) {
  if (!relPath || /^https?:/.test(relPath)) return;
  const src = resolve(projDir, relPath);
  if (!existsSync(src)) return;
  const dst = join(PUBLIC, relPath);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}

// Writes each box once under remotion/public/grey-box/ and returns its public path.
function stageGreyBox() {
  const made = new Map();
  mkdirSync(join(PUBLIC, "grey-box"), { recursive: true });
  return (name, opts) => {
    const svg = greyBoxSvg(name, opts);
    if (!made.has(svg)) {
      made.set(svg, `grey-box/${made.size + 1}.svg`);
      writeFileSync(join(PUBLIC, made.get(svg)), svg);
    }
    return made.get(svg);
  };
}

export function computePreviewSamples(manifest, { samples = 1, at = null } = {}) {
  const fps = manifest.fps || 30;
  const scenes = manifest.scenes ?? [];
  const totalMs = scenes.reduce((acc, s) => {
    const dur = Number.isFinite(s.duration_ms)
      ? s.duration_ms
      : Math.round((Number.isFinite(s.duration_estimate_s) ? s.duration_estimate_s : 4) * 1000);
    return acc + dur;
  }, 0);

  if (Array.isArray(at) && at.length) {
    return at.map((sec, idx) => ({
      id: `t${idx + 1}`,
      time_s: sec,
      frame: Math.max(0, Math.round(sec * fps)),
    }));
  }

  const fracs = samples >= 2 ? [0.25, 0.75] : [0.6];
  let cursorMs = 0;
  const out = [];
  for (const s of scenes) {
    const inMs = Number.isFinite(s.in_ms) ? s.in_ms : cursorMs;
    const durMs = Number.isFinite(s.out_ms)
      ? s.out_ms - inMs
      : Number.isFinite(s.duration_ms)
        ? s.duration_ms
        : Math.round((Number.isFinite(s.duration_estimate_s) ? s.duration_estimate_s : 4) * 1000);
    cursorMs = inMs + durMs;
    for (const f of fracs) {
      const tMs = Math.min(Math.max(0, inMs + durMs * f), Math.max(0, (totalMs || cursorMs) - 1000 / fps));
      out.push({
        id: s.id || `s${out.length + 1}`,
        time_s: +(tMs / 1000).toFixed(3),
        frame: Math.max(0, Math.round((tMs / 1000) * fps)),
      });
    }
  }
  return out;
}

function tileFramesWithFfmpeg(tileFiles, entries, outPath, { cols = 4, tileWidth = 480 } = {}) {
  mkdirSync(dirname(outPath), { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "vf-tile-"));
  try {
    const scaled = [];
    for (let i = 0; i < tileFiles.length; i++) {
      const dst = join(work, `${String(i).padStart(4, "0")}.jpg`);
      const label = `${entries[i]?.id || i} @${entries[i]?.time_s ?? ""}s`.replace(/[:'\\]/g, "");
      try {
        execFileSync(
          "ffmpeg",
          [
            "-nostdin", "-v", "error", "-y", "-i", tileFiles[i],
            "-vf", `scale=${tileWidth}:-2,drawtext=text='${label}':x=8:y=h-24:fontsize=16:fontcolor=yellow:box=1:boxcolor=black@0.65`,
            "-q:v", "3", dst,
          ],
          { stdio: "ignore" },
        );
      } catch {
        execFileSync(
          "ffmpeg",
          ["-nostdin", "-v", "error", "-y", "-i", tileFiles[i], "-vf", `scale=${tileWidth}:-2`, "-q:v", "3", dst],
          { stdio: "ignore" },
        );
      }
      scaled.push(dst);
    }
    const c = Math.max(1, Math.min(cols, scaled.length));
    const rows = Math.max(1, Math.ceil(scaled.length / c));
    execFileSync(
      "ffmpeg",
      [
        "-nostdin", "-v", "error", "-y",
        "-start_number", "0", "-i", join(work, "%04d.jpg"),
        "-frames:v", "1", "-vf", `tile=${c}x${rows}`, "-q:v", "3", outPath,
      ],
      { stdio: "inherit" },
    );
    const indexLines = entries.map((e, i) => `${i} ${e.id} ${e.time_s} ${e.frame ?? ""}`.trim());
    writeFileSync(`${outPath}.txt`, indexLines.join("\n") + "\n", "utf8");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  const req = readStdin();
  const manifestPath = resolve(req.manifest_path);
  const projDir = dirname(manifestPath);
  const source = JSON.parse(readFileSync(manifestPath, "utf8"));
  // grey-box pass: same film, plain boxes for pictures
  const manifest = req.grey_box ? greyBoxManifest(source, stageGreyBox()) : source;
  const format = req.format || manifest.format?.[0] || "16:9";
  // resolution: scale the composition. scale 2 on 1920x1080 → 3840x2160 (4K).
  // (Code/text stays crisp; generated b-roll is capped by its source res — set
  //  clip.omni_resolution to "1080p" for sharper 4K upscales.)
  const scale =
    req.scale || (/4k|2160/i.test(String(req.resolution || "")) ? 2 : 1);

  stage(projDir, manifest.music); // top-level music bed
  stage(projDir, manifest.audio_master_path); // music-first master audio
  for (const s of manifest.scenes ?? []) {
    stage(projDir, s._audio);
    stage(projDir, s.visual?.asset);
    stage(projDir, s.visual?.parallax?.bg);
    stage(projDir, s.visual?.parallax?.mid);
    stage(projDir, s.visual?.parallax?.fg);
    (s.visual?.parallax?.planes ?? []).forEach((p) => stage(projDir, p?.path));
    (s.visual?._parallax_planes ?? []).forEach((p) => stage(projDir, p?.path));
    stage(projDir, s.music);
    (s._sfx ?? []).forEach((p) => stage(projDir, p));
    (s.animations ?? []).flatMap(animationAssets).forEach((p) => stage(projDir, p));
  }

  // @remotion/* live in remotion/node_modules; this adapter sits outside it.
  const rrequire = createRequire(join(REMOTION, "package.json"));
  const bundlerMod = await import(
    pathToFileURL(rrequire.resolve("@remotion/bundler")).href
  );
  const rendererMod = await import(
    pathToFileURL(rrequire.resolve("@remotion/renderer")).href
  );
  const bundle = bundlerMod.bundle ?? bundlerMod.default?.bundle;
  const selectComposition =
    rendererMod.selectComposition ?? rendererMod.default?.selectComposition;
  const renderMedia =
    rendererMod.renderMedia ?? rendererMod.default?.renderMedia;
  const renderStill =
    rendererMod.renderStill ?? rendererMod.default?.renderStill;

  const serveUrl = await bundle({
    entryPoint: join(REMOTION, "src/index.ts"),
    publicDir: PUBLIC,
  });

  const inputProps = { manifest, format };
  // optional: render with an already-installed Chromium instead of downloading one
  const defaultMacChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browserExecutable =
    process.env.REMOTION_BROWSER_EXECUTABLE ||
    (existsSync(defaultMacChrome) ? defaultMacChrome : undefined);
  const composition = await selectComposition({
    serveUrl,
    id: "Video",
    inputProps,
    browserExecutable,
  });

  const duration_ms = Math.round(
    (composition.durationInFrames / composition.fps) * 1000,
  );
  const out = resolve(req.out_path);
  mkdirSync(dirname(out), { recursive: true });

  if (req.preview) {
    const samples = computePreviewSamples(manifest, {
      samples: req.preview_samples || 1,
      at: req.at || null,
    });
    const maxFrame = Math.max(0, composition.durationInFrames - 1);
    const work = mkdtempSync(join(tmpdir(), "vf-rem-prev-"));
    try {
      const files = [];
      for (let i = 0; i < samples.length; i++) {
        const sample = samples[i];
        const frame = Math.min(maxFrame, Math.max(0, sample.frame));
        const stillPath = join(work, `still-${String(i).padStart(4, "0")}.png`);
        await renderStill({
          serveUrl,
          composition,
          frame,
          output: stillPath,
          inputProps,
          browserExecutable,
          scale: 0.5,
        });
        files.push(stillPath);
      }
      tileFramesWithFfmpeg(files, samples, out, {
        cols: req.cols || 4,
        tileWidth: req.tile_width || 480,
      });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
    process.stdout.write(
      JSON.stringify({ preview_path: out, tiles: samples.length, duration_ms }) + "\n",
    );
    return;
  }

  await renderMedia({
    serveUrl,
    composition,
    codec: "h264",
    scale,
    outputLocation: out,
    inputProps,
    browserExecutable,
    ...(req.concurrency ? { concurrency: req.concurrency } : {}),
  });

  process.stdout.write(JSON.stringify({ video_path: out, duration_ms }) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    process.stderr.write(String(e?.stack || e) + "\n");
    process.exit(1);
  });
}
