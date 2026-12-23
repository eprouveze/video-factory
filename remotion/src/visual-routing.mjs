// Pure visual routing helpers shared by Remotion Scene/Graphics and Node unit tests.
// Keeps still-image and parallax-2.5d handling aligned with providers/compositor/hyperframes.mjs
// (which accepts visual.source === "image" | "still" | "parallax-2.5d" or visual.mode === "parallax-2.5d").

export function isStillVisualSource(source) {
  return source === "image" || source === "still";
}

export function isParallaxVisual(visual) {
  if (!visual || typeof visual !== "object") return false;
  return visual.source === "parallax-2.5d" || visual.mode === "parallax-2.5d";
}

export function hasParallaxPlanes(visual) {
  const cfg = visual?.parallax;
  if (Array.isArray(cfg?.planes) && cfg.planes.filter((p) => p?.path).length >= 2) return true;
  if (cfg?.bg && cfg?.fg) return true;
  if (Array.isArray(visual?._parallax_planes) && visual._parallax_planes.filter((p) => p?.path).length >= 2) return true;
  return false;
}

export function isMediaVisualSource(source) {
  return isStillVisualSource(source) || source === "parallax-2.5d" || source === "clip";
}

// Shared deterministic parallax title timing curve used by both Remotion and HyperFrames.
export function computeParallaxTitleState(tSec, durSec, { isFrame0 = false, revealAtS = 0 } = {}) {
  const dur = Math.max(0.001, Number.isFinite(durSec) ? durSec : 4);
  const t = Math.max(0, Math.min(dur, Number.isFinite(tSec) ? tSec : 0));
  const revealAt = Math.min(Math.max(0, Number.isFinite(revealAtS) ? revealAtS : 0), Math.max(0, dur - 0.8));

  if (isFrame0 && revealAt <= 0.01) {
    const p = t / dur;
    return {
      opacity: 1,
      y: 24 + (-18 - 24) * p,
      scale: 0.96 + (1.08 - 0.96) * p,
    };
  }

  const revealDur = Math.min(0.85, Math.max(0.35, dur * 0.18));
  if (t < revealAt) {
    return { opacity: 0, y: 42, scale: 0.92 };
  }
  if (t <= revealAt + revealDur) {
    const u = (t - revealAt) / revealDur;
    const eased = 1 - Math.pow(1 - u, 3); // power3.out
    return {
      opacity: eased,
      y: 42 * (1 - eased),
      scale: 0.92 + 0.08 * eased,
    };
  }
  const driftDur = Math.max(0.2, dur - revealAt - revealDur);
  const d = Math.min(1, (t - revealAt - revealDur) / driftDur);
  return {
    opacity: 1,
    y: -16 * d,
    scale: 1.0 + 0.07 * d,
  };
}

export function resolveVisualRenderer(scene, { mode } = {}) {
  const v = scene?.visual ?? {};
  const isMusic = mode === "music";

  if (v.source === "placeholder") {
    if (!scene?.tech_test_placeholder) {
      throw new Error(`Scene ${scene?.id}: placeholder requires tech_test_placeholder=true`);
    }
    return "placeholder";
  }
  if (v.source === "code") {
    return "code";
  }
  if (isParallaxVisual(v) && hasParallaxPlanes(v)) {
    return "parallax_2_5d";
  }
  if (v.asset && (isStillVisualSource(v.source) || isParallaxVisual(v))) {
    return "ken_burns";
  }
  if (v.asset) {
    return "video";
  }
  if (isMusic) {
    throw new Error(`Scene ${scene?.id}: missing visual.asset in music mode (title-card substitution forbidden)`);
  }
  return "fallback_title_card";
}
