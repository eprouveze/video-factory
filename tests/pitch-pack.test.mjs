// Pitch-pack stage with local fixtures only: a drawn site capture, the mock adapter, and an
// injected runner in place of any paid adapter. No network, no keys, no spend.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { approvePitch, buildPitchPack, checkSpec, imageSettings, latestRun, MAX_MESSAGE_WORDS } from "../scripts/pitch-pack.mjs";
import { makeSpend, SpendRefused } from "../scripts/lib/spend.mjs";
import { extractPalette } from "../scripts/palette-score.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "scripts/pitch-pack.mjs");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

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
const packOf = (dir) => JSON.parse(readFileSync(join(latestRun(dir), "pitch-pack.json"), "utf8"));
const messageOf = (dir) => readFileSync(join(latestRun(dir), "message.md"), "utf8");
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

test("cli: default run writes two mock frames and draft message into its own new run folder", (t) => {
  const dir = project(t);
  const out = JSON.parse(execFileSync("node", [CLI, dir], { encoding: "utf8", stdio: "pipe" }));
  assert.equal(out.status, "mock");
  assert.equal(out.run_dir, latestRun(dir));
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
  assert.match(md, /!\[opening\]\(\.\.\/\.\.\/opening\.mock\.png\)/);
  assert.match(md, /Shall I send a one-page plan\?/);
  assert.ok(!existsSync(join(dir, "ledger.jsonl")), "a mock run spends nothing");
});

test("paid adapter needs cap_usd, matching hash, and non-empty approver in separate approval file", (t) => {
  const dir = project(t, { adapter: "gpt-image" });
  const { run, calls } = fakeRun();
  assert.throws(() => buildPitchPack(dir, { run }), /cap_usd/);
  setSpec(dir, PAID);
  assert.throws(() => buildPitchPack(dir, { run }), /no valid approval/);
  assert.throws(() => approvePitch(dir, ""), /--by/);

  // approvePitch stores approval in pitch/approvals/<hash>.json and NEVER rewrites pitch.json
  const specBefore = readFileSync(join(dir, "pitch.json"), "utf8");
  const approval = approvePitch(dir, "A. Person");
  assert.equal(readFileSync(join(dir, "pitch.json"), "utf8"), specBefore, "pitch.json must never be rewritten");
  const approvalFile = join(dir, approval.approval_path);
  assert.ok(existsSync(approvalFile));
  const saved = JSON.parse(readFileSync(approvalFile, "utf8"));
  // Re-approving appends .2.json without overwriting the first approval file
  const secondApproval = approvePitch(dir, "B. Reviewer");
  assert.notEqual(secondApproval.approval_path, approval.approval_path);
  assert.equal(JSON.parse(readFileSync(approvalFile, "utf8")).by, "A. Person");
  const secondFile = join(dir, secondApproval.approval_path);

  // Removing or blanking approval.by in the latest approval file blocks paid calls
  const noBy = structuredClone(saved);
  delete noBy.by;
  writeFileSync(secondFile, JSON.stringify(noBy));
  assert.throws(() => buildPitchPack(dir, { run }), /no valid approval/);
  const blankBy = structuredClone(saved);
  blankBy.by = "   ";
  writeFileSync(secondFile, JSON.stringify(blankBy));
  assert.throws(() => buildPitchPack(dir, { run }), /no valid approval/);
  assert.equal(calls.length, 0);

  writeFileSync(secondFile, JSON.stringify(saved));
  const pack = buildPitchPack(dir, { run });
  assert.equal(pack.status, "ready");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].refs.length, 1);
  assert.notEqual(calls[0].refs[0], join(dir, "pitch/site.png"));
  assert.notEqual(dirname(calls[0].out_path), join(dir, "pitch"), "adapter renders into private staging dir");
  assert.deepEqual(calls[0].ref_shas, [sha(readFileSync(join(dir, "pitch/site.png")))]);
  assert.equal(pack.plan_seed.brand.look_ref, "pitch/opening.gpt-image.png");
  assert.match(messageOf(dir), /^# A short film/);
  assert.equal(readFileSync(join(dir, "ledger.jsonl"), "utf8").trim().split("\n").length, 2);
  assert.ok(!readdirSync(join(dir, "pitch")).some((n) => n.startsWith(".staging-")), "staging dir cleaned up");
});

