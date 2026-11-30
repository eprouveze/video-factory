// Tests for W4: zero-key local voice (Kokoro TTS + Parakeet STT + dead-air trim + runAdapter dispatch).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { estimateCost } from "../scripts/lib/manifest-lib.mjs";

const ROOT = resolve(import.meta.dirname, "..");

test("providers.json registers kokoro TTS and parakeet STT as core tier with $0 estimated cost", () => {
  const reg = JSON.parse(readFileSync(join(ROOT, "providers/providers.json"), "utf8"));
  assert.equal(reg.capabilities.tts.adapters.kokoro?.tier, "core");
  assert.equal(reg.capabilities.stt.adapters.parakeet?.tier, "core");

  const manifest = {
    version: "1",
    title: "zero-key-voice",
    format: ["16:9"],
    music: "audio/bed.mp3",
    scenes: [
      {
        id: "s1",
        tts_script: "Zero key narration.",
        duration_estimate_s: 4,
        provider_assignments: { tts: "kokoro" },
        visual: { source: "code", component: "TitleCard" },
      },
    ],
  };
  const est = estimateCost(manifest, reg);
  assert.equal(est.calls.length, 0);
  assert.equal(est.est_usd, 0);
});

test("kokoro.mjs splits long narration (>510 phoneme guard), trims dead air, and fails cleanly without venv", async () => {
  const mod = await import("../providers/tts/kokoro.mjs");
  assert.equal(typeof mod.splitLongText, "function");
  assert.equal(typeof mod.trimDeadAir, "function");

  // Realistic ~800-char narration splits cleanly into <=420-char chunks at sentence/clause bounds
  const longText = Array.from({ length: 12 }, (_, i) => `Sentence number ${i + 1} explains one concrete piece of the system.`).join(" ");
  const chunks = mod.splitLongText(longText, 420);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.length <= 420));
  assert.equal(chunks.join(" "), longText);

  // Dead-air trim on synthetic 1.5s silence + 0.8s 440Hz tone + 1.5s silence -> ~1.1-1.4s
  const dir = mkdtempSync(join(tmpdir(), "vf-w4-trim-"));
  try {
    const rawWav = join(dir, "raw.wav");
    const trimmedOut = join(dir, "trimmed.mp3");
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=1.5",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=0.8",
      "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono:d=1.5",
      "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1",
      rawWav,
    ]);
    const durMs = mod.trimDeadAir(rawWav, trimmedOut, { padStartMs: 80, padEndMs: 260 });
    assert.ok(existsSync(trimmedOut));
    assert.ok(durMs >= 900 && durMs <= 1600, `expected trimmed duration ~1140ms, got ${durMs}ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Missing venv must exit non-zero with setup-local-voice.sh hint
  const res = spawnSync("node", [join(ROOT, "providers/tts/kokoro.mjs")], {
    input: JSON.stringify({ text: "Hello", out_path: join(tmpdir(), "never-written.mp3") }),
    env: { ...process.env, VIDEO_FACTORY_VOICE_VENV: join(tmpdir(), "nonexistent-vf-venv") },
    encoding: "utf8",
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /setup-local-voice\.sh/);

  // Whitespace-only text must fail cleanly with exit 2
  const wsRes = spawnSync("node", [join(ROOT, "providers/tts/kokoro.mjs")], {
    input: JSON.stringify({ text: "   \n ", out_path: join(tmpdir(), "never-written.mp3") }),
    encoding: "utf8",
  });
  assert.equal(wsRes.status, 2);
});

test("parakeet.mjs normalizes word timings to both CONTRACTS word_timings and Scribe words formats", async () => {
  const mod = await import("../providers/stt/parakeet.mjs");
  assert.equal(typeof mod.normalizeParakeetOutput, "function");
  const norm = mod.normalizeParakeetOutput(
    [
      { text: " Hello ", start: 0.1234, end: 0.4567 },
      { text: " ", start: 0.5, end: 0.6 },
      { text: "world", start: 0.61, end: 0.99 },
    ],
    1.1,
  );
  assert.equal(norm.text, "Hello world");
  assert.equal(norm.duration, 1.1);
  assert.deepEqual(norm.words, [
    { word: "Hello", start: 0.123, end: 0.457 },
    { word: "world", start: 0.61, end: 0.99 },
  ]);
  assert.deepEqual(norm.word_timings, [
    { word: "Hello", start_ms: 123, end_ms: 457 },
    { word: "world", start_ms: 610, end_ms: 990 },
  ]);
});

test("run-adapter.mjs dispatches .mjs/.sh/.py uniformly and resolves TTS fallback chain", async () => {
  const mod = await import("../scripts/lib/run-adapter.mjs");
  assert.equal(typeof mod.runAdapter, "function");
  assert.equal(typeof mod.resolveTtsFallbackChain, "function");

  const reg = JSON.parse(readFileSync(join(ROOT, "providers/providers.json"), "utf8"));
  assert.deepEqual(
    mod.resolveTtsFallbackChain(reg, { primary: "elevenlabs", hasKokoroVenv: true }),
    ["kokoro", "say"],
  );
  assert.deepEqual(
    mod.resolveTtsFallbackChain(reg, { primary: "elevenlabs", hasKokoroVenv: false }),
    ["say"],
  );
  assert.deepEqual(
    mod.resolveTtsFallbackChain(reg, { primary: "kokoro", hasKokoroVenv: true }),
    ["say"],
  );

  // Test .sh and .mjs dispatch on throwaway executable adapters
  const dir = mkdtempSync(join(tmpdir(), "vf-w4-adp-"));
  try {
    const shPath = join(dir, "echo.sh");
    writeFileSync(shPath, "#!/usr/bin/env bash\ncat\n", { mode: 0o755 });
    const shRes = mod.runAdapter(shPath, { ok: "sh" });
    assert.equal(shRes.ok, "sh");

    const mjsPath = join(dir, "echo.mjs");
    writeFileSync(mjsPath, "import { readFileSync } from 'node:fs'; process.stdout.write(readFileSync(0, 'utf8'));\n");
    const mjsRes = mod.runAdapter(mjsPath, { ok: "mjs" });
    assert.equal(mjsRes.ok, "mjs");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
