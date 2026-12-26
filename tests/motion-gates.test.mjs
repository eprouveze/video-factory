// Negative controls for the motion gates (frames, hold, ease, stagger, fonts, canvas): one
// good plan, one defect at a time, and the defect must fail on exactly its own gate. The
// engines are checked too, because a plan that passes means nothing if the engine snaps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { validate } from "../scripts/validate-manifest.mjs";
import { loadedFonts, settleMs, unloadedFont } from "../scripts/lib/motion-gates.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

const good = () => ({
  version: "1",
  title: "launch",
  format: ["16:9", "1:1"],
  fps: 30,
  total_frames: 450,
  brand: { palette: ["#0b0b0f", "#ffd24a"], font: "Inter, sans-serif" },
  hook: { type: "bold_claim", text: "Ship it today." },
  rules: { graphic_per_sentence: false },
  through_line: { kind: "counter", states: [{ scene: "s1", value: 1 }, { scene: "s2", value: 2 }] },
  scenes: [
    {
      id: "s1",
      tts_script: "one two three four five six seven eight nine ten",
      duration_ms: 10000,
      visual: { source: "code", component: "TitleCard", props: { headline: "Ship it today." } },
      graphics: [
        { kind: "counter", anchor: "two", box: { x: 100, y: 100, width: 400, height: 200 }, props: { from: 0, to: 90 } },
        { kind: "bar", anchor: "four", props: { items: [{ label: "a", value: 1 }, { label: "b", value: 2 }] } },
      ],
    },
    {
      id: "s2",
      tts_script: "one two three four five",
      duration_ms: 5000,
      visual: { source: "code", component: "CTA", props: { headline: "Go." } },
      graphics: [{ kind: "gauge", anchor: "two", props: { value: 0.5 } }],
    },
  ],
});

// apply one defect; return the gates that fail
const failing = (defect) => {
  const m = good();
  defect(m);
  return [...new Set(validate(m).errors.map((e) => e.gate))];
};

test("the good plan passes every gate", () => {
  assert.deepEqual(validate(good()).errors, []);
});

test("frames: scenes that do not add up to the total fail", () => {
  assert.deepEqual(failing((m) => (m.total_frames = 451)), ["frames"]);
  assert.deepEqual(failing((m) => (m.scenes[1].duration_ms = 5034)), ["frames"], "one frame too many");
  assert.deepEqual(failing((m) => (m.audio_master_duration_ms = 16000)), ["frames"]);
  assert.deepEqual(failing((m) => { delete m.total_frames; m.scenes[1].duration_ms = NaN; }).includes("frames"), true);
  // a hole between two placed scenes: the scenes play 14 s, the film claims 15 s
  assert.deepEqual(
    failing((m) => {
      delete m.total_frames;
      m.scenes.forEach((s) => delete s.duration_ms);
      Object.assign(m.scenes[0], { in_ms: 0, out_ms: 9000 });
      Object.assign(m.scenes[1], { in_ms: 10000, out_ms: 15000 });
    }),
    ["frames"],
  );
});

test("frames: rounding is the compositor's, scene by scene", () => {
  // 3 x 1016 ms = 3048 ms = 91 frames in one go, but each scene rounds to 30: 90 frames play
  const m = { fps: 30, total_frames: 91, scenes: ["a", "b", "c"].map((id) => ({ id, duration_ms: 1016 })) };
  const frames = () => validate(m).errors.filter((e) => e.gate === "frames");
  assert.equal(frames().length, 1);
  m.total_frames = 90;
  assert.deepEqual(frames(), []);
});

test("hold: key content under 1.5 s at rest fails, at 1.5 s passes", () => {
  // the counter settles 700 ms after it enters
  assert.deepEqual(failing((m) => (m.scenes[0].graphics[0].hold_ms = 2199)), ["hold"]);
  assert.deepEqual(failing((m) => (m.scenes[0].graphics[0].hold_ms = 2200)), []);
  // entering on the last word leaves 1000 ms before the cut
  assert.deepEqual(failing((m) => (m.scenes[1].graphics[0].anchor = "five")), ["hold"]);
});

test("hold: text that has only just finished arriving fails, even with its reading time met", () => {
  const line = (hold_ms) =>
    failing((m) =>
      m.scenes[0].graphics.push({ kind: "terminal", anchor: "five", hold_ms, props: { lines: ["x".repeat(120)] } }),
    );
  assert.deepEqual(line(4000), ["hold"], "typed at 3750 ms, gone at 4000");
  assert.deepEqual(line(5250), []);
});

