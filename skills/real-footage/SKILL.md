---
name: real-footage
description: Turn a few phone clips and a voice memo into a short, funny, polished edit — real footage as the spine, word-timed motion graphics drawn in HTML on a transparent layer, bespoke SFX, and an optional generative insert (a surreal payoff shot) grounded on a real photo. Use when the user has their own rushes (a moment from a trip, a hotel, a product, an event) and wants a social-ready cut, not a generated film.
metadata:
  author: Emmanuel Prouvèze
  version: 0.1.0
---

# Real footage → comedy short

Worked example this skill comes from: a hotel housekeeper runs a full dishwasher cycle for
two forks and two knives. Five iPhone clips, one voice memo, a few photos of the room. Two
cuts came out of it in an afternoon:

- **"4-Star Efficiency"** (29 s, 9:16): the real clips, dressed as a mission-control
  telemetry readout, a fake heavenly reveal, a record scratch, a forensic audit of the
  cutlery, a verdict stamp. About $0.09 of API spend (SFX + transcription).
- **"Capybara Spa"** (22 s, 16:9): the same setup, then the dishwasher opens on onsen steam
  and a capybara in a hotel bathrobe steps out and stares at the camera. One generated shot
  grounded on a real photo of the room. About $2.65.

The pipeline is the same for both. The generative insert is optional.

## 1. Inventory before anything else

Put the material in one project folder: `rushes/` (video), `audio/` (voice memos),
`refs/` (stills of the location from several angles). Then write a short **brief** listing
every file: duration, orientation, what is seen, what is heard, which part is usable
("roar of the machine usable, French speech is not"). The brief is the source of truth for
the edit the way `manifest.json` is for a narrated explainer.

## 2. Audio first: real words, real timestamps

- Transcribe every clip with speech and the voice memo **with word-level timestamps**
  (ElevenLabs Scribe, Whisper, or any STT that returns words). Under a cent for a minute.
- The edit is cut to those timestamps: the stamp lands on the syllable of the punchline,
  the choir starts on the latch click, captions highlight the spoken word.
- **Bespoke SFX** sell the joke more than any visual. Generate them per beat (ElevenLabs
  sound effects): a tension riser, a heavenly choir, a record scratch, a metallic *ting*, a
  stamp thud. Five sounds, 9 s total, about $0.08.
- If one spoken line is unusable, re-voice just that line with a voice clone, EQ it toward
  the room (gentle low-mid warmth, rolled-off highs, a little early reflection) and lay it
  over room tone cut from a real clip. The seam disappears.

## 3. Beat sheet: one row per shot

Before rendering, write a table: beat, timecode, source clip **with in/out seconds**, audio
and SFX, overlay. A three-beat comedy shape works for almost any "absurd real moment":

1. **Build it up** — treat the mundane thing as a serious operation (telemetry: gallons,
   temperature, "LOAD: CLASSIFIED").
2. **False reveal** — slow motion, golden glow, choir.
3. **Snap** — record scratch, hard silence, the deadpan line ("Is that it?"), then a
   mock-precise audit ("CAPACITY USED: 2.6%") and a verdict card.

## 4. Real clips: make them editable

```bash
# iPhone HDR (HLG / bt2020) -> Rec.709 SDR, no zscale needed
-vf "colorspace=all=bt709:iall=bt2020:itrc=bt709:fast=0,eq=contrast=1.07:saturation=1.14:brightness=0.01"
```

- Downscale to the delivery size (1080×1920 or 1920×1080) at a fixed fps.
- Phone clips are **variable frame rate**. Join with `filter_complex concat` and
  `-fps_mode cfr`, never stream-copy concat: copy drifts audio by a few frames and can leave a
  one-frame stray shot at a join.

## 5. Motion graphics: an HTML page rendered to transparent frames

All on-screen text, HUDs, callout pins and stamps live in **one HTML page** the size of the
video, driven by a time variable (GSAP or plain CSS/JS). Playwright steps it frame by frame and
screenshots with `omitBackground: true`, giving a transparent PNG sequence; ffmpeg composites
it with `overlay`.

- Deterministic: frame N is always identical, so a fix is a re-render, not a re-edit.
- Pins can lock to exact pixels of the real footage (the control-panel button, the fork).
- Draw icons and stars as **SVG**, not Unicode glyphs: headless Chromium's fallback fonts
  render `★` as a box.
- Render frames in parallel workers; it is the slow step.

## 6. Optional: one generative payoff shot

For a surreal turn (the capybara), generate **one** shot and cut it between real ones.

- **Ground it on a real photo of the location** as `first_frame` (MiniMax H3 via
  `providers/clip/minimax.mjs`). The room stays the room; only the impossible thing is added.
- Use `reference_image` instead when you want a full restyle (2D anime, stop-motion
  miniature): it keeps the layout and changes the medium.
- Do **not** feed a 3D pre-vis render as `reference_video` to restyle it: it is billed for
  input + output seconds and keeps the CG look.
- Downscale phone photos first (48 MP is over the 5760 px side limit; 1920×1080 is plenty).
- Try styles cheap, then commit: three 6 s takes on the Lite model (~$0.24 each) side by side,
  then one 10 s take of the winner on the full model (~$0.80).
- Ask the model for native audio (latch click, steam hiss, a soft chime): it often beats
  stock SFX for that shot.
- Prompt shape that worked: camera move · the trigger (door opens by itself) · the
  atmosphere (golden onsen light, billowing steam) · the subject with precise wardrobe
  · its action ending in a **deadpan stare into the lens** · "keep the cabinets, counter and
  props exactly as in the photo" · lens/light · audio.

A 3D rebuild of the room (Blender, scripted from the reference photos) is possible as
pre-vis for camera moves, but the photo-grounded take is what ended up in the cut.

## 7. Text needs time to be read

Every text block holds on screen **at least `max(2.5 s, words / 3 + 1 s)` after its entry
animation settles**; multi-line end cards and stat banners hold **3.5–4 s**. A punchline the
viewer cannot finish reading is not funny. This is the most common note on a first cut.

## 8. Check before showing anyone

- `python3 scripts/stray_frame_check.py film.mp4` — no 1–2 frame shots at joins.
- Duration equals the beat sheet (± half a second).
- Loudness around −14 LUFS integrated, true peak under −1 dBTP (`ebur128`).
- `scripts/contact-sheet.sh film.mp4` and **look at every frame**: clipped text, overlapping
  captions, missing glyphs, safe zones (X and Facebook crop the sides of 9:16).
- Listen to the full mix once, end to end.

## Cost reference

| Item | Typical spend |
|---|---|
| Word-level transcription, ~40 s of audio | < $0.01 |
| 5 bespoke SFX | ~$0.08 |
| One re-voiced line (voice clone) | ~$0.01 |
| 3 style tests (6 s, Lite) | ~$0.72 |
| One 10 s generated hero shot | ~$0.80 |

Plus the Claude subscription. Everything else (ffmpeg, Playwright, HTML) is free.
