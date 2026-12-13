// Tests for the optional v2 review backend, against a fake v2 binary that logs its argv.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import * as v2 from "../scripts/review-v2.mjs";
import { writeTake } from "../scripts/take-record.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "scripts", "review-v2.mjs");

// Real shape of `v2 comments` (v0.12.4, captured live): "<id> on v<N> at <m:ss>: <text>", blank lines between.
// Reply, drawing and "not from the user" lines are inferred from the CLI's own rules, not captured yet.
const SAMPLE = `3 open comment(s). Times are in that version's video. Fix them, then save with --resolves <id> for each one fixed:

mn7d83xxpa7w01e6hharhhrvbh8m15wd on v5 at 0:10.03: Should the logo be more dynamic?
  reply from Owner: and move it left
  drawing: .v2/drawings/c1.png (that frame, with what the user marked on it)

mn796jth9kmm7ynn2767b7pkk58m0dky on v5 at 1:08.58: Should there be a QR code?

mn7aaaaaaaaaaaaaaaaaaaaaaaaaaaaa on v2 at 1:02: add a flash here (not from the user) (by Guest)

After saving, run \`v2 push\`: that closes these on v2.v ideo.
`.replace("v2.v ideo","v2.video");

let tmp, project, log, saved;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "vf-v2-"));
  project = join(tmp, "proj");
  mkdirSync(join(project, "output"), { recursive: true });
  writeFileSync(join(project, "output", "film.mp4"), "x");
  log = join(tmp, "argv.log");
  const comments = join(tmp, "comments.txt");
  writeFileSync(comments, SAMPLE);
  const bin = join(tmp, "fake-v2");
  writeFileSync(
    bin,
    `#!/bin/sh
printf '%s\\n' "--" "$@" >> "${log}"
case "$1" in
  init) mkdir -p .v2 && echo '{"assemble":"","render":"out/final.mp4"}' > .v2/config.json ;;
  comments) cat "${comments}" ;;
  push) echo "https://v2.video/p/abc" ;;
  save) echo "saved v1" ;;
esac
`,
  );
  chmodSync(bin, 0o755);
  saved = { V2_BIN: process.env.V2_BIN };
  process.env.V2_BIN = bin;
});
afterEach(() => {
  if (saved.V2_BIN === undefined) delete process.env.V2_BIN;
  else process.env.V2_BIN = saved.V2_BIN;
});

const calls = () =>
  existsSync(log)
    ? readFileSync(log, "utf8").split("\n--\n").map((c) => c.replace(/^--\n/, "").split("\n").filter((l, i, a) => l !== "" || i < a.length - 1))
    : [];
const setManifest = (m) => writeFileSync(join(project, "manifest.json"), JSON.stringify(m));

test("init runs v2 init and points render at the film", () => {
  v2.init(project);
  assert.deepEqual(calls()[0], ["init"]);
  const cfg = JSON.parse(readFileSync(join(project, ".v2", "config.json"), "utf8"));
  assert.equal(cfg.render, "output/film.mp4");
  v2.init(project); // already a v2 project: no second init
  assert.equal(calls().length, 1);
});

test("save builds --change lines from take records, with scene spans", () => {
  setManifest({ scenes: [{ id: "S1", in_ms: 4000, out_ms: 9000 }, { id: "S2", in_ms: 9000, out_ms: 12500 }] });
  mkdirSync(join(project, "clips"));
  writeFileSync(join(project, "clips", "s1.mp4"), "x");
  writeFileSync(join(project, "clips", "s2.mp4"), "x");
  writeFileSync(join(project, "p.txt"), "prompt");
  const base = { model: "m-1", resolution: "768p", duration_s: 5, prompt_file: join(project, "p.txt") };
  writeTake(join(project, "takes"), { ...base, shot_id: "S1", result_path: join(project, "clips", "s1.mp4"), verdict: "usable" });
  writeTake(join(project, "takes"), { ...base, shot_id: "S2", result_path: join(project, "clips", "s2.mp4"), verdict: "failed" });
  const args = v2.buildSaveArgs(project, { gate: "Gate 4", summary: "animatic", prompts: ["make it punchier"], model: "claude-x", resolves: ["c1", "c3"] });
  assert.deepEqual(args, [
    "save", "-m", "Gate 4: animatic",
    "--prompt", "make it punchier",
    "--model", "claude-x",
    "--change", "0:04-0:09 video clips/s1.mp4: shot S1 take 1 (m-1)",
    "--resolves", "c1", "--resolves", "c3",
  ]);
});

