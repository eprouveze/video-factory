---
description: Orchestrate a video end-to-end — author a reviewable manifest, get human approval BEFORE spending, then produce and compose. The main entry point.
argument-hint: "[project-dir]   (defaults to the most recent projects/* )"
allowed-tools: Bash, Read, Write, Edit, Task
---

# /video-factory:video

Drive the full pipeline. The order is deliberate: **all creative + cheap work and a human
gate come BEFORE any expensive generation call.**

## Pick the type first

| The user has or wants | Go to |
|---|---|
| A topic, product, URL or story to narrate | this command, template `explainer` or `quick-explainer` (60-75 s, zero-key) |
| A 30 s launch film for an existing website | this command, template `launch-30s` (16:9, 9:16 and 1:1) |
| A real talk, launch or event to recap | this command, template `event-recap` (quality-rules 9) |
| A song | `/video-factory:music-video` |
| Phone clips and a voice memo | `skills/real-footage/SKILL.md` |
| One raw recording of someone speaking | `skills/talking-head-short/SKILL.md` |
| A finished film and its leftovers (making-of, behind the scenes, bloopers) | `skills/making-of/SKILL.md` |
| A finished film to put on YouTube, or a video already there to change | `skills/youtube-publish/SKILL.md` |

If the film has recurring people or places, also follow "Character Films: Order of Work" in
`skills/video/SKILL.md`.

## Phase A — Creative (cheap, no paid APIs)
0. **Story films only:** if the story is not written yet, write it with the owner first: one question at a
   time, their words recorded, then a one-page treatment they approve. No script before that approval.
0a. **Costs from day one:** `node scripts/cost.mjs init --project <project>`, list every service used, and take the
   opening balances. Write down each top-up, rental and web-app session in the same turn (`docs/costs.md`).
0r. **Independent review of an approved story:** other models review the treatment before any script is written.
   How, and what to do with only one model: `docs/independent-review.md`.
0b. **Pitch films only** (a launch video proposed to a prospect): build the pitch pack before the plan,
   see `docs/pitch-pack.md`. `node scripts/pitch-pack.mjs <project>` makes two styleframes from a
   capture of the prospect's site and the pitch message. It uses the free `mock` adapter unless a
   person has approved a paid one. Carry `plan_seed` from the newest `pitch/runs/*/pitch-pack.json` into the manifest.
1. Invoke the **director** and **screenwriter** agents (Task tool) on the project brief.
   They produce the manifest: `intent`, `hook` (must work muted), per-scene `tts_script`
   (exact narration) and `visual_brief` (semantic art direction, never a keyword).
   Apply `skills/quality-rules`, `skills/camera-movements` and `skills/animation-moves` — hook in first 3s, motivated
   b-roll, pacing, shot variety, and deliberate camera movement selection (`visual.shot.move`
   from the 46-move library: consider camera movements for any and all shots during storyboard
   creation for cinematic impact, without overdoing motion), a named animation on its spoken word for
   every drawn scene (39 moves; `node scripts/animation-move.mjs build --move <slug>` prints the block and the
   field it goes in: `animations[]`, `transition_in`, `graphics[]` or `visual`; Remotion compositor, while a
   HyperFrames page takes `--target html`), plus a **`/deslop` pass** on all
   narration + on-screen text (strip AI-writing tells before the manifest is locked — §8).
2. Validate the manifest against `skills/manifest/schema/manifest.schema.json`, then run the
   audit: `node scripts/validate-manifest.mjs <project>`. Fix every error (hook, a graphic per
   sentence, the through-line, pacing, budget) before going on.
2b. **Grey-box pass, for a film with drawn motion:** `node scripts/render-manifest.mjs <project> --grey-box`
   renders it at half size with plain boxes for the pictures. Watch it in motion, fix rhythm, order and
   reading time, and show it with the storyboard. Free. After TTS (step 4) render it again: now the words
   are at their real times. (Remotion compositor only. For HyperFrames, preview one move at a time:
   `node scripts/animation-move.mjs build --move <slug> --target html --grey-box --out move.html`.) Blender only for depth, physics, hand-drawn characters or a guide for an AI
   clip (`skills/animation-moves`, section 2).

## Phase B — HUMAN GATE (the reversibility checkpoint)
3. Show the user the manifest as a readable storyboard (scene list: narration + visual brief
   + which provider each scene will use + a rough cost estimate from `providers.json` tiers),
   and optionally serve it locally for frame/timeline review (`node scripts/review-server.mjs <project>`).
   **Ask for approval. Make no paid call until they approve.** They can edit any scene first.
   When they say yes, record it: `node scripts/approve.mjs <project> --by "<their name>"`.
   The producer checks that approval against a hash of the plan and refuses to spend if the
   plan changed afterwards. Silence is never approval, and you never approve on their behalf.

