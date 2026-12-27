---
name: video
description: Orchestrate AI video production end-to-end with video-factory (/video and /music-video) — human-gated manifest, TTS/audio spine, 46 camera movement prompts, reference-frame lock, Remotion/HyperFrames composition, and QA gates.
allowed-tools: Bash, Read, Write, Edit, Task
metadata:
  author: Emmanuel Prouvèze
---

# Video Factory (`/video` & `/music-video`)

Portable skill entry point for **Video Factory** — the declarative, human-gated AI video and music-video production pipeline.

Whether invoked in Claude Code (`/video-factory:video`, `/video-factory:music-video`), Antigravity (`/video`), or Codex, the core doctrine is identical:

> **All creative & cheap work and a human approval gate come BEFORE any expensive generation call.** If an output is wrong, fix `manifest.json` (or `edl.json`), not the code.

---

## 1. Core Pipeline Entry Points

| Workflow | Command Spec | Temporal Spine | Primary Use |
|---|---|---|---|
| **Explainer / Launch / Event Recap / Narrative** | [`commands/video.md`](../../commands/video.md) | **TTS-first** (`mode: "narration"`): real measured audio duration drives scene timing | Product films, explainers, keynote recaps, social cuts (`16:9`, `9:16`, `1:1`) |
| **Quick 60–75s Explainer (Zero-Key)** | `templates/quick-explainer/` + `compositor_style` | **TTS-first** (`kokoro` local or paid TTS) | Topic, URL, or codebase turned into a 60–75s HyperFrames `motion` / `illustrated` / `3d` explainer |
| **Real clips + voice memo → short** | [`skills/real-footage/SKILL.md`](../real-footage/SKILL.md) | The recorded voice | Your own phone footage as a short, funny edit |
| **One talking-head recording → short** | [`skills/talking-head-short/SKILL.md`](../talking-head-short/SKILL.md) | The recording's waveform | `9:16` and `16:9` social cuts |
| **Making-of a finished film** | [`skills/making-of/SKILL.md`](../making-of/SKILL.md) | Captions or a short narration | 2–4 minutes built from the project's own leftovers |
| **Song-Led Music Video** | [`commands/music-video.md`](../../commands/music-video.md) | **Master-audio-first** (`mode: "music"`): shots tile `[0, audio_master_duration_ms]` on the beat map | Full music videos with lyrics, auditions, stems, animatic, i2v takes, and lip-sync QC |

Companion skills in this plugin:
- [`skills/manifest/SKILL.md`](../manifest/SKILL.md) — `manifest.json` lifecycle, schema (`skills/manifest/schema/manifest.schema.json`), approval hash, and ear-vs-eye phonetic decoupling (`tts_phonetic`).
- [`skills/quality-rules/SKILL.md`](../quality-rules/SKILL.md) — The 17 encodable rules that separate incredible video from AI slop (hook, pacing, semantic b-roll, sound design, captions, LUT/palette lock, shot variety, script tells, real events, one graphic per sentence, through-line device, beat grid, look lock, reading time, frame 0 as thumbnail).
- [`skills/camera-movements/SKILL.md`](../camera-movements/SKILL.md) — 46-move AI cinematography library (`moves.json`) + 5-slot camera prompt grammar (`Camera / Movement / Speed / Framing / End`) + first-frame reference lock assembly.
- [`skills/animation-moves/SKILL.md`](../animation-moves/SKILL.md) — 39 named animations for everything we draw (`animations.json`): entrances, exits, text, emphasis, comparison, data, screens and code, transitions, and moves on a still. Each has its meaning, timing, reading hold and a recipe for Remotion, HTML or Python.
- [`skills/identity-sheet/SKILL.md`](../identity-sheet/SKILL.md) — 20-shot character sheet from one photo, and how to check every still against it before any clip.
- [`skills/real-footage/SKILL.md`](../real-footage/SKILL.md) — Your own phone clips + a voice memo → a short comedy edit: word-timed HTML overlays on a transparent layer, bespoke SFX, optional photo-grounded generative payoff shot.
- [`skills/talking-head-short/SKILL.md`](../talking-head-short/SKILL.md) — One raw talking-head recording → a short, cut in the silences of its waveform.
- [`skills/making-of/SKILL.md`](../making-of/SKILL.md) — A finished project's superseded stills, rejected takes and rough cuts → a making-of that tells the story of one recurring problem. Generates nothing new.
- [`skills/youtube-publish/SKILL.md`](../youtube-publish/SKILL.md) — A finished film → YouTube through the API: title, description, thumbnail, captions, private first, then unlisted or public when the owner says so.
- [`skills/remotion-compose/SKILL.md`](../remotion-compose/SKILL.md) — Remotion & HyperFrames composition and rendering.

