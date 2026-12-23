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
