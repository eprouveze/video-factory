// Frame 0 is the thumbnail: a flat-colour or near-black first frame must fail the gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateFrame0, checkFrame0 } from "../scripts/review-video.mjs";

test("evaluateFrame0: poster passes, flat red and near-black fail", () => {
  assert.equal(evaluateFrame0([120, 90, 80], [70, 60, 55]).passed, true);
  const red = evaluateFrame0([200, 20, 30], [4, 3, 3]);
  assert.equal(red.passed, false);
  assert.match(red.detail, /flat colour/);
  const black = evaluateFrame0([3, 3, 3], [60, 60, 60]);
  assert.equal(black.passed, false);
  assert.match(black.detail, /near-black/);
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("checkFrame0 on real video: flat red frame 0 fails, poster-like frame 0 passes", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "frame0-"));
  try {
    const mk = (name, src) => {
      const out = join(dir, name);
      const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", src, "-t", "1", "-pix_fmt", "yuv420p", out]);
      assert.equal(r.status, 0, String(r.stderr));
      return out;
    };
    const red = checkFrame0(mk("red.mp4", "color=c=red:s=320x568:r=30"), join(dir, "red.png"));
    assert.equal(red.passed, false);
    const black = checkFrame0(mk("black.mp4", "color=c=black:s=320x568:r=30"), join(dir, "black.png"));
    assert.equal(black.passed, false);
    const poster = checkFrame0(mk("poster.mp4", "testsrc2=s=320x568:r=30"), join(dir, "poster.png"));
    assert.equal(poster.passed, true, poster.detail);
    assert.ok(existsSync(join(dir, "poster.png")), "frame0.png saved for visual review");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
