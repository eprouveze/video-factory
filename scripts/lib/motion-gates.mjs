// Motion gates for a plan: total frames, hold, counter roll, stagger, fonts, canvas.
// Timing constants mirror remotion/src/Graphics.tsx; engines/vf-graphics.js uses the same ones.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { anchorIndex, anchorMs, sceneFrameRange, sceneMs } from "./anchors.mjs";
import {
  TEXT_GRAPHIC_KINDS,
  checkBoxInVerticalSafeZone,
  extractGraphicText,
  sceneBoxCandidates,
} from "./reading-safezone.mjs";

export const MIN_HOLD_MS = 1500;
export const MIN_ROLL_MS = 300;
// two frames at 30 fps: closer than this, two entrances read as one
export const MIN_STAGGER_MS = 66;

export const CANVAS = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};

const count = (v) => (Array.isArray(v) ? v.length : 0);

// ms from a graphic's entrance until its last moving part is at rest
export function settleMs(g) {
  const p = g?.props ?? {};
  const seq = (n, step, dur) => (n > 0 ? (n - 1) * step + dur : 0);
  switch (g?.kind) {
    case "counter":
      return Number.isFinite(p.roll_s) ? p.roll_s * 1000 : 700;
    case "gauge":
      return 800;
    case "bar":
      return seq(count(p.items), 180, 500);
    case "tally":
      return seq(Math.min(60, p.count ?? 5), 50, 120);
    case "chat":
      return seq(count(p.messages), 550, 180);
    case "checklist":
      return seq(count(p.items), 300, 200);
    case "timeline":
      return 300 + count(p.points) * 200;
    case "terminal": {
      const chars = (Array.isArray(p.lines) ? p.lines : []).reduce(
        (a, l, i) => a + String(l).length + (i ? 6 : 0),
        0,
      );
      return (chars / (p.cps ?? 32)) * 1000;
    }
    default:
      return 0;
  }
}

const visibleMs = (scene, g) => {
  const left = Math.max(0, sceneMs(scene) - anchorMs(scene, g));
  return Number.isFinite(g.hold_ms) ? Math.min(left, g.hold_ms) : left;
};

// Families the Remotion bundle downloads before it renders frame 0 (delayRender inside
// loadFont). Read from the loader file, so adding a loader there is all a new font needs.
export function loadedFonts(source) {
  const src =
    source ??
    readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../remotion/src/fonts.ts"),
      "utf8",
    );
  const out = new Set();
  for (const m of src.matchAll(
    /^import\s*\{\s*loadFont(?:\s+as\s+(\w+))?\s*\}\s*from\s*["']@remotion\/google-fonts\/(\w+)["']/gm,
  )) {
    // an import that is never called loads nothing
    const calls = new RegExp(`(?<!as )\\b${m[1] ?? "loadFont"}\\(`);
    if (calls.test(src)) out.add(m[2].toLowerCase());
  }
  return out;
}

// Generic keywords and fonts that ship with an operating system: nothing to download.
const SYSTEM_FONTS = new Set(
  [
    "serif", "sans-serif", "monospace", "system-ui", "ui-monospace", "ui-serif", "ui-sans-serif",
    "ui-rounded", "-apple-system", "BlinkMacSystemFont", "Segoe UI", "SF Pro", "SFMono-Regular",
    "Menlo", "Monaco", "Consolas", "Arial", "Helvetica", "Helvetica Neue", "Georgia", "Times",
    "Times New Roman", "Courier", "Courier New", "Verdana", "Tahoma", "Trebuchet MS",
  ].map((f) => f.toLowerCase().replace(/\s+/g, "")),
);

