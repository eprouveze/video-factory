// Scripted demo stand-in agent for the live-comments review trial.
// Makes three real code-driven changes to a short 2-scene sample video using ffmpeg.
// No paid API and no model call.

import { existsSync, mkdirSync, copyFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

export const SCRIPTED_AGENT_LABEL = "Scripted demo stand-in (no model call)";

export const DEMO_SUGGESTIONS = [
  { label: "Bigger title", scene: "s1", t: 1.2, note: "Make the title bigger" },
  { label: "Other colour", scene: "s1", t: 1.5, note: "Change to a warm terracotta colour" },
  { label: "Slower move", scene: "s2", t: 4.0, note: "Make the sliding card move slower" },
];

export const COLOUR_PALETTES = [
  { name: "warm terracotta", bg: "#7c2d12", accent: "#fbbf24", badgeText: "#fef3c7" },
  { name: "deep teal", bg: "#0f5c5c", accent: "#5eead4", badgeText: "#ccfbf1" },
  { name: "forest green", bg: "#1b4d3e", accent: "#6ee7b7", badgeText: "#d1fae5" },
  { name: "rich plum", bg: "#4c1d59", accent: "#e879f9", badgeText: "#fae8ff" },
];

export function createDefaultDemoSpec() {
  return {
    width: 640,
    height: 360,
    fps: 24,
    scenes: {
      s1: {
        id: "s1",
        durationS: 3,
        badge: "SCENE 1 - OPENING",
        title: "Launch faster",
        subtitle: "Live frame-pinned review trial",
        titleSize: 34,
        bg: "#1b2a4a",
        accent: "#4ea8de",
        badgeText: "#caf0f8",
        moveDurationS: 1.0,
      },
      s2: {
        id: "s2",
        durationS: 3,
        badge: "SCENE 2 - MOTION",
        title: "Smooth card slide",
        subtitle: "Review while edits render",
        titleSize: 30,
        bg: "#1e2430",
        accent: "#4ea8de",
        badgeText: "#caf0f8",
        moveDurationS: 1.1,
      },
    },
  };
}

function escapeDrawtext(text) {
  return String(text || "")
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/%/g, "\\%");
}

function pickPalette(note, currentBg) {
  const lower = String(note || "").toLowerCase();
  if (/\b(teal|cyan|aqua|turquoise)\b/.test(lower)) return COLOUR_PALETTES[1];
  if (/\b(green|forest|emerald|mint)\b/.test(lower)) return COLOUR_PALETTES[2];
  if (/\b(purple|plum|violet|magenta|pink)\b/.test(lower)) return COLOUR_PALETTES[3];
  if (/\b(warm|coral|red|orange|amber|terracotta|gold|yellow)\b/.test(lower)) return COLOUR_PALETTES[0];
  const next = COLOUR_PALETTES.find((p) => p.bg.toLowerCase() !== String(currentBg || "").toLowerCase());
  return next || COLOUR_PALETTES[0];
}

export function classifyScriptedComment(comment, usedKinds = new Set()) {
  const note = String(comment?.note || "").toLowerCase();
  if (/\b(slow|slower|speed|move|motion|slide|pace|pacing|gentle|calm)\b/.test(note)) {
    return "slower_move";
  }
  if (/\b(colou?r|palette|background|bg|warm|coral|red|orange|amber|terracotta|teal|cyan|green|forest|purple|plum|bright|dark|tint)\b/.test(note)) {
    return "other_colour";
  }
  if (/\b(big|bigger|large|larger|huge|title|headline|font|size|scale|bold)\b/.test(note)) {
    return "bigger_title";
  }
  const fallbackOrder = ["bigger_title", "other_colour", "slower_move"];
  for (const kind of fallbackOrder) {
    if (!usedKinds.has(kind)) return kind;
  }
  const idx = Math.max(0, (Number(comment?.seq || 1) - 1) % fallbackOrder.length);
  return fallbackOrder[idx];
}

