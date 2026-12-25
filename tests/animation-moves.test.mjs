import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { EXITS, EXITS_THAT_STAY, MOVES, REGIONS, TRANSITIONS, contrast, frameTree, placePicture, settleOf, splitMark, stageBox, themeOf, toHtml, treeText } from "../scripts/lib/animation-draw.mjs";
import { bySlug, byKind, getAnimation, listAnimations, loadAnimations, loadCatalogue, missingProps } from "../scripts/lib/animation-moves.mjs";
import { animationAssets, animationText, drawAt, scheduleAnimation } from "../scripts/lib/animation-schedule.mjs";
import { requiredHoldMs } from "../scripts/lib/animation-gates.mjs";
import { buildAnimationPage } from "../scripts/lib/animation-html.mjs";
import { greyBoxManifest, greyBoxSvg } from "../scripts/lib/grey-box.mjs";
import { EASINGS } from "../scripts/lib/motion.mjs";
import { build } from "../scripts/animation-move.mjs";
import { demoManifest, demoScene, sheetTimes } from "../scripts/animation-demo.mjs";
import { buildRenderPayload } from "../scripts/render-manifest.mjs";
import { validate } from "../scripts/validate-manifest.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "scripts/animation-move.mjs");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const all = loadAnimations();
const schema = JSON.parse(read("skills/manifest/schema/manifest.schema.json"));
const FRAMES = [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1080, height: 1080 }].map((f) => ({ ...f, brand: {}, asset: (p) => p }));
const item = (slug, frame = FRAMES[0]) => {
  const e = bySlug(slug);
  const anim = { move: slug, props: e.example.props };
  return scheduleAnimation({ duration_ms: 20000, animations: [anim] }, anim, bySlug, { frame });
};
const walk = (n, fn) => {
  if (!n || typeof n !== "object") return;
  fn(n);
  n.children.forEach((c) => walk(c, fn));
};

test("catalogue: 39 complete entries with unique ids, slugs and aliases in 9 categories", () => {
  assert.equal(all.length, 39);
  const { categories, attribution } = loadCatalogue();
  assert.equal(categories.length, 9);
  assert.match(JSON.stringify(attribution), /Emil Kowalski/);
  assert.equal(new Set(all.map((a) => a.id)).size, all.length);
  const names = all.flatMap((a) => [a.slug, ...a.aliases]);
  assert.equal(new Set(names).size, names.length, "a slug or alias points at one entry only");
  for (const a of all) {
    assert.ok(categories.includes(a.category), `${a.slug}: category`);
    for (const k of ["name", "says", "when_to_use", "when_not", "cue"]) assert.ok(a[k]?.length > 2, `${a.slug}: ${k}`);
    assert.ok(Object.hasOwn(EASINGS, a.easing), `${a.slug}: easing ${a.easing}`);
    assert.ok(!a.duration_ms || a.duration_ms >= 200, `${a.slug}: duration`); // 0 = set by the content
    assert.ok(Number.isFinite(a.min_hold_ms), `${a.slug}: hold`);
    // min_hold_ms is for the picture alone; with words on screen the reading rule decides
    if (a.reading && a.recipe.kind === "animation" && animationText({ move: a.slug, props: a.example.props })) assert.ok(requiredHoldMs(item(a.slug), a) >= 2500, `${a.slug}: text stays 2.5 s`);
    assert.doesNotMatch(JSON.stringify(a), /\$\d/, `${a.slug}: no dollar-digit`);
  }
  for (const c of categories) assert.ok(listAnimations({ category: c }).length, `${c} is not empty`);
});

test("every entry can be drawn, and every drawing is in the catalogue", () => {
  assert.deepEqual(byKind("animation").sort(), Object.keys(MOVES).sort());
  assert.deepEqual(byKind("exit").sort(), Object.keys(EXITS).sort());
  assert.deepEqual(byKind("transition").sort(), Object.keys(TRANSITIONS).sort());
  const kinds = schema.definitions?.graphic?.properties?.kind?.enum ?? JSON.stringify(schema);
  for (const a of all.filter((x) => x.recipe.kind === "graphic")) assert.ok(kinds.includes(a.recipe.graphic), `${a.slug} -> ${a.recipe.graphic}`);
});

