// Shared reading-time and 9:16 vertical safe-zone checks for manifest validation and post-render review.
import { tokens, anchorIndex, anchorMs, sceneMs } from "./anchors.mjs";

export const TEXT_GRAPHIC_KINDS = new Set([
  "stamp",
  "tag",
  "label",
  "terminal",
  "chat",
  "strike",
  "checklist",
  "timeline",
]);

export const VERTICAL_SAFE_ZONE = {
  xMin: 120,
  xMax: 960,
  yMin: 260,
  yMax: 1440,
  width: 1080,
  height: 1920,
};

export function minReadingTimeMs(
  text,
  { isEndCard = false, entrySettleMs = 400 } = {},
) {
  const words = tokens(String(text ?? "")).length;
  const baseHold = Math.max(2500, Math.round((words / 3.0 + 1.0) * 1000));
  const settledHold = isEndCard ? Math.max(3500, baseHold) : baseHold;
  return settledHold + entrySettleMs;
}

export function extractGraphicText(g) {
  const p = g?.props ?? {};
  const parts = [];
  if (g?.title) parts.push(g.title);
  for (const k of ["text", "sub", "label", "replace", "source"]) {
    if (typeof p[k] === "string" && p[k].trim()) parts.push(p[k].trim());
  }
  if (Array.isArray(p.lines)) parts.push(p.lines.join(" "));
  if (Array.isArray(p.items)) {
    for (const it of p.items) {
      if (typeof it === "string") parts.push(it);
      else if (it?.label) parts.push(it.label);
    }
  }
  if (Array.isArray(p.messages)) {
    for (const m of p.messages) {
      if (m?.from) parts.push(m.from);
      if (m?.text) parts.push(m.text);
    }
  }
  if (Array.isArray(p.points)) {
    for (const pt of p.points) {
      if (pt?.label) parts.push(pt.label);
      if (pt?.value != null) parts.push(String(pt.value));
    }
  }
  return parts.join(" ").trim();
}

export function extractSceneCardText(scene) {
  const v = scene?.visual ?? {};
  const p = v.props ?? {};
  const parts = [];
  if (typeof v.overlay === "string" && v.overlay.trim()) parts.push(v.overlay.trim());
  if (v.source === "code") {
    for (const k of ["eyebrow", "headline", "value", "label", "subtext", "quote"]) {
      if (p[k] != null && String(p[k]).trim()) parts.push(String(p[k]).trim());
    }
    for (const k of ["title", "subtitle"]) {
      if (typeof v[k] === "string" && v[k].trim()) parts.push(v[k].trim());
    }
  }
  return parts.join(" ").trim();
}

export function isSceneEndCard(scene, index, totalScenes) {
  const v = scene?.visual ?? {};
  const p = v.props ?? {};
  if (v.component === "CTA" || scene?.is_end_card === true) return true;
  if (index === totalScenes - 1 && v.source === "code") {
    if (p.subtext) return true;
    if (p.value != null && p.label) return true;
    if (/\n/.test(String(p.headline ?? ""))) return true;
  }
  return false;
}

function collectBoxCandidates(obj, label) {
  if (!obj || typeof obj !== "object") return [];
  const out = [];
  for (const key of ["box", "bounds", "coords"]) {
    if (obj[key] && typeof obj[key] === "object") {
      out.push({ label: `${label}.${key}`, box: obj[key] });
    }
  }
  if (
    ["x", "y", "left", "right", "top", "bottom"].some(
      (k) => typeof obj[k] === "number",
    )
  ) {
    out.push({ label, box: obj });
  }
  return out;
}

export function checkBoxInVerticalSafeZone(box, zone = VERTICAL_SAFE_ZONE) {
  const x0 =
    typeof box.x === "number"
      ? box.x
      : typeof box.left === "number"
        ? box.left
        : null;
  const x1 =
    typeof box.right === "number"
      ? box.right
      : x0 != null && typeof box.width === "number"
        ? x0 + box.width
        : x0;
  const y0 =
    typeof box.y === "number"
      ? box.y
      : typeof box.top === "number"
        ? box.top
        : null;
  const y1 =
    typeof box.bottom === "number"
      ? box.bottom
      : y0 != null && typeof box.height === "number"
        ? y0 + box.height
        : y0;
  const bad = [];
  if (x0 != null && x0 < zone.xMin) bad.push(`x=${x0} < ${zone.xMin}`);
  if (x1 != null && x1 > zone.xMax) bad.push(`right=${x1} > ${zone.xMax}`);
  if (y0 != null && y0 < zone.yMin) bad.push(`y=${y0} < ${zone.yMin}`);
  if (y1 != null && y1 > zone.yMax) bad.push(`bottom=${y1} > ${zone.yMax}`);
  return bad;
}