## Phase C — Production (paid; resumable via project.json)
Run the **producer** agent. Per scene, in this order:
4. **TTS first** (the temporal spine): `tts` adapter → audio + `word_timings`. Measure with
   `ffprobe`; write real `duration_ms` back into the manifest. Gate: silence + speaking-rate.
   - **Real voice over TTS** — a scene may set `voiceover: <path>` to use a speaker's ACTUAL
     voice instead of TTS (e.g. apex quotes pulled from a recording). Get the clips with
     `scripts/extract-voice.mjs <project> '<quote>' …` (forced-aligns via `stt` word timestamps,
     emits a normalized clip + `word_timings`). The producer measures duration and recovers
     captions automatically. Blends cleanly with TTS narration on the connective lines.
   - **Stills get motion** — `image` scenes Ken-Burns by `visual.shot.motion` (push/pan/handheld);
     `visual.objectPosition` biases the crop so an off-centre subject survives the 9:16 cut,
     and `visual.fit:"contain"` shows poster/cover art whole on the brand field.
5. **Reference-frame lock** (if `visual.source` is `clip`): `image` adapter → a still that
   fixes composition/look (keep the still brief free of camera-motion words), passed as
   `ref_frame` to the clip step. (40%→80%+ first-try.) Check each still against the character
   sheets before its clip (`skills/identity-sheet/SKILL.md`).
   Before a large paid batch, get the picture review in `docs/independent-review.md`.
6. **Visual**: `clip` / `image` / `avatar` adapter per `visual.source`, seeded by the brief
   (+ `continuity_refs` from prior scenes). When `visual.shot.move` is set on a `clip` scene,
   `scripts/produce.mjs` resolves the 5-slot camera prompt (`Camera / Movement / Speed / Framing / End`
   from `skills/camera-movements`, or via `node scripts/camera-move.mjs build`) and prepends it
   with the first-frame preservation note. Clip prompts, known failures and the rescue order (trim
   before regenerating): `docs/image-to-video-clips.md`.
   `code` scenes need no adapter: the Remotion compositor draws `scene.animations[]` and `scene.transition_in`.
7. **Per-scene review** (editor agent / `:scene-review`): score the asset against
   `visual_brief`. Below `min_semantic_score` → regenerate, don't continue silently.
8. **Captions**: if `word_timings` empty, recover the times via `stt`; the words always come from the script.
   For any upload, build the caption file with `scripts/srt-from-script.mjs` (`docs/youtube-delivery.md`). **Music/SFX** per scene.
   Update `project.json` after each scene (resume-safe).

8b. **Grid**: once the music bed exists the producer measures its beats and holds each scene so
   its cut lands on one (`scripts/snap-grid.mjs`). If it reports the bed has no reliable pulse,
   ask for a bed with a clear kick and re-run.
   For a slot of fixed length set `target_duration_s`: the producer then holds the scenes to land
   on it, and exits with code 5 and the words to cut or add when the narration cannot fit.
8c. **Audit again**: `node scripts/validate-manifest.mjs <project>` now also checks the cuts
   against the beats and every generated still against the palette.

## Phase D — Compose
9a. **Sample-frame gate (measure, do not guess):** the model first restates the plan in one
   sentence (what is rendered, formats, expected length), then runs
   `node scripts/sample-frame-gate.mjs <project>` to render ONE full-quality frame and time it.
   Show the user the sample image, the measured time and the full-render estimate
   (`output/sample-frame.json`), plus the provider cost estimate from Phase B. Start the full
   render only after they say yes; an estimate above ~30 min or any paid regeneration needs that
   explicit go.
9. Run a fast pre-render preview contact sheet (`node scripts/render-manifest.mjs <project> --preview`)
   and inspect `<project>/output/preview-contact.jpg` before committing to the full encode.
10. `/video-factory:render` for each `format` → `output/`. Run `node scripts/review-video.mjs <mp4> --manifest <project>/manifest.json`
   (including upper-canvas motion liveliness check).
11. For interactive frame-pinned human review, start `node scripts/review-server.mjs <project> --gate "Final Review"`
    and poll/ack batches via `--poll <project>` / `--ack <project> <batch_id>` (automatically emits
    `review`, `quality`, and `approval`/`correction` telemetry events when `telemetry/rules.json` exists).
    When `review.backend` is `v2` in the manifest, use `scripts/review-v2.mjs` instead: `save` (gate label, summary, the owner's words, model), then `push` or `diff`; `comments --json` lists open comments, and the next `save` passes `--resolves <id>`. A `review.private` project pushes only with the owner's recorded approval (`push --owner-approved "<their words>"`); otherwise use the local `diff`. If the `v2` binary is missing, fall back to the review server.
    Report paths + the full cost (`node scripts/cost.mjs report --project <project>`), with what is still unknown.

Throughout: keep one page that says what is decided now (title, story, what is kept or cut, what is open)
and update it in the same turn as each decision. Read provider choices from `providers.json`; per-scene
overrides win, except that a text-like image brief always goes to `gpt-image` (`agents/screenwriter.md`). If a
required tier isn't configured, say so and offer the core fallback (e.g. `say` TTS,
code-animated visuals) rather than failing.

Telemetry: after the human gate and at the end, run `node scripts/telemetry.mjs run --project <project>`;
record an approval, rejection or correction with `node scripts/telemetry.mjs event add --project <project> --kind <kind> --note "<their words>"`,
and ask for one quality tap at the gate (`--kind quality --artifact <id> --score <1-5> --gate <label>`).
See `docs/telemetry.md`.
