// Draws the named animations of skills/animation-moves as a small element tree.
// One drawing, two outputs: remotion/src/Animations.tsx turns the tree into React elements and
// toHtml() turns it into markup for an HTML/HyperFrames page. Pure: time in, tree out, no DOM,
// no measuring, so frame N is the same in every renderer and in every render order.
//
// Only `import ... from "./motion.mjs"` is allowed here: animation-html.mjs inlines both files
// into one classic script (a file:// page cannot load ES modules).
import { clamp01, lerp, progress, staggerOffsets } from "./motion.mjs";

// ── tree ─────────────────────────────────────────────────────────────────────────────
// Lengths are always strings with a unit (px()); a bare number is a unitless CSS value.
const node = (tag, attrs, style, children) => ({
  tag,
  attrs: attrs ?? {},
  style: style ?? {},
  children: children.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false && x !== ""),
});
const div = (style, ...children) => node("div", null, style, children);
const span = (style, ...children) => node("span", null, style, children);
const svg = (w, h, style, ...children) =>
  node("svg", { viewBox: `0 0 ${r2(w)} ${r2(h)}`, width: r2(w), height: r2(h) }, { position: "absolute", left: "0px", top: "0px", overflow: "visible", ...style }, children);
const shape = (tag, attrs, style) => node(tag, attrs, style, []);
const img = (src, style) => node("img", { src, alt: "" }, { display: "block", ...style }, []);

const r2 = (v) => Math.round(v * 100) / 100;
const px = (v) => `${r2(v)}px`;
const fill = { position: "absolute", left: "0px", top: "0px", width: "100%", height: "100%" };

const kebab = (k) => k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const cssText = (style) =>
  Object.entries(style).map(([k, v]) => `${kebab(k)}:${v}`).join(";");
export function toHtml(n) {
  if (n === null || n === undefined) return ""; // not on screen
  if (typeof n !== "object") return esc(n);
  const attrs = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
  const style = Object.keys(n.style).length ? ` style="${esc(cssText(n.style))}"` : "";
  if (n.tag === "img") return `<img${attrs}${style}>`;
  return `<${n.tag}${attrs}${style}>${n.children.map(toHtml).join("")}</${n.tag}>`;
}
// Every piece of text the tree shows, for tests and reading-time checks.
export const treeText = (n) =>
  n === null || n === undefined ? "" : typeof n !== "object" ? String(n) : n.children.map(treeText).join(n.tag === "div" ? " " : "");

