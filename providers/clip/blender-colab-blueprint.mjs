#!/usr/bin/env node
// clip pre-pass adapter — Google Colab Pro+ GPU Blender 3D camera-blueprint -> downstream clip provider.
// Contract: providers/CONTRACTS.md (clip).
//
// Renders a headless Blender 4.x 3D camera-path blueprint MP4 on Colab Pro+ (via colab-blender.py),
// enforces Semantic Artifact Fidelity (|actual_duration - frames/fps| <= 0.5s, zero silent clamping),
// and passes the rendered blueprint MP4 as `video_reference` (and `ref_videos[0]` for MiniMax H3)
// to a downstream clip adapter (default: `minimax`; NEVER Higgsfield MCP).
//
// stdin  {
//   brief, out_path,
//   move? | shot?: { move },
//   aspect?, duration_s?, fps?, frames?, gpu?, samples?, scene_spec?,
//   blender_script?, blueprint_out?, reuse_blueprint?, assets?,
//   downstream_provider?, downstream_options?,
//   ref_images?, ref_audio?, ref_videos?, ref_packs?, resolution?,
//   dry_run?, blueprint_only?
// }
// stdout {
//   clip_path, blueprint_path, video_reference,
//   duration_ms, blueprint_duration_ms,
//   blueprint_frames, final_frames, frame_count_match, fps,
//   move, downstream_provider, task_id?, cost_usd?
// }
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  mkdtempSync,
  rmSync,
  renameSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { dirname, resolve, join, basename, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateBlenderBlueprintScript } from "../../scripts/lib/blender-blueprint.mjs";
import { buildClipPrompt } from "../../scripts/lib/camera-moves.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REGISTRY_PATH = join(ROOT, "providers", "providers.json");
const DURATION_TOLERANCE_S = 0.5;

const log = (...a) => process.stderr.write(a.join(" ") + "\n");
const fail = (m, c = 1) => {
  log("blender-colab-blueprint: " + m);
  process.exit(c);
};

export function loadRegistry(registryPath = REGISTRY_PATH) {
  return JSON.parse(readFileSync(registryPath, "utf8"));
}

