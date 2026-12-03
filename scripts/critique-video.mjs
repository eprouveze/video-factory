#!/usr/bin/env node
// Whole-video critic: Gemini (via the `agy` CLI, flat Google AI Ultra subscription) watches AND
// listens to the full render and returns timestamped, actionable critique an editing agent can apply.
// Transport rule: agy ONLY. Never a metered Gemini API key / generativelanguage.googleapis.com.
// Complements (does not replace) scripts/review-video.mjs, which keeps the deterministic
// duration-fidelity and freeze checks.
//
// Usage: node scripts/critique-video.mjs <video> [--brief <file-or-text>] [--manifest <manifest.json>]
//          [--out <dir>] [--model gemini-4-neon-medium] [--max-mb 60] [--proxy | --no-proxy]
//          [--timeout 900] [--dry-run]
// Output: <out>/critique.json  {schema, video, duration_s, model, summary, issues:[{start_s,end_s,
//          severity,category,issue,suggested_fix}], counts, high_remaining}
// Exit: 0 ok, 2 critique has `high` issues (so a loop can branch on it), 1 error.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, copyFileSync, rmSync, renameSync } from "node:fs";
import { resolve, join, basename, extname } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const SEVERITIES = ["high", "medium", "low"];
export const CATEGORIES = [
  "av_sync", "pacing", "cut", "visual_glitch", "text_overlay", "audio_level",
  "audio_quality", "story", "hook", "ending", "continuity", "other",
];
const DEFAULT_MODEL = "gemini-4-neon-medium";
const DEFAULT_MAX_MB = 60;

export function buildPrompt({ file, durationS, brief }) {
  return `You are a ruthless but constructive film editor reviewing a finished video render.
WATCH and LISTEN to the attached video file "${file}" (duration about ${durationS.toFixed(1)} s) in this directory.
Use the file directly with your own video and audio understanding. Do NOT use shell tools, ffprobe, ffmpeg, or scripts, and do not read any other file. Everything you report must come from what you saw and heard.

${brief ? `INTENT / BRIEF from the producer (judge the video against this):\n"""\n${brief}\n"""\n` : "No brief was supplied; infer the intent from the video itself."}
Review against this rubric:
1. av_sync: picture vs music/lyrics/voice. Actions, mouth movement, cuts and on-screen text landing early or late against the beat, lyric or narration. Say whether too early or too late and roughly by how much.
2. pacing: dead beats, holds that drag, rushed moments, awkward pauses between actions.
3. cut: jarring cuts, flash frames, flicker at transitions, a transition that starts at the wrong moment, continuity breaks between clips (a clip's first frame should match the previous clip's last frame).
4. visual_glitch: artifacts, objects that multiply or morph, distorted faces, colour bleed, text colliding with other elements, anything overlapping that should not.
5. text_overlay: on-screen text that is unreadable, too low, too short-lived, in the caption-safe zone (bottom centre), inconsistent across appearances, or says something unclear.
6. audio_level / audio_quality: loudness jumps, music drowning speech, clicks and pops, abrupt audio starts or ends, sound that does not match the picture.
7. story: is the narrative clear, are beats missing or repeated, is anything confusing.
8. hook: do the first 3 seconds work (muted too)? 9. ending: does it land, or trail off / cut abruptly?
10. continuity: character or prop appearance changing between shots.

Rules:
- Every issue needs a timestamp window in SECONDS from the start of the video (start_s, end_s; end_s >= start_s, both within 0..${durationS.toFixed(1)}). Be as precise as you can (to about 0.5 s).
- Each issue must be ACTIONABLE by an editing agent: suggested_fix is a concrete edit (trim clip X by 0.4 s, move the text layer up, delay the overlay 0.3 s, lower music 4 dB under the vocal, replace the clip), not a vague wish.
- severity: high = a viewer would notice and it hurts the video (sync break, glitch, unreadable key text, audio clash); medium = noticeable polish problem; low = nitpick. Do not inflate. If nothing is wrong, say so with an empty list.
- Do not invent problems you cannot see or hear. Prefer fewer, accurate issues over many guesses.
- category must be one of: ${CATEGORIES.join(", ")}.

Reply with ONLY one JSON object, no markdown fences, no commentary, exactly this shape:
{"summary":"2-4 sentences: overall verdict, biggest problem, what works","issues":[{"start_s":0.0,"end_s":0.0,"severity":"high|medium|low","category":"...","issue":"what is wrong, specific","suggested_fix":"the concrete edit"}]}`;
}

