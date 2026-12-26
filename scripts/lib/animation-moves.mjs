// Animation catalogue: loads skills/animation-moves/animations.json and turns an entry into a
// ready recipe (a manifest block, a Remotion snippet, an HTML page or a Python function).
import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { motionFrames, msToFrames } from "./motion.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CATALOGUE_PATH = join(ROOT, "skills/animation-moves/animations.json");

let cached = null;
export function loadCatalogue() {
  cached ??= JSON.parse(readFileSync(CATALOGUE_PATH, "utf8"));
  return cached;
}
export const loadAnimations = () => loadCatalogue().animations;

const key = (s) => String(s ?? "").trim().toLowerCase().replace(/[_\s/]+/g, "-");

export function listAnimations({ category } = {}) {
  const all = loadAnimations();
  return category ? all.filter((a) => key(a.category) === key(category)) : all;
}

// Exact slug lookup for code that must not guess (the validator, the compositor).
export const bySlug = (slug) => loadAnimations().find((a) => a.slug === slug) ?? null;

// Forgiving lookup for people: id, slug, name or alias.
export function getAnimation(idOrSlug) {
  if (!idOrSlug) return null;
  const k = key(idOrSlug);
  const all = loadAnimations();
  return (
    all.find((a) => a.id.toLowerCase() === k) ??
    all.find((a) => a.slug === k) ??
    all.find((a) => key(a.name) === k) ??
    all.find((a) => a.aliases.some((x) => key(x) === k)) ??
    null
  );
}

export function requireAnimation(idOrSlug) {
  const a = getAnimation(idOrSlug);
  if (!a) throw new Error(`Unknown animation "${idOrSlug}". Run \`node scripts/animation-move.mjs list\` to see them all.`);
  return a;
}

export const byKind = (kind) => loadAnimations().filter((a) => a.recipe.kind === kind).map((a) => a.slug);

// Which required props are missing. `one_of` lists alternative sets, any one of which is enough.
export function missingProps(entry, props = {}) {
  const has = (k) => props[k] !== undefined && props[k] !== null && props[k] !== "" && !(Array.isArray(props[k]) && !props[k].length);
  const missing = entry.props.required.filter((k) => !has(k));
  const sets = entry.props.one_of;
  if (sets && !sets.some((s) => s.every(has))) missing.push(sets.map((s) => s.join(" + ")).join(", or "));
  return missing;
}
const isText = (v) => typeof v === "string" || typeof v === "number";
const isAbove0 = (v) => Number.isFinite(v) && v > 0;
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const listOf = (ok) => (v) => Array.isArray(v) && v.every(ok);
const texts = (...keys) => (v) => isObject(v) && keys.every((k) => v[k] === undefined || isText(v[k]));
const PROP_TYPES = {
  ...Object.fromEntries(["items", "lines", "steps"].map((k) => [k, [listOf(isText), "a list of texts"]])),
  versions: [listOf(texts("label", "text", "image")), "a list of { label, text, image }"],
  comments: [listOf(texts("author", "text")), "a list of { author, text }"],
  points: [listOf((v) => texts("label")(v) && Number.isFinite(v.value)), "a list of { label, value } with numbers as value"],
  left: [texts("title", "text", "image"), "{ title, text, image }"],
  right: [texts("title", "text", "image"), "{ title, text, image }"],
  focus: [(v) => listOf((n) => Number.isInteger(n) && n > 0)(v) && [1, 2].includes(v.length) && v[0] <= v.at(-1), "[first line, last line], counted from 1"],
  winner: [(v) => ["left", "right"].includes(v), '"left" or "right"'],
  from: [(v) => ["left", "right", "above", "below"].includes(v), '"left", "right", "above" or "below"'],
  ...Object.fromEntries(["cps", "max", "max_zoom", "count"].map((k) => [k, [isAbove0, "a number above 0"]])),
  at: [isObject, "{ x, y, w, h }"],
  image_size: [(v) => listOf(isAbove0)(v) && v.length === 2, "[width, height]"],
};
// Props the drawing code could not use, as messages. `strong` is a line number in one move and a list of words in another.
export function propErrors(entry, props = {}) {
  const strong = entry.slug === "kinetic-caption" ? [listOf(isText), "a list of words"] : [(v) => Number.isInteger(v) && v >= 0, "a line number, counted from 0"];
  return [...knownProps(entry)]
    .filter((k) => props[k] !== undefined && props[k] !== null)
    .map((k) => [k, ...(k === "strong" ? strong : (PROP_TYPES[k] ?? [isText, "a text"]))])
    .filter(([k, ok]) => !ok(props[k]))
    .map(([k, , want]) => `props.${k} must be ${want}`);
}
export const knownProps = (entry) =>
  new Set([...entry.props.required, ...entry.props.optional, ...(entry.props.one_of ?? []).flat()]);