test("the manifest schema lists the same names as the catalogue", () => {
  const a = schema.definitions.animation.properties;
  const t = schema.definitions.transition.properties;
  assert.deepEqual([...a.move.enum].sort(), byKind("animation").sort());
  assert.deepEqual([...a.exit.enum].sort(), byKind("exit").sort());
  assert.deepEqual([...t.move.enum].sort(), byKind("transition").sort());
  assert.deepEqual(a.easing.enum, Object.keys(EASINGS));
  assert.deepEqual(t.easing.enum, Object.keys(EASINGS));
  assert.deepEqual(a.region.enum, REGIONS);
});

test("lookup: exact slug for code, forgiving for people", () => {
  assert.equal(bySlug("Rise In"), null);
  const e = all[0];
  for (const k of [e.id, e.id.toLowerCase(), e.slug, e.name, ...e.aliases]) assert.equal(getAnimation(k)?.slug, e.slug, k);
  assert.equal(getAnimation("no-such-move"), null);
  assert.deepEqual(missingProps(bySlug("word-swap"), {}).length > 0, true);
});

test("each move draws in every format, moves, comes to rest and stays there", () => {
  for (const frame of FRAMES)
    for (const slug of Object.keys(MOVES)) {
      const it = item(slug, frame);
      const html = (ms) => toHtml(drawAt(it, ms, frame));
      assert.ok(it.settle > 0 && it.settle < 8000, `${slug}: settle ${it.settle}`);
      assert.notEqual(html(it.moves + 40), html(it.settle), `${slug}: something moves`);
      const rest = (ms) => (slug === "typewriter" ? treeText(drawAt(it, ms, frame)) : html(ms)); // its cursor goes on blinking
      assert.equal(rest(it.settle + 1), rest(it.settle + 900), `${slug}: still at rest`);
      walk(drawAt(it, it.settle, frame), (n) => {
        for (const [k, v] of Object.entries(n.style)) {
          assert.doesNotMatch(String(v), /NaN|undefined|Infinity/, `${slug}: ${k}: ${v}`);
          if (/^(left|top|right|bottom|width|height|fontSize|margin.*|padding.*|borderRadius|gap)$/.test(k) && typeof v === "number")
            assert.equal(v, 0, `${slug}: ${k} needs a unit`);
        }
        for (const [k, v] of Object.entries(n.attrs)) assert.doesNotMatch(String(v), /NaN|undefined|Infinity/, `${slug}: ${k}=${v}`);
      });
    }
});

test("a frame depends on its time only: any order gives the same picture", () => {
  const it = item("list-wave");
  const at = [900, 0, 350, 120];
  const once = at.map((ms) => toHtml(drawAt(it, ms, FRAMES[0]) ?? { tag: "i", attrs: {}, style: {}, children: [] }));
  const again = [...at].reverse().map((ms) => toHtml(drawAt(it, ms, FRAMES[0]))).reverse();
  assert.deepEqual(once, again);
});

test("poster: the first frame of a film is drawn finished, with all its words", () => {
  const anim = { move: "mask-reveal", at_ms: 0, props: { lines: ["Good bread", "is mostly waiting"] } };
  const scene = { duration_ms: 6000, animations: [anim] };
  const first = scheduleAnimation(scene, anim, bySlug, { isFirstScene: true });
  const later = scheduleAnimation(scene, anim, bySlug);
  assert.equal(first.poster, true);
  assert.equal(toHtml(drawAt(first, 0, FRAMES[0])), toHtml(drawAt(later, later.settle, FRAMES[0])));
  assert.notEqual(toHtml(drawAt(later, 0, FRAMES[0])), toHtml(drawAt(later, later.settle, FRAMES[0])));
});

