---
name: making-of
description: Turn a finished video project's own leftovers (superseded stills, rejected takes, rough cuts, set renders, real prompts and code) into a 2-4 minute making-of that tells a story, with a hook, a recurring problem and a payoff. Use when a film is finished and someone asks for a making-of, behind-the-scenes, bloopers or "how it was made" video.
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

## 3. Tell a story, not a tour

A list of topics (idea, look, cast, rough cuts, tools) is accurate and dull. The first version of the first
making-of was built that way, and the owner sent it back: it has to tell a story, with a hook.

**Write half a page before any scene script**, and show it to the owner:

- **Who wants what**, and by when.
- **The one problem that keeps coming back.** Pick a real one with several takes on file.
- **The low point**: how many takes, how little time left.
- **How it was solved**, in one sentence a viewer can see on screen.
- **The payoff**: the finished shot without the problem, and what it was all for.

Then build these beats:

| Beat | What happens | Length in the 4:04 version |
|---|---|---|
| Hook | The strangest failure, on screen in the first 5 seconds and said plainly: "The day before the deadline, a character turned into a ghost." One sentence with the stakes. | 14 s with the stakes |
| Title card | | 5 s |
| Back in time | A date card ("Four days earlier"), then the idea | 20 s |
| Days | Date cards count down to the deadline. Each day has one problem and what answered it. | 100 s |
| Bloopers | Numbered, 3.5-4.5 s each, narrator silent | 32 s |
| The problem returns | "Which brings us back to the ghost." | first line after the bloopers |
| Low point | The wall of all takes, the unused ones dimmed, the time left | 7 s |
| Fix | The change that worked | 15 s |
| Payoff | The finished shot full screen, long enough to see that the problem is gone | 17 s |
| Close | The result, who did what, and a callback to an early joke | 32 s |

- **Do not open with the best finished shot.** It gives away the ending.
- **Date cards, not numbered chapters.** Take the dates from file times and logs, never from memory.
- **A tool or technique appears only when it solves the problem of that moment.** If it solved nothing on
  screen, leave it out.
- About four minutes is the most it needs; the story version runs 4:04.

**Material that can fill the beats** (use what the story needs, not all of it):

| Material | Show it as |
|---|---|
| Look tests | the styles tried, the one chosen |
| Cast | character sheets next to the finished film |
| Rough cuts | the same second in each version, side by side |
| The set | plain set render and finished film, side by side, in sync |
| Picture to motion | start picture + prompt, then the clip |
| The edit | a fault fixed by changing one number (an in-point, a speed) |

## 4. Captions and voice

- **The caption and the spoken line say the same words.** Two different sentences at once lose both.
- **Short, one idea each,** held for their reading time (`skills/quality-rules/SKILL.md`, rule 14).
- **A caption is a claim.** Check every count, length and date against the files. The first draft gave the
  wrong number of clips, and some captions claimed more than anyone had checked.
- **Label both sides** of every before/after ("first version" / "final", "set" / "film").
- **Write for the person it is for.** Ask what they already know, and do not define it for them. Name the real
  mechanism ("a script calls the YouTube API"), without a metaphor to explain it.
- **A step any viewer could do says "you".** Keep the owner's name for what only the owner did: a decision, a
  correction, a quote.
- **Narration is optional,** short and dry, and silent over the bloopers: music or a sound effect leaves
  room to laugh. Let the owner pick the voice by ear (quality-rules 4).
- **More lines later: extend the approved sample.** Extending it kept the same voice; a new generation with
  the same description came back with a different accent.
- **Listen for a hidden music bed.** Generated narration can carry one, and it clashes with your own music.
  Separate the voice first (for example with `demucs`, free and local), then mix.

## 5. How to build it

**Start with the normal route.** Titles, stills, clips and captions one after another are an ordinary
manifest: `/video-factory:new event-recap`, then `skills/manifest/SKILL.md`. The real-material rules of
that template (quality-rules 9) apply here too.

**Write a small scene script only when the layout needs it**: several videos in sync in one frame, a
grid of versions at the same second, a set render locked to the film, a wall of all takes.

The first making-of was built that way, **outside the manifest flow**: one Python script of about 300
lines plus a mix script. It had no manifest, so no plan audit, no approval hash and no duration
check ran by themselves. If you go that way, run the checks in section 6 by hand.

What made the script easy to correct:

```text
timeline = [(scene_function, seconds), ...]     one function per beat: (time, length) -> frame
info                 print each beat's start and the total
sheet T1 T2 T3 ...   save the frames at those seconds as one picture (review this before rendering)
A B                  render frames A..B, so parts can run in parallel and be joined
```

Mix separately: music that follows the story (a change of music at the low point), a small sound on the date
cards, music lowered under the voice, and a last piece that reaches its own ending rather than a cut.

## 6. Check before showing it

1. `node scripts/review-video.mjs making-of.mp4` and read the 18 frames; open `frame0.png`: it is the
   thumbnail. Still panels fail the liveliness check: an early version had panels frozen for up to 5 seconds.
   A slow drift on every still panel fixed it.
2. `node scripts/critique-video.mjs making-of.mp4 --brief brief.md` for a viewer who has not seen the
   project. It sends the whole video to an outside model: ask the owner first, or skip it.
3. `python3 scripts/stray_frame_check.py making-of.mp4` after joining parts, and `ffprobe` for the
   total length.
4. **Look at each blooper alone.** The fault must be on screen, uncovered, while its caption is up. This
   needed the most fixing: faults that came before the caption, and tags covering the picture.
5. Look at every grid for cropped heads and overlapping labels.
6. Read every frame that shows code, prompts or folders once more for private details.
7. Watch only the hook and ask: is the problem clear in 5 seconds, and does the end answer it?
8. A caption file built from the script goes up with the film; never leave it to automatic captions
   (`docs/youtube-delivery.md`). Check every name in it.
9. A person watches it at normal speed with sound. Say so if nobody has.

Run these before uploading. A video file on YouTube cannot be replaced, so a fix means a new link.
