// Make a narrated film exactly manifest.target_duration_s long once the narration is measured.
// Narration is never cut or re-timed: scenes only HOLD longer after their last word.
// First choice: the last scene takes up the difference, so every cut stays on its beat.
// Otherwise the beat holds are dropped and the difference is spread evenly over the scenes.
import { sceneMs } from "./anchors.mjs";

// review-video.mjs reports 2.5 s without change as a freeze; the last spoken word is still too
export const MAX_END_HOLD_MS = 2000;
// what snap-grid allows a scene to hold
export const MAX_SPREAD_HOLD_MS = 900;

export function fitLength(manifest) {
  const fps = manifest.fps ?? 30;
  const target = Math.round(manifest.target_duration_s * fps);
  if (typeof manifest.target_duration_s !== "number" || !(target >= 1))
    throw new Error(`target_duration_s must be a number above 0, got ${manifest.target_duration_s}`);
  const scenes = manifest.scenes ?? [];
  if (!scenes.length) throw new Error("target_duration_s is set but there are no scenes");
  if (scenes.some((s) => s.in_ms != null || s.out_ms != null))
    throw new Error("target_duration_s cannot move scenes that carry in_ms/out_ms");

  const msOf = (frames) => Math.round((frames / fps) * 1000);
  // ceil: a scene never ends before its narration does
  const natural = scenes.map((s) =>
    Math.max(1, Math.ceil(((s.audio_ms ?? sceneMs(s)) / 1000) * fps - 1e-6)),
  );
  const held = scenes.map((s) => Math.max(1, Math.round((sceneMs(s) / 1000) * fps)));
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const apply = (frames) =>
    scenes.forEach((s, i) => {
      if (s.duration_ms != null && s.audio_ms == null) s.audio_ms = s.duration_ms;
      s.duration_ms = msOf(frames[i]);
    });

  const last = scenes.length - 1;
  const endHold = target - sum(held.slice(0, last)) - natural[last];
  if (endHold >= 0 && msOf(endHold) <= MAX_END_HOLD_MS) {
    apply([...held.slice(0, last), natural[last] + endHold]);
    return { ok: true, how: "end", held_ms: msOf(endHold) };
  }

  const spare = target - sum(natural);
  if (spare >= 0 && msOf(spare) <= MAX_SPREAD_HOLD_MS * scenes.length) {
    const each = Math.floor(spare / scenes.length);
    const extra = spare % scenes.length;
    apply(natural.map((f, i) => f + each + (i > last - extra ? 1 : 0)));
    if (manifest.grid?.snapped)
      manifest.grid = {
        ...manifest.grid,
        snapped: false,
        reason: "beat holds dropped to reach target_duration_s",
      };
    return { ok: true, how: "spread", held_ms: msOf(spare) };
  }

  const over = spare < 0;
  const ms = over ? msOf(-spare) : msOf(spare) - MAX_SPREAD_HOLD_MS * scenes.length;
  return {
    ok: false,
    message:
      `the scenes run ${(msOf(sum(natural)) / 1000).toFixed(2)} s and the film must last ` +
      `${(msOf(target) / 1000).toFixed(2)} s: ${over ? "cut" : "add"} at least ` +
      `${(ms / 1000).toFixed(2)} s of narration (about ${Math.ceil((ms / 60000) * 150)} words at 150 a minute)`,
  };
}
