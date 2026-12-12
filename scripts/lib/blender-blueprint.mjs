// Blender 4.x 3D camera-blueprint script generator for the 46 Video Factory camera movements.
// Produces self-contained headless Cycles Python scripts compatible with colab-blender.py
// (reads TARGET_FRAMES and TARGET_FPS from bpy.app.driver_namespace with safe defaults).

import { getMove } from "./camera-moves.mjs";

export const ASPECT_RESOLUTIONS = {
  "16:9": [1280, 720],
  "9:16": [720, 1280],
  "1:1": [960, 960],
  "4:3": [1024, 768],
  "3:4": [768, 1024],
  "21:9": [1344, 576],
};

export function resolutionForAspect(aspect = "16:9") {
  const key = String(aspect || "16:9").trim();
  return ASPECT_RESOLUTIONS[key] || ASPECT_RESOLUTIONS["16:9"];
}

function clampInt(n, fallback, min = 1) {
  const v = Number.parseInt(n, 10);
  return Number.isFinite(v) && v >= min ? v : fallback;
}

function round3(x) {
  return Math.round(x * 1000) / 1000;
}

function arcKeyframes(frames, { radius = 8.5, startDeg = -90, endDeg = 0, zStart = 2.6, zEnd = 2.6, steps = 5, lens = 45 } = {}) {
  const out = [];
  for (let i = 0; i < steps; i++) {
    const t = steps === 1 ? 0 : i / (steps - 1);
    const frame = i === 0 ? 1 : i === steps - 1 ? frames : Math.max(2, Math.round(1 + t * (frames - 1)));
    const rad = ((startDeg + (endDeg - startDeg) * t) * Math.PI) / 180;
    const x = round3(radius * Math.cos(rad));
    const y = round3(radius * Math.sin(rad));
    const z = round3(zStart + (zEnd - zStart) * t);
    out.push({ frame, location: [x, y, z], lens_mm: lens });
  }
  return out;
}

/**
 * Compute deterministic 3D Blender camera keyframes for any of the 46 camera movements.
 */
