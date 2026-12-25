---
description: Scaffold a new video project from a template (manifest skeleton + Remotion project + working folders).
argument-hint: "<template> [project-name]   templates: explainer | quick-explainer | launch-30s | event-recap | music-video"
allowed-tools: Bash, Read, Write
---

# /video-factory:new

Scaffold a project directory the rest of the pipeline operates on.

## Steps
1. Resolve the template from `$ARGUMENTS` (default `explainer`). Valid: `explainer`,
   `quick-explainer`, `launch-30s`, `event-recap`, `music-video` (the folders in `templates/`). If unknown, list the options and stop.
   - `quick-explainer` is a 60-75 s narrated explainer on the HyperFrames compositor, zero-key.
   - `launch-30s` is a 30 s launch film for an existing website, in 16:9, 9:16 and 1:1. Its
     `project.json` note lists the two site captures to make first (`scripts/capture.mjs`). It cannot
     render until both files exist.
   - `music-video` is song-led: `mode: "music"` with placeholder shots on a placeholder master;
     next step is `/video-factory:music-video`, not `:video`.
   - `event-recap` recaps a REAL talk/session/launch — its manifest `$comment` carries the method
     (ground in the real transcript/deck/recording, verbatim gold quotes, real-voice apex lines via
     `scripts/extract-voice.mjs`, team-credit framing). See quality-rules §9.
2. Create `projects/<project-name>/` (default name = template + date). Inside:
   - `manifest.json` — copied from `templates/<template>/manifest.json` (a preset: format,
     hook type, brand block, scene scaffolding, default `provider_assignments`).
   - `project.json` — `{ "template": "<t>", "status": "draft", "scenes": {} }` (the
     reconciliation ledger: planned-vs-produced state per scene).
   - empty `assets/ audio/ clips/ output/`.
   - for `music-video`, also empty `song/ timing/ refs/ prompts/ takes/` (the layout
     `/video-factory:music-video` reads), and leave the template's `README.md` behind if the
     target repository does not accept documents.
   Prompts, takes, reports and names stay in the project's own private folder or repository; only generic
   tooling belongs in this one.
3. Tell the user the project path and the next step:
   - Fill in the brief, then `/video-factory:video` to author + produce, **or** hand-edit
     `manifest.json` and run `/video-factory:render` for the zero-key path.
4. Do NOT generate any assets here — `:new` only scaffolds. Generation is `:video`.