test("save falls back to one whole-video change; refuses with nothing to save", () => {
  const args = v2.buildSaveArgs(project, { summary: "s", prompts: ["p"], model: "m" });
  assert.deepEqual(args.slice(-2), ["--change", "video output/film.mp4: full render"]);
  assert.throws(() => v2.buildSaveArgs(project, { summary: "s", prompts: ["p"], model: "m", film: "output/none.mp4" }), /render before saving/);
  assert.throws(() => v2.buildSaveArgs(project, { summary: "s", prompts: [], model: "m" }), /--prompt/);
});

test("secrets are redacted in summary, prompts and changes", () => {
  const args = v2.buildSaveArgs(project, {
    summary: "uses api_key=abc123def456",
    prompts: ["call it with sk-abcdefghijklmnop1234 and Bearer abcdefgh12345678", "token: hunter2", "fine words"],
    model: "m",
  });
  const joined = args.join("\n");
  assert.ok(!/abc123def456|sk-abcdefghij|abcdefgh12345678|hunter2/.test(joined), joined);
  assert.equal((joined.match(/\[REDACTED\]/g) ?? []).length, 4);
  assert.ok(joined.includes("fine words"));
  assert.equal(v2.redact("a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6"), "[REDACTED]");
});

test("private push is refused without approval and allowed with it, recording an approval event", () => {
  setManifest({ review: { backend: "v2", private: true } });
  assert.throws(() => v2.push(project), /owner's approval/);
  assert.throws(() => v2.push(project, { ownerApproved: "  " }), /owner's approval/);
  assert.equal(calls().length, 0);
  assert.ok(!existsSync(join(project, "telemetry", "events.jsonl")));
  const out = v2.push(project, { ownerApproved: "yes, share it, key=topsecret99" }, new Date("2026-12-13T01:02:03Z"));
  assert.equal(out, "https://v2.video/p/abc");
  assert.deepEqual(calls()[0], ["push"]);
  const ev = JSON.parse(readFileSync(join(project, "telemetry", "events.jsonl"), "utf8").trim());
  assert.equal(ev.kind, "approval");
  assert.equal(ev.at, "2026-12-13T01:02:03.000Z");
  assert.match(ev.note, /yes, share it/);
  assert.ok(!ev.note.includes("topsecret99"));
});

test("non-private push needs no approval and writes no event", () => {
  setManifest({ review: { backend: "v2" } });
  assert.equal(v2.push(project), "https://v2.video/p/abc");
  assert.ok(!existsSync(join(project, "telemetry", "events.jsonl")));
});

test("comments are parsed into a normalized list", () => {
  const list = v2.comments(project);
  assert.equal(list.length, 3);
  assert.deepEqual(list[0], { id: "mn7d83xxpa7w01e6hharhhrvbh8m15wd", version: "v5", time: "0:10.03", text: "Should the logo be more dynamic?", from_owner: true, drawing: ".v2/drawings/c1.png", replies: [{ from: "Owner", text: "and move it left" }] });
  assert.deepEqual(list[1], { id: "mn796jth9kmm7ynn2767b7pkk58m0dky", version: "v5", time: "1:08.58", text: "Should there be a QR code?", from_owner: true });
  assert.equal(list[2].from_owner, false);
  assert.equal(list[2].by, "Guest");
  assert.deepEqual(v2.parseComments("no open comments\n"), []);
  assert.deepEqual(v2.parseComments(""), []);
});

test("CLI: comments --json, missing binary falls back with a message", () => {
  const ok = spawnSync("node", [CLI, "comments", project, "--json"], { encoding: "utf8", env: process.env });
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).length, 3);
  const env = { ...process.env, V2_BIN: join(tmp, "nope") };
  const bad = spawnSync("node", [CLI, "comments", project], { encoding: "utf8", env });
  assert.equal(bad.status, v2.EXIT_NO_BINARY);
  assert.match(bad.stderr, /v2 CLI not found/);
  assert.match(bad.stderr, /review-server\.mjs/);
});

test("manifest review field is validated", async () => {
  const { validate } = await import("../scripts/validate-manifest.mjs");
  const errs = (review) => validate({ scenes: [], review }, { registry: { providers: {} } }).errors.filter((e) => e.gate === "review");
  assert.equal(errs({ backend: "v2", private: true }).length, 0);
  assert.equal(errs({}).length, 0);
  assert.equal(errs({ backend: "dropbox" }).length, 1);
  assert.equal(errs({ private: "yes" }).length, 1);
  assert.equal(errs("v2").length, 1);
});