test("exits leave after hold_ms; only the parked one stays", () => {
  for (const slug of Object.keys(EXITS)) {
    const anim = { move: "scale-settle", at_ms: 0, hold_ms: 2000, exit: slug, props: { text: "Goal: 75%" } };
    const it = scheduleAnimation({ duration_ms: 9000, animations: [anim] }, anim, bySlug);
    assert.ok(drawAt(it, 1999, FRAMES[0]));
    assert.equal(Boolean(drawAt(it, 6000, FRAMES[0])), EXITS_THAT_STAY.has(slug), slug);
  }
});

test("anchors: start on the word, land on the word, items in speaking order", () => {
  const words = "rest then bake then rest again".split(" ");
  const scene = { tts_script: words.join(" "), duration_ms: 6000, word_timings: words.map((w, i) => ({ word: w, start_ms: i * 1000, end_ms: i * 1000 + 400 })) };
  const list = { move: "list-wave", anchor: "rest", item_anchors: ["rest", "bake", "rest"], props: { items: ["a", "b", "c"] } };
  assert.deepEqual(scheduleAnimation(scene, list, bySlug).cues, [0, 2000, 4000]);
  const start = { move: "scale-settle", anchor: "bake", props: { text: "Bake" } };
  assert.equal(scheduleAnimation(scene, start, bySlug).at, 2000);
  const land = scheduleAnimation(scene, { ...start, cue: "land" }, bySlug);
  assert.equal(land.at + land.settle, 2000);
});

test("a mark on a picture stays on its detail when the crop changes", () => {
  const p = { image_size: [3000, 2000], at: { x: 0.62, y: 0.8, w: 0.2, h: 0.1 } };
  for (const [W, H] of [[1920, 1080], [1080, 1920], [1080, 1080]]) {
    const pic = placePicture(p, W, H);
    assert.ok(Math.abs((pic.box.x - pic.x) / pic.w - 0.62) < 1e-9 && Math.abs((pic.box.y - pic.y) / pic.h - 0.8) < 1e-9);
    assert.ok(pic.x <= 0 && pic.y <= 0 && pic.x + pic.w >= W - 1e-6 && pic.y + pic.h >= H - 1e-6, "the picture covers the frame");
    assert.ok(pic.box.x >= -1e-6 && pic.box.x + pic.box.w <= W + 1e-6, "the detail is in the frame");
  }
});

test("drawn content stays in the phone safe zone, and text contrasts with its ground", () => {
  for (const r of REGIONS) {
    const b = stageBox(1080, 1920, r);
    assert.ok(b.x >= 120 - 1e-6 && b.x + b.w <= 960 + 1e-6 && b.y >= 260 - 1e-6 && b.y + b.h <= 1440 + 1e-6, r);
  }
  for (const palette of [["#ffffff", "#ffee00", "#fafafa"], ["#000000", "#0044ff", "#111111"], []]) {
    const t = themeOf({ palette });
    assert.ok(contrast(t.ink, t.bg) >= 4.5, palette.join());
  }
  assert.equal(splitMark("made at night", "noon"), null);
});

test("text in props is escaped in HTML and cannot close the script", () => {
  const nasty = '</script><img src=x onerror="alert(1)">';
  const anim = { move: "scale-settle", props: { text: nasty } };
  const tree = frameTree(scheduleAnimation({ duration_ms: 5000 }, anim, bySlug).spec, 3000, FRAMES[0]);
  assert.ok(treeText(tree).includes(nasty));
  assert.doesNotMatch(toHtml(tree), /<img|<\/script>/);
  assert.equal(buildAnimationPage([anim], { title: nasty }).match(/<\/script>/g).length, 1);
});

