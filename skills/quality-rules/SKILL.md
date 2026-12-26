---
name: quality-rules
description: The encodable rules that separate incredible video from AI slop — hook, pacing, motivated b-roll, sound design, captions, color, shot variety. Apply when authoring a manifest or reviewing a scene.
metadata:
  author: Emmanuel Prouvèze
---

# Incredible vs Slop — encodable rules

The components (TTS, clips, captions) are necessary but don't make video *good*. Quality
lives in these rules. Encode them in the manifest; enforce them in `:scene-review`.

## 1. Hook (0-3s)
50-60% of drop-off is in the first 3 seconds. The opening frame must work **muted** (60%+
watch silent). Never open on a logo. Five templates: bold claim · curiosity gap · micro-story
· visual shock · direct question. Text overlay lands the idea before the voiceover.

## 2. Pacing — map cuts to the emotional arc, not a timer
- First 30s: a visual change every 10-15s. Pattern interrupt at 25-35s.
- Body: longer holds (20-40s) when the message carries itself; cut on topic/tone shift.
- Long-form: calm explanation interleaved with 5-10 quick-cut "burst sequences" every 2-3 min.
- Music tempo: 60-80 BPM teaching/narrative; 100-120 BPM for energy/builds.
- Flat, breathless narration is a slop tell even when b-roll and captions are perfect.
- Pause at thought boundaries, not just sentence ends: use a period or ellipsis (`…`) after a
  landed idea; use a shorter, comma-level pause for connective clauses.
- Isolate a stat or punchline in its own short sentence, with a pause before and after.
  Connective lines can run without a break.
- Match voice-track breath rhythm to the cut rhythm; author it in `agents/screenwriter.md`.

## 3. B-roll motivation — SEMANTIC triggers, not time triggers
Cut to b-roll when narration names a concept with a concrete visual referent. Never on a
fixed N-second timer; never mid-sentence unless the b-roll IS the punchline. End a cutaway on
movement that flows into the next shot. Heavy transitions (wipes/morphs) only on scene changes
or reveals — never as filler. *(This is the field's #1 unsolved problem; the `visual_brief` +
Editor review is how we beat it.)*

A video made from an article must add a story, a visual change or real motion. If it only turns the bullets
and charts into text cards, do not make it.

## 4. Sound design — the biggest human/AI gap
Music ducking targets: **−20 to −25 dB** under voice; **−8 to −12 dB** in montage; drop to
**−25 dB or silence 0.5-1s before a reveal/hit**. SFX on hard cuts (soft whoosh for smooth,
impact for hard). Change the track per narrative chapter — don't loop one bed. Silence is a
tool: 0.5-1s before a key line forces attention.

**Audition voices by ear.** Have each candidate voice read the same two or three real lines, in files named
after the voice, and let the owner pick. An agent can measure length and loudness; it cannot judge a voice.
Then listen to every generated line and effect once before the mix, names and foreign words above all.
Compare seconds per character between lines: an outlier often means invented or repeated speech.

**Every sound stays on its own track.** Save one full-length file per layer, all with the same start: narrator, each
other voice, music (as mixed, and once at full level), effects, real recordings, sounds taken from generated clips.
Never keep only the finished mix. Check that the layers added together equal the mix.
- A generated clip comes with ONE soundtrack. Ask for "no music" and name the exact sounds wanted in every clip
  prompt that returns audio; music inside a clip cannot be muted later, only separated (`demucs`) or replaced.
- Listen to a clip's own sound when it arrives and note baked-in music in its take record.

## 5. Captions — the clearest slop tell when done wrong
Word-by-word highlight from **real STT timestamps** (not character estimates), showing the **script's own
words**: recognition misspells names. Uploads carry a caption file built from the script (`docs/youtube-delivery.md`). Bold/color the
spoken word, dim the rest. Mobile-first 36-42pt @1080p, high-contrast stroke/shadow. Break
lines at breath pauses, not character counts. ≤1 contextual emoji per 5-7 words.

**9:16 safe zone:** on a 1080x1920 frame keep all text inside x 120-960, y 260-1440. Phone interfaces
cover the rest (`VERTICAL_SAFE_ZONE` in `scripts/lib/reading-safezone.mjs`). Plan a picture for every
scene: a dark, mostly empty vertical frame can pass every mechanical check.

## 6. Color consistency
AI clips drift in temperature/gamma across prompts. Lock a brand **LUT** before scene-specific
correction. (Premium finishing tier: DaVinci pass for grade/HDR/broadcast.)

## 7. Shot variety & camera movement restraint (`skills/camera-movements`)
≥3 shot types per 60s (wide establishing + medium context + close emphasis). Vary camera
height (eye + one low/high). Mix static / push / handheld.

