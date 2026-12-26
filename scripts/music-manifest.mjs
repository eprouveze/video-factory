#!/usr/bin/env node
// Build a music-first manifest.json from an audio master, optional sections.json,
// beat-map JSON, and an edit-decision list (EDL).
// Source audio controls total duration; shots partition [0, duration_ms] exactly.
//
// Usage:
//   node scripts/music-manifest.mjs <edl.json> [--out manifest.json] [--beats beats.json] [--sections sections.json]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname, join, extname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beatMap } from "./beat-map.mjs";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

export function probeAudioDurationMs(audioPath) {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nk=1:nw=1", audioPath],
    { encoding: "utf8" },
  ).trim();
  const sec = parseFloat(out);
  if (!Number.isFinite(sec) || sec <= 0) {
    throw new Error(`Invalid audio duration from ffprobe for ${audioPath}: "${out}"`);
  }
  return Math.round(sec * 1000);
}

function inferVisualSource(shot) {
  if (shot.tech_test_placeholder) return "placeholder";
  if (shot.source) return shot.source;
  const p = shot.video_or_image_source_path || "";
  const ext = extname(p).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return "clip";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (shot.visual_brief) return "clip";
  if (shot.animations?.length) return "code"; // drawn on an empty stage
  throw new Error(`Shot ${shot.shot_id}: cannot infer visual source from "${p}"`);
}

export function snapCutToBeat(targetMs, beats, { toleranceMs = 350, preferDownbeat = true } = {}) {
  if (!beats || (!beats.beats_ms?.length && !beats.downbeats_ms?.length)) return targetMs;
  const nearest = (arr) => {
    if (!Array.isArray(arr) || !arr.length) return null;
    let best = arr[0];
    let bestDiff = Math.abs(arr[0] - targetMs);
    for (let i = 1; i < arr.length; i++) {
      const d = Math.abs(arr[i] - targetMs);
      if (d < bestDiff) {
        best = arr[i];
        bestDiff = d;
      }
    }
    return bestDiff <= toleranceMs ? Math.round(best) : null;
  };
  if (preferDownbeat) {
    const db = nearest(beats.downbeats_ms);
    if (db !== null) return db;
  }
  const b = nearest(beats.beats_ms);
  return b !== null ? b : targetMs;
}

/**
 * Derive contiguous [0, audioDurationMs] shot boundaries from bar/beat counts,
 * lyric timing spans, or explicit in_ms/out_ms with optional beat snapping.
 */
