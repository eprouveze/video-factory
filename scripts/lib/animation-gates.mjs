// Gates for scene.animations[] and scene.transition_in. A manifest without those fields gets
// no finding from here. Times come from animation-schedule.mjs, the same ones the film uses.
import { anchorIndex, sceneMs, tokens } from "./anchors.mjs";
import { EASINGS, MIN_MOTION_FRAMES, msToFrames } from "./motion.mjs";
import { EXITS_THAT_STAY, REGIONS, TRANSITIONS, placePicture, splitMark, stageBox, usesWholeFrame } from "./animation-draw.mjs";
import { STAGE_COMPONENT, animationText, isStage, lateText, itemAnchorIndexes, scheduleAnimation } from "./animation-schedule.mjs";
import { bySlug, getAnimation, knownProps, missingProps, propErrors } from "./animation-moves.mjs";
import { checkBoxInVerticalSafeZone, minReadingTimeMs } from "./reading-safezone.mjs";

// Same list as isMediaVisualSource() in remotion/src/visual-routing.mjs (a test compares them);
// scripts/ must run without the remotion folder.
export const MEDIA_SOURCES = ["image", "still", "parallax-2.5d", "clip"];
const DIRECTIONS = ["left", "right", "up", "down"];
const FIELD = {
  exit: 'an exit: put it in "exit" of the animation it ends, with hold_ms',
  transition: "a transition: put it in transition_in of the scene it opens",
  graphic: "drawn by scene.graphics[]",
  shot: "a camera move on a still: set visual.shot.motion",
  parallax: 'a camera move on a still: set visual.source "parallax-2.5d"',
};
const s1 = (ms) => `${(ms / 1000).toFixed(1)} s`;

function unknownMove(slug) {
  const near = getAnimation(slug);
  return `unknown animation "${slug}"${near ? `; did you mean "${near.slug}"?` : " (node scripts/animation-move.mjs list shows them all)"}`;
}

// What an animation needs before it can be scheduled at all. Returns messages.
function shapeErrors(scene, a, entry) {
  const out = [];
  const p = a.props ?? {};
  const missing = missingProps(entry, p);
  if (missing.length) out.push(`needs props: ${missing.join("; ")}`);
  const types = propErrors(entry, p);
  if (types.length) return [...out, ...types]; // the checks below read these props
  if (p.mark !== undefined && p.text !== undefined && !splitMark(p.text, p.mark)) out.push(`mark "${p.mark}" is not in its text "${p.text}"`);
  if (a.easing !== undefined && !Object.hasOwn(EASINGS, a.easing)) out.push(`unknown easing "${a.easing}" (one of ${Object.keys(EASINGS).join(", ")})`);
  if (a.region !== undefined && !REGIONS.includes(a.region)) out.push(`unknown region "${a.region}" (one of ${REGIONS.join(", ")})`);
  for (const [k, list] of Object.entries({ cue: ["start", "land"], role: ["lead", "support"] }))
    if (a[k] !== undefined && !list.includes(a[k])) out.push(`unknown ${k} "${a[k]}" (${list.join(" or ")})`);
  for (const k of ["at_ms", "hold_ms", "duration_ms"])
    if (a[k] !== undefined && !(Number.isFinite(a[k]) && (k === "at_ms" ? a[k] >= 0 : a[k] > 0))) out.push(`invalid ${k}=${String(a[k])}`);
  if (a.exit !== undefined) {
    if (bySlug(a.exit)?.recipe.kind !== "exit") out.push(`"${a.exit}" is not an exit`);
    if (a.hold_ms === undefined) out.push(`exit "${a.exit}" needs hold_ms (how long the drawing stays before it leaves)`);
  }
  if (a.anchor && anchorIndex(scene.tts_script, a.anchor, a.occurrence ?? 1) < 0)
    out.push(`is anchored on "${a.anchor}", which the narration never says${scene.tts_script ? "" : " (a scene without tts_script takes at_ms)"}`);
  const beats = entry.recipe.beats;
  // a mark on a picture is drawn at once; only a mark inside a sentence waits for its word
  const onPicture = p.at && ["circle-mark", "underline-draw"].includes(a.move);
  const most = onPicture ? 0 : typeof beats === "string" ? (Array.isArray(p[beats]) ? p[beats].length : 0) : beats;
  if ((a.item_anchors ?? []).length > most) out.push(`takes ${most ? `at most ${most}` : "no"} item_anchors (got ${a.item_anchors.length})`);
  itemAnchorIndexes(scene, a).forEach((i, k) => {
    if (i === -1) out.push(`item_anchors[${k}] "${a.item_anchors[k]}" is not said after the anchor before it`);
  });
  if (p.at !== undefined) {
    const ok = p.at && ["x", "y", "w", "h"].every((k) => Number.isFinite(p.at[k]) && p.at[k] >= 0 && p.at[k] <= 1) && p.at.w > 0 && p.at.h > 0 && p.at.x + p.at.w <= 1.001 && p.at.y + p.at.h <= 1.001;
    if (!ok) out.push("props.at must be { x, y, w, h } as fractions (0 to 1) of the picture");
    if (p.image && !(Array.isArray(p.image_size) && p.image_size.length === 2 && p.image_size.every((v) => Number.isFinite(v) && v > 0)))
      out.push("needs image_size [width, height] next to image, or the mark lands beside the detail when the crop changes");
  }
  return out;
}

