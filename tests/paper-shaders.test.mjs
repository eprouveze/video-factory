// Tests for procedural @paper-design/shaders background support in HyperFrames.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as paperShadersPkg from "@paper-design/shaders";
import {
  PAPER_SHADERS_CDN_URL,
  SHADER_PRESET_NAMES,
  buildShaderFallbackCss,
  isValidShaderColor,
  resolveShaderConfig,
  safeInlineJson,
  stagePaperShadersModule,
  validateShaderBackground,
} from "../providers/compositor/paper-shaders.mjs";
import {
  buildShaderSpec,
  computeFrameMs,
  mountPaperShader,
  renderFallbackFrame,
} from "../providers/compositor/engines/paper-shaders.js";
import { generateHyperframesHtml } from "../providers/compositor/hyperframes.mjs";
import { validate } from "../scripts/validate-manifest.mjs";

const ROOT = resolve(import.meta.dirname, "..");

test("resolveShaderConfig resolves all presets, normalizes aliases, inherits brand palette, and supports opt-out", () => {
  assert.deepEqual(SHADER_PRESET_NAMES, ["liquid-metal", "mesh-gradient", "dot-orbit", "grain-gradient"]);

  // Opt-out cases
  assert.equal(resolveShaderConfig(undefined), null);
  assert.equal(resolveShaderConfig(null), null);
  assert.equal(resolveShaderConfig(false), null);
  assert.equal(resolveShaderConfig("none"), null);
  assert.equal(resolveShaderConfig({ preset: "none" }), null);

  const brand = { palette: ["#0b1120", "#38bdf8", "#f8fafc", "#22c55e", "#f97316"] };

  // String shorthand & underscore normalization
  const lm = resolveShaderConfig("liquid_metal", brand);
  assert.equal(lm.preset, "liquid-metal");
  assert.equal(lm.shader, "liquidMetal");
  assert.equal(lm.params.colorBack, "#0b1120");
  assert.equal(lm.params.colorTint, "#38bdf8");
  assert.equal(lm.params.shape, "none");

  const mg = resolveShaderConfig("mesh-gradient", brand);
  assert.equal(mg.preset, "mesh-gradient");
  assert.deepEqual(mg.params.colors, ["#0b1120", "#38bdf8", "#22c55e", "#f97316"]);

  const dot = resolveShaderConfig({ preset: "dot-orbit", speed: 0.7, opacity: 1.5, stepsPerColor: 9 }, brand);
  assert.equal(dot.preset, "dot-orbit");
  assert.equal(dot.speed, 0.7);
  assert.equal(dot.opacity, 1); // clamped
  assert.equal(dot.params.stepsPerColor, 4); // clamped

  const grain = resolveShaderConfig({ preset: "grain-gradient", shape: "wave", fallback: "css" }, brand);
  assert.equal(grain.preset, "grain-gradient");
  assert.equal(grain.params.shape, "wave");
  assert.equal(grain.fallback, "css");

  assert.throws(() => resolveShaderConfig("nonexistent-shader"), /Unknown shader_background preset/);
});

test("validateShaderBackground and manifest schema validate valid and invalid shader_background values", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "skills/manifest/schema/manifest.schema.json"), "utf8"));
  assert.ok(schema.properties?.shader_background, "shader_background must exist in manifest.schema.json");

  assert.deepEqual(validateShaderBackground(undefined), []);
  assert.deepEqual(validateShaderBackground("none"), []);
  assert.deepEqual(validateShaderBackground("liquid-metal"), []);
  assert.deepEqual(validateShaderBackground({ preset: "mesh-gradient", speed: 0.35, opacity: 0.75 }), []);

  assert.ok(validateShaderBackground("plasma").length > 0);
  assert.ok(validateShaderBackground({ preset: "mesh-gradient", opacity: 2 }).length > 0);
  assert.ok(validateShaderBackground({ preset: "mesh-gradient", speed: "fast" }).length > 0);
  assert.ok(validateShaderBackground({ preset: "dot-orbit", fallback: "webgl-only" }).length > 0);

  const tpl = JSON.parse(readFileSync(join(ROOT, "templates/quick-explainer/manifest.json"), "utf8"));
  assert.equal(tpl.shader_background?.preset, "mesh-gradient");
  const resValid = validate(tpl);
  assert.deepEqual(resValid.errors, []);
  assert.deepEqual(resValid.warnings, []);

  const resBad = validate({ ...tpl, shader_background: "bad-preset" });
  assert.ok(resBad.errors.some((e) => e.gate === "shader_background"));
});