export function buildCameraKeyframes(moveOrSlug, { frames = 120, fps = 24 } = {}) {
  const move = typeof moveOrSlug === "object" && moveOrSlug?.slug ? moveOrSlug : getMove(moveOrSlug);
  if (!move) {
    throw new Error(
      `Unknown camera movement "${moveOrSlug}". Run \`node scripts/camera-move.mjs list\` to see all 46 movements.`,
    );
  }
  const f = clampInt(frames, 120, 2);
  const mid = Math.max(2, Math.round(f / 2));
  const slug = move.slug;
  let trackTarget = [0, 0, 1.5];
  let keyframes;

  switch (slug) {
    case "static-shot":
      keyframes = [
        { frame: 1, location: [0, -8.5, 2.2], lens_mm: 50 },
        { frame: f, location: [0, -8.5, 2.2], lens_mm: 50 },
      ];
      break;

    case "pan-right":
    case "pan-left": {
      trackTarget = null;
      const dir = slug === "pan-right" ? -1 : 1; // Blender Z-rotation: negative turns camera right
      keyframes = [
        { frame: 1, location: [0, -8.5, 2.2], rotation_deg: [84, 0, -24 * dir], lens_mm: 40 },
        { frame: mid, location: [0, -8.5, 2.2], rotation_deg: [84, 0, 0], lens_mm: 40 },
        { frame: f, location: [0, -8.5, 2.2], rotation_deg: [84, 0, 24 * dir], lens_mm: 40 },
      ];
      break;
    }

    case "whip-pan-right":
    case "whip-pan-left": {
      trackTarget = null;
      const dir = slug === "whip-pan-right" ? -1 : 1;
      const whipStart = Math.max(2, Math.round(f * 0.42));
      const whipEnd = Math.min(f - 1, Math.max(whipStart + 1, Math.round(f * 0.58)));
      keyframes = [
        { frame: 1, location: [0, -8.5, 2.2], rotation_deg: [84, 0, -40 * dir], lens_mm: 35 },
        { frame: whipStart, location: [0, -8.5, 2.2], rotation_deg: [84, 0, -38 * dir], lens_mm: 35 },
        { frame: whipEnd, location: [0, -8.5, 2.2], rotation_deg: [84, 0, 38 * dir], lens_mm: 35 },
        { frame: f, location: [0, -8.5, 2.2], rotation_deg: [84, 0, 40 * dir], lens_mm: 35 },
      ];
      break;
    }

    case "tilt-up":
    case "tilt-down": {
      trackTarget = null;
      const a0 = slug === "tilt-up" ? 68 : 108;
      const a1 = slug === "tilt-up" ? 108 : 68;
      keyframes = [
        { frame: 1, location: [0, -8.5, 1.8], rotation_deg: [a0, 0, 0], lens_mm: 40 },
        { frame: f, location: [0, -8.5, 1.8], rotation_deg: [a1, 0, 0], lens_mm: 40 },
      ];
      break;
    }

    case "slow-zoom-in":
    case "fast-zoom-in":
    case "crash-zoom-in":
    case "infinite-zoom": {
      const endLens = slug === "crash-zoom-in" || slug === "infinite-zoom" ? 120 : 85;
      const pivot = slug === "crash-zoom-in" ? Math.max(2, Math.round(f * 0.3)) : mid;
      keyframes = [
        { frame: 1, location: [0, -9.0, 2.2], lens_mm: 32 },
        { frame: pivot, location: [0, -9.0, 2.2], lens_mm: slug === "crash-zoom-in" ? 110 : 58 },
        { frame: f, location: [0, -9.0, 2.2], lens_mm: endLens },
      ];
      break;
    }

    case "slow-zoom-out":
    case "fast-zoom-out":
    case "crash-zoom-out": {
      const startLens = slug === "crash-zoom-out" ? 120 : 85;
      const pivot = slug === "crash-zoom-out" ? Math.max(2, Math.round(f * 0.3)) : mid;
      keyframes = [
        { frame: 1, location: [0, -9.0, 2.2], lens_mm: startLens },
        { frame: pivot, location: [0, -9.0, 2.2], lens_mm: slug === "crash-zoom-out" ? 36 : 58 },
        { frame: f, location: [0, -9.0, 2.2], lens_mm: 28 },
      ];
      break;
    }

    case "dolly-in":
    case "tracking-shot":
    case "follow-shot":
    case "chase-shot":
      keyframes = [
        { frame: 1, location: [0, -11.0, 2.4], lens_mm: 45 },
        { frame: mid, location: [0, -7.5, 2.1], lens_mm: 45 },
        { frame: f, location: [0, -4.2, 1.8], lens_mm: 45 },
      ];
      break;

    case "pass-through":
      trackTarget = [0, 6.0, 1.6];
      keyframes = [
        { frame: 1, location: [0, -10.0, 1.8], lens_mm: 35 },
        { frame: mid, location: [0, -2.0, 1.7], lens_mm: 35 },
        { frame: f, location: [0, 4.0, 1.6], lens_mm: 35 },
      ];
      break;

    case "dolly-out":
    case "reverse-tracking":
      keyframes = [
        { frame: 1, location: [0, -4.2, 1.8], lens_mm: 45 },
        { frame: mid, location: [0, -7.5, 2.1], lens_mm: 45 },
        { frame: f, location: [0, -11.5, 2.5], lens_mm: 45 },
      ];
      break;

    case "low-tracking":
      keyframes = [
        { frame: 1, location: [0, -10.5, 0.65], lens_mm: 35 },
        { frame: mid, location: [0, -7.0, 0.65], lens_mm: 35 },
        { frame: f, location: [0, -3.8, 0.7], lens_mm: 35 },
      ];
      break;

    case "truck-right":
    case "slider-right":
    case "side-tracking":
    case "vehicle-tracking":
    case "push-past":
      trackTarget = null;
      keyframes = [
        { frame: 1, location: [-4.5, -8.5, 2.0], rotation_deg: [85, 0, 0], lens_mm: 45 },
        { frame: mid, location: [0.0, -8.5, 2.0], rotation_deg: [85, 0, 0], lens_mm: 45 },
        { frame: f, location: [4.5, -8.5, 2.0], rotation_deg: [85, 0, 0], lens_mm: 45 },
      ];
      break;

    case "truck-left":
    case "slider-left":
      trackTarget = null;
      keyframes = [
        { frame: 1, location: [4.5, -8.5, 2.0], rotation_deg: [85, 0, 0], lens_mm: 45 },
        { frame: mid, location: [0.0, -8.5, 2.0], rotation_deg: [85, 0, 0], lens_mm: 45 },
        { frame: f, location: [-4.5, -8.5, 2.0], rotation_deg: [85, 0, 0], lens_mm: 45 },
      ];
      break;

    case "pedestal-up":
      trackTarget = null;
      keyframes = [
        { frame: 1, location: [0, -8.5, 1.0], rotation_deg: [86, 0, 0], lens_mm: 45 },
        { frame: f, location: [0, -8.5, 4.2], rotation_deg: [86, 0, 0], lens_mm: 45 },
      ];
      break;

    case "pedestal-down":
      trackTarget = null;
      keyframes = [
        { frame: 1, location: [0, -8.5, 4.2], rotation_deg: [86, 0, 0], lens_mm: 45 },
        { frame: f, location: [0, -8.5, 1.0], rotation_deg: [86, 0, 0], lens_mm: 45 },
      ];
      break;

    case "arc-right":
      keyframes = arcKeyframes(f, { radius: 8.5, startDeg: -120, endDeg: -45, zStart: 2.6, zEnd: 2.4, steps: 5 });
      break;

    case "arc-left":
      keyframes = arcKeyframes(f, { radius: 8.5, startDeg: -60, endDeg: -135, zStart: 2.6, zEnd: 2.4, steps: 5 });
      break;

    case "orbit-clockwise":
      keyframes = arcKeyframes(f, { radius: 8.5, startDeg: -90, endDeg: 180, zStart: 3.0, zEnd: 3.0, steps: 7 });
      break;

    case "orbit-counterclockwise":
      keyframes = arcKeyframes(f, { radius: 8.5, startDeg: -90, endDeg: -360, zStart: 3.0, zEnd: 3.0, steps: 7 });
      break;

    case "helicopter-shot":
      keyframes = arcKeyframes(f, { radius: 12.0, startDeg: -120, endDeg: 60, zStart: 7.5, zEnd: 6.0, steps: 7, lens: 35 });
      break;

    case "crane-up":
      keyframes = [
        { frame: 1, location: [0, -8.0, 1.4], lens_mm: 40 },
        { frame: mid, location: [0, -9.2, 3.8], lens_mm: 40 },
        { frame: f, location: [0, -10.5, 6.8], lens_mm: 40 },
      ];
      break;

    case "crane-down":
      keyframes = [
        { frame: 1, location: [0, -10.5, 6.8], lens_mm: 40 },
        { frame: mid, location: [0, -9.2, 3.8], lens_mm: 40 },
        { frame: f, location: [0, -8.0, 1.4], lens_mm: 40 },
      ];
      break;

    case "drone-push-in":
      keyframes = [
        { frame: 1, location: [-3.5, -14.0, 7.5], lens_mm: 32 },
        { frame: mid, location: [-1.2, -9.5, 4.5], lens_mm: 32 },
        { frame: f, location: [0.0, -5.2, 2.4], lens_mm: 32 },
      ];
      break;

    case "drone-pull-back":
    case "earth-zoom-out":
      keyframes = [
        { frame: 1, location: [0.0, -5.2, 2.4], lens_mm: 35 },
        { frame: mid, location: [1.5, -10.0, 6.0], lens_mm: 30 },
        { frame: f, location: [3.5, -16.0, 12.0], lens_mm: 24 },
      ];
      break;

    case "fpv":
      keyframes = [
        { frame: 1, location: [-6.0, -12.0, 6.5], lens_mm: 24 },
        { frame: Math.max(2, Math.round(f * 0.33)), location: [-2.0, -8.0, 3.2], lens_mm: 24 },
        { frame: Math.max(3, Math.round(f * 0.66)), location: [2.5, -5.0, 1.8], lens_mm: 24 },
        { frame: f, location: [5.5, -2.5, 3.5], lens_mm: 24 },
      ];
      break;

    case "handheld-shot":
    case "snorricam": {
      const steps = 6;
      keyframes = [];
      for (let i = 0; i < steps; i++) {
        const t = i / (steps - 1);
        const frame = i === 0 ? 1 : i === steps - 1 ? f : Math.max(2, Math.round(1 + t * (f - 1)));
        const dx = round3(Math.sin(t * Math.PI * 3) * 0.22);
        const dz = round3(2.0 + Math.cos(t * Math.PI * 2.5) * 0.14);
        const dy = slug === "snorricam" ? -4.8 : round3(-7.5 + t * 1.2);
        keyframes.push({ frame, location: [dx, dy, dz], lens_mm: slug === "snorricam" ? 28 : 40 });
      }
      break;
    }

    case "tilt-shift":
      keyframes = [
        { frame: 1, location: [-3.5, -11.0, 7.5], lens_mm: 85 },
        { frame: f, location: [3.5, -11.0, 7.5], lens_mm: 85 },
      ];
      break;

    case "time-lapse":
    default:
      keyframes = [
        { frame: 1, location: [-1.5, -9.5, 2.8], lens_mm: 35 },
        { frame: f, location: [1.5, -8.5, 2.8], lens_mm: 35 },
      ];
      break;
  }

  return {
    move,
    frames: f,
    fps: clampInt(fps, 24, 1),
    trackTarget,
    keyframes,
  };
}