export function resolveSongSpineShots(
  rawShots,
  { audioDurationMs, beats = null, beatsPerBar = 4, snapToBeats = false, snapToleranceMs = 350 } = {},
) {
  if (!Array.isArray(rawShots) || !rawShots.length) {
    throw new Error("EDL requires non-empty shots[]");
  }
  const allExplicit = rawShots.every((s) => s.in_ms != null && s.out_ms != null);
  const beatMs = beats?.bpm && beats.bpm > 0 ? 60000 / beats.bpm : null;
  const beatsArr = Array.isArray(beats?.beats_ms) ? beats.beats_ms : [];
  const downbeatsArr = Array.isArray(beats?.downbeats_ms) ? beats.downbeats_ms : [];

  let resolved;
  if (allExplicit) {
    resolved = [...rawShots]
      .sort((a, b) => a.in_ms - b.in_ms)
      .map((s) => ({ ...s, in_ms: Math.round(s.in_ms), out_ms: Math.round(s.out_ms) }));
  } else {
    // Song-spine timing: derive boundaries sequentially from bars, beats, lyrics spans, or duration_ms
    const indexAtOrAfter = (arr, ms) => {
      if (!arr.length) return -1;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] >= ms - 25) return i;
      }
      return -1;
    };
    let cursor = 0;
    resolved = rawShots.map((shot, idx) => {
      const isLast = idx === rawShots.length - 1;
      const inMs = shot.in_ms != null ? Math.round(shot.in_ms) : cursor;
      let outMs;

      if (shot.out_ms != null) {
        outMs = Math.round(shot.out_ms);
      } else if (shot.lyrics_end_ms != null) {
        outMs = Math.round(shot.lyrics_end_ms);
      } else if (Number.isFinite(shot.bars) && shot.bars > 0) {
        const startBar = indexAtOrAfter(downbeatsArr, inMs);
        const startBeat = indexAtOrAfter(beatsArr, inMs);
        if (startBar >= 0 && downbeatsArr.length > startBar + shot.bars) {
          outMs = Math.round(downbeatsArr[startBar + shot.bars]);
        } else if (startBeat >= 0 && beatsArr.length > startBeat + shot.bars * beatsPerBar) {
          outMs = Math.round(beatsArr[startBeat + shot.bars * beatsPerBar]);
        } else if (beatMs) {
          outMs = Math.round(inMs + shot.bars * beatsPerBar * beatMs);
        } else {
          throw new Error(`Shot ${shot.shot_id}: bars=${shot.bars} requires beats_ms, downbeats_ms, or bpm`);
        }
      } else if (Number.isFinite(shot.beats) && shot.beats > 0) {
        const startBeat = indexAtOrAfter(beatsArr, inMs);
        if (startBeat >= 0 && beatsArr.length > startBeat + shot.beats) {
          outMs = Math.round(beatsArr[startBeat + shot.beats]);
        } else if (beatMs) {
          outMs = Math.round(inMs + shot.beats * beatMs);
        } else {
          throw new Error(`Shot ${shot.shot_id}: beats=${shot.beats} requires beats_ms or bpm`);
        }
      } else if (Number.isFinite(shot.duration_ms) && shot.duration_ms > 0) {
        outMs = Math.round(inMs + shot.duration_ms);
      } else if (isLast) {
        outMs = audioDurationMs;
      } else {
        throw new Error(`Shot ${shot.shot_id}: must specify in_ms/out_ms, bars, beats, lyrics_end_ms, or duration_ms`);
      }

      if (isLast) {
        outMs = audioDurationMs;
      } else {
        outMs = Math.min(outMs, audioDurationMs);
      }
      cursor = outMs;
      return { ...shot, in_ms: inMs, out_ms: outMs };
    });
  }

  let snappedCount = 0;
  if (snapToBeats && beats && (beatsArr.length || downbeatsArr.length)) {
    for (let i = 0; i < resolved.length - 1; i++) {
      const cur = resolved[i];
      const next = resolved[i + 1];
      const snapped = snapCutToBeat(cur.out_ms, beats, { toleranceMs: snapToleranceMs });
      if (snapped > cur.in_ms + 400 && snapped < next.out_ms - 400) {
        if (snapped !== cur.out_ms) snappedCount++;
        cur.out_ms = snapped;
        next.in_ms = snapped;
      }
    }
  }

  return { shots: resolved, snapped: snapToBeats && Boolean(beatsArr.length || downbeatsArr.length), snappedCount };
}

export function validateSections(sections, durationMs) {
  if (!Array.isArray(sections) || !sections.length) return [];
  const sorted = [...sections].sort((a, b) => a.in_ms - b.in_ms);
  for (let i = 0; i < sorted.length; i++) {
    const sec = sorted[i];
    if (!sec.section_id && !sec.id) throw new Error(`Section[${i}] missing section_id/id`);
    if (sec.in_ms == null || sec.out_ms == null || sec.out_ms <= sec.in_ms) {
      throw new Error(`Section ${sec.section_id || sec.id}: invalid in_ms/out_ms`);
    }
    if (sec.out_ms > durationMs) {
      throw new Error(`Section ${sec.section_id || sec.id}: out_ms (${sec.out_ms}) exceeds audio duration (${durationMs})`);
    }
    if (i > 0 && sec.in_ms < sorted[i - 1].out_ms) {
      throw new Error(`Section ${sec.section_id || sec.id}: overlaps previous section`);
    }
  }
  return sorted;
}