// A tiny DOM, enough for the page's own patch(): what a browser would hold after seek().
function runPage(html, { gsap } = {}) {
  class Node_ {
    constructor(tag) { this.tagName = tag; this.nodeType = tag ? 1 : 3; this.childNodes = []; this.attributes = []; }
    getAttribute(k) { return this.attributes.find((a) => a.name === k)?.value ?? null; }
    setAttribute(k, v) { const a = this.attributes.find((x) => x.name === k); if (a) a.value = String(v); else this.attributes.push({ name: k, value: String(v) }); }
    removeAttribute(k) { this.attributes = this.attributes.filter((a) => a.name !== k); }
    appendChild(c) { this.childNodes.push(c); return c; }
    removeChild(c) { this.childNodes.splice(this.childNodes.indexOf(c), 1); }
    replaceChild(n, o) { this.childNodes[this.childNodes.indexOf(o)] = n; }
    get lastChild() { return this.childNodes.at(-1); }
  }
  const stage = new Node_("div");
  const listeners = {};
  const document = { getElementById: () => stage, createElement: (t) => new Node_(t), createElementNS: (_, t) => new Node_(t), createTextNode: (d) => Object.assign(new Node_(null), { data: d }) };
  const window = { addEventListener: (k, f) => (listeners[k] = f), gsap };
  const ctx = vm.createContext({ window, document, navigator: { webdriver: true }, location: { hash: "" } });
  vm.runInContext(/<script>([\s\S]*)<\/script>/.exec(html)[1], ctx);
  const show = (n) => (n.nodeType === 3 ? n.data : { tag: n.tagName, attrs: Object.fromEntries(n.attributes.map((a) => [a.name, a.value])), children: n.childNodes.map(show) });
  return { window, listeners, tree: () => stage.childNodes.map(show) };
}

test("the HTML page draws the same tree as the compositor, at any second and in any order", () => {
  for (const slug of ["list-wave", "zoom-to-detail", "line-draw", "code-reveal"]) {
    const anim = { move: slug, props: bySlug(slug).example.props };
    const page = runPage(buildAnimationPage([anim], { assetBase: "art/" }));
    const it = item(slug);
    const frame = { ...FRAMES[0], asset: (p) => `art/${p}` };
    for (const s of [2, 0.2, 1]) {
      page.window.VFMotion.seek(s);
      const [got] = page.tree();
      const texts = [];
      const gather = (n) => (typeof n === "string" ? texts.push(n) : n.children.forEach(gather));
      gather(got);
      const want = toHtml(drawAt(it, s * 1000, frame));
      const back = (n) => (typeof n === "string" ? n : { tag: n.tag, n: n.children.map(back) });
      const shape = (n) => (typeof n !== "object" ? String(n) : { tag: n.tag, n: n.children.map(shape) });
      assert.deepEqual(back(got), shape(drawAt(it, s * 1000, frame)), `${slug} at ${s}`);
      const style = got.attrs.style;
      assert.ok(want.replace(/&quot;/g, '"').startsWith(`<div style="${style}`), `${slug}: root style at ${s}`);
    }
  }
});

test("the HTML page starts each move on the compositor's frame, and lasts until the last one has left", () => {
  const anim = { move: "scale-settle", at_ms: 1010, props: { text: "Goal" }, hold_ms: 6000, exit: "lift-out" };
  const page = runPage(buildAnimationPage([anim]));
  page.window.VFMotion.seek(29 / 30);
  assert.equal(page.tree().length, 0);
  page.window.VFMotion.seek(1); // 1010 ms is frame 30 at 30 fps
  assert.equal(page.tree().length, 1);
  assert.ok(page.window.VFMotion.duration * 1000 >= 1010 + 6000 + bySlug("lift-out").duration_ms);
  const said = { tts_script: "one two three four five six seven eight nine ten" };
  const spoken = runPage(buildAnimationPage([{ move: "scale-settle", anchor: "ten", props: { text: "Goal" } }], { scene: said }));
  assert.ok(spoken.window.VFMotion.duration < 10, "a narration without times is estimated from its words");
  assert.throws(() => buildAnimationPage([anim], { width: '1"><script>' }), /numbers above 0/);
});

