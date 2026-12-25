# DaVinci Resolve Studio, driven by the agent

Resolve is optional. The scripts in this repository can build and master a film without it. Use it when a person
wants to open the film, move things, grade by eye or hand it to an editor.

Tested on a finished five-minute film with **Resolve Studio 21.2.2 on a Mac**, 2026-12-25: 66 clips, 6 sound tracks and
review markers placed from a cut list in under 5 seconds, no clicks. The render took 34 seconds and had the same
number of frames as the film made by our own scripts, with the picture matching (PSNR median 42 dB, lowest 35 dB).
Windows and Linux paths are in the script but were not tested.

## Which one to use

| You want to | Use |
|---|---|
| Rebuild the same film again and again from a cut list | our scripts (ffmpeg, Remotion, HyperFrames): no app to open |
| Let a person trim, swap or re-time shots with the mouse | Resolve |
| Balance the sound with one fader per voice, music and effect | Resolve |
| See each review comment at its exact frame while fixing it | Resolve (comments become red markers) |
| Match colours between shots by eye, use masks, noise reduction or an HDR finish | Resolve |
| Hand the edit to someone who uses Final Cut, Avid or Premiere | Resolve, or its exports |
| Check a film for mistakes | neither: `review-video.mjs`, `critique-video.mjs`, `director-check.mjs` |

Choose **one place where the edit lives**. As long as nobody has touched the timeline by hand, the cut list decides
and the Resolve project can be rebuilt. After the first manual change the Resolve project decides: never rebuild over
it, and export it (below) so the change is not only inside Resolve.

## What you need

