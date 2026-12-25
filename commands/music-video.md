---
description: Make a song-led music video end-to-end — write and audition the song if there is none, lock it, measure it, cut to it, animatic on the real audio, then takes, lip-sync, B-roll, overlays, build, QA, subtitles. Human gates before every paid call.
argument-hint: "[project-dir]   (scaffold one first with /video-factory:new music-video)"
allowed-tools: Bash, Read, Write, Edit, Task
---

# /video-factory:music-video

Drive a song-led film: the master audio sets the duration and every shot is cut to it
(`mode: "music"`, see `skills/manifest/SKILL.md`). The order is deliberate: **everything
free (song, timings, cut list, animatic) comes first, and each paid call sits behind a
human gate.** A gate is a question put to the person who owns the project; silence is never
approval, a candidate is never called approved, and you never approve on their behalf.
Quote their words in the notes instead of paraphrasing them into a decision.

Project layout used below (`$P` = the project dir): `song/` lyrics, style strings and
audition records, `audio/` master + stems, `timing/`
words, lines, beats, `refs/` start stills, `prompts/` one text file per take, `takes/`
records + clips, `output/` films and sheets, `manifest.json`.

## Phase 0 — Story, lyrics and song auditions  (only when no song exists yet)
Skip to Phase 1 if a finished song is handed to you. Otherwise the song and the film are
invented together here, before anything is measured: a verse is decided with the picture it
calls for, and a picture may ask for a line, a riff or a silence. The song still has to work
with no picture at all.
- **Story.** One sentence that someone outside the subject understands. The song carries one
  emotional journey; extra layers go to the picture. Put questions to the owner one at a time
  and keep their answers word for word, with the date, in the project's decision record.
- **GATE 0 (story):** write the story as a short treatment (who wants what, what goes wrong,
  what it costs, how it ends, and what the picture shows that the song does not say) and work
  it out with the owner. No lyric is drafted before the owner has approved the story.
- **GATE 0r (independent review of the approved story):** before any lyric, have several
  models from different families review the approved treatment (how, and what to do with only
  one model: `docs/independent-review.md`): story strength (score and the
  biggest fix), fit to a song, fit to video (shot count, what is over-stuffed, the must-have
  shots), hook quality with alternatives, what the viewer learns, alternative ideas, anything
  else. Give the reviewers the story only, never lyrics or draft lines: they pull the review
  away from the story. Show the synthesis to the owner. The owner decides which changes to take; re-approve
  the treatment if it changed. Only then draft lyrics.
- **Lyrics.** Draft by section (`$P/song/lyrics-v01.txt`, a new file per version). The owner
  approves section by section. A draft is a candidate until they say so.
- **Lyric form.** Write in fragments of two to five words cut at the beat, with lists, counts
  and bracketed call-and-response; long sentences do not sing. Aim for three or four strong
  stresses per line. Verses set up, the chorus pays off and stays plain and repeated. An odd
  line count or a short last line leaves a section unresolved; even, equal lines resolve it.
- **Rough cut early, with the draft lyrics.** As soon as a candidate draft exists, ask the owner
  for one cheap run with those lyrics, the style and the exclusions. Listening catches what
  reading does not: total length against the story's planned duration, an action with no music
  under it, a mispronounced word. A theme-only run tests the sound, not the lyrics. Some
  generators take style and exclusion fields only alongside your own lyrics; a description-only
  run has to fold them into the description. In the copy sent to the generator, spell words the
  way they must be sung (keep the written form everywhere else) and record the fix.
- **Style strings.** One text file per style in `$P/song/styles/`. Put what decides the result
  (voice type first) in the opening words: a generator cuts what exceeds its limit, and a lost
  word can change the singer. Check every file before a run:
  `node scripts/song-style-lint.mjs $P/song/styles/*.txt --max 1000 --must-lead "<voice term>"`.
  A reference track is inspiration: describe it by measured tempo and instrumentation, never
  by artist or title, and do not copy its key and tempo together.