test("approval lapses when covered fields change, and survives a reworded message", (t) => {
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

test("cap and frozen stop switch hold after approval", (t) => {
  const { run, calls } = fakeRun();
  const low = project(t, { adapter: "gpt-image", budget: { cap_usd: 0.01 } });
  approvePitch(low, "A. Person");
  assert.throws(() => buildPitchPack(low, { run }), /over the \$0.01 cap/);
  const frozen = project(t, { adapter: "gpt-image", budget: { cap_usd: 1, frozen: true } });
  approvePitch(frozen, "A. Person");
  assert.throws(() => buildPitchPack(frozen, { run }), /frozen/);
  assert.equal(calls.length, 0);
});

test("immutable per-frame records prevent double charges across retries, remakes, adapter switches and tampering", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const approvedSpec = readFileSync(join(dir, "pitch.json"), "utf8");

  // Stopped run: frame 1 is recorded immediately, frame 2 fails
  assert.throws(() => buildPitchPack(dir, { run: fakeRun({ failOn: 2 }).run }), /provider down/);
  assert.equal(packOf(dir).status, "incomplete");
  assert.equal(packOf(dir).plan_seed, undefined);
  assert.ok(!existsSync(join(latestRun(dir), "message.md")));

  // Resume makes only frame 2
  const again = fakeRun();
  again.calls.push(null); // draw right block so frame 2 differs from frame 1
  const paidPack = buildPitchPack(dir, { run: again.run });
  assert.equal(paidPack.status, "ready");
  assert.equal(again.calls.length - 1, 1, "only the missing frame is made");

  // Repeat run makes nothing
  const repeat = fakeRun();
  assert.equal(buildPitchPack(dir, { run: repeat.run }).status, "ready");
  assert.equal(repeat.calls.length, 0);

  // Switching to mock and restoring approved paid spec reuses both paid frames with 0 calls
  setSpec(dir, { adapter: "mock" });
  assert.equal(buildPitchPack(dir).status, "mock");
  writeFileSync(join(dir, "pitch.json"), approvedSpec);
  const restored = fakeRun();
  const backToPaid = buildPitchPack(dir, { run: restored.run });
  assert.equal(backToPaid.status, "ready");
  assert.equal(restored.calls.length, 0, "paid frames survive adapter switches");
  assert.deepEqual(
    backToPaid.styleframes.map((s) => s.image),
    paidPack.styleframes.map((s) => s.image),
  );

  // Brief change whose replacement fails never discards prior paid frames
  const edited = JSON.parse(approvedSpec);
  edited.styleframes[0].brief = "different brief that fails";
  writeFileSync(join(dir, "pitch.json"), JSON.stringify(edited));
  approvePitch(dir, "A. Person");
  assert.throws(() => buildPitchPack(dir, { run: fakeRun({ failOn: 1 }).run }), /provider down/);
  writeFileSync(join(dir, "pitch.json"), approvedSpec);
  const afterRevert = fakeRun();
  assert.equal(buildPitchPack(dir, { run: afterRevert.run }).status, "ready");
  assert.equal(afterRevert.calls.length, 0);

  // Failed --remake keeps previous frame reusable; successful --remake creates new file and record
  assert.throws(() => buildPitchPack(dir, { run: fakeRun({ failOn: 1 }).run, remake: "opening" }), /provider down/);
  assert.equal(packOf(dir).status, "incomplete");
  const afterFailedRemake = fakeRun();
  assert.equal(buildPitchPack(dir, { run: afterFailedRemake.run }).status, "ready");
  assert.equal(afterFailedRemake.calls.length, 0);

  const remakeRun = fakeRun();
  const remade = buildPitchPack(dir, { run: remakeRun.run, remake: "opening" });
  assert.equal(remakeRun.calls.length, 1);
  assert.equal(remade.styleframes[0].image, "pitch/opening.gpt-image-2.png");
  assert.ok(existsSync(join(dir, paidPack.styleframes[0].image)), "old image file stays intact");
  const afterRemake = fakeRun();
  const reusedRemake = buildPitchPack(dir, { run: afterRemake.run });
  assert.equal(afterRemake.calls.length, 0);
  assert.equal(reusedRemake.styleframes[0].image, "pitch/opening.gpt-image-2.png");
  assert.throws(() => buildPitchPack(dir, { run: afterRemake.run, remake: "nope" }), /no styleframe/);

  // Tampering with stored image file fails digest check and regenerates under a new name
  const remadeImg = join(dir, remade.styleframes[0].image);
  writeFileSync(remadeImg, "tampered bytes");
  const tamperRun = fakeRun();
  const rebuilt = buildPitchPack(dir, { run: tamperRun.run });
  assert.equal(tamperRun.calls.length, 1);
  assert.equal(rebuilt.styleframes[0].image, "pitch/opening.gpt-image-3.png");
  assert.equal(readFileSync(remadeImg, "utf8"), "tampered bytes", "tampered file is never overwritten");
});

test("unscorable picture is recorded before scoring so retry avoids a second charge", (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  const broken = (_p, req) => (writeFileSync(req.out_path, "not an image"), { image_path: req.out_path, refs_used: 1 });
  assert.throws(() => buildPitchPack(dir, { run: broken }), /ffprobe/);
  assert.deepEqual(packOf(dir).styleframes.map((s) => s.id), ["opening"]);
  let retryCalls = 0;
  assert.throws(
    () => buildPitchPack(dir, { run: (_p, req) => (retryCalls++, broken(_p, req)) }),
    /ffprobe/,
  );
  assert.equal(retryCalls, 0, "retry must reuse recorded frame and not charge again");
  assert.equal(readFileSync(join(dir, "ledger.jsonl"), "utf8").trim().split("\n").length, 1);
});

test("nothing is ever overwritten: wrong dir, existing message, prior runs, colliding runId and image extensions", (t) => {
  // Wrong directory with hand-written pitch/message.md: fails without touching it
  const wrongDir = mkdtempSync(join(tmpdir(), "vf-pitch-wrong-"));
  t.after(() => rmSync(wrongDir, { recursive: true, force: true }));
  mkdirSync(join(wrongDir, "pitch"));
  writeFileSync(join(wrongDir, "pitch/message.md"), "# Hand-written pitch\n");
  assert.throws(() => buildPitchPack(wrongDir), /no pitch\.json/);
  assert.equal(readFileSync(join(wrongDir, "pitch/message.md"), "utf8"), "# Hand-written pitch\n");

  // Valid project with pre-existing pitch/message.md and colliding .jpg: both preserved
  const dir = project(t, PAID);
  writeFileSync(join(dir, "pitch/message.md"), "# Authored before tool\n");
  writeFileSync(join(dir, "pitch/opening.gpt-image.jpg"), "pre-existing photo");
  approvePitch(dir, "A. Person");
  const first = buildPitchPack(dir, { run: fakeRun().run });
  assert.equal(first.styleframes[0].image, "pitch/opening.gpt-image-2.png");
  assert.equal(readFileSync(join(dir, "pitch/message.md"), "utf8"), "# Authored before tool\n");
  assert.equal(readFileSync(join(dir, "pitch/opening.gpt-image.jpg"), "utf8"), "pre-existing photo");

  // Human edits to a prior run's pitch-pack.json and message.md survive subsequent runs untouched
  const firstRunDir = join(dir, first.run_dir);
  const firstPackPath = join(firstRunDir, "pitch-pack.json");
  const firstMsgPath = join(firstRunDir, "message.md");
  const editedPack = JSON.parse(readFileSync(firstPackPath, "utf8"));
  editedPack.notes = "Human review note";
  writeFileSync(firstPackPath, JSON.stringify(editedPack, null, 2) + "\n");
  writeFileSync(firstMsgPath, "# Human edited first run\n");

  // Refuses colliding runId before any paid call and without modifying existing folder
  const collideRun = fakeRun();
  assert.throws(() => buildPitchPack(dir, { runId: basename(firstRunDir), run: collideRun.run }), /EEXIST/);
  assert.equal(collideRun.calls.length, 0);
  assert.equal(JSON.parse(readFileSync(firstPackPath, "utf8")).notes, "Human review note");
  assert.equal(readFileSync(firstMsgPath, "utf8"), "# Human edited first run\n");

  // Dangling symlink at pitch/frames is refused without modifying it
  const symDir = project(t);
  symlinkSync(join(symDir, "does-not-exist"), join(symDir, "pitch/frames"));
  assert.throws(() => buildPitchPack(symDir), /must be a directory inside the project/);

  // Adapter returning a symlink outside the project is refused
  const escapeDir = project(t, PAID);
  approvePitch(escapeDir, "A. Person");
  assert.throws(
    () =>
      buildPitchPack(escapeDir, {
        run: (_p, req) => {
          symlinkSync(join(ROOT, "package.json"), req.out_path);
          return { image_path: req.out_path, refs_used: 1, cost_usd: 0.05 };
        },
      }),
    /outside the project/,
  );

  // Next run writes into a brand-new folder, leaving first run's edits intact
  const second = buildPitchPack(dir, { run: fakeRun().run });
  assert.notEqual(second.run_dir, first.run_dir);
  assert.equal(JSON.parse(readFileSync(firstPackPath, "utf8")).notes, "Human review note");
  assert.equal(readFileSync(firstMsgPath, "utf8"), "# Human edited first run\n");

  // Even a file dropped into the active run's message.md mid-run is refused without overwriting,
  // and paid frames already written to pitch/frames/ are reused on recovery
  const midDir = project(t, PAID);
  approvePitch(midDir, "A. Person");
  const inner = fakeRun();
  assert.throws(
    () =>
      buildPitchPack(midDir, {
        runId: "20261226T000000001Z-aaaaaaaa",
        run: (p, req) => {
          const res = inner.run(p, req);
          if (inner.calls.length === 1) {
            writeFileSync(join(midDir, "pitch/runs/20261226T000000001Z-aaaaaaaa/message.md"), "# Mid-run note\n");
          }
          return res;
        },
      }),
    /EEXIST/,
  );
  assert.equal(
    readFileSync(join(midDir, "pitch/runs/20261226T000000001Z-aaaaaaaa/message.md"), "utf8"),
    "# Mid-run note\n",
  );
  assert.equal(packOf(midDir).status, "incomplete");
  const recover = fakeRun();
  assert.equal(buildPitchPack(midDir, { run: recover.run }).status, "ready");
  assert.equal(recover.calls.length, 0, "paid frames survive mid-run message collision");

  // File created at target image path during adapter run or right before link() is never overwritten
  const raceDir = project(t, PAID);
  approvePitch(raceDir, "A. Person");
  const raceInner = fakeRun();
  let injectedRace = false;
  const raced = buildPitchPack(raceDir, {
    run: (p, req) => {
      if (raceInner.calls.length === 0) writeFileSync(join(raceDir, "pitch/opening.gpt-image.png"), "created during run");
      return raceInner.run(p, req);
    },
    link: (src, dst) => {
      // Simulate a file appearing right after readdirSync and right before link()
      if (!injectedRace && dst.endsWith("opening.gpt-image-2.png")) {
        injectedRace = true;
        writeFileSync(dst, "created right before link");
      }
      return linkSync(src, dst);
    },
  });
  assert.equal(raced.status, "ready");
  assert.equal(raceInner.calls.length, 2, "no repeat generation on publish collision");
  assert.equal(readFileSync(join(raceDir, "pitch/opening.gpt-image.png"), "utf8"), "created during run");
  assert.equal(readFileSync(join(raceDir, "pitch/opening.gpt-image-2.png"), "utf8"), "created right before link");
  assert.equal(raced.styleframes[0].image, "pitch/opening.gpt-image-3.png");
  assert.ok(!readdirSync(join(raceDir, "pitch")).some((n) => n.startsWith(".staging-")));
});

test("storage and spend ledger writability are verified before any paid call", (t) => {
  // Simulated exFAT / no-hard-link filesystem refuses before any paid call or run folder
  const exfatDir = project(t, PAID);
  approvePitch(exfatDir, "A. Person");
  const exfatRun = fakeRun();
  const noHardLinks = () => {
    const e = new Error("Operation not supported");
    e.code = "ENOTSUP";
    throw e;
  };
  assert.throws(() => buildPitchPack(exfatDir, { run: exfatRun.run, link: noHardLinks }), /does not support exclusive publishing/);
  assert.equal(exfatRun.calls.length, 0);
  assert.ok(!existsSync(join(exfatDir, "ledger.jsonl")));
  assert.equal(latestRun(exfatDir), null);

  // Real OS unwritable pitch/frames/ refuses before any paid call
  const roDir = project(t, PAID);
  approvePitch(roDir, "A. Person");
  const roFrames = join(roDir, "pitch/frames");
  mkdirSync(roFrames, { recursive: true });
  chmodSync(roFrames, 0o555);
  const roRun = fakeRun();
  // root ignores file permissions, so the two chmod cases can only fail closed for a normal user
  const isRoot = process.getuid?.() === 0;
  try {
    if (!isRoot) assert.throws(() => buildPitchPack(roDir, { run: roRun.run }), /does not support exclusive publishing/);
  } finally {
    chmodSync(roFrames, 0o755);
  }
  assert.equal(roRun.calls.length, 0);
  assert.ok(!existsSync(join(roDir, "ledger.jsonl")));

  // Sibling fault: read-only or symlinked ledger.jsonl refuses BEFORE calling paid fn()
  const spendDir = mkdtempSync(join(tmpdir(), "vf-spend-ro-"));
  t.after(() => rmSync(spendDir, { recursive: true, force: true }));
  const reg = { capabilities: { image: { adapters: { p: { tier: "plugin", est_usd: 0.05 } } } } };
  const spend = makeSpend({ projDir: spendDir, manifest: { budget: { cap_usd: 1 } }, registry: reg });
  const ledgerPath = join(spendDir, "ledger.jsonl");
  writeFileSync(ledgerPath, "");
  chmodSync(ledgerPath, 0o444);
  let paidCalls = 0;
  try {
    if (!isRoot) assert.throws(() => spend("image", "p", { scene: "s1" }, () => (paidCalls++, { cost_usd: 0.05 })), SpendRefused);
  } finally {
    chmodSync(ledgerPath, 0o644);
  }
  assert.equal(paidCalls, 0);

  unlinkSync(ledgerPath);
  const target = join(spendDir, "outside.txt");
  writeFileSync(target, "");
  symlinkSync(target, ledgerPath);
  assert.throws(() => spend("image", "p", { scene: "s1" }, () => (paidCalls++, { cost_usd: 0.05 })), SpendRefused);
  assert.equal(paidCalls, 0);
});

test("capture bytes are snapshotted immutably for all adapter calls", (t) => {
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
      draw(capturePath, "0x00ff00", "x=10:y=10:w=100:h=100:color=0xff00ff");
      assert.notEqual(sha(readFileSync(capturePath)), approvedSha);
    }
    const x = seenShas.length === 1 ? 0 : 400;
    draw(req.out_path, "0x102040", `x=${x}:y=0:w=200:h=360:color=0xff8800`);
    return { image_path: req.out_path, refs_used: req.refs.length, cost_usd: 0.05 };
  };
  assert.equal(buildPitchPack(dir, { run }).status, "ready");
  assert.deepEqual(seenShas, [approvedSha, approvedSha]);
  assert.notEqual(seenPaths[0], capturePath);
  assert.equal(seenPaths[0], seenPaths[1]);
  assert.ok(!existsSync(seenPaths[0]), "temporary snapshot must be cleaned up");
});

