# Image-to-video clips: what fails, what rescues it

How to get usable clips out of an image-to-video (i2v) model, whether an adapter makes the call or a
person makes it by hand in a web app. The figures come from one 5-minute film (65 shots, 69 clips
made, 42 used). About half of the generated shots needed a second or third take, and one multi-room
camera flight used 13 takes. They show scale; they are not thresholds.

Before any clip: check every still against its character sheet (`skills/identity-sheet/SKILL.md`)
and against its neighbours. The model animates what the still shows, mistakes included: a clumsy
hand or an implausible effect in the still gives a clumsy or implausible clip.

## Decide which shots need a clip

Mark every shot clip or still before the batch. Spend generations where someone must act. Scenery, simple
beats and wide shots full of small faces can stay stills with an eased push or pan from the same shot list.

## Pilot first

Make three clips, chosen as the hardest of their kind (a crowd, an object passing something, a close
face), and review them before the batch. If the pilot fails, change the method, not the seed.

## What goes wrong

| Failure | What it looks like | Prevent it with |
|---|---|---|
| People duplicated or added | the same person twice, a stranger at the edge | locked camera, "nobody new enters" |
| People swapped or fading | a face becomes another, someone dissolves | a verified end picture, shorter clips |
| Small/distant faces melting | distant or group faces warp by mid-shot at `768P` | targeted `MiniMax-H3` (non-Turbo) `2K` render + `0.5x` Lanczos downscale (`ffmpeg -y -i clip_2k.mp4 -vf "scale=iw/2:ih/2:flags=lanczos" -c:v libx264 -crf 16 -pix_fmt yuv420p -c:a copy clip_720p_lanczos.mp4`); use only on small-face shots, never upscale melted `768P` |
| Look changes | new hairstyle, borrowed glasses, different clothes | name the feature in the prompt, compare the last frame with the sheet |
| Props appear or vanish | a glass is gone after a hand passes | "every [prop] stays in the hand or on the spot where it is in the start frame" |
| Props move together | lifting one glass lifts the tray and the other glasses | one object, one action; review for physics (below) |
| Room changes | a second door, a different wall, another room | small moves only; never move toward space the still does not show |

## Prompt shape

Use the 5-slot camera block (`skills/camera-movements/SKILL.md`), then the action, then the limits.

A still that only needs a slow push, a pan or a zoom on a detail does not need a video model at all: use a
"Camera on a Still" move from `skills/animation-moves/SKILL.md`. It is free and nothing can drift.

- **Name each visible person and what they do**, including "stays seated". Unnamed people improvise.
- **Say who owns each prop and how many there are**: "there is one [prop], and it stays in her left hand".
- **Say the state of every door, window and lid**: "the door stays fully closed for the whole clip". A door
  left unspecified opened, and extra people came with it.
- **State what must not change**: "The room and its light do not change. Nobody new enters. No text."
- **For a move that must stay whole**: "one continuous shot, no fade, no dissolve, no cut", and
  "people leave only by sliding past the edge of the frame".
- **Never give a size by comparison.** Comparison nouns get drawn: "no bigger than a coin" put a
  coin in the picture. Write "tiny".
- **Bound every small effect** (sparks, steam, a splash): what appears, that it stays tiny, when it is gone
  and what must not happen ("nothing solid falls into the glass, the flame never grows").
- **Shorten after a failure.** One action and the limits work better than a paragraph of detail. Cut
  description, keep the limits.

**Crowded shots: prefer a locked camera and add the push-in in the edit.** Always lock it for a retake, and
from the first take when the move would uncover space the still does not show. Camera moves in full rooms
often made the model invent people or cut them off, though not always: one short, fully specified dolly-in
on a crowded shot was used whole. Twelve faulty shots were retaken with the block below: eleven went into
the film whole and the twelfth after a trim.

```text
Camera: locked tripod, static shot. Movement: none. Speed: none.
Framing: exact starting composition, every person stays whole in frame.
End: the identical framing.
```

With a locked camera, everyone the prompt names must already be in the start picture.

## Rescue order (cheapest first)

