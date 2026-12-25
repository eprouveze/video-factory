import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { MEDIA_SOURCES, checkAnimations } from "../scripts/lib/animation-gates.mjs";
import { isMediaVisualSource } from "../remotion/src/visual-routing.mjs";
import { listAnimations, manifestRecipe } from "../scripts/lib/animation-moves.mjs";
import { animationAssets } from "../scripts/lib/animation-schedule.mjs";
import { approvalHash, cutFrames } from "../scripts/lib/manifest-lib.mjs";
import { validate } from "../scripts/validate-manifest.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLE = "examples/animation-moves/manifest.json";
const example = () => JSON.parse(readFileSync(join(ROOT, EXAMPLE), "utf8"));

const stage = { source: "code", component: "AnimationStage" };
const text = (over = {}) => ({ move: "scale-settle", at_ms: 1000, props: { text: "Goal reached" }, ...over });
// The scene under test is the second one, so the frame-0 rules stay out of the way.
const film = (scene, over = {}) => ({
  format: ["16:9"], fps: 30,
  scenes: [{ id: "s0", duration_ms: 4000, visual: stage }, { id: "s1", duration_ms: 8000, visual: stage, ...scene }],
  ...over,
});
const found = (m, list = "errors") => checkAnimations(m)[list].map((x) => `${x.gate}: ${x.message}`);
const hits = (m, re, list) => assert.ok(found(m, list).some((x) => re.test(x)), `${re} not in ${JSON.stringify(found(m, list))}`);

test("a manifest without the new fields gets no finding", () => {
  const r = checkAnimations({ scenes: [{ id: "a", duration_ms: 900, visual: { source: "image" } }] });
  assert.deepEqual([r.errors, r.warnings], [[], []]);
});

test("the gate and the compositor agree on what a picture is", () => {
  for (const s of ["image", "still", "clip", "parallax-2.5d", "code", "avatar", "screen_rec", "placeholder", undefined]) assert.equal(MEDIA_SOURCES.includes(s), isMediaVisualSource(s), String(s));
});

test("a clean scene passes", () => {
  assert.deepEqual(found(film({ animations: [text()] })), []);
  assert.deepEqual(found(film({ animations: [text()] }), "warnings"), []);
});

const wrong = {
  "unknown name, with a suggestion": [{ animations: [text({ move: "arrow" })] }, /unknown animation "arrow".*arrow-point/],
  "exit used as a move": [{ animations: [text({ move: "fade-out" })] }, /is an exit/],
  "transition used as a move": [{ animations: [text({ move: "push-slide" })] }, /is a transition/],
  "missing props": [{ animations: [text({ props: {} })] }, /needs props/],
  "mark that is not in the text": [{ animations: [text({ move: "highlight-sweep", props: { text: "made at night", mark: "noon" } })] }, /mark "noon" is not in its text/],
  "unknown easing": [{ animations: [text({ easing: "bounce" })] }, /unknown easing "bounce"/],
  "easing named like an object method": [{ animations: [text({ easing: "toString" })] }, /unknown easing/],
  "unknown region": [{ animations: [text({ region: "top" })] }, /unknown region/],
  "unknown cue": [{ animations: [text({ cue: "end" })] }, /unknown cue "end"/],
  "unknown role": [{ animations: [text({ role: "background" })] }, /unknown role "background"/],
  "negative start": [{ animations: [text({ at_ms: -5 })] }, /invalid at_ms/],
  "exit without hold_ms": [{ animations: [text({ exit: "lift-out" })] }, /needs hold_ms/],
  "anchor that nobody says": [{ tts_script: "one two three", animations: [text({ at_ms: undefined, anchor: "four" })] }, /never says/],
  "item anchor out of order": [{ tts_script: "one two three", animations: [{ move: "list-wave", anchor: "one", item_anchors: ["two", "one"], props: { items: ["a", "b"] } }] }, /not said after/],
  "too many item anchors": [{ tts_script: "one two three", animations: [{ move: "list-wave", anchor: "one", item_anchors: ["one", "two", "three"], props: { items: ["a", "b"] } }] }, /at most 2/],
  "detail outside the picture": [{ animations: [{ move: "circle-mark", props: { image: "a.jpg", image_size: [10, 10], at: { x: 0.9, y: 0, w: 0.4, h: 0.1 } } }] }, /fractions/],
  "picture without its size": [{ animations: [{ move: "circle-mark", props: { image: "a.jpg", at: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 } } }] }, /image_size/],
  "list that is a sentence": [{ animations: [{ move: "list-wave", props: { items: "abc" } }] }, /props.items must be a list of texts/],
  "strong word that is not a list": [{ animations: [{ move: "kinetic-caption", props: { text: "time does it", strong: "time" } }] }, /props.strong must be a list of words/],
  "chart value that is a text": [{ animations: [{ move: "line-draw", props: { points: [{ label: "a", value: "12" }] } }] }, /props.points must be/],
  "lines counted backwards": [{ animations: [{ move: "line-focus", props: { lines: ["a", "b", "c", "d"], focus: [4, 2] } }] }, /props.focus must be/],
  "long last item, just arrived": [{ tts_script: "one two", word_timings: [{ word: "one", start_ms: 0, end_ms: 200 }, { word: "two", start_ms: 4800, end_ms: 5000 }], animations: [{ move: "list-wave", item_anchors: ["one", "two"], props: { items: ["Flour", "and then a long last line of twelve words that takes time"] } }] }, /reading-time/],
  "start after the end": [{ animations: [text({ at_ms: 9000 })] }, /after the scene ends/],
  "no time to read": [{ animations: [text({ at_ms: 6500 })] }, /reading-time/],
  "captions doubled": [{ tts_script: "time does the work", animations: [{ move: "kinetic-caption", props: { text: "time does the work" } }] }, /same words twice/],
  "two leads at once": [{ animations: [text({ region: "upper" }), text({ region: "lower", at_ms: 1100 })] }, /one lead per moment/],
  "two drawings in one place": [{ animations: [text(), text({ at_ms: 3000 })] }, /same place at the same time/],
  "unknown transition": [{ transition_in: { move: "star-wipe" } }, /unknown animation "star-wipe"/],
  "move used as a transition": [{ transition_in: { move: "rise-in" } }, /is not a transition/],
  "unknown direction": [{ transition_in: { move: "push-slide", direction: "north" } }, /unknown direction/],
  "transition longer than half the scene": [{ duration_ms: 700, transition_in: { move: "push-slide" } }, /of a 700 ms scene/],
  "motion under a transition": [{ transition_in: { move: "push-slide" }, animations: [text({ at_ms: 0 })] }, /under the/],
};
for (const [name, [scene, re]] of Object.entries(wrong)) test(`gate: ${name}`, () => hits(film(scene), re));

