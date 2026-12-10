// Replace rendered video audio with the original master song track,
// discarding any video-model-generated audio stream (-map 0:v:0 -map 1:a:0).
// Uses bit-exact stream copy (-c copy) for MP4-native codecs (AAC/MP3/ALAC/FLAC/Opus)
// with MD5 packet verification, and falls back to 256k AAC transcode for PCM WAV masters.
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const MP4_COPY_CODECS = new Set(["aac", "mp3", "alac", "flac", "opus"]);

export function probeAudioCodec(audioPath) {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=codec_name",
      "-of",
      "default=nk=1:nw=1",
      resolve(audioPath),
    ],
    { encoding: "utf8" },
  ).trim();
  if (!out) {
    throw new Error(`muxOriginalAudio: no audio stream found in ${audioPath}`);
  }
  return out.toLowerCase();
}

export function probeDurationS(mediaPath) {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nk=1:nw=1",
      resolve(mediaPath),
    ],
    { encoding: "utf8" },
  ).trim();
  const sec = parseFloat(out);
  if (!Number.isFinite(sec) || sec <= 0) {
    throw new Error(`muxOriginalAudio: invalid duration for ${mediaPath}: "${out}"`);
  }
  return sec;
}

export function audioPacketMd5(mediaPath) {
  return execFileSync(
    "ffmpeg",
    ["-nostdin", "-v", "error", "-i", resolve(mediaPath), "-map", "0:a:0", "-c", "copy", "-f", "md5", "-"],
    { encoding: "utf8" },
  ).trim();
}

export function muxOriginalAudio({
  videoPath,
  audioPath,
  outPath,
  toleranceS = 0.5,
}) {
  const srcVideo = resolve(videoPath);
  const srcAudio = resolve(audioPath);
  const dst = resolve(outPath);

  if (!existsSync(srcVideo)) throw new Error(`muxOriginalAudio: video not found: ${videoPath}`);
  if (!existsSync(srcAudio)) throw new Error(`muxOriginalAudio: master audio not found: ${audioPath}`);

  mkdirSync(dirname(dst), { recursive: true });
  const inPlace = srcVideo === dst;
  const target = inPlace ? join(dirname(dst), `.mux-tmp-${process.pid}-${Date.now()}.mp4`) : dst;

  const codec = probeAudioCodec(srcAudio);
  const streamCopy = MP4_COPY_CODECS.has(codec);
  const mode = streamCopy ? "stream_copy" : "aac_transcode";

  const ffArgs = [
    "-nostdin",
    "-v",
    "error",
    "-y",
    "-i",
    srcVideo,
    "-i",
    srcAudio,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    ...(streamCopy ? ["-c", "copy"] : ["-c:v", "copy", "-c:a", "aac", "-b:a", "256k"]),
    "-movflags",
    "+faststart",
    target,
  ];

  try {
    execFileSync("ffmpeg", ffArgs, { stdio: "pipe" });

    let audioMd5Match = null;
    if (streamCopy) {
      const masterMd5 = audioPacketMd5(srcAudio);
      const outMd5 = audioPacketMd5(target);
      audioMd5Match = masterMd5 === outMd5;
      if (!audioMd5Match) {
        throw new Error(`muxOriginalAudio: audio packet MD5 mismatch (${masterMd5} vs ${outMd5})`);
      }
    }

    const masterDurS = probeDurationS(srcAudio);
    const outDurS = probeDurationS(target);
    const deltaS = Math.abs(outDurS - masterDurS);
    if (deltaS > toleranceS) {
      throw new Error(
        `muxOriginalAudio: duration mismatch: film ${outDurS.toFixed(3)}s vs master ${masterDurS.toFixed(3)}s (tolerance ${toleranceS}s)`,
      );
    }

    if (inPlace) {
      renameSync(target, dst);
    }

    return {
      out_path: dst,
      mode,
      source_codec: codec,
      audio_md5_match: audioMd5Match,
      master_duration_s: +masterDurS.toFixed(3),
      out_duration_s: +outDurS.toFixed(3),
      duration_delta_s: +deltaS.toFixed(3),
    };
  } catch (err) {
    if (inPlace && existsSync(target)) {
      try {
        rmSync(target, { force: true });
      } catch {}
    }
    throw err;
  }
}