/** Pull the first balanced JSON object out of free text (handles code fences and chatter). */
export function extractJson(text) {
  const t = String(text ?? "").replace(/```(?:json)?/gi, "");
  const start = t.indexOf("{");
  if (start < 0) throw new Error("no JSON object in model output");
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(t.slice(start, i + 1));
  }
  throw new Error("unterminated JSON object in model output");
}

/** Validate and normalise. Throws on structural failure; returns {issues, summary, warnings}. */
export function validateCritique(obj, durationS) {
  if (!obj || typeof obj !== "object") throw new Error("critique is not an object");
  if (typeof obj.summary !== "string" || !obj.summary.trim()) throw new Error("missing summary");
  if (!Array.isArray(obj.issues)) throw new Error("issues is not an array");
  const warnings = [];
  const issues = obj.issues.map((it, i) => {
    const where = `issues[${i}]`;
    const start = Number(it.start_s), end = Number(it.end_s);
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error(`${where}: start_s/end_s must be numbers`);
    const severity = String(it.severity ?? "").toLowerCase();
    if (!SEVERITIES.includes(severity)) throw new Error(`${where}: bad severity "${it.severity}"`);
    for (const k of ["issue", "suggested_fix"]) {
      if (typeof it[k] !== "string" || !it[k].trim()) throw new Error(`${where}: missing ${k}`);
    }
    let category = String(it.category ?? "other").toLowerCase().replace(/[\s/-]+/g, "_");
    if (!CATEGORIES.includes(category)) {
      warnings.push(`${where}: unknown category "${it.category}" mapped to other`);
      category = "other";
    }
    let s = start, e = Math.max(start, end);
    if (durationS && (s > durationS + 1)) throw new Error(`${where}: start_s ${s} beyond duration ${durationS}`);
    if (durationS && e > durationS) { warnings.push(`${where}: end_s clamped to duration`); e = durationS; }
    return { start_s: +s.toFixed(2), end_s: +e.toFixed(2), severity, category, issue: it.issue.trim(), suggested_fix: it.suggested_fix.trim() };
  });
  issues.sort((a, b) => a.start_s - b.start_s);
  return { summary: obj.summary.trim(), issues, warnings };
}

function probe(video) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", video], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffprobe failed: ${r.stderr}`);
  const j = JSON.parse(r.stdout);
  const v = (j.streams || []).find((s) => s.codec_type === "video");
  const hasAudio = (j.streams || []).some((s) => s.codec_type === "audio");
  return { durationS: Number(j.format.duration), width: v?.width, height: v?.height, hasAudio };
}

function makeProxy(src, dst) {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-i", src, "-vf", "scale=-2:720", "-r", "24", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", dst], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`proxy encode failed: ${r.stderr}`);
}

function agyBin() {
  if (process.env.AGY_BIN) return process.env.AGY_BIN;
  const home = join(process.env.HOME || "", ".local", "bin", "agy");
  return existsSync(home) ? home : "agy"; // non-interactive shells (nohup, cron) have a short PATH
}