---

## 2. Storyboard Restraint & Cinematic Impact (46 Camera Movements)

During **storyboard and cut-list creation** (Phase A of `/video`, Phase 3 of `/music-video`, and inside `agents/director.md`), evaluate the 46 camera movements in `skills/camera-movements` for **any and all shots**, choosing movements for deliberate cinematic impact:

1. **Consider camera movement on every shot — but never overdo it.** Camera motion must be motivated by the story beat, vocal phrasing, or reveal. If every shot swoops or zooms, the viewer becomes fatigued and no move lands.
2. **Anchor the cut with stillness and subtle parallax.** Use `static-shot` (`01`), `slider-right`/`slider-left` (`12`/`12B`), or gentle `slow-zoom-in` (`05`) on grounded dialogue and verse setups so the performance or explaining graphic holds center stage.
3. **Deploy signature moves where they deliver maximum emotional payoff:**
   - **Earned intimacy or dread:** `dolly-in` (`08`) (true 3D parallax approaching the subject) or `slow-zoom-in` (`05`) (optical compression).
   - **Abandonment, isolation, or chapter close:** `dolly-out` (`09`), `crane-up` (`25`), or `drone-pull-back` (`26B`).
   - **Shock, realization, or hard beat drop:** `crash-zoom-in` (`07A`), `crash-zoom-out` (`07B`), or `whip-pan-right`/`left` (`03`/`03B`).
   - **Journey & momentum:** `tracking-shot` (`16`), `follow-shot` (`17`), `reverse-tracking` (`18`), `side-tracking` (`19`), `low-tracking` (`20`), `vehicle-tracking` (`21`), or `chase-shot` (`22`).
   - **Spatial depth & discovery:** `push-past` (`13`), `truck-right`/`left` (`10`/`10B`), `pedestal-up`/`down` (`11A`/`11B`), `arc-right`/`left` (`14`/`14B`), or `orbit-clockwise`/`counterclockwise` (`15`/`15B`).
   - **Raw human tension or vertigo:** `handheld-shot` (`23`) or `snorricam` (`24`).
   - **Surreal or scale transitions:** `fpv` (`S1`), `tilt-shift` (`S2`), `infinite-zoom` (`S3`), `earth-zoom-out` (`S4`), `time-lapse` (`S5`), or `pass-through` (`S6`).
4. **Separate start-still composition from clip camera motion.** When using reference-frame lock (`ref_lock: true` or Phase 5 start stills), keep the image generation prompt static and clean; apply the 5-slot camera prompt (`visual.shot.move` / `node scripts/camera-move.mjs build`) only to the video clip generation call.

---

## 2.1 Drawn and Animated Scenes (39 Animation Moves)

Camera movements are for shots that a video model makes. Everything that **we draw** (text, numbers, charts, diagrams, interfaces, code, a before and after, the join between two scenes, a flat picture that needs life) takes its motion from [`skills/animation-moves`](../animation-moves/SKILL.md). Ask the same question at storyboard time for each scene:

