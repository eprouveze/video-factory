// Unit tests covering the 5 music-video tooling gaps:
//   1. Song as the spine (bars/beats/lyrics driving scene timing + beat snapping)
//   2. Reference modes in producer -> clip adapter (ref_images, ref_audio, ref_videos, ref_packs, last_frame)
//   3. Shot-to-shot continuity (continuity_refs -> extracted last frame PNG)
//   4. Original song as final audio (muting model audio + muxing original song bit-exact / WAV fallback)
//   5. Automated offline lip-sync verification gate (signal math + ffmpeg end-to-end + accept-clip integration)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { buildSongSpine, resolveSongSpineShots } from "../scripts/music-manifest.mjs";
import { buildProducerClipRequest, shouldGenerateRefLock } from "../scripts/lib/clip-request.mjs";
import { extractLastFrame, recordClipLastFrame, resolveContinuityRef } from "../scripts/lib/continuity.mjs";
import { muxOriginalAudio } from "../scripts/lib/mux-audio.mjs";
import { shouldMuxOriginalAudio } from "../scripts/render-manifest.mjs";
import {
  bestLagCorrelation,
  checkClipLipSync,
  evaluateLipSync,
} from "../scripts/lib/lipsync-gate.mjs";
import { evaluateClipAcceptance } from "../scripts/accept-clip.mjs";
import { approvalHash, estimateCost } from "../scripts/lib/manifest-lib.mjs";
import { validate } from "../scripts/validate-manifest.mjs";

const ROOT = resolve(import.meta.dirname, "..");

// ── Gap 1: Song as the spine ─────────────────────────────────────────────────────────────────

