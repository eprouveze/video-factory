// Motion maths for rendered video: easing, progress, stagger, frame rounding.
// Pure and dependency-free, so the Remotion bundle, a HyperFrames/HTML page, Node scripts and
// the validators all move things on exactly the same curve. scripts/motion_easing.py is the
// Python mirror (same names, same numbers; tests/motion-easing.test.mjs compares them).
//
// Every function takes TIME (ms since the animation started), never "the previous frame":
// a renderer asks for frames in any order, and frame N must always look the same.

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, k) => a + (b - a) * k;

const BACK = 1.2; // overshoots by about 5 percent; the usual 1.7 (10 percent) wobbles on a big screen

export const EASINGS = {
  linear: (k) => k,
  "out-cubic": (k) => 1 - Math.pow(1 - k, 3),
  "out-quint": (k) => 1 - Math.pow(1 - k, 5),
  "in-cubic": (k) => k * k * k,
  "in-out-cubic": (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2),
  "in-out-sine": (k) => (1 - Math.cos(Math.PI * k)) / 2,
  "out-back": (k) => 1 + (BACK + 1) * Math.pow(k - 1, 3) + BACK * Math.pow(k - 1, 2),
};

export function ease(name, k) {
  if (!Object.hasOwn(EASINGS, name)) throw new Error(`Unknown easing "${name}" (one of ${Object.keys(EASINGS).join(", ")})`);
  return EASINGS[name](clamp01(k));
}

// 0..1 along one move that starts at `start` ms and lasts `dur` ms.
export function progress(t, start, dur, easing = "out-cubic") {
  if (!(dur > 0)) return t >= start ? 1 : 0;
  return ease(easing, (t - start) / dur);
}

// Start times for n items. Each gap is shorter than the one before (`shrink`), so a group reads
// as one wave and not as a metronome; the whole wave is squeezed to fit `max` ms.
export function staggerOffsets(n, { step = 120, shrink = 0.86, max = 900 } = {}) {
  const out = [];
  let at = 0;
  let gap = step;
  for (let i = 0; i < n; i++) {
    out.push(at);
    at += gap;
    gap *= shrink;
  }
  const last = out[out.length - 1] ?? 0;
  return last > max ? out.map((v) => (v * max) / last) : out;
}

// A move needs a few drawn frames to read as motion. Below four it is a jump.
export const MIN_MOTION_FRAMES = 4;
export const msToFrames = (ms, fps = 30) => Math.max(0, Math.round((ms / 1000) * fps));
export const motionFrames = (ms, fps = 30) => Math.max(MIN_MOTION_FRAMES, msToFrames(ms, fps));

// When a move must LAND on a word (a cross-out, a stamp, an arrow tip) start it early enough
// that its last frame is on the word. Never before the scene starts.
export const landOn = (wordMs, settleMs) => Math.max(0, wordMs - settleMs);
