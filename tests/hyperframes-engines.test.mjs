// Tests for W5: HyperFrames visual engines (motion, illustrated, 3d), 12 graphic kinds,
// through-line device, word-highlighted captions, schema compositor_style, and quick-explainer template.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { validate } from "../scripts/validate-manifest.mjs";

const ROOT = resolve(import.meta.dirname, "..");

test("manifest.schema.json supports compositor_style and validate-manifest allows hyperframes + motion with zero warnings", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "skills/manifest/schema/manifest.schema.json"), "utf8"));
  const cs = schema.properties?.compositor_style;
  assert.ok(cs, "compositor_style must be defined in manifest.schema.json");
  assert.deepEqual(cs.enum, ["default", "motion", "illustrated", "3d"]);

  const base = {
    version: "1",
    title: "hf-motion",
    format: ["16:9"],
    fps: 30,
    compositor: "hyperframes",
    hook: { type: "bold_claim", text: "One claim opens fast." },
    through_line: {
      kind: "progress",
      label: "step",
      states: [
        { scene: "s1", value: 33 },
        { scene: "s2", value: 66 },
        { scene: "s3", value: 100 },
      ],
    },
    scenes: [
      {
        id: "s1",
        tts_script: "First line shows counter and bar.",
        duration_estimate_s: 4,
        visual: { source: "code", component: "TitleCard", props: { headline: "One claim opens fast." } },
        graphics: [
          { kind: "counter", anchor: "First", props: { from: 0, to: 100 } },
          { kind: "bar", anchor: "shows", props: { items: [{ label: "A", value: 80 }] } },
        ],
      },
      {
        id: "s2",
        tts_script: "Second line shows gauge and tally.",
        duration_estimate_s: 4,
        visual: { source: "code", component: "StatCard", props: { value: "80%" } },
        graphics: [
          { kind: "gauge", anchor: "Second", props: { value: 0.8 } },
          { kind: "tally", anchor: "shows", props: { count: 5, lit: 4 } },
        ],
      },
      {
        id: "s3",
        tts_script: "Final line uses checklist.",
        duration_estimate_s: 4,
        visual: { source: "code", component: "CTA", props: { headline: "Ship it." } },
        graphics: [{ kind: "checklist", anchor: "Final", props: { items: ["Plan", "Ship"] } }],
      },
    ],
  };

  // Default compositor_style still warns (backward compatibility)
  const warnDefault = validate(base).warnings;
  assert.ok(warnDefault.some((w) => w.gate === "graphics" && /compositor/i.test(w.message)));

  // compositor_style: "motion" clears the compositor warning
  const motionManifest = { ...base, compositor_style: "motion" };
  const resMotion = validate(motionManifest);
  assert.deepEqual(resMotion.errors, []);
  assert.ok(!resMotion.warnings.some((w) => /compositor/i.test(w.message)));
});

