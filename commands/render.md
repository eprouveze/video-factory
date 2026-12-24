---
description: Compose the produced manifest into final MP4s via the Remotion compositor — one per format. Works zero-key for code-animated scenes.
argument-hint: "[project-dir] [format]   (default: all formats in the manifest)"
allowed-tools: Bash, Read
---

# /video-factory:render

Run the project's `compositor` adapter over its `manifest.json`. The manifest's `compositor` field
picks it: `remotion` is the default (`providers/providers.json`, `scripts/render-manifest.mjs`) and
`hyperframes` is the alternative. Graphics and the through-line render in Remotion, or in HyperFrames
with `compositor_style: "motion"` (`validate-manifest.mjs` warns when no style is set).

## Steps
1. Resolve the project dir and the format(s) (from `$ARGUMENTS`, else every entry in the
   manifest's `format`).
1b. **Pre-render preview (recommended):** before burning a full 30/60 fps encode, run a
   token-light sampled contact sheet to catch layout collisions, bad crops, or contrast bugs:
   ```bash
   node scripts/render-manifest.mjs <proj> --preview --samples 1 --out <proj>/output/preview-contact.jpg
   ```
   (Both `remotion` and `hyperframes` compositors support `preview: true`.)
1c. **Sample-frame gate:** unless `output/sample-frame.json` exists and is newer than the manifest,
   run `node scripts/sample-frame-gate.mjs <proj>` and report the measured time and estimate before the full render.
2. For each format, render with the manifest's compositor (default: Remotion):
   ```bash
   node scripts/render-manifest.mjs <proj> --format 16:9 --out <proj>/output/video-16x9.mp4
   ```
   or call the adapter directly:
   ```bash
   echo '{"manifest_path":"<proj>/manifest.json","format":"16:9","out_path":"<proj>/output/video-16x9.mp4"}' \
     | providers/compositor/remotion.mjs
   ```
   *(Only when the manifest sets `"compositor": "hyperframes"`, pipe into `providers/compositor/hyperframes.mjs` instead.)*

   The compositor times each scene from the **measured** `duration_ms` (falls back to
   `duration_estimate_s` for un-produced/zero-key scenes), layers audio + word-timed captions,
   and renders at the format's native resolution (16:9→1920×1080, 9:16→1080×1920, 1:1→1080×1080).
   For **4K**, add `"resolution":"4k"` (or `"scale":2`) -> 3840x2160 / 2160x3840. Text stays crisp;
   generated video clips are upscaled from their source resolution (with MiniMax H3, regenerate accepted 768P takes to `2K`, or set `clip.minimax_resolution:"2K"`; with Omni, set `clip.omni_resolution:"1080p"`).
   Omni clips support only 16:9 and 9:16; other requested aspects are generated at 16:9 and cropped by the compositor.
3. Report each output path and its duration. If a scene's asset is missing, render its
   code/title-card fallback and warn (don't abort the whole video).