const overlap = (a, b) => a[0] < b[1] && b[0] < a[1];
const meets = (a, b) => overlap([a.x, a.x + a.w], [b.x, b.x + b.w]) && overlap([a.y, a.y + a.h], [b.y, b.y + b.h]);

// Two drawings in the same place at the same time. An exit may overlap the next entrance; a
// drawing parked in the corner keeps only its corner.
function collide(a, b) {
  if (usesWholeFrame(a.spec) || usesWholeFrame(b.spec)) return false;
  const phases = (i) => {
    const box = stageBox(1920, 1080, i.spec.region);
    const leaves = i.spec.hold === null ? i.end : Math.min(i.end, i.at + i.spec.hold);
    const out = [{ span: [i.at, leaves], box }];
    if (i.spec.exit && EXITS_THAT_STAY.has(i.spec.exit.slug)) out.push({ span: [leaves, Infinity], box: { ...box, w: box.w * 0.36, h: box.h * 0.36 } });
    return out;
  };
  return phases(a).some((p) => phases(b).some((q) => overlap(p.span, q.span) && meets(p.box, q.box)));
}

export function requiredHoldMs(item, entry, { isEndCard = false } = {}) {
  const text = entry.reading ? animationText(item.anim) : "";
  if (!text) return entry.min_hold_ms;
  const read = (s) => (s ? minReadingTimeMs(s, { isEndCard, entrySettleMs: 0 }) : 0);
  const full = read(text);
  // words that were already up while the rest was still arriving have been read in that time
  // (a text that types itself has no separate last step)
  const last = entry.duration_ms ? item.spec.dur : 0;
  const building = item.poster ? 0 : Math.max(0, item.settle - last - item.textFrom);
  return Math.max(isEndCard ? 3500 : 2500, full - building, item.poster ? 0 : read(lateText(item.anim)));
}

