#!/usr/bin/env python3
"""Build, check and render a film in DaVinci Resolve Studio from a cut list, without clicking.

  resolve_build.py build  SPEC.json [--comments comments.json]   new project: picture, one track per sound, grades, markers
  resolve_build.py check  SPEC.json                              compare the place, length and file name of every clip with SPEC
  resolve_build.py render SPEC.json --out DIR --name NAME [--preset "H.264 Master"]
  resolve_build.py export SPEC.json --out FILE.otio|.fcpxml|.edl|.drt

SPEC (paths relative to the SPEC file; frames are integers; `out` is the first frame NOT used):
  {"project": "my-film", "timeline": "v1", "fps": 24, "width": 1920, "height": 1080,
   "video":   [{"file": "clips/a.mp4", "in": 0, "out": 72, "at": 0, "track": 1,
                "cdl": {"slope": [1, 1, 1], "offset": [0, 0, 0], "power": [1, 1, 1], "sat": 1}, "lut": "look.cube"}],
   "audio":   [{"name": "narrator", "file": "stems/narrator.wav", "at": 0}],
   "markers": [{"frame": 120, "color": "Red", "name": "c4", "note": "hand beside the keyboard"}]}

Needs DaVinci Resolve STUDIO, running, with Preferences > System > General > External scripting = Local.
Never deletes or replaces a project: an existing project name is refused by `build`.
Guide: docs/davinci-resolve.md
"""
import argparse
import glob
import json
import os
import sys
import time
from pathlib import Path

COLORS = {"Blue", "Cyan", "Green", "Yellow", "Red", "Pink", "Purple", "Fuchsia", "Rose", "Lavender",
          "Sky", "Mint", "Lemon", "Sand", "Cocoa", "Cream"}
BUSY = {"Rendering", "Upload Pending", "Uploading"}


class BuildError(Exception):
    pass


def need(ok, msg):
    if not ok:
        raise BuildError(msg)
    return ok


def is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


# ── the spec: every check that needs no Resolve ─────────────────────────────────────────
def load_spec(path, check_files=True):
    path = Path(path).resolve()
    spec = json.loads(path.read_text(encoding="utf-8"))
    for k in ("project", "timeline"):
        need(isinstance(spec.get(k), str) and spec[k].strip(), f"spec.{k} is required")
    need(isinstance(spec.get("fps"), (int, float)) and spec["fps"] > 0, "spec.fps must be a positive number")
    for k in ("width", "height"):
        need(is_int(spec.get(k)) and spec[k] > 0, f"spec.{k} must be a positive integer")
    need(spec.get("video"), "spec.video is empty")
    spec.setdefault("audio", [])
    spec.setdefault("markers", [])

    def resolve_file(row, key, label):
        need(isinstance(row.get(key), str) and row[key], f"{label}: {key} is required")
        p = (path.parent / row[key]).resolve()
        if check_files:
            need(p.is_file(), f"{label}: file not found: {p}")
        row[key] = str(p)

    ends = {}
    for i, v in enumerate(spec["video"]):
        label = f"video[{i}]"
        resolve_file(v, "file", label)
        v.setdefault("track", 1)
        for k in ("in", "out", "at", "track"):
            need(is_int(v.get(k)) and v[k] >= 0, f"{label}: {k} must be a whole number of frames, 0 or more")
        need(v["track"] >= 1, f"{label}: track starts at 1")
        need(v["out"] > v["in"], f"{label}: out must be after in (out is exclusive)")
        if v.get("lut"):
            resolve_file(v, "lut", label)
        if v.get("cdl"):
            cdl_values(v["cdl"], label)
    for t in sorted({v["track"] for v in spec["video"]}):
        for v in sorted((x for x in spec["video"] if x["track"] == t), key=lambda x: x["at"]):
            need(v["at"] >= ends.get(t, 0), f"track {t}: {Path(v['file']).name} at {v['at']} overlaps the clip before it")
            if t == 1:
                need(v["at"] == ends.get(t, 0), f"track 1: gap from frame {ends.get(t, 0)} to {v['at']}: a gap renders black")
            ends[t] = v["at"] + v["out"] - v["in"]
    for t, end in ends.items():
        need(end <= ends[1], f"track {t} ends at frame {end}, after track 1 ({ends[1]}): track 1 is the length of the film")
    names = set()
    for i, a in enumerate(spec["audio"]):
        label = f"audio[{i}]"
        need(a.get("name") and a["name"] not in names, f"{label}: a unique name is required (one sound per track)")
        names.add(a["name"])
        resolve_file(a, "file", label)
        a.setdefault("at", 0)
        need(is_int(a["at"]) and a["at"] >= 0, f"{label}: at must be a whole number of frames")
    seen = set()
    for i, m in enumerate(spec["markers"]):
        need(is_int(m.get("frame")) and 0 <= m["frame"] < ends[1], f"markers[{i}]: frame is outside the film")
        need(m["frame"] not in seen, f"markers[{i}]: frame {m['frame']} already has a marker (Resolve keeps one per frame)")
        need(m.get("color", "Blue") in COLORS, f"markers[{i}]: color must be one of {', '.join(sorted(COLORS))}")
        seen.add(m["frame"])
    spec["_frames"] = ends[1]
    return spec


