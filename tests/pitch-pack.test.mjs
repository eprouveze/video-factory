// Pitch-pack stage with local fixtures only: a drawn site capture, the mock adapter, and an
// injected runner in place of any paid adapter. No network, no keys, no spend.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { approvePitch, buildPitchPack, checkSpec, imageSettings, MAX_MESSAGE_WORDS } from "../scripts/pitch-pack.mjs";
import { makeSpend, SpendRefused } from "../scripts/lib/spend.mjs";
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
    calls.push({ ...req, ref_shas: (req.refs ?? []).map((r) => sha(readFileSync(r))) });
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
  assert.equal(calls[0].refs.length, 1);
  assert.notEqual(calls[0].refs[0], join(dir, "pitch/site.png"));
  assert.deepEqual(calls[0].ref_shas, [sha(readFileSync(join(dir, "pitch/site.png")))]);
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
  let retryCalls = 0;
  const retry = (_p, req) => {
    retryCalls++;
    return broken(_p, req);
  };
  assert.throws(() => buildPitchPack(dir, { run: retry }), /ffprobe/);
  assert.equal(retryCalls, 0, "retry must reuse recorded frame and not charge again");
  assert.equal(readFileSync(join(dir, "ledger.jsonl"), "utf8").trim().split("\n").length, 1);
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
  const noRefRegistry = {
    capabilities: {
      image: {
        adapters: {
          "no-refs": { path: "providers/image/gpt-image.mjs", refs: false, tier: "plugin", est_usd: 0.05 },
        },
      },
    },
  };
  setSpec(dir, { adapter: "no-refs", budget: { cap_usd: 1 } });
  const { run, calls } = fakeRun();
  assert.throws(() => buildPitchPack(dir, { registry: noRefRegistry, run }), /does not accept reference images/);
  assert.equal(calls.length, 0);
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
  assert.match(bad((s) => (s.styleframes[0].id = 1)), /id must be/);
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

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

test("finding 1: unowned message.md is never destroyed (wrong dir, fresh dir, or human-edited)", (t) => {
  // Wrong directory: no pitch.json, no pitch-pack.json, only an authored message
  const wrongDir = mkdtempSync(join(tmpdir(), "vf-pitch-wrong-"));
  t.after(() => rmSync(wrongDir, { recursive: true, force: true }));
  mkdirSync(join(wrongDir, "pitch"));
  writeFileSync(join(wrongDir, "pitch/message.md"), "# Hand-written pitch\nDo not touch.\n");
  assert.throws(() => buildPitchPack(wrongDir), /no pitch\.json/);
  assert.equal(readFileSync(join(wrongDir, "pitch/message.md"), "utf8"), "# Hand-written pitch\nDo not touch.\n");

  // Valid pitch.json, no pitch-pack.json, existing authored message.md -> refuse collision before generating
  const freshDir = project(t);
  writeFileSync(join(freshDir, "pitch/message.md"), "# Authored before tool\n");
  const { run, calls } = fakeRun();
  assert.throws(() => buildPitchPack(freshDir, { run }), /not created by pitch-pack/);
  assert.equal(calls.length, 0);
  assert.equal(readFileSync(join(freshDir, "pitch/message.md"), "utf8"), "# Authored before tool\n");

  // Tool-created pack where human later edits message.md -> refuse to overwrite human edit
  const editedDir = project(t);
  buildPitchPack(editedDir);
  writeFileSync(join(editedDir, "pitch/message.md"), "# Human edited this\n");
  assert.throws(() => buildPitchPack(editedDir), /not created by pitch-pack/);
  assert.equal(readFileSync(join(editedDir, "pitch/message.md"), "utf8"), "# Human edited this\n");

  // Unowned pitch-pack.json or existing image with another extension is never overwritten
  const badPackDir = project(t);
  writeFileSync(join(badPackDir, "pitch/pitch-pack.json"), JSON.stringify({ custom: true }));
  assert.throws(() => buildPitchPack(badPackDir), /not created by pitch-pack/);
  assert.deepEqual(JSON.parse(readFileSync(join(badPackDir, "pitch/pitch-pack.json"), "utf8")), { custom: true });

  const jpgCollideDir = project(t, PAID);
  writeFileSync(join(jpgCollideDir, "pitch/opening.gpt-image.jpg"), "pre-existing photo");
  approvePitch(jpgCollideDir, "A. Person");
  const collidePack = buildPitchPack(jpgCollideDir, { run: fakeRun().run });
  assert.equal(collidePack.styleframes[0].image, "pitch/opening.gpt-image-2.png");
  assert.equal(readFileSync(join(jpgCollideDir, "pitch/opening.gpt-image.jpg"), "utf8"), "pre-existing photo");
});

