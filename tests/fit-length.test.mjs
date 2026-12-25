// A film with target_duration_s must come out at that length after the narration is measured.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MAX_END_HOLD_MS, fitLength } from "../scripts/lib/fit-length.mjs";
import { cutFrames, approvalHash } from "../scripts/lib/manifest-lib.mjs";
import { validate } from "../scripts/validate-manifest.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const template = () => JSON.parse(readFileSync(join(ROOT, "templates/launch-30s/manifest.json"), "utf8"));
const frames = (m) => cutFrames(m).at(-1).frame;

// narration of the given lengths, as the producer leaves it before the length step
const film = (ms, extra = {}) => ({
  fps: 30,
  target_duration_s: 30,
  scenes: ms.map((duration_ms, i) => ({ id: `s${i + 1}`, tts_script: "One line.", duration_ms })),
  ...extra,
});

test("the last scene takes up a small difference and the other cuts do not move", () => {
  const m = film([5011, 7003, 6990, 5017, 4333]);
  const before = cutFrames(m).slice(0, -1);
  const r = fitLength(m);
  assert.deepEqual([r.ok, r.how], [true, "end"]);
  assert.equal(frames(m), 900);
  assert.deepEqual(cutFrames(m).slice(0, -1), before);
  assert.equal(m.scenes[4].audio_ms, 4333);
  // a second run changes nothing
  const once = structuredClone(m);
  fitLength(m);
  assert.deepEqual(m, once);
});

test("beat holds are dropped when they push the film over, never the narration", () => {
  const audio = [5000, 7000, 7000, 5000, 5000];
  const m = film(audio.map((a, i) => (i < 4 ? a + 600 : a)), { grid: { snapped: true, beats_ms: [0] } });
  m.scenes.forEach((s, i) => (s.audio_ms = audio[i]));
  assert.equal(fitLength(m).how, "spread");
  assert.equal(frames(m), 900);
  assert.equal(m.grid.snapped, false);
  m.scenes.forEach((s, i) => assert.ok(s.duration_ms >= audio[i], s.id));
});

test("a difference too long for the end card is spread over the scenes", () => {
  const m = film([4700, 6500, 6500, 4500, 4500]);
  assert.equal(fitLength(m).how, "spread");
  assert.equal(frames(m), 900);
  for (const s of m.scenes) assert.ok(s.duration_ms - s.audio_ms < MAX_END_HOLD_MS);
});

test("narration that cannot fit is refused with the amount to change, and nothing moves", () => {
  for (const [ms, word] of [[[8000, 8000, 8000, 8000], "cut at least 2.00 s"], [[5000, 5000, 5000], "add at least 12.30 s"]]) {
    const m = film(ms);
    const before = structuredClone(m);
    const r = fitLength(m);
    assert.equal(r.ok, false);
    assert.ok(r.message.includes(word), r.message);
    assert.deepEqual(m, before);
  }
  assert.throws(() => fitLength(film([5000], { target_duration_s: "30" })), /target_duration_s/);
});

test("launch-30s: three formats, 900 frames, passes the audit with no pacing warning", () => {
  const m = template();
  assert.deepEqual(m.format, ["16:9", "9:16", "1:1"]);
  assert.equal(m.target_duration_s, 30);
  assert.equal(frames(m), 900);
  const r = validate(m);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings.filter((w) => w.gate === "pacing"), []);
});

// The real producer on the real template, with a local stand-in voice: no network, no keys.
const FAKE_TTS = `import { readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
const words = req.text.split(/\\s+/);
const step = 60000 / Number(process.env.FAKE_WPM);
writeFileSync(req.out_path, "");
process.stdout.write(JSON.stringify({
  audio_path: req.out_path,
  duration_ms: Math.round(words.length * step),
  word_timings: words.map((word, i) => ({ word, start_ms: Math.round(i * step), end_ms: Math.round((i + 1) * step) })),
}));
`;

test("produce: the template lands on 30 s at a normal pace, stops at a slow one, and can be resumed", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-fit-"));
  try {
    // remotion/src: the audit may read the font loader
    for (const d of ["scripts", "providers", "remotion/src"]) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
    writeFileSync(join(dir, "providers/tts/fake.mjs"), FAKE_TTS);
    const regPath = join(dir, "providers/providers.json");
    const reg = JSON.parse(readFileSync(regPath, "utf8"));
    reg.capabilities.tts = { default: "kokoro", adapters: { kokoro: { path: "providers/tts/fake.mjs", tier: "core" } } };
    writeFileSync(regPath, JSON.stringify(reg));
    const run = (name, wpm, edit) => {
      const proj = join(dir, name);
      mkdirSync(proj, { recursive: true });
      const path = join(proj, "manifest.json");
      const m = edit ? JSON.parse(readFileSync(path, "utf8")) : { ...template(), music: "audio/bed.mp3", grid: { snapped: false } };
      edit?.(m);
      writeFileSync(path, JSON.stringify(m));
      const r = spawnSync("node", [join(dir, "scripts/produce.mjs"), proj], {
        encoding: "utf8",
        env: { ...process.env, FAKE_WPM: String(wpm) },
      });
      return { status: r.status, stderr: r.stderr, m: JSON.parse(readFileSync(path, "utf8")) };
    };

    for (const wpm of [145, 155, 165]) {
      const ok = run(`ok-${wpm}`, wpm);
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(frames(ok.m), 900);
      assert.deepEqual(validate(ok.m).errors, [], `${wpm} words a minute`);
      assert.equal(approvalHash(ok.m), approvalHash({ ...template(), music: "audio/bed.mp3" }));
    }

    const slow = run("slow", 120);
    assert.equal(slow.status, 5, slow.stderr);
    assert.match(slow.stderr, /cut at least 5\.00 s of narration/);
    // shorten nothing, re-record faster: every scene is measured again
    const again = run("slow", 150, (m) => {
      m.grid = { snapped: false };
      m.scenes.forEach((s) => delete s._audio);
    });
    assert.equal(again.status, 0, again.stderr);
    assert.equal(frames(again.m), 900);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
