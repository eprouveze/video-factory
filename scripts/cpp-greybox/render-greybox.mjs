#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_PATH = join(HERE, "greybox_render.cpp");
const MAX_FRAMES = 3600;
const DURATION_TOLERANCE_S = 0.5;

export function parseColor(value, fallback = [120, 130, 145]) {
  if (!value) return fallback;
  if (Array.isArray(value) && value.length === 3) {
    return value.map((v) => Math.max(0, Math.min(255, Math.round(Number(v)))));
  }
  if (typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)) {
    return [
      parseInt(value.slice(1, 3), 16),
      parseInt(value.slice(3, 5), 16),
      parseInt(value.slice(5, 7), 16),
    ];
  }
  throw new Error(`Invalid color value: ${JSON.stringify(value)}`);
}

export function validateAndSerializeSpec(spec) {
  if (!spec || typeof spec !== "object") throw new Error("Spec must be a JSON object");
  const width = Number(spec.width ?? 640);
  const height = Number(spec.height ?? 360);
  const fps = Number(spec.fps ?? 24);
  if (!Number.isInteger(width) || width < 64 || width > 1920) {
    throw new Error(`width out of bounds (64..1920): ${width}`);
  }
  if (!Number.isInteger(height) || height < 64 || height > 1080) {
    throw new Error(`height out of bounds (64..1080): ${height}`);
  }
  if (!Number.isInteger(fps) || fps <= 0 || fps > 120) {
    throw new Error(`fps out of bounds (1..120): ${fps}`);
  }
  if (!Array.isArray(spec.shots) || spec.shots.length === 0) {
    throw new Error("Spec must define a non-empty shots array");
  }

  let cursor = 0;
  const serializedShots = [];
  for (let i = 0; i < spec.shots.length; i++) {
    const sh = spec.shots[i];
    const frames = Number(sh.frames);
    if (!Number.isInteger(frames) || frames <= 0) {
      throw new Error(`shots[${i}].frames must be a positive integer, got ${sh.frames}`);
    }
    const start = cursor;
    const end = cursor + frames;
    cursor = end;
    if (cursor > MAX_FRAMES) {
      throw new Error(
        `Total frames (${cursor}) exceeds hard limit (${MAX_FRAMES}); refusing silent clamping.`,
      );
    }
    const cf = sh.camera?.from ?? [0, 2.2, -5.5];
    const ct = sh.camera?.to ?? cf;
    const tf = sh.target?.from ?? [0, 1.1, 0];
    const tt = sh.target?.to ?? tf;
    const fov = Number(sh.fov ?? 48);
    const tint = parseColor(sh.tint, [0, 0, 0]);
    serializedShots.push(
      `SHOT ${start} ${end} ${cf.join(" ")} ${ct.join(" ")} ${tf.join(" ")} ${tt.join(" ")} ${fov} ${tint.join(" ")}`,
    );
  }

  const lines = [`CONFIG ${width} ${height} ${fps} ${cursor}`];
  const actor = spec.actor;
  if (actor === false) {
    lines.push("ACTOR 0 0 0 0 0");
  } else {
    const pos = actor?.pos ?? [0, 0, 0];
    const yaw = Number(actor?.yaw ?? 0);
    lines.push(`ACTOR 1 ${pos.join(" ")} ${yaw}`);
  }
  for (const box of spec.props ?? []) {
    const c = box.center ?? [0, 0.5, 0];
    const sz = box.size ?? [1, 1, 1];
    const col = parseColor(box.color, [120, 130, 145]);
    const yaw = Number(box.yaw ?? 0);
    lines.push(`BOX ${c.join(" ")} ${sz.join(" ")} ${col.join(" ")} ${yaw}`);
  }
  lines.push(...serializedShots);
  return { text: lines.join("\n") + "\n", width, height, fps, totalFrames: cursor };
}

export function compileRenderer({ outBin = join(HERE, ".build", "greybox_render"), compiler = "g++" } = {}) {
  mkdirSync(dirname(outBin), { recursive: true });
  execFileSync(compiler, ["-O3", "-std=c++17", SRC_PATH, "-o", outBin], { stdio: "pipe" });
  return outBin;
}