test("ease: a counter that snaps, stands still or has no number fails", () => {
  const props = (p) => failing((m) => Object.assign(m.scenes[0].graphics[0].props, p));
  assert.deepEqual(props({ roll_s: 0 }), ["ease"]);
  assert.deepEqual(props({ roll_s: 0.1 }), ["ease"]);
  assert.deepEqual(props({ to: 0 }), ["ease"]);
  assert.deepEqual(props({ to: "90" }), ["ease"]);
  assert.deepEqual(props({ roll_s: 1.2 }), []);
  // fractional counter that rounds to identical displayed digits at effective precision
  assert.deepEqual(props({ from: 0, to: 0.4 }), ["ease"]);
  assert.deepEqual(props({ from: 0, to: 0.4, decimals: 0 }), ["ease"]);
  assert.deepEqual(props({ from: 0, to: 0.4, decimals: 1 }), []);
  assert.deepEqual(props({ from: 10.001, to: 10.004, decimals: 2 }), ["ease"]);
  assert.deepEqual(props({ from: 0, to: 0.5 }), []);
});

test("stagger: repeats entering together, or a list cut off before its last item, fail", () => {
  assert.deepEqual(
    failing((m) => m.scenes[0].graphics.push({ kind: "bar", anchor: "four", props: { items: [{ label: "c", value: 3 }] } })),
    ["stagger"],
  );
  assert.deepEqual(
    failing((m) => m.scenes[0].graphics.push({ kind: "bar", anchor: "five", props: { items: [{ label: "c", value: 3 }] } })),
    [],
  );
  // ten bars, 180 ms apart, need 2.1 s to arrive; the graphic leaves after 2 s
  assert.deepEqual(
    failing((m) => {
      const bar = m.scenes[0].graphics[1];
      bar.hold_ms = 2000;
      bar.props.items = Array.from({ length: 10 }, (_, i) => ({ label: "x", value: i }));
    }),
    ["stagger", "hold"],
  );
  // a 120-character line types for 3.75 s with 3 s left; one word, so reading time is content.
  // Remotion shows the full line for none of it, so hold fails too.
  assert.deepEqual(
    failing((m) =>
      m.scenes[0].graphics.push({ kind: "terminal", anchor: "eight", props: { lines: ["x".repeat(120)] } }),
    ),
    ["stagger", "hold"],
  );
});

test("fonts: a brand font nothing loads fails; loaded and system fonts pass", () => {
  assert.deepEqual(failing((m) => (m.brand.font = "Space Grotesk, sans-serif")), ["fonts"]);
  // unspaced module identifiers must not match spaced CSS family names
  assert.deepEqual(failing((m) => (m.brand.font = "IBMPlexMono, monospace")), ["fonts"]);
  assert.deepEqual(failing((m) => (m.brand.font = "HelveticaNeue, sans-serif")), ["fonts"]);
  for (const f of ["Inter", "'IBM Plex Mono', monospace", "Georgia, serif", "Helvetica Neue, sans-serif", "system-ui"])
    assert.deepEqual(failing((m) => (m.brand.font = f)), [], f);
});

test("fonts: an import that is never called does not count as loaded", () => {
  const line = 'import { loadFont as loadX } from "@remotion/google-fonts/SpaceGrotesk";\n';
  assert.equal(unloadedFont("Space Grotesk", loadedFonts(line)), "Space Grotesk");
  assert.equal(unloadedFont("Space Grotesk", loadedFonts(`${line}loadX();\n`)), null);
  assert.equal(unloadedFont("SpaceGrotesk", loadedFonts(`${line}loadX();\n`)), "SpaceGrotesk");
});

test("fonts: every font the Remotion compositor names is loaded before frame 0", () => {
  const named = (src) =>
    [...src.matchAll(/(?:const MONO =|brand\?\.font \?\?)\s*"([^"]+)"/g)].map((m) => m[1]);
  const files = ["", "components/"].flatMap((d) =>
    readdirSync(join(ROOT, "remotion/src", d)).filter((f) => f.endsWith(".tsx")).map((f) => `remotion/src/${d}${f}`),
  );
  const stacks = files.flatMap((f) => named(read(f)));
  assert.ok(stacks.some((s) => s.includes("IBM Plex Mono")) && stacks.some((s) => s.includes("Inter")));
  assert.deepEqual(stacks.map((s) => unloadedFont(s)).filter(Boolean), []);
  // negative control: with only Inter loaded, the mono stack is caught
  assert.ok(stacks.some((s) => unloadedFont(s, new Set(["inter"])) === "IBM Plex Mono"));
});