1. **Trim.** Move the in-point past the fault or the out-point before it. Two clips with visible
   object errors were saved this way at no cost. Record the clean range of every clip
   (`[file, first_frame, last_frame]`) so the edit can only use that range.
2. **Stretch the clean part**: play it slightly slower, or forwards then backwards when nothing in
   it has a direction (no walking, pouring or speech).
3. **Use a still with a camera move** (`visual.shot.motion`). A film can mix clips and moving
   stills; a good still beats a faulty clip.
4. **Fix the still**, then regenerate with a shorter prompt and a locked camera.
5. **Retake as is** only when the fault looks random. Three takes is the ceiling
   (`scripts/take-record.mjs`).

Keep every rejected take, with its reason. Someone will ask why a shot changed, and rejected takes
are the material for a making-of (`skills/making-of/SKILL.md`).

## Long moves: chain short clips

A 10-second move with only a first and last picture failed twice: the model invented the middle and
replaced the main object. What worked was four clips of 4 to 7 seconds:

1. Cut the path into segments, each with a **verified picture at both ends**. The end picture must be
   a true continuation of the start (same people, same object, reachable by the camera). If it is
   not, the model dissolves between the two. The blockout set gives these pictures
   (`docs/blockout-set-route.md`).
2. Start each clip from the **last clean frame** of the one before.
3. Join by frame number, not by seconds. A blend of about 10 frames hides a small mismatch.
4. Even out the speed at the end: the camera nearly stops at each join until the segments are
   re-timed together.

## Review every clip

Use a dense sheet of 12 to 16 frames per clip, next to the start picture, the prompt and the character
sheets. Look twice, because one pass misses what it is not looking for:

- **Pass 1, people:** count them in the first, middle and last frame; faces, hair, glasses, clothes.
- **Pass 2, objects only:** what is held, by whom, what lifts, what vanishes. On 31 clips already
  accepted, this second pass found two more errors.

Ask someone who did not make the clip to challenge the verdicts. Compare each clip's first frame
with the current still as well: a still corrected after the clip was made leaves a stale clip behind.

**Say how it was checked.** "Checked in still frames" and "watched at normal speed with sound" are
different claims. Frames do not show jerky motion or a bad join; a person has to watch the film.

## Making clips by hand in a web app

A subscription may include clips that an API would bill for. The person at the keyboard then needs a
kit, not a chat message:

```text
clips-to-make/
  00-index.md              one line per shot: length, what to upload, done or not
  01 - <shot-id> <title>/
    1 START FRAME.jpg
    2 END FRAME.jpg        only when the shot needs one
    prompt.txt             the exact text to paste; keep the old one as prompt-take1.txt
```

- **Write for the operator's own machine and browser.** Ask which ones before giving a command or a link.
- **Ask for "no music" and name the sounds wanted** when the clip comes with audio: it is one mixed track, so
  music inside it blocks reuse of every other sound (`skills/quality-rules/SKILL.md`, section 4).
- **List what only a person can do** before starting: sign-in, captcha, the system file window, save prompts.
- **Write the settings once** at the top of the index: model, aspect, length, one output per run.
- **Before the first run,** check the signed-in account and the cost shown on the button. Credits
  were spent on the wrong account once.
- **Test one shot end to end** (upload, generate, download, check) before the rest. Then batch the
  uploads and the downloads: those are the slow human steps.
- **Know what the mode accepts.** Some apps take a start frame or character references, not both. Keep the
  start frame, which protects the layout, and compare the clip with the sheets afterwards.
- **Name what comes back** `<shot-id>-t<N>.mp4` and never overwrite a take. Check size and length with
  `ffprobe` or `node scripts/accept-clip.mjs --clip <file>`, then log shot, take, cost and verdict
  (`scripts/take-record.mjs`).
- **A retake list names only the shots that changed**, each with its new prompt.
- **Copy prompts, start pictures and clips to the project archive the same day**, not at the end.
- Never work around a sign-in page or captcha; it goes to the person.

**Record what each generation received**: start picture, end picture, references, video. A render or
sheet that was not attached guided nothing, however often the prompt mentions it.