def cdl_values(cdl, label="cdl"):
    out = {"NodeIndex": 1}
    for key, name, default in (("slope", "Slope", 1), ("offset", "Offset", 0), ("power", "Power", 1)):
        v = cdl.get(key, [default] * 3)
        need(isinstance(v, list) and len(v) == 3, f"{label}: cdl.{key} needs three numbers (red, green, blue)")
        out[name] = " ".join(str(float(x)) for x in v)
    out["Saturation"] = str(float(cdl.get("sat", 1)))
    return out


def seconds_of(text):
    parts = [float(x) for x in str(text).split(":")]
    s = 0.0
    for p in parts:
        s = s * 60 + p
    return s


def comment_markers(comments, fps, frames, taken=()):
    """`review-v2.mjs comments --json` rows become red markers. A taken frame moves on by one."""
    taken = set(taken)
    out = []
    for c in comments:
        f = round(seconds_of(c["time"]) * fps)
        need(f <= frames, f"comment {c['id']} at {c['time']} is after the end of the film: is it about another version?")
        f = min(f, frames - 1)
        while f in taken and f < frames - 1:
            f += 1
        while f in taken and f > 0:
            f -= 1
        need(f not in taken, "more comments than frames")
        taken.add(f)
        out.append({"frame": f, "color": "Red", "name": str(c["id"]), "note": c["text"]})
    return out


# ── talking to Resolve ──────────────────────────────────────────────────────────────────
def connect(wait_s=60):
    if sys.platform == "darwin":
        api = "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting"
        lib = "/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/fusionscript.so"
    elif os.name == "nt":
        api = os.path.expandvars(r"%PROGRAMDATA%\Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting")
        lib = r"C:\Program Files\Blackmagic Design\DaVinci Resolve\fusionscript.dll"
    else:
        api, lib = "/opt/resolve/Developer/Scripting", "/opt/resolve/libs/Fusion/fusionscript.so"
    os.environ.setdefault("RESOLVE_SCRIPT_API", api)
    os.environ.setdefault("RESOLVE_SCRIPT_LIB", lib)
    sys.path.append(os.path.join(os.environ["RESOLVE_SCRIPT_API"], "Modules"))
    try:
        import DaVinciResolveScript as dvr
    except ImportError as e:
        raise BuildError(f"Resolve's scripting module is not here ({e}). Is DaVinci Resolve Studio installed on this machine?")
    end = time.monotonic() + wait_s
    while True:
        r = dvr.scriptapp("Resolve")
        if r:
            return r
        if time.monotonic() > end:
            raise BuildError("Resolve does not answer. Start it, and check it is the Studio version with "
                             "Preferences > System > General > External scripting using = Local.")
        time.sleep(1)


def open_timeline(resolve, spec):
    pm = resolve.GetProjectManager()
    project = pm.GetCurrentProject()
    if not project or project.GetName() != spec["project"]:
        need(spec["project"] in pm.GetProjectListInCurrentFolder(), f"no project named {spec['project']}: run build first")
        project = need(pm.LoadProject(spec["project"]), "could not open the project")
    for i in range(1, project.GetTimelineCount() + 1):
        t = project.GetTimelineByIndex(i)
        if t.GetName() == spec["timeline"]:
            need(project.SetCurrentTimeline(t), "could not select the timeline")
            return pm, project, t
    raise BuildError(f"no timeline named {spec['timeline']} in {spec['project']}")