export function resolveColabBlenderScript(env = process.env) {
  if (env.COLAB_BLENDER_SCRIPT) return resolve(env.COLAB_BLENDER_SCRIPT);
  const candidates = [
    join(homedir(), "Dev", "lex", "scripts", "colab-blender.py"),
    join(homedir(), "lex", "scripts", "colab-blender.py"),
    join(homedir(), "fleet", "lex", "scripts", "colab-blender.py"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0];
}

export function resolveDownstreamAdapter(providerName = "minimax", registry = loadRegistry()) {
  const name = String(providerName || "minimax").trim();
  if (/higgsfield/i.test(name)) {
    throw new Error(
      `Downstream provider "${name}" is forbidden (standing ruling: never use Higgsfield MCP; use minimax or another registered clip provider).`,
    );
  }
  if (name === "blender-colab-blueprint") {
    throw new Error("Downstream provider cannot be blender-colab-blueprint (would recurse).");
  }
  const adapters = registry?.capabilities?.clip?.adapters || {};
  const entry = adapters[name];
  if (!entry || !entry.path) {
    throw new Error(
      `Unknown downstream clip provider "${name}". Registered clip adapters: ${Object.keys(adapters).join(", ")}`,
    );
  }
  return { name, entry, path: resolve(ROOT, entry.path) };
}

export function defaultBlueprintPath(outPath) {
  const abs = resolve(outPath);
  const ext = extname(abs) || ".mp4";
  const stem = basename(abs, ext);
  return join(dirname(abs), `${stem}.blueprint.mp4`);
}

export function buildColabBlenderArgs({
  scriptPath,
  frames,
  fps,
  outPath,
  gpu = "L4",
  assets = [],
  colabScript = resolveColabBlenderScript(),
}) {
  const args = [
    colabScript,
    "--script",
    resolve(scriptPath),
    "--frames",
    String(frames),
    "--fps",
    String(fps),
    "--gpu",
    String(gpu || "L4"),
    "--out",
    resolve(outPath),
  ];
  for (const asset of assets || []) {
    if (asset) args.push("--asset", resolve(asset));
  }
  return args;
}

export function assertDurationFidelity(actualDurationS, expectedFrames, fps) {
  if (!Number.isFinite(actualDurationS) || actualDurationS <= 0) {
    throw new Error(`Invalid probed video duration: ${actualDurationS}`);
  }
  if (!Number.isFinite(expectedFrames) || expectedFrames <= 0 || !Number.isFinite(fps) || fps <= 0) {
    throw new Error(`Invalid expected frames/fps: frames=${expectedFrames}, fps=${fps}`);
  }
  const expectedS = expectedFrames / fps;
  const delta = Math.abs(actualDurationS - expectedS);
  if (delta > DURATION_TOLERANCE_S) {
    throw new Error(
      `Duration fidelity check FAILED: actual=${actualDurationS.toFixed(3)}s vs ` +
        `expected=${expectedS.toFixed(3)}s (${expectedFrames} frames @ ${fps}fps; delta=${delta.toFixed(3)}s > ${DURATION_TOLERANCE_S}s; zero silent clamping)`,
    );
  }
  return { expected_s: expectedS, actual_s: actualDurationS, delta_s: delta };
}

export function probeVideoStats(mp4Path) {
  const abs = resolve(mp4Path);
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-count_packets",
      "-show_entries",
      "stream=nb_read_packets,nb_frames,r_frame_rate,width,height:format=duration",
      "-of",
      "json",
      abs,
    ],
    { encoding: "utf8" },
  );
  const parsed = JSON.parse(out);
  const stream = parsed.streams?.[0] || {};
  const durationS = parseFloat(parsed.format?.duration);
  const rawFrames =
    parseInt(stream.nb_read_packets, 10) ||
    parseInt(stream.nb_frames, 10) ||
    0;
  let fps = null;
  if (typeof stream.r_frame_rate === "string" && stream.r_frame_rate.includes("/")) {
    const [num, den] = stream.r_frame_rate.split("/").map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      fps = Math.round((num / den) * 1000) / 1000;
    }
  }
  if (!Number.isFinite(durationS)) {
    throw new Error(`ffprobe could not read duration for ${abs}`);
  }
  return {
    duration_s: durationS,
    duration_ms: Math.round(durationS * 1000),
    frames: rawFrames,
    fps,
    width: stream.width || null,
    height: stream.height || null,
  };
}

export function buildDownstreamPayload({
  req,
  blueprintPath,
  downstreamName = "minimax",
  move = null,
}) {
  const absBlueprint = resolve(blueprintPath);
  const absOut = resolve(req.out_path);
  const existingRefVideos = Array.isArray(req.ref_videos) ? req.ref_videos.filter(Boolean) : [];
  const refVideos = [
    absBlueprint,
    ...existingRefVideos.filter((p) => resolve(p) !== absBlueprint),
  ];

  let brief = String(req.brief || "").trim();
  if (move && !/^Camera movement:/m.test(brief)) {
    brief = buildClipPrompt({ move, brief });
  }

  const payload = {
    ...(req.downstream_options && typeof req.downstream_options === "object"
      ? req.downstream_options
      : {}),
    brief,
    aspect: req.aspect || "16:9",
    duration_s: req.duration_s ?? 5,
    out_path: absOut,
    video_reference: absBlueprint,
    ref_videos: refVideos,
  };

  if (req.resolution) payload.resolution = req.resolution;
  if (req.seed !== undefined) payload.seed = req.seed;
  if (Array.isArray(req.ref_images) && req.ref_images.length) payload.ref_images = req.ref_images;
  if (Array.isArray(req.ref_audio) && req.ref_audio.length) payload.ref_audio = req.ref_audio;
  if (req.ref_packs !== undefined) payload.ref_packs = req.ref_packs;
  if (req.base_dir) payload.base_dir = req.base_dir;
  if (req.auto_outfit !== undefined) payload.auto_outfit = req.auto_outfit;
  if (req.allow_raw_prompt !== undefined) payload.allow_raw_prompt = req.allow_raw_prompt;

  // MiniMax H3 mutual-exclusion gate: never mix ref_videos with ref_frame/last_frame.
  if (downstreamName === "minimax") {
    if (payload.ref_frame || payload.last_frame) {
      log(
        "blender-colab-blueprint: stripping ref_frame/last_frame for minimax downstream (H3 forbids mixing first/last frame with ref_videos)",
      );
      delete payload.ref_frame;
      delete payload.last_frame;
    }
  }

  return payload;
}

