import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { alignTurnDisplayWords } from "../scripts/lib/dialogue.mjs";
import { buildScriptCues, linesFromManifest } from "../scripts/srt-from-script.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const heard = (text) => text.split(" ").map((word, i) => ({ word, start_ms: i * 100, end_ms: i * 100 + 90 }));

test("a misheard name shows the script's spelling and does not shift the words after it", () => {
  const got = alignTurnDisplayWords("The fix comes from Doraemon: the Anywhere Door.", heard("the fix comes from Dora Aman the anywhere door"));
  assert.deepEqual(got.map((w) => w.word), ["The", "fix", "comes", "from", "Doraemon:", "the", "Anywhere", "Door."]);
  assert.deepEqual([got[4].start_ms, got[4].end_ms], [400, 590]);
  assert.equal(got[5].start_ms, 600);
  assert.equal(got[7].end_ms, 890);
});

test("a word recognition missed still gets a place, in order", () => {
  const got = alignTurnDisplayWords("one two three four", heard("one four"));
  assert.equal(got.length, 4);
  for (let i = 1; i < 4; i++) assert.ok(got[i].start_ms >= got[i - 1].start_ms && got[i].end_ms >= got[i].start_ms);
});

test("equal word counts do not hide a dropped word plus an invented one", () => {
  const got = alignTurnDisplayWords("one two three four five", heard("one three four surprise five"));
  assert.equal(got[2].start_ms, 100);
  assert.equal(got[3].start_ms, 200);
  assert.equal(got[4].start_ms, 400);
  for (const w of got) assert.ok(w.end_ms > w.start_ms);
  const zero = alignTurnDisplayWords("one two", [{ word: "one", start_ms: 0, end_ms: 0 }, { word: "two", start_ms: 100, end_ms: 200 }]);
  assert.ok(zero.every((w) => w.end_ms > w.start_ms));
});

test("words dropped at the start, middle or end get time on screen, in order", () => {
  const flush = (text) => text.split(" ").map((word, i) => ({ word, start_ms: i * 100, end_ms: i * 100 + 100 }));
  for (const spoken of ["one two three", "three four five six", "one two five six", "four"]) {
    const got = alignTurnDisplayWords("one two three four five six", flush(spoken));
    assert.equal(got.map((w) => w.word).join(" "), "one two three four five six");
    got.forEach((w, i) => {
      assert.ok(w.end_ms > w.start_ms, `${spoken}: ${JSON.stringify(got)}`);
      if (i) assert.ok(w.start_ms >= got[i - 1].end_ms);
    });
    assert.equal(got.at(-1).end_ms, spoken.split(" ").length * 100);
  }
});

test("cues keep every script word, fit the width, and never overlap", () => {
  const text = "The first ferry left the harbour at dawn. Zoë stayed behind to fix the radio; Ana took the long road up to the lighthouse.";
  const cues = buildScriptCues([{ start: 1, end: 9, text }, { start: 9.1, end: 10, text: "Next." }], { gapLabel: "[music]", durationMs: 20000 });
  const spoken = cues.filter((c) => c.text !== "[music]");
  assert.equal(spoken.map((c) => c.text.replace("\n", " ")).join(" "), `${text} Next.`);
  for (const c of cues) for (const l of c.text.split("\n")) assert.ok(l.length <= 42, l);
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].start_ms >= cues[i - 1].end_ms);
  assert.equal(cues.at(-1).text, "[music]");
  assert.ok(cues.at(-1).end_ms - cues.at(-1).start_ms <= 5000, "a sound label does not sit on screen through a long gap");
});

test("overlapping lines and lines past the end of the film are refused", () => {
  assert.throws(() => buildScriptCues([{ start: 0, end: 3, text: "a" }, { start: 2, end: 4, text: "b" }]), /before the previous line ends/);
  assert.throws(() => buildScriptCues([{ start: 0, end: 3, text: "a" }], { durationMs: 2000 }), /after the film/);
});

test("manifest lines follow the compositor clock and use the script, not the spoken respelling", () => {
  const lines = linesFromManifest({ scenes: [{ id: "a", duration_ms: 2000 }, { id: "b", duration_ms: 1000, tts_script: "Hello Zoë", tts_phonetic: "Hello Zo ee", word_timings: [{ word: "Hello", start_ms: 100, end_ms: 400 }, { word: "Zoë", start_ms: 400, end_ms: 900 }] }] });
  assert.equal(lines[0].text, "Hello Zoë");
  assert.deepEqual([lines[0].start_ms, lines[0].end_ms], [2100, 2900]);
  assert.throws(() => linesFromManifest({ scenes: [{ id: "x", tts_script: "Hi" }] }), /duration_ms/);
});

test("yt_upload refuses a film without captions before any network call", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-cap-"));
  const film = join(dir, "film.mp4");
  writeFileSync(film, "x");
  const env = { PATH: process.env.PATH };
  const run = (...args) => spawnSync("python3", [join(ROOT, "scripts/yt_upload.py"), film, ...args], { encoding: "utf8", env });
  const bare = run();
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /no caption file/);
  assert.match(run("--srt", join(dir, "none.srt")).stderr, /missing or empty/);
  // with a reason it goes on to the next check (credentials), so the gate is what stopped it
  assert.match(run("--no-captions", "no speech").stderr, /YOUTUBE_OAUTH_CLIENT_JSON_FILE is not set/);
});
