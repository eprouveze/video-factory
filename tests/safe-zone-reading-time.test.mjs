// Tests for c-video-safe-zone-and-reading-time-gate:
// - 9:16 tall-phone safe zone (x 120..960, y 260..1440)
// - Minimum reading time >= max(2.5s, words/3 + 1s) settled hold, >= 3.5s multi-line / CTA end cards
// - HyperFrames 9:16 safe-zone styling and Frame-0 non-alpha entry
// - review-video.mjs strict refusal on reading-time / safe-zone violations & 9:16 shaded contact sheet
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { validate, minReadingTimeMs } from "../scripts/validate-manifest.mjs";
import { generateHyperframesHtml } from "../providers/compositor/hyperframes.mjs";

const ROOT = resolve(import.meta.dirname, "..");

function basePortraitManifest() {
  return {
    version: "1",
    title: "portrait-test",
    format: ["9:16"],
    fps: 30,
    compositor: "hyperframes",
    compositor_style: "motion",
    hook: { type: "bold_claim", text: "One claim lands fast." },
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
        tts_script: "Open strong right at frame zero.",
        duration_ms: 4000,
        visual: {
          source: "code",
          component: "TitleCard",
          props: { headline: "One claim lands fast." },
          box: { x: 140, y: 300, width: 780, height: 280 },
        },
        graphics: [{ kind: "counter", anchor: "zero", props: { from: 0, to: 3 } }],
      },
      {
        id: "s2",
        tts_script: "Verify each metric inside the frame.",
        duration_ms: 5000,
        visual: {
          source: "code",
          component: "StatCard",
          props: { value: "98%" },
        },
        graphics: [{ kind: "gauge", anchor: "Verify", props: { value: 0.98 } }],
      },
      {
        id: "s3",
        tts_script: "Keep every end card legible and calm.",
        duration_ms: 5000,
        visual: {
          source: "code",
          component: "CTA",
          props: { headline: "Clear end card.\nTake your time." },
        },
        graphics: [{ kind: "checklist", anchor: "Keep", props: { items: ["Readable", "Safe"] } }],
      },
    ],
  };
}

test("minReadingTimeMs enforces max(2.5s, words/3 + 1s) settled hold + entry, and >= 3.5s for end cards", () => {
  assert.equal(minReadingTimeMs("Short card", { entrySettleMs: 400 }), 2900);
  // 9 words -> 9/3 + 1 = 4.0s settled + 0.4s entry = 4.4s
  assert.equal(
    minReadingTimeMs("one two three four five six seven eight nine", { entrySettleMs: 400 }),
    4400,
  );
  // End card minimum 3.5s settled + 0.4s entry = 3.9s
  assert.equal(minReadingTimeMs("Done", { isEndCard: true, entrySettleMs: 400 }), 3900);
});

test("safe-zone gate refuses 9:16 boxes outside x 120..960, y 260..1440 and passes valid placement", () => {
  const ok = basePortraitManifest();
  assert.deepEqual(
    validate(ok).errors.filter((e) => e.gate === "safe-zone" || e.gate === "reading-time"),
    [],
  );

  const leftEdge = basePortraitManifest();
  leftEdge.scenes[0].visual.box = { x: 44, y: 300, width: 400, height: 200 };
  const eLeft = validate(leftEdge).errors.filter((e) => e.gate === "safe-zone");
  assert.equal(eLeft.length, 1);
  assert.match(eLeft[0].message, /x=44 < 120/);

  const topEdge = basePortraitManifest();
  topEdge.scenes[0].visual.box = { x: 140, y: 150, width: 400, height: 200 };
  assert.ok(validate(topEdge).errors.some((e) => e.gate === "safe-zone" && /y=150 < 260/.test(e.message)));

  const bottomEdge = basePortraitManifest();
  bottomEdge.scenes[0].graphics[0].box = { x: 160, y: 1300, width: 400, height: 200 };
  assert.ok(validate(bottomEdge).errors.some((e) => e.gate === "safe-zone" && /bottom=1500 > 1440/.test(e.message)));

  const rightEdge = basePortraitManifest();
  rightEdge.scenes[0].visual.box = { x: 600, y: 300, width: 400, height: 200 };
  assert.ok(validate(rightEdge).errors.some((e) => e.gate === "safe-zone" && /right=1000 > 960/.test(e.message)));
});

