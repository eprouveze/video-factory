import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const dir = mkdtempSync(join(tmpdir(), "resolve-"));
for (const f of ["a.mp4", "b.mp4", "voice.wav"]) writeFileSync(join(dir, f), "x");
const spec = (change = {}) => ({
  project: "p", timeline: "v1", fps: 24, width: 1920, height: 1080,
  video: [{ file: "a.mp4", in: 0, out: 48, at: 0 }, { file: "b.mp4", in: 10, out: 34, at: 48 }],
  audio: [{ name: "voice", file: "voice.wav" }],
  ...change,
});
const validate = (s, comments) => {
  writeFileSync(join(dir, "spec.json"), JSON.stringify(s));
  const args = [resolve("scripts/resolve_build.py"), "validate", join(dir, "spec.json")];
  if (comments) {
    writeFileSync(join(dir, "comments.json"), JSON.stringify(comments));
    args.push("--comments", join(dir, "comments.json"));
  }
  return spawnSync("python3", args, { encoding: "utf8" });
};

test("a good cut list passes and reports its length", () => {
  const r = validate(spec(), [{ id: "c1", time: "0:01", text: "the hand" }, { id: "c2", time: "0:01", text: "the cup" }]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { frames: 72, seconds: 3 });
});

test("a comment after the end of the film is refused", () => {
  assert.match(validate(spec(), [{ id: "c1", time: "0:10", text: "x" }]).stderr, /after the end of the film/);
});

for (const [name, change, message] of [
  ["a gap", { video: [{ file: "a.mp4", in: 0, out: 48, at: 0 }, { file: "b.mp4", in: 0, out: 24, at: 49 }] }, /gap from frame 48 to 49/],
  ["an overlap", { video: [{ file: "a.mp4", in: 0, out: 48, at: 0 }, { file: "b.mp4", in: 0, out: 24, at: 47 }] }, /overlaps/],
  ["an empty clip", { video: [{ file: "a.mp4", in: 5, out: 5, at: 0 }] }, /out must be after in/],
  ["seconds instead of frames", { video: [{ file: "a.mp4", in: 0, out: 1.5, at: 0 }] }, /whole number of frames/],
  ["a missing file", { video: [{ file: "z.mp4", in: 0, out: 5, at: 0 }] }, /file not found/],
  ["two sounds with one name", { audio: [{ name: "v", file: "voice.wav" }, { name: "v", file: "voice.wav" }] }, /unique name/],
  ["a title that runs past the film", { video: [{ file: "a.mp4", in: 0, out: 48, at: 0 }, { file: "b.mp4", in: 0, out: 24, at: 40, track: 2 }] }, /track 2 ends at frame 64/],
  ["two markers on one frame", { markers: [{ frame: 3 }, { frame: 3 }] }, /already has a marker/],
])
  test(`refused before Resolve is touched: ${name}`, () => {
    const r = validate(spec(change));
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
  });
