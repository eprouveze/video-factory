// The producer must record the image file the adapter really wrote. An adapter that returns
// JPEG bytes writes .jpg even when .png was requested; the manifest used to keep the .png.
// Runs the real producer in a copy of the repo with fake local adapters: no network, no keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { producedAsset } from "../scripts/lib/asset-path.mjs";

const ROOT = resolve(import.meta.dirname, "..");

const FAKE_IMAGE = `import { readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
const req = JSON.parse(readFileSync(0, "utf8"));
const out = process.env.FAKE_EXT ? req.out_path.replace(/\\.png$/, process.env.FAKE_EXT) : req.out_path;
mkdirSync(dirname(out), { recursive: true });
execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=1280x720:d=1", "-frames:v", "1", out]);
process.stdout.write(JSON.stringify({ image_path: out, refs_used: 0 }));
`;
const FAKE_CLIP = `import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
const req = JSON.parse(readFileSync(0, "utf8"));
mkdirSync(dirname(req.out_path), { recursive: true });
writeFileSync(req.out_path + ".request.json", JSON.stringify(req));
writeFileSync(req.out_path, "");
process.stdout.write(JSON.stringify({ clip_path: req.out_path, duration_ms: 5000 }));
`;

const scene = (id, visual, graphics) => ({
  id,
  tts_script: "Plan first and then build every layer on purpose.",
  duration_estimate_s: 5,
  duration_ms: 5000,
  _audio: "audio/none.mp3",
  visual,
  graphics,
});
const manifest = () => ({
  version: "1",
  title: "t",
  format: ["16:9"],
  fps: 30,
  brand: { palette: ["#0b0b0f", "#ffd24a"] },
  hook: { type: "bold_claim", text: "Plan first." },
  music: "audio/none.mp3",
  grid: { snapped: false },
  through_line: {
    kind: "counter",
    label: "layers",
    states: [
      { scene: "s1", value: 1 },
      { scene: "s2", value: 2 },
      { scene: "s3", value: 3 },
    ],
  },
  scenes: [
    scene("s1", { source: "code", component: "TitleCard", props: { headline: "Plan first." } }, [
      { kind: "strike", anchor: "then build", props: { text: "guess" } },
    ]),
    scene("s2", { source: "image", visual_brief: "a quiet workshop bench at dawn" }, [
      { kind: "checklist", anchor: "then build", props: { items: ["voice", "picture"] } },
    ]),
    scene("s3", { source: "clip", ref_lock: true, visual_brief: "hands sanding a small wooden boat" }, [
      { kind: "gauge", anchor: "then build", props: { value: 0.5 } },
    ]),
  ],
});

function produce(ext, edit = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "vf-img-path-"));
  try {
    for (const d of ["scripts", "providers"]) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
    writeFileSync(join(dir, "providers/image/fake.mjs"), FAKE_IMAGE);
    writeFileSync(join(dir, "providers/clip/fake.mjs"), FAKE_CLIP);
    const regPath = join(dir, "providers/providers.json");
    const reg = JSON.parse(readFileSync(regPath, "utf8"));
    for (const cap of ["image", "clip"]) {
      reg.capabilities[cap] = { default: "fake", adapters: { fake: { path: `providers/${cap}/fake.mjs`, tier: "core" } } };
    }
    writeFileSync(regPath, JSON.stringify(reg));
    const proj = join(dir, "proj");
    mkdirSync(proj);
    const plan = manifest();
    edit(plan);
    writeFileSync(join(proj, "manifest.json"), JSON.stringify(plan));
    try {
      execFileSync("node", [join(dir, "scripts/produce.mjs"), proj], {
        encoding: "utf8",
        stdio: "pipe",
        env: { ...process.env, FAKE_EXT: ext },
      });
    } catch (e) {
      e.saved = JSON.parse(readFileSync(join(proj, "manifest.json"), "utf8"));
      throw e;
    }
    const out = JSON.parse(readFileSync(join(proj, "manifest.json"), "utf8"));
    const [, image, clip] = out.scenes;
    return {
      asset: image.visual.asset,
      assetExists: existsSync(join(proj, image.visual.asset)),
      imageLook: image._look,
      clipLook: clip._look,
      refFrame: JSON.parse(readFileSync(join(proj, "clips/s3.mp4.request.json"), "utf8")).ref_frame,
      proj,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("produce: an adapter that wrote .jpg is recorded as .jpg, and the look check reads that file", () => {
  const r = produce(".jpg");
  assert.equal(r.asset, "assets/s2.jpg");
  assert.ok(r.assetExists, "the recorded asset must exist on disk");
  assert.ok(r.imageLook, "image look check ran on the real file");
  assert.ok(r.clipLook, "reference-frame look check ran on the real file");
  assert.equal(r.refFrame, join(r.proj, "frames/s3.jpg"));
});

test("produce: an adapter that wrote the requested .png is unchanged", () => {
  const r = produce("");
  assert.equal(r.asset, "assets/s2.png");
  assert.ok(r.assetExists);
  assert.equal(r.refFrame, join(r.proj, "frames/s3.png"));
});

test("produce: a plan whose measured length misses total_frames fails, with its assets saved", () => {
  // planned 5 + 5 + 6 s = 480 frames; the clip comes back at 5 s, so 450 play
  const plan = (total_frames) => (m) => {
    m.total_frames = total_frames;
    delete m.scenes[2].duration_ms;
    m.scenes[2].duration_estimate_s = 6;
  };
  assert.throws(() => produce("", plan(480)), (e) => {
    assert.equal(e.status, 1);
    assert.match(e.stderr, /\[frames\].*450 frames but total_frames is 480/);
    assert.equal(e.saved.scenes[2].duration_ms, 5000);
    assert.equal(e.saved.scenes[1].visual.asset, "assets/s2.png");
    return true;
  });
});

test("producedAsset falls back to the requested path when the report is missing or outside the project", () => {
  assert.equal(producedAsset("/p", "/p/assets/a.jpg", "assets/a.png"), "assets/a.jpg");
  assert.equal(producedAsset("/p", undefined, "assets/a.png"), "assets/a.png");
  assert.equal(producedAsset("/p", "/elsewhere/a.jpg", "assets/a.png"), "assets/a.png");
});
