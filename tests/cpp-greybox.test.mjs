import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  compileRenderer,
  renderGreybox,
  validateAndSerializeSpec,
} from "../scripts/cpp-greybox/render-greybox.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("rejects out-of-bounds frame counts loudly (no silent clamping)", () => {
  assert.throws(
    () => validateAndSerializeSpec({ width: 320, height: 180, fps: 24, shots: [{ frames: 4000 }] }),
    /exceeds hard limit/,
  );
  assert.throws(
    () => validateAndSerializeSpec({ width: 320, height: 180, fps: 24, shots: [{ frames: 0 }] }),
    /positive integer/,
  );
  assert.throws(
    () => validateAndSerializeSpec({ width: 320, height: 180, fps: 24, shots: [] }),
    /non-empty shots/,
  );
});

test("compiles and renders distinct --limb-free vs full stand-in MP4 with exact duration fidelity", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-cpp-greybox-test-"));
  try {
    const binPath = compileRenderer({ outBin: join(dir, "greybox_render") });
    const spec = {
      width: 320,
      height: 180,
      fps: 24,
      actor: { pos: [0, 0, 0], yaw: 0.2 },
      props: [{ center: [1.8, 0.8, 1.5], size: [1.0, 1.6, 0.8], color: "#557799" }],
      shots: [{
        frames: 24,
        camera: { from: [0, 1.6, -4.0], to: [0.4, 1.6, -3.5] },
        target: { from: [0, 1.1, 0], to: [0, 1.1, 0] },
      }],
    };
    const fullOut = join(dir, "full.mp4");
    const limbFreeOut = join(dir, "limb-free.mp4");

    const fullRes = await renderGreybox({ spec, outPath: fullOut, limbFree: false, binPath });
    const limbFreeRes = await renderGreybox({ spec, outPath: limbFreeOut, limbFree: true, binPath });

    assert.equal(fullRes.nbFrames, 24);
    assert.equal(limbFreeRes.nbFrames, 24);
    assert.ok(fullRes.durationDeltaS <= 0.5, `delta=${fullRes.durationDeltaS}`);
    assert.ok(limbFreeRes.durationDeltaS <= 0.5, `delta=${limbFreeRes.durationDeltaS}`);
    assert.ok(statSync(fullOut).size > 500);
    assert.ok(statSync(limbFreeOut).size > 500);
    assert.notDeepEqual(readFileSync(fullOut), readFileSync(limbFreeOut), "limb-free output must differ from full rig");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sample 30s spec validates to 720 frames @ 24fps", () => {
  const sample = JSON.parse(readFileSync(join(ROOT, "scripts/cpp-greybox/sample-30s-shots.json"), "utf-8"));
  const serialized = validateAndSerializeSpec(sample);
  assert.equal(serialized.totalFrames, 720);
  assert.equal(serialized.fps, 24);
});
