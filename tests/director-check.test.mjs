import { test } from "node:test";
import assert from "node:assert/strict";
import { planWindows, parseSrt, normaliseReply, buildWindowPrompt, buildPlacesPrompt, toMarkdown, applyMerge, WINDOW_CHECKS, PLACE_CHECKS } from "../scripts/director-check.mjs";

const all = (extra = []) => ({ checks: [...Object.keys(WINDOW_CHECKS).filter((k) => !extra.some((e) => e.check === k)).map((check) => ({ check, verdict: "pass", evidence: "x" })), ...extra] });

test("windows cover the whole film and overlap", () => {
  for (const d of [5, 12, 13, 30.5, 304]) {
    const w = planWindows(d);
    assert.equal(w[0].start, 0);
    assert.equal(w.at(-1).end, d);
    for (let i = 1; i < w.length; i++) assert.ok(w[i].start < w[i - 1].end, `gap at ${d}`);
  }
  assert.throws(() => planWindows(30, { window: 3, overlap: 3 }), /larger/);
  assert.throws(() => planWindows(30, { from: 40 }), /nothing/);
});
test("srt lines keep their times and text", () => {
  assert.deepEqual(parseSrt("1\r\n00:01:02,500 --> 00:01:04,000\r\nTwo\r\nlines\r\n"), [{ start: 62.5, end: 64, text: "Two lines" }]);
});
test("a check left unanswered is an error, never a pass", () => {
  const r = all(); r.checks.pop();
  assert.throws(() => normaliseReply(r, WINDOW_CHECKS), /unanswered checks: time_place/);
  assert.throws(() => normaliseReply({ checks: [] }, WINDOW_CHECKS), /unanswered/);
  assert.throws(() => normaliseReply({}, WINDOW_CHECKS), /no checks/);
});
test("clip times become film times and stay inside the clip", () => {
  const f = normaliseReply(all([{ check: "pop_in", verdict: "fail", start_s: 2, end_s: 99, severity: "huge", evidence: "a chair appears" }]), WINDOW_CHECKS, { offset: 90, length: 12 }).find((x) => x.verdict === "fail");
  assert.deepEqual([f.start_s, f.end_s, f.severity], [92, 102, "medium"]);
  assert.throws(() => normaliseReply(all([{ check: "pop_in", verdict: "fail", evidence: "" }]), WINDOW_CHECKS), /without evidence/);
});
test("place findings carry the times of their stills", () => {
  const stills = [{ n: 1, time: 3 }, { n: 2, time: 9 }];
  const o = { checks: Object.keys(PLACE_CHECKS).map((check) => ({ check, verdict: check === "same_room" ? "fail" : "pass", stills: [2, 1, 7], evidence: "sofa moved" })) };
  const f = normaliseReply(o, PLACE_CHECKS, { stills })[0];
  assert.deepEqual([f.stills, f.start_s, f.end_s], [[2, 1], 3, 9]);
});
test("prompts carry every check, the script lines and the facts", () => {
  const p = buildWindowPrompt({ durationS: 12, lines: [{ start: 1, end: 2, text: "Hello there" }], facts: "Ann is tall" });
  for (const k of Object.keys(WINDOW_CHECKS)) assert.ok(p.includes(`- ${k}:`));
  assert.match(p, /Hello there/); assert.match(p, /Ann is tall/);
  assert.match(buildPlacesPrompt({ stills: [{ n: 4, time: 8 }], facts: "" }), /#4: 8\.0s/);
});
test("the report names what was not checked", () => {
  assert.match(toMarkdown({ video: "f.mp4", defects: [], findings: [], missing: ["0-12s (timeout)"] }), /NOT CHECKED:\*\* 0-12s/);
});
test("merging repeats never loses a finding", () => {
  const f = [0, 1, 2].map((i) => ({ start_s: i, end_s: i + 1, severity: i === 1 ? "high" : "low", check: "pop_in", evidence: `e${i}` }));
  const d = applyMerge(f, { groups: [{ title: "same chair", ids: [0, 1, 1, 9] }, { title: "again", ids: [1] }] });
  assert.deepEqual(d.map((g) => g.findings), [[0, 1], [2]]);
  assert.equal(d[0].severity, "high");
  assert.throws(() => applyMerge(f, {}), /no groups/);
});
