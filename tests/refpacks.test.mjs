// Tests for JSON RefPack & Role-Alias Compiler + MiniMax H3 integration and 5760px gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  REFPACK_ROLES,
  compileRefPacks,
  inspectRefPacks,
  loadRefPacks,
} from "../providers/clip/refpacks.mjs";
import {
  MAX_REF_IMAGE_SIDE,
  buildMinimaxRequest,
  checkRefImage,
  inspectMinimaxRequest,
} from "../providers/clip/minimax.mjs";

const ROOT = resolve(import.meta.dirname, "..");

function png(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

test("loadRefPacks resolves nested bundles and asset paths relative to each JSON file", () => {
  assert.deepEqual(REFPACK_ROLES, [
    "character",
    "outfit",
    "location",
    "item",
    "motion",
    "audio",
    "style",
  ]);

  const dir = mkdtempSync(join(tmpdir(), "vf-refpack-"));
  try {
    const charsDir = join(dir, "packs", "chars");
    const setsDir = join(dir, "packs", "sets");
    const bundlesDir = join(dir, "bundles");
    mkdirSync(charsDir, { recursive: true });
    mkdirSync(setsDir, { recursive: true });
    mkdirSync(bundlesDir, { recursive: true });

    const frontPng = join(charsDir, "front.png");
    const sidePng = join(charsDir, "side.png");
    const setPng = join(setsDir, "rooftop.png");
    const motionMp4 = join(setsDir, "walk.mp4");
    writeFileSync(frontPng, png(1024, 576));
    writeFileSync(sidePng, png(1024, 576));
    writeFileSync(setPng, png(1024, 576));
    writeFileSync(motionMp4, Buffer.from([1, 2, 3]));

    const charPackPath = join(charsDir, "runner.refpack.json");
    writeFileSync(
      charPackPath,
      JSON.stringify({
        name: "runner",
        role: "character",
        description: "courier in twilight rain",
        images: ["./front.png", "./side.png"],
      }),
    );

    const setPackPath = join(setsDir, "rooftop.refpack.json");
    writeFileSync(
      setPackPath,
      JSON.stringify({
        name: "rooftop",
        role: "location",
        images: ["./rooftop.png"],
      }),
    );

    const innerBundlePath = join(bundlesDir, "inner.refpack.json");
    writeFileSync(
      innerBundlePath,
      JSON.stringify({
        name: "inner-bundle",
        bundle: true,
        packs: [
          "../packs/chars/runner.refpack.json",
          { name: "camera-walk", role: "motion", videos: ["../packs/sets/walk.mp4"] },
        ],
      }),
    );

    const outerBundlePath = join(bundlesDir, "scene01.refpack.json");
    writeFileSync(
      outerBundlePath,
      JSON.stringify({
        name: "scene-01",
        bundle: true,
        packs: ["./inner.refpack.json", "../packs/sets/rooftop.refpack.json"],
      }),
    );

    const flat = loadRefPacks([outerBundlePath]);
    assert.equal(flat.length, 3);
    assert.equal(flat[0].name, "runner");
    assert.equal(flat[0].role, "character");
    assert.deepEqual(flat[0].images, [frontPng, sidePng]);
    assert.equal(flat[1].name, "camera-walk");
    assert.equal(flat[1].role, "motion");
    assert.deepEqual(flat[1].videos, [motionMp4]);
    assert.equal(flat[2].name, "rooftop");
    assert.equal(flat[2].role, "location");
    assert.deepEqual(flat[2].images, [setPng]);

    // Circular bundle detection
    const cycA = join(bundlesDir, "cycA.refpack.json");
    const cycB = join(bundlesDir, "cycB.refpack.json");
    writeFileSync(cycA, JSON.stringify({ name: "a", bundle: true, packs: ["./cycB.refpack.json"] }));
    writeFileSync(cycB, JSON.stringify({ name: "b", bundle: true, packs: ["./cycA.refpack.json"] }));
    assert.throws(() => loadRefPacks([cycA]), /circular bundle reference/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileRefPacks assigns sequential global slots, resolves case-insensitive role aliases, and applies Auto-Outfit", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-refcompile-"));
  try {
    const packs = [
      { name: "lead", role: "character", images: ["a.png", "b.png"], description: "short dark hair" },
      { name: "jacket", role: "outfit", images: ["coat.png"] },
      { name: "alley", role: "location", images: ["alley.png"] },
      { name: "pan", role: "motion", videos: ["pan.mp4"] },
      { name: "voice", role: "audio", audio: ["line.wav"] },
    ];

    // Auto-Outfit applies when <Character 1> + <Outfit 1> are attached and brief omits <Outfit 1>
    const compiled = compileRefPacks(
      packs,
      "<character 1> steps into <LOCATION 1>, following <Motion 1> while speaking <Audio 1>.",
      { baseDir: dir },
    );

    assert.equal(compiled.ref_images.length, 4);
    assert.equal(compiled.ref_videos.length, 1);
    assert.equal(compiled.ref_audio.length, 1);
    assert.deepEqual(
      compiled.slots.map((s) => [s.alias, s.slot_labels]),
      [
        ["<Character 1>", ["Picture 1", "Picture 2"]],
        ["<Outfit 1>", ["Picture 3"]],
        ["<Location 1>", ["Picture 4"]],
        ["<Motion 1>", ["Video 1"]],
        ["<Audio 1>", ["Audio 1"]],
      ],
    );
    assert.equal(compiled.auto_outfit_applied, true);
    assert.match(compiled.compiled_brief, /Reference slots:/);
    assert.match(compiled.compiled_brief, /<Character 1> \(lead\): Picture 1, Picture 2 — short dark hair/);
    assert.match(compiled.compiled_brief, /Wardrobe: Picture 1 and Picture 2 wears the outfit from Picture 3\./);
    assert.match(compiled.compiled_brief, /Picture 1 and Picture 2 steps into Picture 4, following Video 1 while speaking Audio 1\./);

    // Explicit <Outfit 1> mention suppresses duplicate Auto-Outfit injection
    const explicit = compileRefPacks(
      packs,
      "<Character 1> adjusts <outfit 1> inside <Location 1>.",
      { baseDir: dir },
    );
    assert.equal(explicit.auto_outfit_applied, false);
    assert.ok(!explicit.compiled_brief.includes("Wardrobe:"));
    assert.match(explicit.compiled_brief, /Picture 1 and Picture 2 adjusts Picture 3 inside Picture 4\./);

    // auto_outfit: false disables Auto-Outfit even when <Outfit 1> is omitted
    const disabled = compileRefPacks(
      packs,
      "<Character 1> walks through <Location 1>.",
      { baseDir: dir, auto_outfit: false },
    );
    assert.equal(disabled.auto_outfit_applied, false);
    assert.ok(!disabled.compiled_brief.includes("Wardrobe:"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileRefPacks pre-flight missing-slot gate refuses unresolved role aliases before any API call", () => {
  const packs = [{ name: "lead", role: "character", images: ["/tmp/lead.png"] }];

  assert.throws(
    () => compileRefPacks(packs, "<Character 1> follows <Motion 1>."),
    /RefPack error: brief references <Motion 1>, but no motion pack is attached/,
  );

  assert.throws(
    () => compileRefPacks(packs, "<Character 1> greets <Character 2>."),
    /RefPack error: brief references <Character 2>, but only 1 character pack\(s\) attached/,
  );
});

test("allow_raw_prompt skips preamble and passes brief through while flattening media paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-refraw-"));
  try {
    const rawPrompt = "Keep Picture 1 centered, wearing Picture 2, static 35mm lens.";
    const res = compileRefPacks(
      [
        { name: "lead", role: "character", images: ["lead.png"] },
        { name: "coat", role: "outfit", images: ["coat.png"] },
      ],
      rawPrompt,
      { baseDir: dir, allow_raw_prompt: true },
    );
    assert.equal(res.allow_raw_prompt, true);
    assert.equal(res.auto_outfit_applied, false);
    assert.equal(res.compiled_brief, rawPrompt);
    assert.deepEqual(res.ref_images, [join(dir, "lead.png"), join(dir, "coat.png")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectRefPacks and minimax.mjs inspect_only CLI run dry-run with zero API key", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-refinspect-"));
  try {
    const heroPng = join(dir, "hero.png");
    const propPng = join(dir, "lantern.png");
    writeFileSync(heroPng, png(1280, 720));
    writeFileSync(propPng, png(720, 720));

    const packFile = join(dir, "hero.refpack.json");
    writeFileSync(
      packFile,
      JSON.stringify({ name: "hero", role: "character", images: ["./hero.png"] }),
    );

    const preview = inspectRefPacks(
      [packFile, { name: "lantern", role: "item", images: [propPng] }],
      "<Character 1> raises <Item 1>.",
    );
    assert.equal(preview.ref_images.length, 2);
    assert.equal(preview.slots[0].alias, "<Character 1>");
    assert.equal(preview.slots[1].alias, "<Item 1>");

    // Run minimax.mjs CLI with inspect_only: true and NO MINIMAX_API_KEY
    const env = { ...process.env };
    delete env.MINIMAX_API_KEY;
    const payload = JSON.stringify({
      inspect_only: true,
      brief: "<Character 1> raises <Item 1>.",
      ref_packs: [packFile, { name: "lantern", role: "item", images: [propPng] }],
    });
    const proc = spawnSync(
      process.execPath,
      [join(ROOT, "providers/clip/minimax.mjs")],
      { input: payload, env, encoding: "utf8" },
    );
    assert.equal(proc.status, 0, `inspect_only failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout);
    assert.deepEqual(out.ref_images, [heroPng, propPng]);
    assert.match(out.compiled_brief, /Picture 1 raises Picture 2\./);

    // Programmatic helper matches CLI
    const prog = inspectMinimaxRequest({
      brief: "<Character 1> raises <Item 1>.",
      ref_packs: [packFile, { name: "lantern", role: "item", images: [propPng] }],
    });
    assert.deepEqual(prog.ref_images, out.ref_images);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("minimax.mjs compiles ref_packs into reference_image/video/audio blocks and enforces 5760px max-side gate", () => {
  assert.equal(MAX_REF_IMAGE_SIDE, 5760);

  const dir = mkdtempSync(join(tmpdir(), "vf-mmref-"));
  try {
    const okImg = join(dir, "ok.png");
    const edgeImg = join(dir, "edge-5760.png");
    const tooWide = join(dir, "too-wide.png");
    const tooTall = join(dir, "too-tall.png");
    const outfitImg = join(dir, "outfit.png");
    const motionVid = join(dir, "move.mp4");
    const refWav = join(dir, "line.wav");

    writeFileSync(okImg, png(1280, 720));
    writeFileSync(edgeImg, png(5760, 3240));
    writeFileSync(tooWide, png(5761, 3240));
    writeFileSync(tooTall, png(3240, 5761));
    writeFileSync(outfitImg, png(1024, 1024));
    writeFileSync(motionVid, Buffer.from([1, 2, 3]));
    writeFileSync(refWav, Buffer.from([4, 5, 6]));

    // 5760px boundary passes; 5761px on either axis fails before API call
    assert.doesNotThrow(() => checkRefImage(edgeImg));
    assert.throws(() => checkRefImage(tooWide), /exceed max side 5760px/);
    assert.throws(() => checkRefImage(tooTall), /exceed max side 5760px/);
    assert.throws(
      () => buildMinimaxRequest({ brief: "test", ref_images: [tooWide] }),
      /exceed max side 5760px/,
    );

    // Full buildMinimaxRequest with ref_packs
    const { body } = buildMinimaxRequest(
      {
        brief: "<Character 1> turns slowly using <Motion 1> with <Audio 1>.",
        ref_packs: [
          { name: "hero", role: "character", images: [okImg] },
          { name: "coat", role: "outfit", images: [outfitImg] },
          { name: "dolly", role: "motion", videos: [motionVid] },
          { name: "vox", role: "audio", audio: [refWav] },
        ],
      },
      { _probeDuration: () => 4 },
    );

    assert.equal(body.ratio, "adaptive");
    assert.equal(body.content[0].type, "text");
    assert.match(body.content[0].text, /Wardrobe: Picture 1 wears the outfit from Picture 2\./);
    assert.match(body.content[0].text, /Picture 1 turns slowly using Video 1 with Audio 1\./);
    assert.deepEqual(
      body.content.slice(1).map((c) => c.role),
      ["reference_image", "reference_image", "reference_audio", "reference_video"],
    );

    // Missing alias fails before API request build
    assert.throws(
      () =>
        buildMinimaxRequest({
          brief: "<Character 1> enters <Location 1>.",
          ref_packs: [{ name: "hero", role: "character", images: [okImg] }],
        }),
      /brief references <Location 1>, but no location pack is attached/,
    );

    // Unresolved role alias also fails when ref_packs is omitted or null
    assert.throws(
      () => buildMinimaxRequest({ brief: "<Character 1> enters the courtyard." }),
      /brief references <Character 1>, but no character pack is attached/,
    );
    assert.throws(
      () => buildMinimaxRequest({ brief: "Follow <Motion 1>.", ref_packs: null }),
      /brief references <Motion 1>, but no motion pack is attached/,
    );

    // allow_raw_prompt: true permits passing raw angle-bracket text without ref_packs
    const rawNoPacks = buildMinimaxRequest({
      brief: "<Character 1> literal tag",
      allow_raw_prompt: true,
    });
    assert.equal(rawNoPacks.body.content[0].text, "<Character 1> literal tag");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("manifest.schema.json supports ref_packs at top-level and scene.visual", () => {
  const schema = JSON.parse(
    readFileSync(join(ROOT, "skills/manifest/schema/manifest.schema.json"), "utf8"),
  );
  assert.ok(schema.properties?.ref_packs, "top-level ref_packs must exist in schema");
  assert.ok(schema.definitions?.ref_pack_entry, "ref_pack_entry definition must exist");
  const visualProps = schema.definitions?.scene?.properties?.visual?.properties;
  assert.ok(visualProps?.ref_packs, "scene.visual.ref_packs must exist");
  assert.ok(visualProps?.auto_outfit, "scene.visual.auto_outfit must exist");
  assert.ok(visualProps?.allow_raw_prompt, "scene.visual.allow_raw_prompt must exist");
});
