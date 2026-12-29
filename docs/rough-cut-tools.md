# Rough-cut and render checks

Small scripts that sit next to the freezedetect and blackdetect checks in
`commands/music-video.md` (Phase 11). All take paths as arguments.

## Habits that make rough cuts useful

- **Same total length for every version.** Fix the length with the first cut and take the time for a new
  shot from its neighbour. The same second can then be compared across versions, notes keep their
  timecodes, and the audio never moves. One film kept exactly 300.0 s from the first cut to the last.
- **Build the cut from a list, not by hand:** shot order, clean frame range per clip, speed. Most fixes are
  then one number. Join by frame number, not by seconds.
- **One switch for all review overlays** (shot numbers, timecode, draft labels), off for the final render.
- **Decide the delivery size before upscaling.** Ask where people will watch. On one film 26 stills had been
  upscaled to 4K before the owner chose 1080p; the clips were 720p anyway.
- **Say how a cut was reviewed.** Still frames find wrong faces, props and text. They miss jerky motion,
  bad joins and sound; those need someone watching at normal speed. Short transitions and end cards need
  their own dense strip, because evenly spaced frames skip them:
  `ffmpeg -ss <start> -t 2 -i film.mp4 -vf "fps=8,scale=320:-1,tile=4x4" -frames:v 1 strip.jpg`.

| Script | Purpose | Dependencies |
|---|---|---|
| `scripts/stray_frame_check.py` | Finds shots of 1 or 2 frames in a rendered film. Exit 1 if any. | ffmpeg, ffprobe |
| `scripts/roughcut_review.py` | 5-frame strip per clip, duration check, lip-sync figure for singing cuts. | ffmpeg; lipsync deps for `lip` cuts |
| `scripts/roughcut_align.py` | Chooses a start offset per silent clip so motion lines up with the music onsets. | numpy, scipy, opencv-python |

## stray_frame_check.py

```
python3 scripts/stray_frame_check.py film.mp4 [--max-frames 2] [--threshold 8] [--ratio 2]
```

Frames are decoded in passthrough mode, so lengths count source frames (also for variable frame
rate) and times come from source timestamps. Exit 0 clean, 1 stray shot found, 2 analysis failed.

A freeze or black check does not see a one-frame shot. Typical causes: an insert entered as
start + duration, landing one frame short of the next insert; a section spliced in by time instead of
by frame. Run it on every render after a splice, retime or insert change, before showing the film.

A slip counts only when both of its cuts differ more than `--ratio` times any frame change in the 4
frames before and after, so fast movement, fades and animated titles are not reported. Measured on six
finished films: the older rule (threshold 12, no ratio) reported 113 slips, of which 1 was real; this
one reports that 1. Of 396 slips planted in the same films it finds 372 (the older rule: 351). It misses
slips that look like their neighbours and slips inside fast movement; `--ratio 0` shows everything.

## roughcut_review.py and roughcut_align.py

Both read a project directory with:

- `manifest.json`: a list of `{cut, start, end, mode, dur, ref_audio?}` (seconds). `mode` is `lip`
  (singing, reference mode), `ref` (face, no vocal, reference mode), `first` (first frame) or `pair`
  (first and last frame).
- `selection.json` (align only): `{cut: {verdict, mode, take}}`.
- Clips at `--clip-pattern` (default `{cut}/{tag}.mp4` for review, `{cut}/{take}.mp4` for align).

```
python3 scripts/roughcut_review.py --dir $P/rough --tag t01 --face-model face_landmarker.task
python3 scripts/roughcut_align.py $P/audio/master.wav --dir $P/rough
```

`roughcut_review.py` appends one JSON line per clip to `review/<tag>.jsonl` as it goes, so a crash
keeps finished work (an incomplete last line is dropped on resume; a malformed line elsewhere stops
the run). A cut whose strip fails to build is not recorded, is retried on the next run, and makes the
script exit 1. A `lip` entry without `ref_audio` is reviewed but its lip-sync is recorded as not measured. `roughcut_align.py` keeps an offset only if it beats offset 0 by 0.05 in
correlation, never touches lip-synced clips, and writes `offset`, `align_corr`, `align_corr0` back
into `selection.json`. The lip-sync figure is the existing `scripts/lipsync-check.py`; the numbers are
reporting lines, not thresholds, and never replace watching the clip.

The per-cut table is already covered by `scripts/shot-table.mjs`, and shot planning is
project-specific, so neither is duplicated here.
