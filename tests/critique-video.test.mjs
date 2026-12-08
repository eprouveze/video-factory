import { test } from "node:test";
import assert from "node:assert/strict";
import { extractJson, validateCritique, buildPrompt } from "../scripts/critique-video.mjs";

const good = { summary: "ok", issues: [{ start_s: 3, end_s: 4.5, severity: "HIGH", category: "av_sync", issue: "hand late", suggested_fix: "shift clip 0.4s earlier" }] };

test("extractJson handles fences and chatter", () => {
  assert.deepEqual(extractJson("sure!\n```json\n" + JSON.stringify(good) + "\n```\nbye"), good);
  assert.throws(() => extractJson("no json here"));
});
test("validateCritique normalises and sorts", () => {
  const r = validateCritique({ summary: "s", issues: [good.issues[0], { ...good.issues[0], start_s: 1, end_s: 2, category: "weird" }] }, 10);
  assert.equal(r.issues[0].start_s, 1);
  assert.equal(r.issues[0].category, "other");
  assert.equal(r.issues[1].severity, "high");
  assert.equal(r.warnings.length, 1);
});
test("validateCritique rejects bad shapes", () => {
  assert.throws(() => validateCritique({ issues: [] }, 10), /summary/);
  assert.throws(() => validateCritique({ summary: "s", issues: [{ ...good.issues[0], severity: "meh" }] }, 10), /severity/);
  assert.throws(() => validateCritique({ summary: "s", issues: [{ ...good.issues[0], start_s: 99, end_s: 100 }] }, 10), /beyond/);
  assert.throws(() => validateCritique({ summary: "s", issues: [{ ...good.issues[0], suggested_fix: "" }] }, 10), /suggested_fix/);
});
test("prompt forbids shell tools and names the file", () => {
  const p = buildPrompt({ file: "video.mp4", durationS: 12, brief: "a song video" });
  assert.match(p, /Do NOT use shell tools, ffprobe/);
  assert.match(p, /video\.mp4/);
  assert.match(p, /a song video/);
});
