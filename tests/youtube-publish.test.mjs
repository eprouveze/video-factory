// yt_upload.py --update, against a fake YouTube: nothing here touches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const VIDEO = {
  id: "vid1",
  snippet: { title: "Old title", description: "Old text", categoryId: "1", tags: ["a", "b"], defaultLanguage: "en", channelId: "UC1" },
  status: {
    privacyStatus: "private", publishAt: "2030-01-01T00:00:00Z", embeddable: false, license: "creativeCommon",
    publicStatsViewable: false, selfDeclaredMadeForKids: false, containsSyntheticMedia: true, uploadStatus: "processed",
  },
};
const FAKE = `
import io, json, os, runpy, sys, urllib.request
state = json.load(open(os.environ["FAKE_STATE"])); log = []
def urlopen(r, timeout=None):
    url = r.full_url; method = r.get_method()
    if "oauth2.googleapis.com" in url: out = {"access_token": "t", "expires_in": 3600}
    elif "/channels" in url: out = {"items": [{"id": "UC1"}]}
    elif method == "PUT":
        body = json.loads(r.data); log.append({"url": url, "body": body}); out = {}
        if not os.environ.get("FAKE_IGNORE"):
            for part in ("snippet", "status"):
                if part in body: state[part] = body[part]
            if os.environ.get("FAKE_DROP_TAGS"): state["snippet"].pop("tags", None)
    elif "id=vid1" in url: out = {"items": [state]}
    else: out = {"items": []}
    return io.BytesIO(json.dumps(out).encode())
urllib.request.urlopen = urlopen
sys.argv = sys.argv[1:]
try: runpy.run_path(sys.argv[0], run_name="__main__")
finally: json.dump(log, open(os.environ["FAKE_LOG"], "w"))
`;

function run(args, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "yt-"));
  const f = (name, text) => (writeFileSync(join(dir, name), text), join(dir, name));
  const log = f("log.json", "[]");
  const desc = f("desc.txt", "New text é\n");
  const r = spawnSync("python3", [f("fake.py", FAKE), join(ROOT, "scripts/yt_upload.py"), ...args.map((x) => (x === "DESC" ? desc : x))], {
    encoding: "utf8",
    env: {
      ...process.env, FAKE_STATE: f("state.json", JSON.stringify(VIDEO)), FAKE_LOG: log,
      YOUTUBE_OAUTH_CLIENT_JSON_FILE: f("client.json", '{"installed":{"client_id":"i","client_secret":"SECRET1"}}'),
      YOUTUBE_OAUTH_REFRESH_TOKEN: "SECRET2", YOUTUBE_CHANNEL_ID: "", ...env,
    },
  });
  assert.ok(!/SECRET/.test(r.stdout + r.stderr), "no credential may be printed");
  return { ...r, puts: JSON.parse(readFileSync(log, "utf8")) };
}

test("--update without --apply shows the change and sends nothing", () => {
  const r = run(["--update", "vid1", "--privacy", "public"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /CHANGE privacyStatus\n {2}from: private\n {2}to: {3}public/);
  assert.match(r.stdout, /CHANGE publishAt\n {2}from: 2030-01-01T00:00:00Z\n {2}to: {3}\(schedule removed\)/);
  assert.match(r.stdout, /DRY RUN/);
  assert.deepEqual(r.puts, []);
});

test("changing the privacy keeps every other setting and leaves the title and description alone", () => {
  const r = run(["--update", "vid1", "--privacy", "unlisted", "--channel-id", "UC1", "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /UPDATED https:\/\/youtu\.be\/vid1 privacy unlisted/);
  assert.equal(r.puts.length, 1);
  assert.match(r.puts[0].url, /part=status$/);
  assert.deepEqual(r.puts[0].body, {
    id: "vid1",
    status: {
      privacyStatus: "unlisted", embeddable: false, license: "creativeCommon", publicStatsViewable: false,
      selfDeclaredMadeForKids: false, containsSyntheticMedia: true,
    },
  });
});

test("changing the description keeps the title, tags, category and language, and never touches privacy", () => {
  const r = run(["--update", "vid1", "--description-file", "DESC", "--apply"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.puts[0].url, /part=snippet$/);
  assert.deepEqual(r.puts[0].body, {
    id: "vid1",
    snippet: { title: "Old title", description: "New text é", categoryId: "1", tags: ["a", "b"], defaultLanguage: "en" },
  });
});

test("an update YouTube did not take is reported as a failure", () => {
  const r = run(["--update", "vid1", "--privacy", "unlisted", "--apply"], { FAKE_IGNORE: "1" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /privacyStatus did not change/);
});

test("a setting YouTube drops along the way is reported as a failure", () => {
  const r = run(["--update", "vid1", "--title", "New title", "--apply"], { FAKE_DROP_TAGS: "1" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /also altered tags/);
});

test("a wrong channel, an unknown video or nothing to change sends no update", () => {
  for (const args of [["--update", "vid1", "--privacy", "public", "--channel-id", "UC9", "--apply"], ["--update", "nope", "--privacy", "public", "--apply"]]) {
    const r = run(args);
    assert.notEqual(r.status, 0);
    assert.deepEqual(r.puts, []);
  }
  const same = run(["--update", "vid1", "--privacy", "private", "--apply"]);
  assert.equal(same.status, 0);
  assert.match(same.stdout, /NOTHING to change/);
  assert.deepEqual(same.puts, []);
});

test("mixed or empty modes are refused", () => {
  for (const args of [["--update", "vid1"], ["film.mp4", "--update", "vid1", "--privacy", "public"], ["--update", "vid1", "--privacy", "public", "--srt", "x.srt"], ["film.mp4", "--no-captions", "silent", "--apply"], []]) {
    const r = run(args);
    assert.equal(r.status, 2, args.join(" "));
    assert.deepEqual(r.puts, []);
  }
});

test("an upload is private unless told otherwise", () => {
  assert.match(readFileSync(join(ROOT, "scripts/yt_upload.py"), "utf8"), /"privacyStatus": a\.privacy or "private"/);
});
