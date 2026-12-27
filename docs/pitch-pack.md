# Pitch pack

The stage before the plan, for a launch video proposed to a prospect. It makes two styleframes
from a capture of the prospect's site and puts them next to the pitch message, so the look can
be agreed before anyone writes a manifest. It writes new files only (nothing is ever overwritten);
a person sends the message.

## Steps

1. Capture the site into the project: `node scripts/capture.mjs <site-url> <project>/pitch/site.png`.
2. Write `<project>/pitch.json`:

```json
{
  "site": { "url": "https://example.com", "capture": "pitch/site.png" },
  "aspect": "16:9",
  "styleframes": [
    { "id": "opening", "brief": "a paper parcel on a workshop bench at dawn, soft side light" },
    { "id": "product", "brief": "hands lifting the lid of the parcel, close view, warm light" }
  ],
  "message": {
    "subject": "A 40-second film for your spring launch",
    "body": "Your site explains the kit in six steps. A short film can show them in one take.",
    "call_to_action": "Shall I send a one-page plan this week?"
  }
}
```

3. Run `node scripts/pitch-pack.mjs <project>`.

The site's colours are read from the capture. Set `site.palette` (a list of `#rrggbb`) when a
photo or a banner on the page skews them. `palette_min_score` defaults to 60, as in the producer.

## Output

Each run creates its own new folder `pitch/runs/<time>-<short-hash>/` containing `pitch-pack.json`
and `message.md`; the latest run is the newest folder. The `status` is one of:

| status | meaning |
|---|---|
| `mock` | checks passed on placeholder pictures; not for sending |
| `ready` | checks passed on real pictures |
| `failed` | a frame is off the palette, the two frames look alike, or the capture was not used (exit 1) |
| `incomplete` | the run stopped part-way; run it again |

Copy `plan_seed` into the manifest: `brand.palette`, and with real frames `brand.look_ref`.

## Paid adapters

The default adapter is `mock`: local, free, flat blocks of colour. To use a real one, set
`"adapter": "gpt-image"` (or another image adapter with `refs`) and `"budget": { "cap_usd": 0.5 }`
in `pitch.json`, show the request to the person who pays, and record their yes:

`node scripts/pitch-pack.mjs <project> --approve --by "<their name>"`

The stage refuses a paid call without that approval (recorded exclusively in
`pitch/approvals/<hash>.json` without rewriting `pitch.json`, checking both matching hash and
non-empty approver name), snapshots the verified capture bytes into a read-only file for every
adapter call, verifies that storage supports exclusive publishing before any paid call runs, and
holds an exclusive lock on `pitch/.pitch-pack.lock` (if a crashed run leaves a stale lock, it
stops with the lock path and dead PID so a person removes it). Images are generated in a private
staging folder and published exclusively into `pitch/` without replacing existing files. Calls go
through the project's `ledger.jsonl`, so they count toward the cap here and toward the producer's
cap later. Right after each frame is generated, its immutable record
(`pitch/frames/<key>-<id>.json`) is written exclusively with its image path and SHA-256 digest and
verified before reuse, so switching adapters or retrying never pays twice; `--remake <id>` makes
one again under a new image and record file within the same cap.