test("hyperframes.mjs generates deterministic engine bundles for motion (all 12 graphics + through_line + word captions), illustrated, and 3d", async () => {
  const mod = await import("../providers/compositor/hyperframes.mjs");
  const allKinds = [
    "counter", "bar", "gauge", "tally", "stamp", "tag",
    "label", "terminal", "chat", "strike", "checklist", "timeline",
  ];
  const manifestBase = {
    version: "1",
    title: "engine-test",
    format: ["16:9"],
    fps: 30,
    compositor: "hyperframes",
    brand: { palette: ["#090d16", "#38bdf8", "#f8fafc", "#10b981", "#f59e0b"] },
    through_line: {
      kind: "counter",
      label: "stage",
      position: "tr",
      states: [
        { scene: "s1", value: 1 },
        { scene: "s2", value: 2 },
      ],
    },
    scenes: [
      {
        id: "s1",
        tts_script: allKinds.join(" "),
        duration_ms: 4000,
        word_timings: allKinds.map((w, i) => ({ word: w, start_ms: i * 300, end_ms: i * 300 + 250 })),
        visual: { source: "code", component: "TitleCard", props: { headline: "Engine test" } },
        graphics: allKinds.map((kind) => ({ kind, anchor: kind, props: { text: kind, value: 50, items: ["a"] } })),
      },
      {
        id: "s2",
        tts_script: "Done.",
        duration_ms: 2000,
        word_timings: [{ word: "Done.", start_ms: 0, end_ms: 400 }],
        visual: { source: "code", component: "CTA", props: { headline: "Done" } },
      },
    ],
  };

  const dir = mkdtempSync(join(tmpdir(), "vf-w5-eng-"));
  try {
    // Motion
    const bMotion = join(dir, "motion");
    const htmlMotion = mod.generateHyperframesHtml({ ...manifestBase, compositor_style: "motion" }, "16:9", dir, bMotion);
    assert.ok(existsSync(join(bMotion, "engines", "stage.js")));
    assert.ok(existsSync(join(bMotion, "engines", "stage.css")));
    assert.ok(existsSync(join(bMotion, "engines", "vf-graphics.js")));
    assert.ok(existsSync(join(bMotion, "explainer-data.js")));
    assert.match(htmlMotion, /ExplainerStage/);
    assert.match(htmlMotion, /vf-graphics\.js/);
    assert.match(htmlMotion, /word-captions/);

    // Determinism check: calling twice produces identical HTML and explainer-data.js
    const htmlMotion2 = mod.generateHyperframesHtml({ ...manifestBase, compositor_style: "motion" }, "16:9", dir, bMotion);
    assert.equal(htmlMotion, htmlMotion2);

    // Illustrated
    const bIll = join(dir, "illustrated");
    const htmlIll = mod.generateHyperframesHtml({ ...manifestBase, compositor_style: "illustrated" }, "16:9", dir, bIll);
    assert.ok(existsSync(join(bIll, "engines", "illustrated.js")));
    assert.match(htmlIll, /IllustratedStage|StoryBrush/);

    // 3D
    const b3d = join(dir, "3d");
    const html3d = mod.generateHyperframesHtml({ ...manifestBase, compositor_style: "3d" }, "16:9", dir, b3d);
    assert.ok(existsSync(join(b3d, "engines", "studio3d.js")));
    assert.match(html3d, /Studio3D/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("templates/quick-explainer/manifest.json passes validate-manifest with zero errors and zero warnings", () => {
  const tplPath = join(ROOT, "templates/quick-explainer/manifest.json");
  assert.ok(existsSync(tplPath), "templates/quick-explainer/manifest.json must exist");
  const manifest = JSON.parse(readFileSync(tplPath, "utf8"));
  assert.equal(manifest.compositor, "hyperframes");
  assert.equal(manifest.compositor_style, "motion");
  assert.ok(manifest.scenes.length >= 5 && manifest.scenes.length <= 8);
  const res = validate(manifest);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
});

test("hyperframes.mjs keeps stage above 3d canvas, includes scene on words, and scopes captions cleanly", async () => {
  const { readFileSync } = await import("node:fs");
  const mod = await import("../providers/compositor/hyperframes.mjs");
  const css = readFileSync(join(ROOT, "providers/compositor/engines/stage.css"), "utf8");
  assert.match(css, /\.st-cam-shake[\s\S]*z-index:\s*5;/);
  assert.match(css, /\.st-hud[\s\S]*z-index:\s*20;/);

  const vfg = readFileSync(join(ROOT, "providers/compositor/engines/vf-graphics.js"), "utf8");
  assert.match(vfg, /case "center":/);
  assert.match(vfg, /w\.scene \? w\.scene === curScene\.id/);

  const dir = mkdtempSync(join(tmpdir(), "vf-scene-cap-"));
  try {
    const manifest = {
      version: "1",
      title: "Engine Test",
      format: ["16:9"],
      fps: 30,
      compositor: "hyperframes",
      compositor_style: "motion",
      scenes: [
        {
          id: "s1",
          title: "First",
          duration_ms: 4000,
          tts_script: "First scene runs.",
          word_timings: [{ word: "First", start_ms: 0, end_ms: 400 }],
          visual: { source: "code", component: "TitleCard", props: { headline: "A" } },
          graphics: [{ kind: "tag", props: { text: "Center" } }],
        },
      ],
    };
    const bOut = join(dir, "build");
    mod.generateHyperframesHtml(manifest, "16:9", dir, bOut);
    const dataJs = readFileSync(join(bOut, "explainer-data.js"), "utf8");
    assert.match(dataJs, /"scene": "s1"/);
    assert.match(dataJs, /"slot": "center"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