function defaultRunColab(args) {
  const proc = spawnSync("python3", args, {
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(
      `colab-blender.py failed (exit ${proc.status}): ${(proc.stderr || proc.stdout || "unknown error").trim()}`,
    );
  }
  try {
    return JSON.parse(proc.stdout.trim());
  } catch {
    return { stdout: proc.stdout.trim() };
  }
}

function defaultRunDownstream(adapterPath, payload) {
  const proc = spawnSync("node", [adapterPath], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(
      `downstream clip adapter failed (exit ${proc.status}): ${(proc.stderr || proc.stdout || "unknown error").trim()}`,
    );
  }
  try {
    return JSON.parse(proc.stdout.trim());
  } catch (err) {
    throw new Error(`could not parse downstream adapter JSON: ${err.message}`);
  }
}

function defaultConformFrameCount(mp4Path, targetFrames, fps) {
  const abs = resolve(mp4Path);
  const tmpOut = `${abs}.conform.tmp.mp4`;
  try {
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        abs,
        "-r",
        String(fps),
        "-frames:v",
        String(targetFrames),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "18",
        "-c:a",
        "copy",
        tmpOut,
      ],
      { stdio: "pipe" },
    );
    renameSync(tmpOut, abs);
  } finally {
    if (existsSync(tmpOut)) {
      try {
        rmSync(tmpOut, { force: true });
      } catch {}
    }
  }
}

