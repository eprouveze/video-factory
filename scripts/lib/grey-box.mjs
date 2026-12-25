// Grey-box version of a film: every picture and clip becomes a plain grey rectangle with its name
// on it; timing, text, animations, transitions and sound stay the real ones. It answers "does the
// rhythm work" before anyone makes a picture, in the same code that renders the final film.
import { animationAssets } from "./animation-schedule.mjs";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const label = (text, max = 44) => {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

// `plane` 0 fills the picture; higher planes leave the edges clear, so the layers behind show.
export function greyBoxSvg(name, { size = [1920, 1080], plane = 0 } = {}) {
  const [w, h] = size;
  const u = Math.min(w, h);
  const tone = ["#7d838d", "#9aa0aa", "#b7bcc4"][Math.min(plane, 2)];
  const box = plane ? { x: w * (0.1 + 0.12 * plane), y: h * (0.3 + 0.15 * plane), w: w * (0.8 - 0.24 * plane), h: h * (0.7 - 0.15 * plane) } : { x: 0, y: 0, w, h };
  const at = (v) => Math.round(v * 10) / 10;
  const line = `stroke="#646a74" stroke-width="${at(u / 270)}"`;
  // a grid, so a push or a pan can be seen on an empty box
  const grid = [1, 2, 3, 4, 5, 6, 7].map((i) => `M ${at(box.x + (box.w * i) / 8)} ${at(box.y)} v ${at(box.h)} M ${at(box.x)} ${at(box.y + (box.h * i) / 8)} h ${at(box.w)}`).join(" ");
  const text = label(name);
  const type = Math.min(u / 18, (box.w * 0.7) / Math.max(1, text.length * 0.6));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect x="${at(box.x)}" y="${at(box.y)}" width="${at(box.w)}" height="${at(box.h)}" fill="${tone}" ${line}/>
<path d="${grid}" fill="none" ${line}/>
<text x="${at(box.x + box.w / 2)}" y="${at(box.y + box.h / 2)}" text-anchor="middle" dominant-baseline="middle" font-family="sans-serif" font-size="${at(type)}" fill="#1d2026" stroke="${tone}" stroke-width="${at(type * 0.4)}" paint-order="stroke">${esc(text)}</text>
</svg>
`;
}
export const greyBoxDataUri = (name, opts) => `data:image/svg+xml,${encodeURIComponent(greyBoxSvg(name, opts))}`;

const file = (p) => String(p).split(/[\\/]/).pop();

// Swaps the pictures inside one animation's props. `put(name, opts)` returns the path or URL.
export function greyBoxAnimation(anim, put) {
  const seen = new Map(animationAssets(anim).map((p) => [p, null]));
  if (!seen.size) return anim;
  const size = anim.props.image_size;
  const sized = Array.isArray(size) && size.length === 2 && size.every((v) => Number.isFinite(v) && v > 0);
  for (const p of seen.keys()) seen.set(p, put(file(p), sized && p === anim.props.image ? { size } : {}));
  const swap = (v, k) =>
    Array.isArray(v) ? v.map((x) => swap(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([kk, x]) => [kk, swap(x, kk)])) : /image$/.test(k ?? "") && seen.has(v) ? seen.get(v) : v;
  return { ...anim, props: swap(anim.props) };
}

// Works before any picture exists: a planned scene shows its brief on the box.
export function greyBoxManifest(manifest, put) {
  const scenes = (manifest.scenes ?? []).map((s) => {
    const v = s.visual ?? {};
    const out = { ...s };
    if (s.animations) out.animations = s.animations.map((a) => greyBoxAnimation(a, put));
    if (v.source === "code" || v.source === "placeholder") return out;
    const name = v.asset ? file(v.asset) : v.visual_brief ?? s.visual_brief ?? s.title ?? s.id;
    const { parallax: cfg = {}, _parallax_planes: cut, ...rest } = v;
    if (v.source === "parallax-2.5d" || v.mode === "parallax-2.5d") {
      const box = (plane) => put(plane ? `${name} ${plane + 1}` : name, { plane });
      const own = cfg.planes?.length ? cfg.planes : cut?.length ? cut : null;
      // planes that are already tuned keep their depth and their path
      const planes = own ? own.map((p, i) => ({ ...p, path: box(i) })) : [0, 0.5, 1].filter((d) => d !== 0.5 || cfg.mid || !cfg.bg).map((depth, i) => ({ path: box(i), depth }));
      out.visual = { ...rest, asset: planes[0].path, parallax: { ...cfg, planes } };
    } else out.visual = { ...rest, source: "image", asset: put(name) };
    return out;
  });
  return { ...manifest, scenes };
}