- **Music style reference (optional: offer it, never a step).** Offer when the owner is not
  sold on the style or none is set yet. Skip it when they already know the sound.
  - **Taste import.** Have the owner dump their YouTube Music Liked list (`LM`) and the year's
    Recap playlist. YouTube rejects cookie files sent over SSH, so they run this in the
    machine's own Terminal: `cd ~ && for l in LM <RECAP_ID>; do yt-dlp --cookies-from-browser chrome:Default --flat-playlist --print "%(id)s|%(title)s|%(channel)s|%(duration)s" "https://www.youtube.com/playlist?list=$l" > ~/<slug>-$l.tsv 2>/dev/null; echo "$l: $(wc -l < ~/<slug>-$l.tsv)"; done`.
    Copy the TSVs over (scp), cluster them by genre, era, vocal type and call-and-response,
    and weight the Recap most.
  - **Clusters to styles.** Turn them into 4 or 5 style strings. Never name artists: the
    generator rejects them (Suno even flagged the word "skank"); describe the sound instead.
  - **Chorus-only bake-off.** One generator call per style, the same lyric in every call
    (about 10 credits each), all in one playlist. The owner picks by ear (GATE 0a applies).
  - **Voice change on a liked take.** Use audio-create in simple mode with `reference_audio_ids`
    set to that clip and a description that names the song by title ("keep the music exactly,
    change only the voices..."). It is suno.com's Remix > Edit vocals and keeps length and
    key; audio-covers-create at audio_influence 0.9 drifted.
  - **Gotchas.** Chained edits drift from the genre: always edit from the liked original. Edit
    clips show "[Instrumental]" in the lyrics field: fix it with audio-edit (lyrics only). A
    soul-diva voice adds long runs a later edit cannot trim: ask for tight phrasing in the
    same call.
- **Audition plan.** Fewest runs that answer the question: all styles with one voice, then the
  voices on the style that won. Show the number of runs and their cost.
- **GATE 0a (per run):** the owner approves each generation run. Read the balance first.
- **Take audio only through the generator's official download or export.** Never extract protected streams.
- **Record every take** as one line in `$P/song/auditions.jsonl`: lyrics file, style file,
  generator and served model, take id, cost, and the owner's verdict in their words. Keep the
  raw download untouched (some formats carry a line-timing track that a re-encode destroys).
- **Check before the owner listens:** duration, every section present once (generators repeat
  a bridge or a chorus), words per minute against the plan, the voice that was asked for.
- **GATE 0b:** the owner picks the song by ear. A favourite is not a master. Cuts and inserts
  are new files made from the pick; the result goes to Phase 1.

## Phase 1 — Song and master audio locked  (free)
1. Confirm the song is chosen and the master is final. The master is never edited after this
   point: later mixes are new files.
2. `ffprobe` it; note the duration. If a candidate mix exists, deliver two films at the end
   (one per audio), never silently swap.
- **GATE 1:** the owner confirms the master. Nothing below starts without it.

## Phase 2 — Stems, word timings, beat map  (free)
3. Export or obtain stems, at least the **lead-vocal stem**. Keep them next to the master.
4. Word timings: measure on the lead-vocal stem (`scripts/extract-voice.mjs` forced-aligns a
   quote, or any aligner that writes `[{word,start_ms,end_ms}]` to `$P/timing/words.json`).
   A cue without a measured time is not a cue: do not time lines from guessed offsets.
5. Beat map: `node scripts/beat-map.mjs $P/audio/master.wav --out $P/timing/beats.json`.
   If it reports `reliable: false` there is no pulse; cut on the vocal phrasing instead and
   say so.
- **GATE 2:** the owner sees the section list, the tempo and the line times.

## Phase 3 — Cut list  (free)
6. Write `$P/edl.json`: one row per shot (`shot_id` like `S012`, `in_ms`, `out_ms`, picture,
   `move` from `skills/camera-movements`, `lyrics_line`, `requires_lipsync`, a start-still path
   or a placeholder, the overlay action, the sync source). Shots must tile `[0, master duration]`
   exactly, with variety of angle and size, and cuts on beats from the beat map.
   - Choose a motivated camera intent from skills/camera-movements, including static-shot.
     Mark its execution as local, rigged or generated. Several rows may share one source.
   - Drawn shots (lyrics on screen, diagrams, comparisons, a still that moves in the edit) take a named move
     from skills/animation-moves. Put the printed block in the EDL row (`animations[]`, `transition_in`), not in
     manifest.json, which is built again from the EDL. A row with `animations` and no picture is drawn on an
     empty stage. `at_ms` counts from the start of the shot: take the time of the beat or the sung word and
     subtract the row's `in_ms` (a beat at 11000 in a shot that starts at 10000 is `at_ms: 1000`).
   Check the total length against the master first.
   - Shot spec (before any paid still): turn the cut list into one structured record per shot.
     Why (the beat or gag it delivers); where (place, set, time of day, weather, layout plate);
     who (EVERY visible person: position, pose, story-critical hand contacts, facing, expression, outfit);
     who is present but cropped out; props and their holders; animals and where they look; the
     recurring vehicle or set (state, size, screen direction, attitude); camera (framing, angle,
     side, move, first frame, last frame, speed); what moves during the clip; continuity in and
     out; caption; must-not list. Still prompts, clip prompts, the lint and expected state are all
     derived from this file. Observe rendered evidence independently. The lint checks it as a whole: consecutive
     shots hand over the same state, the vehicle never loses a seat it already had, the camera never
     crosses the line, every visible person has a reference.
     A one-line picture description is not a spec: models fill every unstated detail with a guess,
     and the guesses differ from shot to shot.
- **GATE 3:** the owner approves the cut list and the shot specs (a readable one-block-per-shot
  page, not the JSON).

## Phase 4 — Animatic on the real audio  (free)
7. Build: `node scripts/music-manifest.mjs $P/edl.json --out $P/manifest.json --beats $P/timing/beats.json`.
   Missing pictures are placeholders (`tech_test_placeholder: true`), each labelled on screen
   as PLACEHOLDER, STAND-IN, CANDIDATE or APPROVED.
8. Audit: `node scripts/validate-manifest.mjs $P`. Render:
   `node scripts/render-manifest.mjs $P --out $P/output/animatic.mp4`, then QA it as in Phase 11.
   For drawn shots, first render the grey-box version and watch it on the real master:
   `node scripts/render-manifest.mjs $P --grey-box` (half size, plain boxes for pictures).
   The animatic exposes the shots that return again and again, and builds the missing-asset queue.
- **GATE 4:** the owner has watched the animatic (optionally via `node scripts/review-server.mjs $P --video $P/output/animatic.mp4 --gate "Gate 4"` with `--poll` / `--ack`). When `review.backend` is `v2` in the manifest, use `scripts/review-v2.mjs` instead: `save` (gate label, summary, the owner's words, model, and `--film output/animatic.mp4` because `output/film.mp4` does not exist yet; with no takes it records one whole-video change), then `push` or `diff`; `comments --json` lists open comments, and the next `save` passes `--resolves <id>`. A `review.private` project pushes only with the owner's recorded approval (`push --owner-approved "<their words>"`); otherwise use the local `diff`. If the `v2` binary is missing, fall back to the review server.

## Phase 5 — Build and test a sequence before ordering coverage

9. **GATE 5A, before any image spend.** For recurring cast, sets or vehicles, group
   EDL rows by setup and shared assets. For a standalone shot use the same spend and
   logic checks with one setup. Keep every editorial cue. Multiple cues may use one source.
   Replace redundant views with holds, inserts or reframes when one composition covers
   several beats, especially below the model minimum. Split before an occlusion, new
   passenger, large rotation or handoff that a long take cannot preserve. Never lengthen
   a stochastic take just to reduce the shot count.

   - Build a private, versioned continuity ledger under $P. Per row store shot ID,
     source ID, parent and anchor hashes, set/time/light, camera and axis, car IDs,
     seats by physical near/far slot, occupants and visible/cropped/occluded flags,
     outfit and prop owner/hand, blanket coverage, ordered animal IDs with accessories,
     hitch endpoints, entry, event frame, exit, caption target and allowed changes.
     Name protected layers and masks. Record persistent state across locations.
   - Before paying, make a local checker in the project and put it in the batch launch
     path. This is required project work, not a bundled command. Reject missing data.
     Replay events from initial state. Assert exit[i] == apply(entry[i], events[i])
     and entry[i+1] == apply(exit[i], declared_cut_events[i]). Check unique owners,
     capacity (explicit overload exception), occupied visible seats, expected animal
     count, axis and projected attachment points. Reject contradictory action, caption,
     first/last pose or hand use. A post-action first frame cannot perform the action.
     Test by swapping two seats, removing a rider and reversing an accessory order.
     All three mutations must fail. When the project has no vehicle, seats or animals,
     run them on a synthetic fixture ledger, plus one mutation of a state the project has. Render a rough cut with labeled shapes and actual
     crops on the master. Verify targets and time available for each action.
   - Price setup, pilot, expansion, retries, review calls and finishing separately.
     Obtain explicit owner permission for a named capped pilot before paid stills.
     Check quota, live rate and balance. Save prompts before submission. Local checks
     cost zero generation dollars. Metered vision and human time are separate costs.

   **Build anchors once.**
   - Keep consented character and costume references, a neutral prop turnaround and a
     palette key. Use only relevant views for each isolated element. Avoid sending a
     crowd of face sheets for one close-up. Confirm identity with the owner at display
     size. Reference images condition a model. They do not bind a person to a seat.
   - Make one approved master per camera family. Link states by adding instances to
     the same rig. Separate background, far rail, seated pairs, lap props, near rail,
     hands, harness and animals. Use Blender linked objects and fixed cameras for
     perspective, rotations and contact. Use Krita masks and Fusion or Remotion for
     planar travel, parallax, overlays and crops. Flat art cannot reveal a hidden side.
     Render the new angle from geometry and approve a new anchor when needed.
   - Generate fresh backgrounds or isolated new elements only. For a nearby pose,
     use an image adapter with `"refs": true` in `providers/providers.json`, with the approved anchor and
     prior approved pose as context. Composite only the changed region through a local
     mask onto the master. Generative edits can redraw everything. Never carry an
     entire repainted frame forward indefinitely. Rebase each derivative on the master.
     Preserve occlusion order. For a shared set, compare with the blockout before use.
     Avoid face restoration. Use Lanczos for predictable resampling.
   - Hash source layers and transforms. Compare protected areas of lossless renders
     against the expected transformed master before grade, excluding declared masks.
     Fail on unexplained pixel changes. For changed views check projections, silhouettes
     and an owner-reviewed face strip against the master and last clear appearance.
     Never compare raw pixels across different cameras or treat a hash as proof of identity.

   **GATE 5B, pilot then each dependent batch.** Cut four consecutive views including
   a state change (or, when the approved cut has none, the hardest consecutive run),
   plus the hardest return or wide. Include the incoming and outgoing
   handles as proxies. Review on the song and without captions. Compare each pair and
   each return to its anchor. Independently inventory visible people, seats, hands,
   props, animal order, hitch, scale, axis, light, weather, style and beat before showing
   the reviewer the expected answers. Check against the ledger in code. A hidden item
   is unknown, never proof of absence. If the audience must see it, reframe.
   Record PASS, BLOCK or NOTE with evidence for each boundary including batch seams.
   Block missing proof, identity/count errors, unexplained state or missed story action.
   Log harmless trim or texture changes. Repair locally first. No automatic paid reroll.
   Owner accepts the pilot cut and anchor versions at **GATE 5**. Before expanding
   stills, run the Phase 6 motion pilot on that subset. Repeat Gate 5 for added rows.

## Phase 6 — Test motion and the actual edit

10. **GATE 6, before each paid scope.** Quote per source at billed duration, including
    handles, review, failed-call risk and any upscale. Confirm balance and owner approval
    for model, resolution, source IDs, maximum attempts and dollar cap. Reserve the
    worst authorized call before dispatch. Reject unknown price or exceeded balance.
    Pilot one action within a three-cut sequence and one high-risk transition before
    releasing the rest. Before the full batch, get the picture review in
    `docs/independent-review.md`. Record the spend (`docs/costs.md`). Reuse accepted pilots. If either fails, stop related jobs and
    change technique or simplify before asking for further spend.

11. For each source:
    1. Assign camera motion to one system. Keyframe exact punches, holds and slides
       locally. Animate rigid parts, props and camera in the rig. Use generative motion
       for bounded performances or effects. Composite moving patches with tracked masks.
       A first frame does not constrain later pixels. Use one observable action and
       specify its target, finish and frame window. Save the prompt and actual compiled
       request metadata under $P before the call. Use scripts/camera-move.mjs build
       with --move, --brief and optional --ref-context for generated moves only.
       It writes text. Supply actual images separately. Keep lettering in post.
       Local punches, holds and slides have names and timings in skills/animation-moves.
    2. Generated sources only (skip for local sources): dry-build the request with the
       selected provider's builder without dispatch, for MiniMax buildMinimaxRequest(req,cfg)
       in providers/clip/minimax.mjs. Check resolved RefPacks, roles, model, aspect, duration and
       resolution. inspect_only previews packs. H3 frame mode uses ref_frame and
       optional last_frame. Reference mode uses ref_images, ref_audio or ref_videos
       without either frame field. For vocals use the lead WAV and identity references
       in reference mode and check Phase 7. No exact opening pose is promised there.
       Image ratio 0.4–2.5, longest side at most 5760 px. Reference video up to three
       MP4/MOV files, 50 MB each, 2–15 s each and 15 s combined. Standard H3 rounds
       to whole seconds and clamps to 4–15 (Max minimum 5). Round up for coverage
       before clamping. Split overlong requests. Do not assume seed control.
    3. Start at the cheapest representative resolution. Use scripts/take-record.mjs
       write with the saved prompt, served model, actual duration, resolution, reference,
       cost, result and --continuity. When several shots share one source, write one
       take record under the first shot that uses it (its cost counted once) and map the
       other shots to that source ID in the ledger; until scripts/shot-table.mjs reads the
       ledger, it lists those shots as missing. Record source-to-EDL trims and task IDs privately.
       Record failed and safety_block calls. Run scripts/accept-clip.mjs for file checks.
    4. Decode the used interval. Inspect first, quarter, middle, three-quarter and last
       used frames plus action extremes. Scrub occlusions and fast changes frame by
       frame. Check faces, count, seats, rig shape, contact, prop ownership and action
       against anchors. Track landmarks on subject and background separately. Compare
       movement, end crop and cue timing to plan. Snow alone cannot prove a camera move.
       Watch last and first handles across both joins at speed with music and captions.
       Check the rendered crop, including reused shots. Record evidence and verdict.
12. **GATE 7.** Owner chooses takes in sequence. Record with take-record.mjs set
    --verdict usable|redo|missing|dropped and owner reason taste|continuity|technical|cost
    for redo or dropped. First try trimming, optical reframing, a local repair, another
    angle or a planned hold (rescue order and known clip failures: `docs/image-to-video-clips.md`). Keep failed rows marked missing or redo. Three takes is
    a ceiling. A fourth requires explicit per-shot permission and --allow-extra.
    Require a changed hypothesis and remaining authorization for each retry.
    Block dispatch on missing or stale evidence, failed dependencies or pending approval.
    Changing an anchor invalidates its descendants. Changing a trim, grade, crop or
    resolution reopens affected joins and returns. Repeat on the final encode.

## Phase 7 — Lip-sync measured  (free)
13. For each singing shot, cut the slice of the **lead-vocal stem** that the clip sings (not
    the full mix, whose instruments inflate the figure):
    `ffmpeg -ss <start> -t <len> -i $P/audio/lead-vocal.wav $P/takes/S012/slice.wav`, then
    `python3 scripts/lipsync-check.py $P/takes/S012/t01.mp4 $P/takes/S012/slice.wav --model face_landmarker.task`
    (Python dependencies are listed in the script header). Report the correlation at the best
    lag and the lag. Store it: `take-record.mjs set ... --corr <x> --lag <s>`.
14. The number is a reporting line, not a ratified threshold, and never replaces the owner's
    eye: a staccato mouth can correlate well.

## Phase 8 — B-roll on the beat grid  (paid like Phase 6)
15. Insert B-roll over long face shots, with in/out on beats from `timing/beats.json`
    (`scripts/snap-grid.mjs` shows how the grid is read). Fit generated motion to the grid
    by frame-difference energy, not by eye. The B-roll must be consistent with what the
    music is doing at that moment (no instrument that is not playing).

## Phase 9 — Overlays  (free)
16. Overlays are code in Remotion, never part of a generated clip.
    - No generated text or interface inside clips; prompts say so, and the QA sheet is checked for it.
    - No overlay text behind faces or heads.
    - Keep the subtitle zone (centre-bottom) clear of any text animation.
    - Every element keeps its measured frame; check for a delay applied twice when restyling.

## Phase 10 — Build  (free, resumable)
17. Rebuild the manifest with the accepted clips, then audit again:
    `node scripts/music-manifest.mjs $P/edl.json --out $P/manifest.json` and
    `node scripts/validate-manifest.mjs $P`.
18. Render in resumable chunks (finished chunks are kept after a crash):
    `bash scripts/render-chunks.sh <remotion-project> <composition-id> <total-frames> --out out/render.mp4`
    (total frames = master seconds x fps). Single-pass alternative: `scripts/render-manifest.mjs`.
19. Put the master back, bit for bit, and check the duration:
    `bash scripts/mux-original-audio.sh <render.mp4> $P/audio/master.wav $P/output/film.mp4`.
    It prints the audio packet MD5 of master and result and exits non-zero if they differ or
    if the film is more than 0.5 s off the master duration.

## Phase 11 — QA  (free)
20. Cues: every overlay cue lands within one frame of its measured source time.
21. `node scripts/review-video.mjs $P/output/film.mp4 --manifest $P/manifest.json` (freeze
    check and duration fidelity). Also run the raw detectors and read the timestamps:
    `ffmpeg -i film.mp4 -vf freezedetect=n=-60dB:d=0.22 -an -f null -` and
    `ffmpeg -i film.mp4 -vf blackdetect=d=0.1:pix_th=0.05 -an -f null -`.
    Then `python3 scripts/stray_frame_check.py film.mp4`: it finds 1 or 2 frame shots at joins, which
    the freeze and black checks miss (see `docs/rough-cut-tools.md`).
    Expect freezes only where a still is held on purpose (and a freeze at the very end of a
    clip means it ran out: re-time it).
    Measure lip-sync again on each sung shot cut from the finished film, and on its source clip the same way
    (Phase 7). Equal lags mean the model caused it; different lags mean the edit moved the picture.
22. Contact sheet: `bash scripts/contact-sheet.sh $P/manifest.json $P/output/film.mp4 --out $P/output/sheet.jpg`;
    look at it. Per-shot table: `node scripts/shot-table.mjs --dir $P/takes --manifest $P/manifest.json --out $P/output/shot-table.md`.
23. Continuity: `node scripts/take-record.mjs list --dir $P/takes`, read the `continuity`
    line of each chosen take in film order, and compare with the contact sheet. Every change
    of clothing or object must be explained by the shot before it. Revalidate the Phase 5
    and 6 ledger against final used frames, joins and returns after overlays and retiming;
    compare observed changes with declared events. A take record alone cannot verify a
    rendered image. This passes before Gate 8 and delivery.
- **GATE 8:** the owner watches the film and the table (optionally via `node scripts/review-server.mjs $P --video $P/output/film.mp4 --gate "Gate 8"` with `--poll` / `--ack`). When `review.backend` is `v2` in the manifest, use `scripts/review-v2.mjs` instead: `save` (gate label, summary, the owner's words, model), then `push` or `diff`; `comments --json` lists open comments, and the next `save` passes `--resolves <id>`. A `review.private` project pushes only with the owner's recorded approval (`push --owner-approved "<their words>"`); otherwise use the local `diff`. If the `v2` binary is missing, fall back to the review server. Each note they give is recorded
  verbatim and numbered, and answered DONE / PARTIAL / OPEN in the next report.

## Phase 12 — Subtitles  (free)
24. `node scripts/srt-from-words.mjs $P/timing/words.json $P/timing/lines.txt --out $P/output/subtitles`
    writes `subtitles.srt` and `subtitles.vtt`, with line starts and ends from the measured
    words. Keep lines to 42 characters; add sound descriptions for instrumental passages by hand.

## Phase 13 — Delivery
25. For YouTube: private upload first, captions as timed text, credentials from the environment
    (`docs/youtube-delivery.md`). Deliver the film, the clips, the sheets, the shot table and the subtitle files. Keep
    video out of git. Write the report: audio MD5, duration check, QA results, total recorded
    spend (the sum of take costs), and the list of what is still a candidate.

At every gate, put the whole working set where the reviewer looks: cut, stills, rejected takes, prompts with
their references, cut list and costs.

Throughout: when credit runs out, stop, ask once, then do the free work (timing, overlays,
B-roll placement) and list what waits on credit.

Telemetry: at each gate run `node scripts/telemetry.mjs run --project $P`, and record what the
owner did with `node scripts/telemetry.mjs event add --project $P --kind gate|approval|rejection|correction|waiting --note "<their words>"`.
At each gate also ask the owner for one quality tap, 1 to 5, and record it:
`node scripts/telemetry.mjs event add --project $P --kind quality --artifact <id> --score <1-5> --gate <label>`.
The numbers come from the logs and from the owner, never from you (`docs/telemetry.md`).