export function checkAnimations(manifest, { rules = {} } = {}) {
  const errors = [];
  const warnings = [];
  const scenes = manifest?.scenes ?? [];
  const formats = [manifest?.format ?? []].flat();
  const fps = manifest?.fps ?? 30;
  const items = new Map(); // scene id -> scheduled animations, for the other gates
  const usedTransitions = [];

  scenes.forEach((s, i) => {
    const err = (gate, message) => errors.push({ gate, scene: s.id, message });
    const warn = (gate, message) => warnings.push({ gate, scene: s.id, message });
    const list = [];
    for (const a of s.animations ?? []) {
      const entry = bySlug(a.move);
      if (!entry) {
        err("animations", unknownMove(a.move));
        continue;
      }
      if (entry.recipe.kind !== "animation") {
        err("animations", `"${a.move}" is ${FIELD[entry.recipe.kind]}`);
        continue;
      }
      const shape = shapeErrors(s, a, entry);
      shape.forEach((m) => err("animations", `"${a.move}" ${m}`));
      if (shape.length) continue;
      const strange = Object.keys(a.props ?? {}).filter((k) => !knownProps(entry).has(k));
      if (strange.length) warn("animations", `"${a.move}" does not use these props: ${strange.join(", ")}`);
      if (a.duration_ms && msToFrames(a.duration_ms, fps) < MIN_MOTION_FRAMES)
        warn("animations", `"${a.move}" lasts ${msToFrames(a.duration_ms, fps)} frames at ${fps} fps; under ${MIN_MOTION_FRAMES} it is a jump, not a motion`);
      list.push({ entry, ...scheduleAnimation(s, a, bySlug, { isFirstScene: i === 0 }) });
    }
    items.set(s.id, list);

    const length = sceneMs(s);
    for (const it of list) {
      const { anim: a, entry } = it;
      const p = a.props ?? {};
      if (it.at >= length) {
        err("animations", `"${a.move}" starts at ${s1(it.at)}, after the scene ends (${s1(length)})`);
        continue;
      }
      if (rules.reading_time !== false) {
        const settle = it.poster ? 0 : it.settle;
        const need = settle + requiredHoldMs(it, entry, { isEndCard: s.is_end_card === true });
        const seen = it.end - it.at;
        if (seen + 1 < need)
          err("reading-time", `"${a.move}" is on screen ${s1(seen)} but needs ${s1(need)}: ${s1(settle)} to come to rest and ${s1(need - settle)} at rest. Start it earlier, lengthen the scene or shorten the text`);
      }
      if (a.move === "kinetic-caption" && s.captions !== "none" && (s.tts_script || s.word_timings?.length))
        err("animations", '"kinetic-caption" and the captions would show the same words twice; set captions: "none" on this scene');
      if (p.at && !p.image && MEDIA_SOURCES.includes(s.visual?.source))
        warn("animations", `"${a.move}" points at a picture that moves under it; give it the picture itself (props.image and image_size) so the mark stays on the detail`);
      if (p.at && Array.isArray(p.image_size)) {
        if (formats.includes("9:16") && rules.safe_zone !== false && a.move !== "zoom-to-detail") {
          const { box } = placePicture(p, 1080, 1920);
          const bad = checkBoxInVerticalSafeZone({ x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.w), height: Math.round(box.h) });
          if (bad.length) warn("safe-zone", `9:16 "${a.move}" points at a detail outside the phone safe zone: ${bad.join(", ")}`);
        }
        if (a.move === "zoom-to-detail" && !/\.svg$/i.test(p.image))
          for (const f of formats.length ? formats : ["16:9"]) {
            const [W, H] = f === "9:16" ? [1080, 1920] : f === "1:1" ? [1080, 1080] : [1920, 1080];
            const pic = placePicture(p, W, H);
            const zoom = Math.max(1, Math.min(p.max_zoom ?? 3, (W * 0.56) / pic.box.w, (H * 0.5) / pic.box.h));
            const stretch = (pic.w * zoom) / p.image_size[0];
            if (stretch > 1.5) warn("animations", `${f} "${a.move}" enlarges the picture ${stretch.toFixed(1)} times beyond its own pixels; use a larger picture or a lower max_zoom`);
          }
      }
      if (["left", "right"].includes(a.region) && formats.includes("9:16"))
        warn("animations", `"${a.move}" in region "${a.region}" is under 420 px wide in 9:16; use "upper" and "lower" there`);
      if (s.visual?.source === "code" && !isStage(s) && !usesWholeFrame(it.spec) && (a.region ?? "full") === "full")
        warn("animations", `"${a.move}" is drawn over the ${s.visual.component ?? "TitleCard"} card; use component "${STAGE_COMPONENT}", or give it a region`);
    }

    // one lead per moment
    const leads = list.filter((it) => it.anim.role !== "support" && !it.poster);
    for (let x = 0; x < leads.length; x++)
      for (let y = x + 1; y < leads.length; y++) {
        const [a, b] = [leads[x], leads[y]].sort((m, n) => m.moves - n.moves);
        if (overlap([a.moves, a.at + a.settle], [b.moves, b.at + b.settle]))
          err("animations", `"${b.anim.move}" moves at ${s1(b.moves)} while "${a.anim.move}" is still moving (until ${s1(a.at + a.settle)}): one lead per moment. Start it later, or mark the quieter one role: "support"`);
      }
    for (let x = 0; x < list.length; x++)
      for (let y = x + 1; y < list.length; y++)
        if (collide(list[x], list[y]))
          err("animations", `"${list[x].anim.move}" and "${list[y].anim.move}" are drawn in the same place at the same time; give them different regions, or end the first one with hold_ms and an exit`);
    if (list.length > 3) warn("animations", `${list.length} animations in one scene; past three the viewer watches the motion and not the point`);

    const tr = s.transition_in;
    if (tr !== undefined && tr !== null) {
      const entry = bySlug(tr.move);
      if (!entry) return err("transitions", unknownMove(tr.move));
      if (!Object.hasOwn(TRANSITIONS, tr.move)) return err("transitions", `"${tr.move}" is not a transition (one of ${Object.keys(TRANSITIONS).join(", ")})`);
      usedTransitions.push(tr.move);
      if (i === 0) err("transitions", "the first scene cannot have transition_in: frame 0 is the thumbnail and must be finished");
      if (tr.easing !== undefined && !Object.hasOwn(EASINGS, tr.easing)) err("transitions", `unknown easing "${tr.easing}"`);
      if (tr.direction !== undefined && !DIRECTIONS.includes(tr.direction)) err("transitions", `unknown direction "${tr.direction}" (one of ${DIRECTIONS.join(", ")})`);
      const ms = tr.duration_ms ?? entry.duration_ms;
      if (!(Number.isFinite(ms) && ms > 0)) return err("transitions", `invalid duration_ms=${String(tr.duration_ms)}`);
      if (ms > length / 2) err("transitions", `"${tr.move}" takes ${ms} ms of a ${length} ms scene`);
      else if (ms > 600) warn("transitions", `"${tr.move}" lasts ${ms} ms; past 600 ms the viewer waits for the film to go on`);
      const under = list.find((it) => it.moves < ms);
      if (under) err("transitions", `"${under.anim.move}" moves at ${Math.round(under.moves)} ms, under the ${ms} ms "${tr.move}"; start it at ${ms} ms or later`);
    }
  });

  const kinds = new Set(usedTransitions);
  if (kinds.size > 2) warnings.push({ gate: "transitions", scene: null, message: `${kinds.size} different transitions (${[...kinds].join(", ")}); choose one for the film and at most one more for its chapters` });
  if (usedTransitions.length >= 4 && usedTransitions.length > (scenes.length - 1) / 2)
    warnings.push({ gate: "transitions", scene: null, message: `${usedTransitions.length} of ${scenes.length - 1} cuts carry a transition; a plain cut is the default` });
  if ((manifest?.compositor ?? "remotion") !== "remotion" && scenes.some((s) => s.animations?.length || s.transition_in))
    errors.push({ gate: "animations", scene: null, message: "animations and transition_in render in the remotion compositor only; for a HyperFrames page build each one with scripts/animation-move.mjs --target html" });
  return { errors, warnings, items };
}

// Narration tokens an animation explains: the one spoken when it starts and at each of its beats.
export function explainedTokens(scene, item) {
  const n = tokens(scene.tts_script).length;
  if (!n) return [];
  const wt = Array.isArray(scene.word_timings) && scene.word_timings.length === n ? scene.word_timings : null;
  const at = (ms) => {
    let k = 0;
    for (let i = 0; i < n; i++) if ((wt ? wt[i].start_ms : Math.round((i / n) * sceneMs(scene))) <= ms) k = i;
    return k;
  };
  const start = item.anim.anchor ? anchorIndex(scene.tts_script, item.anim.anchor, item.anim.occurrence ?? 1) : at(item.at);
  return [start, ...(item.cues ?? []).filter(Number.isFinite).map((c) => at(item.at + c))];
}