test("per-pitch lock, spend lock, and fail-closed multiprocess stale lock prevent concurrent charges", async (t) => {
  const dir = project(t, PAID);
  approvePitch(dir, "A. Person");
  let nestedCalls = 0;
  let nestedErr = null;
  const inner = fakeRun();
  buildPitchPack(dir, {
    run: (p, req) => {
      if (inner.calls.length === 0) {
        try {
          buildPitchPack(dir, { run: () => (nestedCalls++, { image_path: req.out_path, refs_used: 1 }) });
        } catch (e) {
          nestedErr = e;
        }
      }
      return inner.run(p, req);
    },
  });
  assert.equal(nestedCalls, 0);
  assert.match(nestedErr.message, /already in progress|locked/i);

  // Spend-cap lock: overlapping paid calls under a cap that fits only one
  const spendDir = mkdtempSync(join(tmpdir(), "vf-spend-lock-"));
  t.after(() => rmSync(spendDir, { recursive: true, force: true }));
  const reg = { capabilities: { image: { adapters: { p: { tier: "plugin", est_usd: 0.05 } } } } };
  const spend = makeSpend({ projDir: spendDir, manifest: { budget: { cap_usd: 0.08 } }, registry: reg });
  let secondErr = null;
  spend("image", "p", { scene: "one" }, () => {
    try {
      spend("image", "p", { scene: "two" }, () => ({ cost_usd: 0.05 }));
    } catch (e) {
      secondErr = e;
    }
    return { cost_usd: 0.05 };
  });
  assert.ok(secondErr instanceof SpendRefused);

  // Simultaneous processes hitting the same stale dead-PID lock both stop safely without unlinking it
  const staleDir = project(t);
  const dead = spawnSync("node", ["-e", "process.exit(0)"]);
  const lockPath = join(staleDir, "pitch/.pitch-pack.lock");
  writeFileSync(
    lockPath,
    JSON.stringify({ owner: "pitch-pack", pid: dead.pid, token: "deadbeef", started_at: new Date().toISOString() }),
  );
  const runChild = () =>
    new Promise((resolveRun) => {
      const child = spawn("node", [CLI, staleDir], { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (code) => resolveRun({ code, stderr }));
    });
  const [a, b] = await Promise.all([runChild(), runChild()]);
  assert.equal(a.code, 1);
  assert.equal(b.code, 1);
  for (const r of [a, b]) {
    assert.ok(r.stderr.includes(".pitch-pack.lock") && r.stderr.includes(String(dead.pid)), r.stderr);
  }
  assert.ok(existsSync(lockPath), "stale lock must not be auto-removed");
  assert.equal(latestRun(staleDir), null, "neither process may enter the protected section");

  // Once removed by a person, the run succeeds cleanly and releases its lock
  unlinkSync(lockPath);
  assert.equal((await runChild()).code, 0);
  assert.ok(!existsSync(lockPath));

  // Hard crash leaving empty run folder + dead lock after frame 1: removing lock recovers with 1 call
  const crashDir = project(t, PAID);
  approvePitch(crashDir, "A. Person");
  assert.throws(() => buildPitchPack(crashDir, { run: fakeRun({ failOn: 2 }).run }), /provider down/);
  mkdirSync(join(crashDir, "pitch/runs/20990101T000000000Z-deadbeef"));
  const crashLock = join(crashDir, "pitch/.pitch-pack.lock");
  writeFileSync(crashLock, JSON.stringify({ owner: "pitch-pack", pid: dead.pid, token: "deadbeef" }));
  assert.throws(() => buildPitchPack(crashDir, { run: fakeRun().run }), new RegExp(`pid ${dead.pid}`));
  unlinkSync(crashLock);
  const recoverCrash = fakeRun();
  recoverCrash.calls.push(null); // draw right block so frame 2 differs from frame 1
  assert.equal(buildPitchPack(crashDir, { run: recoverCrash.run }).status, "ready");
  assert.equal(recoverCrash.calls.length - 1, 1, "frame 1 reused after crash + stale-lock cleanup");
});

test("hand-set palette, model-setting approval, busy capture, and quality failure checks", (t) => {
  const dir = project(t, { site: { capture: "pitch/site.png", palette: ["#c01818"] } });
  assert.equal(buildPitchPack(dir).status, "mock");
  setSpec(dir, { ...PAID, site: { capture: "pitch/site.png", palette: ["#c01818"] } });
  approvePitch(dir, "A. Person");
  const { run, calls } = fakeRun();
  buildPitchPack(dir, { run });
  assert.match(calls[0].brief, /#c01818/);

  // Model setting change voids approval; key change does not
  const sDir = project(t, PAID);
  const cfg = join(sDir, "config.json");
  const settings = (image) => (writeFileSync(cfg, JSON.stringify({ image })), imageSettings(cfg, {}));
  approvePitch(sDir, "A. Person", { settings: settings({ openai_model: "a", openai_api_key: "x" }) });
  assert.throws(() => buildPitchPack(sDir, { run: fakeRun().run, settings: settings({ openai_model: "b" }) }), /no valid approval/);
  assert.equal(buildPitchPack(sDir, { run: fakeRun().run, settings: settings({ openai_model: "a", openai_api_key: "y" }) }).status, "ready");

  // Busy capture still yields a palette
  const noise = join(project(t), "noise.png");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "nullsrc=s=128x128:d=1,format=rgb24,geq=r='mod(X,16)*16':g='mod(Y,16)*16':b='(floor(X/16)+floor(Y/16)*8)*4'", "-frames:v", "1", noise]);
  assert.ok(extractPalette(noise).length > 0);

  // Off-palette, look-alike, and refs_used=0 fail the pack
  const build = (fake) => {
    const d = project(t, PAID);
    approvePitch(d, "A. Person");
    return { dir: d, pack: buildPitchPack(d, { run: fake }) };
  };
  const off = build(fakeRun({ bg: "0x00c020" }).run);
  assert.equal(off.pack.status, "failed");
  assert.match(off.pack.problems.join(), /opening: palette score/);
  assert.equal(off.pack.plan_seed, undefined);
  assert.match(messageOf(off.dir), /failed their check: not for sending/);
  assert.match(build(fakeRun({ same: true }).run).pack.problems.join(), /nearly the same/);
  const base = fakeRun();
  assert.match(build((p, r) => ({ ...base.run(p, r), refs_used: 0 })).pack.problems.join(), /did not reach the adapter/);
});