test("Gap 1: buildSongSpine derives exact scene timing from bars/beats/lyrics and snaps cuts to downbeats", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-gap1-"));
  try {
    writeFileSync(join(dir, "s1.png"), "stub");
    writeFileSync(join(dir, "s2.png"), "stub");
    writeFileSync(join(dir, "s3.png"), "stub");
    // 120 BPM => 500ms/beat, 2000ms/bar (4/4)
    const beats = {
      bpm: 120,
      confidence: 3.1,
      beats_ms: Array.from({ length: 25 }, (_, i) => i * 500),
      downbeats_ms: [0, 2000, 4000, 6000, 8000, 10000, 12000],
    };
    const edl = {
      title: "song-spine-demo",
      audio_master_path: "audio/song.m4a",
      vocal_stem_path: "audio/vocals.wav",
      beats_per_bar: 4,
      shots: [
        {
          shot_id: "s01",
          bars: 2,
          video_or_image_source_path: "s1.png",
          motion: "push",
          lyrics_line: "Lights come up on the avenue",
          requires_lipsync: true,
        },
        {
          shot_id: "s02",
          beats: 8,
          video_or_image_source_path: "s2.png",
          motion: "pan",
          continuity_refs: ["prev"],
          lyrics_line: "Walking slow through the rain",
          requires_lipsync: true,
        },
        {
          shot_id: "s03",
          bars: 2,
          video_or_image_source_path: "s3.png",
          motion: "handheld",
          lyrics_line: "Hold the chorus to the end",
          requires_lipsync: false,
        },
      ],
    };
    const sections = [
      { section_id: "verse1", in_ms: 0, out_ms: 8000 },
      { section_id: "chorus1", in_ms: 8000, out_ms: 12000 },
    ];

    const m = buildSongSpine({
      edl,
      audioDurationMs: 12000,
      beats,
      sections,
      baseDir: dir,
      snapToBeats: true,
    });

    assert.equal(m.mode, "music");
    assert.equal(m.vocal_stem_path, "audio/vocals.wav");
    assert.equal(m.grid.snapped, true);
    assert.deepEqual(
      m.scenes.map((s) => [s.id, s.in_ms, s.out_ms, s.section_id]),
      [
        ["s01", 0, 4000, "verse1"],
        ["s02", 4000, 8000, "verse1"],
        ["s03", 8000, 12000, "chorus1"],
      ],
    );
    assert.deepEqual(m.scenes[1].continuity_refs, ["prev"]);
    assert.equal(validate(m).pass, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Gap 1: resolveSongSpineShots snaps slightly off-grid lyric cuts to nearest downbeat", () => {
  const beats = {
    bpm: 120,
    beats_ms: [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000],
    downbeats_ms: [0, 2000, 4000, 6000],
  };
  const { shots, snapped, snappedCount } = resolveSongSpineShots(
    [
      { shot_id: "a", in_ms: 0, out_ms: 2120 },
      { shot_id: "b", in_ms: 2120, out_ms: 3890 },
      { shot_id: "c", in_ms: 3890, out_ms: 6000 },
    ],
    { audioDurationMs: 6000, beats, snapToBeats: true },
  );
  assert.equal(snapped, true);
  assert.equal(snappedCount, 2);
  assert.deepEqual(
    shots.map((s) => [s.in_ms, s.out_ms]),
    [
      [0, 2000],
      [2000, 4000],
      [4000, 6000],
    ],
  );
});

// ── Gap 2: Reference modes in producer -> clip adapter ──────────────────────────────────────

test("Gap 2: buildProducerClipRequest forwards ref_images/ref_audio/ref_videos/ref_packs and suppresses ref_lock", () => {
  const projDir = "/tmp/fake-proj";
  const manifest = {
    ref_packs: ["packs/singer.refpack.json"],
    brand: { ref_lock: true },
  };
  const scene = {
    id: "sh02",
    visual: {
      source: "clip",
      visual_brief: "<Character 1> singing into a vintage mic",
      ref_images: ["refs/face.png"],
      ref_audio: ["audio/v02.wav"],
      ref_videos: ["refs/motion.mp4"],
      auto_outfit: true,
    },
  };

  assert.equal(shouldGenerateRefLock(scene, manifest, null), false);
  const req = buildProducerClipRequest({
    scene,
    manifest,
    projDir,
    refFrame: "frames/sh01-last.png",
    clipBrief: scene.visual.visual_brief,
    aspect: "16:9",
    durationS: 5,
    outPath: join(projDir, "clips/sh02.mp4"),
  });

  assert.equal(req.ref_frame, undefined, "must not attach ref_frame in reference mode");
  assert.equal(req.last_frame, undefined);
  assert.deepEqual(req.ref_images, [resolve(projDir, "refs/face.png")]);
  assert.deepEqual(req.ref_audio, [resolve(projDir, "audio/v02.wav")]);
  assert.deepEqual(req.ref_videos, [resolve(projDir, "refs/motion.mp4")]);
  assert.deepEqual(req.ref_packs, ["packs/singer.refpack.json"]);
  assert.equal(req.base_dir, resolve(projDir));
  assert.equal(req.auto_outfit, true);
});

test("Gap 2: buildProducerClipRequest supports first+last frame mode and rejects mixing last_frame with ref mode", () => {
  const projDir = "/tmp/fake-proj";
  const frameScene = {
    id: "sh03",
    visual: {
      source: "clip",
      last_frame: "frames/end.png",
    },
  };
  assert.equal(shouldGenerateRefLock(frameScene, {}, null), true);
  const req = buildProducerClipRequest({
    scene: frameScene,
    manifest: {},
    projDir,
    refFrame: "frames/start.png",
    clipBrief: "smooth dolly",
    durationS: 6,
    outPath: join(projDir, "clips/sh03.mp4"),
  });
  assert.equal(req.ref_frame, resolve(projDir, "frames/start.png"));
  assert.equal(req.last_frame, resolve(projDir, "frames/end.png"));

  const mixedScene = {
    id: "sh04",
    visual: {
      source: "clip",
      last_frame: "frames/end.png",
      ref_audio: ["audio/v04.wav"],
    },
  };
  assert.throws(
    () =>
      buildProducerClipRequest({
        scene: mixedScene,
        manifest: {},
        projDir,
        clipBrief: "bad mix",
        outPath: join(projDir, "clips/sh04.mp4"),
      }),
    /cannot combine visual\.last_frame with reference mode/,
  );
});

test("Gap 2 & 3: estimateCost skips ref_lock image in reference mode and approvalHash ignores _last_frame", () => {
  const reg = JSON.parse(readFileSync(join(ROOT, "providers/providers.json"), "utf8"));
  const manifest = {
    version: "1",
    title: "cost-test",
    format: ["16:9"],
    music: "audio/song.m4a",
    scenes: [
      {
        id: "s1",
        tts_script: "",
        duration_ms: 5000,
        visual: {
          source: "clip",
          visual_brief: "singer",
          ref_audio: ["audio/v1.wav"],
        },
      },
    ],
  };
  const est = estimateCost(manifest, reg);
  assert.equal(est.calls.filter((c) => c.capability === "image").length, 0);
  assert.equal(est.calls.filter((c) => c.capability === "clip").length, 1);

  const hashBefore = approvalHash(manifest);
  manifest.scenes[0].visual._last_frame = "frames/s1-last.png";
  assert.equal(approvalHash(manifest), hashBefore, "_last_frame must not invalidate approvalHash");
});

// ── Gap 3: Shot-to-shot continuity ──────────────────────────────────────────────────────────

test("Gap 3: extractLastFrame, recordClipLastFrame, and resolveContinuityRef wire clip N last frame to clip N+1", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-gap3-"));
  try {
    const clip1 = join(dir, "clips", "s1.mp4");
    execFileSync("mkdir", ["-p", join(dir, "clips")]);
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=24:duration=1",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", clip1,
    ]);

    const scenes = [
      { id: "s1", visual: { source: "clip", asset: "clips/s1.mp4" } },
      { id: "s2", continuity_refs: ["prev"], visual: { source: "clip" } },
      { id: "s3", continuity_refs: ["scene:s1"], visual: { source: "clip" } },
      { id: "s4", continuity_refs: ["clips/s1.mp4"], visual: { source: "clip" } },
    ];

    // Auto-extract via "prev" before _last_frame is recorded
    const rPrev = resolveContinuityRef("prev", { scenes, sceneIndex: 1, projDir: dir });
    assert.equal(rPrev.extracted, true);
    assert.equal(rPrev.sourceSceneId, "s1");
    assert.ok(existsSync(rPrev.refFramePath));
    assert.equal(scenes[0].visual._last_frame, join("frames", "s1-last.png"));

    // Subsequent scene referencing "scene:s1" reuses already-extracted _last_frame without re-extracting
    const rScene = resolveContinuityRef("scene:s1", { scenes, sceneIndex: 2, projDir: dir });
    assert.equal(rScene.extracted, false);
    assert.equal(rScene.refFramePath, rPrev.refFramePath);

    // Direct video path in continuity_refs extracts last frame PNG
    const rVid = resolveContinuityRef("clips/s1.mp4", { scenes, sceneIndex: 3, projDir: dir });
    assert.equal(rVid.extracted, true);
    assert.ok(rVid.refFramePath.endsWith(".png"));
    assert.ok(existsSync(rVid.refFramePath));

    // Direct extractLastFrame helper
    const explicitPng = join(dir, "custom-last.png");
    extractLastFrame(clip1, explicitPng);
    assert.ok(existsSync(explicitPng));

    // recordClipLastFrame updates scene.visual._last_frame
    delete scenes[0].visual._last_frame;
    const rel = recordClipLastFrame(scenes[0], dir);
    assert.equal(rel, join("frames", "s1-last.png"));
    assert.equal(scenes[0].visual._last_frame, rel);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Gap 4: Original song as final audio ─────────────────────────────────────────────────────

test("Gap 4: shouldMuxOriginalAudio enables auto-mux in music mode and honours flags", () => {
  const musicManifest = { mode: "music", audio_master_path: "audio/song.m4a" };
  const narrManifest = { mode: "narration", music: "audio/bed.mp3" };

  assert.equal(shouldMuxOriginalAudio(musicManifest, []), true);
  assert.equal(shouldMuxOriginalAudio(musicManifest, ["--preview"]), false);
  assert.equal(shouldMuxOriginalAudio(musicManifest, ["--no-mux-original-audio"]), false);
  assert.equal(shouldMuxOriginalAudio(narrManifest, []), false);
  assert.equal(shouldMuxOriginalAudio(narrManifest, ["--mux-original-audio"]), true);
});

test("Gap 4: muxOriginalAudio strips model audio and muxes original song (bit-exact M4A copy + WAV fallback)", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-gap4-"));
  try {
    const renderedVideo = join(dir, "rendered.mp4");
    const masterM4a = join(dir, "master.m4a");
    const masterWav = join(dir, "master.wav");

    // Video with a 440Hz "model-generated" audio stream
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      renderedVideo,
    ]);
    // Original song master as AAC M4A (880Hz)
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i", "sine=frequency=880:duration=2",
      "-c:a", "aac", "-b:a", "192k",
      masterM4a,
    ]);
    // Original song master as PCM WAV (880Hz)
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i", "sine=frequency=880:duration=2",
      masterWav,
    ]);

    // 1. Bit-exact stream copy for M4A
    const outM4a = join(dir, "final-m4a.mp4");
    const resCopy = muxOriginalAudio({
      videoPath: renderedVideo,
      audioPath: masterM4a,
      outPath: outM4a,
    });
    assert.equal(resCopy.mode, "stream_copy");
    assert.equal(resCopy.audio_md5_match, true);
    assert.ok(resCopy.duration_delta_s <= 0.5);
    assert.ok(existsSync(outM4a));

    // 2. Clean AAC transcode fallback for uncompressed WAV
    const outWav = join(dir, "final-wav.mp4");
    const resWav = muxOriginalAudio({
      videoPath: renderedVideo,
      audioPath: masterWav,
      outPath: outWav,
    });
    assert.equal(resWav.mode, "aac_transcode");
    assert.ok(resWav.duration_delta_s <= 0.5);
    assert.ok(existsSync(outWav));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Gap 5: Lip-sync verification gate ───────────────────────────────────────────────────────