test("a caption said twice follows the time it is placed on", () => {
  const scene = { duration_ms: 8000, tts_script: "time does it and then again time does it" };
  const at = (over) => scheduleAnimation(scene, { move: "kinetic-caption", props: { text: "time does it" }, ...over }, bySlug);
  assert.equal(at({}).at, 0);
  for (const it of [at({ anchor: "time", occurrence: 2 }), at({ at_ms: 5000 })]) {
    assert.ok(it.words[2] > it.words[1] && it.words[1] > 0, JSON.stringify(it.words));
  }
  assert.equal(at({ at_ms: 7900 }).words, undefined, "said before it shows: an even pace");
});

test("early beats: the cursor is there by the tap, and no arrow leaves before its first box", () => {
  const cursor = (cue, t) => {
    const it = item("cursor-tap");
    return /<path d="(M [\d.]+ [\d.]+)/.exec(toHtml(frameTree(it.spec, t, { ...FRAMES[0], cues: [cue] })))[1];
  };
  assert.equal(cursor(200, 200), cursor(200, 3000));
  const chain = scheduleAnimation({ duration_ms: 8000 }, { move: "step-chain", duration_ms: 1000, props: { steps: ["a", "b"] } }, bySlug);
  const dash = (t) => Number(/stroke-dashoffset:([\d.]+)/.exec(toHtml(frameTree(chain.spec, t, { ...FRAMES[0], cues: [500, 600] })))[1]);
  assert.equal(dash(490), 1);
  assert.ok(dash(900) < 1);
});

test("a label stays in the safe zone when its detail does not", () => {
  const tall = { width: 1080, height: 1920, brand: {} };
  const safe = stageBox(1080, 1920);
  for (const y of [0, 0.96]) {
    const props = { image: "a.svg", image_size: [1080, 1920], at: { x: 0.4, y, w: 0.2, h: 0.03 }, label: "Here" };
    const it = scheduleAnimation({ duration_ms: 5000 }, { move: "circle-mark", props }, bySlug);
    const top = Number(/top:([\d.]+)px;[^"]*">Here</.exec(toHtml(frameTree(it.spec, 3000, tall)))[1]);
    assert.ok(top >= safe.y && top < safe.y + safe.h, `label at ${top}`);
  }
});

test("fields that change the drawing do change it: typing time, dip curve, list without words", () => {
  const typed = scheduleAnimation({ duration_ms: 9000 }, { move: "typewriter", duration_ms: 2000, props: { text: "twenty two characters." } }, bySlug);
  assert.equal(typed.settle, 2000);
  const shown = (t) => /><span>([^<]*)/.exec(toHtml(drawAt(typed, t, FRAMES[0])))[1].length;
  assert.deepEqual([shown(0), shown(1000), shown(2000)], [0, 11, 22]);
  assert.notEqual(TRANSITIONS["colour-dip"](0.1, { easing: "linear" }).cover.opacity, TRANSITIONS["colour-dip"](0.1).cover.opacity);
  const list = { move: "list-wave", anchor: "four", cue: "land", item_anchors: [null], props: { items: ["a", "b", "c", "d", "e"] } };
  const scene = { duration_ms: 8000, tts_script: "one two three four five six seven eight" };
  const it = scheduleAnimation(scene, list, bySlug);
  assert.ok(Math.abs(it.at + it.settle - 3000) < 2, `lands at ${it.at + it.settle}`);
});

test("reading text follows the drawing, and easing names are not object methods", () => {
  assert.equal(animationText({ move: "word-swap", props: { text: "Use SPEED now", mark: "speed", to: "care and time" } }), "Use care and time now");
  assert.throws(() => TRANSITIONS["push-slide"](0.5, { easing: "toString" }), /Unknown easing/);
});

test("nothing on screen is empty text, and a colour without # is not a colour", () => {
  assert.equal(toHtml(null) + treeText(null), "");
  assert.equal(themeOf({ palette: ["112233", "ff0000"] }).accent, "#ffd24a");
});

test("the HTML page answers hf-seek and gives a paused timeline to HyperFrames", () => {
  const anim = { move: "rise-in", props: bySlug("rise-in").example.props };
  const calls = [];
  const gsap = { timeline: (o) => (calls.push(o), { to: (target, v) => calls.push(v) }) };
  const html = buildAnimationPage([anim], { durationMs: 4000 });
  const page = runPage(html, { gsap });
  assert.match(html, /data-composition-id="main"/);
  assert.equal(calls[0].paused, true);
  assert.equal(calls[1].duration, 4);
  assert.ok(page.window.__timelines.main);
  page.listeners["hf-seek"]({ detail: { time: 3 } });
  assert.equal(page.tree().length, 1);
  assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)/, "no network");
  assert.doesNotMatch(html, /^(import|export) /m);
});

