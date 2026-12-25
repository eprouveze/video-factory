import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EASINGS, MIN_MOTION_FRAMES, ease, landOn, motionFrames, msToFrames, progress, staggerOffsets } from "../scripts/lib/motion.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`);

test("every easing starts at 0, ends at 1, and only out-back goes past the end", () => {
  for (const name of Object.keys(EASINGS)) {
    near(ease(name, 0), 0, `${name}(0)`);
    near(ease(name, 1), 1, `${name}(1)`);
    near(ease(name, -3), 0, `${name} before`);
    near(ease(name, 7), 1, `${name} after`);
    const top = Math.max(...Array.from({ length: 101 }, (_, i) => ease(name, i / 100)));
    if (name === "out-back") assert.ok(top > 1.04 && top < 1.06, `overshoot ${top}`);
    else assert.ok(top <= 1 + 1e-9, `${name} overshoots`);
  }
  assert.throws(() => ease("bounce", 0.5), /Unknown easing "bounce"/);
});

test("stagger gaps shrink and the wave never lasts more than 0.9 s", () => {
  const o = staggerOffsets(5);
  const gaps = o.slice(1).map((v, i) => v - o[i]);
  assert.equal(o[0], 0);
  gaps.slice(1).forEach((g, i) => assert.ok(g < gaps[i], "each gap is shorter than the one before"));
  assert.ok(staggerOffsets(40, { step: 200 }).at(-1) <= 900 + 1e-9);
  assert.deepEqual(staggerOffsets(0), []);
});

test("frames: 24 and 30 fps, a floor of four, and landing on a word", () => {
  assert.equal(msToFrames(450, 24), 11);
  assert.equal(msToFrames(450, 30), 14);
  assert.equal(motionFrames(50, 30), MIN_MOTION_FRAMES);
  assert.equal(landOn(1000, 450), 550);
  assert.equal(landOn(100, 450), 0);
  assert.equal(progress(100, 200, 450), 0);
  assert.equal(progress(700, 200, 450), 1);
  assert.equal(progress(200, 200, 0), 1);
});

test("the Python mirror gives the same numbers", () => {
  const py = JSON.parse(execFileSync("python3", ["-B", join(ROOT, "scripts/motion_easing.py")], { encoding: "utf8" }));
  assert.deepEqual(Object.keys(py.easings).sort(), Object.keys(EASINGS).sort());
  for (const [name, values] of Object.entries(py.easings)) values.forEach((v, i) => near(v, ease(name, i / 20), `${name}(${i / 20})`));
  for (const [n, values] of Object.entries(py.stagger)) staggerOffsets(Number(n)).forEach((v, i) => near(values[i], v, `stagger ${n}[${i}]`));
  py.progress.forEach((v, i) => near(v, progress(i * 50, 200, 450), `progress ${i * 50}`));
  assert.deepEqual(py.frames, [24, 30].flatMap((fps) => [0, 50, 250, 450, 700].map((ms) => [msToFrames(ms, fps), motionFrames(ms, fps)])));
  assert.deepEqual(py.land_on, [landOn(1000, 450), landOn(100, 450)]);
});