test("finding 2: paid execution rejects approval without a non-empty approver name", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const approved = JSON.parse(readFileSync(join(dir, "pitch.json"), "utf8"));
  const { run, calls } = fakeRun();

  // Removing approval.by must block paid calls
  const noBy = structuredClone(approved);
  delete noBy.approval.by;
  writeFileSync(join(dir, "pitch.json"), JSON.stringify(noBy));
  assert.throws(() => buildPitchPack(dir, { run }), /no valid approval/);

  // Whitespace-only approval.by must also block paid calls
  const blankBy = structuredClone(approved);
  blankBy.approval.by = "   ";
  writeFileSync(join(dir, "pitch.json"), JSON.stringify(blankBy));
  assert.throws(() => buildPitchPack(dir, { run }), /no valid approval/);
  assert.equal(calls.length, 0);
});

test("finding 3: frame history survives adapter switches and verifies stored file digest", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const approvedSpec = readFileSync(join(dir, "pitch.json"), "utf8");
  const first = fakeRun();
  const paidPack = buildPitchPack(dir, { run: first.run });
  assert.equal(paidPack.status, "ready");
  assert.equal(first.calls.length, 2);

  // Switch to mock and build
  setSpec(dir, { adapter: "mock" });
  assert.equal(buildPitchPack(dir).status, "mock");

  // Restore original approved paid spec -> both paid frames must be reused with 0 paid calls
  writeFileSync(join(dir, "pitch.json"), approvedSpec);
  const second = fakeRun();
  const restored = buildPitchPack(dir, { run: second.run });
  assert.equal(restored.status, "ready");
  assert.equal(second.calls.length, 0, "paid frames must be reused from persistent history");
  assert.deepEqual(
    restored.styleframes.map((s) => s.image),
    paidPack.styleframes.map((s) => s.image),
  );

  // Brief edit whose replacement fails before succeeding must not discard previous paid frame history
  const editedSpec = JSON.parse(approvedSpec);
  editedSpec.styleframes[0].brief = "a brand new brief that will fail on generation";
  writeFileSync(join(dir, "pitch.json"), JSON.stringify(editedSpec));
  approvePitch(dir, "A. Person");
  assert.throws(() => buildPitchPack(dir, { run: fakeRun({ failOn: 1 }).run }), /provider down/);
  writeFileSync(join(dir, "pitch.json"), approvedSpec);
  const revertRun = fakeRun();
  assert.equal(buildPitchPack(dir, { run: revertRun.run }).status, "ready");
  assert.equal(revertRun.calls.length, 0, "reverting after failed brief replacement reuses prior paid frames");

  // Tamper with a stored frame file -> digest mismatch must refuse reuse and regenerate under a new name
  const firstImg = join(dir, paidPack.styleframes[0].image);
  writeFileSync(firstImg, "tampered bytes");
  const third = fakeRun();
  const rebuilt = buildPitchPack(dir, { run: third.run });
  assert.equal(third.calls.length, 1, "only the tampered frame is regenerated");
  assert.notEqual(rebuilt.styleframes[0].image, paidPack.styleframes[0].image);
  assert.equal(readFileSync(firstImg, "utf8"), "tampered bytes", "tampered file is not overwritten");
});

test("finding 4: capture bytes are snapshotted immutably for all adapter calls", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const capturePath = join(dir, "pitch/site.png");
  const approvedSha = sha(readFileSync(capturePath));
  const seenShas = [];
  const seenPaths = [];
  const run = (_p, req) => {
    seenPaths.push(req.refs[0]);
    seenShas.push(sha(readFileSync(req.refs[0])));
    if (seenShas.length === 1) {
      // Mutate the original site capture while frame 1 is generating
      draw(capturePath, "0x00ff00", "x=10:y=10:w=100:h=100:color=0xff00ff");
      assert.notEqual(sha(readFileSync(capturePath)), approvedSha);
    }
    const x = seenShas.length === 1 ? 0 : 400;
    draw(req.out_path, "0x102040", `x=${x}:y=0:w=200:h=360:color=0xff8800`);
    return { image_path: req.out_path, refs_used: req.refs.length, cost_usd: 0.05 };
  };
  const pack = buildPitchPack(dir, { run });
  assert.equal(pack.status, "ready");
  assert.deepEqual(seenShas, [approvedSha, approvedSha], "both calls must receive exact approved capture bytes");
  assert.notEqual(seenPaths[0], capturePath, "adapter must receive immutable snapshot, not mutable capture path");
  assert.equal(seenPaths[0], seenPaths[1], "both calls must share the same immutable snapshot");
  assert.ok(!existsSync(seenPaths[0]), "temporary snapshot must be cleaned up after the run");
});