function runAgy({ cwd, model, prompt, timeoutS }) {
  const r = spawnSync(agyBin(), ["--model", model, "-p", prompt], { cwd, encoding: "utf8", timeout: timeoutS * 1000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`agy failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`agy exit ${r.status}: ${(r.stderr || r.stdout || "").slice(0, 500)}`);
  return r.stdout;
}

function parseArgs(argv) {
  const a = { _: [], model: DEFAULT_MODEL, maxMb: DEFAULT_MAX_MB, proxy: "auto", timeout: 900 };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === "--brief") a.brief = argv[++i];
    else if (x === "--manifest") a.manifest = argv[++i];
    else if (x === "--out") a.out = argv[++i];
    else if (x === "--model") a.model = argv[++i];
    else if (x === "--max-mb") a.maxMb = Number(argv[++i]);
    else if (x === "--timeout") a.timeout = Number(argv[++i]);
    else if (x === "--proxy") a.proxy = "yes";
    else if (x === "--no-proxy") a.proxy = "no";
    else if (x === "--dry-run") a.dry = true;
    else a._.push(x);
  }
  return a;
}

function loadBrief(a) {
  const parts = [];
  if (a.brief) parts.push(existsSync(a.brief) ? readFileSync(a.brief, "utf8") : a.brief);
  if (a.manifest && existsSync(a.manifest)) {
    const m = JSON.parse(readFileSync(a.manifest, "utf8"));
    const scenes = (m.scenes || m.shots || []).slice(0, 80).map((s, i) => `${i + 1}. ${s.id ?? ""} ${s.title ?? s.narration ?? s.text ?? s.lyric ?? ""}`.trim());
    parts.push(`Manifest${m.title ? ` "${m.title}"` : ""}${scenes.length ? ", planned scenes:\n" + scenes.join("\n") : ""}`);
  }
  return parts.join("\n\n").slice(0, 8000);
}

export async function main(argv) {
  const a = parseArgs(argv);
  const video = a._[0] && resolve(a._[0]);
  if (!video || !existsSync(video)) { console.error("usage: critique-video.mjs <video> [--brief ..] [--manifest ..] [--out dir]"); return 1; }
  const out = resolve(a.out || join(process.cwd(), "critique-" + basename(video, extname(video))));
  mkdirSync(out, { recursive: true });
  const info = probe(video);
  if (!info.hasAudio) console.error("warning: video has no audio stream; audio rubric items will be empty");
  const sizeMb = statSync(video).size / 1048576;
  const needProxy = a.proxy === "yes" || (a.proxy === "auto" && (sizeMb > a.maxMb || (info.height || 0) > 720));
  // agy runs in an isolated scratch dir holding only the file to watch, so the model cannot wander the repo.
  const work = join(out, "_agy");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const name = "video.mp4";
  if (needProxy) {
    const cached = join(out, "proxy-720p.mp4"); // kept so a retry or re-run does not re-encode
    if (!existsSync(cached)) { console.error(`proxy: ${sizeMb.toFixed(0)} MB ${info.width}x${info.height} -> 720p`); makeProxy(video, cached + ".part.mp4"); renameSync(cached + ".part.mp4", cached); }
    copyFileSync(cached, join(work, name));
  } else copyFileSync(video, join(work, name));
  const brief = loadBrief(a);
  const prompt = buildPrompt({ file: name, durationS: info.durationS, brief });
  if (a.dry) { console.log(prompt); return 0; }

  let validated, raw = "", lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const p = attempt === 1 ? prompt : `${prompt}\n\nYour previous reply could not be used (${lastErr}). Reply again with ONLY the JSON object, nothing else.`;
    raw = runAgy({ cwd: work, model: a.model, prompt: p, timeoutS: a.timeout });
    writeFileSync(join(out, `critique.raw.${attempt}.txt`), raw);
    try { validated = validateCritique(extractJson(raw), info.durationS); break; }
    catch (e) { lastErr = e.message; console.error(`attempt ${attempt}: ${lastErr}`); }
  }
  if (!validated) { console.error("critique failed after retry; raw output saved in", out); return 1; }
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, validated.issues.filter((x) => x.severity === s).length]));
  const result = {
    schema: "video-factory/critique@1",
    video, analysed: needProxy ? "720p proxy" : "original", duration_s: +info.durationS.toFixed(2),
    model: a.model, created_at: new Date().toISOString(),
    summary: validated.summary, issues: validated.issues, counts, high_remaining: counts.high,
    warnings: validated.warnings,
  };
  writeFileSync(join(out, "critique.json"), JSON.stringify(result, null, 2) + "\n");
  rmSync(work, { recursive: true, force: true });
  console.log(`critique.json: ${validated.issues.length} issues (high ${counts.high}, medium ${counts.medium}, low ${counts.low}) -> ${join(out, "critique.json")}`);
  return counts.high > 0 ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
}
