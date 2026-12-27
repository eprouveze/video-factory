#!/usr/bin/env python3
"""Upload a film to YouTube (private by default), optionally with a thumbnail and a caption track.

  yt_upload.py VIDEO.mp4 --title T [--description-file F] [--privacy private|unlisted|public]
               (--srt F.srt [--srt-lang en] [--srt-name Lyrics] | --no-captions REASON) [--thumbnail F.jpg]
               [--channel-id UC...] [--srt-allowlist FILE]
  yt_upload.py --only-caption VIDEO_ID --srt F.srt     (add a caption track to an existing video)
  yt_upload.py --only-thumbnail VIDEO_ID --thumbnail F.jpg
  yt_upload.py --update VIDEO_ID [--privacy private|unlisted|public] [--title T] [--description-file F] [--apply]
               (change an existing video; without --apply it only shows what would change)

Credentials come from the environment, never from arguments or the repo:
  YOUTUBE_OAUTH_CLIENT_JSON_FILE   path to the OAuth client JSON (see yt_auth.py)
  YOUTUBE_OAUTH_REFRESH_TOKEN      refresh token written by yt_auth.py
  YOUTUBE_CHANNEL_ID               optional; same as --channel-id
With a channel id, the token is checked against it and the upload is refused on a mismatch.
The default privacy is "private": publishing is a separate human decision (--privacy public).
A film upload needs --srt: without a caption file YouTube guesses the words and misspells names.
Pass --no-captions "no speech or song" only when that is true.
--srt-allowlist FILE: a text file with one allowed subtitle path per line; any other --srt is
refused (guards against uploading the wrong subtitle version). Category Music, not made for kids,
synthetic media declared (--not-synthetic to turn that off). Resumable upload, 64 MB chunks.
No token is ever printed. Stdlib only.
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


def need(k):
    v = os.environ.get(k)
    if not v:
        sys.exit(f"{k} is not set")
    return v


def req(url, data=None, headers=None, method=None):
    r = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        return urllib.request.urlopen(r, timeout=600)
    except urllib.error.HTTPError as e:
        sys.exit(f'HTTP {e.code} on {url.split("?")[0]}: {e.read().decode()[:600]}')


ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
ap.add_argument("video", nargs="?")
ap.add_argument("--title", default="")
ap.add_argument("--description-file")
ap.add_argument("--privacy", choices=["private", "unlisted", "public"], help="default for an upload: private")
ap.add_argument("--category-id", default="10")
ap.add_argument("--not-synthetic", action="store_true", help="do not declare synthetic media")
ap.add_argument("--srt")
ap.add_argument("--srt-lang", default="en")
ap.add_argument("--srt-name", default="", help="track label; empty shows the plain language name")
ap.add_argument("--no-captions", metavar="REASON", help="upload a film without a caption file, and say why")
ap.add_argument("--srt-allowlist")
ap.add_argument("--thumbnail")
ap.add_argument("--only-thumbnail", metavar="VIDEO_ID")
ap.add_argument("--only-caption", metavar="VIDEO_ID")
ap.add_argument("--update", metavar="VIDEO_ID", help="change privacy, title or description of an existing video")
ap.add_argument("--apply", action="store_true", help="with --update: make the change instead of only showing it")
ap.add_argument("--channel-id", default=os.environ.get("YOUTUBE_CHANNEL_ID"))
a = ap.parse_args()
if sum(map(bool, (a.video, a.only_caption, a.only_thumbnail, a.update))) != 1:
    ap.error("give exactly one of: a video path, --only-caption, --only-thumbnail, --update")
if a.update and not (a.privacy or a.title or a.description_file):
    ap.error("--update needs --privacy, --title or --description-file")
if a.update and (a.srt or a.thumbnail):
    ap.error("--update does not touch captions or the thumbnail: use --only-caption or --only-thumbnail")
if a.apply and not a.update:
    ap.error("--apply only goes with --update")
if a.video and not a.srt and not (a.no_captions or "").strip():
    ap.error("no caption file: YouTube would guess the words and misspell names. Build one from the script "
             "(scripts/srt-from-script.mjs) and pass --srt, or pass --no-captions REASON if nothing is spoken or sung")
if a.srt and not (os.path.isfile(a.srt) and os.path.getsize(a.srt)):
    ap.error(f"caption file {a.srt} is missing or empty")
if a.srt and a.srt_allowlist:
    allowed = [os.path.abspath(l.strip()) for l in open(a.srt_allowlist) if l.strip() and not l.startswith("#")]
    if os.path.abspath(a.srt) not in allowed:
        sys.exit(f"{a.srt} is not in {a.srt_allowlist}: refusing")

c = json.load(open(need("YOUTUBE_OAUTH_CLIENT_JSON_FILE")))
c = c.get("web") or c.get("installed") or c
REFRESH = need("YOUTUBE_OAUTH_REFRESH_TOKEN")
_tok = {"access": None, "exp": 0.0}


def auth():
    """Authorization header; the access token is refreshed when it has under 2 minutes left."""
    if time.time() > _tok["exp"] - 120:
        t = json.load(req("https://oauth2.googleapis.com/token", urllib.parse.urlencode(dict(
            client_id=c["client_id"], client_secret=c["client_secret"], grant_type="refresh_token",
            refresh_token=REFRESH)).encode()))
        _tok["access"] = t["access_token"]
        _tok["exp"] = time.time() + float(t.get("expires_in", 3600))
    return {"Authorization": "Bearer " + _tok["access"]}


if a.channel_id:
    ids = [i["id"] for i in json.load(req("https://www.googleapis.com/youtube/v3/channels?part=id&mine=true", headers=auth())).get("items", [])]
    if a.channel_id not in ids:
        sys.exit(f"token is not for channel {a.channel_id} (got {ids}): refusing")


def add_caption(video_id):
    bnd = "vfboundary7f3"
    body = (f"--{bnd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"
            + json.dumps({"snippet": {"videoId": video_id, "language": a.srt_lang, "name": a.srt_name, "isDraft": False}})
            + f"\r\n--{bnd}\r\nContent-Type: application/octet-stream\r\n\r\n").encode() + open(a.srt, "rb").read() + f"\r\n--{bnd}--\r\n".encode()
    cap = json.load(req("https://www.googleapis.com/upload/youtube/v3/captions?uploadType=multipart&part=snippet", body,
                        {**auth(), "Content-Type": f"multipart/related; boundary={bnd}"}))
    print("CAPTION", cap["id"], cap["snippet"]["language"], cap["snippet"]["name"])


def set_thumbnail(video_id):
    req(f"https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId={video_id}", open(a.thumbnail, "rb").read(),
        {**auth(), "Content-Type": "image/jpeg"})
    print("THUMBNAIL set on", video_id)


VIDEOS = "https://www.googleapis.com/youtube/v3/videos"
# videos.update replaces every writable field of a part it receives, so the ones not being changed are sent back as they are.
KEEP = {"snippet": ("title", "description", "categoryId", "tags", "defaultLanguage", "defaultAudioLanguage"),
        "status": ("privacyStatus", "publishAt", "embeddable", "license", "publicStatsViewable",
                   "selfDeclaredMadeForKids", "containsSyntheticMedia")}


def get_video(video_id):
    q = urllib.parse.urlencode({"part": "snippet,status", "id": video_id})
    items = json.load(req(f"{VIDEOS}?{q}", headers=auth())).get("items", [])
    if not items:
        sys.exit(f"video {video_id} not found with this token")
    return items[0]


def update_video(video_id):
    new = {"snippet": {}, "status": {}}
    if a.title:
        new["snippet"]["title"] = a.title
    if a.description_file:
        new["snippet"]["description"] = open(a.description_file, encoding="utf-8").read().strip()
    if a.privacy:
        new["status"]["privacyStatus"] = a.privacy
    old = get_video(video_id)
    changed = [(part, k, v) for part in new for k, v in new[part].items() if old[part].get(k) != v]
    print("VIDEO", video_id, old["snippet"]["title"], "privacy", old["status"]["privacyStatus"])
    if not changed:
        return print("NOTHING to change")
    for part, k, v in changed:
        print(f"CHANGE {k}\n  from: {old[part].get(k, '')}\n  to:   {v}")
    unschedule = a.privacy in ("unlisted", "public") and "publishAt" in old["status"]  # YouTube schedules private videos only
    if unschedule:
        print(f"CHANGE publishAt\n  from: {old['status']['publishAt']}\n  to:   (schedule removed)")
    if not a.apply:
        return print("DRY RUN: nothing was changed, add --apply")
    body = {"id": video_id}
    for part in {p for p, _, _ in changed}:
        body[part] = {k: old[part][k] for k in KEEP[part] if k in old[part]} | new[part]
    if unschedule:
        body["status"].pop("publishAt")
    parts = ",".join(sorted(k for k in body if k != "id"))
    req(f"{VIDEOS}?part={parts}", json.dumps(body).encode(), {**auth(), "Content-Type": "application/json; charset=UTF-8"}, "PUT")
    now = get_video(video_id)
    wrong = [k for part, k, v in changed if now[part].get(k) != v]
    if wrong:
        sys.exit(f"YouTube accepted the request but {', '.join(wrong)} did not change")
    lost = [k for part in body if part != "id" for k, v in body[part].items() if now[part].get(k) != v]
    if lost:
        sys.exit(f"the change was made, but YouTube also altered {', '.join(lost)}: check the video")
    print("UPDATED", "https://youtu.be/" + video_id, "privacy", now["status"]["privacyStatus"])


if a.update:
    sys.exit(update_video(a.update))
if a.only_caption:
    if not a.srt:
        sys.exit("--only-caption needs --srt")
    sys.exit(add_caption(a.only_caption))
if a.only_thumbnail:
    if not a.thumbnail:
        sys.exit("--only-thumbnail needs --thumbnail")
    sys.exit(set_thumbnail(a.only_thumbnail))
meta = {"snippet": {"title": a.title, "description": open(a.description_file).read() if a.description_file else "", "categoryId": a.category_id},
        "status": {"privacyStatus": a.privacy or "private", "selfDeclaredMadeForKids": False, "containsSyntheticMedia": not a.not_synthetic}}
size = os.path.getsize(a.video)
init = req("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
           json.dumps(meta).encode(), {**auth(), "Content-Type": "application/json; charset=UTF-8",
                                       "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": str(size)})
loc = init.headers["Location"]
CH = 64 * 1024 * 1024
MAX_RETRIES = 6


def put(data, content_range):
    """One PUT on the upload session. Returns ("done", json) | ("resume", next_offset) | ("retry", None)."""
    hdr = {**auth(), "Content-Length": str(len(data)), "Content-Range": content_range, "Content-Type": "video/mp4"}
    try:
        r = urllib.request.urlopen(urllib.request.Request(loc, data=data, method="PUT", headers=hdr), timeout=600)
        return "done", json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 308:
            rng = e.headers.get("Range")
            return "resume", int(rng.split("-")[1]) + 1 if rng else 0
        if e.code in (500, 502, 503, 504):
            return "retry", None
        sys.exit(f"upload failed HTTP {e.code}: {e.read().decode()[:600]}")
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError):
        return "retry", None


vid = None
with open(a.video, "rb") as f:
    off = 0
    tries = 0
    while vid is None:
        f.seek(off)
        b = f.read(CH)
        if tries == 0 and off < size:
            kind, val = put(b, f"bytes {off}-{off + len(b) - 1}/{size}")
        else:  # after a failure, ask the session how much it holds (resumable-upload status query)
            kind, val = put(b"", f"bytes */{size}")
            if kind == "resume" and val is not None and val != off:
                off = val
                tries = 0
                continue
            if kind == "resume":  # server holds exactly what we sent: send the chunk again
                kind, val = put(b, f"bytes {off}-{off + len(b) - 1}/{size}")
        if kind == "done":
            vid = val
        elif kind == "resume":
            off, tries = val, 0
        else:
            tries += 1
            if tries > MAX_RETRIES:
                sys.exit(f"upload kept failing at {off * 100 // size}%; the resumable session URL is lost on exit, start again")
            time.sleep(min(60, 2 ** tries))
        print(f"uploaded {min(off, size) * 100 // size}%", flush=True)
print("VIDEO", vid["id"], "https://youtu.be/" + vid["id"], "privacy", vid["status"]["privacyStatus"])
if a.thumbnail:
    set_thumbnail(vid["id"])
if a.srt:
    add_caption(vid["id"])