test("finding 5: per-pitch lock and spend lock prevent concurrent duplicate charges", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  let nestedCalls = 0;
  let nestedErr = null;
  const inner = fakeRun();
  const run = (p, req) => {
    if (inner.calls.length === 0) {
      // Concurrent in-process invocation while lock is held
      try {
        buildPitchPack(dir, {
          run: () => {
            nestedCalls++;
            throw new Error("should never run");
          },
        });
      } catch (e) {
        nestedErr = e;
      }
    }
    return inner.run(p, req);
  };
  const pack = buildPitchPack(dir, { run });
  assert.equal(pack.status, "ready");
  assert.equal(inner.calls.length, 2);
  assert.equal(nestedCalls, 0);
  assert.ok(nestedErr, "concurrent buildPitchPack must be rejected by lock");
  assert.match(nestedErr.message, /already in progress|locked/i);

  // Separate-process CLI contention on a mock project (never invokes a paid adapter)
  const mockDir = project(t);
  let childResult = null;
  const mockInner = fakeRun();
  buildPitchPack(mockDir, {
    run: (p, req) => {
      if (mockInner.calls.length === 0) {
        childResult = spawnSync("node", [CLI, mockDir], { encoding: "utf8" });
      }
      return mockInner.run(p, req);
    },
  });
  assert.equal(childResult.status, 1, "concurrent CLI invocation must exit 1");
  assert.match(childResult.stderr, /already in progress|locked/i);

  // Spend-cap lock: two overlapping paid calls under a cap that only fits one
  const spendDir = mkdtempSync(join(tmpdir(), "vf-spend-lock-"));
  t.after(() => rmSync(spendDir, { recursive: true, force: true }));
  const reg = { capabilities: { image: { adapters: { p: { tier: "plugin", est_usd: 0.05 } } } } };
  const spend = makeSpend({ projDir: spendDir, manifest: { budget: { cap_usd: 0.08 } }, registry: reg });
  let secondRan = false;
  let secondErr = null;
  spend("image", "p", { scene: "one" }, () => {
    try {
      spend("image", "p", { scene: "two" }, () => {
        secondRan = true;
        return { cost_usd: 0.05 };
      });
    } catch (e) {
      secondErr = e;
    }
    return { cost_usd: 0.05 };
  });
  assert.equal(secondRan, false);
  assert.ok(secondErr instanceof SpendRefused, `expected SpendRefused, got ${secondErr}`);

  // Stale lock left by a dead process fails closed with a clear message naming the lock and dead PID
  const staleDir = project(t);
  const dead = spawnSync("node", ["-e", "process.exit(0)"]);
  const staleLock = join(staleDir, "pitch/.pitch-pack.lock");
  writeFileSync(
    staleLock,
    JSON.stringify({ owner: "pitch-pack", pid: dead.pid, token: "deadbeef", started_at: new Date().toISOString() }),
  );
  assert.throws(
    () => buildPitchPack(staleDir),
    (e) => e.message.includes(".pitch-pack.lock") && e.message.includes(String(dead.pid)),
  );
  assert.ok(existsSync(staleLock), "stale lock must not be removed automatically");
  unlinkSync(staleLock);
  assert.equal(buildPitchPack(staleDir).status, "mock");
  assert.ok(!existsSync(staleLock), "lock must be released after run");
});

test("round 2 finding 1: message.md created or edited during generation is never overwritten", (t) => {
  // Case A: message.md created by a human while paid adapter is running
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const inner = fakeRun();
  const run = (p, req) => {
    const res = inner.run(p, req);
    if (inner.calls.length === 1) {
      writeFileSync(join(dir, "pitch/message.md"), "# Human draft written mid-run\n");
    }
    return res;
  };
  assert.throws(() => buildPitchPack(dir, { run }), /message\.md/);
  assert.equal(readFileSync(join(dir, "pitch/message.md"), "utf8"), "# Human draft written mid-run\n");
  assert.equal(packOf(dir).status, "incomplete", "pack must not claim ready when message write was refused");
  // Removing the conflicting file and re-running reuses both paid frames with 0 adapter calls
  unlinkSync(join(dir, "pitch/message.md"));
  const retry = fakeRun();
  assert.equal(buildPitchPack(dir, { run: retry.run }).status, "ready");
  assert.equal(retry.calls.length, 0, "paid frames generated before refusal must not be lost");

  // Case B: existing tool-owned message.md edited by a human while remake adapter is running
  const inner2 = fakeRun();
  assert.throws(
    () =>
      buildPitchPack(dir, {
        remake: "opening",
        run: (p, req) => {
          const res = inner2.run(p, req);
          writeFileSync(join(dir, "pitch/message.md"), "# Human edit during remake\n");
          return res;
        },
      }),
    /message\.md/,
  );
  assert.equal(readFileSync(join(dir, "pitch/message.md"), "utf8"), "# Human edit during remake\n");
});

