// Build clip adapter request payloads from manifest scene definitions.
// Supports both frame-lock mode (ref_frame + optional last_frame) and reference mode
// (ref_images[], ref_audio[], ref_videos[], ref_packs[]), preventing invalid mode mixing.
import { resolve } from "node:path";

function resolveMediaList(items, projDir) {
  if (!Array.isArray(items) || !items.length) return [];
  return items.filter(Boolean).map((p) => resolve(projDir, p));
}

export function isReferenceModeClip(scene, manifest = {}) {
  const v = scene?.visual ?? {};
  return Boolean(
    v.ref_images?.length ||
      v.ref_audio?.length ||
      v.ref_videos?.length ||
      v.ref_packs?.length ||
      manifest?.ref_packs?.length,
  );
}

export function shouldGenerateRefLock(scene, manifest = {}, resolvedRefFrame = null) {
  if (resolvedRefFrame) return false;
  if (isReferenceModeClip(scene, manifest)) return false;
  return Boolean(scene?.visual?.ref_lock ?? manifest?.brand?.ref_lock ?? true);
}

/**
 * Construct the JSON request sent on stdin to a clip adapter (e.g. minimax, omni, kling).
 */
export function buildProducerClipRequest({
  scene,
  manifest = {},
  projDir = ".",
  refFrame = null,
  clipBrief,
  aspect = "16:9",
  durationS = 6,
  outPath,
}) {
  const v = scene?.visual ?? {};
  const refImages = resolveMediaList(v.ref_images, projDir);
  const refAudio = resolveMediaList(v.ref_audio, projDir);
  const refVideos = resolveMediaList(v.ref_videos, projDir);
  const combinedRefPacks = [
    ...(Array.isArray(manifest?.ref_packs) ? manifest.ref_packs : []),
    ...(Array.isArray(v.ref_packs) ? v.ref_packs : []),
  ];
  const hasRefMode = Boolean(
    refImages.length || refAudio.length || refVideos.length || combinedRefPacks.length,
  );
  const lastFrame = v.last_frame ? resolve(projDir, v.last_frame) : null;

  if (hasRefMode && lastFrame) {
    throw new Error(
      `Scene ${scene?.id || "?"}: cannot combine visual.last_frame with reference mode (ref_images/ref_audio/ref_videos/ref_packs)`,
    );
  }

  const req = {
    brief: clipBrief,
    aspect,
    duration_s: durationS,
    out_path: outPath,
  };

  if (hasRefMode) {
    if (refImages.length) req.ref_images = refImages;
    if (refAudio.length) req.ref_audio = refAudio;
    if (refVideos.length) req.ref_videos = refVideos;
    if (combinedRefPacks.length) {
      req.ref_packs = combinedRefPacks;
      req.base_dir = resolve(projDir);
    }
    if (v.auto_outfit !== undefined) req.auto_outfit = Boolean(v.auto_outfit);
    if (v.allow_raw_prompt !== undefined) req.allow_raw_prompt = Boolean(v.allow_raw_prompt);
  } else {
    if (refFrame) req.ref_frame = resolve(projDir, refFrame);
    if (lastFrame) req.last_frame = lastFrame;
  }

  return req;
}
