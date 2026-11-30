// Tests for W1: pre-render preview contact sheet, contact-sheet.sh narration fallback,
// hyperframes.mjs image/clip source handling, and upper-canvas motion liveliness check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");

test("contact-sheet.sh handles narration manifests without in_ms/out_ms (realistic 20 scenes)", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-w1-cs-"));
  try {
    const video = join(dir, "test.mp4");
    // 10s synthetic video so 20 scenes x 0.5s all fall inside bounds
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=navy:s=320x180:d=10:r=15",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", video,
    ]);
    const scenes = Array.from({ length: 20 }, (_, i) => ({
      id: `s${i + 1}`,
      tts_script: `Line ${i + 1}.`,
      duration_ms: 500,
      visual: { source: "code", component: "TitleCard", props: { headline: `S${i + 1}` } },
    }));
    const manifestPath = join(dir, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ version: "1", title: "nar", format: ["16:9"], scenes }));
    const out = join(dir, "sheet.jpg");
    execFileSync("bash", [join(ROOT, "scripts/contact-sheet.sh"), manifestPath, video, "--out", out, "--cols", "5", "--width", "160"], {
      encoding: "utf8",
    });
    assert.ok(existsSync(out), "sheet.jpg must exist");
    assert.ok(existsSync(`${out}.txt`), "sheet.jpg.txt must exist");
    const indexLines = readFileSync(`${out}.txt`, "utf8").trim().split("\n");
    assert.equal(indexLines.length, 20, "all 20 narration scenes must be tiled");
    assert.ok(indexLines[0].includes("s1 "));
    assert.ok(indexLines[19].includes("s20 "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("render-manifest.mjs exports buildRenderPayload supporting --preview options", async () => {
  const mod = await import("../scripts/render-manifest.mjs");
  assert.equal(typeof mod.buildRenderPayload, "function", "buildRenderPayload must be exported");
  const dir = mkdtempSync(join(tmpdir(), "vf-w1-rm-"));
  try {
    const manifestPath = join(dir, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ version: "1", title: "demo", format: ["16:9"], scenes: [] }));
    const payload = mod.buildRenderPayload([
      manifestPath,
      "--preview",
      "--samples", "2",
      "--cols", "5",
      "--width", "360",
      "--at", "1.0,2.5",
    ]);
    assert.equal(payload.preview, true);
    assert.equal(payload.preview_samples, 2);
    assert.equal(payload.cols, 5);
    assert.equal(payload.tile_width, 360);
    assert.deepEqual(payload.at, [1.0, 2.5]);
    assert.ok(payload.out_path.endsWith(join("output", "preview-contact.jpg")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hyperframes.mjs renders <img> for visual.source='image' and <video> for 'clip'/'screen_rec'", async () => {
  const mod = await import("../providers/compositor/hyperframes.mjs");
  assert.equal(typeof mod.generateHyperframesHtml, "function", "generateHyperframesHtml must be exported");
  const dir = mkdtempSync(join(tmpdir(), "vf-w1-hf-"));
  const buildDir = join(dir, ".hf");
  try {
    writeFileSync(join(dir, "photo.png"), "fake-png");
    writeFileSync(join(dir, "clip.mp4"), "fake-mp4");
    const manifest = {
      version: "1",
      title: "hf-img",
      format: ["16:9"],
      fps: 30,
      scenes: [
        {
          id: "s1",
          tts_script: "Look at this photo.",
          duration_ms: 3000,
          visual: { source: "image", asset: "photo.png", fit: "contain", objectPosition: "60% 30%" },
        },
        {
          id: "s2",
          tts_script: "Look at this clip.",
          duration_ms: 3000,
          visual: { source: "clip", asset: "clip.mp4" },
        },
      ],
    };
    const html = mod.generateHyperframesHtml(manifest, "16:9", dir, buildDir);
    assert.match(html, /<img[^>]+id="s1-img"[^>]+src="assets\/s1\.png"/);
    assert.match(html, /object-fit:\s*contain/);
    assert.match(html, /object-position:\s*60%\s*30%/);
    assert.match(html, /<video[^>]+id="s2-video"[^>]+src="assets\/s2\.mp4"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review-video.mjs exports evaluateMotionLiveliness (240-interval active, frozen stretch, low active ratio)", async () => {
  const mod = await import("../scripts/review-video.mjs");
  assert.equal(typeof mod.evaluateMotionLiveliness, "function", "evaluateMotionLiveliness must be exported");

  // Realistic 120s video at 2fps = 240 intervals, lively
  const lively = Array.from({ length: 240 }, (_, i) => (i % 5 === 0 ? 0.1 : 1.8));
  const passRes = mod.evaluateMotionLiveliness(lively, 120);
  assert.equal(passRes.passed, true);
  assert.ok(passRes.active_ratio >= 0.65);

  // 8+ consecutive intervals < 0.25 (>= 4.0s frozen stretch)
  const frozenStretch = Array.from({ length: 40 }, () => 1.5);
  for (let i = 10; i < 18; i++) frozenStretch[i] = 0.05;
  const failFrozen = mod.evaluateMotionLiveliness(frozenStretch, 20);
  assert.equal(failFrozen.passed, false);
  assert.ok(failFrozen.max_frozen_s >= 4.0);

  // Low overall active ratio (< 65%) on video >= 8s without hitting 8-in-a-row
  const sluggish = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? 0.8 : 0.05));
  const failRatio = mod.evaluateMotionLiveliness(sluggish, 20);
  assert.equal(failRatio.passed, false);
  assert.ok(failRatio.active_ratio < 0.65);
});