test("Gap 5: bestLagCorrelation and evaluateLipSync pass aligned signals and reject lag/static/low-corr", () => {
  // 24fps, 4 seconds = 96 frames; vocal bursts on frames 12..36 and 60..84
  const env = Array.from({ length: 96 }, (_, i) =>
    (i >= 12 && i < 36) || (i >= 60 && i < 84) ? 0.8 : 0.02,
  );
  const aligned = bestLagCorrelation(env, env, 24, 0.4);
  assert.ok(aligned.corr > 0.95);
  assert.equal(aligned.lag_s, 0);
  const vPass = evaluateLipSync({ ...aligned, motion_range: 0.4 });
  assert.equal(vPass.passed, true);

  // Shifted by 8 frames (0.333s > 0.2s maxAbsLagS)
  const shifted = [...new Array(8).fill(0.02), ...env.slice(0, 88)];
  const lagRes = bestLagCorrelation(shifted, env, 24, 0.4);
  const vLagFail = evaluateLipSync({ ...lagRes, motion_range: 0.4 });
  assert.equal(vLagFail.passed, false);
  assert.ok(vLagFail.reasons.some((r) => /lag/i.test(r)));

  // Frozen mouth
  const vFrozen = evaluateLipSync({ corr: 0.8, lag_s: 0, motion_range: 0.0001 });
  assert.equal(vFrozen.passed, false);
  assert.ok(vFrozen.reasons.some((r) => /static|frozen/i.test(r)));

  // External MediaPipe metrics with low face_frac
  const vFace = evaluateLipSync({ corr: 0.5, lag_s: 0.04, open_range: 0.08, face_frac: 0.2 });
  assert.equal(vFace.passed, false);
  assert.ok(vFace.reasons.some((r) => /face/i.test(r)));
});