test("CLI: list, get and every target of build", () => {
  const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { encoding: "utf8" });
  assert.match(run("list"), /Total: 39 animations/);
  assert.match(run("list", "--category", "emphasis"), /arrow-point/);
  assert.match(run("get", "before-after-wipe"), /When not:/);
  const block = JSON.parse(run("build", "--move", "arrow-point", "--anchor", "clock", "--json"));
  assert.equal(block.field, "scene.animations[]");
  assert.equal(block.value.anchor, "clock");
  assert.match(run("build", "--move", "push-slide", "--target", "remotion"), /<SceneTransition/);
  assert.match(run("build", "--move", "rise-in", "--target", "html"), /VFMotion/);
  assert.match(run("build", "--move", "zoom-to-detail", "--target", "html", "--grey-box"), /data:image\/svg/);
});

test("CLI: wrong input ends with a clear message and a non-zero exit", () => {
  const bad = (...a) => {
    const r = spawnSync(process.execPath, [CLI, ...a], { encoding: "utf8" });
    assert.notEqual(r.status, 0, a.join(" "));
    assert.doesNotMatch(r.stderr, /\n\s+at /, "no stack trace");
    return r.stderr;
  };
  assert.match(bad("get", "nope"), /Unknown animation "nope"/);
  assert.match(bad("build", "--move", "word-swap", "--props", "{}"), /needs:/);
  assert.match(bad("build", "--move", "rise-in", "--props", "{oops"), /not valid JSON/);
  assert.match(bad("build", "--move", "rise-in", "--exit", "lift-out"), /--hold/);
  assert.match(bad("build", "--move", "rise-in", "--grey-box"), /--target html/);
  assert.match(bad("build", "--move", "rise-in", "--easing", "toString"), /--easing must be one of/);
  assert.match(bad("build", "--move", "list-wave", "--props", '{"items": "abc"}'), /list of texts/);
  assert.match(bad("build", "--move", "rise-in", "--region", "top"), /--region must be one of/);
  assert.match(bad("build", "--move", "rise-in", "--duration", "0"), /--duration must be above 0/);
  assert.match(bad("list", "--category", "Magic"), /No category/);
});

test("the recipe for every entry is valid: python runs, manifest blocks pass the validator", () => {
  assert.match(execFileSync("python3", ["-B", "-c", build({ move: "list-wave", target: "python", fps: "24" })], { cwd: ROOT, encoding: "utf8" }), /1\.0/);
  for (const e of all) assert.ok(build({ move: e.slug }).length > 20, e.slug);
});

test("the demo reel shows every entry and passes the audit; the sheet has two frames of each", () => {
  const m = demoManifest();
  assert.deepEqual(m.scenes.slice(1).map((s) => s.id), all.map((a) => a.slug));
  const res = validate(m, {});
  assert.deepEqual(res.errors, []);
  const total = m.scenes.reduce((n, s) => n + s.duration_ms, 0) / 1000;
  const times = sheetTimes(m);
  assert.equal(times.length, m.scenes.length * 2);
  assert.ok(times.every((t) => t.s >= 0 && t.s < total));
  for (const p of all.map(demoScene).flatMap((s) => (s.animations ?? []).flatMap(animationAssets))) assert.ok(existsSync(join(ROOT, "examples/animation-moves", p)), p);
});

