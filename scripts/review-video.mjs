#!/usr/bin/env node
// Automated post-render video review & quality gate.
// Inspired by DIY Smart Code best practices and MIT petergyang/video-explainer qa.py:
// - Extracts an 18-frame contact sheet across the timeline
// - Evaluates Hook (first 3s), Readability, Motion Continuity, Upper-Canvas Liveliness, and Variety
// - Detects static freezes (>2.5s) via ffmpeg freezedetect
// - Finds shots of 1 or 2 frames left behind at a join (stray_frame_check.py)
// - Verifies semantic duration fidelity against manifest (|video - audio| <= 0.5s)
// - Frame 0 = thumbnail: fails a flat-colour or near-black first frame, saves frame0.png
// - Enforces the 8.0/10 quality gate before declaring ship-ready
// Usage: node scripts/review-video.mjs <video-path> [--manifest <manifest-path>] [--json] [--strict]

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname, join, basename } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cutFrames, sceneFrameRange } from "./lib/anchors.mjs";
import { checkClipLipSync } from "./lib/lipsync-gate.mjs";
import { checkReadingTimeAndSafeZone, VERTICAL_SAFE_ZONE } from "./lib/reading-safezone.mjs";

const MOTION_FPS = 2.0;
const MOTION_W = 80;
const MOTION_H = 45;
const MOTION_UPPER_ROWS = 36; // y = 0..35 (upper 80% canvas; excludes bottom 20% caption band)
const MOTION_DIFF_THRESH = 0.25; // mean grayscale diff (0..255) per 0.5s interval
const MOTION_MAX_FROZEN_INTERVALS = 8; // 8 * 0.5s = 4.0s frozen stretch limit
const MOTION_MIN_ACTIVE_RATIO = 0.65;
const MOTION_MIN_RATIO_DURATION = 8.0;

/**
 * Evaluate upper-canvas motion liveliness from per-0.5s grayscale frame diffs.
 * Adapted from petergyang/video-explainer qa.py (MIT License, Copyright (c) 2026 Peter Yang).
 */
export function evaluateMotionLiveliness(diffs, durationS) {
  const total = diffs.length;
  if (total === 0) {
    return {
      passed: true,
      active_ratio: 1,
      max_frozen_s: 0,
      mean_diff: 0,
      detail: `short clip (${Number(durationS || 0).toFixed(2)}s, <2 sampled frames)`,
    };
  }
  let active = 0;
  let sum = 0;
  let maxFrozenRun = 0;
  let curRun = 0;
  for (const d of diffs) {
    sum += d;
    if (d >= MOTION_DIFF_THRESH) {
      active++;
      curRun = 0;
    } else {
      curRun++;
      if (curRun > maxFrozenRun) maxFrozenRun = curRun;
    }
  }
  const activeRatio = active / total;
  const meanDiff = sum / total;
  const maxFrozenS = maxFrozenRun / MOTION_FPS;
  const noFrozenStretch = maxFrozenRun < MOTION_MAX_FROZEN_INTERVALS;
  const enforceRatio = durationS >= MOTION_MIN_RATIO_DURATION;
  const ratioOk = enforceRatio ? activeRatio >= MOTION_MIN_ACTIVE_RATIO : true;
  const passed = noFrozenStretch && ratioOk;
  const reasons = [];
  if (!noFrozenStretch) reasons.push(`frozen stretch ${maxFrozenS.toFixed(1)}s >= 4.0s`);
  if (!ratioOk) reasons.push(`active ratio ${(activeRatio * 100).toFixed(0)}% < 65% (${active}/${total})`);
  return {
    passed,
    active_ratio: +activeRatio.toFixed(4),
    max_frozen_s: +maxFrozenS.toFixed(2),
    mean_diff: +meanDiff.toFixed(3),
    detail: passed
      ? `active=${(activeRatio * 100).toFixed(0)}%, max_frozen=${maxFrozenS.toFixed(1)}s, mean_diff=${meanDiff.toFixed(2)}`
      : `${reasons.join("; ")} [mean_diff=${meanDiff.toFixed(2)}]`,
  };
}

/**
 * Sample 2fps 80x45 grayscale frames via ffmpeg and measure upper-80% visual diff.
 */
