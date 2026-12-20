// Pure visual routing helpers shared by Remotion Scene/Graphics and Node unit tests.
// Keeps still-image handling aligned with providers/compositor/hyperframes.mjs
// (which accepts both visual.source === "image" and visual.source === "still").

export function isStillVisualSource(source) {
  return source === "image" || source === "still";
}

export function isMediaVisualSource(source) {
  return isStillVisualSource(source) || source === "clip";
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
  if (v.asset && isStillVisualSource(v.source)) {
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
