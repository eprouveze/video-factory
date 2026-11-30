// Tests for W3: headless Chrome web capture, Wikimedia/URL/local media ingestion + normalization,
// anti-bot challenge refusal, attribution sidecar, and visual.attribution schema/approvalHash.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");

test("media.mjs parses Wikimedia Commons hits, progressive fallback queries, and detects anti-bot challenges", async () => {
  const mod = await import("../scripts/media.mjs");
  assert.equal(typeof mod.parseCommonsHit, "function");
  assert.equal(typeof mod.searchQueryFallbacks, "function");
  assert.equal(typeof mod.detectChallengeHtml, "function");

  assert.deepEqual(mod.searchQueryFallbacks("quantum computing chip wafer diagram"), [
    "quantum computing chip wafer diagram",
    "quantum computing chip wafer",
    "quantum computing chip",
    "quantum computing",
  ]);

  const hit = mod.parseCommonsHit([
    { index: 0, title: "File:Brochure.pdf", imageinfo: [{ mime: "application/pdf", url: "https://ex/a.pdf" }] },
    {
      index: 1,
      title: "File:Chip.jpg",
      imageinfo: [
        {
          mime: "image/jpeg",
          thumburl: "https://upload.wikimedia.org/chip-1600.jpg",
          url: "https://upload.wikimedia.org/chip.jpg",
          descriptionurl: "https://commons.wikimedia.org/wiki/File:Chip.jpg",
          extmetadata: {
            Artist: { value: '<a href="https://ex">Jane Doe</a>' },
            LicenseShortName: { value: "CC BY-SA 4.0" },
            LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
          },
        },
      ],
    },
  ]);
  assert.equal(hit.url, "https://upload.wikimedia.org/chip-1600.jpg");
  assert.equal(hit.author, "Jane Doe");
  assert.equal(hit.license, "CC BY-SA 4.0");
  assert.equal(hit.license_url, "https://creativecommons.org/licenses/by-sa/4.0");
  assert.equal(hit.credit, "Jane Doe / CC BY-SA 4.0 / Wikimedia Commons");

  assert.equal(mod.detectChallengeHtml("<html><script src='cf-chl'></script>Verify you are human</html>"), true);
  assert.equal(mod.detectChallengeHtml("<html><div class='g-recaptcha'></div></html>"), true);
  assert.equal(mod.detectChallengeHtml("<html><body>Normal page</body></html>"), false);
});

test("media.mjs normalizes local image (<=1920px, preserves PNG alpha) and CFR 30fps H.264 clip + writes attribution", async () => {
  const mod = await import("../scripts/media.mjs");
  const dir = mkdtempSync(join(tmpdir(), "vf-w3-med-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: "1", title: "m", format: ["16:9"], scenes: [] }));
  try {
    const srcPng = join(dir, "big.png");
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=red@0.5:s=2400x1200,format=rgba",
      "-frames:v", "1", srcPng,
    ]);
    const outPng = join(dir, "assets", "norm.png");
    const imgRes = mod.ingestImage({ source: srcPng, outPath: outPng, credit: "Studio Test" });
    assert.ok(existsSync(outPng));
    assert.equal(imgRes.width, 1920);
    assert.equal(imgRes.height, 960);
    assert.ok(existsSync(`${outPng}.attribution.json`));
    assert.ok(existsSync(join(dir, "assets", "ATTRIBUTION.jsonl")));

    const srcVid = join(dir, "vfr.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=24:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", srcVid,
    ]);
    const outMp4 = join(dir, "assets", "norm.mp4");
    const clipRes = mod.ingestClip({ source: srcVid, outPath: outMp4, duration: 1.5, fps: 30, credit: "Studio Clip" });
    assert.ok(existsSync(outMp4));
    assert.equal(clipRes.width, 1280);
    assert.equal(clipRes.height, 720);
    const probe = JSON.parse(
      execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate,pix_fmt,codec_name", "-of", "json", outMp4], { encoding: "utf8" }),
    );
    assert.equal(probe.streams[0].r_frame_rate, "30/1");
    assert.equal(probe.streams[0].pix_fmt, "yuv420p");
    assert.equal(probe.streams[0].codec_name, "h264");
    const attrLines = readFileSync(join(dir, "assets", "ATTRIBUTION.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(attrLines.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("capture.mjs exports buildChromeCaptureArgs with 2x retina and --mobile viewport", async () => {
  const mod = await import("../scripts/capture.mjs");
  assert.equal(typeof mod.buildChromeCaptureArgs, "function");
  const desktop = mod.buildChromeCaptureArgs({ url: "https://example.com", out: "/tmp/out.png", width: 960, height: 4000 });
  assert.ok(desktop.includes("--headless=new"));
  assert.ok(desktop.includes("--force-device-scale-factor=2"));
  assert.ok(desktop.includes("--window-size=960,2000"));
  assert.ok(desktop.includes("--screenshot=/tmp/out.png"));

  const mobile = mod.buildChromeCaptureArgs({ url: "https://example.com", out: "/tmp/m.png", mobile: true });
  assert.ok(mobile.includes("--window-size=540,2000"));
});

test("manifest.schema.json supports visual.attribution and approvalHash tracks attribution edits", async () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "skills/manifest/schema/manifest.schema.json"), "utf8"));
  const attrSchema = schema.definitions?.scene?.properties?.visual?.properties?.attribution;
  assert.ok(attrSchema, "visual.attribution must exist in manifest.schema.json");
  assert.equal(attrSchema.additionalProperties, false);
  assert.ok(attrSchema.properties.source_url);
  assert.ok(attrSchema.properties.author);
  assert.ok(attrSchema.properties.license);

  const { approvalHash } = await import("../scripts/lib/manifest-lib.mjs");
  const base = {
    version: "1",
    title: "attr-test",
    format: ["16:9"],
    scenes: [
      {
        id: "s1",
        tts_script: "Real photo.",
        visual: { source: "image", asset: "assets/photo.jpg", attribution: { author: "Alice", license: "CC BY 4.0" } },
      },
    ],
  };
  const h1 = approvalHash(base);
  base.scenes[0].visual.attribution.author = "Bob";
  const h2 = approvalHash(base);
  assert.notEqual(h1, h2, "changing visual.attribution must invalidate approvalHash");
});