test("stagePaperShadersModule copies local @paper-design/shaders dist and falls back to CDN when absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-paper-stage-"));
  try {
    const localBuild = join(dir, "local");
    const stagedLocal = stagePaperShadersModule(localBuild);
    assert.equal(stagedLocal.source, "local");
    assert.equal(stagedLocal.moduleUrl, "./engines/paper-shaders/index.js");
    assert.ok(existsSync(join(localBuild, "engines/paper-shaders/index.js")));
    assert.ok(existsSync(join(localBuild, "engines/paper-shaders/shader-mount.js")));
    assert.ok(existsSync(join(localBuild, "engines/paper-shaders/shaders/liquid-metal.js")));
    assert.ok(existsSync(join(localBuild, "engines/paper-shaders/shaders/mesh-gradient.js")));
    assert.ok(existsSync(join(localBuild, "engines/paper-shaders/shaders/dot-orbit.js")));

    const missingBuild = join(dir, "missing");
    const stagedCdn = stagePaperShadersModule(missingBuild, { pkgRoot: join(dir, "does-not-exist") });
    assert.equal(stagedCdn.source, "cdn");
    assert.equal(stagedCdn.moduleUrl, PAPER_SHADERS_CDN_URL);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hyperframes.mjs generates deterministic shader-backed HTML for motion and default styles and preserves opt-out", () => {
  const baseManifest = {
    version: "1",
    title: "shader-test",
    format: ["16:9"],
    fps: 30,
    compositor: "hyperframes",
    brand: { palette: ["#090d16", "#38bdf8", "#f8fafc", "#10b981", "#f59e0b"] },
    scenes: [
      {
        id: "s1",
        tts_script: "Procedural shaders render deterministically.",
        duration_ms: 3000,
        visual: { source: "code", component: "TitleCard", props: { headline: "Shader backdrop" } },
      },
    ],
  };

  const dir = mkdtempSync(join(tmpdir(), "vf-paper-html-"));
  try {
    // Opt-out: no shader markup emitted
    const bOptOut = join(dir, "optout");
    const htmlOptOut = generateHyperframesHtml({ ...baseManifest, compositor_style: "motion" }, "16:9", dir, bOptOut);
    assert.ok(!htmlOptOut.includes("vf-shader-bg"));
    assert.ok(!existsSync(join(bOptOut, "engines", "paper-shaders.js")));

    // Motion + liquid-metal
    const bMotion = join(dir, "motion-lm");
    const motionManifest = {
      ...baseManifest,
      compositor_style: "motion",
      shader_background: { preset: "liquid-metal", speed: 0.4, opacity: 0.8 },
    };
    const htmlMotion1 = generateHyperframesHtml(motionManifest, "16:9", dir, bMotion);
    const htmlMotion2 = generateHyperframesHtml(motionManifest, "16:9", dir, bMotion);
    assert.equal(htmlMotion1, htmlMotion2, "HTML output must be deterministic across runs");
    assert.ok(existsSync(join(bMotion, "engines", "paper-shaders.js")));
    assert.ok(existsSync(join(bMotion, "engines", "paper-shaders", "index.js")));
    assert.match(htmlMotion1, /id="vf-shader-bg"/);
    assert.match(htmlMotion1, /data-shader-preset="liquid-metal"/);
    assert.match(htmlMotion1, /mountPaperShader/);
    assert.match(htmlMotion1, /hf-seek/);

    // Default style + dot-orbit
    const bDefault = join(dir, "default-dot");
    const htmlDefault = generateHyperframesHtml(
      { ...baseManifest, compositor_style: "default", shader_background: "dot-orbit" },
      "16:9",
      dir,
      bDefault,
    );
    assert.match(htmlDefault, /id="vf-shader-bg"/);
    assert.match(htmlDefault, /data-shader-preset="dot-orbit"/);
    assert.match(htmlDefault, /mainTl\.eventCallback\("onUpdate"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildShaderSpec produces valid GLSL fragment shaders and uniforms for all presets against @paper-design/shaders", () => {
  const brand = { palette: ["#090d16", "#38bdf8", "#f8fafc", "#10b981", "#f59e0b"] };
  // Guard noise texture helper in Node (no DOM Image constructor)
  const nodeSafeMod = {
    ...paperShadersPkg,
    getShaderNoiseTexture: () => undefined,
  };

  for (const preset of SHADER_PRESET_NAMES) {
    const cfg = resolveShaderConfig(preset, brand);
    const spec = buildShaderSpec(nodeSafeMod, cfg);
    assert.equal(typeof spec.fragmentShader, "string", `${preset} fragmentShader must be a string`);
    assert.match(spec.fragmentShader, /#version 300 es|void main\s*\(/, `${preset} must contain valid GLSL`);
    assert.equal(typeof spec.uniforms.u_fit, "number");
    assert.equal(typeof spec.uniforms.u_scale, "number");
    assert.ok(buildShaderFallbackCss(cfg).length > 0);
  }

  assert.equal(computeFrameMs(0, { speed: 0.5, frameOffsetMs: 100 }), 100);
  assert.equal(computeFrameMs(2.5, { speed: 0.4, frameOffsetMs: 0 }), 1000);
});

test("mountPaperShader binds seek-safe speed=0 WebGL ShaderMount and falls back cleanly to Canvas 2D on WebGL failure", async () => {
  function createMockDom({ fail2d = false } = {}) {
    const ops = [];
    const makeCtx = () => ({
      save: () => ops.push("save"),
      restore: () => ops.push("restore"),
      translate: () => {},
      rotate: () => {},
      fillRect: () => ops.push("fillRect"),
      beginPath: () => {},
      arc: () => ops.push("arc"),
      fill: () => ops.push("fill"),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
    });
    const makeEl = (tag) => ({
      tagName: tag.toUpperCase(),
      className: "",
      style: { cssText: "" },
      dataset: {},
      children: [],
      parentNode: null,
      clientWidth: 1280,
      clientHeight: 720,
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        child.parentNode = null;
      },
      getContext(kind) {
        if (kind === "2d") return fail2d ? null : makeCtx();
        return null;
      },
    });
    return {
      ops,
      container: makeEl("div"),
      document: { createElement: makeEl },
    };
  }

  const prevDoc = globalThis.document;
  try {
    // 1. WebGL success path: verifies speed=0, preserveDrawingBuffer=true, deterministic setFrame calls
    const dom1 = createMockDom();
    globalThis.document = dom1.document;
    const framesSeen = [];
    let ctorArgs = null;
    class FakeShaderMount {
      constructor(...args) {
        ctorArgs = args;
      }
      setFrame(f) {
        framesSeen.push(f);
      }
      dispose() {}
    }

    const cfg = resolveShaderConfig({ preset: "mesh-gradient", speed: 0.5, frameOffsetMs: 50 });
    const ctrl1 = mountPaperShader(dom1.container, cfg, {
      width: 1280,
      height: 720,
      loadModule: async () => ({
        ...paperShadersPkg,
        getShaderNoiseTexture: () => undefined,
        ShaderMount: FakeShaderMount,
      }),
    });
    const mode1 = await ctrl1.ready;
    assert.equal(mode1, "webgl");
    assert.equal(ctrl1.mode, "webgl");
    assert.equal(dom1.container.dataset.shaderMode, "webgl");
    assert.equal(ctorArgs[3].preserveDrawingBuffer, true);
    assert.equal(ctorArgs[4], 0, "ShaderMount speed must be 0 for deterministic frame capture");
    ctrl1.setTime(2.0);
    assert.equal(framesSeen[framesSeen.length - 1], 1050);
    ctrl1.dispose();

    // 2. WebGL failure path: falls back cleanly to deterministic Canvas 2D
    const dom2 = createMockDom();
    globalThis.document = dom2.document;
    const lmCfg = resolveShaderConfig("liquid-metal");
    const ctrl2 = mountPaperShader(dom2.container, lmCfg, {
      width: 1280,
      height: 720,
      loadModule: async () => ({
        ...paperShadersPkg,
        ShaderMount: class {
          constructor() {
            throw new Error("WebGL is not supported");
          }
        },
      }),
    });
    const mode2 = await ctrl2.ready;
    assert.equal(mode2, "canvas2d");
    assert.equal(ctrl2.mode, "canvas2d");
    assert.equal(dom2.container.dataset.shaderMode, "canvas2d");
    const opsBefore = dom2.ops.length;
    ctrl2.setTime(1.5);
    assert.ok(dom2.ops.length > opsBefore, "Canvas 2D fallback must redraw on setTime");

    // Direct renderFallbackFrame check for dot-orbit as well
    const dom3 = createMockDom();
    renderFallbackFrame(dom3.container.getContext("2d"), 640, 360, 1.25, resolveShaderConfig("dot-orbit"));
    assert.ok(dom3.ops.includes("arc"));
    ctrl2.dispose();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test("validateShaderBackground and safeInlineJson block script-breakout colorTint injection", () => {
  assert.equal(isValidShaderColor("#38bdf8"), true);
  assert.equal(isValidShaderColor("#fff"), true);
  assert.equal(isValidShaderColor("rgba(56, 189, 248, 0.5)"), true);
  assert.equal(isValidShaderColor("</script><script>alert(1)</script>"), false);
  assert.equal(isValidShaderColor("red; background:url(javascript:alert(1))"), false);

  const injection = "</script><script>alert(1)</script>";
  const tintIssues = validateShaderBackground({ preset: "liquid-metal", colorTint: injection });
  assert.ok(tintIssues.some((m) => /colorTint/.test(m)), "invalid colorTint must fail validation");
  const backIssues = validateShaderBackground({ preset: "liquid-metal", colorBack: injection });
  assert.ok(backIssues.some((m) => /colorBack/.test(m)), "invalid colorBack must fail validation");
  const colorsIssues = validateShaderBackground({ preset: "mesh-gradient", colors: ["#090d16", injection] });
  assert.ok(colorsIssues.some((m) => /colors/.test(m)), "invalid colors entry must fail validation");

  // Valid hex & rgba pass validation
  assert.deepEqual(
    validateShaderBackground({
      preset: "liquid-metal",
      colorBack: "#090d16",
      colorTint: "rgba(56, 189, 248, 0.85)",
    }),
    [],
  );

  // safeInlineJson escapes HTML/script-breaking characters and Unicode line separators
  const serialized = safeInlineJson({ s: `</script>&\u2028\u2029` });
  assert.ok(!serialized.includes("</script>"));
  assert.ok(serialized.includes("\\u003c/script\\u003e"));
  assert.ok(serialized.includes("\\u0026"));
  assert.ok(serialized.includes("\\u2028"));
  assert.ok(serialized.includes("\\u2029"));

  // Even bypassing validate-manifest, resolveShaderConfig + generateHyperframesHtml sanitize colorTint
  const dir = mkdtempSync(join(tmpdir(), "vf-paper-xss-"));
  try {
    const html = generateHyperframesHtml(
      {
        version: "1",
        title: "xss-guard",
        format: ["16:9"],
        fps: 30,
        compositor: "hyperframes",
        compositor_style: "motion",
        brand: { palette: ["#090d16", "#38bdf8", "#f8fafc"] },
        shader_background: { preset: "liquid-metal", colorTint: injection },
        scenes: [{ id: "s1", tts_script: "Safe.", duration_ms: 2000, visual: { source: "code", component: "TitleCard" } }],
      },
      "16:9",
      dir,
      dir,
    );
    assert.ok(!html.includes("alert(1)"), "malicious colorTint must never reach generated HTML");
    assert.ok(html.includes('"#38bdf8"'), "invalid colorTint falls back to safe brand accent");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("illustrated and 3d styles use transparent foreground canvases when shader_background is active and stay opaque otherwise", () => {
  const base = {
    version: "1",
    title: "alpha-test",
    format: ["16:9"],
    fps: 30,
    compositor: "hyperframes",
    brand: { palette: ["#090d16", "#38bdf8", "#f8fafc", "#10b981", "#f59e0b"] },
    scenes: [
      { id: "s1", tts_script: "Test.", duration_ms: 2000, visual: { source: "code", component: "TitleCard", props: { headline: "Hi" } } },
    ],
  };

  const dir = mkdtempSync(join(tmpdir(), "vf-paper-alpha-"));
  try {
    // Illustrated WITHOUT shader: opaque paper fill preserved
    const illOpaque = generateHyperframesHtml({ ...base, compositor_style: "illustrated" }, "16:9", dir, join(dir, "ill-opaque"));
    assert.match(illOpaque, /StoryBrush\.drawPaper/);
    assert.ok(!illOpaque.includes("ctx.clearRect(0, 0, frame.W, frame.H)"));

    // Illustrated WITH shader: transparent clearRect so shader shows through
    const illShader = generateHyperframesHtml(
      { ...base, compositor_style: "illustrated", shader_background: "mesh-gradient" },
      "16:9",
      dir,
      join(dir, "ill-shader"),
    );
    assert.match(illShader, /ctx\.clearRect\(0, 0, frame\.W, frame\.H\)/);
    assert.ok(!illShader.includes("StoryBrush.drawPaper"));
    assert.match(illShader, /id="vf-canvas"[^>]*z-index:1;background:transparent;/);

    // 3D WITHOUT shader: opaque scene.background preserved
    const d3Opaque = generateHyperframesHtml({ ...base, compositor_style: "3d" }, "16:9", dir, join(dir, "3d-opaque"));
    assert.match(d3Opaque, /scene3d\.background = new THREE\.Color/);
    assert.ok(!d3Opaque.includes("alpha: true"));

    // 3D WITH shader: alpha renderer + null scene.background so shader shows through
    const d3Shader = generateHyperframesHtml(
      { ...base, compositor_style: "3d", shader_background: "liquid-metal" },
      "16:9",
      dir,
      join(dir, "3d-shader"),
    );
    assert.match(d3Shader, /alpha: true/);
    assert.match(d3Shader, /renderer3d\.setClearColor\(0x000000, 0\)/);
    assert.match(d3Shader, /scene3d\.background = null;/);
    assert.match(d3Shader, /id="vf-canvas"[^>]*z-index:1;background:transparent;/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
