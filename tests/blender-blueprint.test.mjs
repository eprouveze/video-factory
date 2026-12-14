import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildCameraKeyframes,
  generateBlenderBlueprintScript,
  resolutionForAspect,
} from "../scripts/lib/blender-blueprint.mjs";
import {
  loadRegistry,
  resolveDownstreamAdapter,
  buildColabBlenderArgs,
  buildDownstreamPayload,
  assertDurationFidelity,
  probeVideoStats,
  runBlenderBlueprintPipeline,
} from "../providers/clip/blender-colab-blueprint.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function makeSyntheticMp4(outPath, { frames = 120, fps = 24, size = "320x180" } = {}) {
  const dur = (frames / fps).toFixed(3);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc=duration=${dur}:size=${size}:rate=${fps}`,
      "-frames:v",
      String(frames),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      outPath,
    ],
    { stdio: "pipe" },
  );
}

test("providers.json registers blender-colab-blueprint under capabilities.clip.adapters", () => {
  const reg = loadRegistry();
  const entry = reg.capabilities.clip.adapters["blender-colab-blueprint"];
  assert.ok(entry, "blender-colab-blueprint must be registered in providers.json");
  assert.equal(entry.path, "providers/clip/blender-colab-blueprint.mjs");
  assert.equal(entry.tier, "plugin");
  assert.ok(existsSync(resolve(ROOT, entry.path)));
});

test("buildCameraKeyframes and generateBlenderBlueprintScript cover diverse camera moves", () => {
  const samples = [
    "static-shot",
    "pan-right",
    "whip-pan-left",
    "tilt-up",
    "slow-zoom-in",
    "dolly-in",
    "orbit-clockwise",
    "crane-up",
    "handheld-shot",
    "fpv",
    "08", // alias by ID
  ];
  for (const move of samples) {
    const kf = buildCameraKeyframes(move, { frames: 120, fps: 24 });
    assert.ok(kf.keyframes.length >= 2, `expected >=2 keyframes for ${move}`);
    assert.equal(kf.keyframes[0].frame, 1);
    assert.equal(kf.keyframes[kf.keyframes.length - 1].frame, 120);

    const bp = generateBlenderBlueprintScript({ move, brief: "sunlit concrete gallery", frames: 120, fps: 24, aspect: "16:9" });
    assert.match(bp.script, /import bpy/);
    assert.match(bp.script, /scene\.render\.engine = 'CYCLES'/);
    assert.match(bp.script, /TARGET_FRAMES/);
    assert.match(bp.script, /keyframe_insert/);
    assert.match(bp.script, /bpy\.ops\.render\.render\(animation=True\)/);
  }
  assert.deepEqual(resolutionForAspect("9:16"), [720, 1280]);
  assert.deepEqual(resolutionForAspect("21:9"), [1344, 576]);
  assert.throws(() => buildCameraKeyframes("not-a-real-move"), /Unknown camera movement/);
});

test("camera-move.mjs --blender-blueprint emits text prompt and Blender Python (text, JSON, and file)", () => {
  const cli = join(ROOT, "scripts", "camera-move.mjs");
  const textOut = execFileSync(
    "node",
    [cli, "build", "--move", "dolly-in", "--brief", "minimalist tea room", "--blender-blueprint"],
    { encoding: "utf8" },
  );
  assert.match(textOut, /Camera movement:/);
  assert.match(textOut, /# --- BLENDER BLUEPRINT PYTHON ---/);
  assert.match(textOut, /import bpy/);

  const tmp = mkdtempSync(join(tmpdir(), "vf-cam-bp-"));
  try {
    const pyOut = join(tmp, "move.py");
    const jsonRaw = execFileSync(
      "node",
      [
        cli,
        "build",
        "--move",
        "orbit-clockwise",
        "--brief",
        "sculpture on stone plinth",
        "--blender-blueprint",
        "--frames",
        "96",
        "--fps",
        "24",
        "--aspect",
        "9:16",
        "--scene-spec",
        "plinth",
        "--blueprint-out",
        pyOut,
        "--json",
      ],
      { encoding: "utf8" },
    );
    const parsed = JSON.parse(jsonRaw);
    assert.equal(parsed.move.slug, "orbit-clockwise");
    assert.equal(parsed.frames, 96);
    assert.equal(parsed.fps, 24);
    assert.deepEqual(parsed.resolution, [720, 1280]);
    assert.match(parsed.prompt, /Camera movement:/);
    assert.match(parsed.blender_script, /import bpy/);
    assert.equal(readFileSync(pyOut, "utf8"), parsed.blender_script);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveDownstreamAdapter forbids Higgsfield MCP and self-recursion", () => {
  assert.throws(() => resolveDownstreamAdapter("higgsfield"), /forbidden/i);
  assert.throws(() => resolveDownstreamAdapter("higgsfield-mcp"), /forbidden/i);
  assert.throws(() => resolveDownstreamAdapter("blender-colab-blueprint"), /recurse/i);
  assert.throws(() => resolveDownstreamAdapter("nonexistent-provider"), /Unknown downstream/);
  const mm = resolveDownstreamAdapter("minimax");
  assert.equal(mm.name, "minimax");
  assert.match(mm.path, /providers\/clip\/minimax\.mjs$/);
});

test("buildColabBlenderArgs and buildDownstreamPayload enforce ref_videos + video_reference and MiniMax H3 mutual exclusion", () => {
  const args = buildColabBlenderArgs({
    scriptPath: "/tmp/scene.py",
    frames: 120,
    fps: 24,
    outPath: "/tmp/blueprint.mp4",
    gpu: "L4",
    assets: ["/tmp/tex.png"],
    colabScript: "/opt/colab-blender.py",
  });
  assert.deepEqual(args, [
    "/opt/colab-blender.py",
    "--script",
    resolve("/tmp/scene.py"),
    "--frames",
    "120",
    "--fps",
    "24",
    "--gpu",
    "L4",
    "--out",
    resolve("/tmp/blueprint.mp4"),
    "--asset",
    resolve("/tmp/tex.png"),
  ]);

  const payload = buildDownstreamPayload({
    req: {
      brief: "warm golden-hour architectural gallery",
      out_path: "/tmp/final.mp4",
      duration_s: 5,
      aspect: "16:9",
      downstream_options: { ref_frame: "/tmp/should-be-stripped.png", last_frame: "/tmp/end.png" },
    },
    blueprintPath: "/tmp/blueprint.mp4",
    downstreamName: "minimax",
    move: "dolly-in",
  });
  assert.equal(payload.video_reference, resolve("/tmp/blueprint.mp4"));
  assert.deepEqual(payload.ref_videos, [resolve("/tmp/blueprint.mp4")]);
  assert.equal(payload.ref_frame, undefined, "must strip ref_frame for MiniMax H3 mutual exclusion");
  assert.equal(payload.last_frame, undefined, "must strip last_frame for MiniMax H3 mutual exclusion");
  assert.match(payload.brief, /^Camera movement:/);
});

test("assertDurationFidelity enforces <=0.5s tolerance with zero silent clamping", () => {
  assert.doesNotThrow(() => assertDurationFidelity(5.0, 120, 24));
  assert.doesNotThrow(() => assertDurationFidelity(4.8, 120, 24));
  assert.throws(() => assertDurationFidelity(3.2, 120, 24), /Duration fidelity check FAILED/);
});

test("runBlenderBlueprintPipeline renders blueprint.mp4, passes video_reference to downstream, and verifies matching frame counts", () => {
  const tmp = mkdtempSync(join(tmpdir(), "vf-bp-e2e-"));
  try {
    const bpOut = join(tmp, "blueprint.mp4");
    const finalOut = join(tmp, "final.mp4");
    let receivedColabArgs = null;
    let receivedDownstreamPayload = null;

    const result = runBlenderBlueprintPipeline(
      {
        brief: "sunlit travertine courtyard with slow dolly-in",
        move: "dolly-in",
        duration_s: 2,
        fps: 24,
        aspect: "16:9",
        blueprint_out: bpOut,
        out_path: finalOut,
        downstream_provider: "minimax",
      },
      {
        colabScript: "/mock/colab-blender.py",
        runColab: (args) => {
          receivedColabArgs = args;
          const outIdx = args.indexOf("--out");
          makeSyntheticMp4(args[outIdx + 1], { frames: 48, fps: 24 });
          return { frames: 48, fps: 24, duration_s: 2.0 };
        },
        runDownstream: (_adapterPath, payload) => {
          receivedDownstreamPayload = payload;
          makeSyntheticMp4(payload.out_path, { frames: 48, fps: 24 });
          return { clip_path: payload.out_path, duration_ms: 2000, task_id: "mock-task-1", cost_usd: 0.08 };
        },
      },
    );

    assert.ok(receivedColabArgs.includes("--frames"));
    assert.equal(receivedDownstreamPayload.video_reference, bpOut);
    assert.deepEqual(receivedDownstreamPayload.ref_videos, [bpOut]);
    assert.equal(result.clip_path, finalOut);
    assert.equal(result.blueprint_path, bpOut);
    assert.equal(result.blueprint_frames, 48);
    assert.equal(result.final_frames, 48);
    assert.equal(result.frame_count_match, true);
    assert.equal(result.task_id, "mock-task-1");
    assert.equal(probeVideoStats(bpOut).frames, 48);
    assert.equal(probeVideoStats(finalOut).frames, 48);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runBlenderBlueprintPipeline conforms minor downstream overshoot to exact blueprint frame count and rejects truncated clips", () => {
  const tmp = mkdtempSync(join(tmpdir(), "vf-bp-conform-"));
  try {
    const bpOut = join(tmp, "blueprint.mp4");
    const finalOut = join(tmp, "final.mp4");

    // 1. Overshoot within <=0.5s tolerance (54f vs 48f @ 24fps = +0.25s) conforms cleanly to 48f
    const conformed = runBlenderBlueprintPipeline(
      {
        brief: "sunlit travertine gallery",
        move: "dolly-in",
        duration_s: 2,
        fps: 24,
        blueprint_out: bpOut,
        out_path: finalOut,
        downstream_provider: "minimax",
      },
      {
        colabScript: "/mock/colab-blender.py",
        runColab: (args) => {
          makeSyntheticMp4(args[args.indexOf("--out") + 1], { frames: 48, fps: 24 });
          return { frames: 48, fps: 24, duration_s: 2.0 };
        },
        runDownstream: (_adapterPath, payload) => {
          makeSyntheticMp4(payload.out_path, { frames: 54, fps: 24 });
          return { clip_path: payload.out_path, duration_ms: 2250, task_id: "mock-overshoot" };
        },
      },
    );
    assert.equal(conformed.blueprint_frames, 48);
    assert.equal(conformed.raw_final_frames, 54);
    assert.equal(conformed.final_frames, 48);
    assert.equal(conformed.frame_count_match, true);
    assert.equal(probeVideoStats(finalOut).frames, 48);

    // 2. Truncated downstream (>0.5s short: 24f vs 48f) fails loudly (zero silent clamping)
    assert.throws(
      () =>
        runBlenderBlueprintPipeline(
          {
            brief: "sunlit travertine gallery",
            move: "dolly-in",
            duration_s: 2,
            fps: 24,
            reuse_blueprint: true,
            blueprint_out: bpOut,
            out_path: join(tmp, "truncated.mp4"),
            downstream_provider: "minimax",
          },
          {
            colabScript: "/mock/colab-blender.py",
            runColab: () => {
              throw new Error("should not re-run colab when reuse_blueprint is true");
            },
            runDownstream: (_adapterPath, payload) => {
              makeSyntheticMp4(payload.out_path, { frames: 24, fps: 24 });
              return { clip_path: payload.out_path, duration_ms: 1000 };
            },
          },
        ),
      /Duration fidelity check FAILED/,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI dry_run mode exits 0 with zero network calls and emits blueprint script + downstream payload", () => {
  const adapter = join(ROOT, "providers", "clip", "blender-colab-blueprint.mjs");
  const proc = spawnSync("node", [adapter], {
    input: JSON.stringify({
      brief: "architectural studio flythrough",
      move: "arc-right",
      duration_s: 5,
      fps: 24,
      out_path: "/tmp/vf-dry-run-final.mp4",
      dry_run: true,
    }),
    encoding: "utf8",
  });
  assert.equal(proc.status, 0, proc.stderr);
  const out = JSON.parse(proc.stdout);
  assert.equal(out.dry_run, true);
  assert.equal(out.move, "arc-right");
  assert.equal(out.frames, 120);
  assert.equal(out.downstream_provider, "minimax");
  assert.equal(out.downstream_payload.video_reference, out.blueprint_path);
  assert.deepEqual(out.downstream_payload.ref_videos, [out.blueprint_path]);
  assert.match(out.blender_script, /import bpy/);
});