def build(resolve, spec):
    pm = resolve.GetProjectManager()
    need(spec["project"] not in pm.GetProjectListInCurrentFolder(),
         f"a project named {spec['project']} exists. Pick another name: this script never replaces a project.")
    project = need(pm.CreateProject(spec["project"]), "could not create the project")
    # The frame rate is locked once a timeline exists, so it comes first.
    settings = {"timelineFrameRate": str(spec["fps"]), "timelineResolutionWidth": str(spec["width"]),
                "timelineResolutionHeight": str(spec["height"])}
    need(project.SetSettings(settings), f"Resolve refused the project settings {settings}")
    pool = project.GetMediaPool()
    items = {}
    for f in dict.fromkeys([v["file"] for v in spec["video"]] + [a["file"] for a in spec["audio"]]):
        # A plain path: the newer [{"FilePath": f}] form returned nothing for a video file in 21.2.2.
        got = pool.ImportMedia([f])
        need(got, f"Resolve cannot read {f}")
        items[f] = got[0]
    timeline = need(pool.CreateEmptyTimeline(spec["timeline"]), "could not create the timeline")
    need(project.SetCurrentTimeline(timeline), "could not select the new timeline")
    start = timeline.GetStartFrame()  # usually 01:00:00:00, not 0: record frames count from here

    while timeline.GetTrackCount("video") < max(v["track"] for v in spec["video"]):
        need(timeline.AddTrack("video"), "could not add a video track")
    for v in sorted(spec["video"], key=lambda x: (x["track"], x["at"])):
        placed = pool.AppendToTimeline([{
            "mediaPoolItem": items[v["file"]], "startFrame": v["in"], "endFrame": v["out"],
            "recordFrame": start + v["at"], "trackIndex": v["track"], "mediaType": 1}])
        need(placed and placed[0], f"not placed: {v['file']} at frame {v['at']}")
        if v.get("cdl"):
            need(placed[0].SetCDL(cdl_values(v["cdl"])), f"grade refused: {v['file']}")
        if v.get("lut"):
            need(placed[0].GetNodeGraph().SetLUT(1, v["lut"]),
                 f"LUT refused: {v['lut']} (copy it into Resolve's LUT folder, then refresh the list)")
    for n, a in enumerate(spec["audio"], 1):
        if timeline.GetTrackCount("audio") < n:
            need(timeline.AddTrack("audio", "stereo"), "could not add an audio track")
        need(timeline.SetTrackName("audio", n, a["name"]), f"could not name the audio track {a['name']}")
        placed = pool.AppendToTimeline([{"mediaPoolItem": items[a["file"]], "recordFrame": start + a["at"],
                                         "trackIndex": n, "mediaType": 2}])
        need(placed and placed[0], f"not placed: {a['file']}")
    for m in spec["markers"]:  # marker frames count from the start of the timeline, not from its timecode
        need(timeline.AddMarker(m["frame"], m.get("color", "Blue"), m.get("name", ""), m.get("note", ""), 1),
             f"marker refused at frame {m['frame']}")
    need(pm.SaveProject(), "could not save the project")
    return check(resolve, spec)


def check(resolve, spec):
    _, project, t = open_timeline(resolve, spec)
    start = t.GetStartFrame()
    wrong = []
    fps = float(project.GetSetting("timelineFrameRate"))
    if abs(fps - spec["fps"]) > 0.01:
        wrong.append(f"frame rate is {fps}, wanted {spec['fps']}")
    for track in sorted({v["track"] for v in spec["video"]}):
        got = [(i.GetStart() - start, i.GetEnd() - start, i.GetName()) for i in t.GetItemListInTrack("video", track)]
        want = [(v["at"], v["at"] + v["out"] - v["in"], Path(v["file"]).name)
                for v in sorted(spec["video"], key=lambda x: x["at"]) if v["track"] == track]
        if len(got) != len(want):
            wrong.append(f"video track {track}: {len(got)} clips, wanted {len(want)}")
        wrong += [f"video track {track}: {g} is not {w}" for g, w in zip(got, want) if g != w]
    for n, a in enumerate(spec["audio"], 1):
        if t.GetTrackCount("audio") < n or t.GetTrackName("audio", n) != a["name"]:
            wrong.append(f"audio track {n} is not named {a['name']}")
        elif [i.GetStart() - start for i in t.GetItemListInTrack("audio", n)] != [a["at"]]:
            wrong.append(f"audio track {n} ({a['name']}) does not start at frame {a['at']}")
    marks = set(int(f) for f in t.GetMarkers())
    wrong += [f"no marker at frame {m['frame']}" for m in spec["markers"] if m["frame"] not in marks]
    need(not wrong, "the timeline differs from the spec:\n  " + "\n  ".join(wrong))
    return {"project": spec["project"], "timeline": spec["timeline"], "frames": spec["_frames"],
            "video_clips": len(spec["video"]), "audio_tracks": [a["name"] for a in spec["audio"]],
            "markers": len(spec["markers"])}