test("round 2 finding 2: hand-edited pack metadata is never silently dropped or overwritten", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  buildPitchPack(dir, { run: fakeRun().run });

  // Add human-authored notes to the generated pack
  const packPath = join(dir, "pitch/pitch-pack.json");
  const edited = JSON.parse(readFileSync(packPath, "utf8"));
  edited.notes = "Client asked for warmer dusk light";
  writeFileSync(packPath, JSON.stringify(edited, null, 2) + "\n");

  const { run, calls } = fakeRun();
  assert.throws(() => buildPitchPack(dir, { run }), /pitch-pack\.json/);
  assert.equal(calls.length, 0, "refusal must happen before any adapter call");
  assert.equal(JSON.parse(readFileSync(packPath, "utf8")).notes, "Client asked for warmer dusk light");

  // Even without frame-history.json, a schema-valid pack containing unknown human metadata is refused
  const legacyEditedDir = project(t);
  writeFileSync(
    join(legacyEditedDir, "pitch/pitch-pack.json"),
    JSON.stringify({ version: "1", status: "incomplete", styleframes: [], notes: "hand-written note" }),
  );
  assert.throws(() => buildPitchPack(legacyEditedDir), /pitch-pack\.json/);
  assert.equal(
    JSON.parse(readFileSync(join(legacyEditedDir, "pitch/pitch-pack.json"), "utf8")).notes,
    "hand-written note",
  );
});

test("round 2 finding 3: imported paid frames from previous-format pack survive a failed replacement", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const originalSpec = readFileSync(join(dir, "pitch.json"), "utf8");

  // Create an incomplete paid pack (frame 1 paid, frame 2 failed) and simulate pre-history format
  assert.throws(() => buildPitchPack(dir, { run: fakeRun({ failOn: 2 }).run }), /provider down/);
  assert.ok(!existsSync(join(dir, "pitch/message.md")));
  unlinkSync(join(dir, "pitch/frame-history.json"));
  assert.equal(packOf(dir).styleframes.length, 1);

  // Switch request to a new brief, approve, and fail on the first replacement call
  const changed = JSON.parse(originalSpec);
  changed.styleframes[0].brief = "completely different opening brief that fails";
  writeFileSync(join(dir, "pitch.json"), JSON.stringify(changed));
  approvePitch(dir, "A. Person");
  assert.throws(() => buildPitchPack(dir, { run: fakeRun({ failOn: 1 }).run }), /provider down/);

  // Restore original approved spec: frame 1 must be reused from imported history, only frame 2 generated
  writeFileSync(join(dir, "pitch.json"), originalSpec);
  const restored = fakeRun();
  restored.calls.push(null); // draw right block so frame 2 differs from frame 1
  const pack = buildPitchPack(dir, { run: restored.run });
  assert.equal(pack.status, "ready");
  assert.equal(restored.calls.length - 1, 1, "imported frame 1 must not be paid for again");
});

test("round 2 finding 4: simultaneous processes hitting the same stale lock both stop safely", async (t) => {
  const dir = project(t);
  const dead = spawnSync("node", ["-e", "process.exit(0)"]);
  const lockPath = join(dir, "pitch/.pitch-pack.lock");
  writeFileSync(
    lockPath,
    JSON.stringify({ owner: "pitch-pack", pid: dead.pid, token: "deadbeef", started_at: new Date().toISOString() }),
  );

  const runChild = () =>
    new Promise((resolveRun) => {
      const child = spawn("node", [CLI, dir], { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (code) => resolveRun({ code, stderr }));
    });

  const [a, b] = await Promise.all([runChild(), runChild()]);
  assert.equal(a.code, 1, `process A must refuse stale lock, stderr=${a.stderr}`);
  assert.equal(b.code, 1, `process B must refuse stale lock, stderr=${b.stderr}`);
  for (const res of [a, b]) {
    assert.ok(res.stderr.includes(".pitch-pack.lock"), res.stderr);
    assert.ok(res.stderr.includes(String(dead.pid)), res.stderr);
  }
  assert.ok(existsSync(lockPath), "stale lock must remain until removed by a person");
  assert.ok(!existsSync(join(dir, "pitch/pitch-pack.json")), "neither process may enter the protected section");

  // Once a person removes the stale lock, a run succeeds
  unlinkSync(lockPath);
  const clean = await runChild();
  assert.equal(clean.code, 0, clean.stderr);
});
