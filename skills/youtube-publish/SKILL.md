---
name: youtube-publish
description: Put a finished film on YouTube through the YouTube Data API (title, description, thumbnail, captions), private first, then switch it to unlisted or public when the owner says so. Also edits the title, description or privacy of a video already online. Use on "publish to YouTube", "upload the film", "make it unlisted", "make it public", "fix the YouTube description".
allowed-tools: Bash, Read, Write, Edit
---

# Publish to YouTube

One Python script calls the YouTube Data API. No MCP server, no browser clicks, no packages to install, so any
agent that can run a command can use it. Details of every flag: `docs/youtube-delivery.md`.

**Two rules that never bend**
- Upload as **private**. Unlisted or public only when the owner has asked for that video to be unlisted or
  public, in their own words. "It looks good" is not that.
- A video file cannot be replaced. A corrected film is a new upload with a **new link**: say so before
  uploading, and never delete the old one unless the owner asks.

## 1. Check access

```
test -n "$YOUTUBE_OAUTH_CLIENT_JSON_FILE" && test -n "$YOUTUBE_OAUTH_REFRESH_TOKEN" && echo ready
```

Not ready: look for an existing token in the owner's secret store first. If there is none, the owner signs in
once in a browser with `scripts/yt_auth.py` ("Credentials" in `docs/youtube-delivery.md`). Never print either value.

Always pass `--channel-id UC...`: the script refuses a token that belongs to another channel.

## 2. Prepare four files

| File | Check before uploading |
|---|---|
| Film | It is the approved file: compare its checksum and its length with what the owner watched |
| Description | Links work, chapters start at `0:00` and match this cut, AI voices or pictures are mentioned, nothing private |
| Captions | Built from the script with `scripts/srt-from-script.mjs`, never left to speech recognition |
| Thumbnail | Made on purpose, readable at phone size, under 2 MB |

## 3. Upload, private

```
python3 scripts/yt_upload.py film.mp4 --title "..." --description-file desc.txt --srt film.en.srt --srt-lang en \
  --thumbnail thumb.jpg --category-id 1 --channel-id UC...
```

The category defaults to Music, so pass `--category-id 1` for a film. More languages, one call each:
`--only-caption VIDEO_ID --srt film.fr.srt --srt-lang fr`.

## 4. Check it on YouTube, then hand over

Give the owner the link, and say that a private video opens only when they are signed in to the channel's
account. Confirm the length, the thumbnail and that the caption track is yours, not only the automatic one.

## 5. Unlisted or public, on the owner's word

```
python3 scripts/yt_upload.py --update VIDEO_ID --privacy unlisted --channel-id UC...
```

This only shows the change. Read it, then run it again with `--apply`. The same command takes `--title` and
`--description-file`. Report the privacy the script read back, not the one you asked for.

## When it fails

- `token is not for channel`: the wrong account signed in. Use that channel's own token.
- `invalid_grant`: the token expired or was revoked. The owner signs in again with `scripts/yt_auth.py`.
- `quotaExceeded`: the daily API allowance is used up. Wait for the reset; do not retry in a loop.