- **Consider the 46-move camera library (`skills/camera-movements`) on every shot during storyboard creation (`visual.shot.move`), without overdoing motion.** Camera movement is punctuation, not wallpaper: choose each move for its cinematic impact and emotional motivation.
- **Storyboard Restraint & Cinematic Impact:**
  - Keep grounded dialogue, verse setups, and data explanations still or subtly dimensional (`static-shot`, `slider-right`/`left`, `slow-zoom-in`). If every shot swoops or spins, no move lands.
  - Save high-kinetic moves (`crash-zoom-in`/`out`, `whip-pan-right`/`left`, `snorricam`, `orbit-clockwise`/`counterclockwise`, `crane-up`/`down`, `pass-through`, `earth-zoom-out`) for earned turns, chorus drops, shock reveals, or chapter endings.
  - Separate optical focal changes (`slow-zoom-in`, `fast-zoom-in`, `crash-zoom-in`) from physical 3D camera translation (`dolly-in`, `truck-right`, `push-past`, `tracking-shot`).
  - Keep start-still (`ref_frame`) image briefs free of camera motion; apply the 5-slot camera prompt (`Camera / Movement / Speed / Framing / End` via `node scripts/camera-move.mjs`) only to the video clip generation call.

## 7b. Drawn motion says one thing (`skills/animation-moves`)
Everything we draw takes a named move from the 39 in `skills/animation-moves` (`scene.animations[]`,
`scene.transition_in`), chosen by what it says to the viewer, not by how it looks.

- **One lead per moment.** Two things that move at once lose both. At most three animations in a scene.
- **On the word.** `anchor` starts it, `item_anchors` bring each later beat. No word, no animation.
- **Group items overlap and speed up.** Even gaps read as a machine. Exits are shorter and simpler than
  entrances, and the cut is the usual exit.
- **A plain cut is the default join.** One transition for the film, one more for its chapters at the most.
- **Grey boxes first, Blender only for depth or physics.** Render the film with plain boxes in the final
  tool (`node scripts/render-manifest.mjs <project> --grey-box`), watch it in motion, and fix rhythm, order
  and reading time before any real picture is made. (Remotion films; a HyperFrames page is previewed one move
  at a time with `animation-move.mjs build --target html --grey-box`.)
- **Overused for no reason:** everything fades up, a bounce on a sentence, a count-up on "3 reasons",
  highlight plus underline plus circle.

## 8. Script & on-screen text — strip the AI tells

The narration (`tts_script`), hook, and on-screen copy are where slop creeps back in even when
the visuals are clean. Run every line through **`/deslop`** (an AI-writing check)
before the manifest is locked. If `/deslop` isn't installed, apply this BLOCK-level subset:

- **AI-tell words** — delve, landscape, realm, leverage (verb), robust, utilize, elevate,
  foster, streamline, cutting-edge, game-changer, deep dive → plain English.
- **Em-dashes** (more than a couple per script) → commas, colons, or split the sentence.
- **Throat-clearing** ("Let's dive in", "In this video…") → open on the content.
- **Gift-wrapped endings** ("In summary", "The bottom line", "…on purpose, not by accident")
  → end on the insight, not a bow.
- **Tricolon / rule-of-threes** ("flat, generic, forgettable") → one sharp claim beats three weak ones.
- **Corrective antithesis / negation framing** ("It's not X, it's Y", "isn't just about…")
  → state the positive directly.

Spoken copy especially: write for the ear, not the textbook. (Full skill and the other
patterns: `/deslop`, MIT — github.com/eprouveze/claude-skills.)

## 9. Recaps of real events — ground truth beats invention

When the video recaps something that actually happened (a talk, launch, customer story), the
quality bar is *fidelity*, not just craft. The `event-recap` template encodes this.

- **Ground in source, don't guess.** Ingest the real **transcript, slide deck, recording, and
  photos** before authoring. Numbers, dates, names, and framework labels are quoted exactly —
  never paraphrased, never inferred from a photo when a transcript exists. (Reading the deck +
  transcript changed the Munich recap materially vs. the photo-only first pass.)
- **Verbatim gold quotes carry the payoff.** Pull the highest-impact lines *exactly* and put them
  on **code cards** — the generators garble text, so every real quote/number/date lives in a card,
  never in a generated frame.
- **Real voice on the apex lines.** If you have the recording, use the speaker's ACTUAL voice on
  the gold quotes (`scripts/extract-voice.mjs` → scene `voiceover:`). It blends with a TTS narrator
  on the connective lines and beats any clone for authenticity. Keep `tts_script` verbatim-equal so
  captions match.
