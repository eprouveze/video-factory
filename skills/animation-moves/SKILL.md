---
name: animation-moves
description: 39 named animations for rendered video in 9 categories (entrances, exits, text, emphasis, comparison, data and diagrams, screens and code, transitions, camera on a still), each with what it says to the viewer, timing, reading hold and a ready recipe for Remotion, HTML or Python. Use when a scene is drawn or animated in code, when a still needs movement in the edit, or when filling scene.animations and transition_in. Not for websites or apps, and not for the camera inside a generated clip (camera-movements).
allowed-tools: Read, Write, Edit, Bash
metadata:
  author: Emmanuel Prouvèze
---

# Animation Moves: 39 Named Animations for Rendered Video

`skills/camera-movements` answers "how does the camera move in this generated clip". This skill answers the
other half: **how does something that we draw move**. Text, charts, diagrams, interfaces, code, comparisons,
the join between two scenes, and a flat picture that needs life.

Every entry has a name, a meaning, limits, numbers, and code that draws it. The catalogue is
[`animations.json`](animations.json). Ask for a move by name and the same picture comes out of the Remotion
compositor, a standalone HTML page and a HyperFrames project, because all three run the same drawing code.

> **Attribution.** Several principles here (one lead per moment, uneven stagger, overlap before sequence,
> exits simpler than entrances, choosing the curve by what the motion does) come from Emil Kowalski's
> MIT-licensed web animation skills ([github.com/emilkowalski/skills](https://github.com/emilkowalski/skills)).
> They were re-thought for film, where nobody hovers, clicks or interrupts. The catalogue, the numbers, the
> code and the text are original work for Video Factory.

---

## 1. When to use this skill, and when not

**Use it** when you plan or build:

- a scene with `visual.source: "code"`, or any drawing over a photo or a clip;
- `scene.animations[]`, `scene.transition_in`, or the entrance of a `scene.graphics[]` panel;
- a HyperFrames or plain HTML page that will be rendered to frames;
- a still picture that must hold the screen for some seconds.

**Do not use it for:**

| You want | Use instead |
|---|---|
| The camera to travel inside a **generated** clip, with real depth | `skills/camera-movements` (`visual.shot.move`) |
| Motion on a **website or an app** (hover, menus, page transitions, reduced motion, 60 fps) | A web motion skill. In a setup that has them: `/animate`, `/choreograph`, `/animation-performance`, `/gsap-*`. Their timings are for a person who is waiting; these are for a person who is listening. |
| Speech, lips, a person walking | A clip provider |
| The words the voice is saying, all the way through | `captions` |

**The border with camera-movements.** Ask who makes the pixels. If a video model has to invent what the
camera sees next, it is a camera movement: it goes in the prompt, it costs money, and it can go wrong. If
the picture exists already and we only slide, scale or layer it in the edit, it is a move from this
catalogue (`ken-burns`, `parallax-layers`, `zoom-to-detail`): free, exact and repeatable. A shot gets one or
the other. A Ken Burns push on top of a generated dolly makes two cameras fight.

---

## 2. How to choose

1. **Write the sentence the motion must say**, before you look at the table. "This number is huge." "It used
   to be that." "Look at this corner." If you cannot write one, the scene needs no animation: cut to it.
2. **Find that sentence in the column "It says to the viewer"** (section 7). Do not choose by look.
3. **Read "Not for".** It is there because the move is often chosen for that by mistake.
4. **Take the default numbers.** They are set for 24 and 30 fps film. Change one only with a reason you can
   write down.
5. **Tie it to a word** (section 3). An animation without a word is decoration.

### Grey boxes first, Blender only for depth or physics

**1. Make the grey-box version in the final tool.** Before you build a 2D animation for real, make it with
plain rectangles in place of the pictures: same code, same timing library, real timing, real narration or
music, low resolution. **Watch it in motion**, with the sound on, not as still frames. Judge three things:
the rhythm, the order in which things arrive, and whether there is time to read. Fix those while a change
costs nothing. Then put the real pictures into the same code. Nothing is thrown away.

```bash
# the whole film (Remotion compositor): half size, boxes for pictures and clips, everything else real
node scripts/render-manifest.mjs <project> --grey-box
# one move, as a page to open in a browser
node scripts/animation-move.mjs build --move zoom-to-detail --target html --grey-box --out zoom.html
```

It works before any picture exists: a planned scene shows its `visual_brief` on the box. If the narration is
recorded, the words fall where they will fall in the film; if not, they are spread evenly, so judge the
rhythm again after `produce`. The sound inside a clip is not in this version.

**2. Do not prototype flat 2D motion in Blender.** Code already puts everything in an exact place, and the
fonts, the layout and the timing curves would have to be made again in the final tool.

**3. Go to Blender when the "2D" animation has one of these:**

| It has | For example |
|---|---|
| Depth | A camera that travels through layers, cards that turn, things that overlap or cast shadows on each other |
| Physics | Something falls, bounces, folds or pours |
| Hand-drawn characters | Grease Pencil |
| An AI video tool as the next step | A rough Blender move guides the clip, best through its first and last frames (`docs/blockout-set-route.md`) |

Why the difference: a 3D blockout helps because image models do not keep positions in space from one
picture to the next. A flat drawing made in code does not have that problem.

### Restraint

The same as for the camera:

- **One lead per moment.** Two things that move at once share the attention, and the viewer keeps neither.
  A second element may move only if it is quieter and marked `role: "support"`.
- **At most three animations in a scene.** Often one is enough.
- **A plain cut is the default join.** Choose one transition for the film, and at most one more for its
  chapters.
- **Leave at the speed of indifference.** An exit is shorter and simpler than the entrance. At the end of a
  scene there is none: the cut takes everything away.
- **Showpieces are rare.** `stamp-land`, `zoom-through`, `parallax-layers`: once or twice a film.

---

## 3. Timing rules for film

**The voice leads.** Read the time from `word_timings` through an anchor, never from a stopwatch.

| Field | Meaning |
|---|---|
| `anchor` | The spoken word (or short phrase) that starts the animation. Before the audio exists, words are spread evenly over the scene; after `produce`, the real times are used, with no edit to the plan. |
| `cue: "start"` | Begin on the word. Right for text and drawings: the eye arrives as the ear does. |
| `cue: "land"` | Be at rest on the word. Right for a thing that hits or points. `arrow-point` does this by default. |
| `item_anchors` | One word per later beat, in the order they are said: each item, step, version, line or comment; or the moment of the mark, swap, wipe, zoom or tap. `null` keeps the default gap for one item. |
| `at_ms` | Milliseconds from the scene start, for scenes with no narration. |
| `hold_ms` | Time from the **start** of the animation until it leaves, entrance included. Leave it out to keep the drawing to the end of the scene. With `exit`, the way it leaves. |

**Reading time counts from the moment the text is at rest.** On-screen text stays readable at least 2.5 s
after it settles, more if it is long: words divided by 3, plus 1 second. While a list builds, the items
already up are being read, so that time counts for them; the last item still gets its 2.5 s. The validator
does this sum for you. A picture-only move has its own minimum in `min_hold_ms`.

**Frame 0 is finished.** The first frame is the thumbnail. An animation that starts in the first 100 ms of
the film is drawn complete and still from frame 0. To show the movement itself, start it later, over
something that is already on screen.

**Curves.** Pick by what the motion does, not by taste:

| Motion | Easing | Why |
|---|---|---|
| Something arrives | `out-cubic`, or `out-quint` for a large title | Fast start, soft landing: it is there before the word is over |
| Something moves from A to B while we watch | `in-out-cubic` | It starts and stops like an object |
| Something leaves | `in-cubic` | It picks up speed and is gone |
| A slow mix or a breath | `in-out-sine` | No visible start |
| An object is put down | `out-back` | About 5 percent past its size, then back. Objects only, never text to read |
| Typing, or a steady drift for a whole shot | `linear` | A machine or a camera, not a hand |

**Length.** Most moves take 300 to 600 ms: 7 to 14 frames at 24 fps, 9 to 18 at 30. Under 4 frames is a
jump. Past 800 ms the viewer waits, unless the path is the message (a line that draws, a wipe, a zoom).

**Stagger.** Items of a group start one after the other and overlap. Each gap is shorter than the one before
(factor 0.86, whole wave under 0.9 s), so the group reads as one wave with a leader. Even gaps read as a
machine. This is for groups that are taken in at once (`list-wave`, `mask-reveal`). Moves that are read one item
at a time (`step-chain`, `version-stack`, `code-reveal`, `comment-cards`) do not overlap: the next item waits
until the one before is at rest. When each item has its own spoken word, `item_anchors` replaces both.

**Time, not frames.** Every position is computed from the time, never from the frame before. A renderer asks
for frames in any order. No CSS transitions, no `setTimeout`, no random numbers without a fixed seed.

**Safe zones.** Drawn content stays inside x 120 to 960 and y 260 to 1440 in 9:16 (on 1080 x 1920), and
leaves the top for the through-line and the bottom for the captions in 16:9. `region` picks a part of that
area: `full`, `upper`, `lower`, `left`, `right`. Do not use `left` and `right` in 9:16; they are too narrow.

**In 9:16, draw over a picture.** The plain stage suits a diagram on a wide screen. On a phone, a dark and
mostly empty frame looks broken, even when every check passes.

---

## 4. In the manifest

Named animations render in the Remotion compositor (`compositor: "remotion"`, the default). On a plain stage:

```json
{
  "id": "s2",
  "tts_script": "Mix it, let it rest, shape it, bake it. The waiting does most of the work.",
  "visual": { "source": "code", "component": "AnimationStage" },
  "animations": [
    {
      "move": "step-chain",
      "anchor": "mix",
      "item_anchors": ["mix", "rest", "shape", "bake"],
      "props": { "steps": ["Mix", "Rest", "Shape", "Bake"] }
    }
  ]
}
```

The second sentence is there for the eye: the last box needs 2.5 s on screen after "bake".

`AnimationStage` is an empty stage in the brand's background colour. Over an `image` or a `clip`, the same
block draws on the picture and brings a dark panel, so text never depends on what is behind it.

Two drawings one after the other in the same scene:

```json
"animations": [
  { "move": "scale-settle", "at_ms": 0, "props": { "text": "Goal: 75%" }, "hold_ms": 3000, "exit": "shrink-to-corner" },
  { "move": "line-draw", "at_ms": 3600, "region": "lower", "props": { "unit": "%", "points": [{ "label": "Mon", "value": 40 }, { "label": "Tue", "value": 75 }] } }
]
```

Pointing at a detail of a picture. `at` is a fraction of the **picture**, and `image_size` is its pixel size,
so the mark stays on the detail when the crop changes from 16:9 to 9:16:

```json
{ "move": "zoom-to-detail", "item_anchors": ["signature"],
  "props": { "image": "assets/contract.jpg", "image_size": [3000, 2000], "at": { "x": 0.62, "y": 0.8, "w": 0.2, "h": 0.1 } } }
```

A transition belongs to the scene that comes in:

```json
"transition_in": { "move": "push-slide", "direction": "left" }
```

It plays inside the first moments of that scene, over the frozen last frame of the scene before. The cut
stays on its beat, the film keeps its length, and the sound is not touched. Nothing may start to move under
it.

Six slugs in the catalogue are drawn by `scene.graphics[]` and two by `visual`. They are listed so that you
choose from one place; `build --target manifest` prints the right field. A graphic alone on the `AnimationStage`, in
`slot: "center"`, is drawn large in 16:9; elsewhere it stays a small panel.

**What the validator checks** (`node scripts/validate-manifest.mjs <project>`): unknown names, missing props,
a mark that is not in its text, anchors that are never said, reading time after rest, two leads at the same
moment, two drawings in the same place, captions doubled by `kinetic-caption`, details outside the phone safe
zone, transitions on the first scene, too long, too many kinds, or with something moving under them. A
manifest that uses none of these fields gets exactly the result it had before.

---

## 5. Command line

```bash
node scripts/animation-move.mjs list
node scripts/animation-move.mjs list --category "Emphasis"
node scripts/animation-move.mjs get arrow-point          # id, slug, name or alias: "arrow" works

# a block for manifest.json (the default target)
node scripts/animation-move.mjs build --move highlight-sweep --anchor "flavour" \
  --props '{"text": "Most of the flavour is made at night", "mark": "at night"}'

# a snippet for a custom Remotion component
node scripts/animation-move.mjs build --move list-wave --target remotion

# a page that plays by itself: open it in a browser, or capture it frame by frame
node scripts/animation-move.mjs build --move before-after-wipe --target html --format 9:16 --out wipe.html

# the curve as a Python function, for ffmpeg, Blender or Resolve scripts
node scripts/animation-move.mjs build --move rise-in --target python --fps 24
```

**See them all.** `node scripts/animation-demo.mjs` renders one scene per entry and a contact sheet. It needs
the packages in `remotion/`; it makes no paid call. `--only arrow-point,word-swap` renders a few.

---

## 6. In your own code

| Where | What |
|---|---|
| Timing maths | `scripts/lib/motion.mjs`: `ease`, `progress`, `staggerOffsets`, `landOn`, `msToFrames`. No dependencies, safe in Remotion, Node and the browser |
| The same maths in Python | `scripts/motion_easing.py`: `ease`, `progress`, `stagger_offsets`, `land_on`. A test holds the two to the same numbers |
| Grey boxes | `scripts/lib/grey-box.mjs`: `greyBoxManifest`, `greyBoxAnimation` |
| Drawings | `scripts/lib/animation-draw.mjs`: time in, element tree out |
| When things start | `scripts/lib/animation-schedule.mjs`: anchors, cues, rest time |
| Remotion | `remotion/src/Animations.tsx`: `<AnimationMove>`, `<SceneTransition>` |
| HTML and HyperFrames | The page has `window.VFMotion.seek(seconds)`, listens to `hf-seek`, and registers a paused timeline when GSAP is loaded before it |

The formulas, with `k` from 0 to 1:

```text
out-cubic     1 - (1 - k)^3
out-quint     1 - (1 - k)^5
in-cubic      k^3
in-out-cubic  k < 0.5 ? 4 k^3 : 1 - (2 - 2k)^3 / 2
in-out-sine   (1 - cos(pi k)) / 2
out-back      1 + 2.2 (k - 1)^3 + 1.2 (k - 1)^2
```

In GSAP these are `power2.out`, `power4.out`, `power2.in`, `power2.inOut`, `sine.inOut` and `back.out(1.2)`.

**Adding a move.** Draw it in `MOVES`, add its entry with an example, run the demo with `--only <slug>`, and
look at the frames. A move that you cannot show does not go in the catalogue.

---

## 7. The catalogue

"At rest" is the shortest time the result must stay on screen once it stops moving; long text needs more
(section 3).

### Entrances (4): how something arrives

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `E1` | `rise-in` | Here is the next thing. Neutral and calm; it adds no opinion of its own. | The default arrival for a headline, a claim or a definition. Use it when you have no stronger reason to pick another entrance. | The words are a punchline or a number that should hit; use stamp-land or number-count. Not for five lines in a row: that is list-wave. | 500 ms, `out-cubic`; at rest 2.5 s | `animations[]` |
| `E2` | `scale-settle` | This object has been put on the table. It has weight and it is staying. | One self-contained thing: a price, a badge, a product shot, a single card. | Running text or lists: growing letters are hard to read. Not on a full-frame picture; use ken-burns. | 420 ms, `out-back`; at rest 2.5 s | `animations[]` |
| `E3` | `mask-reveal` | A title is being unveiled. Confident, a little formal. | Chapter titles and openings of two or three short lines, set large. | Lines longer than about five words, or body text. More than once per chapter it becomes a tic. | 620 ms, `out-quint`, 130 ms between items; at rest 2.5 s | `animations[]` |
| `E4` | `list-wave` | These belong together, and the first one matters most. | Two to five short parallel items. Name them in the narration and give item_anchors so each one arrives on its word. | More than five items (split the scene), or items that are really steps; use step-chain. | 450 ms, `out-cubic`, 160 ms between items; at rest 2.5 s | `animations[]` |

### Exits (3): how it leaves, inside a scene; set with `exit` and `hold_ms`

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `X1` | `fade-out` | That point is made. Nothing more to see here. | The default way to clear one drawing before the next one in the same scene. | At the end of a scene: the cut already removes everything. | 220 ms, `in-cubic` | `exit` |
| `X2` | `lift-out` | We move on, in the same direction as before. | Clearing something that arrived with rise-in or list-wave when the next item rises into the same place. | The next element comes from the side; then opposite directions fight. Not for whole scenes. | 260 ms, `in-cubic` | `exit` |
| `X3` | `shrink-to-corner` | Keep this in mind while I show you what follows from it. | The next drawing depends on this one: a formula, a goal, the question being answered. It stays, small, to the end of the scene. | You will never point back to it. Then it is clutter; use fade-out. | 550 ms, `in-out-cubic` | `exit` |

### Text (5): words and numbers

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `T1` | `typewriter` | Someone is writing this right now: a question, a prompt, a message. | Text that a person would really type: a search, a chat prompt, a short note. Aim for under 60 characters. | Text nobody types (a title, a quote from a book): the viewer waits for letters for no reason. For shell sessions use the terminal graphic. | 22 characters a second; at rest 2.5 s | `animations[]` |
| `T2` | `highlight-sweep` | In this sentence, these are the words that count. | A quote or a clause the viewer must read in full, with one phrase to remember. Sweep on the spoken word (item_anchors). | The sentence has two or more phrases to mark, or it is so short that the whole line is the point. | 480 ms, `in-out-cubic`; at rest 2.5 s | `animations[]` |
| `T3` | `kinetic-caption` | Listen to this line. The words arrive as they are said. | One key sentence with no other picture. It follows word_timings when text repeats the narration word for word. Set captions to none on that scene. | The scene already shows captions: two moving copies of the same words. Not for a whole video. | 200 ms, `out-cubic`; at rest 2.5 s | `animations[]` |
| `T4` | `word-swap` | You thought it was this. It is that. | A correction or a reframing that turns on one word. | The old wording must stay visible to compare; use cross-out. Not for more than one swap in a sentence. | 450 ms, `in-out-cubic`; at rest 2.5 s | `animations[]` |
| `T5` | `number-count` | This quantity is big, or it changed. | A number whose size is the message. Start from a real earlier value when there is one, not always from zero. | Dates, version numbers, phone numbers, or small counts such as 3: rolling through values means nothing there. | 700 ms, `out-cubic`; at rest 2.5 s | `graphics[]` `counter` |

### Emphasis (7): pointing at one thing

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `M1` | `circle-mark` | Look exactly here. A person is pointing with a pen. | One word in a line (text and mark), or one detail of a picture (image, image_size and at). | The detail is too small to see even when circled; use zoom-to-detail. One circle at a time. | 520 ms, `in-out-cubic`; at rest 1.5 s | `animations[]` |
| `M2` | `underline-draw` | Yes, this. Lighter than a circle, closer to agreement than to alarm. | The key phrase of a sentence that is already on screen, drawn as the voice says it. | Text at the bottom of the frame, next to the captions. Never together with highlight-sweep in one sentence. | 420 ms, `in-out-cubic`; at rest 2.5 s | `animations[]` |
| `M3` | `arrow-point` | That thing there has a name, and this is it. | Naming one part of a photo, a map or a screenshot. The arrow tip lands on the spoken word. | Three or more parts to name: show them one scene at a time, or draw the diagram instead. | 520 ms, `out-cubic`; at rest 2.5 s | `animations[]` |
| `M4` | `cross-out` | This is wrong, and you should see that it was there. | A myth, an old price, a rejected option. Follow it with the right answer in the same panel (replace). | Mocking a person or a named competitor. Not when the viewer never believed the crossed-out thing. | 450 ms, `linear`; at rest 2.5 s | `graphics[]` `strike` |
| `M5` | `stamp-land` | Verdict. The question is closed. | One short verdict of one to three words, with a hit in the sound design on the same frame. | More than once in a minute. A second stamp makes the first one a decoration. | 220 ms, `linear`; at rest 2.5 s | `graphics[]` `stamp` |
| `M6` | `zoom-to-detail` | You have seen the whole. Now see the part that decides it. | A screenshot, map, document or photo where the point is small. The whole picture shows first so the viewer knows where they are. | The source is too soft: the zoomed crop needs its own pixels (picture width at least the frame width times the zoom). | 900 ms, `in-out-cubic`; at rest 2 s | `animations[]` |
| `M7` | `spotlight-dim` | Forget the rest for a moment. | A busy picture or interface where the detail is large enough to read at its real size. | A dark picture: dimming it further shows nothing. Use circle-mark there. | 500 ms, `in-out-cubic`; at rest 1.5 s | `animations[]` |

### Comparison (4): two or more states

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `C1` | `before-after-wipe` | Same place, same framing. Watch what changed. | Two pictures with identical framing where the difference is visible at a glance. | The framing differs, or the change is a feeling and not something you can see; use side-by-side. | 1100 ms, `in-out-cubic`; at rest 1.8 s | `animations[]` |
| `C2` | `side-by-side` | Here are two options. This one wins, or: you choose. | Two alternatives that need words. The second pane arrives when the voice reaches it; winner dims the other. | Three or more options, or differences spread over many attributes: that is a table, and a table is a poor film scene. | 480 ms, `out-cubic`; at rest 2.5 s | `animations[]` |
| `C3` | `cross-dissolve` | Time passed, or: one thing slowly became the other. | Gradual change with matching framing: a season, a proof, an ageing wall. | The viewer must spot the difference: half-mixed pictures hide it. Use before-after-wipe. | 1400 ms, `in-out-sine`; at rest 1.8 s | `animations[]` |
| `C4` | `version-stack` | It took several tries. The last one rests on the others. | Drafts, prototypes or releases, two to four of them, in order. | The versions must be compared with each other: older ones are covered. Use side-by-side. | 520 ms, `out-cubic`, 1100 ms between items; at rest 2.5 s | `animations[]` |

### Data & Diagrams (5): quantities, order and time

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `D1` | `line-draw` | Follow the trend. It ends here. | One series over time, up to about eight points. The last value appears as the line reaches it. | Several series, or a story about single values and not about the direction; use bar-growth. | 1300 ms, `in-out-cubic`; at rest 2.5 s | `animations[]` |
| `D2` | `bar-growth` | Compare these sizes. | Two to five categories on one scale that starts at zero. Accent the one bar the sentence is about. | Values that are nearly equal: growing bars promise a difference that is not there. | 500 ms, `linear`, 180 ms between items; at rest 2.5 s | `graphics[]` `bar` |
| `D3` | `step-chain` | This leads to that. Order matters. | A process of three to five steps. Give item_anchors so each box arrives on its word; the arrow draws just before its box. | Items with no order (list-wave), or branches and loops: draw a real diagram. | 420 ms, `out-cubic`, 650 ms between items; at rest 2.5 s | `animations[]` |
| `D4` | `timeline-travel` | These moments are connected, and time runs this way. | Three to five dated events. | The gaps between dates are the story: this line spaces its points evenly. | 900 ms, `linear`; at rest 2.5 s | `graphics[]` `timeline` |
| `D5` | `checklist-tick` | Done, done, done. Progress you can count. | Conditions that are met, or a recap of what was covered. | Items that are not finished, unless done is set to false on them: a tick is a claim. | 200 ms, `linear`, 300 ms between items; at rest 2.5 s | `graphics[]` `checklist` |

### Screens & Code (5): interfaces, code and logs

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `S1` | `code-reveal` | It is built like this, one line at a time. | Up to ten short lines, revealed at the pace of the explanation. | Code the viewer should copy: link to it. Not for a file that already exists; show it whole and use line-focus. | 300 ms, `out-cubic`, 320 ms between items; at rest 2.5 s | `animations[]` |
| `S2` | `line-focus` | You can ignore the rest of this file. | Pointing at one line, or a run of lines, in code or a config that is already on screen. | The lines to compare are far apart; use two scenes. | 420 ms, `in-out-cubic`; at rest 2.5 s | `animations[]` |
| `S3` | `log-scroll` | A lot happened here. Only the last line matters. | Showing volume or effort: a long run, hundreds of checks, a long history. The final line stops and is readable. | The viewer must read the lines; use code-reveal or the terminal graphic. | 2200 ms, `out-cubic`; at rest 2.5 s | `animations[]` |
| `S4` | `comment-cards` | Real people answered, one after the other. | Two or three short comments, quoted word for word from a real source. | Invented reactions. Not for a dialogue between two people; use the chat graphic. | 380 ms, `out-cubic`, 900 ms between items; at rest 2.5 s | `animations[]` |
| `S5` | `cursor-tap` | You do this one thing, and this happens. | The single action of a product step. The tap lands on the verb (item_anchors) and the button changes state. | A path of many clicks, or a real screen you could record: a recording is more honest. | 800 ms, `in-out-cubic`; at rest 2.5 s | `animations[]` |

### Transitions (4): between two scenes; set with `transition_in` on the incoming scene

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `N1` | `push-slide` | Next page of the same story. | Between two scenes that are steps of one sequence. Keep one direction for the whole film. | A change of place or subject: use colour-dip, or simply cut. | 420 ms, `in-out-cubic` | `transition_in` |
| `N2` | `panel-wipe` | New chapter, same author: the brand colour crosses the frame. | Chapter changes in a branded film, two or three times at most. | Between scenes of the same thought, or in a film with a quiet tone. | 500 ms, `in-out-cubic` | `transition_in` |
| `N3` | `colour-dip` | Breathe. We are somewhere else, or it is later. | A real jump in time or place, usually with a short silence. | As the default join: a film that keeps blinking feels slow. Never on the first scene (frame 0 is the thumbnail). | 500 ms, `in-out-sine` | `transition_in` |
| `N4` | `zoom-through` | We go inside what you were just looking at. | The next scene is a part, a cause or a close view of the last one. | The two scenes are not inside each other. Once or twice per film. | 480 ms, `in-out-cubic` | `transition_in` |

### Camera on a Still (2): moving a flat picture; no new pixels are made

| ID | Slug | It says to the viewer | Use it for | Not for | Timing | Field |
|---|---|---|---|---|---|---|
| `K1` | `ken-burns` | Look at this picture for a while. It is alive enough to hold you. | A photograph or a generated still that fills the frame. Set visual.shot.motion; two stills in a row never use the same one. | Screenshots with text to read (they swim; use zoom-to-detail), or a shot where people must really move: that is a generated clip with a move from camera-movements. | the whole shot | `visual.shot.motion` |
| `K2` | `parallax-layers` | There is depth here. You are in front of a place, not a print. | One or two showpiece stills, cut into two or three planes, with the title between them. | Subjects that touch every plane (a crowd, a tree in front of a face): the cut edges show. Not on more than a few shots. | the whole shot | `parallax-2.5d` |

---

## 8. Mistakes seen often

- **Real pictures before the rhythm works.** Make the grey-box version first (section 2).
- **Everything fades up.** One entrance for the whole film is a template, not a choice. The variety gate
  counts named animations as kinds.
- **The animation is still building when the scene ends.** The last item needs its reading time too.
- **A bounce on a sentence.** `out-back` is for objects.
- **A mark on a moving picture.** A Ken Burns still slides under a circle that stays put. Give the animation
  its own `image`.
- **Highlight plus underline plus circle** in one sentence. Choose one mark.
- **Motion on the word before the word.** If the arrow lands early, the viewer looks for what they have not
  been told yet. Use `anchor`, not a guess in milliseconds.
- **A still, plain stage.** `scripts/review-video.mjs` marks every stretch over 2.5 s in which nothing moves,
  and a text that rests long enough to be read on an empty background is exactly that. Do not wiggle the text
  to please the check. Put a picture with a slow camera move behind it, let `item_anchors` bring the items in
  with the voice, or cut to the next scene once the reading time is over. Where the still is deliberate (an
  end card, a line to think about), keep it and say so in the review.
- **Count-up on a small number.** "3 reasons" does not roll.
- **Invented comments** in `comment-cards`. Quote real ones, word for word, or use another move.
