#!/usr/bin/env node
// Thin CLI to render a manifest.json to MP4 (or a sampled preview contact sheet with --preview)
// using the selected compositor adapter (default: remotion).
// Usage: node scripts/render-manifest.mjs <manifest.json | project-dir> [--out out.mp4] [--format 16:9] [--concurrency N] [--preview] [--samples 1|2] [--cols 4] [--width 480] [--at t1,t2,...]
// --grey-box: half size, plain boxes instead of pictures, everything else real. Judge the rhythm on it first.
import { existsSync, statSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { muxOriginalAudio } from "./lib/mux-audio.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function shouldMuxOriginalAudio(manifest, argv = []) {
  if (argv.includes("--preview") || argv.includes("--no-mux-original-audio")) {
    return false;
  }
  if (argv.includes("--mux-original-audio")) {
    return Boolean(manifest?.audio_master_path || manifest?.music);
  }
  return manifest?.mode === "music" && Boolean(manifest?.audio_master_path);
}

export function buildRenderPayload(argv = process.argv.slice(2)) {
  const opt = (k, d = null) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
  const has = (k) => argv.includes(k);
  const target = argv.find((x, i) => !x.startsWith("--") && !(argv[i - 1] ?? "").startsWith("--"));

  if (!target) {
    throw new Error(
      "usage: node scripts/render-manifest.mjs <manifest.json | project-dir> [--out out.mp4] [--format 16:9] [--concurrency N] [--preview] [--samples 1|2] [--cols 4] [--width 480] [--at t1,t2,...] [--grey-box]",
    );
  }

  let manifestPath = resolve(target);
  if (existsSync(manifestPath) && statSync(manifestPath).isDirectory()) {
    manifestPath = join(manifestPath, "manifest.json");
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const format = opt("--format", manifest.format?.[0] || "16:9");
  const preview = has("--preview");
  const greyBox = has("--grey-box");
  if (greyBox && (manifest.compositor || "remotion") !== "remotion") {
    throw new Error("--grey-box works with the remotion compositor only");
  }
  const defaultOut = preview
    ? join(dirname(manifestPath), "output", greyBox ? "grey-box-contact.jpg" : "preview-contact.jpg")
    : join(dirname(manifestPath), "output", `${manifest.title || "video"}${greyBox ? "-grey-box" : ""}-${format.replace(":", "x")}.mp4`);
  const outPath = resolve(opt("--out", defaultOut));
  const concurrency = opt("--concurrency", null);
  const samples = opt("--samples", null);
  const cols = opt("--cols", null);
  const tileWidth = opt("--width", null);
  const atRaw = opt("--at", null);
  const at = atRaw
    ? atRaw
        .split(",")
        .map((v) => Number(v.trim()))
        .filter((n) => Number.isFinite(n) && n >= 0)
    : null;

  const compositorName = manifest.compositor || "remotion";
  const payload = {
    manifest_path: manifestPath,
    format,
    out_path: outPath,
    ...(concurrency ? { concurrency: Number(concurrency) } : {}),
    ...(greyBox ? { grey_box: true, scale: 0.5 } : {}),
    ...(preview
      ? {
          preview: true,
          preview_samples: samples ? Number(samples) : 1,
          cols: cols ? Number(cols) : 4,
          tile_width: tileWidth ? Number(tileWidth) : 480,
          ...(at?.length ? { at } : {}),
        }
      : {}),
  };
  return { ...payload, compositorName };
}

function main() {
  let parsed;
  try {
    parsed = buildRenderPayload(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(2);
  }

  const { compositorName, ...payload } = parsed;
  const reg = JSON.parse(readFileSync(join(ROOT, "providers/providers.json"), "utf8"));
  const adapterRel = reg.capabilities?.compositor?.adapters?.[compositorName]?.path;
  if (!adapterRel) {
    process.stderr.write(`Unknown compositor: ${compositorName}\n`);
    process.exit(2);
  }

  const out = execFileSync("node", [join(ROOT, adapterRel)], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
  });

  const manifest = JSON.parse(readFileSync(payload.manifest_path, "utf8"));
  if (shouldMuxOriginalAudio(manifest, process.argv.slice(2))) {
    const masterRel = manifest.audio_master_path || manifest.music;
    const masterAbs = resolve(dirname(payload.manifest_path), masterRel);
    let parsedOut;
    try {
      parsedOut = JSON.parse(out);
    } catch {
      parsedOut = { video_path: payload.out_path };
    }
    const videoPath = parsedOut.video_path || payload.out_path;
    const mux = muxOriginalAudio({
      videoPath,
      audioPath: masterAbs,
      outPath: videoPath,
    });
    parsedOut.audio_mux = mux;
    process.stdout.write(JSON.stringify(parsedOut) + "\n");
    return;
  }

  process.stdout.write(out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