test("gate: the first scene has no transition, and only Remotion draws these fields", () => {
  const m = film({});
  m.scenes[0].transition_in = { move: "push-slide" };
  hits(m, /first scene cannot have transition_in/);
  hits(film({ animations: [text()] }, { compositor: "hyperframes" }), /remotion compositor only/);
});

test("what the rules allow: a quieter second move, separate regions, one drawing after the other", () => {
  assert.deepEqual(found(film({ animations: [text({ region: "upper" }), text({ region: "lower", at_ms: 1100, role: "support" })] })), []);
  assert.deepEqual(found(film({ animations: [text({ at_ms: 0, hold_ms: 3500, exit: "lift-out" }), text({ at_ms: 4000 })] })), []);
});

test("warnings: small regions and unsafe details in 9:16, too many animations, too many transitions", () => {
  const tall = { format: ["9:16"] };
  hits(film({ animations: [text({ region: "left" })] }, tall), /420 px/, "warnings");
  hits(film({ animations: [{ move: "circle-mark", props: { image: "a.svg", image_size: [1080, 1920], at: { x: 0.8, y: 0.9, w: 0.15, h: 0.05 } } }] }, tall), /safe-zone/, "warnings");
  hits(film({ animations: [{ move: "zoom-to-detail", props: { image: "a.jpg", image_size: [800, 450], at: { x: 0.4, y: 0.4, w: 0.05, h: 0.05 } } }] }), /beyond its own pixels/, "warnings");
  hits(film({ duration_ms: 30000, animations: [0, 1, 2, 3].map((i) => text({ at_ms: i * 6000, hold_ms: 4000, exit: "fade-out" })) }), /4 animations in one scene/, "warnings");
  const kinds = ["push-slide", "panel-wipe", "colour-dip", "zoom-through"];
  const many = { format: ["16:9"], scenes: [{ id: "s", duration_ms: 4000 }, ...kinds.map((move, i) => ({ id: `t${i}`, duration_ms: 4000, transition_in: { move } }))] };
  hits(many, /4 different transitions/, "warnings");
  hits(many, /a plain cut is the default/, "warnings");
});

test("a finished first frame counts as readable from the start", () => {
  const m = film({});
  m.scenes[0] = { id: "s0", duration_ms: 2600, visual: stage, animations: [text({ at_ms: 0 })] };
  assert.deepEqual(found(m), []);
  m.scenes[0].animations[0].at_ms = 200; // now it moves, and the reading time is short
  hits(m, /reading-time/);
});

