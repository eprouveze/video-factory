#!/usr/bin/env node
// Zero-key local STT adapter — Parakeet word-level timestamps via HyperFrames CLI.
// Contract: stdin {audio_path, out_path?} -> stdout {text, words:[{word,start,end}], word_timings:[{word,start_ms,end_ms}], duration}
// Adapted from petergyang/video-explainer scripts/narrate.py (MIT License, Copyright (c) 2026 Peter Yang).

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function normalizeParakeetOutput(rawWords = [], duration = 0) {
  const words = [];
  const word_timings = [];
  for (const w of rawWords) {
    const tok = String(w.text ?? w.word ?? "").trim();
    if (!tok) continue;
    const start = +Number(w.start ?? 0).toFixed(3);
    const end = +Math.max(start + 0.04, Number(w.end ?? start + 0.04)).toFixed(3);
    words.push({ word: tok, start, end });
    word_timings.push({
      word: tok,
      start_ms: Math.round(start * 1000),
      end_ms: Math.round(end * 1000),
    });
  }
  const dur = duration || (words.length ? words[words.length - 1].end : 0);
  return {
    text: words.map((w) => w.word).join(" "),
    words,
    word_timings,
    duration: +Number(dur).toFixed(3),
  };
}

function main() {
  const req = JSON.parse(readFileSync(0, "utf8"));
  if (!req.audio_path) {
    process.stderr.write("parakeet: request requires {audio_path}\n");
    process.exit(2);
  }
  const audioPath = resolve(req.audio_path);
  if (!existsSync(audioPath)) {
    process.stderr.write(`parakeet: audio not found: ${audioPath}\n`);
    process.exit(2);
  }

  const tmp = mkdtempSync(join(tmpdir(), "vf-parakeet-"));
  try {
    const r = spawnSync(
      "npx",
      ["-y", "hyperframes@0.9.79", "transcribe", audioPath, "--engine", "parakeet", "--json", "-d", tmp],
      { encoding: "utf8" },
    );
    if (r.status !== 0) {
      process.stderr.write(`parakeet: alignment failed (run bash scripts/setup-local-voice.sh): ${r.stderr || r.stdout}\n`);
      process.exit(1);
    }
    const info = JSON.parse(r.stdout.trim().split("\n").pop());
    const rawWords = JSON.parse(readFileSync(info.transcriptPath, "utf8"));
    const out = normalizeParakeetOutput(rawWords, info.duration || 0);
    if (req.out_path) {
      writeFileSync(resolve(req.out_path), JSON.stringify(out, null, 2), "utf8");
    }
    process.stdout.write(JSON.stringify(out) + "\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
