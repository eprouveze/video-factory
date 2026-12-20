// Automated offline lip-sync verification gate.
// Compares mouth-region visual activity (lower-center face ROI extracted via ffmpeg)
// against the 300-3400 Hz vocal-band RMS energy envelope of the vocal track.
// Also evaluates external landmark metrics (e.g. from scripts/lipsync-check.py)
// using the same deterministic pass/fail thresholds.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

export const DEFAULT_LIPSYNC_THRESHOLDS = {
  minCorr: 0.25,
  maxAbsLagS: 0.2,
  minMotionRange: 0.005,
  minFaceFrac: 0.5,
};

export function smooth3(arr) {
  const n = arr.length;
  if (n < 3) return [...arr];
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = arr[Math.max(0, i - 1)];
    const b = arr[i];
    const c = arr[Math.min(n - 1, i + 1)];
    out[i] = (a + b + c) / 3;
  }
  return out;
}

export function pearsonCorr(x, y) {
  const n = Math.min(x.length, y.length);
  if (n < 8) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    num += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx <= 1e-12 || vy <= 1e-12) return 0;
  return num / Math.sqrt(vx * vy);
}

/**
 * Find the lag in [-maxLagS, +maxLagS] maximizing Pearson correlation between
 * mouth activity `m` and vocal energy envelope `env`. Positive lag_s = mouth lags audio.
 */
export function bestLagCorrelation(mouthSeries, audioEnv, fps = 24, maxLagS = 0.4) {
  const n = Math.min(mouthSeries.length, audioEnv.length);
  if (n < 8) {
    return { corr: null, corr0: null, lag_frames: 0, lag_s: 0 };
  }
  const m = mouthSeries.slice(0, n);
  const e = audioEnv.slice(0, n);

  const corrAtLag = (lag) => {
    const x = lag >= 0 ? m.slice(lag) : m.slice(0, n + lag);
    const y = lag >= 0 ? e.slice(0, n - lag) : e.slice(-lag);
    const r = pearsonCorr(x, y);
    return r === null ? -1 : r;
  };

  const maxLagFrames = Math.max(0, Math.round(maxLagS * fps));
  let bestLag = 0;
  let bestCorr = -Infinity;
  for (let lag = -maxLagFrames; lag <= maxLagFrames; lag++) {
    const r = corrAtLag(lag);
    if (r > bestCorr) {
      bestCorr = r;
      bestLag = lag;
    }
  }
  const corr0 = corrAtLag(0);
  return {
    corr: Number.isFinite(bestCorr) ? +bestCorr.toFixed(3) : null,
    corr0: Number.isFinite(corr0) ? +corr0.toFixed(3) : null,
    lag_frames: bestLag,
    lag_s: +(bestLag / fps).toFixed(3),
  };
}

/**
 * Compute per-frame RMS energy envelope from mono PCM samples (Float32 or Int16).
 */
export function computeVocalEnvelopeFromPcm(samples, sampleRate, fps, frameCount) {
  const hop = sampleRate / fps;
  const env = [];
  const isInt16 = samples instanceof Int16Array;
  const scale = isInt16 ? 32768 : 1;
  for (let i = 0; i < frameCount; i++) {
    const start = Math.floor(i * hop);
    const end = Math.floor((i + 1) * hop);
    if (end > samples.length || end <= start) break;
    let sumSq = 0;
    for (let j = start; j < end; j++) {
      const v = samples[j] / scale;
      sumSq += v * v;
    }
    env.push(Math.sqrt(sumSq / (end - start)));
  }
  return env;
}

export function probeVideoFps(videoPath) {
  const raw = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=avg_frame_rate,r_frame_rate",
      "-of",
      "json",
      resolve(videoPath),
    ],
    { encoding: "utf8" },
  );
  const parsed = JSON.parse(raw);
  const st = parsed.streams?.[0] || {};
  const rate = st.avg_frame_rate || st.r_frame_rate || "24/1";
  if (rate.includes("/")) {
    const [a, b] = rate.split("/").map(Number);
    if (Number.isFinite(a) && Number.isFinite(b) && b > 0) return a / b;
  }
  const n = Number(rate);
  return Number.isFinite(n) && n > 0 ? n : 24;
}