export function applyActiveCommentsToSpec(baseSpec, activeComments = []) {
  const spec = structuredClone(baseSpec || createDefaultDemoSpec());
  const usedKinds = new Set();
  const appliedLabelsById = {};
  const appliedKindsById = {};
  const ordered = [...activeComments].sort((a, b) => (a.seq || 0) - (b.seq || 0));

  for (const c of ordered) {
    const sceneId = spec.scenes[c.scene] ? c.scene : "s1";
    const sc = spec.scenes[sceneId];
    const kind = classifyScriptedComment(c, usedKinds);
    usedKinds.add(kind);
    appliedKindsById[c.id] = kind;

    if (kind === "bigger_title") {
      const prev = sc.titleSize;
      sc.titleSize = Math.min(72, prev < 54 ? 62 : prev + 10);
      appliedLabelsById[c.id] = `Scripted: bigger title (${prev}px -> ${sc.titleSize}px) on ${sceneId}`;
    } else if (kind === "other_colour") {
      const pal = pickPalette(c.note, sc.bg);
      sc.bg = pal.bg;
      sc.accent = pal.accent;
      sc.badgeText = pal.badgeText;
      appliedLabelsById[c.id] = `Scripted: other colour (${pal.name}) on ${sceneId}`;
    } else {
      const prev = sc.moveDurationS;
      sc.moveDurationS = +(prev < 2.2 ? 2.8 : Math.min(4.0, prev + 0.8)).toFixed(1);
      appliedLabelsById[c.id] = `Scripted: slower move (${prev}s -> ${sc.moveDurationS}s) on ${sceneId}`;
    }
  }

  return { spec, appliedLabelsById, appliedKindsById };
}

function buildSceneFilter(sc, width, height, fps) {
  const speedRatio = +(1.1 / sc.moveDurationS).toFixed(2);
  if (sc.id === "s1") {
    const titleY = sc.titleSize >= 56 ? 124 : 144;
    const barY = titleY + sc.titleSize + 20;
    const subY = barY + 18;
    const pillX = `44+min(1\\,t/${sc.moveDurationS})*380`;
    return [
      `color=c=${sc.bg}:s=${width}x${height}:r=${fps}:d=${sc.durationS}`,
      `drawbox=x=0:y=0:w=${width}:h=8:color=${sc.accent}:t=fill`,
      `drawbox=x=44:y=36:w=172:h=26:color=${sc.accent}@0.24:t=fill`,
      `drawtext=text='${escapeDrawtext(sc.badge)}':fontcolor=${sc.badgeText}:fontsize=13:x=54:y=43`,
      `drawtext=text='${escapeDrawtext(sc.title)}':fontcolor=#f8fafc:fontsize=${sc.titleSize}:x=(w-text_w)/2:y=${titleY}`,
      `drawbox=x=230:y=${barY}:w=180:h=4:color=${sc.accent}:t=fill`,
      `drawtext=text='${escapeDrawtext(sc.subtitle)}':fontcolor=#e2e8f0:fontsize=16:x=(w-text_w)/2:y=${subY}`,
      `drawbox=x=44:y=302:w=552:h=24:color=#ffffff@0.12:t=fill`,
      `drawtext=text='${escapeDrawtext(`STEP ${speedRatio}x`)}':fontcolor=#0f172a:fontsize=12:box=1:boxcolor=${sc.accent}:boxborderw=6:x=${pillX}:y=308`,
    ].join(",");
  }

  const titleY = sc.titleSize >= 48 ? 78 : 92;
  const cardX = `64+min(1\\,t/${sc.moveDurationS})*392`;
  const moveLabel = sc.moveDurationS >= 2.2
    ? `move ${sc.moveDurationS}s (slower)`
    : `move ${sc.moveDurationS}s (default)`;
  return [
    `color=c=${sc.bg}:s=${width}x${height}:r=${fps}:d=${sc.durationS}`,
    `drawbox=x=0:y=0:w=${width}:h=8:color=${sc.accent}:t=fill`,
    `drawbox=x=44:y=36:w=166:h=26:color=${sc.accent}@0.24:t=fill`,
    `drawtext=text='${escapeDrawtext(sc.badge)}':fontcolor=${sc.badgeText}:fontsize=13:x=54:y=43`,
    `drawtext=text='${escapeDrawtext(sc.title)}':fontcolor=#f8fafc:fontsize=${sc.titleSize}:x=44:y=${titleY}`,
    `drawbox=x=44:y=180:w=552:h=84:color=#ffffff@0.12:t=fill`,
    `drawbox=x=44:y=220:w=552:h=4:color=${sc.accent}@0.35:t=fill`,
    `drawtext=text='CARD':fontcolor=#0f172a:fontsize=20:box=1:boxcolor=${sc.accent}:boxborderw=22:x=${cardX}:y=212`,
    `drawtext=text='${escapeDrawtext(moveLabel)}':fontcolor=#e2e8f0:fontsize=15:x=44:y=286`,
    `drawtext=text='${escapeDrawtext(sc.subtitle)}':fontcolor=#cbd5e1:fontsize=13:x=44:y=312`,
  ].join(",");
}