test("canvas: a box off the frame fails in the format it leaves", () => {
  const box = (b) => failing((m) => Object.assign(m.scenes[0].graphics[0].box, b));
  assert.deepEqual(box({ x: -1 }), ["canvas"]);
  assert.deepEqual(box({ y: 1000 }), ["canvas"]);
  assert.deepEqual(box({ x: 700 }), ["canvas"], "fits 16:9, leaves 1:1");
  assert.deepEqual(box({ x: 680 }), [], "touches the 1:1 edge");
  // 9:16 stays with the tighter safe zone, and is still held to the frame when that rule is off
  const tall = (safe_zone, y) =>
    failing((m) => {
      m.format = ["9:16"];
      m.rules.safe_zone = safe_zone;
      Object.assign(m.scenes[0].graphics[0].box, { x: 200, y });
    });
  assert.deepEqual(tall(true, 1800), ["safe-zone"]);
  assert.deepEqual(tall(false, 1800), ["canvas"]);
  assert.deepEqual(tall(false, 1700), []);
});

// ── the HyperFrames engine does what the gates assume ────────────────────────────────

// Run vf-graphics.js on a bare DOM and read back what it draws at time t.
function engine(graphic, throughLine, source = read("providers/compositor/engines/vf-graphics.js")) {
  const node = () => ({ style: {}, innerHTML: "", appendChild(c) { this.child = c; } });
  const hud = node();
  const tl = node();
  const window = {
    __EXPLAINER_DATA__: {
      width: 1920, height: 1080, duration: 20,
      graphics: graphic ? [{ start_s: 1, end_s: 20, ...graphic }] : [],
      through_line: throughLine,
    },
  };
  const document = {
    createElement: node,
    getElementById: (id) => ({ "vf-hud": hud, "vf-through-line": tl })[id] ?? null,
  };
  vm.runInNewContext(source, { window, document });
  const { update } = window.VFOverlays.mount(null);
  return { graphic: (t) => (update(t), hud.child.innerHTML), line: (t) => (update(t), tl.innerHTML) };
}
const num = (html) => Number(html.match(/vf-(?:num|tl-val)">([\d.]+)/)[1]);
// 0 → 100: an ease-out is past halfway at half time, still moving, and lands exactly
const eases = (at, start, dur) =>
  at(start + 0.01) < 20 && at(start + dur / 2) > 60 && at(start + dur / 2) < 99 && at(start + dur) === 100;

test("engine: counter, gauge and through-line ease; linear and snapping rolls are caught", () => {
  const counter = (src, props) => {
    const e = engine({ kind: "counter", props: { from: 0, to: 100, ...props } }, null, src);
    return (t) => num(e.graphic(t));
  };
  assert.ok(eases(counter(), 1, 0.7));
  assert.ok(eases(counter(undefined, { roll_s: 2 }), 1, 2), "roll_s is honoured");
  const gauge = engine({ kind: "gauge", props: { value: 1 } });
  assert.ok(eases((t) => num(gauge.graphic(t)), 1, 0.8));
  const line = engine(null, {
    kind: "counter",
    states: [{ value: 0, start_s: 0 }, { value: 100, start_s: 5 }],
  });
  assert.equal(num(line.line(4.9)), 0);
  assert.ok(eases((t) => num(line.line(t)), 5, 0.6));

  // negative controls: the same engine with the ease taken out
  const src = read("providers/compositor/engines/vf-graphics.js");
  const swap = (body) => {
    const out = src.replace("return 1 - Math.pow(1 - clamp(k, 0, 1), 3);", body);
    assert.notEqual(out, src);
    return out;
  };
  assert.equal(eases(counter(swap("return clamp(k, 0, 1);")), 1, 0.7), false, "linear");
  assert.equal(eases(counter(swap("return 1;")), 1, 0.7), false, "snap");
});

test("engine: list items arrive one after the other and all are there at rest", () => {
  const cases = [
    ["bar", { items: [{ value: 5 }, { value: 5 }, { value: 5 }] }, /width:([\d.]+)%/g, 100],
    ["chat", { messages: [{ text: "a" }, { text: "b" }, { text: "c" }] }, /opacity:([\d.]+)/g, 1],
    ["timeline", { points: [{ label: 1 }, { label: 2 }, { label: 3 }] }, /opacity:([\d.]+)/g, 1],
  ];
  for (const [kind, props, re, full] of cases) {
    const e = engine({ kind, props });
    const at = (t) => [...e.graphic(t).matchAll(re)].map((m) => Number(m[1]));
    const early = at(1.1);
    assert.ok(early[0] > 0 && early[2] === 0, `${kind}: ${early}`);
    assert.deepEqual(at(4), [full, full, full], kind);
  }
  const tally = engine({ kind: "tally", props: { count: 5, lit: 5 } });
  const lit = (t) => tally.graphic(t).split("vf-pip lit").length - 1;
  assert.ok(lit(1.2) > 0 && lit(1.2) < 5);
  assert.equal(lit(2), 5);
  // the gate times at most 60 pips, so the engine draws at most 60
  assert.equal(engine({ kind: "tally", props: { count: 100, lit: 100 } }).graphic(5).split("vf-pip lit").length - 1, 60);
  const list = engine({ kind: "checklist", props: { items: ["a", "b", "c"] } });
  const ticks = (t) => list.graphic(t).split("✓").length - 1;
  assert.deepEqual([1.1, 1.25, 1.55, 1.85].map(ticks), [0, 1, 2, 3]);
});

test("engine: the through-line keeps one precision before, during and after a roll", () => {
  const states = [{ value: 0.2, start_s: 0 }, { value: 0.8, start_s: 5 }];
  const shown = (device) => {
    const e = engine(null, { kind: "counter", states, ...device });
    return [1, 5, 5.2, 9].map((t) => e.line(t).match(/vf-tl-val">([\d.]+)/)[1]);
  };
  assert.deepEqual([shown({})[0], shown({})[1], shown({})[3]], ["0.2", "0.2", "0.8"]);
  assert.deepEqual(new Set(shown({}).map((v) => v.length)), new Set([3]));
  assert.deepEqual(new Set(shown({ decimals: 2 }).map((v) => v.length)), new Set([4]));
});

test("engine: a graphic present at frame 0 is already at rest there", () => {
  const e = engine({ kind: "bar", start_s: 0, props: { items: [{ value: 5 }, { value: 5 }] } });
  assert.equal(e.graphic(0).split("width:100.0%").length - 1, 2);
});

test("hold/settleMs: HyperFrames boundary settlement matches actual engine timing (timeline, tally, chat fallback)", () => {
  const withComp = (compositor, graphic, minHold) =>
    failing((m) => {
      m.compositor = compositor;
      if (compositor === "hyperframes") m.compositor_style = "motion";
      if (minHold != null) m.rules.min_hold_ms = minHold;
      m.scenes[0].graphics = [graphic];
    });

  // 2-point timeline finishes at 500 ms in HyperFrames (700 ms in Remotion).
  // Use min_hold_ms=3000 so the 2900 ms reading-time floor stays satisfied on both sides of the boundary.
  const tl = { kind: "timeline", anchor: "two", props: { points: [{ label: "1" }, { label: "2" }] } };
  assert.equal(settleMs(tl, "hyperframes"), 500);
  assert.equal(settleMs(tl, "remotion"), 700);
  assert.deepEqual(withComp("hyperframes", { ...tl, hold_ms: 3500 }, 3000), [], "HF: 500 ms settle + 3000 ms hold passes");
  assert.deepEqual(withComp("hyperframes", { ...tl, hold_ms: 3499 }, 3000), ["hold"], "HF: 500 ms settle + 2999 ms hold fails");
  assert.deepEqual(withComp("remotion", { ...tl, hold_ms: 3500 }, 3000), ["hold"], "Remotion: 700 ms settle needs 3700 ms");

  // tally(count: 60, lit: 3) finishes changing at 220 ms in HyperFrames (3070 ms in Remotion)
  const tally = { kind: "tally", anchor: "two", props: { count: 60, lit: 3 } };
  assert.equal(settleMs(tally, "hyperframes"), 220);
  assert.equal(settleMs(tally, "remotion"), 3070);
  assert.deepEqual(withComp("hyperframes", { ...tally, hold_ms: 1720 }), [], "HF: 220 ms settle + 1500 ms hold passes");
  assert.deepEqual(withComp("hyperframes", { ...tally, hold_ms: 1719 }), ["hold"], "HF: 220 ms settle + 1499 ms hold fails");
  assert.deepEqual(withComp("remotion", { ...tally, hold_ms: 4569 }), ["hold"], "Remotion: 3070 ms settle needs 4570 ms");
  assert.deepEqual(withComp("remotion", { ...tally, hold_ms: 4570 }), [], "Remotion: 3070 ms settle + 1500 ms hold passes");

  // chat using props.text without messages takes 180 ms in HyperFrames (0 ms in Remotion)
  const chat = { kind: "chat", anchor: "two", props: { text: "Hi" } };
  assert.equal(settleMs(chat, "hyperframes"), 180);
  assert.equal(settleMs(chat, "remotion"), 0);
  assert.deepEqual(withComp("hyperframes", { ...chat, hold_ms: 3180 }, 3000), [], "HF: 180 ms settle + 3000 ms hold passes");
  assert.deepEqual(withComp("hyperframes", { ...chat, hold_ms: 3179 }, 3000), ["hold"], "HF: 180 ms settle + 2999 ms hold fails");
  assert.deepEqual(withComp("remotion", { ...chat, hold_ms: 3000 }, 3000), [], "Remotion: 0 ms settle passes at 3000 ms");

  // opening HyperFrames graphic (start_s <= 0.05) is permanently settled -> 0 ms settlement,
  // while an identical later graphic (start_s > 0.05) incurs the full 3070 ms settlement
  const bigTally = { kind: "tally", props: { count: 60, lit: 60 }, hold_ms: 3000 };
  assert.equal(settleMs(bigTally, "hyperframes", { startS: 0 }), 0);
  assert.equal(settleMs(bigTally, "hyperframes", { startS: 0.05 }), 0);
  assert.equal(settleMs(bigTally, "hyperframes", { startS: 0.051 }), 3070);
  assert.equal(settleMs(bigTally, "remotion", { startS: 0 }), 3070);
  assert.deepEqual(
    withComp("hyperframes", { ...bigTally, anchor: "one" }),
    [],
    "HF opening tally (start_s=0) is already settled and passes hold_ms=3000",
  );
  assert.deepEqual(
    withComp("hyperframes", { ...bigTally, anchor: "two" }),
    ["stagger", "hold"],
    "HF later tally (start_s=1.0) needs 3070 ms and fails stagger + hold at hold_ms=3000",
  );
  assert.deepEqual(
    withComp("remotion", { ...bigTally, anchor: "one" }),
    ["stagger", "hold"],
    "Remotion opening tally still animates and fails stagger + hold at hold_ms=3000",
  );
  // scene 2 first word has anchorMs=0 within the scene but film start_s=10.0 > 0.05
  assert.deepEqual(
    failing((m) => {
      m.compositor = "hyperframes";
      m.compositor_style = "motion";
      m.scenes[1].graphics = [{ ...bigTally, anchor: "one" }];
    }),
    ["stagger", "hold"],
    "HF scene-2 tally is not an opening graphic and still incurs 3070 ms settlement",
  );
});

test("engine: opening chat and timeline graphics stay settled on consecutive frames (no frame-0 flash)", () => {
  const frames = [0, 1 / 30, 2 / 30, 0.5];
  const chat = engine({
    kind: "chat",
    start_s: 0,
    props: { messages: [{ from: "user", text: "one" }, { from: "me", text: "two" }, { from: "user", text: "three" }] },
  });
  for (const t of frames) {
    const opacities = [...chat.graphic(t).matchAll(/opacity:([\d.]+)/g)].map((m) => Number(m[1]));
    assert.deepEqual(opacities, [1, 1, 1], `chat at t=${t.toFixed(4)} must stay settled`);
  }

  const timeline = engine({
    kind: "timeline",
    start_s: 0,
    props: { points: [{ label: "1", value: "a" }, { label: "2", value: "b" }, { label: "3", value: "c" }] },
  });
  for (const t of frames) {
    const opacities = [...timeline.graphic(t).matchAll(/opacity:([\d.]+)/g)].map((m) => Number(m[1]));
    assert.deepEqual(opacities, [1, 1, 1], `timeline at t=${t.toFixed(4)} must stay settled`);
  }
});