- **Credit & ethos accuracy.** Reflect the speaker's own framing. If they credit the team, the
  recap credits the team — never assign individual credit they explicitly disown. Getting this
  wrong is worse than any visual flaw.
- **Real assets first.** Use the actual photos (cull underexposed shots, colour-correct, set
  `objectPosition` so an off-centre subject survives 9:16), headless Chrome page captures
  (`node scripts/capture.mjs <url> assets/<name>.png`), licensed Wikimedia/web pulls with
  automatic attribution (`node scripts/media.mjs image|clip ...`), and the real slides (`pdftoppm` →
  `assets/slides/`) before reaching for generation. Generative b-roll here is **abstract, textless,
  motivated** texture only — never a stand-in for what really happened.

## 10. One explaining graphic per sentence, on its word

Generated pictures are only the plate. Everything that carries meaning (words, numbers,
interface) is drawn in code on top, so it is exact and lands on time.

- **Every narrated sentence gets a graphic** (`scene.graphics[]`) that shows what the line
  means. A code card covers the sentence it opens on; every further sentence needs its own.
  The only exemption is `scene.stillness`, with the reason written down.
- **It enters ON the word that names it.** `anchor` is a word or phrase from the narration;
  the compositor reads its real timing. Not "about there": on the word.
- **Pick the form from the content.** number → `counter` / `bar` / `gauge` / `tally` ·
  claim or category → `stamp` / `tag` · place or thing → `label` (with its `source`) ·
  tech or speech → `terminal` / `chat` · correction → `strike` · process → `checklist` /
  `timeline`.
- **Vary it.** Never the same kind three times running, and at least six kinds across a
  video. Real numbers and real sources, never decoration.
- **A named animation counts.** A drawn scene can use `scene.animations[]` (`skills/animation-moves`) in
  place of a graphic: it covers the sentence it is anchored in, and each of its `item_anchors`.
- **Never ask a generator for text.** Briefs for `image` / `clip` stay textless.

## 11. The through-line device

One object the whole video carries, in the same corner of every frame, that changes state as
the story moves: a counter, a clock, a progress bar, a tag (`through_line`). It starts in the
first scene and every state moves it on. It is what makes separate scenes read as one piece.
Design it BEFORE the scenes: if you cannot name the device, the video has no spine yet.

## 12. Cuts sit on a grid, shots are as long as what they hold

- **Narration is the clock; the music bed is the grid.** `scripts/snap-grid.mjs` measures the
  bed's beats and holds each scene a moment after its last word so the cut lands on the next
  beat (a downbeat when one is near). Narration is never shortened. A bed with no clear pulse
  is reported as such and the cuts stay on word boundaries: ask for a bed with a kick.
- **No shot under one second** outside a declared run (`scene.run`). Length follows content:
  a simple image can be short, a new place or a line of text needs room, a payoff gets longer.
- **A still never repeats its move.** Two image scenes in a row use different `shot.motion`.
- **Build inside the shot instead of cutting.** More than four seconds with nothing new
  arriving is a flag: add a graphic on the next sentence, do not add a cut.

## 13. Lock the look

- `brand.style_suffix`: one sentence of lens, light, texture and colour words, appended
  verbatim to every generated brief. Written once, never varied per scene.
- `brand.look_ref`: one reference frame, used for colour and texture only.
- Every generated still is scored against `brand.palette` (`scripts/palette-score.mjs`). Under
  `brand.palette_min_score` it is **remade at the source**, never graded into line. Stills
  under 800 px or near-duplicates of another shot also fail.

## 14. Every line of text gets time to be read

Every on-screen text block (caption card, HUD line, stamp, intertitle, end card) holds for at
least **`max(2.5 s, words / 3 + 1 s)` after its entry animation settles**. Multi-line end cards
and stat banners hold **3.5-4 s**. Count from the moment the text stops moving, not from its
first frame. Show one callout at a time. Applies to every format (9:16, 16:9, 1:1). Too-short text is the most frequent note
on a first cut: viewers who cannot finish reading feel cheated, and a punchline they cannot read
does not land.

## 15. Frame 0 = thumbnail