// ── colour ───────────────────────────────────────────────────────────────────────────
const rgb = (hex) => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return null;
  const s = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
};
const luminance = (hex) => {
  const c = (rgb(hex) ?? [0, 0, 0]).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
export const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const alpha = (hex, a) => {
  const c = rgb(hex) ?? [255, 255, 255];
  return `rgba(${c.join(",")},${r2(a)})`;
};
// Same palette order as the compositors: background, accent, text.
export function themeOf(brand = {}, { onMedia = false } = {}) {
  const palette = brand.palette ?? [];
  const bg = onMedia ? "#0b0e14" : rgb(palette[0]) ? palette[0] : "#0b0b0f";
  const auto = contrast("#f4f5f7", bg) >= contrast("#14161b", bg) ? "#f4f5f7" : "#14161b";
  const ink = rgb(palette[2]) && contrast(palette[2], bg) >= 4.5 ? palette[2] : auto;
  return {
    bg,
    ink,
    accent: rgb(palette[1]) ? palette[1] : "#ffd24a",
    font: brand.font ?? "Inter, system-ui, sans-serif",
    mono: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
  };
}
const onAccent = (c) => (contrast("#0b0b0f", c.accent) >= contrast("#ffffff", c.accent) ? "#0b0b0f" : "#ffffff");

// ── layout ───────────────────────────────────────────────────────────────────────────
export const REGIONS = ["full", "upper", "lower", "left", "right"];
// Where drawn content may sit. 9:16 keeps to the phone safe zone (x 120-960, y 260-1440);
// the other formats leave the top corner to the through-line and the bottom to the captions.
export function stageBox(W, H, region = "full") {
  const portrait = H > W;
  const b = portrait
    ? { x: (120 / 1080) * W, y: (260 / 1920) * H, w: (840 / 1080) * W, h: (1180 / 1920) * H }
    : { x: 0.07 * W, y: 0.17 * H, w: 0.86 * W, h: 0.66 * H };
  const gap = 0.04;
  if (region === "upper") return { ...b, h: b.h * (0.5 - gap / 2) };
  if (region === "lower") return { ...b, y: b.y + b.h * (0.5 + gap / 2), h: b.h * (0.5 - gap / 2) };
  if (region === "left") return { ...b, w: b.w * (0.5 - gap / 2) };
  if (region === "right") return { ...b, x: b.x + b.w * (0.5 + gap / 2), w: b.w * (0.5 - gap / 2) };
  return b;
}

// Largest type that fits, without measuring: an average bold glyph is about 0.6 em wide.
function fitType(text, w, h, { max, min = 0, lines = 3, em = 0.6, lead = 1.2 }) {
  const s = String(text ?? "");
  const longest = Math.max(1, ...s.split(/\s+/).map((x) => x.length));
  let best = min;
  for (let n = 1; n <= lines; n++)
    best = Math.max(best, Math.min(max, (w * n * 0.92) / (em * Math.max(1, s.length)), (w * 0.98) / (em * longest), h / (n * lead)));
  return best;
}
const column = (c, style, ...kids) =>
  div({ ...fill, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", textAlign: "center", ...style }, ...kids);
const panelOf = (c) => ({
  background: alpha(c.ink, 0.06),
  border: `${px(Math.max(1, c.u * 0.06))} solid ${alpha(c.ink, 0.18)}`,
  borderRadius: px(c.u * 0.5),
  boxSizing: "border-box",
});

// before / marked phrase / after. Returns null when the phrase is not in the text.
export function splitMark(text, mark) {
  const s = String(text ?? "");
  const at = mark ? s.toLowerCase().indexOf(String(mark).toLowerCase()) : -1;
  return at < 0 ? null : [s.slice(0, at), s.slice(at, at + String(mark).length), s.slice(at + String(mark).length)];
}
const markLine = (p, c, inner, tail) => {
  const parts = splitMark(p.text, p.mark) ?? [p.text, "", ""];
  const size = fitType(p.text, c.w, c.h, { max: c.u * 3.4, lines: c.h > c.w ? 5 : 3 });
  return { size, line: [parts[0], parts[1] ? inner(parts[1], size) : null, parts[2], tail] };
};
const sentence = (c, size, k, kids) =>
  div({ fontSize: px(size), fontWeight: 800, lineHeight: 1.25, letterSpacing: "-0.01em", color: c.ink, opacity: k, whiteSpace: "pre-wrap" }, kids);

// A picture that covers the frame, and the pixel box of a detail inside it. With `image_size`
// the detail is a fraction of the PICTURE, so it stays on target when the crop changes from
// 16:9 to 9:16; the crop also slides to keep the detail in view.
export function placePicture(p, W, H) {
  const at = p.at ?? { x: 0.35, y: 0.35, w: 0.3, h: 0.3 };
  const size = p.image_size;
  if (!Array.isArray(size)) return { x: 0, y: 0, w: W, h: H, box: { x: at.x * W, y: at.y * H, w: at.w * W, h: at.h * H } };
  const s = Math.max(W / size[0], H / size[1]);
  const w = size[0] * s;
  const h = size[1] * s;
  const x = Math.min(0, Math.max(W - w, W / 2 - (at.x + at.w / 2) * w));
  const y = Math.min(0, Math.max(H - h, H / 2 - (at.y + at.h / 2) * h));
  return { x, y, w, h, box: { x: x + at.x * w, y: y + at.y * h, w: at.w * w, h: at.h * h } };
}
const pictureNode = (src, pic, c, style) =>
  src ? img(c.asset(src), { position: "absolute", left: px(pic.x), top: px(pic.y), width: px(pic.w), height: px(pic.h), objectFit: "cover", ...style }) : null;

// A label next to a pixel box, kept inside the allowed area (the phone safe zone in 9:16).
function besideBox(text, box, c, k) {
  if (!text) return null;
  const safe = stageBox(c.w, c.h);
  const size = c.u * 1.25;
  const w = Math.min(safe.w, String(text).length * size * 0.66 + size * 1.6);
  const x = Math.max(safe.x, Math.min(safe.x + safe.w - w, box.x + box.w / 2 - w / 2));
  const below = box.y + box.h + size * 3 < safe.y + safe.h;
  const high = size * 1.9;
  const y = Math.max(safe.y, Math.min(safe.y + safe.h - high, below ? box.y + box.h + size * 0.9 : box.y - size * 2.9));
  return div(
    { position: "absolute", left: px(x), top: px(y), width: px(w), boxSizing: "border-box", padding: `${px(size * 0.35)} ${px(size * 0.7)}`, background: c.accent, color: onAccent(c), fontSize: px(size), fontWeight: 800, lineHeight: 1.2, textAlign: "center", borderRadius: px(size * 0.25), opacity: k },
    text,
  );
}
const stroke = (c, w, k) => ({ fill: "none", stroke: c.accent, strokeWidth: r2(w), strokeLinecap: "round", strokeLinejoin: "round", strokeDasharray: "1 1", strokeDashoffset: r4(1 - k), opacity: k > 0 ? 1 : 0 });
const r4 = (v) => Math.round(v * 1e4) / 1e4;
// One loose pen loop: starts high left, overshoots its own start a little.
const loopPath = (x, y, w, h) =>
  `M ${r2(x + w * 0.2)} ${r2(y + h * 0.08)} C ${r2(x + w * 0.62)} ${r2(y - h * 0.12)} ${r2(x + w * 1.04)} ${r2(y + h * 0.1)} ${r2(x + w)} ${r2(y + h * 0.52)} C ${r2(x + w * 0.97)} ${r2(y + h * 1.02)} ${r2(x + w * 0.3)} ${r2(y + h * 1.14)} ${r2(x + w * 0.05)} ${r2(y + h * 0.78)} C ${r2(x - w * 0.1)} ${r2(y + h * 0.4)} ${r2(x + w * 0.14)} ${r2(y + h * 0.02)} ${r2(x + w * 0.44)} ${r2(y - h * 0.03)}`;

// When a second beat (a mark, a wipe, a new version) starts: on its spoken word when the scene
// gives one (item_anchors), else after a short fixed wait.
const beat = (c, i, fallback) => (Number.isFinite(c.cues?.[i]) ? c.cues[i] : fallback);
const beats = (n, c, gap) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(beat(c, i, i ? out[i - 1] + gap : 0));
  return out;
};
const wave = (n, c) => (c.cues ? beats(n, c, c.step) : staggerOffsets(n, { step: c.step }));
const lastOf = (a) => a[a.length - 1] ?? 0;
const DEFAULT_MARK_MS = 550;

// ── code and logs ────────────────────────────────────────────────────────────────────
const TOKEN = /(\/\/.*|#.*)|("[^"]*"|'[^']*'|`[^`]*`)|\b(const|let|function|return|if|else|for|while|import|from|export|async|await|def|class|in|not|true|false|null|None|True|False)\b|\b(\d+(?:\.\d+)?)\b/g;
function codeSpans(line, c) {
  const out = [];
  let from = 0;
  for (const m of String(line).matchAll(TOKEN)) {
    if (m.index > from) out.push(line.slice(from, m.index));
    const style = m[1] ? { color: alpha(c.ink, 0.55) } : m[3] ? { fontWeight: 700 } : { color: c.accent };
    out.push(span(style, m[0]));
    from = m.index + m[0].length;
  }
  out.push(String(line).slice(from));
  return out;
}
function codePanel(p, c, rowOf) {
  const lines = p.lines ?? [];
  const longest = Math.max(12, ...lines.map((l) => String(l).length + 4));
  const head = p.title ? c.u * 2 : 0;
  const size = Math.min(c.u * 1.35, (c.w * 0.94) / (longest * 0.61), (c.h - head - c.u * 1.6) / (lines.length * 1.65));
  return column(
    c,
    {},
    div(
      { ...panelOf(c), width: "100%", padding: `${px(c.u * 0.8)} 0px`, textAlign: "left", fontFamily: c.mono, fontSize: px(size), lineHeight: 1.65, color: c.ink },
      p.title ? div({ padding: `0px ${px(c.u)} ${px(c.u * 0.6)}`, fontSize: px(c.u * 0.85), color: alpha(c.ink, 0.65) }, p.title) : null,
      lines.map((l, i) => rowOf(l, i, size)),
    ),
  );
}
const codeRow = (l, i, size, c, style, inner) =>
  div(
    { position: "relative", overflow: "hidden", whiteSpace: "pre", padding: `0px ${px(c.u)}`, ...style },
    div({ position: "relative", ...inner }, span({ color: alpha(c.ink, 0.4) }, `${String(i + 1).padStart(2, " ")}  `), codeSpans(l, c)),
  );

const card = (c, style, ...kids) => div({ ...panelOf(c), ...style }, ...kids);

// ── the moves ────────────────────────────────────────────────────────────────────────
// settle(p, c): ms from the start until everything is at rest. draw(p, t, c): the tree at t.
// stillUntil(p, c): ms the opening picture stands still before anything moves (default 0).
// frame: true (or a test on the props) = drawn on the whole frame, not in the content region.
// c = { w, h, u, dur, easing, step, cues, words, asset, + theme }
export const MOVES = {
  // entrances
  "rise-in": {
    settle: (p, c) => c.dur * (p.sub ? 1.35 : 1),
    draw(p, t, c) {
      const k = progress(t, 0, c.dur, c.easing);
      const s = progress(t, c.dur * 0.35, c.dur, c.easing);
      const size = fitType(p.text, c.w, c.h * 0.6, { max: c.u * 4.2, lines: 3 });
      return column(
        c,
        {},
        p.eyebrow ? div({ color: c.accent, fontWeight: 800, fontSize: px(c.u * 1.15), marginBottom: px(c.u * 0.8), opacity: k }, p.eyebrow) : null,
        div({ color: c.ink, fontWeight: 800, fontSize: px(size), lineHeight: 1.12, letterSpacing: "-0.02em", opacity: k, transform: `translateY(${px(c.u * 1.6 * (1 - k))})` }, p.text),
        p.sub ? div({ color: alpha(c.ink, 0.8), fontWeight: 500, fontSize: px(c.u * 1.5), lineHeight: 1.35, marginTop: px(c.u), opacity: s, transform: `translateY(${px(c.u * 0.7 * (1 - s))})` }, p.sub) : null,
      );
    },
  },
  "scale-settle": {
    settle: (p, c) => c.dur,
    draw(p, t, c) {
      const k = progress(t, 0, c.dur, c.easing);
      const o = progress(t, 0, c.dur * 0.5);
      const style = { opacity: o, transform: `scale(${r4(lerp(0.92, 1, k))})` };
      if (p.image) return column(c, {}, img(c.asset(p.image), { maxWidth: "100%", maxHeight: "100%", borderRadius: px(c.u * 0.5), ...style }));
      const size = fitType(p.text, c.w * 0.86, c.h * 0.5, { max: c.u * 4, lines: 2 });
      return column(
        c,
        {},
        card(c, { padding: `${px(c.u * 2)} ${px(c.u * 3)}`, ...style }, div({ color: c.accent, fontWeight: 900, fontSize: px(size), lineHeight: 1.1 }, p.text), p.sub ? div({ color: c.ink, fontSize: px(c.u * 1.4), marginTop: px(c.u * 0.7) }, p.sub) : null),
      );
    },
  },
  "mask-reveal": {
    settle: (p, c) => lastOf(wave((p.lines ?? []).length, c)) + c.dur,
    draw(p, t, c) {
      const lines = p.lines ?? [];
      const at = wave(lines.length, c);
      const size = Math.min(...lines.map((l) => fitType(l, c.w, c.h / Math.max(1, lines.length), { max: c.u * 4.6, lines: 1 })));
      return column(
        c,
        {},
        lines.map((l, i) => {
          const k = progress(t, at[i], c.dur, c.easing);
          return div(
            { overflow: "hidden", padding: `${px(size * 0.06)} ${px(size * 0.1)}` },
            div({ color: i === (p.strong ?? -1) ? c.accent : c.ink, fontWeight: 900, fontSize: px(size), lineHeight: 1.16, letterSpacing: "-0.02em", whiteSpace: "nowrap", transform: `translateY(${r2(115 * (1 - k))}%)` }, l),
          );
        }),
      );
    },
  },
  "list-wave": {
    settle: (p, c) => lastOf(wave((p.items ?? []).length, c)) + c.dur,
    draw(p, t, c) {
      const items = p.items ?? [];
      const at = wave(items.length, c);
      const longest = items.reduce((a, b) => (String(b).length > a.length ? String(b) : a), "");
      const size = fitType(longest, c.w * 0.86, (c.h * 0.78) / Math.max(1, items.length) / 1.7, { max: c.u * 2.6, lines: 1 });
      const k0 = progress(t, 0, c.dur, c.easing);
      return column(
        c,
        { alignItems: "flex-start", textAlign: "left" },
        p.title ? div({ color: c.accent, fontWeight: 800, fontSize: px(c.u * 1.5), marginBottom: px(c.u * 1.1), opacity: k0 }, p.title) : null,
        items.map((it, i) => {
          const k = progress(t, at[i], c.dur, c.easing);
          // the first row leads and travels furthest; the rest follow with less
          return div(
            { display: "flex", alignItems: "center", fontSize: px(size), fontWeight: 700, color: c.ink, lineHeight: 1.25, marginBottom: px(size * 0.45), opacity: k, transform: `translateX(${px(-c.u * (i ? 1.1 : 2) * (1 - k))})` },
            div({ width: px(size * 0.32), height: px(size * 0.32), marginRight: px(size * 0.6), background: c.accent, borderRadius: "50%", flexShrink: 0 }),
            span({}, it),
          );
        }),
      );
    },
  },

  // text
  typewriter: {
    // the text sets the length, unless the manifest gives a duration_ms
    settle: (p, c) => (c.dur > 0 ? c.dur : (String(p.text ?? "").length / (p.cps ?? 22)) * 1000),
    draw(p, t, c) {
      const text = String(p.text ?? "");
      const total = this.settle(p, c);
      const n = Math.min(text.length, Math.floor((Math.max(0, t) / (total || 1)) * text.length + 1e-6));
      const done = n >= text.length;
      const size = fitType(text, c.w, c.h, { max: c.u * 2.8, lines: 5, em: 0.62, lead: 1.4 });
      const caretOn = !done || Math.floor((t - total) / 530) % 2 === 0;
      return column(
        c,
        { alignItems: "stretch", textAlign: "left" },
        // the untyped rest is laid out but invisible, so words never jump to the next line
        div(
          { fontFamily: c.mono, fontWeight: 600, fontSize: px(size), lineHeight: 1.4, color: c.ink, whiteSpace: "pre-wrap" },
          span({}, text.slice(0, n)),
          span({ position: "relative" }, span({ position: "absolute", left: px(size * 0.06), top: "0px", width: px(size * 0.1), height: px(size * 1.15), background: c.accent, opacity: caretOn ? 1 : 0 })),
          span({ opacity: 0 }, text.slice(n)),
        ),
      );
    },
  },
  "highlight-sweep": {
    settle: (p, c) => beat(c, 0, DEFAULT_MARK_MS) + c.dur,
    draw(p, t, c) {
      const k = progress(t, beat(c, 0, DEFAULT_MARK_MS), c.dur, c.easing);
      const { size, line } = markLine(p, c, (m) =>
        span({ backgroundImage: `linear-gradient(${alpha(c.accent, 0.42)}, ${alpha(c.accent, 0.42)})`, backgroundRepeat: "no-repeat", backgroundPosition: "0% 78%", backgroundSize: `${r2(100 * k)}% 72%` }, m),
      );
      return column(c, {}, sentence(c, size, progress(t, 0, 260), line));
    },
  },
  "kinetic-caption": {
    settle: (p, c) => lastOf(wordStarts(p, c)) + c.dur,
    draw(p, t, c) {
      const words = String(p.text ?? "").split(/\s+/).filter(Boolean);
      const at = wordStarts(p, c);
      const strong = new Set((p.strong ?? []).map((w) => bare(w)));
      const size = fitType(p.text, c.w, c.h, { max: c.u * 3.8, lines: 4, em: 0.6, lead: 1.3 });
      return column(
        c,
        {},
        div(
          { display: "flex", flexWrap: "wrap", justifyContent: "center", columnGap: px(size * 0.28), fontSize: px(size), fontWeight: 900, lineHeight: 1.22, letterSpacing: "-0.02em" },
          words.map((w, i) => {
            const k = progress(t, at[i], c.dur, c.easing);
            const lead = strong.has(bare(w));
            return span({ display: "inline-block", color: lead ? c.accent : c.ink, opacity: k, transform: `translateY(${px(size * (lead ? 0.4 : 0.22) * (1 - k))})` }, w);
          }),
        ),
      );
    },
  },
  "word-swap": {
    settle: (p, c) => beat(c, 0, 1100) + c.dur,
    draw(p, t, c) {
      const parts = splitMark(p.text, p.mark) ?? [p.text, "", ""];
      const k = progress(t, beat(c, 0, 1100), c.dur, c.easing);
      const size = fitType(p.text, c.w, c.h * 0.4, { max: c.u * 2.6, lines: 2 });
      const word = Math.min(size * 1.9, ...[p.mark, p.to].map((w) => fitType(w, c.w, c.h * 0.3, { max: c.u * 5.4, lines: 1 })));
      const row = { fontWeight: 900, fontSize: px(word), lineHeight: 1.2, whiteSpace: "nowrap" };
      const o = progress(t, 0, 260);
      const side = (s) => (s.trim() ? div({ color: c.ink, fontWeight: 700, fontSize: px(size), lineHeight: 1.3, opacity: o }, s.trim()) : null);
      return column(
        c,
        {},
        side(parts[0]),
        div(
          { position: "relative", overflow: "hidden", width: "100%", opacity: o },
          div({ ...row, color: alpha(c.ink, 0.6), transform: `translateY(${r2(-110 * k)}%)` }, parts[1]),
          div({ ...row, position: "absolute", left: "0px", top: "0px", width: "100%", color: c.accent, transform: `translateY(${r2(110 * (1 - k))}%)` }, p.to),
        ),
        side(parts[2]),
      );
    },
  },

  // emphasis: on a phrase (text + mark), or on a detail of the picture (at)
  "circle-mark": {
    frame: (p) => !!p.at,
    settle: (p, c) => (p.at ? 0 : beat(c, 0, DEFAULT_MARK_MS)) + c.dur * (p.label ? 1.25 : 1),
    textFrom: (p, c) => (p.at ? c.dur * 0.75 : 0),
    draw(p, t, c) {
      if (p.at) {
        const pic = placePicture(p, c.w, c.h);
        const b = pic.box;
        const g = { x: b.x - b.w * 0.1, y: b.y - b.h * 0.1, w: b.w * 1.2, h: b.h * 1.2 };
        return div(
          fill,
          pictureNode(p.image, pic, c),
          svg(c.w, c.h, {}, shape("path", { d: loopPath(g.x, g.y, g.w, g.h), pathLength: 1 }, stroke(c, c.u * 0.32, progress(t, 0, c.dur, c.easing)))),
          besideBox(p.label, { x: g.x, y: g.y, w: g.w, h: g.h * 1.08 }, c, progress(t, c.dur * 0.75, c.dur * 0.5)),
        );
      }
      const k = progress(t, beat(c, 0, DEFAULT_MARK_MS), c.dur, c.easing);
      const { size, line } = markLine(p, c, (m, fs) => markedPhrase(m, fs, (w, h) => shape("path", { d: loopPath(0, 0, w, h), pathLength: 1 }, stroke(c, fs * 0.075, k)), { dx: 0.09, top: -0.14, h: 1.28 }));
      return column(c, {}, sentence({ ...c }, size * 0.94, progress(t, 0, 260), line));
    },
  },
  "underline-draw": {
    frame: (p) => !!p.at,
    settle: (p, c) => (p.at ? 0 : beat(c, 0, DEFAULT_MARK_MS)) + c.dur,
    draw(p, t, c) {
      const curve = (x, y, w, h) => `M ${r2(x)} ${r2(y + h * 0.55)} C ${r2(x + w * 0.3)} ${r2(y)} ${r2(x + w * 0.62)} ${r2(y + h)} ${r2(x + w)} ${r2(y + h * 0.35)}`;
      if (p.at) {
        const pic = placePicture(p, c.w, c.h);
        const b = pic.box;
        return div(fill, pictureNode(p.image, pic, c), svg(c.w, c.h, {}, shape("path", { d: curve(b.x, b.y + b.h, b.w, c.u * 0.8), pathLength: 1 }, stroke(c, c.u * 0.36, progress(t, 0, c.dur, c.easing)))));
      }
      const k = progress(t, beat(c, 0, DEFAULT_MARK_MS), c.dur, c.easing);
      const { size, line } = markLine(p, c, (m, fs) => markedPhrase(m, fs, (w, h) => shape("path", { d: curve(0, 0, w, h), pathLength: 1 }, stroke(c, fs * 0.09, k)), { dx: 0.01, top: 1.08, h: 0.2 }));
      return column(c, {}, sentence(c, size, progress(t, 0, 260), line));
    },
  },
  "arrow-point": {
    frame: true,
    settle: (p, c) => c.dur * 1.1,
    draw(p, t, c) {
      const pic = placePicture(p, c.w, c.h);
      const b = pic.box;
      const safe = stageBox(c.w, c.h);
      const label = String(p.label ?? "");
      const size = c.u * 1.45;
      const lw = Math.min(safe.w * 0.6, label.length * size * 0.58 + size * 1.4);
      const lh = size * 1.9;
      // Beside the detail when the frame is wide, above or below it when it is tall.
      const upright = p.from === "above" || p.from === "below" || (!p.from && c.h > c.w);
      const fromLeft = p.from ? p.from === "left" : b.x + b.w / 2 > c.w / 2;
      const room = b.y - lh - c.u * (upright ? 4.6 : 3) >= safe.y;
      const up = p.from === "above" || (p.from !== "below" && room);
      const [mx, my] = [b.x + b.w / 2, b.y + b.h / 2];
      const within = (v, lo, len, own) => Math.max(lo, Math.min(lo + len - own, v));
      const gap = c.u * (upright ? 4.6 : 3);
      const ly = within(up ? b.y - lh - gap : b.y + b.h + gap, safe.y, safe.h, lh);
      // the edge of the safe area may shorten the arrow: then the label also moves under it, or it lies flat
      const reach = Math.min(c.u * 3.2, Math.max(0, up ? b.y - ly - lh : ly - b.y - b.h) * 0.6);
      const lx = within(upright ? mx - lw / 2 - reach : fromLeft ? b.x - lw - c.u * 6 : b.x + b.w + c.u * 6, safe.x, safe.w, lw);
      const x0 = lx + lw / 2;
      const y0 = up ? ly + lh + c.u * 0.4 : ly - c.u * 0.4;
      const side = fromLeft ? b.x - c.u * 0.6 : b.x + b.w + c.u * 0.6;
      const [x1, y1] = upright ? [mx, up ? b.y - c.u * 0.5 : b.y + b.h + c.u * 0.5] : [side, my];
      // the curve arrives square to the edge it points at
      const [qx, qy] = upright ? [x1, (y0 + y1) / 2] : [x0, y1];
      const turn = upright ? (up ? 90 : -90) : fromLeft ? 0 : 180;
      const head = c.u * 0.95;
      const k = progress(t, c.dur * 0.1, c.dur, c.easing);
      const tip = progress(t, c.dur * 0.85, c.dur * 0.25);
      const o = progress(t, 0, c.dur * 0.4);
      return div(
        fill,
        pictureNode(p.image, pic, c),
        svg(
          c.w,
          c.h,
          {},
          shape("path", { d: `M ${r2(x0)} ${r2(y0)} Q ${r2(qx)} ${r2(qy)} ${r2(x1)} ${r2(y1)}`, pathLength: 1 }, stroke(c, c.u * 0.34, k)),
          shape("path", { d: `M ${r2(-head)} ${r2(-head * 0.75)} L 0 0 L ${r2(-head)} ${r2(head * 0.75)}`, transform: `translate(${r2(x1)} ${r2(y1)}) rotate(${turn})`, pathLength: 1 }, { ...stroke(c, c.u * 0.34, 1), opacity: tip }),
        ),
        label ? div({ position: "absolute", left: px(lx), top: px(ly), width: px(lw), height: px(lh), display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center", background: c.accent, color: onAccent(c), fontWeight: 800, fontSize: px(size), lineHeight: 1.1, borderRadius: px(size * 0.25), opacity: o }, label) : null,
      );
    },
  },
  "zoom-to-detail": {
    frame: true,
    stillUntil: (p, c) => beat(c, 0, 700),
    settle: (p, c) => beat(c, 0, 700) + c.dur * 1.2,
    textFrom: (p, c) => beat(c, 0, 700) + c.dur * 0.8,
    draw(p, t, c) {
      const pic = placePicture(p, c.w, c.h);
      const b = pic.box;
      const at = beat(c, 0, 700);
      const k = progress(t, at, c.dur, c.easing);
      const s1 = Math.max(1, Math.min(p.max_zoom ?? 3, (c.w * 0.56) / b.w, (c.h * 0.5) / b.h));
      const s = lerp(1, s1, k);
      // the picture always covers the frame, even when the detail is near an edge
      const target = (q, size, lo, len) => Math.min(-lo * s1, Math.max(size - (lo + len) * s1, size / 2 - q * s1));
      const x = lerp(0, target(b.x + b.w / 2, c.w, pic.x, pic.w), k);
      const y = lerp(0, target(b.y + b.h / 2, c.h, pic.y, pic.h), k);
      const f = progress(t, at + c.dur * 0.8, c.dur * 0.4);
      const z = { x: b.x * s + x, y: b.y * s + y, w: b.w * s, h: b.h * s };
      return div(
        { ...fill, overflow: "hidden" },
        div({ ...fill, transformOrigin: "0px 0px", transform: `translate(${px(x)}, ${px(y)}) scale(${r4(s)})` }, pictureNode(p.image, pic, c)),
        div({ position: "absolute", left: px(z.x), top: px(z.y), width: px(z.w), height: px(z.h), boxSizing: "border-box", border: `${px(c.u * 0.22)} solid ${c.accent}`, borderRadius: px(c.u * 0.4), opacity: f }),
        besideBox(p.label, z, c, f),
      );
    },
  },
  "spotlight-dim": {
    frame: true,
    settle: (p, c) => c.dur * 1.2,
    textFrom: (p, c) => c.dur * 0.7,
    draw(p, t, c) {
      const pic = placePicture(p, c.w, c.h);
      const b = pic.box;
      const k = progress(t, 0, c.dur, c.easing);
      const pad = lerp(c.u * 3, c.u * 0.5, k);
      const [x, y, w, h] = [b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2];
      const r = Math.min(c.u * 0.6, w / 2, h / 2);
      const hole = `M ${r2(x + r)} ${r2(y)} h ${r2(w - 2 * r)} a ${r2(r)} ${r2(r)} 0 0 1 ${r2(r)} ${r2(r)} v ${r2(h - 2 * r)} a ${r2(r)} ${r2(r)} 0 0 1 ${r2(-r)} ${r2(r)} h ${r2(-(w - 2 * r))} a ${r2(r)} ${r2(r)} 0 0 1 ${r2(-r)} ${r2(-r)} v ${r2(-(h - 2 * r))} a ${r2(r)} ${r2(r)} 0 0 1 ${r2(r)} ${r2(-r)} Z`;
      return div(
        fill,
        pictureNode(p.image, pic, c),
        svg(c.w, c.h, {}, shape("path", { d: `M 0 0 H ${r2(c.w)} V ${r2(c.h)} H 0 Z ${hole}` }, { fillRule: "evenodd", fill: "#05070b", opacity: r4(0.76 * k) })),
        besideBox(p.label, { x, y, w, h }, c, progress(t, c.dur * 0.7, c.dur * 0.5)),
      );
    },
  },

  // comparison
  "before-after-wipe": {
    frame: true,
    stillUntil: (p, c) => beat(c, 0, 1100),
    settle: (p, c) => beat(c, 0, 1100) + c.dur,
    draw(p, t, c) {
      const k = progress(t, beat(c, 0, 1100), c.dur, c.easing);
      const x = c.w * k;
      const cover = { ...fill, objectFit: "cover" };
      const lineOn = k > 0 && k < 1 ? 1 : 0;
      return div(
        { ...fill, overflow: "hidden" },
        img(c.asset(p.before_image), cover),
        div({ ...fill, clipPath: `inset(0px ${px(c.w - x)} 0px 0px)` }, img(c.asset(p.after_image), cover)),
        div({ position: "absolute", left: px(x - c.u * 0.12), top: "0px", width: px(c.u * 0.24), height: "100%", background: c.accent, opacity: lineOn }),
        cornerLabel(p.after_label ?? "After", c, progress(k, 0.35, 0.25), true),
        cornerLabel(p.before_label ?? "Before", c, 1 - progress(k, 0.05, 0.25), false),
      );
    },
  },
  "side-by-side": {
    settle: (p, c) => beat(c, 0, 700) + c.dur + (p.winner ? c.dur : 0),
    draw(p, t, c) {
      const tall = c.h > c.w;
      const at = [0, beat(c, 0, 700)];
      const judged = p.winner ? progress(t, at[1] + c.dur, c.dur, c.easing) : 0;
      const gap = c.u * 1.2;
      const pane = (d, i, side) => {
        const k = progress(t, at[i], c.dur, c.easing);
        const wins = p.winner === side;
        const move = (i ? 1 : -1) * c.u * 1.4 * (1 - k);
        const w = tall ? c.w : (c.w - gap) / 2;
        const h = tall ? (c.h - gap) / 2 : c.h;
        const pic = d?.image ? img(c.asset(d.image), { width: "100%", height: px(h * (d.text ? 0.5 : 0.72)), objectFit: "cover", borderRadius: px(c.u * 0.35), marginBottom: px(c.u * 0.7) }) : null;
        return card(
          c,
          {
            position: "relative", width: px(w), height: px(h), padding: px(c.u * 1.2), display: "flex", flexDirection: "column", justifyContent: "center", textAlign: "left",
            opacity: r4(k * (p.winner && !wins ? lerp(1, 0.55, judged) : 1)),
            transform: tall ? `translateY(${px(move)})` : `translateX(${px(move)})`,
            ...(wins && judged > 0 ? { border: `${px(c.u * 0.18)} solid ${alpha(c.accent, judged)}` } : {}),
          },
          pic,
          div({ color: wins ? c.accent : alpha(c.ink, 0.75), fontWeight: 800, fontSize: px(c.u * 1.3), marginBottom: px(c.u * 0.4) }, d?.title),
          d?.text ? div({ color: c.ink, fontWeight: 700, lineHeight: 1.25, fontSize: px(fitType(d.text, w - c.u * 2.4, h * (d.image ? 0.25 : 0.6), { max: c.u * 2, lines: 5 })) }, d.text) : null,
        );
      };
      return div({ ...fill, display: "flex", flexDirection: tall ? "column" : "row", justifyContent: "space-between" }, pane(p.left, 0, "left"), pane(p.right, 1, "right"));
    },
  },
  "cross-dissolve": {
    frame: true,
    stillUntil: (p, c) => beat(c, 0, 1100),
    settle: (p, c) => beat(c, 0, 1100) + c.dur,
    draw(p, t, c) {
      const k = progress(t, beat(c, 0, 1100), c.dur, c.easing);
      const cover = { ...fill, objectFit: "cover" };
      return div(
        { ...fill, overflow: "hidden" },
        img(c.asset(p.before_image), cover),
        img(c.asset(p.after_image), { ...cover, opacity: r4(k) }),
        cornerLabel(p.before_label ?? "Before", c, 1 - progress(k, 0.2, 0.3), false),
        cornerLabel(p.after_label ?? "After", c, progress(k, 0.5, 0.3), true),
      );
    },
  },
  "version-stack": {
    settle: (p, c) => lastOf(beats((p.versions ?? []).length, c, c.step)) + c.dur,
    textFrom: (p, c) => lastOf(beats((p.versions ?? []).length, c, c.step)),
    draw(p, t, c) {
      const vs = p.versions ?? [];
      const at = beats(vs.length, c, c.step);
      const w = Math.min(c.w * (c.h > c.w ? 1 : 0.82), c.h * 1.35);
      const h = Math.min(c.h * 0.68, w * (c.h > c.w ? 0.8 : 0.62));
      const lift = Math.min(c.u * 1.9, (c.h - h) / Math.max(1, vs.length));
      return column(
        c,
        {},
        div(
          { position: "relative", width: px(w), height: px(h), marginTop: px(lift * (vs.length - 1)) },
          vs.map((v, i) => {
            const k = progress(t, at[i], c.dur, c.easing);
            // how far newer versions have pushed this one back
            const back = at.slice(i + 1).reduce((a, s) => a + progress(t, s, c.dur, c.easing), 0);
            return div(
              {
                position: "absolute", left: "0px", top: "0px", width: "100%", height: "100%", boxSizing: "border-box", overflow: "hidden", borderRadius: px(c.u * 0.5),
                background: c.bg, border: `${px(c.u * 0.1)} solid ${back < 0.5 ? c.accent : alpha(c.ink, 0.3)}`,
                transformOrigin: "50% 0%", opacity: k,
                transform: `translateY(${px(-lift * back + c.u * 3 * (1 - k))}) scale(${r4(1 - 0.06 * back)})`,
              },
              v.image ? img(c.asset(v.image), { ...fill, objectFit: "cover" }) : null,
              div(
                { ...fill, boxSizing: "border-box", padding: px(c.u * 1.1), display: "flex", flexDirection: "column", justifyContent: "space-between", textAlign: "left", opacity: r4(1 - 0.75 * clamp01(back)) },
                div({}, span({ background: c.accent, color: onAccent(c), fontWeight: 800, fontSize: px(c.u * 1.1), padding: `${px(c.u * 0.2)} ${px(c.u * 0.6)}`, borderRadius: px(c.u * 0.25) }, v.label)),
                v.text ? div({ color: c.ink, fontWeight: 800, lineHeight: 1.15, fontSize: px(fitType(v.text, w - c.u * 2.2, h * 0.55, { max: c.u * 2.6, lines: 3 })) }, v.text) : null,
              ),
            );
          }),
        ),
      );
    },
  },

  // data and diagrams
  "line-draw": {
    settle: (p, c) => c.dur * 1.25,
    draw(p, t, c) {
      const pts = p.points ?? [];
      const top = p.title ? c.u * 3 : c.u * 1.5;
      const last = `${pts[pts.length - 1]?.value ?? ""}${p.unit ?? ""}`;
      const x0 = c.u * 1.6;
      const box = { x: x0, y: top + c.u * 1.6, w: c.w - x0 - c.u * (1.4 + last.length * 1.25), h: c.h - top - c.u * 4.2 };
      const tick = Math.min(c.u, ((box.w / Math.max(1, pts.length - 1)) * 0.92) / (0.62 * Math.max(1, ...pts.map((q) => String(q.label ?? "").length))));
      const max = p.max ?? Math.max(1e-9, ...pts.map((q) => +q.value || 0));
      const xy = pts.map((q, i) => [box.x + (pts.length > 1 ? i / (pts.length - 1) : 0) * box.w, box.y + box.h * (1 - (+q.value || 0) / max)]);
      const k = progress(t, 0, c.dur, c.easing);
      const end = progress(t, c.dur * 0.9, c.dur * 0.35);
      const [ex, ey] = xy[xy.length - 1] ?? [0, 0];
      return div(
        fill,
        p.title ? div({ position: "absolute", left: "0px", top: "0px", color: c.ink, fontWeight: 800, fontSize: px(c.u * 1.5) }, p.title) : null,
        svg(
          c.w,
          c.h,
          {},
          [0, 0.5, 1].map((g) => shape("line", { x1: r2(box.x), x2: r2(box.x + box.w), y1: r2(box.y + box.h * g), y2: r2(box.y + box.h * g) }, { stroke: alpha(c.ink, g === 1 ? 0.5 : 0.14), strokeWidth: r2(c.u * 0.08) })),
          shape("path", { d: xy.map(([x, y], i) => `${i ? "L" : "M"} ${r2(x)} ${r2(y)}`).join(" "), pathLength: 1 }, stroke(c, c.u * 0.32, k)),
          shape("circle", { cx: r2(ex), cy: r2(ey), r: r2(c.u * 0.45 * end) }, { fill: c.accent }),
        ),
        pts.map((q, i) =>
          q.label ? div({ position: "absolute", left: px(xy[i][0] - c.u * 3), top: px(box.y + box.h + c.u * 0.6), width: px(c.u * 6), textAlign: "center", color: alpha(c.ink, 0.75), fontWeight: 600, fontSize: px(tick), whiteSpace: "nowrap" }, q.label) : null,
        ),
        // the last value is the point of the chart: it arrives when the line gets there
        div({ position: "absolute", left: px(ex + c.u * 0.9), top: px(ey - c.u * 1.2), color: c.accent, fontWeight: 900, fontSize: px(c.u * 1.9), whiteSpace: "nowrap", opacity: end }, last),
      );
    },
  },
  "step-chain": {
    settle: (p, c) => lastOf(beats((p.steps ?? []).length, c, c.step)) + c.dur,
    draw(p, t, c) {
      const steps = p.steps ?? [];
      const n = Math.max(1, steps.length);
      const at = beats(steps.length, c, c.step);
      const down = c.h > c.w * 0.8;
      const link = down ? Math.min(c.u * 2.6, (c.h / n) * 0.3) : Math.min(c.u * 3.2, (c.w / n) * 0.22);
      const w = down ? c.w * 0.86 : (c.w - link * (n - 1)) / n;
      const h = down ? Math.min(c.u * 5, (c.h - link * (n - 1)) / n) : Math.min(c.h * 0.6, c.u * 7);
      const total = down ? h * n + link * (n - 1) : h;
      const longest = steps.reduce((a, b) => (String(b).length > a.length ? String(b) : a), "");
      const size = fitType(longest, w - c.u * (down ? 6 : 1.8), h * 0.55, { max: c.u * 1.8, lines: down ? 2 : 3 });
      return div(
        fill,
        steps.map((s, i) => {
          const k = progress(t, at[i], c.dur, c.easing);
          const x = down ? (c.w - w) / 2 : i * (w + link);
          const y = (c.h - total) / 2 + (down ? i * (h + link) : 0);
          // the arrow into step i finishes as step i arrives: the link is the cause
          const a = i ? progress(t, Math.max(at[i - 1], at[i] - c.dur * 0.6), c.dur * 0.8, "in-out-cubic") : 0;
          const now = i === steps.length - 1 ? k : k * (1 - progress(t, at[i + 1], c.dur));
          const [sx, sy, dx, dy] = down ? [c.w / 2, y - link + c.u * 0.2, 0, link - c.u * 0.4] : [x - link + c.u * 0.2, c.h / 2, link - c.u * 0.4, 0];
          const hd = c.u * 0.5;
          const [ex, ey] = [sx + dx, sy + dy];
          const headPath = down ? `M ${r2(ex - hd)} ${r2(ey - hd)} L ${r2(ex)} ${r2(ey)} L ${r2(ex + hd)} ${r2(ey - hd)}` : `M ${r2(ex - hd)} ${r2(ey - hd)} L ${r2(ex)} ${r2(ey)} L ${r2(ex - hd)} ${r2(ey + hd)}`;
          return [
            i ? svg(c.w, c.h, {}, shape("path", { d: `M ${r2(sx)} ${r2(sy)} L ${r2(ex)} ${r2(ey)}`, pathLength: 1 }, stroke(c, c.u * 0.2, a)), shape("path", { d: headPath, pathLength: 1 }, { ...stroke(c, c.u * 0.2, 1), opacity: progress(a, 0.75, 0.25) })) : null,
            card(
              c,
              { position: "absolute", left: px(x), top: px(y), width: px(w), height: px(h), padding: px(c.u * 0.8), display: "flex", flexDirection: down ? "row" : "column", alignItems: "center", justifyContent: down ? "flex-start" : "center", textAlign: down ? "left" : "center", opacity: k, transform: `scale(${r4(lerp(0.94, 1, k))})`, borderColor: now > 0.5 ? c.accent : alpha(c.ink, 0.18) },
              div({ color: c.accent, fontWeight: 900, fontSize: px(c.u * 1.5), ...(down ? { width: px(c.u * 2.6), flexShrink: 0 } : { marginBottom: px(c.u * 0.4) }) }, String(i + 1)),
              div({ color: c.ink, fontWeight: 700, fontSize: px(size), lineHeight: 1.2 }, s),
            ),
          ];
        }),
      );
    },
  },

  // screens and code
  "code-reveal": {
    settle: (p, c) => lastOf(beats((p.lines ?? []).length, c, c.step)) + c.dur,
    draw(p, t, c) {
      const at = beats((p.lines ?? []).length, c, c.step);
      return codePanel(p, c, (l, i, size) => {
        const k = progress(t, at[i], c.dur, c.easing);
        return codeRow(l, i, size, c, {}, { opacity: k, transform: `translateY(${r2(70 * (1 - k))}%)` });
      });
    },
  },
  "line-focus": {
    settle: (p, c) => beat(c, 0, 900) + c.dur,
    draw(p, t, c) {
      const [a, b] = [p.focus?.[0] ?? 1, p.focus?.[1] ?? p.focus?.[0] ?? 1];
      const k = progress(t, beat(c, 0, 900), c.dur, c.easing);
      const o = progress(t, 0, 260);
      return div(
        { ...fill, opacity: o },
        codePanel(p, c, (l, i, size) => {
          const on = i + 1 >= a && i + 1 <= b;
          return codeRow(l, i, size, c, on ? { background: alpha(c.accent, 0.18 * k), boxShadow: `inset ${px(c.u * 0.24)} 0px 0px ${alpha(c.accent, k)}` } : {}, { opacity: on ? 1 : r4(lerp(1, 0.35, k)) });
        }),
      );
    },
  },
  "log-scroll": {
    settle: (p, c) => c.dur + 250,
    textFrom: (p, c) => c.dur * 0.92,
    draw(p, t, c) {
      const lines = p.lines ?? [];
      const total = Math.max(lines.length, p.count ?? 60);
      const size = Math.min(c.u * 1.05, (c.w * 0.92) / (Math.max(20, ...lines.map((l) => String(l).length)) * 0.61));
      const row = size * 1.6;
      const finalH = p.final ? c.u * 3 : 0;
      const viewH = c.h - finalH - c.u * 0.8;
      const k = progress(t, 0, c.dur, c.easing);
      const scroll = Math.max(0, total * row - viewH + c.u) * k;
      const first = Math.max(0, Math.floor(scroll / row) - 1);
      const rows = [];
      for (let i = first; i < Math.min(total, first + Math.ceil(viewH / row) + 3); i++)
        rows.push(div({ position: "absolute", left: px(c.u), top: px(i * row - scroll + c.u * 0.5), whiteSpace: "pre", color: alpha(c.ink, 0.72) }, lines.length ? String(lines[i % lines.length]).replace("{n}", String(i + 1).padStart(String(total).length, "0")) : ""));
      const f = progress(t, c.dur * 0.92, 250 + c.dur * 0.08);
      return div(
        { ...fill, fontFamily: c.mono, fontSize: px(size) },
        card(c, { position: "absolute", left: "0px", top: "0px", width: "100%", height: px(viewH), overflow: "hidden" }, rows),
        p.final ? div({ position: "absolute", left: "0px", bottom: "0px", width: "100%", height: px(finalH), boxSizing: "border-box", display: "flex", alignItems: "center", padding: `0px ${px(c.u)}`, background: c.accent, color: onAccent(c), borderRadius: px(c.u * 0.4), fontWeight: 700, fontSize: px(fitType(p.final, c.w - c.u * 2, finalH * 0.6, { max: c.u * 1.4, lines: 1, em: 0.61 })), opacity: f, transform: `translateY(${px(c.u * 0.6 * (1 - f))})` }, p.final) : null,
      );
    },
  },
  "comment-cards": {
    settle: (p, c) => lastOf(beats((p.comments ?? []).length, c, c.step)) + c.dur,
    draw(p, t, c) {
      const list = p.comments ?? [];
      const at = beats(list.length, c, c.step);
      const w = Math.min(c.w, c.u * 26);
      const rowH = c.h / Math.max(1, list.length);
      const longest = Math.max(1, ...list.map((m) => String(m.text ?? "").length));
      const size = Math.min(c.u * 1.35, Math.sqrt(((w - c.u * 5) * Math.max(c.u, rowH - c.u * 4)) / (longest * 0.75)));
      return column(
        c,
        {},
        list.map((m, i) => {
          const k = progress(t, at[i], c.dur, c.easing);
          return card(
            c,
            { width: px(w), display: "flex", textAlign: "left", padding: px(c.u * 0.8), marginBottom: i < list.length - 1 ? px(c.u * 0.7) : "0px", opacity: k, transform: `translateY(${px(c.u * 1.2 * (1 - k))}) scale(${r4(lerp(0.97, 1, k))})` },
            div({ width: px(c.u * 2.2), height: px(c.u * 2.2), borderRadius: "50%", background: c.accent, color: onAccent(c), display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, fontSize: px(c.u * 0.95), flexShrink: 0, marginRight: px(c.u * 0.8) }, initials(m.author)),
            div({}, div({ color: alpha(c.ink, 0.72), fontWeight: 700, fontSize: px(c.u * 0.95), marginBottom: px(c.u * 0.2) }, m.author), div({ color: c.ink, fontWeight: 600, fontSize: px(size), lineHeight: 1.3 }, m.text)),
          );
        }),
      );
    },
  },
  "cursor-tap": {
    settle: (p, c) => beat(c, 0, 300 + c.dur) + 450,
    draw(p, t, c) {
      const tap = beat(c, 0, 300 + c.dur);
      const w = Math.min(c.w * 0.8, c.u * 26);
      const h = Math.min(c.h * 0.8, c.u * (c.h > c.w ? 18 : 15));
      const x0 = (c.w - w) / 2;
      const y0 = (c.h - h) / 2;
      const bw = Math.min(w * 0.7, Math.max(String(p.button).length, String(p.result ?? "").length) * c.u * 0.85 + c.u * 3);
      const bh = c.u * 3;
      const target = [x0 + w / 2 + bw * 0.4, y0 + h * 0.58 + bh * 0.62];
      const k = progress(t, Math.max(0, tap - c.dur), Math.min(c.dur, tap), c.easing); // there by the tap, however early
      const press = progress(t, tap, 90) * (1 - progress(t, tap + 90, 160));
      const ring = progress(t, tap, 450);
      const done = progress(t, tap + 120, 220);
      const cx = lerp(x0 + w * 0.96, target[0], k);
      const cy = lerp(y0 + h * 1.02, target[1], k);
      const s = c.u * 1.9;
      const btn = { position: "absolute", left: "0px", top: "0px", width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: px(c.u * 0.6), fontWeight: 800, fontSize: px(c.u * 1.35), boxSizing: "border-box" };
      return div(
        fill,
        card(c, { position: "absolute", left: px(x0), top: px(y0), width: px(w), height: px(h) }, div({ position: "absolute", left: "7%", top: px(h * 0.1), width: "86%", height: px(h * 0.42), display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center", color: c.ink, fontWeight: 800, fontSize: px(fitType(p.title, w * 0.86, h * 0.3, { max: c.u * 2, lines: 2 })) }, p.title)),
        div(
          { position: "absolute", left: px(x0 + (w - bw) / 2), top: px(y0 + h * 0.58), width: px(bw), height: px(bh), transform: `scale(${r4(1 - 0.05 * press)})` },
          div({ ...btn, background: alpha(c.ink, 0.12), border: `${px(c.u * 0.1)} solid ${alpha(c.ink, 0.45)}`, color: c.ink, opacity: r4(1 - done) }, p.button),
          div({ ...btn, background: c.accent, color: onAccent(c), opacity: done }, p.result ?? p.button),
        ),
        svg(c.w, c.h, {}, shape("circle", { cx: r2(target[0]), cy: r2(target[1]), r: r2(c.u * (0.4 + 2.4 * ring)) }, { fill: "none", stroke: c.accent, strokeWidth: r2(c.u * 0.18), opacity: ring > 0 ? r4(1 - ring) : 0 })),
        svg(c.w, c.h, {}, shape("path", { d: `M ${r2(cx)} ${r2(cy)} l 0 ${r2(s)} l ${r2(s * 0.27)} ${r2(-s * 0.24)} l ${r2(s * 0.19)} ${r2(s * 0.42)} l ${r2(s * 0.19)} ${r2(-s * 0.09)} l ${r2(-s * 0.19)} ${r2(-s * 0.4)} l ${r2(s * 0.36)} ${r2(-s * 0.03)} Z` }, { fill: "#ffffff", stroke: "#0b0b0f", strokeWidth: r2(c.u * 0.1), strokeLinejoin: "round", opacity: progress(t, 0, 200) })),
      );
    },
  },
};

const initials = (name) => String(name ?? "?").trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join("");
const bare = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
// Real word times when the scene has them, else an even speaking pace (about 160 words a minute).
function wordStarts(p, c) {
  const n = String(p.text ?? "").split(/\s+/).filter(Boolean).length;
  return Array.from({ length: n }, (_, i) => (Number.isFinite(c.words?.[i]) ? c.words[i] : i * 375));
}
// A phrase with a drawing pinned to it. The glyph width is estimated, the drawing is stretched
// to the real box, so a small estimate error only changes the pen loop by a hair.
function markedPhrase(text, fs, drawing, { dx, top, h }) {
  const w = Math.max(1, String(text).length * fs * 0.56) * (1 + dx * 2);
  const hh = fs * h;
  return span(
    { position: "relative", display: "inline-block", whiteSpace: "nowrap" },
    text,
    node("svg", { viewBox: `0 0 ${r2(w)} ${r2(hh)}`, preserveAspectRatio: "none" }, { position: "absolute", left: `${r2(-dx * 100)}%`, top: px(fs * top), width: `${r2(100 + dx * 200)}%`, height: px(hh), overflow: "visible" }, [drawing(w, hh)]),
  );
}
function cornerLabel(text, c, k, accent) {
  const safe = stageBox(c.w, c.h);
  return div(
    { position: "absolute", left: px(safe.x), top: px(safe.y), background: accent ? c.accent : "#0b0e14", color: accent ? onAccent(c) : "#f4f5f7", fontWeight: 800, fontSize: px(c.u * 1.4), padding: `${px(c.u * 0.35)} ${px(c.u * 0.8)}`, borderRadius: px(c.u * 0.3), opacity: r4(k) },
    text,
  );
}

// ── exits: a transform on the finished drawing, always simpler and shorter than the entrance ──
export const EXITS = {
  "fade-out": (k) => ({ opacity: r4(1 - k) }),
  "lift-out": (k, c) => ({ opacity: r4(1 - k), transform: `translateY(${px(-c.u * 1.4 * k)})` }),
  // the lead stays on screen, small, as the reference for what comes next
  "shrink-to-corner": (k) => ({ transformOrigin: "0px 0px", transform: `scale(${r4(lerp(1, 0.36, k))})` }),
};
export const EXITS_THAT_STAY = new Set(["shrink-to-corner"]);

// ── transitions between two scenes ───────────────────────────────────────────────────
// Styles for the outgoing picture (its last frame, frozen), the incoming scene, and an optional
// cover. They play inside the first moments of the incoming scene, so the cut stays on its beat
// and the film keeps its length.
export const TRANSITIONS = {
  "push-slide": (k, { direction = "left", easing = "in-out-cubic" } = {}) => {
    const e = progress(k, 0, 1, easing);
    const axis = direction === "up" || direction === "down" ? "Y" : "X";
    const sign = direction === "right" || direction === "down" ? 1 : -1;
    return { out: { transform: `translate${axis}(${r2(sign * 100 * e)}%)` }, in: { transform: `translate${axis}(${r2(-sign * 100 * (1 - e))}%)` } };
  },
  "panel-wipe": (k, { direction = "left", easing = "in-out-cubic", accent = "#ffd24a" } = {}) => {
    const e = progress(k, 0, 1, easing);
    // a band 40 percent of the frame wide crosses; the new scene is uncovered behind it
    const lead = lerp(0, 140, e);
    const [a, b] = [Math.max(0, lead - 40), Math.min(100, lead)];
    const inset = (from, to) =>
      direction === "right" ? `inset(0% ${r2(100 - to)}% 0% ${r2(from)}%)` : direction === "left" ? `inset(0% ${r2(from)}% 0% ${r2(100 - to)}%)` : direction === "down" ? `inset(${r2(from)}% 0% ${r2(100 - to)}% 0%)` : `inset(${r2(100 - to)}% 0% ${r2(from)}% 0%)`;
    return { out: {}, in: { clipPath: inset(0, a) }, cover: { background: accent, clipPath: inset(a, b) } };
  },
  "colour-dip": (k, { colour = "#05070b", easing = "in-out-sine" } = {}) => ({
    out: { opacity: k < 0.5 ? 1 : 0 },
    in: { opacity: k < 0.5 ? 0 : 1 },
    cover: { background: colour, opacity: r4(k < 0.5 ? progress(k, 0, 0.5, easing) : 1 - progress(k, 0.5, 0.5, easing)) },
  }),
  "zoom-through": (k, { easing = "in-out-cubic" } = {}) => {
    const e = progress(k, 0, 1, easing);
    return { out: { opacity: r4(1 - progress(k, 0.35, 0.4)), transform: `scale(${r4(lerp(1, 1.9, e))})` }, in: { opacity: r4(progress(k, 0.3, 0.4)), transform: `scale(${r4(lerp(0.72, 1, e))})` }, inOnTop: false };
  },
};

// ── one animation, ready to place in a frame ─────────────────────────────────────────
// Merge a manifest entry with its catalogue defaults. `find(slug)` returns a catalogue entry.
export function resolveSpec(anim, find) {
  const m = find(anim.move);
  const x = anim.exit ? find(anim.exit) : null;
  return {
    slug: anim.move,
    props: anim.props ?? {},
    region: anim.region ?? "full",
    dur: anim.duration_ms ?? m.duration_ms,
    easing: anim.easing ?? m.easing,
    step: m.stagger_ms ?? 120,
    hold: anim.hold_ms ?? null,
    exit: x ? { slug: anim.exit, dur: x.duration_ms, easing: x.easing } : null,
  };
}
const isFrame = (spec) => {
  const f = MOVES[spec.slug]?.frame;
  return typeof f === "function" ? f(spec.props) : !!f;
};
export const usesWholeFrame = isFrame;

function contextOf(spec, frame) {
  const { width: W, height: H } = frame;
  const box = isFrame(spec) ? { x: 0, y: 0, w: W, h: H } : stageBox(W, H, spec.region);
  return {
    box,
    c: {
      ...themeOf(frame.brand, { onMedia: frame.onMedia }),
      asset: frame.asset ?? ((p) => p),
      cues: frame.cues,
      words: frame.words,
      u: W > H ? W * 0.022 : W * 0.036,
      w: box.w,
      h: box.h,
      dur: spec.dur,
      easing: spec.easing,
      step: spec.step,
    },
  };
}
// frame = { width, height, brand, onMedia, asset, cues, words }
export function settleOf(spec, frame) {
  return MOVES[spec.slug].settle(spec.props, contextOf(spec, frame).c);
}
export function stillUntilOf(spec, frame) {
  return MOVES[spec.slug].stillUntil?.(spec.props, contextOf(spec, frame).c) ?? 0;
}
// When the words that count for reading time (animationText) first show; 0 = from the start.
export function textFromOf(spec, frame) {
  return MOVES[spec.slug].textFrom?.(spec.props, contextOf(spec, frame).c) ?? 0;
}
// The tree at t ms after the animation started, or null when it is not on screen.
// `poster` draws it finished from its first frame (frame 0 of a film is the thumbnail).
export function frameTree(spec, t, frame, { poster = false } = {}) {
  if (t < 0) return null;
  const move = MOVES[spec.slug];
  const { box, c } = contextOf(spec, frame);
  let exit = {};
  if (spec.hold !== null && t >= spec.hold) {
    if (!spec.exit) return null;
    const k = progress(t, spec.hold, spec.exit.dur, spec.exit.easing);
    if (k >= 1 && !EXITS_THAT_STAY.has(spec.exit.slug)) return null;
    exit = EXITS[spec.exit.slug](k, c);
  }
  const at = poster ? Math.max(t, move.settle(spec.props, c)) : t;
  const panel = frame.onMedia && !isFrame(spec);
  const pad = c.u * 0.9;
  const o = panel && !poster ? progress(t, 0, 260) : 1;
  return div(
    { position: "absolute", left: px(box.x), top: px(box.y), width: px(box.w), height: px(box.h), fontFamily: c.font, lineHeight: 1.2, letterSpacing: "normal", textAlign: "left", whiteSpace: "normal", ...exit },
    // over a picture, text gets its own ground instead of a shadow
    panel ? div({ position: "absolute", left: px(-pad), top: px(-pad), width: px(box.w + pad * 2), height: px(box.h + pad * 2), background: "rgba(8,10,16,0.8)", borderRadius: px(c.u * 0.6), opacity: o }) : null,
    move.draw(spec.props, at, c),
  );
}