export function buildMusicManifest({ edl, audioDurationMs, beats = null, sections = [], baseDir = ".", snapToBeats = false }) {
  if (!edl?.audio_master_path) throw new Error("EDL requires audio_master_path");
  if (!Array.isArray(edl.shots) || !edl.shots.length) throw new Error("EDL requires non-empty shots[]");

  const fps = edl.fps ?? 30;
  const format = edl.format ?? ["16:9"];
  const validSections = validateSections(sections, audioDurationMs);
  const doSnap = Boolean(snapToBeats || edl.snap_to_beats);
  const spine = resolveSongSpineShots(edl.shots, {
    audioDurationMs,
    beats,
    beatsPerBar: edl.beats_per_bar ?? 4,
    snapToBeats: doSnap,
    snapToleranceMs: edl.snap_tolerance_ms ?? 350,
  });
  const shots = spine.shots;

  // Check exact partition [0, audioDurationMs]
  let cursor = 0;
  const scenes = shots.map((shot, idx) => {
    if (!shot.shot_id) throw new Error(`Shot[${idx}] missing shot_id`);
    const inMs = Math.round(shot.in_ms);
    let outMs = Math.round(shot.out_ms);
    // Allow final shot to clamp tiny rounding (< 25ms) to exact audioDurationMs
    if (idx === shots.length - 1 && Math.abs(outMs - audioDurationMs) <= 25) {
      outMs = audioDurationMs;
    }
    if (inMs !== cursor) {
      throw new Error(`Shot ${shot.shot_id}: in_ms (${inMs}) != prior out_ms (${cursor})`);
    }
    if (outMs <= inMs) {
      throw new Error(`Shot ${shot.shot_id}: out_ms (${outMs}) must be > in_ms (${inMs})`);
    }
    cursor = outMs;

    const source = inferVisualSource(shot);
    const asset = shot.video_or_image_source_path || undefined;
    const drawn = source === "code" && shot.animations?.length > 0;
    if (source !== "placeholder" && !drawn && !asset && !shot.visual_brief) {
      throw new Error(`Shot ${shot.shot_id}: missing video_or_image_source_path`);
    }
    if (asset && !existsSync(resolve(baseDir, asset))) {
      throw new Error(`Shot ${shot.shot_id}: asset not found on disk: ${asset}`);
    }

    const secMatch = validSections.find((s) => inMs >= s.in_ms && inMs < s.out_ms);
    const shotMeta = {
      ...(source === "image" ? { motion: shot.motion || "push" } : {}),
      ...(shot.move ? { move: shot.move } : {}),
    };
    const visual =
      source === "placeholder"
        ? { source: "placeholder" }
        : {
            source,
            ...(drawn ? { component: "AnimationStage" } : {}),
            ...(asset ? { asset } : {}),
            ...(shot.visual_brief ? { visual_brief: shot.visual_brief } : {}),
            ...(shot.ref_lock != null ? { ref_lock: !!shot.ref_lock } : {}),
            ...(shot.last_frame ? { last_frame: shot.last_frame } : {}),
            ...(Array.isArray(shot.ref_images) && shot.ref_images.length ? { ref_images: shot.ref_images } : {}),
            ...(Array.isArray(shot.ref_audio) && shot.ref_audio.length ? { ref_audio: shot.ref_audio } : {}),
            ...(Array.isArray(shot.ref_videos) && shot.ref_videos.length ? { ref_videos: shot.ref_videos } : {}),
            ...(Array.isArray(shot.ref_packs) && shot.ref_packs.length ? { ref_packs: shot.ref_packs } : {}),
            ...(shot.auto_outfit != null ? { auto_outfit: !!shot.auto_outfit } : {}),
            ...(shot.allow_raw_prompt != null ? { allow_raw_prompt: !!shot.allow_raw_prompt } : {}),
            ...(Object.keys(shotMeta).length ? { shot: shotMeta } : {}),
          };

    return {
      id: shot.shot_id,
      ...(shot.title ? { title: shot.title } : {}),
      in_ms: inMs,
      out_ms: outMs,
      duration_ms: outMs - inMs,
      ...(shot.section_id || secMatch ? { section_id: shot.section_id || secMatch.section_id || secMatch.id } : {}),
      ...(shot.camera_side ? { camera_side: shot.camera_side } : {}),
      ...(shot.eye_state ? { eye_state: shot.eye_state } : {}),
      ...(shot.requires_lipsync != null ? { requires_lipsync: !!shot.requires_lipsync } : {}),
      ...(shot.lyrics_line ? { lyrics_line: shot.lyrics_line } : {}),
      ...(Array.isArray(shot.continuity_refs) && shot.continuity_refs.length ? { continuity_refs: shot.continuity_refs } : {}),
      ...(shot.tech_test_placeholder ? { tech_test_placeholder: true } : {}),
      ...(shot.placeholder_label ? { placeholder_label: shot.placeholder_label } : {}),
      ...(shot.keep_clip_audio ? { keep_clip_audio: true } : {}),
      tts_script: "",
      captions: "none",
      visual,
      ...(shot.animations?.length ? { animations: shot.animations } : {}),
      ...(shot.transition_in ? { transition_in: shot.transition_in } : {}),
    };
  });

  if (cursor !== audioDurationMs) {
    throw new Error(`EDL ends at ${cursor} ms, but audio_master_duration_ms is ${audioDurationMs} ms`);
  }

  const manifest = {
    version: "1",
    mode: "music",
    title: edl.title || "music-video",
    format,
    fps,
    audio_master_path: edl.audio_master_path,
    audio_master_duration_ms: audioDurationMs,
    music: edl.audio_master_path,
    ...(edl.vocal_stem_path ? { vocal_stem_path: edl.vocal_stem_path } : {}),
    ...(edl.sections_path ? { sections_path: edl.sections_path } : {}),
    ...(Array.isArray(edl.ref_packs) && edl.ref_packs.length ? { ref_packs: edl.ref_packs } : {}),
    brand: {
      palette: edl.palette || ["#060b12", "#38bdf8", "#f59e0b"],
      music_volume: 1.0,
      music_duck_volume: 1.0,
    },
    rules: {
      through_line: false,
      graphic_per_sentence: false,
      min_shot_ms: 400,
    },
    ...(beats
      ? {
          grid: {
            snapped: spine.snapped,
            reason: spine.snapped
              ? `song-spine cuts aligned to beat grid (${spine.snappedCount} cut(s) adjusted)`
              : "music-first EDL uses explicit shot boundaries",
            bpm: beats.bpm ?? null,
            confidence: beats.confidence ?? 0,
            beats_ms: beats.beats_ms ?? [],
            downbeats_ms: beats.downbeats_ms ?? [],
          },
        }
      : {}),
    scenes,
  };
  return manifest;
}

