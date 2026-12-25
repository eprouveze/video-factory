import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { analyse, commands, render } from "../scripts/cost.mjs";
import { makeSpend } from "../scripts/lib/spend.mjs";

const fresh = () => mkdtempSync(join(tmpdir(), "cost-"));
const sources = (project, list) => {
  mkdirSync(join(project, "telemetry"), { recursive: true });
  writeFileSync(join(project, "telemetry", "cost-sources.json"), JSON.stringify({ sources: list.map((provider) => ({ provider })) }));
};
const tokens = (project, model = "m1") =>
  writeFileSync(join(project, "telemetry", "summary.json"), JSON.stringify({ tokens: {
    total: { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    by_model_harness: [{ model, input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }],
  } }));
const at = (h) => `2026-01-01T${String(h).padStart(2, "0")}:00:00Z`;

test("used, paid in and covered by a plan are three separate things", () => {
  const project = fresh();
  sources(project, ["clips", "stills"]);
  tokens(project);
  commands.payment({ project, provider: "clips", usd: 50, evidence: "receipt" });
  commands.add({ project, provider: "clips", what: "40 clips", usd: 26, basis: "computed" });
  commands.add({ project, provider: "stills", what: "stills by hand", plan: "Image plan", quantity: 300, unit: "credits" });
  const a = analyse(project);
  assert.equal(a.used_by_this_video.usd, 26);
  assert.equal(a.paid_in.usd, 50);
  assert.deepEqual(a.covered_by_plans, [{ plan: "Image plan", unit: "credits", quantity: 300, rows: 1 }]);
  assert.equal(a.status, "COMPLETE", a.problems.join("; "));
});

test("an unknown price is never counted as zero", () => {
  const project = fresh();
  sources(project, ["voice"]);
  tokens(project);
  const row = commands.add({ project, provider: "voice", what: "narration", unknown: true });
  const a = analyse(project);
  assert.equal(a.status, "INCOMPLETE");
  assert.match(render(a), /at least \$0\.00, plus 1 item/);
  commands.settle({ project, id: row.id, usd: 5.5, basis: "billed", evidence: "receipt" });
  const b = analyse(project);
  assert.equal(b.status, "COMPLETE", b.problems.join("; "));
  assert.equal(b.used_by_this_video.billed, 5.5);
});

test("a rental that was never stopped, a source with no row and a payment with no use are all reported", () => {
  const project = fresh();
  sources(project, ["gpu", "music"]);
  tokens(project);
  commands.rental({ project, start: true, id: "pod1", provider: "gpu", rate: 0.9 });
  commands.payment({ project, provider: "voice", usd: 5, evidence: "receipt" });
  assert.throws(() => commands.rental({ project, start: true, id: "pod1", provider: "gpu", rate: 0.9 }), /already running/);
  const text = analyse(project).problems.join("\n");
  assert.match(text, /pod1.*never stopped/);
  assert.match(text, /music: listed as used/);
  assert.match(text, /voice: money was paid in/);
  commands.rental({ project, stop: true, id: "pod1", hours: 0.5 });
  const a = analyse(project);
  assert.equal(a.used_by_this_video.computed, 0.45);
  assert.doesNotMatch(a.problems.join("\n"), /pod1/);
});

test("two balance readings find money nobody wrote down, top-ups included", () => {
  const project = fresh();
  sources(project, ["clips"]);
  tokens(project);
  commands.balance({ project, provider: "clips", value: 10, unit: "usd", at: at(1) });
  commands.payment({ project, provider: "clips", usd: 25, evidence: "receipt", at: at(2) });
  commands.add({ project, provider: "clips", what: "clips", usd: 12, basis: "computed", at: at(3) });
  commands.balance({ project, provider: "clips", value: 5, unit: "usd", at: at(4) });
  const a = analyse(project);
  assert.equal(a.balances[0].used_usd, 30);
  assert.equal(a.balances[0].gap_usd, 18);
  assert.match(a.problems.join("\n"), /fell by 30\.00 USD but the rows add up to 12\.00/);
});

test("producer calls and take records are read too, and one call is counted once", () => {
  const project = fresh();
  sources(project, ["minimax", "voice"]);
  tokens(project);
  const line = (o) => JSON.stringify({ ts: at(1), capability: "clip", provider: "minimax", scene: "s1", est_usd: 1, real_usd: 0.4, ...o });
  writeFileSync(join(project, "ledger.jsonl"), [
    line({ request_id: "job1" }), line({ provider: "voice", capability: "tts", real_usd: null, est_usd: 0.1 }),
    line({ provider: "voice", capability: "music", real_usd: null, est_usd: null }),
  ].join("\n") + "\n");
  commands.add({ project, provider: "minimax", what: "same job", usd: 0.4, basis: "billed", "request-id": "job1" });
  const a = analyse(project);
  assert.equal(a.used_by_this_video.usd, 0.5);
  assert.equal(a.used_by_this_video.estimate, 0.1);
  assert.equal(a.used_by_this_video.unknown, 1);
  commands.settle({ project, id: "ledger:3", usd: 0.2, basis: "billed", evidence: "bill" });
  assert.equal(analyse(project).used_by_this_video.usd, 0.7);
});

test("the better known price wins when a call is written down twice", () => {
  const project = fresh();
  commands.add({ project, provider: "p", what: "job", unknown: true, "request-id": "j1" });
  writeFileSync(join(project, "ledger.jsonl"), JSON.stringify({ capability: "clip", provider: "p", est_usd: 4, real_usd: 2, request_id: "j1" }) + "\n");
  const u = analyse(project).used_by_this_video;
  assert.deepEqual([u.usd, u.unknown], [2, 0]);
});

test("a top-up of credits with no known price gives no figure instead of a wrong one", () => {
  const project = fresh();
  commands.balance({ project, provider: "p", value: 100, unit: "credits", at: at(1) });
  commands.payment({ project, provider: "p", usd: 10, evidence: "receipt", at: at(2) });
  commands.balance({ project, provider: "p", value: 800, unit: "credits", at: at(3) });
  assert.equal(analyse(project).balances[0].used, null);
});

test("one job written by hand twice counts once, and credits are compared in credits", () => {
  const project = fresh();
  for (let i = 0; i < 2; i++) commands.add({ project, provider: "p", what: "job", usd: 0.4, basis: "computed", "request-id": "j" });
  assert.equal(analyse(project).used_by_this_video.usd, 0.4);
  commands.balance({ project, provider: "q", value: 100, unit: "credits", at: at(1) });
  commands.add({ project, provider: "q", what: "before is outside", plan: "Q", quantity: 500, unit: "credits", at: "2025-12-31T00:00:00Z" });
  commands.add({ project, provider: "q", what: "clip", plan: "Q", quantity: 10, unit: "credits", at: at(2) });
  commands.balance({ project, provider: "q", value: 50, unit: "credits", at: at(3) });
  assert.match(analyse(project).problems.join("\n"), /q: the balance fell by 50 credits but the rows add up to 10 credits/);
});

test("take folders named in telemetry rules are read", () => {
  const project = fresh();
  mkdirSync(join(project, "telemetry"));
  writeFileSync(join(project, "telemetry", "rules.json"), JSON.stringify({ takes_dirs: ["other"] }));
  mkdirSync(join(project, "clips"));
  writeFileSync(join(project, "prompt.txt"), "p");
  const r = spawnSync("node", [resolve("scripts/take-record.mjs"), "write", "--dir", join(project, "other"), "--shot", "s1", "--provider", "p",
    "--model", "m", "--resolution", "768P", "--duration", "5", "--prompt-file", join(project, "prompt.txt"), "--cost", "0.4"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(analyse(project).used_by_this_video.usd, 0.4);
});

test("a failed call is not priced from its estimate, but it is shown", () => {
  const project = fresh();
  writeFileSync(join(project, "ledger.jsonl"), JSON.stringify({ capability: "clip", provider: "p", est_usd: 4, real_usd: null, status: "failed" }) + "\n");
  const a = analyse(project);
  assert.equal(a.used_by_this_video.usd, 0);
  assert.match(render(a), /not counted: 1 failed call/);
  commands.settle({ project, id: "ledger:1", usd: 3, basis: "estimate", evidence: "asked support" });
  assert.equal(analyse(project).used_by_this_video.usd, 3);
});

test("a prepaid service without a balance reading is reported", () => {
  const project = fresh();
  sources(project, []);
  tokens(project);
  writeFileSync(join(project, "telemetry", "cost-sources.json"), JSON.stringify({ sources: [{ provider: "clips", paid_by: "prepaid" }] }));
  commands.add({ project, provider: "clips", what: "clips", usd: 1, basis: "computed" });
  assert.deepEqual(analyse(project).problems, ["clips: prepaid, but its balance was never read"]);
});

test("token prices are shown beside the cost, and a model without a price is named", () => {
  const project = fresh();
  sources(project, []);
  tokens(project);
  const price = { m1: { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 } };
  assert.equal(analyse(project, { tokenPrices: price }).tokens.api_price_usd, 6);
  assert.equal(analyse(project, { tokenPrices: price }).used_by_this_video.usd, 0);
  const noCache = { m1: { input: 1, output: 5 } }; // no cache tokens were used, so no cache price is needed
  assert.equal(analyse(project, { tokenPrices: noCache }).tokens.api_price_usd, 6);
  tokens(project, "m2");
  assert.deepEqual(analyse(project, { tokenPrices: price }).tokens.unpriced_models, ["m2"]);
});

test("bad input is refused and --strict exits 3 while something is missing", () => {
  const project = fresh();
  assert.throws(() => commands.add({ project, provider: "x", what: "y", usd: 1 }), /--basis/);
  assert.throws(() => commands.add({ project, provider: "x", what: "y", usd: 1, unknown: true }), /exactly one/);
  assert.throws(() => commands.payment({ project, provider: "x", usd: 5 }), /--evidence/);
  const run = (...a) => spawnSync("node", [resolve("scripts/cost.mjs"), ...a, "--project", project], { encoding: "utf8" });
  assert.equal(run("report").status, 0);
  assert.equal(run("report", "--strict").status, 3);
  assert.equal(run("nonsense").status, 1);
  symlinkSync(resolve("scripts"), join(project, "linked"));
  const linked = spawnSync("node", [join(project, "linked", "cost.mjs"), "report", "--project", project], { encoding: "utf8" });
  assert.match(linked.stdout, /THIS VIDEO USED/); // a silent script would look like success
});

test("the spend ledger keeps how a cost is known, the job id and an estimate given by the caller", () => {
  const project = fresh();
  const registry = { capabilities: { image: { adapters: { p: { tier: "plugin", est_usd: 9 } } } } };
  const spend = makeSpend({ projDir: project, manifest: {}, registry });
  spend("image", "p", { scene: "a", est_usd: 0.07 }, () => ({}));
  spend("image", "p", { scene: "b" }, () => ({ cost_usd: 2, cost_basis: "billed", task_id: "j9" }));
  const a = analyse(project);
  assert.equal(a.used_by_this_video.estimate, 0.07);
  assert.equal(a.used_by_this_video.billed, 2);
});