export function probeMp4(mp4Path) {
  const raw = execFileSync(
    "ffprobe",
    [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height,nb_frames,r_frame_rate,duration",
      "-of", "json",
      mp4Path,
    ],
    { encoding: "utf-8" },
  );
  const stream = JSON.parse(raw).streams?.[0];
  if (!stream) throw new Error(`ffprobe returned no video stream for ${mp4Path}`);
  return {
    width: Number(stream.width),
    height: Number(stream.height),
    nbFrames: Number(stream.nb_frames),
    durationS: Number(stream.duration),
    rFrameRate: stream.r_frame_rate,
  };
}

export async function renderGreybox({ spec, outPath, limbFree = false, binPath = null }) {
  const serialized = validateAndSerializeSpec(spec);
  const bin = binPath && existsSync(binPath) ? binPath : compileRenderer();
  const tmp = mkdtempSync(join(tmpdir(), "cpp-greybox-"));
  const sceneFile = join(tmp, "scene.txt");
  writeFileSync(sceneFile, serialized.text, "utf-8");
  mkdirSync(dirname(resolve(outPath)), { recursive: true });

  const t0 = performance.now();
  try {
    await new Promise((resolveDone, rejectDone) => {
      const args = ["--scene", sceneFile];
      if (limbFree) args.push("--limb-free");
      const cpp = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
      const ff = spawn(
        "ffmpeg",
        [
          "-y", "-loglevel", "error",
          "-f", "rawvideo",
          "-pix_fmt", "rgb24",
          "-s", `${serialized.width}x${serialized.height}`,
          "-r", String(serialized.fps),
          "-i", "pipe:0",
          "-c:v", "libx264",
          "-preset", "veryfast",
          "-pix_fmt", "yuv420p",
          resolve(outPath),
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
      );

      let cppErr = "";
      let ffErr = "";
      cpp.stderr.on("data", (d) => { cppErr += d.toString(); });
      ff.stderr.on("data", (d) => { ffErr += d.toString(); });
      cpp.stdout.pipe(ff.stdin);

      let cppCode = null;
      let ffCode = null;
      const check = () => {
        if (cppCode === null || ffCode === null) return;
        if (cppCode !== 0) rejectDone(new Error(`greybox_render exited ${cppCode}: ${cppErr.trim()}`));
        else if (ffCode !== 0) rejectDone(new Error(`ffmpeg exited ${ffCode}: ${ffErr.trim()}`));
        else resolveDone();
      };
      cpp.on("error", rejectDone);
      ff.on("error", rejectDone);
      cpp.on("close", (code) => { cppCode = code; check(); });
      ff.on("close", (code) => { ffCode = code; check(); });
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const wallS = (performance.now() - t0) / 1000;
  const stats = probeMp4(resolve(outPath));
  const expectedDurationS = serialized.totalFrames / serialized.fps;
  const deltaS = Math.abs(stats.durationS - expectedDurationS);
  if (deltaS > DURATION_TOLERANCE_S) {
    throw new Error(
      `Duration fidelity failed: actual=${stats.durationS.toFixed(3)}s expected=${expectedDurationS.toFixed(3)}s delta=${deltaS.toFixed(3)}s`,
    );
  }
  return {
    outPath: resolve(outPath),
    limbFree,
    totalFrames: serialized.totalFrames,
    fps: serialized.fps,
    width: serialized.width,
    height: serialized.height,
    wallSeconds: Number(wallS.toFixed(3)),
    durationS: stats.durationS,
    expectedDurationS,
    durationDeltaS: Number(deltaS.toFixed(4)),
    nbFrames: stats.nbFrames,
  };
}

function parseCli(argv) {
  const opts = { spec: null, out: null, limbFree: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--spec") opts.spec = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--limb-free") opts.limbFree = true;
    else throw new Error(`Unknown flag: ${a}`);
  }
  if (!opts.spec || !opts.out) {
    throw new Error("Usage: node scripts/cpp-greybox/render-greybox.mjs --spec <file.json> --out <file.mp4> [--limb-free]");
  }
  return opts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseCli(process.argv.slice(2));
  const spec = JSON.parse(readFileSync(resolve(opts.spec), "utf-8"));
  const result = await renderGreybox({ spec, outPath: opts.out, limbFree: opts.limbFree });
  console.log(JSON.stringify(result, null, 2));
}
