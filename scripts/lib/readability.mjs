// Pure gate helpers: text must be readable (held long enough) and, on tall phone formats,
// stay inside the safe zone. Used by validate-manifest.mjs.
export const SAFE_ZONE = { x0: 120, x1: 960, y0: 260, y1: 1440 }; // 1080x1920 canvas
export const ENTRY_SETTLE_MS = 500;
export const MIN_HOLD_MS = 2500;
export const END_CARD_MIN_HOLD_MS = 3500;

export const wordCount = (s) => String(s ?? "").trim().split(/\s+/).filter(Boolean).length;

// Required settled hold for a block of text with `words` words.
export const requiredHoldMs = (words) =>
  Math.max(MIN_HOLD_MS, Math.round((words / 3.0 + 1.0) * 1000));

const TEXT_KEYS = ["text", "title", "sub", "label", "source", "prefix", "suffix", "headline", "eyebrow", "quote", "body", "replace", "prompt", "display"];

// Flatten every visible string in a props object (items/lines/messages/points included).
export function collectText(v, out = []) {
  if (v == null) return out;
  if (typeof v === "string") { out.push(v); return out; }
  if (Array.isArray(v)) { for (const x of v) collectText(x, out); return out; }
  if (typeof v === "object")
    for (const [k, x] of Object.entries(v))
      if (typeof x === "string" ? TEXT_KEYS.includes(k) : typeof x === "object") collectText(x, out);
  return out;
}

export const textLines = (props) => collectText(props).filter((t) => t.trim());

// Explicit numeric positions (px on the 1080x1920 canvas) that fall outside the safe zone.
export function safeZoneViolations(props) {
  const p = props ?? {};
  const bad = [];
  const num = (k) => (typeof p[k] === "number" ? p[k] : null);
  const x = num("x") ?? num("left");
  const y = num("y") ?? num("top");
  const r = num("right"); // distance from the right edge
  const b = num("bottom"); // distance from the bottom edge
  if (x != null && x < SAFE_ZONE.x0) bad.push(`x=${x} < ${SAFE_ZONE.x0}`);
  if (r != null && 1080 - r > SAFE_ZONE.x1) bad.push(`right edge at x=${1080 - r} > ${SAFE_ZONE.x1}`);
  if (y != null && y < SAFE_ZONE.y0) bad.push(`y=${y} < ${SAFE_ZONE.y0}`);
  if (b != null && 1920 - b > SAFE_ZONE.y1) bad.push(`bottom edge at y=${1920 - b} > ${SAFE_ZONE.y1}`);
  return bad;
}
