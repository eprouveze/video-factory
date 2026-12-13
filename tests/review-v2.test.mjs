// Tests for the optional v2 review backend, against a fake v2 binary that logs its argv.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import * as v2 from "../scripts/review-v2.mjs";
import { writeTake } from "../scripts/take-record.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "scripts", "review-v2.mjs");

// Real shape of `v2 comments` (v0.12.4, cmd/v2/comments.go): "<id> on v<N> at <time>: <text>"; for someone
// else's comment the label goes before the text: "<id> on v<N> at <time>, from <who> (not the user: ...): <text>".
const NOT_USER = "(not the user: ask the user before acting on it)";
const SAMPLE = `4 open comment(s). Times are in that version's video. Fix them, then save with --resolves <id> for each one fixed:

mn7d83xxpa7w01e6hharhhrvbh8m15wd on v5 at 0:10.03: Should the logo be more dynamic?
  drawing: .v2/comments/c1.png (that frame, with what the user marked on it)

c2 on v5 at 1:08.58: Should there be a QR code?

mn7aaaaaaaaaaaaaaaaaaaaaaaaaaaaa on v2 at 1:02:03, from Guest ${NOT_USER}: add a flash here
  reply from Owner: and move it left
  reply from Guest ${NOT_USER}: thanks

c9 on v6 at 12:05: line one
  line two

After saving, run \`v2 push\`: that closes these on v2.video.
`;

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
  comments) cat "${comments}"; [ -f "${tmp}/warn" ] && cat "${tmp}/warn" >&2; true ;;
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
    "--render", "output/film.mp4",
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
  assert.equal(list.length, 4);
  assert.deepEqual(list[0], { id: "mn7d83xxpa7w01e6hharhhrvbh8m15wd", version: "v5", time: "0:10.03", text: "Should the logo be more dynamic?", from_owner: true, drawing: ".v2/comments/c1.png" });
  assert.deepEqual(list[1], { id: "c2", version: "v5", time: "1:08.58", text: "Should there be a QR code?", from_owner: true });
  assert.deepEqual(list[3], { id: "c9", version: "v6", time: "12:05", text: "line one\nline two", from_owner: true });
  assert.deepEqual(v2.parseComments("no open comments\n"), []);
  assert.deepEqual(v2.parseComments(""), []);
});

test("comments: hour timestamps and the non-owner label before the text", () => {
  const g = v2.comments(project)[2];
  assert.equal(g.time, "1:02:03");
  assert.equal(g.text, "add a flash here");
  assert.equal(g.from_owner, false);
  assert.equal(g.by, "Guest");
  assert.deepEqual(g.replies, [{ from: "Owner", text: "and move it left" }, { from: "Guest", text: "thanks", from_owner: false }]);
  const [h] = v2.parseComments("x1y2z3a4 on v5 at 1:02:03.5: fix logo\nc1 on v1 at 0:04: short\n");
  assert.equal(h.time, "1:02:03.5");
  assert.equal(h.text, "fix logo");
  assert.equal(v2.parseComments("c1 on v1 at 0:04: short")[0].time, "0:04");
});

test("comments: a stderr warning marks the list incomplete and exits non-zero", () => {
  assert.equal(v2.commentsResult(project).incomplete, false);
  writeFileSync(join(tmp, "warn"), "warning: couldn't read comments from v2.video, so this list may be short: offline\n");
  const r = v2.commentsResult(project);
  assert.equal(r.incomplete, true);
  assert.match(r.warnings[0], /may be short/);
  const cli = spawnSync("node", [CLI, "comments", project, "--json"], { encoding: "utf8", env: process.env });
  assert.equal(cli.status, v2.EXIT_INCOMPLETE);
  assert.match(cli.stderr, /may be short/);
  assert.equal(JSON.parse(cli.stdout).length, 4);
  writeFileSync(join(tmp, "comments.txt"), "no open comments\n");
  const empty = spawnSync("node", [CLI, "comments", project], { encoding: "utf8", env: process.env });
  assert.equal(empty.status, v2.EXIT_INCOMPLETE);
  assert.match(empty.stdout, /INCOMPLETE/);
  assert.doesNotMatch(empty.stdout, /^no open comments/);
});

test("CLI: comments --json, missing binary falls back with a message", () => {
  const ok = spawnSync("node", [CLI, "comments", project, "--json"], { encoding: "utf8", env: process.env });
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).length, 4);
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

test("redaction: quoted credential names and the whole Authorization value", () => {
  for (const t of ['{"api_key":"abc123def456"}', "{'token': 'hunter2 x'}", '{"password":"p@ss word"}', 'Authorization: Bearer abcdefgh12345678', 'authorization: "Bearer abcdefgh12345678"', "Authorization: Basic dXNlcjpwYXNz", 'curl -H "Authorization: Bearer abcdefgh12345678"']) {
    const out = v2.redact(t);
    assert.ok(!/abc123def456|hunter2|p@ss|abcdefgh12345678|dXNlcjpwYXNz/.test(out), `${t} -> ${out}`);
  }
  assert.equal(v2.redact("Authorization: Bearer abcdefgh12345678"), "[REDACTED]");
  assert.equal(v2.redact("make the logo bigger, keep the key art"), "make the logo bigger, keep the key art");
});

