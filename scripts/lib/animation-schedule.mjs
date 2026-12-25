// When a scene's animations start, what they wait for, and when they are at rest.
// Pure (no Node built-ins): the Remotion bundle, the validator and the HTML builder share it,
// so the gate judges exactly the times that are drawn.
import { anchorIndex, anchorMs, sceneMs, tokens } from "./anchors.mjs";
import { landOn } from "./motion.mjs";
import { frameTree, resolveSpec, settleOf, splitMark, stillUntilOf, textFromOf } from "./animation-draw.mjs";

export const STAGE_COMPONENT = "AnimationStage";
export const FRAME_ZERO_MS = 100;

export const isStage = (scene) =>
  scene?.visual?.source === "code" && scene.visual.component === STAGE_COMPONENT;

const wordMs = (scene, idx) => {
  const n = tokens(scene.tts_script).length;
  const wt = scene.word_timings;
  if (Array.isArray(wt) && wt.length === n && wt[idx]) return wt[idx].start_ms;
  return Math.round((idx / Math.max(1, n)) * sceneMs(scene));
};

// Token index of each item anchor, searched in speaking order: the second "rest" of
// ["rest", "bake", "rest"] is the one said after "bake". null = no anchor given, -1 = not spoken.
export function itemAnchorIndexes(scene, anim) {
  let after = anim.anchor ? anchorIndex(scene.tts_script, anim.anchor, anim.occurrence ?? 1) - 1 : -1;
  return (anim.item_anchors ?? []).map((a) => {
    if (!a) return null;
    for (let k = 1; ; k++) {
      const i = anchorIndex(scene.tts_script, a, k);
      if (i < 0) return -1;
      if (i > after) return (after = i);
    }
  });
}

// Start of every word of a kinetic caption, when its text is said word for word in the scene. A
// phrase said more than once: the first time that is not over yet when the caption starts.
function spokenWords(scene, text, start) {
  const shown = String(text ?? "").split(/\s+/).filter(Boolean);
  if (!shown.length || tokens(text).length !== shown.length) return null;
  for (let k = 1; ; k++) {
    const from = anchorIndex(scene.tts_script, text, k);
    if (from < 0) return null;
    const words = shown.map((_, i) => wordMs(scene, from + i));
    if (words[words.length - 1] >= start) return words;
  }
}

// -> { anim, spec, at, moves, end, settle, textFrom, cues, words, poster }. Times in ms: `at`, `moves` (first
// motion) and `end` from the scene start, the rest from the animation's own start.
export function scheduleAnimation(scene, anim, find, { isFirstScene = false, frame = { width: 1920, height: 1080 } } = {}) {
  const entry = find(anim.move);
  const spec = resolveSpec(anim, find);
  const given = anim.anchor ? anchorMs(scene, anim) : anim.at_ms;
  const said = anim.move === "kinetic-caption" ? spokenWords(scene, anim.props?.text, given ?? 0) : null;
  const word = given ?? said?.[0] ?? 0;
  const items = itemAnchorIndexes(scene, anim).map((i) => (i !== null && i >= 0 ? wordMs(scene, i) : null));
  const settleWith = (cues, words) => settleOf(spec, { ...frame, cues, words });
  const land = (anim.cue ?? entry.cue) === "land" && !!anim.anchor;
  const at = land ? landOn(word, settleWith()) : word;
  const cues = items.some((ms) => ms !== null) ? items.map((ms) => (ms === null ? undefined : Math.max(0, ms - at))) : undefined;
  const words = said?.map((ms) => Math.max(0, ms - at));
  const settle = settleWith(cues, words);
  const length = sceneMs(scene);
  const stays = spec.hold === null ? length : at + spec.hold;
  return {
    anim, spec, at, cues, words, settle,
    moves: at + stillUntilOf(spec, { ...frame, cues, words }),
    textFrom: textFromOf(spec, { ...frame, cues, words }),
    end: Math.min(length, stays),
    // frame 0 of a film is its thumbnail: whatever opens it is drawn finished
    poster: isFirstScene && at <= FRAME_ZERO_MS,
  };
}

export const scheduleScene = (scene, find, opts = {}) =>
  (scene?.animations ?? []).map((a) => scheduleAnimation(scene, a, find, opts));

// The picture of one scheduled animation at `ms` from the scene start (null = not on screen).
export const drawAt = (item, ms, frame) =>
  frameTree(item.spec, ms - item.at, { ...frame, cues: item.cues, words: item.words }, { poster: item.poster });

// Every picture an animation needs, for the compositor's staging step.
export function animationAssets(anim) {
  const p = anim?.props ?? {};
  return [p.image, p.before_image, p.after_image, p.left?.image, p.right?.image, ...(Array.isArray(p.versions) ? p.versions.map((v) => v?.image) : [])].filter(
    (x) => typeof x === "string" && x,
  );
}

// The words a viewer must read once the animation is at rest. Props that steer the drawing are
// not text, and a move that only shows volume (a log) counts its last line.
const NOT_TEXT = new Set(["image", "before_image", "after_image", "image_size", "at", "mark", "strong", "from", "winner", "cps", "max", "max_zoom", "focus", "count", "unit"]);
const words = (v, key) => {
  if (v === null || v === undefined || NOT_TEXT.has(key)) return [];
  if (Array.isArray(v)) return v.flatMap((x) => words(x));
  if (typeof v === "object") return Object.entries(v).flatMap(([k, x]) => words(x, k));
  return [String(v)];
};
// Words that only show at the last beat: nobody can read them any earlier.
export function lateText(anim) {
  const p = anim?.props ?? {};
  const last = { "word-swap": p.to, "cursor-tap": p.result, "side-by-side": p.right, "list-wave": p.items?.at(-1), "step-chain": p.steps?.at(-1), "comment-cards": p.comments?.at(-1), "code-reveal": p.lines?.at(-1) }[anim?.move];
  return words(last).join(" ").trim();
}
// When the first words of a scheduled animation show, from the scene start.
export function firstTextMs(item) {
  const { anim, at, cues, textFrom, poster } = item;
  const p = anim.props ?? {};
  if (poster) return at;
  const first = Number.isFinite(cues?.[0]) ? cues[0] : 0;
  if (anim.move === "version-stack") return p.versions[0]?.label || p.versions[0]?.text ? at + first : at + textFrom;
  if (["list-wave", "step-chain", "comment-cards", "code-reveal"].includes(anim.move)) return p.title ? at : at + first;
  return at + textFrom;
}
export function animationText(anim) {
  const p = anim?.props ?? {};
  const only = {
    "log-scroll": () => [p.final],
    "line-focus": () => (p.lines ?? []).slice((p.focus?.[0] ?? 1) - 1, p.focus?.[1] ?? p.focus?.[0] ?? 1),
    "version-stack": () => words((p.versions ?? []).slice(-1)),
    "word-swap": () => {
      const [before, , after] = splitMark(p.text, p.mark) ?? [p.text ?? "", "", ""];
      return [`${before}${p.to ?? ""}${after}`];
    },
    "cursor-tap": () => [p.title, p.result ?? p.button],
  }[anim?.move];
  return (only ? only() : words(p)).filter(Boolean).join(" ").trim();
}
