// Shot-to-shot continuity helpers: extract the final frame of a clip and resolve
// manifest `continuity_refs` so clip N's last frame automatically seeds clip N+1.
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

export function isVideoPath(p) {
  return VIDEO_EXTS.has(extname(String(p || "")).toLowerCase());
}

export function isImagePath(p) {
  return IMAGE_EXTS.has(extname(String(p || "")).toLowerCase());
}

/**
 * Extract the final video frame of `videoPath` to `outPngPath` via ffmpeg.
 */
export function extractLastFrame(videoPath, outPngPath) {
  const src = resolve(videoPath);
  if (!existsSync(src)) {
    throw new Error(`extractLastFrame: video not found: ${videoPath}`);
  }
  const out = resolve(outPngPath);
  mkdirSync(dirname(out), { recursive: true });
  execFileSync(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-y",
      "-sseof",
      "-0.1",
      "-i",
      src,
      "-update",
      "1",
      "-frames:v",
      "1",
      out,
    ],
    { stdio: "pipe" },
  );
  if (!existsSync(out)) {
    throw new Error(`extractLastFrame: ffmpeg did not produce ${out}`);
  }
  return out;
}

/**
 * Extract and record `_last_frame` on a scene after its clip is produced.
 * Returns the project-relative path (e.g. `frames/s1-last.png`), or null if scene has no video asset.
 */
export function recordClipLastFrame(
  scene,
  projDir,
  { extractFrame = extractLastFrame } = {},
) {
  const asset = scene?.visual?.asset;
  if (!asset || !isVideoPath(asset)) return null;
  const clipAbs = resolve(projDir, asset);
  const relOut = join("frames", `${scene.id}-last.png`);
  const outAbs = resolve(projDir, relOut);
  extractFrame(clipAbs, outAbs);
  scene.visual._last_frame = relOut;
  return relOut;
}

function findReferencedScene(ref, scenes, sceneIndex) {
  const trimmed = String(ref || "").trim();
  if (!trimmed) return null;
  if (trimmed === "prev" || trimmed === "prev:last_frame") {
    return sceneIndex > 0 ? scenes[sceneIndex - 1] : null;
  }
  const scenePrefix = trimmed.match(/^scene:(.+?)(?::last_frame)?$/);
  if (scenePrefix) {
    return scenes.find((s) => s.id === scenePrefix[1]) || null;
  }
  const lastFrameSuffix = trimmed.match(/^(.+?):last_frame$/);
  if (lastFrameSuffix) {
    return scenes.find((s) => s.id === lastFrameSuffix[1]) || null;
  }
  // Exact scene ID match (only when it has no path separator and no file extension)
  if (!trimmed.includes("/") && !trimmed.includes("\\") && !extname(trimmed)) {
    return scenes.find((s) => s.id === trimmed) || null;
  }
  return null;
}

/**
 * Resolve one `continuity_refs` entry into an absolute image path suitable for `ref_frame`.
 * Supports:
 *   - "prev" / "prev:last_frame" -> previous scene's `_last_frame` (extracted on demand if video)
 *   - "<sceneId>" / "scene:<sceneId>" / "<sceneId>:last_frame" -> referenced scene's last frame
 *   - "<path/to/clip.mp4>" -> extracts last frame to `frames/<stem>-last.png`
 *   - "<path/to/image.png>" -> resolves relative to `projDir`
 */
export function resolveContinuityRef(
  ref,
  { scenes = [], sceneIndex = 0, projDir = ".", extractFrame = extractLastFrame } = {},
) {
  if (!ref || typeof ref !== "string") {
    return { refFramePath: null, extracted: false, sourceSceneId: null };
  }

  const targetScene = findReferencedScene(ref, scenes, sceneIndex);
  if (targetScene) {
    if (targetScene.visual?._last_frame) {
      const abs = resolve(projDir, targetScene.visual._last_frame);
      if (existsSync(abs)) {
        return { refFramePath: abs, extracted: false, sourceSceneId: targetScene.id };
      }
    }
    const asset = targetScene.visual?.asset;
    if (!asset) {
      throw new Error(
        `continuity_ref "${ref}" points to scene "${targetScene.id}", which has no produced asset yet`,
      );
    }
    if (isVideoPath(asset)) {
      const relOut = recordClipLastFrame(targetScene, projDir, { extractFrame });
      return {
        refFramePath: resolve(projDir, relOut),
        extracted: true,
        sourceSceneId: targetScene.id,
      };
    }
    return {
      refFramePath: resolve(projDir, asset),
      extracted: false,
      sourceSceneId: targetScene.id,
    };
  }

  const absRef = resolve(projDir, ref);
  if (isVideoPath(absRef)) {
    const stem = basename(absRef, extname(absRef));
    const outAbs = resolve(projDir, "frames", `${stem}-last.png`);
    extractFrame(absRef, outAbs);
    return {
      refFramePath: outAbs,
      extracted: true,
      sourceSceneId: null,
      relPath: relative(resolve(projDir), outAbs),
    };
  }

  return {
    refFramePath: absRef,
    extracted: false,
    sourceSceneId: null,
  };
}
