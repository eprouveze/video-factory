import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

import { buildPrevisHtml, buildScene, frameAtTime, poseAt, renderPrevisMp4 } from "../scripts/previs.mjs";

const load = (name) => JSON.parse(readFileSync(new URL(`../scripts/cpp-greybox/${name}`, import.meta.url), "utf8"));
const SCENES = { "30 s sample": load("sample-30s-shots.json"), "shop interior": load("sample-shop-shots.json") };
const tiny = (over = {}) => ({ width: 64, height: 64, fps: 24, shots: [{ frames: 24, ...over }] });

test("bad specs are rejected and never clamped", () => {
  assert.throws(() => buildPrevisHtml({ shots: [] }), /non-empty shots/);
  assert.throws(() => buildPrevisHtml({ shots: [{ frames: 4000 }] }), /exceeds hard limit/);
  assert.throws(() => buildPrevisHtml(tiny({ camera: { from: [0, "high", 1] } })), /shots\[0\].*finite numbers/);
  assert.throws(() => buildPrevisHtml(tiny({ camera: { from: [0, 1] } })), /shots\[0\].*three per position/);
  assert.throws(() => buildPrevisHtml(tiny({ fov: 180 })), /shots\[0\]\.fov/);
  assert.throws(() => buildPrevisHtml({ ...tiny(), props: [{ center: [0, null, 0] }] }), /props\[0\]/);
});

for (const [name, spec] of Object.entries(SCENES)) {
  test(`${name}: camera equals the spec at the first and last frame of every shot, in the page's own code`, () => {
    // Take scene and math out of the generated page, so this fails if the page drifts from the module.
    const html = buildPrevisHtml(spec);
    const inline = html.match(/const S = [\s\S]*?(?=\nconst \$ = )/)[0];
    const page = vm.runInNewContext(`${inline}\n({ S, at: (f) => JSON.stringify(poseAt(S.shots, f)) })`);
    let start = 0;
    spec.shots.forEach((shot, i) => {
      const first = JSON.parse(page.at(start));
      const final = JSON.parse(page.at(start + shot.frames - 1));
      assert.equal(first.index, i);
      assert.equal(final.index, i);
      const near = (got, want) => got.forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 1e-9, `${shot.name}: ${got} != ${want}`));
      near(first.pos, shot.camera.from);
      near(first.target, shot.target.from);
      near(final.pos, shot.camera.to);
      near(final.target, shot.target.to);
      start += shot.frames;
    });
    assert.equal(page.S.totalFrames, start);
  });
}

test("easing is the C++ renderer's smoothstep", () => {
  const cpp = readFileSync(new URL("../scripts/cpp-greybox/greybox_render.cpp", import.meta.url), "utf8");
  assert.match(cpp, /double u = t \* t \* \(3\.0 - 2\.0 \* t\);/);
  const { shots } = buildScene(tiny({ frames: 5, camera: { from: [0, 0, 0], to: [1, 0, 0] } }));
  assert.deepEqual([0, 1, 2, 3, 4].map((f) => poseAt(shots, f).pos[0]), [0, 0.15625, 0.5, 0.84375, 1]);
});

test("a seek time rounded to milliseconds lands on its own frame", () => {
  for (let f = 0; f < 720; f++) assert.equal(frameAtTime(Number((f / 24).toFixed(3)), 24, 720), f);
  assert.equal(frameAtTime(99, 24, 720), 719);
});

test("the page loads nothing but pinned three.js, or nothing at all when it is inlined", () => {
  const external = (html) => [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(external(buildPrevisHtml(tiny())), ["https://cdn.jsdelivr.net/npm/three@0.149.0/build/three.min.js"]);
  assert.deepEqual(external(buildPrevisHtml(tiny(), { threeSource: 'const t="149"' })), []);
  assert.throws(() => buildPrevisHtml(tiny(), { threeSource: 'const t="150"' }), /three@0\.149\.0/);
});

test("names from the spec cannot break out of the page", () => {
  const html = buildPrevisHtml(tiny({ name: "</script><img src=x>" }), { title: "<b>$& {{SCENE}}" });
  assert.ok(!html.includes("<img src=x>"));
  assert.ok(html.includes("<title>&lt;b>$&amp; {{SCENE}}</title>"));
});

// HyperFrames is not a dependency of this repo, so ffmpeg stands in for its CLI here.
function fakeHyperframes(seconds, seen = {}) {
  return (cmd, args, { cwd }) => {
    seen.call = [cmd, ...args];
    seen.html = readFileSync(join(cwd, "index.html"), "utf8");
    seen.config = JSON.parse(readFileSync(join(cwd, "hyperframes.json"), "utf8"));
    if (seconds === null) return { status: 0 };
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=s=64x64:r=24", "-t", String(seconds), args[args.indexOf("-o") + 1]]);
    return { status: 0 };
  };
}

test("mp4: hands HyperFrames the same page and accepts only the authored duration", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-previs-test-"));
  const outPath = join(dir, "out.mp4");
  try {
    const seen = {};
    const res = renderPrevisMp4({ spec: tiny(), outPath, run: fakeHyperframes(1, seen) });
    assert.deepEqual(seen.call, ["npx", "hyperframes", "render", "-o", outPath, "--fps", "24"]);
    assert.deepEqual(seen.config.compositions.main, { width: 64, height: 64, fps: 24 });
    assert.match(seen.html, /data-composition-id="main" data-start="0" data-duration="1" data-width="64"/);
    assert.match(seen.html, /gsap@3\.14\.2/);
    assert.equal(res.nbFrames, 24);
    assert.ok(Math.abs(res.durationS - 1) <= 0.5);

    assert.throws(() => renderPrevisMp4({ spec: tiny(), outPath, run: fakeHyperframes(2) }), /Duration fidelity failed/);
    assert.throws(() => renderPrevisMp4({ spec: tiny(), outPath, run: () => ({ status: 1, stderr: "no browser" }) }), /no browser/);
    // A CLI that says OK but writes nothing must not pass on the clip left from an earlier run.
    assert.throws(() => renderPrevisMp4({ spec: tiny(), outPath, run: fakeHyperframes(null) }));
    assert.equal(existsSync(outPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
