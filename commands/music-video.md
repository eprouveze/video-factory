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
  models from different families review the approved treatment: story strength (score and the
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
   - **Camera movements (`skills/camera-movements`):** consider the 46 camera movements (`node scripts/camera-move.mjs list`) for any and all shots during cut-list and storyboard creation. Choose movements for deliberate cinematic impact and musical motivation, without overdoing motion: anchor routine verses and grounded holds with `static-shot` (`01`), `slider-right`/`left` (`12`/`12B`), or `slow-zoom-in` (`05`); use `dolly-in` (`08`), `push-past` (`13`), `low-tracking` (`20`), `reverse-tracking` (`18`), or `follow-shot` (`17`) to drive physical momentum; and save high-kinetic moves (`crash-zoom-in`/`out`, `whip-pan-right`/`left`, `snorricam`, `orbit-clockwise`, `crane-up`/`down`, `pass-through`) for chorus drops, emotional turns, and climactic reveals.
   Check the total length against the master first.
   - Shot spec (before any paid still): turn the cut list into one structured record per shot.
     Why (the beat or gag it delivers); where (place, set, time of day, weather, layout plate);
     who (EVERY visible person: position, pose, what each hand holds, facing, expression, outfit);
     who is present but cropped out; props and their holders; animals and where they look; the
     recurring vehicle or set (state, size, screen direction, attitude); camera (framing, angle,
     side, move, first frame, last frame, speed); what moves during the clip; continuity in and
     out; caption; must-not list. Still prompts, clip prompts, the lint and the still check are all
     generated from this file, never written by hand. The lint checks it as a whole: consecutive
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
   The animatic exposes the shots that return again and again, and builds the missing-asset queue.
- **GATE 4:** the owner has watched the animatic (optionally via `node scripts/review-server.mjs $P --video $P/output/animatic.mp4 --gate "Gate 4"` with `--poll` / `--ack`).

## Phase 5 — Start stills  (paid if generated; one gate per batch)
9. One start still per shot, plus a guide still per recurring character or object state, so
   identity survives. Stills are references for clips, not shots. Write one prompt file per
   still, generate each in a clean session, and keep `refs/` names tied to shot ids.
   - Character sheet: for every recurring character, one sheet that shows them from several
     angles, plus one sheet per outfit. Later shots are checked against the sheet, not
     against the previous clip.
   - Prop sheet: every recurring object (a vehicle, a set piece, a signature prop) gets its own
     sheet, like a character: several views, one fixed facing, plain background. Without it the
     model redraws the object in every shot (size, seats, trim and orientation drift). When the
     object changes along the story (grows, loses a part, gains passengers), make one master sheet,
     then one sheet per state generated with the master as reference, and name the state each
     shot uses in the cut list. Every still that shows the object gets its state sheet as a ref.
   - Sheets and guide stills use a plain background: a model carries whatever stands behind
     the character into the new scene.
   - Shot logic rules: for every shot, write in the cut list who drives or holds what, the
     direction of travel on screen, the head count, the prop state and what must be absent. The
     prompt states them, and the still check below tests them.
     Name the hand for every held object and give every other character's hands a job: a model
     hands a free prop (reins, a leash, a wheel) to whoever sits nearest. Seat the one who holds it
     on its side of the frame and put the others on the far side.
   - Continuity list: one line per shot saying what each character wears and holds. A change
     inside a scene (a coat put on, an object picked up) is carried into every later shot of
     that scene. The line goes into the take record (`--continuity`).
   - Geometry blockout: when several shots share one set, or a shot depends on where an element
     stands, build the set in 3D, render each shot's camera and have the image model repaint the
     render. The 3D set is the geometry authority (positions and sizes); the image model only
     paints the look. Verify the repainted stills on a contact sheet against the renders before any
     paid clip. See `docs/blockout-set-route.md`.
   - Eye and face details: plan small details (an ember in a pupil, an iris pattern) on close-ups
     only. At medium-shot size the video model does not carry them, even with a close-up as an
     extra reference.
   - Upscaling: never run a face-restoring or automatic upscaler on designed faces. It repaints
     irises and features (a CLI mode with face recovery on does this by default). Use a
     non-generative upscale (for example Lanczos resampling in ffmpeg), or regenerate at the higher
     resolution.
   - Prompts come from one script, never from hand edits: a seating plan (who rides where, who
     has boarded at this point of the story), one screen direction for the whole film (and prop
     sheets mirrored to match it), and per-shot action. The shot's featured cast decides the focus,
     never who is present: a "nobody else" line built from the featured cast empties the seats.
     A lint script checks every prompt against the plan and blocks the batch on any error.
   - Continuity is a pixel property, not a text property. Fresh generations from text plus
     references are each correct and never the same world: the vehicle's details, the order of
     accessories, seat order, props, light and line weight drift shot to shot, and the clip model
     adds its own drift. A precise spec does not fix this. Generate one master frame per set and
     per vehicle state, then derive each following shot in that set by editing the previous frame
     (same scene, new camera position or action), or composite a fixed cut-out layer. Prefer fewer,
     longer shots built on one recurring master composition over many short fresh ones.
   - Pilot before batch: generate a run of 4 consecutive shots from one set plus 1 hard case
     (a close-up or a multi-vehicle side view), and watch them as a cut, not as separate images.
     A pilot of unrelated shots cannot show continuity drift. A prompt defect costs 5 stills, not 40.
   - Adjacent-shot check (free): put shot N and N+1 side by side and answer fixed questions:
     same vehicle details, same accessories in the same order, same outfits and props, same
     seating, same light for the same place and time. Any NO blocks the batch like a lint error.
   - Still logic check (before Gate 5, free): a vision reviewer that is not the cheapest tier
     checks every still against its shot's logic rules and writes OK, MINOR or REDO per shot to a
     file as it goes. It looks hard at what eyes skip on a contact sheet: reins, leads and harness
     run from the handler's hands forward to whatever pulls; vehicles face their direction of
     travel and the driver faces forward; head count; no stranger standing in for a named
     character; hands and limbs; props in the right hands; no text. Ask it fixed questions per still
     (which side the pulling animals are on, which way the front points, who sits in each car, who
     holds the reins) and compare its answers to the plan in code; a free verdict against each
     shot's own prompt approves the prompt's mistakes. Redo REDO stills (at most 3
     takes) before the owner sees the sheet; a REDO still never reaches Gate 5.
- **GATE 5:** the owner accepts each still as a reference. Reject, do not patch, stills that
  carry collage, dashboards or stray elements.

## Phase 6 — Takes  (paid)
10. Estimate first: take count x shots x seconds x price of the chosen model. Show it.
- **GATE 6:** the owner approves the spend and the model. Read the provider balance before a batch.
11. Per take, in this order, with the adapters in `providers/clip/` (`openrouter.mjs`,
    `minimax.mjs`, ...):
    1. Save the prompt to `$P/prompts/<shot>-t<NN>.txt` BEFORE generating. Assemble the clip prompt
       using the shot's selected camera move (`node scripts/camera-move.mjs build --move <move> --brief "<scene action>" --ref-context "<start still context>" --style "<look>" --no-text-guard`)
       so the 5-slot camera grammar (`Camera / Movement / Speed / Framing / End`), first-frame
       reference lock, and scene action stay cleanly separated. End it with
       "No text, no captions, no interface, no logos."
       Do not name what must not appear: one word (a job, a place) can add its uniform,
       emblem or prop even when a reference image is given.
    2. Cheapest resolution first (for example 768p); a higher resolution only for shots judged usable.
    3. Mode: lip-sync = reference mode (start still + identity guide + the lead-vocal slice);
       silent = first frame; transition = first + last frame. Reference mode cannot be mixed
       with first/last frame.
    4. Record the take: `node scripts/take-record.mjs write --dir $P/takes --shot S012 --model <served id> --resolution 768p --duration 5 --prompt-file $P/prompts/S012-t01.txt --ref $P/refs/S012.png --cost 0.40 --result $P/takes/S012/t01.mp4 --seed 7 --continuity "grey coat on, cup in left hand"`.
       Pass a seed where the adapter accepts one, record it, and keep it fixed while only the
       prompt changes, so that a different result comes from the prompt and not from chance.
       It refuses a missing prompt file, a take number that already has a record, and a 4th
       take of a shot.
    5. The `minimax.mjs` adapter refuses, before the API call, a reference image whose width/height
       is outside [0.4, 2.5] (a wide eye crop at 2.61 fails the whole task), reference audio that is
       not `.wav`, and a first frame mixed with reference inputs.
    6. Gate the file: `node scripts/accept-clip.mjs` (container, aspect, duration).
    7. Set the verdict: `node scripts/take-record.mjs set --dir $P/takes --shot S012 --take 1 --verdict usable|redo|missing|dropped [--reason taste|continuity|technical|cost]`.
       A `redo` or `dropped` needs the reason: ask the owner for that one tap, never fill it in yourself.
       A call that failed or was blocked gets a record too (`write ... --status failed|safety_block`).
12. **At most 3 takes per shot.** A 4th needs the owner's go for that shot (`--allow-extra`);
    a failed shot keeps its start still and the verdict `redo` or `missing`.
- **GATE 7 (per shot or batch):** the owner picks the takes by eye.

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
22. Contact sheet: `bash scripts/contact-sheet.sh $P/manifest.json $P/output/film.mp4 --out $P/output/sheet.jpg`;
    look at it. Per-shot table: `node scripts/shot-table.mjs --dir $P/takes --manifest $P/manifest.json --out $P/output/shot-table.md`.
23. Continuity: `node scripts/take-record.mjs list --dir $P/takes`, read the `continuity`
    line of each chosen take in film order, and compare with the contact sheet. Every change
    of clothing or object must be explained by the shot before it.
- **GATE 8:** the owner watches the film and the table (optionally via `node scripts/review-server.mjs $P --video $P/output/film.mp4 --gate "Gate 8"` with `--poll` / `--ack`). Each note they give is recorded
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

Throughout: when credit runs out, stop, ask once, then do the free work (timing, overlays,
B-roll placement) and list what waits on credit.

Telemetry: at each gate run `node scripts/telemetry.mjs run --project $P`, and record what the
owner did with `node scripts/telemetry.mjs event add --project $P --kind gate|approval|rejection|correction|waiting --note "<their words>"`.
At each gate also ask the owner for one quality tap, 1 to 5, and record it:
`node scripts/telemetry.mjs event add --project $P --kind quality --artifact <id> --score <1-5> --gate <label>`.
The numbers come from the logs and from the owner, never from you (`docs/telemetry.md`).