| The scene is | Choose from | Field |
|---|---|---|
| A generated clip with a camera in it | `skills/camera-movements` | `visual.shot.move` |
| Drawn in code, or a drawing over a photo or clip | `skills/animation-moves` | `scene.animations[]` |
| A still that must hold the screen | `skills/animation-moves`, "Camera on a Still" | `visual.shot.motion`, `parallax-2.5d`, or `zoom-to-detail` |
| A change of chapter | `skills/animation-moves`, "Transitions" | `scene.transition_in` |

1. **Write what the motion must say, then pick the move that says it.** `before-after-wipe` for "same thing, changed", `arrow-point` for "this one", `step-chain` for "one leads to the next". No sentence, no animation.
2. **Tie it to the spoken word** (`anchor`, `item_anchors`). One lead per moment, three animations in a scene at the most, and a plain cut as the default join.
3. **Leave time to read:** at least 2.5 s after the text is at rest. Frame 0 is already finished.
4. **Grey boxes first, Blender only for depth or physics.** Before the real pictures, render the film with plain boxes in the final tool and watch it in motion with its sound: `node scripts/render-manifest.mjs <project-dir> --grey-box`. Judge rhythm, order and reading time, then put the pictures into the same code. (Whole film: Remotion compositor only. HyperFrames: one move at a time, `node scripts/animation-move.mjs build --move <slug> --target html --grey-box --out move.html`.) Do not prototype flat 2D motion in Blender; go there for depth, physics, hand-drawn characters, or a rough move that will guide an AI video tool (section 2 of the skill).
5. **Web motion skills are for websites and apps.** Skills such as `/animate`, `/choreograph` or `/animation-performance` answer to clicks, hover and scroll. Do not take their timings for a film.

---

## 2a. Character Films: Order of Work

For any film with recurring people or places, work in this order. Each step is cheaper than redoing the next one.

1. **Set:** when shots share a place, or something crosses rooms, build one 3D set and cut every still from it → [`docs/blockout-set-route.md`](../../docs/blockout-set-route.md).
2. **Stills:** attach the character sheets to every generation, then check **every** still against the sheets at full size, group shots first → [`skills/identity-sheet/SKILL.md`](../identity-sheet/SKILL.md).
3. **Rough cut** from the stills at the final length, and keep that length in every version → [`docs/rough-cut-tools.md`](../../docs/rough-cut-tools.md).
4. **Clips:** three hard ones first, locked camera in crowded rooms, trim before regenerating. Includes making clips by hand in a web app → [`docs/image-to-video-clips.md`](../../docs/image-to-video-clips.md).
5. **Review twice** (people, then objects) and say whether it was checked in still frames or watched at normal speed with sound.
6. **Deliver:** choose the size before upscaling, put the title on screen, make the thumbnail on purpose, build the caption file from the script (never automatic captions), upload private. A YouTube file cannot be replaced: a fix means a new link → [`docs/youtube-delivery.md`](../../docs/youtube-delivery.md).
7. **Keep every rejected take and superseded still.** Move them to an archive folder; they are the making-of.

---

## 2c. Four Guides to Read When They Apply

| When | Guide |
|---|---|
| **Every project, from day one**: what the video really costs, top-ups, plans and rentals included | [`docs/costs.md`](../../docs/costs.md) (`scripts/cost.mjs`) |
| A story is approved, or a large paid batch is next: models from other companies look for what we missed | [`docs/independent-review.md`](../../docs/independent-review.md) |
| Something is slow: a 3D render, or a video model run at home. Own gaming PC first, rented machine last | [`docs/gpu-options.md`](../../docs/gpu-options.md) |
| A person wants to edit, mix or grade by hand, or hand the film to an editor | [`docs/davinci-resolve.md`](../../docs/davinci-resolve.md) (`scripts/resolve_build.py`) |

---

## 2b. Quick Narrated Explainer (5-Question Scope Hardening) & Post-Gate Parallel Prep

