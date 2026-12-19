#!/usr/bin/env node
// Cut a raw talking-head recording by its audio WAVEFORM (not transcript timestamps), so every
// cut lands in a silence between words. Plans punch-ins and a teaser, then renders 9:16 and 16:9.
//
// usage:
//   node scripts/talking-head-cut.mjs plan   <input.mp4> --out plan.json [--target-s 45]
//   node scripts/talking-head-cut.mjs render <plan.json> --out-dir out/ [--bleep] [--overlay "text"]
//   node scripts/talking-head-cut.mjs verify <plan.json>
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RATE = 16000;
const FRAME_MS = 10;

export function decodePcm(file) {
  const buf = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"],
    { maxBuffer: 1 << 30 },
  );
  return new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
}

// RMS per 10 ms frame, in dBFS.
export function frameDb(samples, rate = RATE, frameMs = FRAME_MS) {
  const n = Math.round((rate * frameMs) / 1000);
  const out = [];
  for (let i = 0; i + n <= samples.length; i += n) {
    let s = 0;
    for (let j = i; j < i + n; j++) s += (samples[j] / 32768) ** 2;
    out.push(10 * Math.log10(s / n + 1e-12));
  }
  return out;
}

// Silence runs (ms) = consecutive frames below the threshold, at least minSilenceMs long.
export function findSilences(db, { thresholdDb = -38, minSilenceMs = 250, frameMs = FRAME_MS } = {}) {
  const runs = [];
  let start = null;
  const close = (end) => {
    if (start != null && (end - start) * frameMs >= minSilenceMs)
      runs.push({ start_ms: start * frameMs, end_ms: end * frameMs });
    start = null;
  };
  db.forEach((v, i) => (v < thresholdDb ? (start ??= i) : close(i)));
  close(db.length);
  return runs;
}

// Keep speech between silences; each cut sits at the MIDDLE of a silence, so it can never split a word.
export function planSegments(silences, totalMs, { targetS = 45, maxGapKeepMs = 350, minSegMs = 2000 } = {}) {
  const cuts = [0, ...silences.map((s) => Math.round((s.start_ms + s.end_ms) / 2)), totalMs];
  let segs = [];
  for (let i = 0; i < cuts.length - 1; i++) segs.push({ start_ms: cuts[i], end_ms: cuts[i + 1] });
  // merge tiny pieces forward so we do not jump-cut every breath
  const merged = [];
  for (const s of segs) {
    const last = merged[merged.length - 1];
    if (last && last.end_ms - last.start_ms < minSegMs) last.end_ms = s.end_ms;
    else merged.push({ ...s });
  }
  // trim long silences inside kept time: handled at render via silenceremove-free hard cuts only at cut points
  let acc = 0;
  const kept = [];
  for (const s of merged) {
    if (acc >= targetS * 1000) break;
    const room = targetS * 1000 - acc;
    if (s.end_ms - s.start_ms > room) {
      // shorten to the last silence midpoint inside the room, never mid-word
      const inside = silences
        .map((x) => Math.round((x.start_ms + x.end_ms) / 2))
        .filter((t) => t > s.start_ms + minSegMs && t <= s.start_ms + room);
      if (!inside.length) break;
      s.end_ms = inside[inside.length - 1];
    }
    kept.push(s);
    acc += s.end_ms - s.start_ms;
  }
  return kept;
}

export function addPunchIns(segments, { zoom = 1.15 } = {}) {
  return segments.map((s, i) => ({ ...s, punch_in: i % 2 === 1 ? zoom : 1.0 }));
}

// Every cut point (segment start/end except 0 and the end) must sit in a quiet frame.
export function verifyCuts(db, segments, { thresholdDb = -38, frameMs = FRAME_MS } = {}) {
  const bad = [];
  for (const s of segments) {
    for (const t of [s.start_ms, s.end_ms]) {
      const f = Math.min(db.length - 1, Math.floor(t / frameMs));
      if (t > 0 && f < db.length - 1 && db[f] >= thresholdDb) bad.push({ at_ms: t, db: db[f] });
    }
  }
  return { ok: bad.length === 0, bad };
}