// The family a CSS font stack asks for first, when nothing guarantees it at frame 0; else null.
export function unloadedFont(stack, loaded = loadedFonts()) {
  const first = String(stack).split(",")[0].trim().replace(/^["']|["']$/g, "").trim();
  const key = first.toLowerCase().replace(/\s+/g, "");
  return SYSTEM_FONTS.has(key) || loaded.has(key) ? null : first;
}

export function checkMotionGates(manifest, { rules = {} } = {}) {
  const errors = [];
  const err = (gate, scene, message) => errors.push({ gate, scene, message });
  const scenes = manifest?.scenes ?? [];
  const fps = manifest?.fps ?? 30;

  // ── frames: what the scenes play, one after the other, is the length of the film ──
  let played = 0;
  let end = 0;
  let measurable = scenes.length > 0;
  for (const s of scenes) {
    const ms = sceneMs(s);
    if (!Number.isFinite(ms) || ms <= 0) {
      err("frames", s.id, `scene length is ${ms} ms; it must be a number above 0`);
      measurable = false;
      continue;
    }
    const r = sceneFrameRange(s, end, fps);
    played += r.durationInFrames;
    end = r.endFrame;
  }
  if (measurable) {
    const totals = [["the last scene ends at", end]];
    if (Number.isFinite(manifest.audio_master_duration_ms))
      totals.push([
        "audio_master_duration_ms is",
        Math.round((manifest.audio_master_duration_ms / 1000) * fps),
      ]);
    if (manifest.total_frames != null) totals.push(["total_frames is", manifest.total_frames]);
    for (const [what, total] of totals)
      if (played !== total)
        err("frames", null, `scenes add up to ${played} frames but ${what} ${total} (${fps} fps)`);
  }

  const minHold = rules.min_hold_ms ?? MIN_HOLD_MS;
  for (const s of scenes) {
    const placed = (s.graphics ?? []).filter(
      // a missing or unspoken anchor is the ids / graphics gates' finding
      (g) => g.anchor && anchorIndex(s.tts_script, g.anchor, g.occurrence ?? 1) >= 0,
    );
    for (const g of placed) {
      const p = g.props ?? {};

      // ── ease: a counter visibly rolls from one number to another ──
      if (g.kind === "counter") {
        const from = p.from ?? 0;
        if (!Number.isFinite(from) || !Number.isFinite(p.to))
          err("ease", s.id, `counter on "${g.anchor}" needs numeric props.from and props.to`);
        else if (from === p.to)
          err("ease", s.id, `counter on "${g.anchor}" goes from ${from} to ${p.to}; it never moves`);
        if (p.roll_s !== undefined && !(Number.isFinite(p.roll_s) && p.roll_s * 1000 >= MIN_ROLL_MS))
          err(
            "ease",
            s.id,
            `counter on "${g.anchor}" has roll_s=${p.roll_s}; under ${MIN_ROLL_MS / 1000} s it snaps instead of easing`,
          );
      }

      const visible = visibleMs(s, g);
      const settle = settleMs(g);
      // ── stagger: every item of a list arrives before the graphic leaves ──
      if (visible < settle && g.kind !== "counter" && g.kind !== "gauge")
        err(
          "stagger",
          s.id,
          `"${g.kind}" on "${g.anchor}" needs ${Math.round(settle)} ms to finish arriving but is on screen ${Math.round(visible)} ms`,
        );
      // ── hold: text is held by the reading-time gate, which asks for more ──
      const readingTime =
        rules.reading_time !== false && TEXT_GRAPHIC_KINDS.has(g.kind) && extractGraphicText(g);
      if (!readingTime && visible - settle < minHold)
        err(
          "hold",
          s.id,
          `"${g.kind}" on "${g.anchor}" is at rest for ${Math.max(0, Math.round(visible - settle))} ms; key content holds ${minHold} ms after it settles`,
        );
    }

    // ── stagger: two of the same kind never enter together ──
    const byKind = Object.groupBy(placed, (g) => g.kind);
    for (const [kind, list] of Object.entries(byKind)) {
      const at = list.map((g) => ({ g, ms: anchorMs(s, g) })).sort((a, b) => a.ms - b.ms);
      for (let i = 1; i < at.length; i++)
        if (at[i].ms - at[i - 1].ms < MIN_STAGGER_MS)
          err(
            "stagger",
            s.id,
            `two "${kind}" graphics enter ${Math.round(at[i].ms - at[i - 1].ms)} ms apart ("${at[i - 1].g.anchor}", "${at[i].g.anchor}"); anchor them on different words`,
          );
    }
  }

  // ── fonts ──
  if (manifest?.brand?.font) {
    const missing = unloadedFont(manifest.brand.font);
    if (missing)
      err(
        "fonts",
        null,
        `brand.font "${missing}" is not loaded before frame 0, so a fallback would render; add its loadFont() to remotion/src/fonts.ts`,
      );
  }

  // ── canvas: 9:16 is held to the tighter safe zone unless that rule is off ──
  const formats = [manifest?.format ?? []].flat();
  for (const f of formats) {
    const c = CANVAS[f];
    if (!c || (f === "9:16" && rules.safe_zone !== false)) continue;
    const zone = { xMin: 0, xMax: c.width, yMin: 0, yMax: c.height };
    for (const s of scenes)
      for (const { label, box } of sceneBoxCandidates(s)) {
        const bad = checkBoxInVerticalSafeZone(box, zone);
        if (bad.length)
          err("canvas", s.id, `${f} ${label} is off the ${c.width}x${c.height} canvas: ${bad.join(", ")}`);
      }
  }

  return errors;
}