function buildGeometryPython(sceneSpec = "architectural") {
  if (sceneSpec && typeof sceneSpec === "object" && Array.isArray(sceneSpec.objects)) {
    const lines = [
      "bpy.ops.mesh.primitive_plane_add(size=32, location=(0, 0, 0))",
    ];
    for (const obj of sceneSpec.objects) {
      const type = obj.type === "sphere" ? "primitive_uv_sphere_add" : obj.type === "cylinder" ? "primitive_cylinder_add" : "primitive_cube_add";
      const loc = Array.isArray(obj.location) ? obj.location : [0, 0, 1];
      const sc = Array.isArray(obj.scale) ? obj.scale : [1, 1, 1];
      lines.push(`bpy.ops.mesh.${type}(location=(${loc.join(", ")}))`);
      lines.push(`bpy.context.active_object.scale = (${sc.join(", ")})`);
    }
    return lines.join("\n");
  }

  const preset = String(sceneSpec || "architectural").trim().toLowerCase();
  if (preset === "studio-subject" || preset === "plinth") {
    return [
      "bpy.ops.mesh.primitive_plane_add(size=32, location=(0, 0, 0))",
      "bpy.ops.mesh.primitive_cylinder_add(radius=1.2, depth=1.0, location=(0, 0, 0.5))",
      "bpy.ops.mesh.primitive_uv_sphere_add(radius=0.85, location=(0, 0, 1.85))",
      "for x in (-3.6, 3.6):",
      "    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(x, 2.5, 1.8))",
      "    bpy.context.active_object.scale = (0.7, 0.7, 3.6)",
    ].join("\n");
  }
  if (preset === "corridor") {
    return [
      "bpy.ops.mesh.primitive_plane_add(size=36, location=(0, 0, 0))",
      "for y in range(-6, 10, 3):",
      "    for x in (-2.6, 2.6):",
      "        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(x, y, 2.0))",
      "        bpy.context.active_object.scale = (0.45, 0.45, 4.0)",
      "    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0, y, 4.1))",
      "    bpy.context.active_object.scale = (5.6, 0.45, 0.35)",
    ].join("\n");
  }
  // Default: architectural hall with clear foreground/midground/background parallax cues
  return [
    "bpy.ops.mesh.primitive_plane_add(size=32, location=(0, 0, 0))",
    "for i in range(-2, 3):",
    "    for j in range(-1, 2):",
    "        h = 1.4 + abs(i) * 0.65 + (j + 1) * 0.55",
    "        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(i * 2.5, j * 2.5, h / 2.0))",
    "        bpy.context.active_object.scale = (0.85, 0.85, h)",
    "bpy.ops.mesh.primitive_uv_sphere_add(radius=0.75, location=(0, 0, 1.55))",
  ].join("\n");
}

