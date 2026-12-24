// Unit & parity tests for 2.5D NB3 unstack parallax scene mode (HyperFrames + Remotion).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  isParallaxVisual,
  normalizeParallaxPlanes,
  normalizeParallaxTitle,
  parallaxInputFingerprint,
  unstackStillToPlanes,
  NB3_UNSTACK_EST_USD,
} from "../scripts/lib/parallax.mjs";
import { validate } from "../scripts/validate-manifest.mjs";
import { approvalHash } from "../scripts/lib/manifest-lib.mjs";
import { generateHyperframesHtml } from "../providers/compositor/hyperframes.mjs";
import {
  computeParallaxTitleState,
  resolveVisualRenderer,
  isMediaVisualSource,
} from "../remotion/src/visual-routing.mjs";

const ROOT = resolve(import.meta.dirname, "..");

// Minimal valid 1x1 PNG bytes for staging tests
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("manifest.schema.json defines parallax-2.5d visual source, mode, and parallax config", () => {
  const schema = JSON.parse(
    readFileSync(join(ROOT, "skills/manifest/schema/manifest.schema.json"), "utf8"),
  );
  const vProps = schema.definitions.scene.properties.visual.properties;
  assert.ok(vProps.source.enum.includes("parallax-2.5d"));
  assert.ok(vProps.source.enum.includes("still"));
  assert.deepEqual(vProps.mode.enum, ["flat", "parallax-2.5d"]);
  assert.ok(vProps.parallax.properties.planes);
  assert.ok(vProps.parallax.properties.headline);
  assert.ok(vProps._parallax_planes);
  assert.ok(vProps._parallax_gate);
});

test("normalizeParallaxPlanes orders 2-3 planes back-to-front with differential Z-push and sandwiched title zIndex", () => {
  const planes2 = normalizeParallaxPlanes({
    source: "parallax-2.5d",
    parallax: { bg: "visuals/bg.png", fg: "visuals/fg.png" },
  });
  assert.equal(planes2.length, 2);
  assert.equal(planes2[0].role, "bg");
  assert.equal(planes2[0].zIndex, 1);
  assert.equal(planes2[1].role, "fg");
  assert.equal(planes2[1].zIndex, 4);
  assert.ok(planes2[1].scaleTo > planes2[0].scaleTo, "foreground must push in faster than background");

  const planes3 = normalizeParallaxPlanes({
    source: "image",
    mode: "parallax-2.5d",
    parallax: {
      planes: [
        { role: "fg", path: "visuals/fg.png", depth: 1.0 },
        { role: "bg", path: "visuals/bg.png", depth: 0.0 },
        { role: "mid", path: "visuals/mid.png", depth: 0.5 },
      ],
    },
  });
  assert.equal(planes3.length, 3);
  assert.deepEqual(
    planes3.map((p) => [p.role, p.zIndex]),
    [
      ["bg", 1],
      ["mid", 3],
      ["fg", 4],
    ],
  );

  const title = normalizeParallaxTitle({
    id: "s1",
    visual: {
      source: "parallax-2.5d",
      parallax: { eyebrow: "DEPTH", headline: "2.5D Parallax" },
    },
  });
  assert.equal(title.zIndex, 2, "title sits at zIndex 2 between bg (1) and mid/fg (3/4)");
  assert.equal(title.headline, "2.5D Parallax");
});

test("validate-manifest accepts valid parallax-2.5d scenes and rejects malformed parallax configs", () => {
  const validManifest = {
    version: "1",
    title: "parallax-valid",
    format: ["16:9"],
    fps: 30,
    compositor: "hyperframes",
    compositor_style: "motion",
    hook: { type: "visual_shock", text: "Depth without video-model spend." },
    rules: { through_line: false, graphic_per_sentence: false },
    scenes: [
      {
        id: "s1",
        duration_ms: 7000,
        visual: {
          source: "parallax-2.5d",
          asset: "visuals/hero.png",
          parallax: {
            bg: "visuals/bg.png",
            fg: "visuals/fg.png",
            headline: "Depth without video-model spend.",
            size: "2K",
          },
        },
      },
    ],
  };
  const ok = validate(validManifest);
  assert.deepEqual(ok.errors, []);

  // Malformed: 1 plane only, bad size, negative push_strength
  const badManifest = {
    ...validManifest,
    scenes: [
      {
        id: "s1",
        duration_ms: 7000,
        visual: {
          source: "parallax-2.5d",
          parallax: {
            planes: [{ path: "visuals/only-one.png", depth: 2 }],
            size: "8K",
            push_strength: -1,
          },
        },
      },
    ],
  };
  const bad = validate(badManifest);
  const gates = bad.errors.map((e) => e.gate);
  assert.ok(gates.includes("parallax"));
  assert.ok(bad.errors.some((e) => /2 or 3 planes/.test(e.message)));
  assert.ok(bad.errors.some((e) => /depth/.test(e.message)));
  assert.ok(bad.errors.some((e) => /1K, 2K, or 4K/.test(e.message)));
  assert.ok(bad.errors.some((e) => /push_strength/.test(e.message)));
});

