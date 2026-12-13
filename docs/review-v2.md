# Review backend: v2 (optional)

The default review loop is the local server (`scripts/review-server.mjs`). A project can opt in to
[v2](https://github.com/agentnativeinc/v2) (v2.video, MIT) instead, with `scripts/review-v2.mjs`.

Opt in with the manifest field (default `{ "backend": "local", "private": false }`):

```json
"review": { "backend": "v2", "private": true }
```

```
node scripts/review-v2.mjs init <project> [--film output/film.mp4]
node scripts/review-v2.mjs save <project> --gate "Gate 4" --summary "animatic" --prompt "<owner words>" --model <id> [--film output/animatic.mp4] [--resolves c1]
node scripts/review-v2.mjs diff <project>         # local compare and timed comments; nothing uploads
node scripts/review-v2.mjs push <project> [--owner-approved "<owner's words, verbatim>"]
node scripts/review-v2.mjs comments <project> [--json]
```

- `save` builds one `--change` per shot from the usable take records (`takes/`), else one whole-video
  change for the film (`--film`, default `output/film.mp4`; also passed to v2 as `--render`, so Gate 4 uses
  `--film output/animatic.mp4`). Prompts, summary and change descriptions are scrubbed of key/token patterns,
  because v2 uploads them; file paths are left as they are. An invalid `review` block (e.g. `"private": "yes"`)
  makes `init`, `save` and `push` fail before anything runs.
- `push` uploads every saved version. With `review.private: true` it refuses unless `--owner-approved`
  carries the owner's words; the approval is written to `telemetry/events.jsonl` as an `approval` event.
- `comments --json` returns `{id, version, time, text, from_owner, by?, drawing?, replies?}`. When v2 warns that
  the remote list could not be read, the warning goes to stderr and the exit code is 4: the list may be short. `v2 comments` has no machine-readable
  flag, so the text output is parsed; a comment marked as not from the owner has `from_owner: false`
  and must be shown to the owner before acting on it.
- Binary: `$V2_BIN`, else `v2` on PATH, else `~/.local/bin/v2`. Missing: exit code 3 and the gate falls back
  to `review-server.mjs`.
