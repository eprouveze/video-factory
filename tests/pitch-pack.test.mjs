// Pitch-pack stage with local fixtures only: a drawn site capture, the mock adapter, and an
// injected runner in place of any paid adapter. No network, no keys, no spend.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { approvePitch, buildPitchPack, checkSpec, imageSettings, MAX_MESSAGE_WORDS } from "../scripts/pitch-pack.mjs";
import { extractPalette } from "../scripts/palette-score.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "scripts/pitch-pack.mjs");

const draw = (out, bg, box) =>
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${bg}:s=640x360:d=1,format=rgb24`,
    "-vf", `drawbox=${box}:t=fill`, "-frames:v", "1", out,
  ]);

const baseSpec = () => ({
  site: { url: "https://example.com", capture: "pitch/site.png" },
  styleframes: [
    { id: "opening", brief: "a paper parcel on a workshop bench at dawn" },
    { id: "product", brief: "hands lifting the lid of the parcel, close view" },
  ],
  message: {
    subject: "A short film for your spring launch",
    body: "Your site explains the kit in six steps. A film can show them in one take.",
    call_to_action: "Shall I send a one-page plan?",
  },
});

function project(t, over = {}) {
  const dir = mkdtempSync(join(tmpdir(), "vf-pitch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "pitch"));
  draw(join(dir, "pitch/site.png"), "0x102040", "x=40:y=40:w=160:h=90:color=0xff8800");
  setSpec(dir, over);
  return dir;
}
const setSpec = (dir, over) => writeFileSync(join(dir, "pitch.json"), JSON.stringify({ ...baseSpec(), ...over }));
const packOf = (dir) => JSON.parse(readFileSync(join(dir, "pitch/pitch-pack.json"), "utf8"));
const messageOf = (dir) => readFileSync(join(dir, "pitch/message.md"), "utf8");
const PAID = { adapter: "gpt-image", budget: { cap_usd: 1 } };

// stands in for a paid adapter; colours match the site unless told otherwise
function fakeRun({ bg = "0x102040", failOn, same } = {}) {
  const calls = [];
  const run = (_path, req) => {
    calls.push(req);
    if (failOn === calls.length) throw new Error("provider down");
    const x = same || calls.length % 2 ? 0 : 400;
    draw(req.out_path, bg, `x=${x}:y=0:w=200:h=360:color=0xff8800`);
    return { image_path: req.out_path, refs_used: req.refs.length, cost_usd: 0.05 };
  };
  return { run, calls };
}

test("extractPalette finds the background and the accent", (t) => {
  const hex = extractPalette(join(project(t), "pitch/site.png"));
  const near = (c) => hex.some((h) => [0, 2, 4].every((i) => Math.abs(parseInt(h.slice(1 + i, 3 + i), 16) - parseInt(c.slice(i, i + 2), 16)) <= 8));
  assert.equal(hex.length, 2, hex.join());
  assert.ok(near("102040") && near("ff8800"), hex.join());
});

test("cli: the default run makes two different mock frames and a message marked as a draft", (t) => {
  const dir = project(t);
  const out = JSON.parse(execFileSync("node", [CLI, dir], { encoding: "utf8", stdio: "pipe" }));
  assert.equal(out.status, "mock");
  const pack = packOf(dir);
  assert.equal(pack.adapter, "mock");
  assert.equal(pack.styleframes.length, 2);
  assert.notEqual(pack.styleframes[0].sha256, pack.styleframes[1].sha256);
  for (const s of pack.styleframes) {
    assert.ok(existsSync(join(dir, s.image)));
    assert.ok(s.look.palette_score >= 60);
    assert.equal(s.refs_used, 1);
  }
  assert.deepEqual(pack.plan_seed, { brand: { palette: pack.site.palette } });
  const md = messageOf(dir);
  assert.match(md, /^> Draft with placeholder pictures: not for sending/);
  assert.match(md, /!\[opening\]\(opening\.mock\.png\)/);
  assert.match(md, /Shall I send a one-page plan\?/);
  assert.ok(!existsSync(join(dir, "ledger.jsonl")), "a mock run spends nothing");
});

test("a paid adapter needs a cap, then an approval that names a person", (t) => {
  const dir = project(t, { adapter: "gpt-image" });
  const { run, calls } = fakeRun();
  assert.throws(() => buildPitchPack(dir, { run }), /cap_usd/);
  setSpec(dir, PAID);
  assert.throws(() => buildPitchPack(dir, { run }), /no valid approval/);
  assert.throws(() => approvePitch(dir, ""), /--by/);
  assert.equal(calls.length, 0);

  approvePitch(dir, "A. Person");
  const pack = buildPitchPack(dir, { run });
  assert.equal(pack.status, "ready");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].refs, [join(dir, "pitch/site.png")]);
  assert.equal(pack.plan_seed.brand.look_ref, "pitch/opening.gpt-image.png");
  assert.match(messageOf(dir), /^# A short film/);
  assert.equal(readFileSync(join(dir, "ledger.jsonl"), "utf8").trim().split("\n").length, 2);
});

test("an approval lapses when what it covers changes, and survives a reworded message", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const approved = JSON.parse(readFileSync(join(dir, "pitch.json"), "utf8"));
  const { run, calls } = fakeRun();
  const [one, two] = approved.styleframes;
  for (const change of [
    { styleframes: [one, { ...two, brief: "another picture" }] },
    { budget: { cap_usd: 5 } },
    { adapter: "minimax" },
    { aspect: "9:16" },
    { site: { ...approved.site, palette: ["#112233"] } },
  ]) {
    setSpec(dir, { ...approved, ...change });
    assert.throws(() => buildPitchPack(dir, { run }), /no valid approval/, JSON.stringify(change));
  }
  assert.equal(calls.length, 0);
  setSpec(dir, { ...approved, message: { ...approved.message, body: "New words." } });
  assert.equal(buildPitchPack(dir, { run }).status, "ready");
});

test("the cap and the stop switch hold after approval", (t) => {
  const { run, calls } = fakeRun();
  const low = project(t, { adapter: "gpt-image", budget: { cap_usd: 0.01 } });
  approvePitch(low, "A. Person");
  assert.throws(() => buildPitchPack(low, { run }), /over the \$0.01 cap/);
  const frozen = project(t, { adapter: "gpt-image", budget: { cap_usd: 1, frozen: true } });
  approvePitch(frozen, "A. Person");
  assert.throws(() => buildPitchPack(frozen, { run }), /frozen/);
  assert.equal(calls.length, 0);
});

test("frames already made are not paid for twice, even after a stopped run", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const down = fakeRun({ failOn: 2 });
  assert.throws(() => buildPitchPack(dir, { run: down.run }), /provider down/);
  assert.equal(packOf(dir).status, "incomplete");

  const again = fakeRun();
  // the first new call draws the left block, so ask for the other side
  again.calls.push(null);
  assert.equal(buildPitchPack(dir, { run: again.run }).status, "ready");
  assert.equal(again.calls.length - 1, 1, "only the missing frame is made");
  buildPitchPack(dir, { run: again.run });
  assert.equal(again.calls.length - 1, 1, "a repeat run makes nothing");
  buildPitchPack(dir, { run: again.run, remake: "opening" });
  assert.equal(again.calls.length - 1, 2, "--remake makes that one frame");
  assert.throws(() => buildPitchPack(dir, { run: again.run, remake: "nope" }), /no styleframe/);
});

test("a stopped run replaces the old message and keeps the frame it did not reach", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  buildPitchPack(dir, { run: fakeRun().run });
  assert.throws(() => buildPitchPack(dir, { run: fakeRun({ failOn: 1 }).run, remake: "opening" }), /provider down/);
  assert.match(messageOf(dir), /incomplete/);
  assert.deepEqual(packOf(dir).styleframes.map((s) => s.id), ["opening", "product"]);
  assert.equal(packOf(dir).plan_seed, undefined);
  const { run, calls } = fakeRun();
  assert.equal(buildPitchPack(dir, { run }).status, "ready");
  assert.equal(calls.length, 0, "the frame from before the failed remake is still good");
});

test("a remake gets a new file, so a path already in a plan keeps its picture", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const first = buildPitchPack(dir, { run: fakeRun().run }).styleframes[0];
  const second = buildPitchPack(dir, { run: fakeRun().run, remake: "opening" }).styleframes[0];
  assert.equal(second.image, "pitch/opening.gpt-image-2.png");
  assert.ok(existsSync(join(dir, first.image)));
});

test("a rejected request leaves no pack or message that looks current", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  buildPitchPack(dir, { run: fakeRun().run });
  setSpec(dir, { ...PAID, aspect: "1:1" });
  assert.throws(() => buildPitchPack(dir, { run: fakeRun().run }), /no valid approval/);
  assert.equal(packOf(dir).status, "incomplete");
  assert.equal(packOf(dir).styleframes.length, 2);
  assert.match(messageOf(dir), /incomplete/);
});

test("a picture that cannot be scored is recorded, not paid for again", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const broken = (_p, req) => (writeFileSync(req.out_path, "not an image"), { image_path: req.out_path, refs_used: 1 });
  assert.throws(() => buildPitchPack(dir, { run: broken }), /ffprobe/);
  assert.deepEqual(packOf(dir).styleframes.map((s) => s.id), ["opening"]);
});

test("a hand-set palette reaches the adapter, and the mock paints with it", (t) => {
  const dir = project(t, { site: { capture: "pitch/site.png", palette: ["#c01818"] } });
  assert.equal(buildPitchPack(dir).status, "mock", "one colour still gives two different on-palette frames");
  setSpec(dir, { ...PAID, site: { capture: "pitch/site.png", palette: ["#c01818"] } });
  approvePitch(dir, "A. Person");
  const { run, calls } = fakeRun();
  buildPitchPack(dir, { run });
  assert.match(calls[0].brief, /#c01818/);
});

test("changing the model setting voids the approval; changing a key does not", (t) => {
  const dir = project(t, PAID);
  const cfg = join(dir, "config.json");
  const settings = (image) => (writeFileSync(cfg, JSON.stringify({ image })), imageSettings(cfg, {}));
  approvePitch(dir, "A. Person", { settings: settings({ openai_model: "a", openai_api_key: "x" }) });
  const { run } = fakeRun();
  assert.throws(() => buildPitchPack(dir, { run, settings: settings({ openai_model: "b" }) }), /no valid approval/);
  assert.equal(buildPitchPack(dir, { run, settings: settings({ openai_model: "a", openai_api_key: "y" }) }).status, "ready");
});

test("a busy capture with no dominant colour still gives a palette", (t) => {
  const out = join(project(t), "noise.png");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "nullsrc=s=128x128:d=1,format=rgb24,geq=r='mod(X,16)*16':g='mod(Y,16)*16':b='(floor(X/16)+floor(Y/16)*8)*4'", "-frames:v", "1", out]);
  assert.ok(extractPalette(out).length > 0);
});

test("off-palette, look-alike and reference-less frames fail the pack", (t) => {
  const build = (fake) => {
    const dir = project(t, PAID);
    approvePitch(dir, "A. Person");
    return { dir, pack: buildPitchPack(dir, { run: fake }) };
  };
  const off = build(fakeRun({ bg: "0x00c020" }).run);
  assert.equal(off.pack.status, "failed");
  assert.match(off.pack.problems.join(), /opening: palette score/);
  assert.equal(off.pack.plan_seed, undefined);
  assert.match(messageOf(off.dir), /failed their check: not for sending/);

  assert.match(build(fakeRun({ same: true }).run).pack.problems.join(), /nearly the same/);

  const { run } = fakeRun();
  assert.match(build((p, r) => ({ ...run(p, r), refs_used: 0 })).pack.problems.join(), /did not reach the adapter/);
});

test("an adapter that cannot take the capture, or has no file, is refused", (t) => {
  const dir = project(t, { adapter: "ideogram", budget: { cap_usd: 1 } });
  assert.throws(() => buildPitchPack(dir), /no file yet/);
  setSpec(dir, { adapter: "nope" });
  assert.throws(() => buildPitchPack(dir), /unknown image adapter/);
});

test("checkSpec reports each kind of bad input", (t) => {
  const dir = project(t);
  assert.deepEqual(checkSpec(baseSpec(), dir), []);
  const bad = (edit) => {
    const s = baseSpec();
    edit(s);
    return checkSpec(s, dir).join("\n");
  };
  assert.match(bad((s) => s.styleframes.pop()), /exactly 2/);
  assert.match(bad((s) => (s.styleframes[0].id = "../x")), /id must be/);
  assert.match(bad((s) => (s.styleframes[1].id = "opening")), /two different ids/);
  assert.match(bad((s) => (s.message.body = "Hello [FIRST NAME]")), /placeholder/);
  assert.equal(bad((s) => (s.message.body = "See [our site](https://example.com), a todo app.")), "");
  assert.match(bad((s) => (s.aspect = "4:3")), /aspect must be/);
  assert.match(bad((s) => delete s.message.subject), /message.subject/);
  assert.match(bad((s) => (s.message.body = "word ".repeat(MAX_MESSAGE_WORDS + 1))), /words, over/);
  assert.match(bad((s) => (s.site.capture = "../site.png")), /inside the project/);
  symlinkSync(join(ROOT, "package.json"), join(dir, "pitch/link.png"));
  assert.match(bad((s) => (s.site.capture = "pitch/link.png")), /inside the project/);
  assert.match(bad((s) => (s.site.capture = "pitch/none.png")), /capture\.mjs/);
  assert.match(bad((s) => (s.site.palette = ["red"])), /rrggbb/);
  assert.match(bad((s) => (s.palette_min_score = "60")), /palette_min_score/);
});

test("cli: bad usage exits 2 and a bad spec exits 1", (t) => {
  const run = (...a) => spawnSync("node", [CLI, ...a], { encoding: "utf8" }).status;
  assert.equal(run(), 2);
  assert.equal(run("x", "--frobnicate"), 2);
  assert.equal(run(project(t, { styleframes: [] })), 1);
});