test("approvalHash ignores produced _parallax_planes and _parallax_gate fields", () => {
  const base = {
    version: "1",
    title: "hash-test",
    format: ["16:9"],
    scenes: [
      {
        id: "s1",
        duration_ms: 7000,
        visual: {
          source: "parallax-2.5d",
          asset: "visuals/hero.png",
          parallax: { headline: "Stable hash" },
        },
      },
    ],
  };
  const h1 = approvalHash(base);
  const produced = structuredClone(base);
  produced.scenes[0].visual._parallax_planes = [
    { role: "bg", path: "assets/parallax/s1/bg.png", depth: 0 },
    { role: "fg", path: "assets/parallax/s1/fg.png", depth: 1 },
  ];
  produced.scenes[0].visual._parallax_gate = { passed: true, calls: 1, est_usd: 0.07 };
  assert.equal(approvalHash(produced), h1);
});

test("unstackStillToPlanes preserves source still on gate failure and stays within $0.14 unit economics", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-parallax-unstack-"));
  try {
    const src = join(dir, "hero.png");
    writeFileSync(src, TINY_PNG);
    const outDir = join(dir, "out");
    const fakeScript = join(dir, "nb3.py");
    writeFileSync(fakeScript, "# mock\n");

    // 1. Success path (2 planes, 1 call = $0.07)
    const okRes = unstackStillToPlanes({
      imagePath: src,
      outDir,
      projDir: dir,
      size: "2K",
      nb3Script: fakeScript,
      spawnFn: (_cmd, args) => {
        const od = args[args.indexOf("--out-dir") + 1];
        mkdirSync(od, { recursive: true });
        const fg = join(od, "fg.png");
        const bg = join(od, "bg.png");
        writeFileSync(fg, TINY_PNG);
        writeFileSync(bg, TINY_PNG);
        return {
          status: 0,
          stdout: JSON.stringify({
            fg: { path: fg, has_alpha: true, width: 1920, height: 1080 },
            bg: { path: bg, has_alpha: false, width: 1920, height: 1080 },
            gate: { has_alpha: true, pixel_aligned: true, passed: true },
          }),
          stderr: "",
        };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.planes.length, 2);
    assert.equal(okRes.est_usd, NB3_UNSTACK_EST_USD);
    assert.ok(okRes.est_usd <= 0.14, "unit economics must stay <= $0.14/video");

    // 2. Destructive edge case: gate failure (no alpha) must fall back cleanly & preserve original still
    const failRes = unstackStillToPlanes({
      imagePath: src,
      outDir: join(dir, "out-fail"),
      projDir: dir,
      nb3Script: fakeScript,
      spawnFn: () => ({
        status: 2,
        stdout: JSON.stringify({
          gate: { has_alpha: false, pixel_aligned: true, passed: false },
        }),
        stderr: "",
      }),
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.fallback, true);
    assert.match(failRes.reason, /has_alpha=false/);
    assert.ok(existsSync(src), "source still must survive failed unstack intact");
    assert.deepEqual(readFileSync(src), TINY_PNG);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hyperframes.mjs generates deterministic single-paused-GSAP-timeline HTML for default and motion parallax-2.5d scenes", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-hf-parallax-"));
  try {
    mkdirSync(join(dir, "visuals"), { recursive: true });
    writeFileSync(join(dir, "visuals/bg.png"), TINY_PNG);
    writeFileSync(join(dir, "visuals/mid.png"), TINY_PNG);
    writeFileSync(join(dir, "visuals/fg.png"), TINY_PNG);
    writeFileSync(join(dir, "visuals/flat.png"), TINY_PNG);

    const manifest = {
      version: "1",
      title: "Parallax Demo",
      format: ["16:9"],
      fps: 30,
      compositor: "hyperframes",
      scenes: [
        {
          id: "s1",
          duration_ms: 7000,
          visual: {
            source: "parallax-2.5d",
            asset: "visuals/flat.png",
            parallax: {
              bg: "visuals/bg.png",
              mid: "visuals/mid.png",
              fg: "visuals/fg.png",
              eyebrow: "DEPTH TEST",
              headline: "2.5D Depth From One Still",
            },
          },
        },
      ],
    };

    const buildDefault = join(dir, "build-default");
    const html1 = generateHyperframesHtml(manifest, "16:9", dir, buildDefault);
    const html2 = generateHyperframesHtml(manifest, "16:9", dir, buildDefault);
    assert.equal(html1, html2, "HTML generation must be deterministic");
    assert.match(html1, /gsap\.timeline\(\{ paused: true \}\)/);
    assert.match(html1, /id="s1-parallax"/);
    assert.match(html1, /id="s1-plane-0".*z-index:1/);
    assert.match(html1, /id="s1-parallax-title".*z-index:2/);
    assert.match(html1, /id="s1-plane-1".*z-index:3/);
    assert.match(html1, /id="s1-plane-2".*z-index:4/);
    assert.match(html1, /tl\.fromTo\("#s1-plane-0"/);
    assert.match(html1, /tl\.fromTo\("#s1-plane-2"/);
    assert.match(html1, /tl\.fromTo\("#s1-parallax-title"/);
    assert.ok(!/requestAnimationFrame/.test(html1), "no rAF loops in deterministic timeline");
    assert.ok(existsSync(join(buildDefault, "assets/s1-parallax-bg-0.png")));
    assert.ok(existsSync(join(buildDefault, "assets/s1-parallax-mid-1.png")));
    assert.ok(existsSync(join(buildDefault, "assets/s1-parallax-fg-2.png")));

    // Motion engine style
    const buildMotion = join(dir, "build-motion");
    const htmlMotion = generateHyperframesHtml({ ...manifest, compositor_style: "motion" }, "16:9", dir, buildMotion);
    assert.match(htmlMotion, /stage\.tl\.fromTo\("#s1-plane-0"/);
    assert.match(htmlMotion, /id="s1-parallax-title"/);

    // Fallback to flat still when planes are absent MUST preserve authored parallax.headline
    const flatManifest = {
      ...manifest,
      scenes: [
        {
          id: "s1",
          duration_ms: 7000,
          visual: {
            source: "parallax-2.5d",
            asset: "visuals/flat.png",
            parallax: { headline: "Fallback Headline Survives", eyebrow: "SAFE" },
          },
        },
      ],
    };
    const htmlFallback = generateHyperframesHtml(flatManifest, "16:9", dir, join(dir, "build-fallback"));
    assert.match(htmlFallback, /id="s1-img"/);
    assert.ok(!/id="s1-parallax"/.test(htmlFallback));
    assert.match(htmlFallback, /Fallback Headline Survives/, "default flat fallback must render parallax.headline");
    assert.match(htmlFallback, /tl\.fromTo\("#s1-parallax-title"/);

    const htmlFallbackMotion = generateHyperframesHtml(
      { ...flatManifest, compositor_style: "motion" },
      "16:9",
      dir,
      join(dir, "build-fallback-motion"),
    );
    assert.match(htmlFallbackMotion, /Fallback Headline Survives/, "motion flat fallback must render parallax.headline");
    assert.match(htmlFallbackMotion, /stage\.tl\.fromTo\("#s1-parallax-title"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("computeParallaxTitleState enforces title_reveal_at_s parity and validate-manifest enforces hook timing, mid-only rejection, and cost warning", () => {
  // Frame 0 poster with revealAtS=0 is immediately visible at t=0
  const f0 = computeParallaxTitleState(0, 7, { isFrame0: true, revealAtS: 0 });
  assert.equal(f0.opacity, 1);

  // Delayed reveal stays hidden before title_reveal_at_s and ramps to 1 after
  const before = computeParallaxTitleState(1.5, 7, { isFrame0: true, revealAtS: 3 });
  assert.equal(before.opacity, 0);
  const after = computeParallaxTitleState(4.5, 7, { isFrame0: true, revealAtS: 3 });
  assert.equal(after.opacity, 1);

  // Hook gate must reject a scene 0 parallax title delayed past 1.0s
  const lateHook = validate({
    version: "1",
    title: "late-hook",
    format: ["16:9"],
    hook: { type: "visual_shock", text: "Late title." },
    rules: { through_line: false, graphic_per_sentence: false },
    scenes: [
      {
        id: "s1",
        duration_ms: 7000,
        visual: {
          source: "parallax-2.5d",
          asset: "hero.png",
          parallax: { headline: "Late title.", title_reveal_at_s: 3 },
        },
      },
    ],
  });
  assert.ok(lateHook.errors.some((e) => e.gate === "hook"));

  // mid-only shorthand is rejected and does not mask _parallax_planes
  const midOnly = validate({
    version: "1",
    title: "mid-only",
    format: ["16:9"],
    hook: { type: "visual_shock", text: "Mid only." },
    rules: { through_line: false, graphic_per_sentence: false },
    scenes: [
      {
        id: "s1",
        duration_ms: 7000,
        visual: {
          source: "parallax-2.5d",
          asset: "hero.png",
          parallax: { mid: "mid.png", headline: "Mid only." },
        },
      },
    ],
  });
  assert.ok(midOnly.errors.some((e) => e.gate === "parallax" && /mid alone/.test(e.message)));

  // two_pass + mid_desc emits cost ceiling warning
  const costly = validate({
    version: "1",
    title: "costly",
    format: ["16:9"],
    hook: { type: "visual_shock", text: "Costly." },
    rules: { through_line: false, graphic_per_sentence: false },
    scenes: [
      {
        id: "s1",
        duration_ms: 7000,
        visual: {
          source: "parallax-2.5d",
          asset: "hero.png",
          parallax: { headline: "Costly.", two_pass: true, mid_desc: "middle layer" },
        },
      },
    ],
  });
  assert.ok(costly.warnings.some((w) => w.gate === "parallax" && /\$0\.14/.test(w.message)));

  // parallaxInputFingerprint detects changes in still bytes or unstack config
  const dir = mkdtempSync(join(tmpdir(), "vf-fp-"));
  try {
    writeFileSync(join(dir, "hero.png"), TINY_PNG);
    const s = { id: "s1", visual: { source: "parallax-2.5d", asset: "hero.png", parallax: { size: "2K", fg_desc: "person" } } };
    const fp1 = parallaxInputFingerprint(s, dir);
    const fp2 = parallaxInputFingerprint({ ...s, visual: { ...s.visual, parallax: { size: "4K", fg_desc: "person" } } }, dir);
    assert.notEqual(fp1, fp2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Remotion visual-routing and Scene.tsx maintain parity for parallax-2.5d and flat fallback", () => {
  assert.equal(isMediaVisualSource("parallax-2.5d"), true);
  assert.equal(isParallaxVisual({ source: "parallax-2.5d" }), true);
  assert.equal(isParallaxVisual({ source: "image", mode: "parallax-2.5d" }), true);

  assert.equal(
    resolveVisualRenderer({
      id: "s1",
      visual: { source: "parallax-2.5d", parallax: { bg: "a.png", fg: "b.png" } },
    }),
    "parallax_2_5d",
  );
  assert.equal(
    resolveVisualRenderer({
      id: "s1",
      visual: { source: "parallax-2.5d", asset: "flat.png" },
    }),
    "ken_burns",
  );

  const sceneTsx = readFileSync(join(ROOT, "remotion/src/Scene.tsx"), "utf8");
  assert.match(sceneTsx, /const Parallax25D =/);
  assert.match(sceneTsx, /const ParallaxTitle =/);
  assert.match(sceneTsx, /computeParallaxTitleState/);
  assert.match(sceneTsx, /isParallaxFallback \?/);
  assert.match(sceneTsx, /visualKind === "parallax_2_5d"/);

  const remotionAdapter = readFileSync(join(ROOT, "providers/compositor/remotion.mjs"), "utf8");
  assert.match(remotionAdapter, /_parallax_planes/);
  assert.match(remotionAdapter, /parallax\?\.bg/);
});