/**
 * Decode 300-3400 Hz vocal-band mono 16 kHz PCM via ffmpeg and compute per-frame RMS envelope.
 */
export function extractVocalEnvelope(audioPath, { fps, frameCount, offsetS = 0 }) {
  const abs = resolve(audioPath);
  if (!existsSync(abs)) {
    throw new Error(`lipsync-gate: audio not found: ${audioPath}`);
  }
  const sr = 16000;
  const args = [
    "-nostdin",
    "-v",
    "error",
    ...(offsetS > 0 ? ["-ss", String(offsetS)] : []),
    "-i",
    abs,
    ...(frameCount > 0 && fps > 0 ? ["-t", (frameCount / fps + 0.25).toFixed(4)] : []),
    "-vn",
    "-af",
    "highpass=f=300,lowpass=f=3400",
    "-ac",
    "1",
    "-ar",
    String(sr),
    "-f",
    "s16le",
    "-",
  ];
  const res = spawnSync("ffmpeg", args, { maxBuffer: 128 * 1024 * 1024 });
  if (res.status !== 0 || !res.stdout?.length) {
    throw new Error(`lipsync-gate: failed to decode vocal audio: ${audioPath}`);
  }
  const buf = res.stdout;
  const sampleCount = Math.floor(buf.length / 2);
  const samples = new Int16Array(buf.buffer, buf.byteOffset, sampleCount);
  return computeVocalEnvelopeFromPcm(samples, sr, fps, frameCount);
}

/**
 * Extract per-frame visual activity in the lower-face / mouth ROI via ffmpeg.
 */