test("reading-time gate refuses short text cards, short multi-line end cards, and short anchored graphics across 16:9 and 9:16", () => {
  for (const fmt of [["16:9"], ["9:16"]]) {
    const shortCard = basePortraitManifest();
    shortCard.format = fmt;
    shortCard.scenes[0].duration_ms = 2000;
    assert.ok(
      validate(shortCard).errors.some((e) => e.gate === "reading-time" && e.scene === "s1"),
      `short card in ${fmt[0]} must fail`,
    );

    const shortEnd = basePortraitManifest();
    shortEnd.format = fmt;
    shortEnd.scenes[2].duration_ms = 3000;
    assert.ok(
      validate(shortEnd).errors.some((e) => e.gate === "reading-time" && e.scene === "s3"),
      `short end card in ${fmt[0]} must fail`,
    );

    const shortGraphic = basePortraitManifest();
    shortGraphic.format = fmt;
    shortGraphic.scenes[2].graphics[0].hold_ms = 1200;
    assert.ok(
      validate(shortGraphic).errors.some((e) => e.gate === "reading-time" && e.scene === "s3"),
      `short graphic hold_ms in ${fmt[0]} must fail`,
    );
  }
});

test("hyperframes.mjs places 9:16 UI inside portrait safe zone and keeps frame 0 visible", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-sz-hf-"));
  try {
    const html = generateHyperframesHtml(basePortraitManifest(), "9:16", dir, join(dir, "build"));
    assert.match(html, /class="st-stage vf-portrait"/);
    assert.match(html, /\.vf-through-line\s*\{[^}]*top:\s*270px;[^}]*right:\s*132px;/);
    assert.match(html, /#word-captions\s*\{[^}]*bottom:\s*500px;[^}]*max-width:\s*800px;/);
    assert.match(html, /window\.gsap\.set\(el,\s*\{\s*autoAlpha:\s*1,\s*y:\s*0\s*\}\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("review-video.mjs enforces reading-time/safe-zone with --manifest and emits 9:16 shaded contact sheet", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-sz-rev-"));
  try {
    const mp4 = join(dir, "portrait.mp4");
    const r = spawnSync("ffmpeg", [
      "-v", "error", "-y", "-f", "lavfi",
      "-i", "testsrc2=s=1080x1920:r=30:d=14",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
      "-t", "14", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", mp4,
    ], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);

    const goodM = basePortraitManifest();
    const goodPath = join(dir, "good.json");
    writeFileSync(goodPath, JSON.stringify(goodM));

    const passOut = spawnSync("node", [join(ROOT, "scripts/review-video.mjs"), mp4, "--manifest", goodPath, "--json"], { encoding: "utf8" });
    assert.equal(passOut.status, 0, passOut.stderr);
    const passJson = JSON.parse(passOut.stdout);
    assert.ok(passJson.safezone_contact_sheet && existsSync(passJson.safezone_contact_sheet));
    assert.equal(passJson.issues.some((i) => i.category === "reading_time" || i.category === "safe_zone"), false);

    const badM = basePortraitManifest();
    badM.scenes[0].visual.box = { x: 40, y: 100, width: 300, height: 100 };
    badM.scenes[2].duration_ms = 2000;
    const badPath = join(dir, "bad.json");
    writeFileSync(badPath, JSON.stringify(badM));

    const failOut = spawnSync("node", [join(ROOT, "scripts/review-video.mjs"), mp4, "--manifest", badPath, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(failOut.status, 1);
    const failJson = JSON.parse(failOut.stdout);
    assert.equal(failJson.passed, false);
    assert.ok(failJson.issues.some((i) => i.category === "safe_zone"));
    assert.ok(failJson.issues.some((i) => i.category === "reading_time"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