Frame 0 is a finished poster: hook headline, brand or logo, and key visual, all fully visible.
No transition, fade-in, wipe, black or flat colour on frame 0, and no element still animating
in (the first scene gets no entry transition; the hook text and art are already at rest at
t=0). X, Facebook and most feeds show frame 0 as the thumbnail before play. If the platform
lets you upload a custom thumbnail, upload the poster frame. Gate: `scripts/review-video.mjs`
extracts frame 0 on every run, fails a flat colour (every channel's stddev <= 35) or a
near-black frame, and saves `frame0.png`; read that image yourself, since a check cannot tell
a good poster from a bad one.

## 16. The director check: what a person notices on the first watch

These are the defects people pointed at in a film that had passed every mechanical check. Look for each one
three times: on the start pictures BEFORE paying for clips, on each clip when it arrives, on the final film.

1. **Picture and words agree.** The thing said is shown while it is said. Every sentence ends. Anything odd on
   screen gets a reason. Reread each line for a second meaning (a play fight that sounds like a quarrel).
2. **Every sound has its action, at the same instant,** and every visible event that should make a sound has one.
   Flash, finger and shutter are one event.
3. **A sound must sound like the thing.** A clink that reads as a phone alert fails, whatever its file name.
4. **Names are said right, the same way every time.** Write how each is said in the facts file.
5. **Nothing pops in.** Compare first, middle and last frame of each shot: people, chairs, walls.
6. **A face stays the same face** through the whole shot and into the next. Large camera moves break it first.
   - **Targeted small/distant-faces rule (MiniMax H3):** when a wide or multi-person shot with small faces (~6-10% of frame height) requires live motion, do not render at `768P` or Highspeed/Turbo and do not upscale melted faces after the fact. Render ONLY those targeted problem shots with non-Turbo `MiniMax-H3` at `2K` (0.13 USD/s), then downscale frame-by-frame back to cut resolution with Lanczos:
     `ffmpeg -y -i clip_2k.mp4 -vf "scale=iw/2:ih/2:flags=lanczos" -c:v libx264 -crf 16 -pix_fmt yuv420p -c:a copy clip_720p_lanczos.mp4`
     Keep close-ups and shots whose faces already hold at `768P`.
7. **Adults are adult-sized.** Check heights between neighbours.
8. **Hands do the job:** fingers on the keys, spoon the right way round, sticks on the drum and not on a plate.
9. **One room, one plan.** Same sofa, table, doors and walls in every shot, also when seen through a door. Make
   all shots of a room from one approved picture; rendering a 3D plan and then repainting each view separately
   lets the furniture drift.
10. **People look at what they react to** and enter from the side they should come from.
11. **Objects join correctly:** set into, on top of, behind. Say which one in the prompt.
12. **A jump in time or place is readable** without the voice, and the film ends on a closing picture or card.

Run it: `node scripts/director-check.mjs <film> --script film.srt --facts facts.md`. It asks all of this about every
12 seconds of the film, looks at hands and faces at full size, then compares the shots of each place side by side. Its findings are leads: confirm each one
in the film. The facts file holds what only the maker knows: hair, age and height of each person, how names are said,
what stands where in each room, which oddities are intended. Check that file with the people who know, first.

**Still a human's call:** whether a voice is moving or strange, whether a line is too private or can hurt someone,
whether a person looks like themselves, what the ending should say. Ask those as separate questions.

## 17. Motion that reads

- **Frames add up.** The scenes' frames sum to the film's length: the music master when there is
  one, and `total_frames` when the video has a fixed length.
- **Key content rests 1.5 s** after its entrance settles (`rules.min_hold_ms`). Text also
  gets the reading time of section 14. Anchor late graphics on an earlier word, or give the scene more time.
- **Counters roll.** Numeric `from` and `to` that differ, and `roll_s` of 0.3 s or more.
- **Repeats stagger.** Two graphics of one kind enter on different words, and every item of a
  list has arrived before the graphic leaves.
- **Fonts are loaded before frame 0.** `brand.font` is a system font or one that
  `remotion/src/fonts.ts` loads. The audit does not see the picture: HyperFrames draws Inter
  whatever `brand.font` says, so check the font on a preview frame.
- **Nothing off canvas.** A declared `box` stays inside the frame of every `format`.

## The audit

`node scripts/validate-manifest.mjs <project>` runs all of the above as gates. Run it after
every edit; do not show a plan to a person until it passes.

## The divide (what the Editor scores against)
| Slop | Incredible |
|---|---|
| No arc | tension → build → resolution |
| Generic b-roll (cities, typing, handshakes) | specific motivated visual per claim |
| One flat energy | pacing matches the arc; silence used deliberately |
| Looping flat-volume music | ducked to spec, chapter-aware, SFX-augmented |
| Static bottom-thirds | word-level animated, mobile-first |
| Mismatched color across clips | brand LUT locked |
| Opens on a logo | first frame is the most interesting moment |
| Text card, then another text card | one explaining graphic per sentence, on its word |
| Scenes that could be shuffled | a through-line device that escalates |
| Cuts on a timer | cuts on the beat, shots as long as what they hold |
| Text gone before it is read | every text block held for its reading time |
| Frame 0 is a wipe, fade or flat colour (the thumbnail) | frame 0 is a finished poster |