/**
 * Generate a complete, self-contained Blender 4.x Python scene script for a camera movement.
 */
export function generateBlenderBlueprintScript({
  move,
  brief = "",
  frames = 120,
  fps = 24,
  aspect = "16:9",
  samples = 16,
  sceneSpec = "architectural",
} = {}) {
  const spec = buildCameraKeyframes(move, { frames, fps });
  const [resX, resY] = resolutionForAspect(aspect);
  const safeSamples = clampInt(samples, 16, 1);
  const safeBrief = String(brief || "").replace(/\s+/g, " ").trim();
  const geomCode = buildGeometryPython(sceneSpec);
  const kfJson = JSON.stringify(spec.keyframes);
  const trackLine = spec.trackTarget
    ? [
        `bpy.ops.object.empty_add(location=(${spec.trackTarget.join(", ")}))`,
        "target = bpy.context.active_object",
        "track = cam.constraints.new(type='TRACK_TO')",
        "track.target = target",
        "track.track_axis = 'TRACK_NEGATIVE_Z'",
        "track.up_axis = 'UP_Y'",
      ].join("\n")
    : "# Nodal / rotational camera move (no TRACK_TO constraint)";

  const script = [
    `# Video Factory 3D Camera-Blueprint Pre-Pass (Blender 4.x Cycles)`,
    `# Move: ${spec.move.id} (${spec.move.slug}) — ${spec.move.name}`,
    safeBrief ? `# Brief: ${safeBrief}` : null,
    `import json`,
    `import math`,
    `import bpy`,
    ``,
    `bpy.ops.wm.read_factory_settings(use_empty=True)`,
    `scene = bpy.context.scene`,
    `scene.render.engine = 'CYCLES'`,
    `scene.cycles.device = 'GPU'`,
    `scene.cycles.samples = ${safeSamples}`,
    `scene.cycles.use_denoising = False`,
    `scene.render.resolution_x = ${resX}`,
    `scene.render.resolution_y = ${resY}`,
    `scene.render.fps = int(bpy.app.driver_namespace.get('TARGET_FPS', ${spec.fps}))`,
    `scene.frame_start = 1`,
    `scene.frame_end = int(bpy.app.driver_namespace.get('TARGET_FRAMES', ${spec.frames}))`,
    `scene.render.image_settings.file_format = 'PNG'`,
    `scene.render.filepath = '/content/frames/frame_'`,
    ``,
    `# Enable CUDA GPU devices when present; fall back gracefully to CPU`,
    `try:`,
    `    prefs = bpy.context.preferences.addons['cycles'].preferences`,
    `    prefs.compute_device_type = 'CUDA'`,
    `    prefs.get_devices()`,
    `    gpu_found = False`,
    `    for dev in prefs.devices:`,
    `        dev.use = (dev.type != 'CPU')`,
    `        if dev.use:`,
    `            gpu_found = True`,
    `    if not gpu_found:`,
    `        scene.cycles.device = 'CPU'`,
    `except Exception:`,
    `    scene.cycles.device = 'CPU'`,
    ``,
    `# World ambient lighting`,
    `world = bpy.data.worlds.new('BlueprintWorld')`,
    `scene.world = world`,
    `world.use_nodes = True`,
    `bg = world.node_tree.nodes.get('Background')`,
    `if bg:`,
    `    bg.inputs[0].default_value = (0.14, 0.16, 0.20, 1.0)`,
    `    bg.inputs[1].default_value = 0.6`,
    ``,
    `# Scene proxy geometry (${typeof sceneSpec === "string" ? sceneSpec : "custom"})`,
    geomCode,
    ``,
    `# Key sun light`,
    `bpy.ops.object.light_add(type='SUN', location=(6, -6, 10))`,
    `sun = bpy.context.active_object`,
    `sun.data.energy = 3.8`,
    `sun.rotation_euler = (math.radians(48), math.radians(15), math.radians(35))`,
    ``,
    `# Camera rig & keyframes`,
    `bpy.ops.object.camera_add(location=(0, -8.5, 2.2))`,
    `cam = bpy.context.active_object`,
    `scene.camera = cam`,
    trackLine,
    ``,
    `RAW_KEYFRAMES = json.loads(${JSON.stringify(kfJson)})`,
    `orig_end = ${spec.frames}`,
    `target_end = scene.frame_end`,
    `for kf in RAW_KEYFRAMES:`,
    `    scaled = 1 if kf['frame'] <= 1 else (target_end if kf['frame'] >= orig_end else max(2, round(1 + (kf['frame'] - 1) * (target_end - 1) / max(1, orig_end - 1))))`,
    `    cam.location = tuple(kf['location'])`,
    `    cam.keyframe_insert(data_path='location', frame=scaled)`,
    `    if 'rotation_deg' in kf and kf['rotation_deg'] is not None:`,
    `        cam.rotation_euler = tuple(math.radians(a) for a in kf['rotation_deg'])`,
    `        cam.keyframe_insert(data_path='rotation_euler', frame=scaled)`,
    `    if 'lens_mm' in kf and kf['lens_mm'] is not None:`,
    `        cam.data.lens = float(kf['lens_mm'])`,
    `        cam.data.keyframe_insert(data_path='lens', frame=scaled)`,
    ``,
    `bpy.ops.render.render(animation=True)`,
    ``,
  ]
    .filter((line) => line !== null)
    .join("\n");

  return {
    move: spec.move,
    frames: spec.frames,
    fps: spec.fps,
    aspect,
    resolution: [resX, resY],
    keyframes: spec.keyframes,
    script,
  };
}
