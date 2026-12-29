import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const CHECK = join(import.meta.dirname, "..", "scripts", "stray_frame_check.py");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

// Each film is 48 frames at 24 fps; `lum` is the brightness of frame N.
function check(lum, ...args) {
  const dir = mkdtempSync(join(tmpdir(), "stray-"));
  try {
    const film = join(dir, "film.mkv");
    const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
      `color=black:s=64x36:r=24:d=2,format=gray,geq=lum='${lum}'`, "-c:v", "ffv1", film], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    return spawnSync("python3", [CHECK, film, ...args], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a one-frame and a two-frame slip are found with their times", { skip: !hasFfmpeg }, () => {
  for (const [lum, line] of [["if(eq(N,24),200,60)", "frames 24-24 (1 frame(s)) at 0:01.00"],
    ["if(between(N,24,25),200,60)", "frames 24-25 (2 frame(s)) at 0:01.00"]]) {
    const r = check(lum);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stdout.includes(line), r.stdout);
  }
});

test("a slip at a join between two shots is found", { skip: !hasFfmpeg }, () => {
  const r = check("if(lt(N,24),60,if(eq(N,24),200,120))");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /1 stray shot/);
});

test("a normal cut and a fast fade are not slips", { skip: !hasFfmpeg }, () => {
  for (const lum of ["if(lt(N,24),60,200)", "clip((N-20)*25,0,250)"]) {
    const r = check(lum);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
  assert.equal(check("clip((N-20)*25,0,250)", "--ratio", "0").status, 1);
});

test("the film review reports a stray shot with its time", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "stray-review-"));
  try {
    const film = join(dir, "film.mp4");
    const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
      "testsrc2=s=1280x720:r=24:d=4,negate=enable='eq(n,48)'", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
      "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", film], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    const r = spawnSync("node", [join(import.meta.dirname, "..", "scripts", "review-video.mjs"), film, "--json"], { encoding: "utf8" });
    const stray = JSON.parse(r.stdout).issues.filter((i) => i.category === "stray_shot");
    assert.deepEqual(stray.map((i) => [i.timestamp, i.severity]), [["00:02", "warning"]], r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a review whose check crashes says so", { skip: !hasFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), "stray-crash-"));
  try {
    const film = join(dir, "film.mp4");
    spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=24:d=1", "-pix_fmt", "yuv420p", film]);
    const r = spawnSync("node", [join(import.meta.dirname, "..", "scripts", "review-video.mjs"), film, "--json"],
      { encoding: "utf8", env: { ...process.env, PYTHONHOME: "/nonexistent" } });
    const stray = JSON.parse(r.stdout).issues.filter((i) => i.category === "stray_shot");
    assert.equal(stray.length, 1);
    assert.match(stray[0].message, /did not run/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
