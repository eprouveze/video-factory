---
name: making-of
description: Turn a finished video project's own leftovers (superseded stills, rejected takes, rough cuts, set renders, real prompts and code) into a 2-4 minute making-of. Use when a film is finished and someone asks for a making-of, behind-the-scenes, bloopers or "how it was made" video.
allowed-tools: Bash, Read, Write, Edit
---

# Making-of

A making-of is edited, not generated. Everything it shows already exists in the project: the drafts,
the mistakes, the tools. If you are about to generate a picture for it, stop and look for the real one.

## 1. Consent and privacy first

Ask the owner before collecting anything, and write the answers down. Defaults when they have not said:

- **No source photos** of real people, and no picture that sits next to one.
- **No personal prompts.** Show only prompts without names, ages, family or place details.
- **No costs, accounts, paths or keys** on screen. Read every code and terminal frame at full size.
- **Private upload.** Making it public is a separate decision (`docs/youtube-delivery.md`).
- **Neutral wording about people.** Bloopers laugh at the machine, never at how someone looks.
- **It spoils the film.** Say so in the description: "watch the film first".

## 2. Collect

Make a list of real files, each with its path and what it proves:

| Material | Where it usually is |
|---|---|
| Look tests and superseded stills | archive or `_superseded` folders |
| Character sheets | `identity/`, `refs/` |
| Every rough cut, first to final | `output/`, earlier version folders |
| Set renders and camera paths | the blockout set (`docs/blockout-set-route.md`) |
| Rejected takes with their reason | `node scripts/take-record.mjs list --dir <takes>` |
| Real prompts and code | `prompts/`, build scripts |

This only works if nothing was thrown away during production, so archive replaced files, never delete
them. Rough cuts of the **same total length** are worth most: the same second can be shown side by side.

## 3. Chapter order that works

| # | Chapter | What it shows |
|---|---|---|
| 1 | Hook | the best finished shot, 5-10 s, then the title |
| 2 | The idea | one or two sentences over early pictures |
| 3 | Look tests | the styles tried, the one chosen |
| 4 | Cast | character sheets next to the finished film |
| 5 | Rough cuts | the same second in each version, side by side |
| 6 | The set | plain set render and finished film, side by side, in sync |
| 7 | Picture to motion | start picture + prompt, then the clip |
| 8 | Bloopers | 6-8 rejected takes, numbered, 4-5 s each |
| 9 | The edit | faults fixed by changing one number (an in-point, a speed) |
| 10 | Who did what | people, tools, models |
| 11 | Sign-off | one last picture or joke |

Drop a chapter that has no real material. Two to four minutes is enough; the first one made this way
runs 3:56, with 37 s of bloopers.

## 4. Captions and voice

- **Short, one idea each,** held for their reading time (`skills/quality-rules/SKILL.md`, rule 14).
- **A caption is a claim.** Check every count, length and date against the files, not against memory.
  The first draft of that making-of gave the wrong number of clips, and some captions claimed more
  than anyone had checked.
- **Label both sides** of every before/after ("first version" / "final", "set" / "film").
- **Numbered bloopers** ("Blooper 3 of 8") with one dry line saying what to look for.
- **Narration is optional.** About ten short, dry sentences are enough, and none over the bloopers:
  music or a sound effect leaves room to laugh. Let the owner pick the voice by ear
  (`skills/quality-rules/SKILL.md`, rule 4).

## 5. How to build it

**Start with the normal route.** Titles, stills, clips and captions one after another are an ordinary
manifest: `/video-factory:new event-recap`, then `skills/manifest/SKILL.md`. The real-material rules of
that template (quality-rules 9) apply here too.

**Write a small scene script only when the layout needs it**: several videos in sync in one frame, a
grid of versions at the same second, a set render locked to the film, code typed next to its result.

The first making-of was built that way, **outside the manifest flow**: one Python script of about 280
lines plus a short mix script. It had no manifest, so no plan audit, no approval hash and no duration
check ran by themselves. If you go that way, run the checks in section 6 by hand.

What made the script easy to correct:

```text
timeline = [(scene_function, seconds), ...]     one function per chapter: (time, length) -> frame
info                 print each chapter's start and the total
sheet T1 T2 T3 ...   save the frames at those seconds as one picture (review this before rendering)
A B                  render frames A..B, so parts can run in parallel and be joined
```

Mix separately: music per chapter, a small sound on chapter cards, and music that reaches its own ending
rather than a cut.

## 6. Check before showing it

1. `node scripts/review-video.mjs making-of.mp4` and read the 18 frames; open `frame0.png`: it is the
   thumbnail.
2. `node scripts/critique-video.mjs making-of.mp4 --brief brief.md` for a viewer who has not seen the
   project. It sends the whole video to an outside model: ask the owner first, or skip it.
3. `python3 scripts/stray_frame_check.py making-of.mp4` after joining parts, and `ffprobe` for the
   total length.
4. **Look at each blooper alone.** The fault must be on screen, uncovered, while its caption is up. This
   needed the most fixing: faults that came before the caption, and tags covering the picture.
5. Look at every grid for cropped heads and overlapping labels.
6. Read every frame that shows code, prompts or folders once more for private details.
7. A person watches it at normal speed with sound. Say so if nobody has.

Run these before uploading. A video file on YouTube cannot be replaced, so a fix means a new link.