def render(resolve, spec, out, name, preset, limit_s):
    _, project, _ = open_timeline(resolve, spec)
    out = Path(out).resolve()
    wanted = glob.escape(name) + ".*"
    need(not list(out.glob(wanted)), f"{out / name}.* exists: pick another --name")
    presets = project.GetQuickExportRenderPresets()
    need(preset in presets, f"unknown preset {preset}. This Resolve has: {', '.join(presets)}")
    need(project.GetRenderWithQuickExportStatus().get("JobStatus") not in BUSY, "another render is running")
    # Quick export on purpose: Resolve 21.2.2's own guide says AddRenderJob() crashes from a script.
    st = project.RenderWithQuickExport(preset, {"TargetDir": str(out), "CustomName": name, "EnableUpload": False})
    need(st.get("JobStatus") != "Render Failed", f"render did not start: {st}")
    end = time.monotonic() + limit_s
    while (st := project.GetRenderWithQuickExportStatus()).get("JobStatus") in BUSY:
        need(time.monotonic() < end, f"still rendering after {limit_s} s: it goes on in Resolve")
        time.sleep(1)
    need(st.get("JobStatus") == "Render Complete", f"render failed: {st}")
    files = [str(p) for p in out.glob(wanted)]
    need(files, f"Resolve says complete but {out / name}.* is not there")
    return {"files": files, "preset": preset, "status": st}


def export(resolve, spec, out):
    _, _, t = open_timeline(resolve, spec)
    kinds = {".otio": ("EXPORT_OTIO", None), ".drt": ("EXPORT_DRT", None), ".edl": ("EXPORT_EDL", None),
             ".fcpxml": ("EXPORT_FCPXML_1_10", None)}
    out = Path(out).resolve()
    need(out.suffix in kinds, f"--out must end in {', '.join(kinds)}")
    need(not out.exists(), f"{out} exists")
    need(t.Export(str(out), getattr(resolve, kinds[out.suffix][0]), resolve.EXPORT_NONE), "export refused")
    need(out.exists(), "Resolve wrote no file")
    return {"file": str(out)}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["validate", "build", "check", "render", "export"])
    ap.add_argument("spec")
    ap.add_argument("--comments")
    ap.add_argument("--out")
    ap.add_argument("--name")
    ap.add_argument("--preset", default="H.264 Master")
    ap.add_argument("--limit", type=int, default=3600, help="seconds to wait for a render")
    a = ap.parse_args(argv)
    try:
        spec = load_spec(a.spec)
        if a.comments:
            rows = json.loads(Path(a.comments).read_text(encoding="utf-8"))
            spec["markers"] += comment_markers(rows, spec["fps"], spec["_frames"], [m["frame"] for m in spec["markers"]])
        if a.command == "validate":
            res = {"frames": spec["_frames"], "seconds": round(spec["_frames"] / spec["fps"], 3)}
        elif a.command == "render":
            need(a.out and a.name, "render needs --out and --name")
            res = render(connect(), spec, a.out, a.name, a.preset, a.limit)
        elif a.command == "export":
            need(a.out, "export needs --out")
            res = export(connect(), spec, a.out)
        else:
            res = {"build": build, "check": check}[a.command](connect(), spec)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    except (BuildError, OSError, json.JSONDecodeError) as e:
        sys.exit(f"resolve_build: {e}")


if __name__ == "__main__":
    main()