test("words that come late get their full reading time", () => {
  const long = "this last version has twelve words that nobody has seen before now";
  const stack = (ms) => film({ duration_ms: ms, tts_script: "one two", word_timings: [{ word: "one", start_ms: 0, end_ms: 200 }, { word: "two", start_ms: 10000, end_ms: 10300 }], animations: [{ move: "version-stack", item_anchors: ["one", "two"], props: { versions: [{ label: "A", text: "old" }, { label: "B", text: long }] } }] });
  hits(stack(13100), /reading-time/);
  assert.deepEqual(found(stack(17000)), []);
  const swap = (ms) => film({ duration_ms: ms, animations: [{ move: "word-swap", at_ms: 0, props: { text: "It is slow", mark: "slow", to: long } }] });
  hits(swap(1100 + 450 + 2600), /reading-time/);
  assert.deepEqual(found(swap(9000)), []);
});

test("the hook needs words within a second, not a picture whose label comes later", () => {
  const hook = (animation) => {
    const m = { format: ["16:9"], scenes: [{ id: "a", duration_ms: 9000, visual: stage, captions: "none", animations: [animation] }] };
    return validate(m).errors.some((e) => e.gate === "hook" && /nothing readable/.test(e.message));
  };
  const zoom = { move: "zoom-to-detail", props: { image: "a.svg", image_size: [1920, 1080], at: { x: 0.4, y: 0.4, w: 0.1, h: 0.1 }, label: "Here" } };
  assert.equal(hook({ ...zoom, at_ms: 200 }), true);
  assert.equal(hook({ ...zoom, at_ms: 0 }), false, "a finished first frame shows its label");
  assert.equal(hook(text({ at_ms: 200 })), false);
  const stack = (first) => ({ move: "version-stack", at_ms: 200, props: { versions: [first, { label: "B", text: "Finally" }] }, duration_ms: 1500 });
  assert.equal(hook(stack({ label: "A" })), false);
});

test("a finished first frame does not hide a still opening", () => {
  const list = { move: "list-wave", at_ms: 0, props: { items: ["Flour", "Water", "Salt", "Time"] }, duration_ms: 2500 };
  const still = (at_ms) => {
    const m = film({});
    m.scenes[0] = { id: "s0", duration_ms: 7000, visual: stage, animations: [{ ...list, at_ms }] };
    const r = validate({ ...m, scenes: [m.scenes[0]] });
    return [...r.errors, ...r.warnings].some((x) => x.scene === "s0" && /nothing new|static|still/i.test(x.message));
  };
  assert.equal(still(0), true);
  assert.equal(still(200), false);
});

test("transitions do not move a cut or change the film length", () => {
  const m = example();
  const plain = example();
  plain.scenes.forEach((s) => delete s.transition_in);
  assert.ok(m.scenes.some((s) => s.transition_in));
  assert.deepEqual(cutFrames(m), cutFrames(plain));
});

test("a new animation or transition needs a new approval", () => {
  const a = example();
  const base = approvalHash(a);
  const b = example();
  b.scenes[1].animations[0].duration_ms = 999;
  assert.notEqual(approvalHash(b), base);
  const c = example();
  c.scenes[1].transition_in = { move: "colour-dip" };
  assert.notEqual(approvalHash(c), base);
});

test("the narrated example passes the whole audit, and its pictures exist", () => {
  const res = validate(example(), {});
  assert.deepEqual(res.errors, []);
  for (const p of example().scenes.flatMap((s) => (s.animations ?? []).flatMap(animationAssets))) assert.ok(existsSync(join(ROOT, dirname(EXAMPLE), p)), p);
});

test("the examples in the guide are valid as printed", () => {
  const guide = readFileSync(join(ROOT, "skills/animation-moves/SKILL.md"), "utf8");
  const blocks = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  assert.equal(blocks.length, 4);
  const [scene, two, detail, transition] = blocks;
  assert.deepEqual(found(film({ duration_ms: 9000, captions: "none", ...JSON.parse(scene) })), []);
  assert.deepEqual(found(film({ duration_ms: 9000, ...JSON.parse(`{${two}}`) })), []);
  assert.deepEqual(found(film({ tts_script: "Look at the signature at the end of the page", animations: [JSON.parse(detail)] })), []);
  assert.deepEqual(found(film(JSON.parse(`{${transition}}`))), []);
});

test("the example of every animation and exit leaves time to read it", () => {
  for (const e of [...listAnimations()].filter((x) => ["animation", "exit"].includes(x.recipe.kind))) {
    const { value } = manifestRecipe(e, { atMs: 1000 });
    assert.deepEqual(found(film({ duration_ms: 20000, animations: [value] })), [], e.slug);
  }
});