1. **5-question scope-hardening gate (before authoring `manifest.json`):** For fast topic/URL/codebase explainers (`templates/quick-explainer/`), lock scope in 5 concise questions before spending tokens:
   - Audience (`general`, `eli5`, or `technical`)
   - Target runtime (`60–75s` default, 2-minute cap)
   - Visual style (`compositor_style`: `motion`, `illustrated`, `3d`, or live/generative clips)
   - Voice tier (`kokoro` zero-key local via `scripts/setup-local-voice.sh`, paid TTS, or `none`)
   - Single concrete example traced end-to-end (opening tension -> step-by-step trace -> payoff)
2. **Post-gate parallel asset prep:** After human approval is recorded (`scripts/approve.mjs`), independent per-scene asset prep tasks (`scripts/capture.mjs`, `scripts/media.mjs`, start stills, SFX) may fan out in parallel workers writing to the resumable project directory — never pre-gate, and never bypassing `budget.cap_usd`.

---

## 3. Quick-Reference CLI Commands

Run from the `video-factory` repository root (or point to a project directory):

```bash
# 1. Inspect or build camera movement prompts (46 moves across 7 categories)
node scripts/camera-move.mjs list
node scripts/camera-move.mjs list --category "Dolly/Track"
node scripts/camera-move.mjs get low-tracking
node scripts/camera-move.mjs build \
  --move dolly-in \
  --brief "A craftsman at a lit workbench inspecting a brass gear" \
  --ref-context "Locked medium start frame, warm tungsten key light" \
  --style "35mm anamorphic lens, shallow depth of field, fine film grain" \
  --no-text-guard

# 1b. Pick an animation for a drawn scene, and get the block for the manifest (39 moves)
node scripts/animation-move.mjs list --category "Comparison"
node scripts/animation-move.mjs get before-after-wipe
node scripts/animation-move.mjs build --move highlight-sweep --anchor "flavour" \
  --props '{"text": "Most of the flavour is made at night", "mark": "at night"}'
node scripts/animation-move.mjs build --move line-draw --target html --out line.html   # or remotion, python

# 1c. Grey-box pass (Remotion compositor): the whole film with plain boxes for pictures, to judge the rhythm in motion
node scripts/render-manifest.mjs <project-dir> --grey-box

# 2. Validate & audit a manifest before showing the storyboard to a human
node scripts/validate-manifest.mjs <project-dir>

# 3. Record human approval (ONLY after the human explicitly approves the storyboard)
node scripts/approve.mjs <project-dir> --by "<approver-name>"

# 4. Run production (TTS -> ref-frame lock -> clip with 5-slot camera move -> beat grid)
node scripts/produce.mjs <project-dir>

# 5. Music-video helpers (beat map, EDL -> manifest, take records, lip-sync, QC)
node scripts/beat-map.mjs <audio-master.wav> --out <project-dir>/timing/beats.json
node scripts/music-manifest.mjs <project-dir>/edl.json --out <project-dir>/manifest.json
node scripts/take-record.mjs list --dir <project-dir>/takes
node scripts/review-video.mjs <project-dir>/output/film.mp4 --manifest <project-dir>/manifest.json   # also the frame-0 gate: fails a flat/black first frame, writes <film>-review/frame0.png; Read it (frame 0 is the thumbnail, quality-rules 15)
node scripts/critique-video.mjs <project-dir>/output/film.mp4 --brief <project-dir>/brief.md --out <project-dir>/critique   # whole-video critic (agy/Gemini sees + hears); loop in commands/review.md

# 6. Zero-key explainer helpers (capture, Wikimedia/URL media, local voice, preview & browser review)
bash scripts/setup-local-voice.sh
node scripts/capture.mjs <url> <project-dir>/assets/page.png
node scripts/media.mjs image "wikimedia:<query>" <project-dir>/assets/photo.jpg
node scripts/render-manifest.mjs <project-dir> --preview --samples 1 --out <project-dir>/output/preview-contact.jpg
node scripts/review-server.mjs <project-dir> --video <project-dir>/output/film.mp4 --gate "Final Review"
node scripts/review-server.mjs --poll <project-dir>
node scripts/review-server.mjs --ack <project-dir> <batch_id>
```