test("grey-box: pictures become boxes, everything else stays, and it works before any picture exists", () => {
  const names = [];
  const put = (name, opts = {}) => (names.push(name), `box/${opts.plane ?? 0}.svg`);
  const m = {
    fps: 30,
    scenes: [
      { id: "a", duration_ms: 3000, _audio: "a.mp3", visual: { source: "clip", asset: "x/shot.mp4", shot: { motion: "push" }, overlay: { headline: "Hi" } } },
      { id: "b", visual: { source: "image", visual_brief: "a baker at work" } },
      { id: "c", visual: { source: "code", component: "AnimationStage" }, animations: [{ move: "zoom-to-detail", props: { image: "p.jpg", image_size: [3000, 2000], label: "p.jpg" } }] },
      { id: "d", visual: { source: "parallax-2.5d", parallax: { planes: [{ path: "1.png", depth: 0.1 }, { path: "2.png", depth: 0.9 }] } } },
    ],
  };
  const before = JSON.stringify(m);
  const g = greyBoxManifest(m, put);
  assert.equal(JSON.stringify(m), before, "the plan is not changed");
  assert.deepEqual(g.scenes[0].visual, { source: "image", asset: "box/0.svg", shot: { motion: "push" }, overlay: { headline: "Hi" } });
  assert.equal(g.scenes[0]._audio, "a.mp3");
  assert.ok(names.includes("a baker at work"));
  assert.equal(g.scenes[2].animations[0].props.image, "box/0.svg");
  assert.equal(g.scenes[2].animations[0].props.label, "p.jpg", "text that looks like a path is text");
  assert.deepEqual(g.scenes[3].visual.parallax.planes, [{ path: "box/0.svg", depth: 0.1 }, { path: "box/1.svg", depth: 0.9 }]);
  assert.match(greyBoxSvg('<b>"x"</b>'), /&lt;b&gt;/);
});

test("render-manifest --grey-box: half size, its own file name, Remotion only", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-grey-"));
  try {
    const file = join(dir, "manifest.json");
    writeFileSync(file, JSON.stringify({ title: "t", format: ["9:16"], scenes: [] }));
    const p = buildRenderPayload([file, "--grey-box"]);
    assert.equal(p.grey_box, true);
    assert.equal(p.scale, 0.5);
    assert.match(p.out_path, /t-grey-box-9x16\.mp4$/);
    const plain = buildRenderPayload([file]);
    assert.equal("grey_box" in plain || "scale" in plain, false);
    writeFileSync(file, JSON.stringify({ compositor: "hyperframes", scenes: [] }));
    assert.throws(() => buildRenderPayload([file, "--grey-box"]), /remotion compositor only/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the guide lists every entry with its own numbers, and every guide that sends people to the camera library sends them here too", () => {
  const guide = read("skills/animation-moves/SKILL.md");
  assert.match(guide, /^---\nname: animation-moves\n/);
  assert.match(guide, /Emil Kowalski/);
  assert.match(guide, /Grey boxes first, Blender only for depth or physics/);
  for (const a of all) {
    const row = guide.split("\n").find((l) => l.startsWith(`| \`${a.id}\` | \`${a.slug}\` |`));
    assert.ok(row, `${a.slug} has a row`);
    for (const v of [a.says, a.when_to_use, a.when_not, a.duration_ms ? `${a.duration_ms} ms` : ""]) assert.ok(row.includes(v), `${a.slug}: "${v}"`);
  }
  const wired = [
    "README.md", "agents/director.md", "commands/video.md", "commands/music-video.md", "docs/ARCHITECTURE.md", "docs/ROADMAP.md", "docs/image-to-video-clips.md",
    "skills/video/SKILL.md", "skills/quality-rules/SKILL.md", "skills/manifest/SKILL.md", "skills/remotion-compose/SKILL.md", "skills/real-footage/SKILL.md", "skills/camera-movements/SKILL.md",
  ];
  for (const f of wired) {
    const text = read(f);
    assert.match(text, /animation-moves/, f);
    for (const m of text.matchAll(/(\d+)(?: named)? (?:animation moves|animations|moves in\s+`skills\/animation-moves)/gi)) assert.equal(Number(m[1]), all.length, `${f}: "${m[0]}"`);
  }
});
