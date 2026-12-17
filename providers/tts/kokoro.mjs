#!/usr/bin/env node
// Zero-key local TTS adapter — Kokoro-82M (+ optional Parakeet word alignment).
// Contract: stdin {text, voice?, speed?, out_path} -> stdout {audio_path, duration_ms, word_timings}
// Adapted from petergyang/video-explainer scripts/narrate.py (MIT License, Copyright (c) 2026 Peter Yang).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER_PY = join(HERE, "kokoro_worker.py");
const PARAKEET_MJS = resolve(HERE, "../stt/parakeet.mjs");

export function getVoiceVenvPython() {
  const venvDir = process.env.VIDEO_FACTORY_VOICE_VENV || join(homedir(), ".cache", "video-factory", "voice-venv");
  return join(venvDir, "bin", "python");
}

export function splitLongText(text, maxChars = 420) {
  const clean = String(text || "").trim().replace(/\s+/g, " ");
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const chunks = [];
  let rest = clean;
  while (rest.length > maxChars) {
    const slice = rest.slice(0, maxChars + 1);
    let cut = Math.max(
      slice.lastIndexOf(". "),
      slice.lastIndexOf("! "),
      slice.lastIndexOf("? "),
      slice.lastIndexOf("; "),
      slice.lastIndexOf(", "),
    );
    if (cut < Math.floor(maxChars * 0.4)) {
      cut = slice.lastIndexOf(" ");
    } else {
      cut += 1; // keep punctuation on left chunk
    }
    if (cut <= 0) cut = maxChars;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function probeDurationMs(audioPath) {
  const raw = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nk=1:nw=1", audioPath],
    { encoding: "utf8" },
  );
  return Math.round((parseFloat(raw.trim()) || 0) * 1000);
}

export function trimDeadAir(inPath, outPath, { padStartMs = 80, padEndMs = 260 } = {}) {
  mkdirSync(dirname(resolve(outPath)), { recursive: true });
  const filter = [
    "silenceremove=start_periods=1:start_duration=0.02:start_threshold=-40dB",
    "areverse",
    "silenceremove=start_periods=1:start_duration=0.02:start_threshold=-40dB",
    "areverse",
    `adelay=${padStartMs}|${padStartMs}`,
    `apad=pad_dur=${padEndMs}ms`,
    "aresample=24000",
    "aformat=sample_fmts=s16p",
  ].join(",");
  execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-y",
    "-i", inPath,
    "-af", filter,
    outPath,
  ]);
  return probeDurationMs(outPath);
}

function main() {
  const req = JSON.parse(readFileSync(0, "utf8"));
  if (!String(req.text || "").trim() || !req.out_path) {
    process.stderr.write("kokoro: request requires non-empty {text, out_path}\n");
    process.exit(2);
  }
  const outPath = resolve(req.out_path);
  const voice = req.voice || "af_heart";
  const speed = Number(req.speed || 1.0);

  if (existsSync(outPath)) {
    let dur = 0;
    try { dur = probeDurationMs(outPath); } catch {}
    if (dur > 0) {
      let word_timings = [];
      if (existsSync(PARAKEET_MJS)) {
        const stt = spawnSync("node", [PARAKEET_MJS], { input: JSON.stringify({ audio_path: outPath }), encoding: "utf8" });
        if (stt.status === 0) {
          try { word_timings = JSON.parse(stt.stdout).word_timings || []; } catch {}
        }
      }
      process.stdout.write(JSON.stringify({ audio_path: outPath, duration_ms: dur, word_timings }) + "\n");
      return;
    }
  }

  const venvPy = getVoiceVenvPython();
  if (!existsSync(venvPy)) {
    process.stderr.write(
      `kokoro: local voice venv not found (${venvPy}). Run bash scripts/setup-local-voice.sh first.\n`,
    );
    process.exit(1);
  }

  const chunks = splitLongText(req.text, 420);
  const work = mkdtempSync(join(tmpdir(), "vf-kokoro-"));
  try {
    const chunkWavs = [];
    for (let i = 0; i < chunks.length; i++) {
      const txtFile = join(work, `c${i}.txt`);
      const wavFile = join(work, `c${i}.wav`);
      writeFileSync(txtFile, chunks[i], "utf8");
      const r = spawnSync(venvPy, [WORKER_PY, "--text-file", txtFile, "--voice", voice, "--speed", String(speed), "--out", wavFile], {
        encoding: "utf8",
      });
      if (r.status !== 0) {
        process.stderr.write(`kokoro worker failed: ${r.stderr || r.stdout}\n`);
        process.exit(1);
      }
      chunkWavs.push(wavFile);
    }

    let rawCombined = chunkWavs[0];
    if (chunkWavs.length > 1) {
      rawCombined = join(work, "combined.wav");
      const listFile = join(work, "concat.txt");
      writeFileSync(listFile, chunkWavs.map((w) => `file '${w.replace(/'/g, "'\\''")}'`).join("\n"), "utf8");
      execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", rawCombined]);
    }

    const duration_ms = trimDeadAir(rawCombined, outPath, { padStartMs: 80, padEndMs: 260 });
    let word_timings = [];
    if (existsSync(PARAKEET_MJS)) {
      const stt = spawnSync("node", [PARAKEET_MJS], { input: JSON.stringify({ audio_path: outPath }), encoding: "utf8" });
      if (stt.status === 0) {
        try { word_timings = JSON.parse(stt.stdout).word_timings || []; } catch {}
      }
    }
    process.stdout.write(JSON.stringify({ audio_path: outPath, duration_ms, word_timings }) + "\n");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
