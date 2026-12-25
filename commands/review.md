---
description: Run automated 18-frame visual audit, freeze detection, and quality scoring on a rendered MP4. Target 8+/10 before ship.
argument-hint: "<video-path-or-project-dir> [--manifest <manifest-path>] [--strict]"
allowed-tools: Bash, Read
---

# /video-factory:review

Automated post-render quality gate — converts the rendered video into an 18-still contact sheet,
measures hook energy, readability, motion continuity (detects freezes >2.5s), and variety,
verifying semantic duration fidelity against `manifest.json`.

## Steps
1. Resolve the video path (either an `.mp4` file or `<project-dir>/output/*.mp4`).
2. Run the review tool:
   ```bash
   node scripts/review-video.mjs <video-path> --manifest <manifest-path>
   ```
3. Inspect the scores:
   - **Hook (0-3s)**: Opening frame cannot be empty or static; text/action must land immediately.
   - **Readability**: Resolution must be 1080p+, contrast clear, no text collision.
   - **Motion**: No static holds >2.5s without intentional framing.
   - **Variety**: Shot transitions paced to narrative arc.
4. **Target**: $\ge 8.0/10$ across all categories before declaring ship-ready. If defects are
   reported, fix the scene's composition or timing in `manifest.json` and re-render.

## Whole-video critique (Gemini watches and listens)

`review-video.mjs` above stays: it owns the deterministic checks (duration fidelity, freeze
detection) and samples only an 18-frame contact sheet with no audio. For everything those cannot
see (picture-to-music sync, dead beats, flicker at cuts, glitches, text collisions, audio levels,
story clarity, hook, ending) run the whole-video critic on the finished render:

```bash
node scripts/critique-video.mjs <video.mp4> [--brief <file-or-text>] [--manifest <manifest.json>] --out <dir>
```

- Transport is `agy` only (flat Google AI Ultra subscription, model `gemini-4-neon-medium`). Never a metered Gemini API key.
- Files over 60 MB or taller than 720p are re-encoded to a 720p proxy with audio first (`--proxy` / `--no-proxy` to force). The original is never modified.
- Pass `--brief` with the intent (what the video should be). Without it the critic judges what it sees and may call a deliberate timing proof "off brief".
- Output `<dir>/critique.json`: `{summary, issues:[{start_s,end_s,severity: high|medium|low,category,issue,suggested_fix}], counts, high_remaining}`. Raw model replies are kept as `critique.raw.N.txt`. One retry on unparseable JSON. Exit code 2 means `high` issues remain.
- The model is told to watch the file itself and not to use shell tools or ffprobe.

Treat it as a second reviewer, not an oracle: it is strong on whole-film sync, pacing and audio
problems, and weak on fine generative artifacts. In internal rough-cut calibration, the critic
caught 5 of 34 director notes (15%), below a 50% automation bar, so "no
`high` left" means "the whole-film defects it can see are fixed", never "approved". A human still signs off. Timestamps are approximate (about 0.5 s).

Run the critic on the animatic too, before any paid clip. It reads a 720p proxy, so confirm each visual flag
on the full-size source before regenerating anything. A reviewer that sees only the script and the on-screen
text can check facts and pacing, not layout or overlap.

### Director check (a few seconds at a time)

The whole-film critic misses small continuity and hand/sound defects. Run this as well, on the animatic and the
final film:

```bash
node scripts/director-check.mjs <film.mp4> --script <film.srt> --facts <facts.md> --out <dir>
```

It writes `director-check.md`: every possible defect with its time. A part that got no answer is listed as NOT CHECKED
and the exit code is 1; run the same command again to resume. The questions and the facts file are explained in
`skills/quality-rules/SKILL.md`, section 16. Confirm each finding in the film before changing anything.

Calibration on one 5-minute film with 31 comments from its owner: it found 21, four of them helped by the facts file,
and listed 82 defects in all, many of them real and some not worth fixing. It missed a spoon held wrong side out, a
name said two ways, a silent magic door and a strange child's voice. Listen to every voice and name yourself. The
prompts were improved on that same film, so expect less on a new one. It takes about 20 minutes for 5 minutes of film.

### Loop: critique, edit, re-render, re-critique (max 3 rounds)

1. `node scripts/critique-video.mjs film.mp4 --brief brief.md --out crit/r1`
2. If `high_remaining` is 0, stop (low/medium go to the backlog, not the loop).
3. Give `crit/r1/critique.json` to the editing agent: apply each `high` issue's `suggested_fix` at its
   `start_s..end_s` in the manifest/EDL (retime, trim, move text, re-mix), skipping any fix that
   would change approved content; then re-render and re-run `review-video.mjs` (the deterministic
   duration and freeze gate must still pass).
4. Re-critique into `crit/r2`, then `crit/r3`. After round 3 stop and hand the remaining `high`
   issues to a human; do not loop further.

`node scripts/critique-loop.mjs film.mp4 --edit "<agent cmd reading $CRITIQUE_JSON>" --render "<render cmd>" --out crit`
automates exactly this and writes `crit/loop-summary.json` (`converged`, `max_rounds`, or an error).
