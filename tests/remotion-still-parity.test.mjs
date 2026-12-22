import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  isMediaVisualSource,
  isStillVisualSource,
  resolveVisualRenderer,
} from "../remotion/src/visual-routing.mjs";
import { generateHyperframesHtml } from "../providers/compositor/hyperframes.mjs";

const ROOT = resolve(import.meta.dirname, "..");

test("resolveVisualRenderer routes visual.source==='still' with asset to KenBurns (matching 'image')", () => {
  const stillScene = {
    id: "s1",
    duration_ms: 4000,
    visual: { source: "still", asset: "visuals/s1.png", shot: { motion: "push" } },
  };
  const imageScene = {
    id: "s2",
    duration_ms: 4000,
    visual: { source: "image", asset: "visuals/s2.png", shot: { motion: "pan" } },
  };
  const clipScene = {
    id: "s3",
    duration_ms: 4000,
    visual: { source: "clip", asset: "visuals/s3.mp4" },
  };
  const screenRecScene = {
    id: "s4",
    duration_ms: 4000,
    visual: { source: "screen_rec", asset: "visuals/s4.mp4" },
  };

  assert.equal(resolveVisualRenderer(stillScene), "ken_burns");
  assert.equal(resolveVisualRenderer(imageScene), "ken_burns");
  assert.equal(resolveVisualRenderer(clipScene), "video");
  assert.equal(resolveVisualRenderer(screenRecScene), "video");
});

test("resolveVisualRenderer handles code, placeholder, and missing-asset fallback/music-mode guard", () => {
  assert.equal(
    resolveVisualRenderer({ id: "s1", visual: { source: "code", component: "TitleCard" } }),
    "code",
  );
  assert.equal(
    resolveVisualRenderer({ id: "s2", tech_test_placeholder: true, visual: { source: "placeholder" } }),
    "placeholder",
  );
  assert.throws(
    () => resolveVisualRenderer({ id: "s3", visual: { source: "placeholder" } }),
    /tech_test_placeholder=true/,
  );
  assert.equal(
    resolveVisualRenderer({ id: "s4", visual: { source: "still" } }),
    "fallback_title_card",
  );
  assert.throws(
    () => resolveVisualRenderer({ id: "s5", visual: { source: "still" } }, { mode: "music" }),
    /missing visual\.asset in music mode/,
  );
});

test("isStillVisualSource and isMediaVisualSource treat 'still' identically to 'image'", () => {
  assert.equal(isStillVisualSource("still"), true);
  assert.equal(isStillVisualSource("image"), true);
  assert.equal(isStillVisualSource("clip"), false);
  assert.equal(isStillVisualSource("code"), false);

  assert.equal(isMediaVisualSource("still"), true);
  assert.equal(isMediaVisualSource("image"), true);
  assert.equal(isMediaVisualSource("clip"), true);
  assert.equal(isMediaVisualSource("code"), false);
  assert.equal(isMediaVisualSource(undefined), false);
});

test("Scene.tsx and Graphics.tsx wire visual-routing.mjs for KenBurns and media scrim/overlay parity", () => {
  const sceneTsx = readFileSync(join(ROOT, "remotion/src/Scene.tsx"), "utf8");
  assert.match(sceneTsx, /from "\.\/visual-routing\.mjs"/);
  assert.match(sceneTsx, /const hasMedia = !!v\.asset && isMediaVisualSource\(v\.source\);/);
  assert.match(sceneTsx, /const visualKind = resolveVisualRenderer\(scene,\s*\{\s*mode\s*\}\);/);
  assert.match(sceneTsx, /visualKind === "ken_burns"[\s\S]*?<KenBurns/);
  assert.match(sceneTsx, /visualKind === "video"[\s\S]*?<OffthreadVideo/);

  const graphicsTsx = readFileSync(join(ROOT, "remotion/src/Graphics.tsx"), "utf8");
  assert.match(graphicsTsx, /from "\.\/visual-routing\.mjs"/);
  assert.match(graphicsTsx, /const onMedia = isMediaVisualSource\(scene\.visual\?\.source\);/);
});

test("HyperFrames and Remotion agree on visual.source==='still' and 'image' as still images (not video)", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-still-parity-"));
  try {
    mkdirSync(join(dir, "visuals"), { recursive: true });
    // Minimal 1x1 PNG bytes so hyperframes asset staging finds the files
    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=",
      "base64",
    );
    writeFileSync(join(dir, "visuals", "s1.png"), png1x1);
    writeFileSync(join(dir, "visuals", "s2.png"), png1x1);

    const manifest = {
      version: "1",
      title: "still-parity",
      format: ["16:9"],
      fps: 30,
      compositor: "hyperframes",
      scenes: [
        {
          id: "s1",
          duration_ms: 4000,
          tts_script: "Still source scene.",
          visual: { source: "still", asset: "visuals/s1.png", shot: { motion: "push" } },
        },
        {
          id: "s2",
          duration_ms: 4000,
          tts_script: "Image source scene.",
          visual: { source: "image", asset: "visuals/s2.png", shot: { motion: "pan" } },
        },
      ],
    };

    for (const style of ["default", "motion"]) {
      const html = generateHyperframesHtml(
        { ...manifest, compositor_style: style },
        "16:9",
        dir,
        join(dir, `build-${style}`),
      );
      assert.match(html, /<img[^>]+s1\.png/, `HyperFrames (${style}) should render source='still' as <img>`);
      assert.match(html, /<img[^>]+s2\.png/, `HyperFrames (${style}) should render source='image' as <img>`);
      assert.doesNotMatch(html, /<video[^>]+s1\.png/, `HyperFrames (${style}) must not render source='still' as <video>`);
    }

    for (const scene of manifest.scenes) {
      assert.equal(resolveVisualRenderer(scene), "ken_burns");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