export function checkMotionLiveliness(videoPath, durationS) {
  const res = spawnSync(
    "ffmpeg",
    [
      "-v", "error",
      "-i", videoPath,
      "-vf", `fps=${MOTION_FPS},scale=${MOTION_W}:${MOTION_H}`,
      "-an", "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  if (res.error || res.status !== 0 || !res.stdout?.length) {
    const reason = res.error
      ? res.error.message
      : res.stderr?.toString("utf8").trim() || `ffmpeg exited ${res.status} with empty output`;
    return {
      passed: false,
      error: true,
      active_ratio: null,
      max_frozen_s: null,
      mean_diff: null,
      detail: `motion extraction failed: ${reason}`,
    };
  }
  const frameBytes = MOTION_W * MOTION_H;
  const upperBytes = MOTION_W * MOTION_UPPER_ROWS;
  const nFrames = Math.floor(res.stdout.length / frameBytes);
  if (nFrames < 2) return evaluateMotionLiveliness([], durationS);

  const diffs = [];
  for (let f = 1; f < nFrames; f++) {
    const prevOff = (f - 1) * frameBytes;
    const curOff = f * frameBytes;
    let sumAbs = 0;
    for (let p = 0; p < upperBytes; p++) {
      sumAbs += Math.abs(res.stdout[curOff + p] - res.stdout[prevOff + p]);
    }
    diffs.push(sumAbs / upperBytes);
  }
  return evaluateMotionLiveliness(diffs, durationS);
}

// Frame 0 is the thumbnail: X, Facebook and most feeds show it before play.
const FRAME0_W = 270;
const FRAME0_STDDEV_MIN = 35; // a poster has some channel with stddev above this
const FRAME0_NEAR_BLACK_MEAN = 20; // mean luma (0..255) at or below this reads as black

/**
 * Judge frame 0 from per-channel RGB stats (0..255). Fails a flat colour (every channel's
 * stddev <= 35, e.g. a full red wipe) or a near-black frame (fade-in).
 */
export function evaluateFrame0(mean, stddev) {
  const maxSd = Math.max(...stddev);
  const luma = 0.299 * mean[0] + 0.587 * mean[1] + 0.114 * mean[2];
  const flat = maxSd <= FRAME0_STDDEV_MIN;
  const nearBlack = luma <= FRAME0_NEAR_BLACK_MEAN;
  const passed = !flat && !nearBlack;
  const reasons = [];
  if (flat) reasons.push(`flat colour (max channel stddev ${maxSd.toFixed(1)} <= ${FRAME0_STDDEV_MIN})`);
  if (nearBlack) reasons.push(`near-black (mean luma ${luma.toFixed(1)} <= ${FRAME0_NEAR_BLACK_MEAN})`);
  return {
    passed,
    mean_rgb: mean.map((m) => Math.round(m)),
    stddev_rgb: stddev.map((d) => +d.toFixed(1)),
    detail: passed
      ? `mean RGB ${mean.map((m) => Math.round(m)).join(",")}, stddev ${stddev.map((d) => d.toFixed(1)).join(",")}`
      : reasons.join("; "),
  };
}

/** Extract frame 0 (saved as pngPath for visual review) and run evaluateFrame0 on it. */
export function checkFrame0(videoPath, pngPath) {
  const res = spawnSync(
    "ffmpeg",
    [
      "-v", "error", "-i", videoPath, "-frames:v", "1",
      "-vf", `scale=${FRAME0_W}:-2`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  if (res.status !== 0 || !res.stdout?.length) {
    return { passed: false, detail: "could not decode frame 0", mean_rgb: [], stddev_rgb: [], frame0_png: null };
  }
  const n = Math.floor(res.stdout.length / 3);
  const mean = [0, 0, 0];
  const sq = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = res.stdout[i * 3 + c];
      mean[c] += v;
      sq[c] += v * v;
    }
  }
  const m = mean.map((x) => x / n);
  const sd = sq.map((x, c) => Math.sqrt(Math.max(0, x / n - m[c] * m[c])));
  let png = null;
  let pngError = false;
  if (pngPath) {
    const out = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", videoPath, "-frames:v", "1", pngPath]);
    if (out.status === 0 && existsSync(pngPath) && statSync(pngPath).size > 0) {
      png = pngPath;
    } else {
      pngError = true;
    }
  }
  const ev = evaluateFrame0(m, sd);
  if (pngError) {
    return {
      ...ev,
      passed: false,
      png_error: true,
      detail: `${ev.detail}; failed to write frame0 thumbnail (${pngPath})`,
      frame0_png: null,
    };
  }
  return { ...ev, frame0_png: png };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    process.stderr.write(
      "Usage: node scripts/review-video.mjs <video-path> [--manifest <manifest-path>] [--json] [--strict]\n",
    );
    process.exitCode = 2;
    return;
  }

  const jsonOutput = args.includes("--json");
  const strict = args.includes("--strict");
  const manifestIdx = args.indexOf("--manifest");
  if (manifestIdx >= 0 && (!args[manifestIdx + 1] || args[manifestIdx + 1].startsWith("-"))) {
    process.stderr.write("Error: --manifest requires a path\n");
    process.exitCode = 2;
    return;
  }
  const manifestPath = manifestIdx >= 0 ? resolve(args[manifestIdx + 1]) : null;
  const vocalIdx = args.indexOf("--vocal-stem");
  if (vocalIdx >= 0 && (!args[vocalIdx + 1] || args[vocalIdx + 1].startsWith("-"))) {
    process.stderr.write("Error: --vocal-stem requires a path\n");
    process.exitCode = 2;
    return;
  }
  const vocalStemArg = vocalIdx >= 0 ? resolve(args[vocalIdx + 1]) : null;

  // Find first non-flag argument as video path
  const videoArg = args.find(
    (a, i) =>
      !a.startsWith("-") &&
      (i === 0 || (args[i - 1] !== "--manifest" && args[i - 1] !== "--vocal-stem")),
  );
  if (!videoArg) {
    process.stderr.write("Error: Missing video-path\n");
    process.exitCode = 2;
    return;
  }

  const videoPath = resolve(videoArg);
  if (!existsSync(videoPath)) {
    process.stderr.write(`Error: Video not found at ${videoPath}\n`);
    process.exitCode = 1;
    return;
  }

  const videoDir = dirname(videoPath);
  const videoName = basename(videoPath, ".mp4");
  const reviewBaseDir = join(videoDir, `${videoName}-review`);
  mkdirSync(reviewBaseDir, { recursive: true });
  const reviewDir = mkdtempSync(join(reviewBaseDir, "run-"));

  // 1. ffprobe technical metadata
  const probeRaw = execFileSync(
    "ffprobe",
    [
      "-v", "error",
      "-show_entries", "format=duration,size,bit_rate:stream=codec_type,duration,nb_frames,width,height,r_frame_rate,codec_name",
      "-of", "json",
      videoPath,
    ],
    { encoding: "utf8" },
  );
  const probe = JSON.parse(probeRaw);
  const formatInfo = probe.format || {};
  const videoStream = (probe.streams || []).find((s) => s.codec_type === "video") || {};
  const audioStream = (probe.streams || []).find((s) => s.codec_type === "audio");

  const durationS = parseFloat(formatInfo.duration || "0");
  const durationMs = Math.round(durationS * 1000);
  const videoDurationMs = videoStream.duration
    ? Math.round(parseFloat(videoStream.duration) * 1000)
    : durationMs;
  const width = parseInt(videoStream.width || "0", 10);
  const height = parseInt(videoStream.height || "0", 10);

  const issues = [];
  const lipsyncChecks = [];
  let hookScore = 9.0;
  let readabilityScore = 9.0;
  let motionScore = 9.5;
  let varietyScore = 8.5;

  // 2. Duration Fidelity, Audio, Reading-Time, Safe-Zone & Lip-Sync vs Manifest
  if (manifestPath) {
    let manifestData = null;
    if (!existsSync(manifestPath)) {
      issues.push({
        timestamp: "00:00",
        category: "manifest",
        severity: "error",
        message: `Manifest not found at ${manifestPath}`,
      });
      readabilityScore = Math.max(0, readabilityScore - 3.0);
    } else {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("manifest root must be a JSON object");
        }
        manifestData = parsed;
      } catch (err) {
        issues.push({
          timestamp: "00:00",
          category: "manifest",
          severity: "error",
          message: `Failed to parse manifest: ${err.message}`,
        });
        readabilityScore = Math.max(0, readabilityScore - 3.0);
      }
    }

    if (manifestData) {
      try {
        if (manifestData.scenes !== undefined && !Array.isArray(manifestData.scenes)) {
          throw new Error("manifest.scenes must be an array");
        }
        const scenes = manifestData.scenes || [];
        const isMusic = manifestData.mode === "music";

        let timingValid = true;
        const markTimingError = (msg) => {
          timingValid = false;
          issues.push({
            timestamp: "00:00",
            category: "manifest",
            severity: "error",
            message: msg,
          });
          readabilityScore = Math.max(0, readabilityScore - 3.0);
        };

        let fps = 30;
        if (manifestData.fps !== undefined) {
          if (typeof manifestData.fps !== "number" || !Number.isFinite(manifestData.fps) || manifestData.fps <= 0) {
            markTimingError(`Invalid manifest.fps: ${String(manifestData.fps)} (must be finite > 0)`);
          } else {
            fps = manifestData.fps;
          }
        }

        const hasMasterDuration = manifestData.audio_master_duration_ms !== undefined;
        if (hasMasterDuration) {
          if (
            typeof manifestData.audio_master_duration_ms !== "number" ||
            !Number.isFinite(manifestData.audio_master_duration_ms) ||
            manifestData.audio_master_duration_ms <= 0
          ) {
            markTimingError(
              `Invalid manifest.audio_master_duration_ms: ${String(manifestData.audio_master_duration_ms)} (must be finite > 0)`,
            );
          }
        }

        if (scenes.length === 0 && !hasMasterDuration) {
          markTimingError("Manifest must contain a non-empty scenes array or a valid audio_master_duration_ms");
        }

        for (const s of scenes) {
          const hasIn = s.in_ms !== undefined && s.in_ms !== null;
          const hasOut = s.out_ms !== undefined && s.out_ms !== null;
          if (hasIn !== hasOut) {
            markTimingError(`Scene ${s.id}: in_ms and out_ms must both be provided`);
          } else if (hasIn && hasOut) {
            if (typeof s.in_ms !== "number" || !Number.isFinite(s.in_ms) || s.in_ms < 0) {
              markTimingError(`Scene ${s.id}: invalid in_ms=${String(s.in_ms)} (must be finite >= 0)`);
            }
            if (typeof s.out_ms !== "number" || !Number.isFinite(s.out_ms) || s.out_ms <= s.in_ms) {
              markTimingError(`Scene ${s.id}: invalid out_ms=${String(s.out_ms)} (must be finite > in_ms)`);
            }
          }
          if (s.duration_ms !== undefined && s.duration_ms !== null) {
            if (typeof s.duration_ms !== "number" || !Number.isFinite(s.duration_ms) || s.duration_ms <= 0) {
              markTimingError(`Scene ${s.id}: invalid duration_ms=${String(s.duration_ms)} (must be finite > 0)`);
            } else if (
              hasIn &&
              hasOut &&
              Number.isFinite(s.in_ms) &&
              Number.isFinite(s.out_ms) &&
              Math.abs((s.out_ms - s.in_ms) - s.duration_ms) > 1
            ) {
              markTimingError(
                `Scene ${s.id}: conflicting duration_ms=${s.duration_ms} vs in_ms/out_ms span (${s.out_ms - s.in_ms}ms)`,
              );
            }
          }
          if (s.duration_estimate_s !== undefined && s.duration_estimate_s !== null) {
            if (
              typeof s.duration_estimate_s !== "number" ||
              !Number.isFinite(s.duration_estimate_s) ||
              s.duration_estimate_s <= 0
            ) {
              markTimingError(
                `Scene ${s.id}: invalid duration_estimate_s=${String(s.duration_estimate_s)} (must be finite > 0)`,
              );
            }
          }
        }

        const cuts = timingValid ? cutFrames({ ...manifestData, fps, scenes }) : [];
        const expectedDurationMs = timingValid
          ? hasMasterDuration
            ? manifestData.audio_master_duration_ms
            : cuts.length > 0
              ? Math.round(cuts[cuts.length - 1].ms)
              : null
          : null;

        if (timingValid) {
          if (
            !Number.isFinite(expectedDurationMs) ||
            expectedDurationMs <= 0 ||
            !Number.isFinite(videoDurationMs) ||
            !Number.isFinite(durationMs)
          ) {
            issues.push({
              timestamp: "00:00",
              category: "duration_fidelity",
              severity: "error",
              message: `Duration fidelity check failed: invalid expected (${String(expectedDurationMs)}ms) or rendered (${String(videoDurationMs)}ms / ${String(durationMs)}ms) duration`,
            });
            motionScore -= 2.0;
          } else {
            const maxDeltaMs = isMusic ? Math.ceil(1000 / fps) + 2 : 500;
            const videoDeltaMs = Math.abs(videoDurationMs - expectedDurationMs);
            const containerDeltaMs = Math.abs(durationMs - expectedDurationMs);
            const maxContainerDeltaMs = isMusic ? maxDeltaMs + 45 : 500;
            if (videoDeltaMs > maxDeltaMs || containerDeltaMs > maxContainerDeltaMs) {
              issues.push({
                timestamp: "00:00",
                category: "duration_fidelity",
                severity: "error",
                message: `Duration fidelity violation: video stream is ${(videoDurationMs / 1000).toFixed(3)}s (container ${(durationMs / 1000).toFixed(3)}s) vs expected ${(expectedDurationMs / 1000).toFixed(3)}s (video delta ${videoDeltaMs}ms, container delta ${containerDeltaMs}ms)`,
              });
              motionScore -= 2.0;
            }
          }
        }

        const hasNarration = scenes.some((s) =>
          Boolean(
            (typeof s.tts_script === "string" ? s.tts_script.trim() : s.tts_script) ||
            (typeof s.tts_phonetic === "string" ? s.tts_phonetic.trim() : s.tts_phonetic) ||
            (typeof s.voiceover === "string" ? s.voiceover.trim() : s.voiceover) ||
            s._audio,
          ),
        );
        const hasDialogue =
          manifestData.mode === "dialogue" ||
          scenes.some((s) => Array.isArray(s.dialogue) && s.dialogue.length > 0);
        const isSilent =
          manifestData.silent === true ||
          manifestData.audio === false ||
          manifestData.rules?.audio === false;
        const expectsAudio =
          !isSilent &&
          (isMusic ||
            !!manifestData.audio_master_path ||
            !!manifestData.music ||
            hasNarration ||
            hasDialogue);
        if (expectsAudio && !audioStream) {
          issues.push({
            timestamp: "00:00",
            category: "audio",
            severity: "error",
            message: "Manifest expects audio (narration, dialogue, or music master) but rendered MP4 has no audio stream.",
          });
          motionScore -= 2.0;
        }

        for (const s of scenes) {
          const lastWord = s.word_timings?.[s.word_timings.length - 1];
          if (lastWord && s.duration_ms && lastWord.end_ms > s.duration_ms + 150) {
            issues.push({
              timestamp: "00:00",
              category: "readability",
              severity: "warning",
              message: `Scene ${s.id}: caption end (${lastWord.end_ms}ms) overflows scene duration (${s.duration_ms}ms).`,
            });
            readabilityScore -= 1.0;
          }
        }

        const rsErrors = checkReadingTimeAndSafeZone(manifestData, {
          rules: manifestData.rules ?? {},
          renderedWidth: width,
          renderedHeight: height,
        });
        for (const rse of rsErrors) {
          issues.push({
            timestamp: "00:00",
            category: rse.gate.replace("-", "_"),
            severity: "error",
            message: `${rse.scene ? `Scene ${rse.scene}: ` : ""}${rse.message}`,
          });
          readabilityScore = Math.max(2.0, readabilityScore - 2.0);
        }

        // Lip-sync verification for shots marked requires_lipsync (measures rendered MP4 interval)
        const manifestDir = dirname(manifestPath);
        const vocalStemPath =
          vocalStemArg ||
          (manifestData.vocal_stem_path ? resolve(manifestDir, manifestData.vocal_stem_path) : null);
        const explicitStemInvalid = Boolean(vocalStemArg && !existsSync(vocalStemArg));
        if (explicitStemInvalid) {
          issues.push({
            timestamp: "00:00",
            category: "lipsync",
            severity: "error",
            message: `Explicit vocal stem not found: ${vocalStemArg}`,
          });
          motionScore = Math.max(3.0, motionScore - 1.5);
        }

        const lipsyncScenes = scenes
          .map((s, idx) => ({ s, idx }))
          .filter(({ s }) => Boolean(s.requires_lipsync));
        if (lipsyncScenes.length > 0) {
          let tmpDir = null;
          try {
            tmpDir = mkdtempSync(join(tmpdir(), "vf-lipsync-"));
            for (const { s, idx } of lipsyncScenes) {
              const prevEndFrame = idx === 0 || !cuts[idx - 1] ? 0 : cuts[idx - 1].frame;
              const { startFrame, endFrame } = sceneFrameRange(s, prevEndFrame, fps);
              const startS = startFrame / fps;
              const durS = Math.max(0, (endFrame - startFrame) / fps);
              const sec = Math.floor(startS);
              const ts = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;

              if (!vocalStemPath || !existsSync(vocalStemPath)) {
                const reason = !vocalStemPath
                  ? "missing vocal stem path (supply --vocal-stem or manifest.vocal_stem_path)"
                  : `vocal stem not found: ${vocalStemPath}`;
                lipsyncChecks.push({ scene: s.id, passed: false, unavailable: true, reasons: [reason] });
                issues.push({
                  timestamp: ts,
                  category: "lipsync",
                  severity: "error",
                  message: `Scene ${s.id}: lip-sync check unavailable (${reason})`,
                });
                motionScore = Math.max(3.0, motionScore - 1.0);
                continue;
              }
              if (s.visual?.source !== "clip" || !s.visual?.asset) {
                const reason = "requires_lipsync scene must define visual.source='clip' and visual.asset";
                lipsyncChecks.push({ scene: s.id, passed: false, unavailable: true, reasons: [reason] });
                issues.push({
                  timestamp: ts,
                  category: "lipsync",
                  severity: "error",
                  message: `Scene ${s.id}: lip-sync check unavailable (${reason})`,
                });
                motionScore = Math.max(3.0, motionScore - 1.0);
                continue;
              }
              const clipAbs = resolve(manifestDir, s.visual.asset);
              if (!existsSync(clipAbs)) {
                const reason = `clip asset not found: ${clipAbs}`;
                lipsyncChecks.push({ scene: s.id, passed: false, unavailable: true, reasons: [reason] });
                issues.push({
                  timestamp: ts,
                  category: "lipsync",
                  severity: "error",
                  message: `Scene ${s.id}: lip-sync check unavailable (${reason})`,
                });
                motionScore = Math.max(3.0, motionScore - 1.0);
                continue;
              }
              if (durS <= 0) {
                const reason = `invalid rendered shot duration (${durS}s)`;
                lipsyncChecks.push({ scene: s.id, passed: false, unavailable: true, reasons: [reason] });
                issues.push({
                  timestamp: ts,
                  category: "lipsync",
                  severity: "error",
                  message: `Scene ${s.id}: lip-sync check unavailable (${reason})`,
                });
                motionScore = Math.max(3.0, motionScore - 1.0);
                continue;
              }

              const renderedShotPath = join(tmpDir, `shot-${idx}.mp4`);
              try {
                execFileSync(
                  "ffmpeg",
                  [
                    "-nostdin", "-v", "error", "-y",
                    "-i", videoPath,
                    "-ss", startS.toFixed(4),
                    "-t", durS.toFixed(4),
                    "-an",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    renderedShotPath,
                  ],
                  { stdio: "pipe" },
                );
                const audioOffsetS = Number.isFinite(s.in_ms) ? s.in_ms / 1000 : startS;
                const ls = checkClipLipSync({
                  clipPath: renderedShotPath,
                  audioPath: vocalStemPath,
                  offsetS: audioOffsetS,
                });
                lipsyncChecks.push({ scene: s.id, ...ls });
                if (!ls.passed) {
                  issues.push({
                    timestamp: ts,
                    category: "lipsync",
                    severity: "error",
                    message: `Scene ${s.id}: lip-sync gate failed (${ls.reasons.join("; ")})`,
                  });
                  motionScore = Math.max(3.0, motionScore - 1.5);
                }
              } catch (lsErr) {
                lipsyncChecks.push({ scene: s.id, passed: false, unavailable: true, reasons: [lsErr.message] });
                issues.push({
                  timestamp: ts,
                  category: "lipsync",
                  severity: "error",
                  message: `Scene ${s.id}: lip-sync check error (${lsErr.message})`,
                });
                motionScore = Math.max(3.0, motionScore - 1.0);
              }
            }
          } finally {
            if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
          }
        }
      } catch (err) {
        issues.push({
          timestamp: "00:00",
          category: "manifest_validation",
          severity: "error",
          message: `Manifest validation failed: ${err.message}`,
        });
        readabilityScore = Math.max(0, readabilityScore - 3.0);
      }
    }
  }

  // 2b. Frame 0 = thumbnail (always runs; frame0.png is saved for visual review)
  const frame0 = checkFrame0(videoPath, join(reviewDir, "frame0.png"));
  if (!frame0.passed) {
    issues.unshift({
      timestamp: "00:00",
      category: "frame0",
      severity: "error",
      message: `Frame 0 is the thumbnail and it fails: ${frame0.detail}. Open with a finished poster (hook, brand, key visual), no wipe, fade or flat colour.`,
    });
    hookScore -= 3.0;
  }

  // 3. Freeze Detection (>2.5s static screen) & Scene Variety via stderr
  try {
    const ffRes = spawnSync(
      "ffmpeg",
      [
        "-nostats",
        "-i", videoPath,
        "-vf", "freezedetect=n=-50dB:d=2.5,select='gt(scene\\,0.08)',showinfo",
        "-f", "null",
        "-",
      ],
      { encoding: "utf8" },
    );
    const freezeLog = `${ffRes.stdout || ""}\n${ffRes.stderr || ""}`;

    const freezeStarts = [];
    const freezeRegex = /freeze_start: ([0-9.]+)/g;
    let match;
    while ((match = freezeRegex.exec(freezeLog)) !== null) {
      freezeStarts.push(parseFloat(match[1]));
    }

    if (freezeStarts.length > 0) {
      freezeStarts.forEach((ts) => {
        const m = Math.floor(ts / 60).toString().padStart(2, "0");
        const s = Math.floor(ts % 60).toString().padStart(2, "0");
        issues.push({
          timestamp: `${m}:${s}`,
          category: "motion",
          severity: "warning",
          message: `Static freeze detected (>2.5s without visual delta)`,
        });
      });
      motionScore = Math.max(3.0, motionScore - freezeStarts.length * 1.5);
    }

    const sceneCuts = (freezeLog.match(/Parsed_showinfo.*pts_time:/g) || []).length;
    const expectedMinCuts = Math.max(1, Math.floor(durationS / 14));
    if (durationS >= 14 && sceneCuts < expectedMinCuts) {
      issues.push({
        timestamp: "00:00",
        category: "variety",
        severity: "warning",
        message: `Low visual variety: detected ${sceneCuts} visual transitions across ${durationS.toFixed(1)}s (expected >= ${expectedMinCuts}).`,
      });
      varietyScore = Math.max(5.0, varietyScore - 1.5);
    }
  } catch {
    // Freezedetect completed or exited cleanly
  }

  // 3b. Upper-canvas motion liveliness (masks bottom 20% caption band; hard gate)
  const liveliness = checkMotionLiveliness(videoPath, durationS);
  if (!liveliness.passed) {
    issues.push({
      timestamp: "00:00",
      category: "motion_liveliness",
      severity: "error",
      message: liveliness.error
        ? `Upper-canvas motion liveliness unavailable: ${liveliness.detail}`
        : `Upper-canvas motion liveliness failed: ${liveliness.detail}`,
    });
    motionScore = Math.max(3.0, motionScore - (liveliness.error ? 2.0 : 1.5));
  }

  // 3c. Stray shots: 1 or 2 frames left behind at a join (too short for the freeze check or the stills)
  const stray = spawnSync("python3", [join(dirname(fileURLToPath(import.meta.url)), "stray_frame_check.py"), videoPath], { encoding: "utf8" });
  const strayShots = [...(stray.stdout || "").matchAll(/^stray shot: .*\((\d+) frame\(s\)\) at (\d+):([\d.]+)$/gm)];
  if (stray.status === 1 && strayShots.length) {
    // A warning, not an error: a one-frame flash can be deliberate, so a person decides.
    for (const [, count, min, sec] of strayShots) {
      issues.push({
        timestamp: `${min.padStart(2, "0")}:${sec.slice(0, 2)}`,
        category: "stray_shot",
        severity: "warning",
        message: `A shot lasts only ${count} frame(s) at ${min}:${sec}. Look at the join there, unless the flash is deliberate.`,
      });
      motionScore = Math.max(3.0, motionScore - 1.5);
    }
  } else if (stray.status !== 0) {
    issues.push({
      timestamp: "00:00",
      category: "stray_shot",
      severity: "warning",
      message: `Stray-shot check did not run: ${(stray.error?.message || stray.stderr || "").trim().slice(0, 200)}`,
    });
  }

  // 4. Extract 18 timestamp-based Stills & 6x3 Contact Sheets (fps-independent, fresh runDir)
  const stills = [];
  const stillCount = 18;
  for (let i = 0; i < stillCount; i++) {
    const t = Math.max(
      0,
      Math.min(Math.max(0, durationS - 0.05), (durationS / (stillCount + 1)) * (i + 1)),
    );
    const stillPath = join(reviewDir, `still-${(i + 1).toString().padStart(2, "0")}.jpg`);
    try {
      execFileSync(
        "ffmpeg",
        [
          "-ss", t.toFixed(3),
          "-i", videoPath,
          "-vframes", "1",
          "-q:v", "2",
          stillPath,
          "-y",
        ],
        { stdio: "ignore" },
      );
      if (existsSync(stillPath) && statSync(stillPath).size > 0) {
        stills.push({ index: i + 1, time_s: parseFloat(t.toFixed(2)), path: stillPath });
      }
    } catch {
      // Missing still is reported below as visual_evidence error
    }
  }

  if (durationS > 0 && stills.length < stillCount) {
    issues.push({
      timestamp: "00:00",
      category: "visual_evidence",
      severity: "error",
      message: `Incomplete still extraction: generated ${stills.length}/${stillCount} timestamp stills`,
    });
    readabilityScore = Math.max(0, readabilityScore - 2.0);
  }

  const contactSheetPath = join(reviewDir, "contact-sheet-18.jpg");
  const isPortrait = height > width && width > 0;
  const tileW = isPortrait ? 180 : 320;
  const tileH = isPortrait ? 320 : 180;
  const safezoneSheetPath = join(reviewDir, "contact-sheet-18-safezone.jpg");
  let contactSheetOk = false;
  let safezoneSheetOk = false;
  const stillInputs = stills.flatMap((st) => ["-i", st.path]);
  const concatFilter = stills.length > 0
    ? `${stills.map((_, i) => `[${i}:v]`).join("")}concat=n=${stills.length}:v=1:a=0,`
    : "";
  const tileScalePad = `scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2,setsar=1`;

  if (stills.length > 0) {
    try {
      execFileSync(
        "ffmpeg",
        [
          ...stillInputs,
          "-filter_complex", `${concatFilter}${tileScalePad},tile=6x3[out]`,
          "-map", "[out]",
          "-frames:v", "1",
          "-q:v", "2",
          contactSheetPath,
          "-y",
        ],
        { stdio: "ignore" },
      );
      contactSheetOk = existsSync(contactSheetPath) && statSync(contactSheetPath).size > 0;
    } catch {
      contactSheetOk = false;
    }

    if (isPortrait) {
      try {
        const rxL = Math.round((VERTICAL_SAFE_ZONE.xMin / VERTICAL_SAFE_ZONE.width) * tileW);
        const rxR = Math.round((VERTICAL_SAFE_ZONE.xMax / VERTICAL_SAFE_ZONE.width) * tileW);
        const ryT = Math.round((VERTICAL_SAFE_ZONE.yMin / VERTICAL_SAFE_ZONE.height) * tileH);
        const ryB = Math.round((VERTICAL_SAFE_ZONE.yMax / VERTICAL_SAFE_ZONE.height) * tileH);
        const shade = [
          `drawbox=x=0:y=0:w=${rxL}:h=ih:color=red@0.28:t=fill`,
          `drawbox=x=${rxR}:y=0:w=${tileW - rxR}:h=ih:color=red@0.28:t=fill`,
          `drawbox=x=${rxL}:y=0:w=${rxR - rxL}:h=${ryT}:color=red@0.28:t=fill`,
          `drawbox=x=${rxL}:y=${ryB}:w=${rxR - rxL}:h=${tileH - ryB}:color=red@0.28:t=fill`,
        ].join(",");
        execFileSync(
          "ffmpeg",
          [
            ...stillInputs,
            "-filter_complex", `${concatFilter}${tileScalePad},${shade},tile=6x3[out]`,
            "-map", "[out]",
            "-frames:v", "1",
            "-q:v", "2",
            safezoneSheetPath,
            "-y",
          ],
          { stdio: "ignore" },
        );
        safezoneSheetOk = existsSync(safezoneSheetPath) && statSync(safezoneSheetPath).size > 0;
      } catch {
        safezoneSheetOk = false;
      }
    }
  }

  if (durationS > 0 && !contactSheetOk) {
    issues.push({
      timestamp: "00:00",
      category: "visual_evidence",
      severity: "error",
      message: "Failed to generate fresh 18-frame contact sheet",
    });
    readabilityScore = Math.max(0, readabilityScore - 2.0);
  }
  if (durationS > 0 && isPortrait && !safezoneSheetOk) {
    issues.push({
      timestamp: "00:00",
      category: "visual_evidence",
      severity: "error",
      message: "Failed to generate fresh 9:16 safe-zone contact sheet",
    });
    readabilityScore = Math.max(0, readabilityScore - 2.0);
  }

  // 5. Hook Audit (First 3 seconds)
  if (durationS > 3) {
    const firstStill = stills[0];
    if (firstStill && existsSync(firstStill.path)) {
      const size = statSync(firstStill.path).size;
      if (size < 15000) {
        issues.push({
          timestamp: "00:01",
          category: "hook",
          severity: "warning",
          message: "Opening frame has very low visual complexity (<15KB); verify it is not blank or empty text.",
        });
        hookScore -= 2.0;
      }
    }
  }

  // 6. Resolution & Readability Audit (orientation-aware: >=1280 long, >=720 short)
  const longDim = Math.max(width, height);
  const shortDim = Math.min(width, height);
  if (longDim < 1280 || shortDim < 720) {
    issues.push({
      timestamp: "00:00",
      category: "readability",
      severity: "error",
      message: `Low resolution ${width}x${height}. Minimum is 720p (1280x720 landscape or 720x1280 portrait); 1080p recommended.`,
    });
    readabilityScore -= 3.0;
  }

  const orderedIssues = [
    ...issues.filter((iss) => iss.severity === "error"),
    ...issues.filter((iss) => iss.severity !== "error"),
  ];
  const errorCount = orderedIssues.filter((iss) => iss.severity === "error").length;
  const overallScore = parseFloat(
    ((hookScore + readabilityScore + motionScore + varietyScore) / 4).toFixed(1),
  );
  const passed = overallScore >= 8.0 && errorCount === 0;

  const result = {
    video_path: videoPath,
    duration_s: durationS,
    dimensions: `${width}x${height}`,
    review_dir: reviewDir,
    contact_sheet: contactSheetOk ? contactSheetPath : null,
    ...(isPortrait && safezoneSheetOk ? { safezone_contact_sheet: safezoneSheetPath } : {}),
    liveliness,
    frame0,
    ...(lipsyncChecks.length ? { lipsync_checks: lipsyncChecks } : {}),
    scores: {
      hook: parseFloat(hookScore.toFixed(1)),
      readability: parseFloat(readabilityScore.toFixed(1)),
      motion: parseFloat(motionScore.toFixed(1)),
      variety: parseFloat(varietyScore.toFixed(1)),
      overall: overallScore,
    },
    passed,
    issues: orderedIssues.slice(0, Math.max(6, errorCount)),
    stills_count: stills.length,
  };

  if (jsonOutput) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    process.stdout.write(`\n=== VIDEO REVIEW AUDIT: ${basename(videoPath)} ===\n`);
    process.stdout.write(`Duration: ${durationS.toFixed(2)}s | Resolution: ${width}x${height} | Stills: ${stills.length}\n`);
    process.stdout.write(`Liveliness: ${liveliness.passed ? "PASS" : "FAIL"} (${liveliness.detail})\n`);
    process.stdout.write(`Frame 0: ${frame0.passed ? "PASS" : "FAIL"} (${frame0.detail}) | read ${frame0.frame0_png || "frame0.png"} as the thumbnail\n`);
    process.stdout.write(`Contact Sheet: ${result.contact_sheet || "missing"}\n\n`);
    process.stdout.write(`Scores:\n`);
    process.stdout.write(`  - Hook (0-3s):    ${result.scores.hook.toFixed(1)}/10\n`);
    process.stdout.write(`  - Readability:    ${result.scores.readability.toFixed(1)}/10\n`);
    process.stdout.write(`  - Motion:         ${result.scores.motion.toFixed(1)}/10\n`);
    process.stdout.write(`  - Variety:        ${result.scores.variety.toFixed(1)}/10\n`);
    process.stdout.write(`  --------------------------------\n`);
    process.stdout.write(`  OVERALL:          ${result.scores.overall.toFixed(1)}/10  [${passed ? "PASS >= 8.0" : "FAIL < 8.0"}]\n\n`);

    if (orderedIssues.length > 0) {
      process.stdout.write(`Identified Issues:\n`);
      orderedIssues.forEach((iss) => {
        process.stdout.write(`  [${iss.timestamp}] (${iss.category.toUpperCase()}) ${iss.message}\n`);
      });
      process.stdout.write("\n");
    } else {
      process.stdout.write(`No visual or timing defects detected.\n\n`);
    }
  }

  process.exitCode = !frame0.passed || (strict && !passed) ? 1 : 0;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  main();
}