1. **DaVinci Resolve Studio**, the paid version (295 USD once, Blackmagic's price on 2026-12-25). Scripts from outside the app do not work with
   the free version.
2. **Preferences > System > General > External scripting using: Local.** Do not choose Network: it lets other
   computers control the app.
3. Python 3 on the same computer. The script finds Resolve's own module by itself.

Start Resolve normally, or without a window. On a Mac:

```bash
"/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/MacOS/Resolve" -nogui &
```

It answered scripts after about 13 seconds. Tell the person when you start it on their computer, and close it when
you are done. If it is already open, their project may be on screen: ask before you use it.

## Route 1: our script, for building a film

Write the cut list as `resolve.json`:

```json
{
  "project": "my-film v3", "timeline": "v3", "fps": 24, "width": 1920, "height": 1080,
  "video": [
    {"file": "clips/01.mp4", "in": 0,  "out": 72, "at": 0},
    {"file": "clips/02.mp4", "in": 12, "out": 60, "at": 72, "lut": "looks/warm.cube",
     "cdl": {"slope": [1.02, 1, 0.98], "offset": [0, 0, 0], "power": [1, 1, 1], "sat": 0.95}}
  ],
  "audio": [
    {"name": "narrator", "file": "stems/narrator.wav"},
    {"name": "music",    "file": "stems/music.wav"},
    {"name": "effects",  "file": "stems/effects.wav"}
  ],
  "markers": [{"frame": 96, "color": "Green", "name": "chapter 2", "note": "the door opens"}]
}
```

Everything is counted in **frames**, never seconds. `in` and `out` are inside the clip, `at` is the place in the film,
and `out` is the first frame that is *not* used. Use `"track": 2` for a title or picture on top.

```bash
python3 scripts/resolve_build.py validate resolve.json      # no Resolve needed: gaps, overlaps, missing files
python3 scripts/resolve_build.py build    resolve.json --comments comments.json
python3 scripts/resolve_build.py check    resolve.json      # place, length and file name of every clip
python3 scripts/resolve_build.py export   resolve.json --out film.otio   # or .fcpxml .edl .drt
python3 scripts/resolve_build.py render   resolve.json --out output --name my-film-v3
```

- `build` always makes a **new** project. It refuses a name that exists, so it cannot destroy an edit. Put the version
  in the name.
- `check` does not see which part of a source clip was used, or a sound file swapped under the same name. Look at the render for that.
- `--comments` takes the output of `node scripts/review-v2.mjs comments <project> --json > comments.json`. Each comment becomes a red marker with
  its words. Pass the same file to `check`, or it does not check those markers.
- Every sound is a separate, named track. Give it the separate files, never only the finished mix.
- `render` uses one of Resolve's quick-export presets (default `H.264 Master`). A wrong name prints the list. It never uploads.

After a render, compare it with the plan like any other film: duration, `scripts/review-video.mjs`,
`scripts/stray_frame_check.py`, and loudness. A plain sum of the sound tracks has **no final loudness step**, so
expect it to be quieter or louder than a mastered film.

## Route 2: Resolve's own assistant server, for exploring and small changes

Resolve 21 has a built-in MCP server. In the app, **File > Setup AI Assistants** connects it to an agent. Or add it by
hand, here for Claude Code on a Mac:

```bash
claude mcp add resolve -- "/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Applications/ResolveMCP"
```

It can start Resolve, describe a timeline and a grade, return pictures of frames, search the scripting manual and run
Python inside Resolve. Good uses: "show me the frame at each red marker", "what is on track 3?", "copy the grade of shot 4 to
shots 5 to 9".

- Ask it for its built-in guides first (`get_docs`). They match the installed version, which web pages do not.
- `run_script` is restricted. `run_script_unsafe` can touch any file: read the script first, and use it only
  when the restricted one cannot do the job.
- Some optional packages are several gigabytes. Ask before installing one.
- Its changes are not in your cut list. Export the timeline afterwards.

## What a script can do in Studio

These calls are in Blackmagic's scripting reference for 21.2.2. The ones marked with a star were run by us.

- **Edit:** place\* and trim clips, tracks\*, markers\*, transitions, speed, fades, import a timeline (AAF, EDL, XML, FCPXML, DRT, OTIO).
- **Colour:** basic correction (CDL), LUT, apply a saved grade (`.drx`), copy a grade to other shots, colour groups.
- **Studio tools:** Super Scale (enlarge), Magic Mask (cut out a person), stabilise, Smart Reframe (16:9 to 9:16).
- **Sound:** measure and normalise levels, voice isolation, transcribe.
- **Out:** render through quick export\*, export the timeline\*.

Look at every result of an automatic tool at full size. A successful call only means that the tool ran.

**No call found for:** volume curves over time, splitting a clip in place, importing an SRT file, adding colour nodes, or typing the text
of a title. Do these by hand, or prepare them outside: bake the volume curve into the sound file, place two clips
instead of splitting one, and burn in or upload subtitles with the tools in [`youtube-delivery.md`](youtube-delivery.md).

## Traps

| What happens | What to do |
|---|---|
| Resolve crashes on `AddRenderJob()` from a script | Blackmagic's own guide for 21.2.2 warns about it. Use quick export, as our script does. |
| The frame rate cannot be changed | It is fixed once a timeline exists. Set it before importing anything. |
| Every clip lands an hour late, or is refused | A timeline starts at 01:00:00:00. Add `timeline.GetStartFrame()` to positions, but **not** to markers, which count from 0. |
| A clip is one frame short or long | `endFrame` is not included. `startFrame` and `endFrame` only work together. |
| The script stops for ever | A window is open in the app, for example because the timeline name exists. Use new names. |
| A change is lost | Closing a project does not save it. Call `SaveProject()`. |
| A LUT is refused | Copy it into Resolve's LUT folder, call `RefreshLUTList()`, then `SetLUT`. |
| `ImportMedia` returns nothing | In 21.2.2 the documented `[{"FilePath": …}]` form failed for a video file. A plain list of paths worked. |
| The `.fcpxml` export is a folder | That is normal. The file is inside it. |

## Grading in an order that can be repeated

1. Finish the edit first. A grade on a shot that is then cut is wasted.
2. Choose one reference shot per place and grade that one, by eye, with the person.
3. Copy that grade to the other shots of the same place, then correct only what differs.
4. Check skin and white objects side by side, not one shot at a time.
5. Keep a version without the grade. Save the grade as a still (`.drx`) in the project folder, so it can be reused.
