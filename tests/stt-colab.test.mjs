import test from "node:test";
import assert from "node:assert/strict";
import { mapColabWhisper, buildRunnerArgs } from "../providers/stt/colab-whisper.mjs";

test("mapColabWhisper normalizes words, segments, and duration", () => {
  const mapped = mapColabWhisper({
    text: "  Hello world  ",
    words: [
      { word: " Hello ", start: 0.1, end: 0.5 },
      { word: "world", start: 0.6, end: 1.1 },
      { word: "   ", start: 1.1, end: 1.2 },
    ],
    segments: [{ text: " Hello world ", start: 0.1, end: 1.1 }],
    duration: 1.25,
  });
  assert.equal(mapped.text, "Hello world");
  assert.equal(mapped.duration, 1.25);
  assert.deepEqual(mapped.words, [
    { word: "Hello", start: 0.1, end: 0.5 },
    { word: "world", start: 0.6, end: 1.1 },
  ]);
  assert.deepEqual(mapped.segments, [{ text: "Hello world", start: 0.1, end: 1.1 }]);
});

test("buildRunnerArgs passes audio_path, --json, and optional language", () => {
  const args = buildRunnerArgs({ audio_path: "/tmp/a.wav", language: "fr" }, "/opt/cw.py");
  assert.deepEqual(args, ["/opt/cw.py", "--audio", "/tmp/a.wav", "--json", "--language", "fr"]);
});
