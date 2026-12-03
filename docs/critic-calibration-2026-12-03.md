# Whole-video critic: calibration against producer notes (2026-12-03)

Verdict up front: **the kill criterion trips.** The critic flagged 5 of the producer's 34 notes
(15%) with a clean hit, 7 of 34 (21%) counting two partial overlaps. The bar was "fewer than half
of what he flagged". Use it as a pre-screen that catches whole-film defects, not as the gate that
decides a render is good, and do not let "no `high` left" in the loop mean "ready for the producer".

## What was run

- Render: `EP01-rough-cut-v3.1-CANDIDATE-not-approved.mp4` (1080p, 291.8 s, 314 MB, with audio; archived at
  `/mnt/r2/archive/worker-h/2026-11-27/ep01-scratch-2026-11-17/roughcut/out/`). Unmodified; the critic worked on a 720p proxy (28 MB).
- Ground truth: the producer's 34 verbatim, timestamped notes on that same cut, in
  `the-amber-square/production/rough-cut-v1/PRODUCER-NOTES-v3.1.md` (written 2026-11-16 12:48 JST).
- Critic: `scripts/critique-video.mjs`, `gemini-4-neon-medium` through `agy`, one pass, with a neutral two-sentence
  brief (what the video is; none of his notes). Wall time about 3 minutes plus 5 minutes of proxy encode. Output: 14 issues
  (7 high, 6 medium, 1 low).
- Matching rule: a hit needs the same element within about 5 s of the note's timestamp.
- Not used: `V1-cinematic-KEEP.mp4` and `V2-act-arc-test.mp4`. Both are silent (mean volume -91 dB) timing proofs and
  no producer notes on them exist in either repo. (The critic correctly called V1 silent and off-brief; that is a
  fact check, not calibration.)

## Hits (5)

| Producer note | Critic issue | Comment |
|---|---|---|
| #17 1:55 "should there be something on the amber square?" | 104-118.5 high: blank orange wall screen looks like an uncomposited placeholder | Same object. The critic also flagged it at 172-178 and 274-275 without being asked. |
| #22 2:36 the "E" overlaps "Approval?" | 151.5-155.5: "E" stamp lands on "APPROVAL?" | Exact. |
| #28 4:03 guitar sound and guitar play do not match | 241-244.5: guitar-solo close-up over the quiet vocal bridge | Same moment, same mismatch. |
| #29 4:06 "Context 0/1,000,000" at the bottom, remove | 245-248 high: that overlay in the bottom-centre zone, contradicting the HUD counter | Exact element and time. |
| #32 4:39 Lex mouth open with no lyrics | 278-280 high: mouth moves during the instrumental outro | Exact. |

Partial (2): #21 2:30 council scene (critic caught only "CREDITS: PROBABLY" sitting low; missed slow motion, hidden faces,
inconsistent answers); #14 1:36 "animation behind Lex's head?" (critic: title partly hidden behind his head, a related
observation, not the question he asked).

## Misses (27 of 34), by kind

- Fine generative artifacts: left-eye amber spill (#16, #24, #31), file multiplying in the agent's hands (#6), finger pointing
  4 times for 3 items (#20), identical hand tapping (#23), face distortion and "doesn't look like Lex" (#11, #25), zoom-out in two
  steps (#34). Gemini at 720p did not resolve these, and on eyes it argued the opposite direction (amber dropping out, not spilling).
- Audio-picture precision: hand movement late against the song (#5), human speech out of sync with the VO file (#15, the
  critic looked at that exact window, 107-110 s, and critiqued the subtitle font instead), tambourine-class beat hits.
- Transition quality: monitor transition must precede the zoom (#2; the critic praised that push-in as the hook), flicker before
  the chorus (#30), glitch entering the human world (#33).
- Cross-appearance consistency and wording: cockpit UI differs across its three appearances (#4, #8, #12), "Check failed"
  wording (#10), text styling "could be better" (#19), low "Play on" (#26).
- Design questions with no defect to see (#13, #27).
- First-frame click (#1), reflection size (#3), hold times between lyrics (#7, #9).

## False alarms and unverified

14 critic issues: 6 map to a producer note (the 5 hits plus the head-title partial). The other 8 are unconfirmed, not
automatically wrong, because the producer never commented on those moments (and his silence is weak evidence either way):
15-19 eye colour mismatch; 72-78 agent-count text in the bottom-centre zone (consistent with his stated rule in note #18);
107.5-110.5 subtitle font; 172-178 six-second hold; 199-236 amber eyes dropping out; 274.5-275.5 guitar disappears;
289-291.5 ending too short. The jump at 275 s is real (it is the cut CF067 to CF068).

One spot check failed: the 100.5-102 s "mouth still moving during instrumental" claim. Frames at 101.4 s and 102.2 s show empty
factory B-roll (clip CF025), no Lex. Counting that as a likely false alarm or mis-timed claim, precision is about 6 backed or
plausible of 14 minus 1 likely wrong. Four frames at 273.5 s, 276.5 s, 200.5 s and 206 s were checked for the other claims
and were not conclusive.

## Reading the result

- Strong on: whole-timeline placeholders (blank screen), text collisions and caption-safe-zone use, audio-vs-picture mismatch
  at the scene level (guitar), mouth movement during instrumentals, contradictions between two on-screen numbers.
- Weak on: anything needing a close look at faces, hands and eyes, anything needing the original resolution, exact sub-second
  sync, and "is this consistent with the earlier appearance" (needs memory across minutes).
- It wastes no effort inventing issues in the tens (14 over 4:52), which keeps the output readable; severity inflation is mild
  (7 high of 14, of which 4 were things the producer also flagged).
- Untested ideas to raise recall, none run: critique 30-60 s windows of the original-resolution render separately (more pixels per
  query); a second pass with the producer's recurring rules injected as the brief (caption-safe zone, eye-glow continuity,
  overlays behind heads), which would be teaching to this test if scored on the same notes; a face-only pass on stills.

## Caveats on the test

- One render, one producer, one run. No repeat to measure run-to-run variance.
- The brief was neutral on purpose. A brief carrying his standing rules would likely score higher and is the sensible production setup.
- Notes were matched by me by hand within a time window; borderline calls (#14, #21) are labelled partial instead of counted.
