// Regression tests for strict hardening of scripts/review-video.mjs and scripts/lib/reading-safezone.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { sceneMs, sceneFrameRange } from "../scripts/lib/anchors.mjs";
import { checkClipLipSync } from "../scripts/lib/lipsync-gate.mjs";
import {
  checkBoxInVerticalSafeZone,
  checkReadingTimeAndSafeZone,
  isSceneEndCard,
} from "../scripts/lib/reading-safezone.mjs";
import { checkFrame0, checkMotionLiveliness } from "../scripts/review-video.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const REVIEW = join(ROOT, "scripts/review-video.mjs");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

function makeVideo(outPath, { size = "1280x720", fps = 30, duration = 6, audio = true, src = null } = {}) {
  const vfSrc = src || `testsrc2=s=${size}:r=${fps}:d=${duration}`;
  const args = ["-v", "error", "-y", "-f", "lavfi", "-i", vfSrc];
  if (audio) args.push("-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo");
  args.push("-t", String(duration), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p");
  if (audio) args.push("-c:a", "aac");
  args.push(outPath);
  const r = spawnSync("ffmpeg", args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return outPath;
}

test("checkBoxInVerticalSafeZone derives start edges from right/width and bottom/height and rejects inconsistent bounds", () => {
  assert.deepEqual(
    checkBoxInVerticalSafeZone({ right: 900, width: 500, bottom: 1300, height: 400 }),
    [],
  );
  const leftViolation = checkBoxInVerticalSafeZone({ right: 200, width: 150, top: 300, height: 100 });
  assert.ok(leftViolation.some((m) => /x=50 < 120/.test(m)), leftViolation.join(", "));

  const topViolation = checkBoxInVerticalSafeZone({ left: 200, width: 100, bottom: 300, height: 100 });
  assert.ok(topViolation.some((m) => /y=200 < 260/.test(m)), topViolation.join(", "));

  const negW = checkBoxInVerticalSafeZone({ x: 200, y: 300, width: -10, height: 100 });
  assert.ok(negW.some((m) => /negative width/.test(m)));

  const mismatchX = checkBoxInVerticalSafeZone({ x: 150, left: 200, y: 300, height: 100 });
  assert.ok(mismatchX.some((m) => /inconsistent x=150 and left=200/.test(m)));

  const inverted = checkBoxInVerticalSafeZone({ left: 500, right: 300, top: 300, bottom: 500 });
  assert.ok(inverted.some((m) => /500 > right=300/.test(m)));

  const mismatchSpan = checkBoxInVerticalSafeZone({ x: 200, width: 300, right: 700, y: 300, height: 200 });
  assert.ok(mismatchSpan.some((m) => /inconsistent horizontal bounds/.test(m)));

  const nonFinite = checkBoxInVerticalSafeZone({ x: NaN, y: 300, width: Infinity, height: 200 });
  assert.ok(nonFinite.some((m) => /non-finite x=NaN/.test(m)));
  assert.ok(nonFinite.some((m) => /non-finite width=Infinity/.test(m)));
});

test("isSceneEndCard detects multi-line final cards across all supported text fields", () => {
  for (const field of ["overlay", "title", "subtitle"]) {
    const sc = { id: "end", visual: { source: "image", [field]: "Try it\nToday" } };
    assert.equal(isSceneEndCard(sc, 0, 1), true, `visual.${field} newline must be end card`);
  }
  for (const field of ["headline", "label", "subtext"]) {
    const sc = { id: "end", visual: { source: "code", component: "TitleCard", props: { [field]: "Line 1\nLine 2" } } };
    assert.equal(isSceneEndCard(sc, 0, 1), true, `visual.props.${field} newline must be end card`);
  }

  const shortOverlayEnd = {
    version: "1",
    format: ["16:9"],
    scenes: [
      { id: "s1", duration_ms: 3000, visual: { source: "image", overlay: "Try it\nToday" } },
    ],
  };
  const errs = checkReadingTimeAndSafeZone(shortOverlayEnd);
  assert.ok(errs.some((e) => e.gate === "reading-time" && /end card/.test(e.message) && /3900ms/.test(e.message)));
});

test("checkReadingTimeAndSafeZone enforces reading time in music, dialogue, and run scenes", () => {
  const musicManifest = {
    mode: "music",
    format: ["16:9"],
    scenes: [
      { id: "m1", in_ms: 0, out_ms: 1000, visual: { source: "image", overlay: "Buy Now Today" } },
    ],
  };
  assert.ok(
    checkReadingTimeAndSafeZone(musicManifest, { isMusic: true }).some(
      (e) => e.gate === "reading-time" && e.scene === "m1",
    ),
  );

  const dialogueManifest = {
    mode: "dialogue",
    format: ["16:9"],
    scenes: [
      {
        id: "d1",
        duration_ms: 1000,
        dialogue: [{ speaker: "a", text: "Hi" }],
        visual: { source: "image", overlay: "Limited Offer" },
      },
    ],
  };
  assert.ok(
    checkReadingTimeAndSafeZone(dialogueManifest, { isDialogue: true }).some(
      (e) => e.gate === "reading-time" && e.scene === "d1",
    ),
  );

  const runManifest = {
    format: ["16:9"],
    scenes: [
      {
        id: "r1",
        run: true,
        duration_ms: 1000,
        visual: { source: "image", overlay: "Flash Headline" },
        graphics: [{ kind: "tag", props: { text: "Quick tag" } }],
      },
    ],
  };
  const runErrs = checkReadingTimeAndSafeZone(runManifest);
  assert.ok(runErrs.filter((e) => e.gate === "reading-time" && e.scene === "r1").length >= 2);
});

test("checkMotionLiveliness reports decode failure instead of passing with active_ratio 1", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-motion-err-"));
  try {
    const missing = checkMotionLiveliness(join(dir, "nope.mp4"), 30);
    assert.equal(missing.passed, false);
    assert.equal(missing.error, true);
    assert.equal(missing.active_ratio, null);

    const corruptPath = join(dir, "corrupt.mp4");
    writeFileSync(corruptPath, "not a real video");
    const corrupt = checkMotionLiveliness(corruptPath, 30);
    assert.equal(corrupt.passed, false);
    assert.equal(corrupt.error, true);
    assert.equal(corrupt.active_ratio, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("symlink invocation runs main() and enforces --strict and --help exit codes", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-symlink-"));
  try {
    const link = join(dir, "review-link.mjs");
    symlinkSync(REVIEW, link);

    const helpRes = spawnSync("node", [link, "--help"], { encoding: "utf8" });
    assert.equal(helpRes.status, 2);

    const lowRes = makeVideo(join(dir, "small.mp4"), { size: "640x360", duration: 2 });
    const failRes = spawnSync("node", [link, lowRes, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(failRes.status, 1);
    const out = JSON.parse(failRes.stdout);
    assert.equal(out.passed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolution gate accepts 1080x1920 portrait and 1280x720 landscape, rejects below 720p", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-res-"));
  try {
    const land = makeVideo(join(dir, "land.mp4"), { size: "1280x720", duration: 2 });
    const port = makeVideo(join(dir, "port.mp4"), { size: "1080x1920", duration: 2 });
    const badPort = makeVideo(join(dir, "bad-port.mp4"), { size: "640x1136", duration: 2 });

    for (const okVid of [land, port]) {
      const r = spawnSync("node", [REVIEW, okVid, "--json", "--strict"], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const j = JSON.parse(r.stdout);
      assert.equal(j.issues.some((i) => /Low resolution/.test(i.message)), false);
    }

    const rBad = spawnSync("node", [REVIEW, badPort, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(rBad.status, 1);
    const jBad = JSON.parse(rBad.stdout);
    assert.ok(jBad.issues.some((i) => i.severity === "error" && /Low resolution/.test(i.message)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("strict review fails on missing, malformed, non-object, and unprocessable --manifest paths", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-bad-man-"));
  try {
    const vid = makeVideo(join(dir, "ok.mp4"), { size: "1280x720", duration: 3 });

    const missingFlag = spawnSync("node", [REVIEW, vid, "--manifest"], { encoding: "utf8" });
    assert.equal(missingFlag.status, 2);

    const missingRes = spawnSync("node", [REVIEW, vid, "--manifest", join(dir, "missing.json"), "--json", "--strict"], { encoding: "utf8" });
    assert.equal(missingRes.status, 1);
    assert.ok(JSON.parse(missingRes.stdout).issues.some((i) => i.category === "manifest" && i.severity === "error"));

    const invalidJson = join(dir, "bad.json");
    writeFileSync(invalidJson, "{not json");
    const parseRes = spawnSync("node", [REVIEW, vid, "--manifest", invalidJson, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(parseRes.status, 1);
    assert.ok(JSON.parse(parseRes.stdout).issues.some((i) => i.category === "manifest" && i.severity === "error"));

    const badShape = join(dir, "bad-shape.json");
    writeFileSync(badShape, JSON.stringify({ scenes: "not-an-array" }));
    const valRes = spawnSync("node", [REVIEW, vid, "--manifest", badShape, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(valRes.status, 1);
    assert.ok(JSON.parse(valRes.stdout).issues.some((i) => i.category === "manifest_validation" && i.severity === "error"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("duration fidelity honors music in_ms/out_ms and audio presence catches narration/dialogue without _audio", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-dur-aud-"));
  try {
    const vid6 = makeVideo(join(dir, "v6.mp4"), { size: "1280x720", duration: 6, audio: true });
    const vid8 = makeVideo(join(dir, "v8.mp4"), { size: "1280x720", duration: 8, audio: true });
    const vidSilent = makeVideo(join(dir, "vs.mp4"), { size: "1280x720", duration: 4, audio: false });

    const musicM = join(dir, "music.json");
    writeFileSync(
      musicM,
      JSON.stringify({
        mode: "music",
        fps: 30,
        scenes: [
          { id: "m1", in_ms: 0, out_ms: 3000, visual: { source: "image" } },
          { id: "m2", in_ms: 3000, out_ms: 6000, visual: { source: "image" } },
        ],
      }),
    );

    const pass6 = JSON.parse(spawnSync("node", [REVIEW, vid6, "--manifest", musicM, "--json"], { encoding: "utf8" }).stdout);
    assert.equal(pass6.issues.some((i) => i.category === "duration_fidelity"), false);

    const fail8 = JSON.parse(spawnSync("node", [REVIEW, vid8, "--manifest", musicM, "--json"], { encoding: "utf8" }).stdout);
    assert.ok(fail8.issues.some((i) => i.category === "duration_fidelity" && i.severity === "error"));

    const narrNoAudio = join(dir, "narr.json");
    writeFileSync(narrNoAudio, JSON.stringify({ scenes: [{ id: "s1", tts_script: "Hello world.", duration_ms: 4000 }] }));
    const rNarr = spawnSync("node", [REVIEW, vidSilent, "--manifest", narrNoAudio, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(rNarr.status, 1);
    assert.ok(JSON.parse(rNarr.stdout).issues.some((i) => i.category === "audio" && i.severity === "error"));

    const dlgNoAudio = join(dir, "dlg.json");
    writeFileSync(dlgNoAudio, JSON.stringify({ mode: "dialogue", scenes: [{ id: "s1", duration_ms: 4000, dialogue: [{ speaker: "a", text: "Hi there" }] }] }));
    const rDlg = spawnSync("node", [REVIEW, vidSilent, "--manifest", dlgNoAudio, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(rDlg.status, 1);
    assert.ok(JSON.parse(rDlg.stdout).issues.some((i) => i.category === "audio" && i.severity === "error"));

    const silentOk = join(dir, "silent.json");
    writeFileSync(silentOk, JSON.stringify({ silent: true, scenes: [{ id: "s1", duration_ms: 4000 }] }));
    const rSil = spawnSync("node", [REVIEW, vidSilent, "--manifest", silentOk, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(rSil.status, 0, rSil.stdout + rSil.stderr);

    // Dialogue timing without duration_ms: 2 words -> 800ms + 300ms pause + 800ms = 1900ms
    const vid2 = makeVideo(join(dir, "v2.mp4"), { size: "1280x720", duration: 2, audio: true });
    const dlgEst = join(dir, "dlg-est.json");
    writeFileSync(
      dlgEst,
      JSON.stringify({
        mode: "dialogue",
        fps: 30,
        scenes: [{ id: "d1", dialogue: [{ speaker: "a", text: "Hi" }, { speaker: "b", text: "Yo" }], visual: { source: "image" } }],
      }),
    );
    const passDlg = JSON.parse(spawnSync("node", [REVIEW, vid2, "--manifest", dlgEst, "--json"], { encoding: "utf8" }).stdout);
    assert.equal(passDlg.issues.some((i) => i.category === "duration_fidelity"), false);
    const failDlg = JSON.parse(spawnSync("node", [REVIEW, vid6, "--manifest", dlgEst, "--json"], { encoding: "utf8" }).stdout);
    assert.ok(failDlg.issues.some((i) => i.category === "duration_fidelity" && i.severity === "error"));

    // Cumulative frame rounding: 30 scenes x 1020ms @ 24fps => 24 frames each = 30.0s (naive sum would be 30.6s)
    const vid3 = makeVideo(join(dir, "v3.mp4"), { size: "1280x720", fps: 24, duration: 3, audio: true });
    const roundingM = join(dir, "rounding.json");
    writeFileSync(
      roundingM,
      JSON.stringify({
        fps: 24,
        scenes: Array.from({ length: 3 }, (_, i) => ({ id: `r${i}`, duration_ms: 1020, visual: { source: "image" } })),
      }),
    );
    const passRound = JSON.parse(spawnSync("node", [REVIEW, vid3, "--manifest", roundingM, "--json"], { encoding: "utf8" }).stdout);
    assert.equal(passRound.issues.some((i) => i.category === "duration_fidelity"), false);

    // Extreme cumulative rounding: 30 scenes x 1020ms @ 24fps => 30.0s expected (naive 30.6s would fail 500ms tolerance)
    const vid30 = makeVideo(join(dir, "v30.mp4"), { size: "1280x720", fps: 24, duration: 30, audio: true });
    const rounding30 = join(dir, "rounding30.json");
    writeFileSync(
      rounding30,
      JSON.stringify({
        fps: 24,
        scenes: Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, duration_ms: 1020, visual: { source: "image" } })),
      }),
    );
    const passRound30 = JSON.parse(spawnSync("node", [REVIEW, vid30, "--manifest", rounding30, "--json"], { encoding: "utf8" }).stdout);
    assert.equal(passRound30.issues.some((i) => i.category === "duration_fidelity"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lip-sync fails explicitly on missing inputs and measures rendered MP4 shot interval", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-ls-"));
  try {
    const vid = makeVideo(join(dir, "comp.mp4"), { size: "1280x720", duration: 6, audio: true });
    const dummyLongClip = makeVideo(join(dir, "dummy-long.mp4"), { size: "1280x720", duration: 9, audio: false });
    const vocalWav = join(dir, "vocal.wav");
    assert.equal(
      spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=600:d=6", vocalWav]).status,
      0,
    );

    const missingInputs = join(dir, "ls-missing.json");
    writeFileSync(
      missingInputs,
      JSON.stringify({
        mode: "music",
        fps: 30,
        audio_master_duration_ms: 6000,
        scenes: [
          { id: "s1", in_ms: 0, out_ms: 3000, requires_lipsync: true, visual: { source: "clip", asset: "missing.mp4" } },
          { id: "s2", in_ms: 3000, out_ms: 6000, requires_lipsync: true, visual: { source: "image" } },
        ],
      }),
    );
    const rMiss = spawnSync(
      "node",
      [REVIEW, vid, "--manifest", missingInputs, "--vocal-stem", join(dir, "no-stem.wav"), "--json", "--strict"],
      { encoding: "utf8" },
    );
    assert.equal(rMiss.status, 1);
    const jMiss = JSON.parse(rMiss.stdout);
    assert.ok(jMiss.issues.some((i) => i.category === "lipsync" && /Explicit vocal stem not found/.test(i.message)));
    assert.equal(jMiss.lipsync_checks.length, 2);
    assert.ok(jMiss.lipsync_checks.every((c) => c.passed === false && c.unavailable === true));

    const renderedInterval = join(dir, "ls-shot.json");
    writeFileSync(
      renderedInterval,
      JSON.stringify({
        mode: "music",
        fps: 30,
        audio_master_duration_ms: 6000,
        scenes: [
          { id: "s1", in_ms: 0, out_ms: 3000, visual: { source: "image" } },
          { id: "s2", in_ms: 3000, out_ms: 6000, requires_lipsync: true, visual: { source: "clip", asset: "dummy-long.mp4" } },
        ],
      }),
    );
    const rShot = spawnSync(
      "node",
      [REVIEW, vid, "--manifest", renderedInterval, "--vocal-stem", vocalWav, "--json"],
      { encoding: "utf8" },
    );
    const jShot = JSON.parse(rShot.stdout);
    assert.equal(jShot.lipsync_checks.length, 1);
    assert.ok(
      jShot.lipsync_checks[0].seconds <= 3.15 && jShot.lipsync_checks[0].seconds >= 2.8,
      `expected rendered 3s shot slice, got ${jShot.lipsync_checks[0].seconds}s`,
    );
    assert.equal(jShot.lipsync_checks[0].clip.includes("dummy-long.mp4"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("contact sheets cover the full duration across 24, 30, and 60 fps", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-fps-"));
  try {
    for (const fps of [24, 30, 60]) {
      const vid = join(dir, `vid-${fps}.mp4`);
      // First half solid blue, second half bright red -> bottom-right tile must be red-dominant
      const r = spawnSync("ffmpeg", [
        "-v", "error", "-y",
        "-f", "lavfi", "-i", `color=c=blue:s=1280x720:r=${fps}:d=3`,
        "-f", "lavfi", "-i", `color=c=red:s=1280x720:r=${fps}:d=3`,
        "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
        "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", vid,
      ], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);

      const rev = JSON.parse(spawnSync("node", [REVIEW, vid, "--json"], { encoding: "utf8" }).stdout);
      assert.equal(rev.stills_count, 18, `fps=${fps} stills_count`);
      assert.ok(rev.contact_sheet && existsSync(rev.contact_sheet), `fps=${fps} contact_sheet`);

      // Sample RGB center of tile (col=5, row=2) out of 6x3 sheet (1920x540 -> x=1760, y=450)
      const px = spawnSync("ffmpeg", [
        "-v", "error", "-i", rev.contact_sheet,
        "-vf", "crop=40:40:1740:430",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
      ]);
      assert.equal(px.status, 0);
      let rSum = 0;
      let bSum = 0;
      const n = Math.floor(px.stdout.length / 3);
      for (let i = 0; i < n; i++) {
        rSum += px.stdout[i * 3];
        bSum += px.stdout[i * 3 + 2];
      }
      assert.ok(rSum / n > 180 && bSum / n < 80, `fps=${fps} last tile expected red, got R=${(rSum / n).toFixed(1)} B=${(bSum / n).toFixed(1)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sceneMs and sceneFrameRange both prefer in_ms/out_ms and conflicting duration_ms is rejected", () => {
  const s = { id: "s1", duration_ms: 5000, in_ms: 0, out_ms: 1000 };
  assert.equal(sceneMs(s), 1000);
  assert.equal(sceneFrameRange(s, 0, 30).durationInFrames, 30);

  const errs = checkReadingTimeAndSafeZone({ format: ["16:9"], scenes: [s] });
  assert.ok(errs.some((e) => e.gate === "reading-time" && /conflicting scene timing/.test(e.message)));
});

test("isSceneEndCard detects separate title+subtitle fields and rejects negative timing values", () => {
  const sc = { id: "end", visual: { source: "image", title: "Ready", subtitle: "Ship now" } };
  assert.equal(isSceneEndCard(sc, 0, 1), true);
  const shortEnd = checkReadingTimeAndSafeZone({
    format: ["16:9"],
    scenes: [{ ...sc, duration_ms: 3400 }],
  });
  assert.ok(shortEnd.some((e) => e.gate === "reading-time" && /end card/.test(e.message)));

  const negTiming = checkReadingTimeAndSafeZone({
    format: ["16:9"],
    scenes: [
      {
        id: "s1",
        duration_ms: 2000,
        entry_ms: -500,
        tts_script: "Hello world.",
        visual: { source: "image", overlay: "Wait" },
        graphics: [
          { kind: "tag", anchor: "missingword", props: { text: "Oops" }, hold_ms: 100 },
          { kind: "label", offset_ms: -300, entry_ms: -100, hold_ms: 0, props: { text: "Bad" } },
        ],
      },
    ],
  });
  assert.ok(negTiming.some((e) => /invalid entry_ms=-500/.test(e.message)));
  assert.ok(negTiming.some((e) => /anchor "missingword" not found/.test(e.message)));
  assert.ok(negTiming.some((e) => /invalid offset_ms=-300/.test(e.message)));
  assert.ok(negTiming.some((e) => /invalid entry_ms=-100/.test(e.message)));
  assert.ok(negTiming.some((e) => /invalid hold_ms=0/.test(e.message)));
});

test("empty manifests and nonnumeric/non-positive durations fail --strict", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-empty-"));
  try {
    const vid = makeVideo(join(dir, "ok.mp4"), { size: "1280x720", duration: 3 });
    const cases = [
      ["empty-obj.json", {}],
      ["empty-scenes.json", { scenes: [] }],
      ["nan-master.json", { audio_master_duration_ms: "invalid", scenes: [{ id: "s1", duration_ms: 3000 }] }],
      ["bad-dur.json", { scenes: [{ id: "s1", duration_ms: "bad" }] }],
      ["bad-span.json", { scenes: [{ id: "s1", in_ms: 1000, out_ms: 500 }] }],
      ["conflict.json", { scenes: [{ id: "s1", duration_ms: 5000, in_ms: 0, out_ms: 1000 }] }],
    ];
    for (const [name, data] of cases) {
      const p = join(dir, name);
      writeFileSync(p, JSON.stringify(data));
      const r = spawnSync("node", [REVIEW, vid, "--manifest", p, "--json", "--strict"], { encoding: "utf8" });
      assert.equal(r.status, 1, `${name} should fail --strict`);
      const j = JSON.parse(r.stdout);
      assert.equal(j.passed, false, name);
      assert.ok(j.issues.some((i) => i.severity === "error" && i.category === "manifest"), name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("portrait renders enforce safe-zone without manifest.format and flag orientation conflicts", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-orient-"));
  try {
    const port = makeVideo(join(dir, "port.mp4"), { size: "1080x1920", duration: 3 });
    const noFmt = join(dir, "no-fmt.json");
    writeFileSync(
      noFmt,
      JSON.stringify({ scenes: [{ id: "s1", duration_ms: 3000, visual: { source: "image", box: { x: 0, y: 400, width: 300, height: 200 } } }] }),
    );
    const rNoFmt = spawnSync("node", [REVIEW, port, "--manifest", noFmt, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(rNoFmt.status, 1);
    assert.ok(JSON.parse(rNoFmt.stdout).issues.some((i) => i.category === "safe_zone" && i.severity === "error"));

    const conflictFmt = join(dir, "conflict-fmt.json");
    writeFileSync(
      conflictFmt,
      JSON.stringify({ format: ["16:9"], scenes: [{ id: "s1", duration_ms: 3000, visual: { source: "image" } }] }),
    );
    const rConflict = spawnSync("node", [REVIEW, port, "--manifest", conflictFmt, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(rConflict.status, 1);
    assert.ok(JSON.parse(rConflict.stdout).issues.some((i) => i.category === "safe_zone" && /orientation conflict/.test(i.message)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("truncated vocal stem fails checkClipLipSync and failed requires_lipsync fails --strict", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-trunc-ls-"));
  try {
    const clip3 = makeVideo(join(dir, "clip3.mp4"), { size: "1280x720", duration: 3, audio: true });
    const shortWav = join(dir, "short1.wav");
    assert.equal(
      spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=600:d=1", shortWav]).status,
      0,
    );
    const truncRes = checkClipLipSync({ clipPath: clip3, audioPath: shortWav, offsetS: 0 });
    assert.equal(truncRes.passed, false);
    assert.equal(truncRes.unavailable, true);
    assert.ok(truncRes.reasons.some((r) => /truncated/.test(r)));

    const m = join(dir, "ls-fail.json");
    writeFileSync(
      m,
      JSON.stringify({
        mode: "music",
        fps: 30,
        audio_master_duration_ms: 3000,
        scenes: [{ id: "s1", in_ms: 0, out_ms: 3000, requires_lipsync: true, visual: { source: "clip", asset: "clip3.mp4" } }],
      }),
    );
    const r = spawnSync("node", [REVIEW, clip3, "--manifest", m, "--vocal-stem", shortWav, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(r.status, 1);
    const j = JSON.parse(r.stdout);
    assert.equal(j.passed, false);
    assert.ok(j.issues.some((i) => i.category === "lipsync" && i.severity === "error"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fresh per-run review_dir prevents stale artifacts, frame0 PNG failure errors, and static liveliness fails --strict", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-fresh-"));
  try {
    const vid = makeVideo(join(dir, "vid.mp4"), { size: "1280x720", duration: 3 });
    const r1 = JSON.parse(spawnSync("node", [REVIEW, vid, "--json"], { encoding: "utf8" }).stdout);
    const r2 = JSON.parse(spawnSync("node", [REVIEW, vid, "--json"], { encoding: "utf8" }).stdout);
    assert.notEqual(r1.review_dir, r2.review_dir);
    assert.ok(r1.contact_sheet.startsWith(r1.review_dir));
    assert.ok(r2.contact_sheet.startsWith(r2.review_dir));

    const unwritable = join(dir, "no-such-dir", "frame0.png");
    const f0 = checkFrame0(vid, unwritable);
    assert.equal(f0.passed, false);
    assert.equal(f0.frame0_png, null);
    assert.equal(f0.png_error, true);

    // 10s completely static test pattern (non-flat frame 0, 0 upper-canvas motion) must fail --strict
    const framePng = join(dir, "static-frame.png");
    assert.equal(
      spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30", "-frames:v", "1", framePng]).status,
      0,
    );
    const staticVid = join(dir, "static10.mp4");
    assert.equal(
      spawnSync("ffmpeg", [
        "-v", "error", "-y", "-loop", "1", "-i", framePng,
        "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
        "-t", "10", "-r", "30", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", staticVid,
      ]).status,
      0,
    );
    const rStatic = spawnSync("node", [REVIEW, staticVid, "--json", "--strict"], { encoding: "utf8" });
    assert.equal(rStatic.status, 1);
    const jStatic = JSON.parse(rStatic.stdout);
    assert.equal(jStatic.liveliness.passed, false);
    assert.ok(jStatic.issues.some((i) => i.category === "motion_liveliness" && i.severity === "error"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