const pick = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

// The block to paste into manifest.json, and the field it goes in.
export function manifestRecipe(entry, { props, anchor, atMs, durationMs, easing, region, exit, holdMs } = {}) {
  const e = entry.example;
  const { kind } = entry.recipe;
  const timing = pick({ duration_ms: durationMs, easing });
  if (kind === "transition")
    return { field: "scene.transition_in", value: { move: entry.slug, ...e, ...(props ?? {}), ...timing } };
  if (kind === "graphic") {
    if (durationMs || easing) throw new Error(`"${entry.slug}" is drawn by the "${entry.recipe.graphic}" graphic, which has its own timing: leave out --duration and --easing.`);
    return { field: "scene.graphics[]", value: { kind: entry.recipe.graphic, anchor: anchor ?? "WORD SAID IN THE SCENE", props: props ?? e.props } };
  }
  if (kind === "shot" || kind === "parallax") return { field: "scene.visual", value: { ...e.visual, ...(props ?? {}) } };
  const base = kind === "exit" ? { move: e.move, props: props ?? e.props, exit: entry.slug, hold_ms: holdMs ?? e.hold_ms } : { move: entry.slug, props: props ?? e.props, ...pick({ exit, hold_ms: holdMs }) };
  return {
    field: "scene.animations[]",
    value: { ...base, ...pick({ anchor, at_ms: anchor ? undefined : (atMs ?? 0), region }), ...(kind === "exit" ? {} : timing) },
  };
}

const json = (v, pad = "") => JSON.stringify(v, null, 2).replace(/\n/g, `\n${pad}`);

export function remotionRecipe(entry, opts = {}) {
  const { fps = 30 } = opts;
  const { field, value } = manifestRecipe(entry, opts);
  const { kind } = entry.recipe;
  if (kind === "animation" || kind === "exit")
    return `// inside a component under remotion/src/ (assets resolve through staticFile)\nimport { AnimationMove } from "./Animations";\n\n<AnimationMove\n  anim={${json(value, "  ")}}\n  brand={brand}\n/>\n`;
  if (kind === "transition")
    return `// ${entry.slug}: ${msToFrames(value.duration_ms ?? entry.duration_ms, fps)} frames at ${fps} fps, inside the head of the incoming scene\nimport { SceneTransition } from "./Animations";\n\n<SceneTransition move={${json(value, "")}} previous={<Outgoing />} brand={brand}>\n  <Incoming />\n</SceneTransition>\n`;
  return `// ${entry.slug} is already drawn by the compositor. Put this in ${field}:\n${json(value)}\n`;
}

// A Python function with the entry's own numbers, for ffmpeg/Pillow/Blender/Resolve scripts.
export function pythonRecipe(entry, { fps = 30, durationMs, easing } = {}) {
  const dur = durationMs ?? entry.duration_ms;
  if (!dur) throw new Error(`"${entry.slug}" has no fixed duration (${entry.recipe.kind === "animation" ? "it depends on the text" : "it lasts as long as the shot"}); there is no single curve to export.`);
  const curve = easing ?? entry.easing;
  const wave = entry.stagger_ms ? `\nOFFSETS_MS = stagger_offsets(4, step=${entry.stagger_ms})  # start of each item\n` : "";
  return `# ${entry.name}: ${dur} ms, ${curve}, ${motionFrames(dur, fps)} frames at ${fps} fps
# run from the toolkit root, or put its scripts/ folder on sys.path
import sys
sys.path.insert(0, "scripts")
from motion_easing import lerp, progress, stagger_offsets

FPS = ${fps}
${wave}
def amount(frame, start_ms=0):
    """0.0 before the move, 1.0 once it is at rest."""
    return progress(frame / FPS * 1000, start_ms, ${dur}, "${curve}")

if __name__ == "__main__":
    for f in range(${motionFrames(dur, fps)} + 1):
        print(f, round(amount(f), 4), "y =", round(lerp(40, 0, amount(f)), 2))
`;
}