test("adapter that cannot take captures, has no file, or is unknown is refused", (t) => {
  const dir = project(t, { adapter: "ideogram", budget: { cap_usd: 1 } });
  assert.throws(() => buildPitchPack(dir), /no file yet/);
  setSpec(dir, { adapter: "nope" });
  assert.throws(() => buildPitchPack(dir), /unknown image adapter/);
  const noRefRegistry = {
    capabilities: {
      image: { adapters: { "no-refs": { path: "providers/image/gpt-image.mjs", refs: false, tier: "plugin", est_usd: 0.05 } } },
    },
  };
  setSpec(dir, { adapter: "no-refs", budget: { cap_usd: 1 } });
  const { run, calls } = fakeRun();
  assert.throws(() => buildPitchPack(dir, { registry: noRefRegistry, run }), /does not accept reference images/);
  assert.equal(calls.length, 0);
});

test("checkSpec rejects bad inputs including numeric frame IDs; CLI exits 2/1 on bad args/spec", (t) => {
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
  assert.match(bad((s) => (s.styleframes[1] = null)), /styleframes\[1\]\.id must be/);
  assert.match(bad((s) => (s.styleframes[0] = null)), /styleframes\[0\]\.id must be/);
  assert.match(bad((s) => (s.styleframes = [null, null])), /styleframes\[1\]\.id must be/);
  assert.match(bad((s) => { s.site = null; s.message = null; }), /site\.capture is required/);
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

  const cli = (...a) => spawnSync("node", [CLI, ...a], { encoding: "utf8" }).status;
  assert.equal(cli(), 2);
  assert.equal(cli("x", "--frobnicate"), 2);
  assert.equal(cli(project(t, { styleframes: [] })), 1);
});

test("a short write never truncates the spend ledger, and a stuck write is an error", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vf-spend-short-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = { capabilities: { image: { adapters: { p: { tier: "plugin", est_usd: 0.05 } } } } };
  const ledger = join(dir, "ledger.jsonl");
  const pay = (write) =>
    makeSpend({ projDir: dir, manifest: {}, registry, write })("image", "p", { scene: "scène-1" }, () => ({ cost_usd: 0.05 }));
  pay((fd, buf, at, len) => writeSync(fd, buf, at, Math.min(len, 7)));
  const rows = readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].scene, "scène-1");
  assert.equal(rows[0].real_usd, 0.05);
  assert.throws(() => pay(() => 0), /write stopped after 0 of/);
});