export function checkReadingTimeAndSafeZone(
  manifest,
  { isMusic = false, isDialogue = false, rules = {} } = {},
) {
  const errors = [];
  const scenes = manifest?.scenes ?? [];
  const err = (gate, scene, message) => errors.push({ gate, scene, message });

  if (!isMusic && !isDialogue && rules.reading_time !== false) {
    scenes.forEach((s, idx) => {
      if (s.run) return;
      const durMs = sceneMs(s);
      const cardText = extractSceneCardText(s);
      if (cardText) {
        const endCard = isSceneEndCard(s, idx, scenes.length);
        const entryMs = Number.isFinite(s.entry_ms) ? s.entry_ms : 400;
        const reqMs = minReadingTimeMs(cardText, {
          isEndCard: endCard,
          entrySettleMs: entryMs,
        });
        if (durMs < reqMs) {
          const settledActual = Math.max(0, durMs - entryMs);
          const reqSettled = reqMs - entryMs;
          err(
            "reading-time",
            s.id,
            `${endCard ? "end card" : "text card"} holds ${(settledActual / 1000).toFixed(2)}s after ${entryMs}ms entry (${durMs}ms total); needs at least ${(reqSettled / 1000).toFixed(2)}s settled hold (${reqMs}ms total) for "${cardText.slice(0, 40)}"`,
          );
        }
      }
      for (const g of s.graphics ?? []) {
        if (!TEXT_GRAPHIC_KINDS.has(g.kind)) continue;
        const gText = extractGraphicText(g);
        if (!gText) continue;
        if (
          g.anchor &&
          anchorIndex(s.tts_script, g.anchor, g.occurrence ?? 1) < 0
        ) {
          continue;
        }
        const startOffset = g.anchor ? anchorMs(s, g) : 0;
        const leftMs = Math.max(0, durMs - startOffset);
        const visibleMs = Number.isFinite(g.hold_ms)
          ? Math.min(leftMs, g.hold_ms)
          : leftMs;
        const entryMs = Number.isFinite(g.entry_ms) ? g.entry_ms : 300;
        const reqMs = minReadingTimeMs(gText, {
          isEndCard: false,
          entrySettleMs: entryMs,
        });
        if (visibleMs < reqMs) {
          err(
            "reading-time",
            s.id,
            `graphic "${g.kind}" is visible ${(visibleMs / 1000).toFixed(2)}s (needs ${(reqMs / 1000).toFixed(2)}s including ${entryMs}ms settle for ${tokens(gText).length} words)`,
          );
        }
      }
    });
  }

  if ((manifest?.format ?? []).includes("9:16") && rules.safe_zone !== false) {
    for (const s of scenes) {
      const candidates = [
        ...collectBoxCandidates(s, "scene"),
        ...collectBoxCandidates(s.visual, "visual"),
        ...collectBoxCandidates(s.visual?.props, "visual.props"),
      ];
      (s.graphics ?? []).forEach((g, gi) => {
        candidates.push(...collectBoxCandidates(g, `graphics[${gi}](${g.kind})`));
        candidates.push(...collectBoxCandidates(g.props, `graphics[${gi}].props`));
      });
      for (const c of candidates) {
        const bad = checkBoxInVerticalSafeZone(c.box);
        if (bad.length) {
          err(
            "safe-zone",
            s.id,
            `9:16 ${c.label} falls outside tall-phone safe zone (x ${VERTICAL_SAFE_ZONE.xMin}..${VERTICAL_SAFE_ZONE.xMax}, y ${VERTICAL_SAFE_ZONE.yMin}..${VERTICAL_SAFE_ZONE.yMax}): ${bad.join(", ")}`,
          );
        }
      }
    }
  }

  return errors;
}
