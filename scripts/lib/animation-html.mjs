// Builds a self-contained HTML page that plays named animations: the timing maths and the
// drawing code are inlined, so the page works from file://, offline, and in a HyperFrames
// project, and shows the same picture as the Remotion compositor at the same time.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tokens } from "./anchors.mjs";
import { ROOT, bySlug } from "./animation-moves.mjs";
import { scheduleAnimation } from "./animation-schedule.mjs";

// ES module -> plain script: drop the imports (both files share one scope) and the exports.
const plain = (file) =>
  readFileSync(join(ROOT, "scripts/lib", file), "utf8")
    .replace(/^import\s[^;]*;\s*$/gm, "")
    .replace(/^export (?=(const|function|let)\b)/gm, "");

// Updates the page in place: elements are kept between frames, so pictures never reload.
/* c8 ignore start -- runs in the page */
function patch(parent, tree, i, svg) {
  const old = parent.childNodes[i];
  if (typeof tree !== "object") {
    if (old && old.nodeType === 3) {
      if (old.data !== String(tree)) old.data = String(tree);
    } else {
      const text = document.createTextNode(String(tree));
      if (old) parent.replaceChild(text, old);
      else parent.appendChild(text);
    }
    return;
  }
  const inSvg = svg || tree.tag === "svg";
  let el = old;
  if (!el || el.nodeType !== 1 || el.tagName.toLowerCase() !== tree.tag.toLowerCase()) {
    el = inSvg ? document.createElementNS("http://www.w3.org/2000/svg", tree.tag) : document.createElement(tree.tag);
    if (old) parent.replaceChild(el, old);
    else parent.appendChild(el);
  }
  for (const a of [...el.attributes]) if (a.name !== "style" && !(a.name in tree.attrs)) el.removeAttribute(a.name);
  for (const k in tree.attrs) if (el.getAttribute(k) !== String(tree.attrs[k])) el.setAttribute(k, tree.attrs[k]);
  const style = cssText(tree.style);
  if (el.getAttribute("style") !== style) el.setAttribute("style", style);
  tree.children.forEach((c, k) => patch(el, c, k, inSvg));
  while (el.childNodes.length > tree.children.length) el.removeChild(el.lastChild);
}
/* c8 ignore stop */

// anims: manifest-style entries ({ move, props, at_ms, hold_ms, exit, region ... }).
// scene: optional { tts_script, word_timings, duration_ms } so anchors resolve to spoken words.
export function buildAnimationPage(anims, { width = 1920, height = 1080, fps = 30, brand = {}, durationMs, title = "animation", scene = {}, assetBase = "" } = {}) {
  if (![width, height, fps].every((v) => Number.isFinite(v) && v > 0)) throw new Error("width, height and fps must be numbers above 0");
  const frame = { width, height, brand };
  const given = durationMs ?? scene.duration_ms;
  // no length given: a narration lasts about 375 ms a word, and a page without one has no limit
  const spoken = tokens(scene.tts_script).length * 375;
  const base = { ...scene, duration_ms: scene.duration_ms ?? durationMs ?? (spoken || 600000), animations: anims };
  const items = anims.map((a) => {
    const s = scheduleAnimation(base, a, bySlug, { frame });
    // a drawing with its own hold_ms stays that long, then leaves
    const rest = s.settle + Math.max(1500, bySlug(a.move).min_hold_ms);
    const lasts = s.spec.hold === null ? rest : s.spec.hold + (s.spec.exit?.dur ?? 0);
    return { spec: s.spec, at: s.at, cues: s.cues, words: s.words, until: s.at + lasts };
  });
  const total = given ?? Math.ceil(Math.max(1000, spoken, ...items.map((i) => i.until)) / 100) * 100;
  const data = JSON.stringify({ items, frame, fps, duration: total / 1000, assetBase }).replace(/</g, "\\u003c");
  const bg = /^#[0-9a-f]{3,8}$/i.test(brand.palette?.[0] ?? "") ? brand.palette[0] : "#0b0b0f";
  const name = String(title).replace(/[&<>"]/g, "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${name}</title>
<style>
html, body { margin: 0; background: ${bg}; overflow: hidden; }
#root { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: ${bg}; }
#vf-motion { position: absolute; inset: 0; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${total / 1000}" data-width="${width}" data-height="${height}">
  <div id="vf-motion"></div>
</div>
<script>
(function () {
"use strict";
${plain("motion.mjs")}
${plain("animation-draw.mjs")}
${patch.toString()}
var data = ${data};
data.frame.asset = function (p) { return /^(https?:|data:|file:|\\/)/.test(p) ? p : data.assetBase + p; };
var stage = document.getElementById("vf-motion");
// Snap to the frame grid, the start of each move too, exactly as the compositor does.
function seek(seconds) {
  var frame = Math.round(Math.max(0, Math.min(data.duration, seconds)) * data.fps);
  var trees = data.items.map(function (it) {
    var f = Object.assign({}, data.frame, { cues: it.cues, words: it.words });
    return frameTree(it.spec, ((frame - Math.round((it.at / 1000) * data.fps)) / data.fps) * 1000, f);
  }).filter(Boolean);
  trees.forEach(function (tree, i) { patch(stage, tree, i, false); });
  while (stage.childNodes.length > trees.length) stage.removeChild(stage.lastChild);
}
window.VFMotion = { seek: seek, duration: data.duration, fps: data.fps };
window.addEventListener("hf-seek", function (ev) { if (ev.detail && isFinite(ev.detail.time)) seek(ev.detail.time); });
if (window.gsap) {
  // HyperFrames drives a paused timeline
  var clock = { t: 0 };
  var tl = window.gsap.timeline({ paused: true });
  tl.to(clock, { t: data.duration, duration: data.duration, ease: "none", onUpdate: function () { seek(clock.t); } }, 0);
  window.__timelines = window.__timelines || {};
  window.__timelines.main = tl;
}
var asked = /[#&]t=([0-9.]+)/.exec(location.hash);
seek(asked ? parseFloat(asked[1]) : 0);
// opened by hand: loop, with a short rest at the end
if (!asked && !window.gsap && !navigator.webdriver) {
  var from = null;
  requestAnimationFrame(function tick(now) {
    if (from === null) from = now;
    seek(((now - from) / 1000) % (data.duration + 0.8));
    requestAnimationFrame(tick);
  });
}
})();
</script>
</body>
</html>
`;
}
