---
name: talking-head-short
description: Cut a raw talking-head recording into a short, in 9:16 and 16:9, by its audio waveform (every cut lands in a silence between words), with alternating punch-ins, an optional teaser bleep and a text overlay. Use when the user has one raw recording of someone speaking to camera and wants a social short.
metadata:
  version: 0.1.0
---

# Talking-head short

Cuts by **waveform**, not by transcript timestamps: transcript word times drift by tens of
milliseconds and clip the start of words. The waveform tells where speech is actually quiet.

## Steps
1. Plan: `node scripts/talking-head-cut.mjs plan raw.mp4 --out plan.json --target-s 45`.
   Finds silences (RMS under -38 dBFS for 250 ms or more), cuts at the middle of each, merges
   pieces under 2 s, stops at the target length on a silence, alternates 1.0x and 1.15x punch-ins.
2. Review `plan.json` (segments, `planned_s`). Edit segments by hand if a take must go.
3. Verify: `node scripts/talking-head-cut.mjs verify plan.json` (exit 1 if any cut sits on speech).
4. Render both formats: `node scripts/talking-head-cut.mjs render plan.json --out-dir out/ --overlay "Hook text" --bleep`.
   `--bleep` mutes and covers the first 0.5 to 0.9 s with a tone (teaser for a word you must hide);
   `--overlay` shows a title for the first 3 s.
5. Run `/video-factory:review` on each output and aim for 8+ before shipping.

## Gates
- Output duration within 0.5 s of `planned_s` in both 1080x1920 and 1920x1080.
- Every cut point is a quiet frame (checked by `verify`).
- Keep text out of the 9:16 safe zones (see `quality-rules`).
