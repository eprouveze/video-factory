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
  for (const k of ["overlay", "title", "subtitle"]) {
    if (typeof v[k] === "string" && v[k].trim()) parts.push(v[k].trim());
  }
  const propKeys =
    v.source === "code"
      ? ["overlay", "title", "subtitle", "eyebrow", "headline", "value", "label", "subtext", "quote"]
      : ["overlay", "title", "subtitle"];
  for (const k of propKeys) {
    if (p[k] != null && String(p[k]).trim()) parts.push(String(p[k]).trim());
  }
  return parts.join(" ").trim();
}

export function isSceneEndCard(scene, index, totalScenes) {
  const v = scene?.visual ?? {};
  const p = v.props ?? {};
  if (v.component === "CTA" || scene?.is_end_card === true) return true;
  if (index === totalScenes - 1) {
    const textFields = [
      v.overlay,
      v.title,
      v.subtitle,
      p.overlay,
      p.title,
      p.subtitle,
      p.headline,
      p.label,
      p.subtext,
      p.quote,
    ];
    if (textFields.some((val) => typeof val === "string" && /\r?\n/.test(val.trim()))) {
      return true;
    }
    if (v.source === "code") {
      if (p.subtext) return true;
      if (p.value != null && p.label) return true;
    }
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
  const bad = [];
  for (const k of ["x", "y", "left", "right", "top", "bottom", "width", "height"]) {
    if (box[k] !== undefined && (typeof box[k] !== "number" || !Number.isFinite(box[k]))) {
      bad.push(`invalid non-finite ${k}=${String(box[k])}`);
    }
  }
  const hasX = Number.isFinite(box.x);
  const hasLeft = Number.isFinite(box.left);
  const hasRight = Number.isFinite(box.right);
  const hasW = Number.isFinite(box.width);
  if (hasW && box.width < 0) bad.push(`invalid negative width=${box.width}`);
  if (hasX && hasLeft && box.x !== box.left) {
    bad.push(`inconsistent x=${box.x} and left=${box.left}`);
  }
  const startX = hasX ? box.x : hasLeft ? box.left : null;
  if (startX != null && hasRight && startX > box.right) {
    bad.push(`inconsistent horizontal bounds (${startX} > right=${box.right})`);
  }
  if (startX != null && hasRight && hasW && Math.abs((box.right - startX) - box.width) > 1) {
    bad.push(`inconsistent horizontal bounds (x=${startX}, width=${box.width}, right=${box.right})`);
  }
  const x0 = startX != null ? startX : hasRight && hasW ? box.right - box.width : null;
  const x1 = hasRight ? box.right : x0 != null && hasW ? x0 + box.width : x0;

  const hasY = Number.isFinite(box.y);
  const hasTop = Number.isFinite(box.top);
  const hasBottom = Number.isFinite(box.bottom);
  const hasH = Number.isFinite(box.height);
  if (hasH && box.height < 0) bad.push(`invalid negative height=${box.height}`);
  if (hasY && hasTop && box.y !== box.top) {
    bad.push(`inconsistent y=${box.y} and top=${box.top}`);
  }
  const startY = hasY ? box.y : hasTop ? box.top : null;
  if (startY != null && hasBottom && startY > box.bottom) {
    bad.push(`inconsistent vertical bounds (${startY} > bottom=${box.bottom})`);
  }
  if (startY != null && hasBottom && hasH && Math.abs((box.bottom - startY) - box.height) > 1) {
    bad.push(`inconsistent vertical bounds (y=${startY}, height=${box.height}, bottom=${box.bottom})`);
  }
  const y0 = startY != null ? startY : hasBottom && hasH ? box.bottom - box.height : null;
  const y1 = hasBottom ? box.bottom : y0 != null && hasH ? y0 + box.height : y0;

  if (x0 != null && x0 < zone.xMin) bad.push(`x=${x0} < ${zone.xMin}`);
  if (x0 != null && x0 > zone.xMax) bad.push(`x=${x0} > ${zone.xMax}`);
  if (x1 != null && x1 < zone.xMin) bad.push(`right=${x1} < ${zone.xMin}`);
  if (x1 != null && x1 > zone.xMax) bad.push(`right=${x1} > ${zone.xMax}`);
  if (y0 != null && y0 < zone.yMin) bad.push(`y=${y0} < ${zone.yMin}`);
  if (y0 != null && y0 > zone.yMax) bad.push(`y=${y0} > ${zone.yMax}`);
  if (y1 != null && y1 < zone.yMin) bad.push(`bottom=${y1} < ${zone.yMin}`);
  if (y1 != null && y1 > zone.yMax) bad.push(`bottom=${y1} > ${zone.yMax}`);
  return bad;
}

export function checkReadingTimeAndSafeZone(
  manifest,
  { rules = {} } = {},
) {
  const errors = [];
  const scenes = manifest?.scenes ?? [];
  const err = (gate, scene, message) => errors.push({ gate, scene, message });

  if (rules.reading_time !== false) {
    scenes.forEach((s, idx) => {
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
        const hasScript = typeof s.tts_script === "string" && s.tts_script.trim().length > 0;
        if (
          g.anchor &&
          hasScript &&
          anchorIndex(s.tts_script, g.anchor, g.occurrence ?? 1) < 0
        ) {
          continue;
        }
        const startOffset =
          g.anchor && hasScript
            ? anchorMs(s, g)
            : Number.isFinite(g.offset_ms)
              ? g.offset_ms
              : 0;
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