export function runBlenderBlueprintPipeline(
  req,
  {
    registry = loadRegistry(),
    colabScript = resolveColabBlenderScript(),
    runColab = defaultRunColab,
    runDownstream = defaultRunDownstream,
    probe = probeVideoStats,
    conformFrames = defaultConformFrameCount,
  } = {},
) {
  if (!req || typeof req !== "object") {
    throw new Error("request must be a JSON object");
  }
  if (!req.out_path) {
    throw new Error("request needs out_path");
  }
  if (!req.blueprint_only && !req.brief) {
    throw new Error("request needs brief (unless blueprint_only: true)");
  }

  const move = req.move || req.shot?.move || "dolly-in";
  const fps = Number.isFinite(Number(req.fps)) && Number(req.fps) > 0 ? Math.round(Number(req.fps)) : 24;
  const durationS =
    Number.isFinite(Number(req.duration_s)) && Number(req.duration_s) > 0
      ? Number(req.duration_s)
      : 5;
  const frames =
    Number.isFinite(Number(req.frames)) && Number(req.frames) > 0
      ? Math.round(Number(req.frames))
      : Math.round(durationS * fps);
  const aspect = req.aspect || "16:9";
  const gpu = req.gpu || process.env.COLAB_BLENDER_GPU || "L4";

  const downstream = req.blueprint_only
    ? null
    : resolveDownstreamAdapter(req.downstream_provider || "minimax", registry);

  const blueprintPath = resolve(req.blueprint_out || defaultBlueprintPath(req.out_path));
  const generated = req.blender_script
    ? null
    : generateBlenderBlueprintScript({
        move,
        brief: req.brief || "",
        frames,
        fps,
        aspect,
        samples: req.samples || 16,
        sceneSpec: req.scene_spec || "architectural",
      });

  const downstreamPayload = downstream
    ? buildDownstreamPayload({
        req: { ...req, duration_s: durationS, aspect },
        blueprintPath,
        downstreamName: downstream.name,
        move: generated?.move?.slug || move,
      })
    : null;

  if (req.dry_run) {
    return {
      dry_run: true,
      move: generated?.move?.slug || move,
      frames,
      fps,
      aspect,
      gpu,
      colab_script: colabScript,
      blueprint_path: blueprintPath,
      video_reference: blueprintPath,
      downstream_provider: downstream?.name || null,
      downstream_adapter_path: downstream?.path || null,
      downstream_payload: downstreamPayload,
      blender_script: generated ? generated.script : resolve(req.blender_script),
    };
  }

  let tempDir = null;
  let scriptPath;
  try {
    if (req.reuse_blueprint && existsSync(blueprintPath)) {
      log(`reusing existing blueprint: ${blueprintPath}`);
    } else {
      if (req.blender_script) {
        scriptPath = resolve(req.blender_script);
        if (!existsSync(scriptPath)) {
          throw new Error(`blender_script not found: ${scriptPath}`);
        }
      } else {
        tempDir = mkdtempSync(join(tmpdir(), "vf-blender-bp-"));
        scriptPath = join(tempDir, "blueprint_scene.py");
        writeFileSync(scriptPath, generated.script, "utf8");
      }

      if (!existsSync(colabScript) && runColab === defaultRunColab) {
        throw new Error(`colab-blender.py not found at ${colabScript}`);
      }

      mkdirSync(dirname(blueprintPath), { recursive: true });
      const colabArgs = buildColabBlenderArgs({
        scriptPath,
        frames,
        fps,
        outPath: blueprintPath,
        gpu,
        assets: req.assets || [],
        colabScript,
      });
      log(`rendering 3D blueprint (${frames}f @ ${fps}fps, move=${move}, gpu=${gpu}) -> ${blueprintPath}`);
      runColab(colabArgs);
    }

    const bpStats = probe(blueprintPath);
    assertDurationFidelity(bpStats.duration_s, frames, fps);

    if (req.blueprint_only) {
      return {
        clip_path: blueprintPath,
        blueprint_path: blueprintPath,
        video_reference: blueprintPath,
        duration_ms: bpStats.duration_ms,
        blueprint_duration_ms: bpStats.duration_ms,
        blueprint_frames: bpStats.frames,
        final_frames: bpStats.frames,
        frame_count_match: true,
        fps,
        move: generated?.move?.slug || move,
        downstream_provider: null,
      };
    }

    log(`dispatching camera-locked clip to ${downstream.name} with video_reference=${blueprintPath}`);
    const dsOut = runDownstream(downstream.path, downstreamPayload);
    const finalPath = resolve(dsOut.clip_path || req.out_path);
    const rawFinalStats = probe(finalPath);
    assertDurationFidelity(rawFinalStats.duration_s, frames, fps);

    let finalStats = rawFinalStats;
    if (
      req.match_frame_count !== false &&
      bpStats.frames > 0 &&
      rawFinalStats.frames > bpStats.frames
    ) {
      log(
        `conforming downstream overshoot (${rawFinalStats.frames}f -> ${bpStats.frames}f @ ${fps}fps) on ${finalPath}`,
      );
      conformFrames(finalPath, bpStats.frames, fps);
      finalStats = probe(finalPath);
    }

    return {
      ...dsOut,
      clip_path: finalPath,
      blueprint_path: blueprintPath,
      video_reference: blueprintPath,
      duration_ms: finalStats.duration_ms,
      blueprint_duration_ms: bpStats.duration_ms,
      blueprint_frames: bpStats.frames,
      raw_final_frames: rawFinalStats.frames,
      final_frames: finalStats.frames,
      frame_count_match:
        bpStats.frames > 0 && finalStats.frames > 0
          ? bpStats.frames === finalStats.frames
          : false,
      fps,
      move: generated?.move?.slug || move,
      downstream_provider: downstream.name,
    };
  } finally {
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    }
  }
}

async function main() {
  const raw = readFileSync(0, "utf8").trim();
  if (!raw) fail("empty stdin; expected JSON {brief, out_path, move?, ...}", 2);
  let req;
  try {
    req = JSON.parse(raw);
  } catch (err) {
    fail("invalid JSON stdin: " + err.message, 2);
  }
  try {
    const result = runBlenderBlueprintPipeline(req);
    process.stdout.write(JSON.stringify(result) + "\n");
  } catch (err) {
    fail(err.message || String(err), 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