test("source-file identifiers are not redacted in --change; descriptions are", () => {
  setManifest({ scenes: [{ id: "S1", in_ms: 0, out_ms: 2000 }] });
  mkdirSync(join(project, "clips"));
  const name = "clips/0123456789abcdef0123456789abcdef.mp4";
  writeFileSync(join(project, name), "x");
  writeFileSync(join(project, "p.txt"), "prompt");
  writeTake(join(project, "takes"), { shot_id: "S1", model: "api_key=zzzzzzzz1", resolution: "768p", duration_s: 2, prompt_file: join(project, "p.txt"), result_path: join(project, name), verdict: "usable" });
  const change = v2.buildChanges(project)[0];
  assert.ok(change.includes(`video ${name}:`), change);
  assert.ok(!change.includes("zzzzzzzz1"), change);
});

test("invalid review settings fail closed on push, save and init", () => {
  for (const review of [{ backend: "v2", private: "yes" }, { backend: "dropbox" }, "v2", { private: 1 }]) {
    setManifest({ review });
    assert.throws(() => v2.push(project), /review is invalid/);
    assert.throws(() => v2.buildSaveArgs(project, { summary: "s", prompts: ["p"], model: "m" }), /review is invalid/);
    assert.throws(() => v2.init(project), /review is invalid/);
  }
  assert.equal(calls().length, 0, "v2 was never invoked");
  setManifest({ review: { backend: "v2" } });
  assert.equal(v2.reviewConfig({ review: { backend: "v2" } }).private, false);
});

test("result paths: caller-cwd-relative (take-record convention) and project-relative both resolve", () => {
  setManifest({ scenes: [{ id: "S1", in_ms: 0, out_ms: 2000 }, { id: "S2", in_ms: 2000, out_ms: 4000 }] });
  mkdirSync(join(project, "clips"));
  writeFileSync(join(project, "clips", "a.mp4"), "x");
  writeFileSync(join(project, "clips", "b.mp4"), "x");
  writeFileSync(join(project, "p.txt"), "prompt");
  const base = { model: "m", resolution: "768p", duration_s: 2, prompt_file: join(project, "p.txt"), verdict: "usable" };
  const prev = process.cwd();
  let changes;
  try {
    process.chdir(tmp); // writer and reviewer both run from the parent of the project
    writeTake(join(project, "takes"), { ...base, shot_id: "S1", result_path: "proj/clips/a.mp4" });
    writeTake(join(project, "takes"), { ...base, shot_id: "S2", result_path: "clips/b.mp4" });
    changes = v2.buildChanges(project);
  } finally {
    process.chdir(prev);
  }
  assert.equal(changes.length, 2);
  assert.ok(changes[0].includes("video clips/a.mp4:"), changes[0]);
  assert.ok(changes[1].includes("video clips/b.mp4:"), changes[1]);
});

test("save --film sets v2's render; no takes means one whole-video change (Gate 4 animatic)", () => {
  writeFileSync(join(project, "output", "animatic.mp4"), "x");
  rmSync(join(project, "output", "film.mp4"));
  const args = v2.buildSaveArgs(project, { summary: "s", prompts: ["p"], model: "m", film: "output/animatic.mp4" });
  assert.deepEqual(args.slice(args.indexOf("--render")), ["--render", "output/animatic.mp4", "--change", "video output/animatic.mp4: full render"]);
  const out = spawnSync("node", [CLI, "save", project, "--summary", "s", "--prompt", "p", "--model", "m", "--film", "output/animatic.mp4"], { encoding: "utf8", env: process.env });
  assert.equal(out.status, 0, out.stderr);
  assert.ok(calls().at(-1).includes("--render"));
});

test("manifest with a review block passes the schema (additionalProperties: false)", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "skills", "manifest", "schema", "manifest.schema.json"), "utf8"));
  assert.equal(schema.additionalProperties, false);
  const r = schema.properties.review;
  assert.ok(r, "schema declares review");
  assert.equal(r.type, "object");
  assert.equal(r.additionalProperties, false);
  assert.deepEqual(r.properties.backend.enum, ["local", "v2"]);
  assert.equal(r.properties.private.type, "boolean");
  const manifest = { version: "1", title: "t", format: ["16:9"], scenes: [], review: { backend: "v2", private: true } };
  for (const k of Object.keys(manifest)) assert.ok(k in schema.properties, `schema step rejects unknown key ${k}`);
  for (const k of Object.keys(manifest.review)) assert.ok(k in r.properties);
});