export const buildSongSpine = buildMusicManifest;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k, d = null) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const edlArg = args.find((x, i) => !x.startsWith("--") && !(args[i - 1] ?? "").startsWith("--"));
  if (!edlArg) {
    process.stderr.write("usage: node scripts/music-manifest.mjs <edl.json> [--out manifest.json] [--beats beats.json] [--sections sections.json]\n");
    process.exit(2);
  }
  const edlPath = resolve(edlArg);
  const baseDir = dirname(edlPath);
  const edl = JSON.parse(readFileSync(edlPath, "utf8"));
  const audioPath = resolve(baseDir, edl.audio_master_path);
  const audioDurationMs = probeAudioDurationMs(audioPath);

  const beatsArg = opt("--beats", edl.beats_path ? join(baseDir, edl.beats_path) : null);
  const beats = beatsArg && existsSync(resolve(beatsArg))
    ? JSON.parse(readFileSync(resolve(beatsArg), "utf8"))
    : beatMap(audioPath);

  const sectionsArg = opt("--sections", edl.sections_path ? join(baseDir, edl.sections_path) : null);
  const sections = sectionsArg && existsSync(resolve(sectionsArg))
    ? JSON.parse(readFileSync(resolve(sectionsArg), "utf8"))
    : [];

  const snapToBeats = args.includes("--snap-beats");
  const manifest = buildMusicManifest({ edl, audioDurationMs, beats, sections, baseDir, snapToBeats });
  const outPath = resolve(opt("--out", join(baseDir, "manifest.json")));
  writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n");
  process.stdout.write(`wrote ${outPath} (${manifest.scenes.length} shots, ${audioDurationMs} ms, ${beats?.bpm ?? "no"} BPM)\n`);
}