test("Gap 5: checkClipLipSync and CLI pass on synced synthetic clip+vocal and fail on static clip", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-gap5-"));
  try {
    const vocalWav = join(dir, "vocal.wav");
    const syncedMp4 = join(dir, "synced.mp4");
    const frozenMp4 = join(dir, "frozen.mp4");

    // Vocal track: 4s WAV with 1000Hz tone ONLY during [0.5, 1.5] and [2.5, 3.5]
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i",
      "aevalsrc=exprs='(between(t,0.5,1.5)+between(t,2.5,3.5))*0.7*sin(2*PI*1000*t)':s=16000:d=4",
      vocalWav,
    ]);

    // Synced video: 24fps, 4s; mouth-region alternates luminance every frame during [0.5,1.5] and [2.5,3.5], static otherwise
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i",
      "nullsrc=s=160x90:r=24:d=4,geq=lum='if(gt(between(T,0.5,1.5)+between(T,2.5,3.5),0), if(eq(mod(N,2),0), 220, 40), 128)':cb=128:cr=128",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      syncedMp4,
    ]);

    // Frozen video: completely static grey frame for 4s
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=gray:s=160x90:r=24:d=4",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      frozenMp4,
    ]);

    const passRes = checkClipLipSync({ clipPath: syncedMp4, audioPath: vocalWav });
    assert.equal(passRes.passed, true, `expected synced clip to pass, got: ${JSON.stringify(passRes)}`);
    assert.ok(passRes.corr >= 0.5, `expected high corr, got ${passRes.corr}`);
    assert.ok(Math.abs(passRes.lag_s) <= 0.15, `expected small lag, got ${passRes.lag_s}`);

    const failRes = checkClipLipSync({ clipPath: frozenMp4, audioPath: vocalWav });
    assert.equal(failRes.passed, false, "frozen mouth clip must fail lip-sync gate");

    // CLI exit codes
    const cliPass = spawnSync("node", [join(ROOT, "scripts/lipsync-gate.mjs"), syncedMp4, vocalWav, "--json"], {
      encoding: "utf8",
    });
    assert.equal(cliPass.status, 0);
    assert.equal(JSON.parse(cliPass.stdout).passed, true);

    const cliFail = spawnSync("node", [join(ROOT, "scripts/lipsync-gate.mjs"), frozenMp4, vocalWav, "--json"], {
      encoding: "utf8",
    });
    assert.equal(cliFail.status, 1);
    assert.equal(JSON.parse(cliFail.stdout).passed, false);

    // accept-clip integration
    const stubProbe = {
      format: { duration: "4.0" },
      streams: [{ codec_type: "video", width: 1280, height: 720, avg_frame_rate: "24/1", duration: "4.0" }],
    };
    const accPass = evaluateClipAcceptance({ probe: stubProbe, lipsync: passRes, expect: { durationS: 4, fps: 24 } });
    assert.equal(accPass.mechanical_pass, true);
    assert.ok(accPass.checks.some((c) => c.name === "lipsync_gate" && c.pass === true));

    const accFail = evaluateClipAcceptance({ probe: stubProbe, lipsync: failRes, expect: { durationS: 4, fps: 24 } });
    assert.equal(accFail.mechanical_pass, false);
    assert.ok(accFail.failures.some((f) => /lipsync gate failed/.test(f)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