export function abortableDelay(ms, signal) {
  if (!ms || ms <= 0) {
    if (signal?.aborted) return Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    return Promise.resolve();
  }
  return new Promise((resolveDelay, rejectDelay) => {
    if (signal?.aborted) {
      rejectDelay(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      rejectDelay(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolveDelay();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function runFfmpegAsync(args, { signal } = {}) {
  return new Promise((resolveProc, rejectProc) => {
    if (signal?.aborted) {
      rejectProc(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      return;
    }
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });

    const onAbort = () => {
      try { child.kill("SIGTERM"); } catch {}
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.once("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      rejectProc(err);
    });
    child.once("close", (code, sig) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        rejectProc(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        return;
      }
      if (code === 0) resolveProc();
      else rejectProc(new Error(`ffmpeg exited ${code ?? sig}: ${stderr.trim()}`));
    });
  });
}

export async function renderDemoVideo(spec, outPath, { signal } = {}) {
  mkdirSync(dirname(outPath), { recursive: true });
  const tmpPath = `${outPath}.${randomUUID()}.tmp.mp4`;
  const s1Filter = buildSceneFilter(spec.scenes.s1, spec.width, spec.height, spec.fps);
  const s2Filter = buildSceneFilter(spec.scenes.s2, spec.width, spec.height, spec.fps);
  const graph = `${s1Filter}[v0];${s2Filter}[v1];[v0][v1]concat=n=2:v=1:a=0[v]`;
  try {
    await runFfmpegAsync(
      [
        "-nostdin", "-v", "error", "-y",
        "-filter_complex", graph,
        "-map", "[v]",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        tmpPath,
      ],
      { signal },
    );
    renameSync(tmpPath, outPath);
    return outPath;
  } catch (err) {
    if (existsSync(tmpPath)) {
      try { unlinkSync(tmpPath); } catch {}
    }
    throw err;
  }
}

export async function initDemoProject(projDir) {
  const root = resolve(projDir);
  mkdirSync(join(root, "output"), { recursive: true });
  const manifest = {
    version: "1",
    title: "live-comments-demo",
    format: ["16:9"],
    fps: 24,
    scenes: [
      {
        id: "s1",
        in_ms: 0,
        out_ms: 3000,
        title: "Opening title",
        tts_script: "Launch faster with live frame comments.",
        visual: { source: "code", component: "TitleCard", visual_brief: "Opening title card" },
      },
      {
        id: "s2",
        in_ms: 3000,
        out_ms: 6000,
        title: "Sliding card",
        tts_script: "Watch the card slide across the track.",
        visual: { source: "code", component: "MotionCard", visual_brief: "Animated sliding card" },
      },
    ],
  };
  writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest, null, 2));
  const videoPath = join(root, "output", "demo-sample.mp4");
  if (!existsSync(videoPath)) {
    await renderDemoVideo(createDefaultDemoSpec(), videoPath);
  }
  return { projDir: root, videoPath, manifest };
}

export function createScriptedDemoWorker({
  baseVideoPath,
  stepDelayMs = 600,
  renderDelayMs = 700,
} = {}) {
  const baseSpec = createDefaultDemoSpec();

  return {
    scripted: true,
    label: SCRIPTED_AGENT_LABEL,
    suggestions: DEMO_SUGGESTIONS,
    async applyComment({ comment, activeComments, outVideoPath, signal, onWorking }) {
      await abortableDelay(stepDelayMs, signal);
      onWorking();
      await abortableDelay(renderDelayMs, signal);
      const { spec, appliedLabelsById } = applyActiveCommentsToSpec(baseSpec, activeComments);
      await renderDemoVideo(spec, outVideoPath, { signal });
      return {
        videoPath: outVideoPath,
        changeLabel: appliedLabelsById[comment.id] || "Scripted demo change applied",
        agentLabel: SCRIPTED_AGENT_LABEL,
      };
    },
    async rebuildVideo({ activeComments, outVideoPath, signal }) {
      if (!activeComments.length && baseVideoPath && existsSync(baseVideoPath)) {
        mkdirSync(dirname(outVideoPath), { recursive: true });
        const tmp = `${outVideoPath}.${randomUUID()}.tmp.mp4`;
        copyFileSync(baseVideoPath, tmp);
        renameSync(tmp, outVideoPath);
        return { videoPath: outVideoPath };
      }
      const { spec } = applyActiveCommentsToSpec(baseSpec, activeComments);
      await renderDemoVideo(spec, outVideoPath, { signal });
      return { videoPath: outVideoPath };
    },
  };
}