export function extractMouthMotionSeries(
  videoPath,
  { roi = { x: 0.25, y: 0.45, w: 0.5, h: 0.4 }, width = 48, height = 32 } = {},
) {
  const abs = resolve(videoPath);
  if (!existsSync(abs)) {
    throw new Error(`lipsync-gate: clip not found: ${videoPath}`);
  }
  const fps = probeVideoFps(abs);
  const vf = `crop=iw*${roi.w}:ih*${roi.h}:iw*${roi.x}:ih*${roi.y},scale=${width}:${height}`;
  const res = spawnSync(
    "ffmpeg",
    ["-nostdin", "-v", "error", "-i", abs, "-vf", vf, "-an", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  if (res.status !== 0 || !res.stdout?.length) {
    throw new Error(`lipsync-gate: failed to decode video frames: ${videoPath}`);
  }
  const frameBytes = width * height;
  const nFrames = Math.floor(res.stdout.length / frameBytes);
  if (nFrames < 2) {
    return { fps, frames: nFrames, series: [] };
  }
  const diffs = new Array(nFrames).fill(0);
  for (let f = 1; f < nFrames; f++) {
    const prevOff = (f - 1) * frameBytes;
    const curOff = f * frameBytes;
    let sumAbs = 0;
    for (let p = 0; p < frameBytes; p++) {
      sumAbs += Math.abs(res.stdout[curOff + p] - res.stdout[prevOff + p]);
    }
    diffs[f] = sumAbs / (frameBytes * 255);
  }
  diffs[0] = diffs[1];
  return { fps, frames: nFrames, series: diffs };
}

/**
 * Deterministic pass/fail lip-sync gate.
 * Accepts metrics from `checkClipLipSync` or `scripts/lipsync-check.py`.
 */
export function evaluateLipSync(metrics, thresholds = {}) {
  const cfg = { ...DEFAULT_LIPSYNC_THRESHOLDS, ...thresholds };
  const reasons = [];

  if (metrics.face_frac !== undefined && metrics.face_frac !== null) {
    if (metrics.face_frac < cfg.minFaceFrac) {
      reasons.push(
        `face detected in ${(metrics.face_frac * 100).toFixed(0)}% of frames (< ${(cfg.minFaceFrac * 100).toFixed(0)}%)`,
      );
    }
  }

  const range =
    metrics.open_range !== undefined ? metrics.open_range : metrics.motion_range;
  if (range !== undefined && range !== null && range < cfg.minMotionRange) {
    reasons.push(
      `mouth activity range ${Number(range).toFixed(4)} < ${cfg.minMotionRange} (static or frozen mouth)`,
    );
  }

  if (metrics.corr === null || metrics.corr === undefined || !Number.isFinite(metrics.corr)) {
    reasons.push("lip-sync correlation could not be computed (too few frames or flat signal)");
  } else if (metrics.corr < cfg.minCorr) {
    reasons.push(`correlation ${metrics.corr.toFixed(3)} < min ${cfg.minCorr}`);
  }

  if (
    metrics.lag_s !== undefined &&
    metrics.lag_s !== null &&
    Number.isFinite(metrics.lag_s) &&
    Math.abs(metrics.lag_s) > cfg.maxAbsLagS
  ) {
    reasons.push(
      `audio-visual lag ${metrics.lag_s.toFixed(3)}s exceeds +/-${cfg.maxAbsLagS}s`,
    );
  }

  return {
    passed: reasons.length === 0,
    reasons,
    thresholds: cfg,
    metrics,
  };
}

/**
 * Run end-to-end offline lip-sync verification on a clip + vocal WAV track.
 */
export function checkClipLipSync({
  clipPath,
  audioPath,
  offsetS = 0,
  maxLagS = 0.4,
  roi,
  thresholds = {},
}) {
  const { fps, frames, series } = extractMouthMotionSeries(clipPath, { roi });
  if (frames < 8 || series.length < 8) {
    const metrics = {
      clip: resolve(clipPath),
      audio: resolve(audioPath),
      fps: +fps.toFixed(3),
      frames,
      seconds: +(frames / fps).toFixed(2),
      corr: null,
      corr0: null,
      lag_s: 0,
      motion_range: 0,
      vocal_active_ratio: 0,
    };
    return { ...metrics, ...evaluateLipSync(metrics, thresholds) };
  }

  const rawEnv = extractVocalEnvelope(audioPath, { fps, frameCount: frames, offsetS });
  const maxMissingFrames = Math.max(2, Math.ceil(fps * 0.1));
  if (rawEnv.length < frames - maxMissingFrames) {
    const metrics = {
      clip: resolve(clipPath),
      audio: resolve(audioPath),
      fps: +fps.toFixed(3),
      frames,
      vocal_frames: rawEnv.length,
      seconds: +(frames / fps).toFixed(2),
      corr: null,
      corr0: null,
      lag_s: 0,
      motion_range: 0,
      vocal_active_ratio: 0,
    };
    const reason = `vocal stem truncated: decoded ${rawEnv.length} frames for ${frames}-frame shot (${(rawEnv.length / fps).toFixed(2)}s < ${(frames / fps).toFixed(2)}s)`;
    return {
      ...metrics,
      passed: false,
      unavailable: true,
      reasons: [reason],
      thresholds: { ...DEFAULT_LIPSYNC_THRESHOLDS, ...thresholds },
    };
  }
  const k = Math.min(series.length, rawEnv.length);
  const m = smooth3(series.slice(0, k));
  const env = smooth3(rawEnv.slice(0, k));

  const lagRes = bestLagCorrelation(m, env, fps, maxLagS);
  const mMax = Math.max(...m);
  const mMin = Math.min(...m);
  const motionRange = +(mMax - mMin).toFixed(4);
  const envMax = Math.max(...env, 1e-9);
  const activeFrames = env.filter((v) => v >= envMax * 0.15).length;
  const vocalActiveRatio = +(activeFrames / Math.max(1, k)).toFixed(3);

  const metrics = {
    clip: resolve(clipPath),
    audio: resolve(audioPath),
    fps: +fps.toFixed(3),
    frames: k,
    seconds: +(k / fps).toFixed(2),
    corr: lagRes.corr,
    corr0: lagRes.corr0,
    lag_s: lagRes.lag_s,
    motion_range: motionRange,
    vocal_active_ratio: vocalActiveRatio,
  };
  const verdict = evaluateLipSync(metrics, thresholds);
  return {
    ...metrics,
    passed: verdict.passed,
    reasons: verdict.reasons,
    thresholds: verdict.thresholds,
  };
}