export function plannedDurationS(segments) {
  return segments.reduce((a, s) => a + (s.end_ms - s.start_ms), 0) / 1000;
}

function probeS(file) {
  return Number(
    execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString(),
  );
}

export function buildFilter(segments, { w, h }, { overlay, bleep } = {}) {
  const parts = [];
  segments.forEach((s, i) => {
    const a = (s.start_ms / 1000).toFixed(3);
    const b = (s.end_ms / 1000).toFixed(3);
    const z = s.punch_in ?? 1;
    // cover-crop to the target frame, then punch-in by cropping tighter and scaling back up
    const cw = Math.round(w / z), ch = Math.round(h / z);
    parts.push(
      `[0:v]trim=${a}:${b},setpts=PTS-STARTPTS,scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${cw}:${ch},scale=${w}:${h},setsar=1[v${i}]`,
      `[0:a]atrim=${a}:${b},asetpts=PTS-STARTPTS[a${i}]`,
    );
  });
  const ins = segments.map((_, i) => `[v${i}][a${i}]`).join("");
  let vout = "vc";
  parts.push(`${ins}concat=n=${segments.length}:v=1:a=1[vc][ac]`);
  if (overlay) {
    const t = overlay.replace(/[\\':]/g, "");
    parts.push(`[vc]drawtext=text='${t}':fontcolor=white:fontsize=${Math.round(h / 22)}:x=(w-text_w)/2:y=h*0.12:box=1:boxcolor=black@0.5:boxborderw=12:enable='lt(t,3)'[vo]`);
    vout = "vo";
  }
  let aout = "ac";
  if (bleep) {
    parts.push(`[ac]volume=enable='between(t,0.5,0.9)':volume=0[am]`, `sine=f=1000:d=0.4,adelay=500|500,volume=0.3[bp]`, `[am][bp]amix=inputs=2:duration=first:normalize=0[ao]`);
    aout = "ao";
  }
  return { filter: parts.join(";"), vout, aout };
}

function render(plan, outDir, opts) {
  mkdirSync(outDir, { recursive: true });
  const outs = {};
  for (const [name, dim] of Object.entries({ "9x16": { w: 1080, h: 1920 }, "16x9": { w: 1920, h: 1080 } })) {
    const { filter, vout, aout } = buildFilter(plan.segments, dim, opts);
    const out = join(outDir, `talking-head-${name}.mp4`);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", plan.input, "-filter_complex", filter, "-map", `[${vout}]`, "-map", `[${aout}]`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", out]);
    outs[name] = { path: out, duration_s: probeS(out) };
  }
  return outs;
}

function arg(argv, k, d) {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, file, ...rest] = process.argv.slice(2);
  if (cmd === "plan") {
    const pcm = decodePcm(file);
    const db = frameDb(pcm);
    const total = db.length * FRAME_MS;
    const segs = addPunchIns(planSegments(findSilences(db), total, { targetS: Number(arg(rest, "--target-s", 45)) }));
    const plan = { input: resolve(file), segments: segs, planned_s: plannedDurationS(segs), verify: verifyCuts(db, segs) };
    writeFileSync(arg(rest, "--out", "plan.json"), JSON.stringify(plan, null, 2));
    console.log(JSON.stringify({ planned_s: plan.planned_s, segments: segs.length, cuts_ok: plan.verify.ok }));
  } else if (cmd === "verify") {
    const plan = JSON.parse(readFileSync(file, "utf8"));
    const v = verifyCuts(frameDb(decodePcm(plan.input)), plan.segments);
    console.log(JSON.stringify(v));
    process.exit(v.ok ? 0 : 1);
  } else if (cmd === "render") {
    const plan = JSON.parse(readFileSync(file, "utf8"));
    console.log(JSON.stringify(render(plan, arg(rest, "--out-dir", "out"), { bleep: rest.includes("--bleep"), overlay: arg(rest, "--overlay") }), null, 2));
  } else {
    console.error("usage: talking-head-cut.mjs plan|verify|render <file> ...");
    process.exit(2);
  }
}
