#!/usr/bin/env node
// compositor adapter — { manifest_path, format, out_path, preview?, ... } -> { video_path|preview_path, duration_ms }
// Renders the manifest with HyperFrames (HTML5 + GSAP, plus optional MIT motion/illustrated/3d engines).
// Visual engines (stage.js, stage.css, illustrated.js, studio3d.js) adapted from
// petergyang/video-explainer (MIT License, Copyright (c) 2026 Peter Yang).

import { readFileSync, mkdirSync, copyFileSync, existsSync, writeFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, resolve, join, basename } from "node:path";
import { homedir, tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { anchorMs, sceneMs } from "../../scripts/lib/manifest-lib.mjs";
import { dialogueCombinedScript, isDialogueScene } from "../../scripts/lib/dialogue.mjs";
import {
  isParallaxVisual,
  normalizeParallaxPlanes,
  normalizeParallaxTitle,
} from "../../scripts/lib/parallax.mjs";
import { resolveShaderConfig, buildShaderFallbackCss, stagePaperShadersModule, safeInlineJson } from "./paper-shaders.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINES_DIR = join(HERE, "engines");

function readStdin() {
  return JSON.parse(readFileSync(0, "utf8"));
}

const ENV = {
  ...process.env,
  PATH: `/opt/homebrew/bin:${process.env.HOME}/.local/bin:${process.env.PATH || ""}`,
};

const DIMENSIONS = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};

function stageAsset(srcPath, destDir, relPath) {
  if (!srcPath || /^https?:/.test(srcPath)) return srcPath;
  if (!existsSync(srcPath)) return null;
  const target = join(destDir, relPath);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(srcPath, target);
  return relPath;
}

function copyEngineFile(fileName, buildDir) {
  const src = join(ENGINES_DIR, fileName);
  const dst = join(buildDir, "engines", fileName);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  return `engines/${fileName}`;
}

function findCachedThreeJs(buildDir) {
  const candidates = [
    join(homedir(), ".cache", "video-factory", "vendor", "three.min.js"),
    join(homedir(), ".cache", "video-explainer", "vendor", "three.min.js"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) {
      const dst = join(buildDir, "engines", "three.min.js");
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(c, dst);
      return "engines/three.min.js";
    }
  }
  return "https://cdn.jsdelivr.net/npm/three@0.149.0/build/three.min.js";
}

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildParallaxTitleHtml(s, { dim, accent1, textColor, isPortrait, zIndexOverride }) {
  const title = s.parallaxTitle;
  if (!title) return "";
  const headlineSize = isPortrait ? 68 : dim.width > 1200 ? 96 : 64;
  const eyebrowSize = isPortrait ? 20 : dim.width > 1200 ? 22 : 16;
  const subSize = isPortrait ? 26 : dim.width > 1200 ? 30 : 22;
  const titleJustify =
    title.align === "upper"
      ? "flex-start"
      : title.align === "lower"
        ? "flex-end"
        : "center";
  const titlePad = isPortrait
    ? title.align === "upper"
      ? "310px 136px 520px 136px"
      : title.align === "lower"
        ? "300px 136px 540px 136px"
        : "300px 136px 520px 136px"
    : title.align === "upper"
      ? "11% 8% 6% 8%"
      : title.align === "lower"
        ? "6% 8% 12% 8%"
        : "6% 8%";
  const zIdx = zIndexOverride ?? title.zIndex;
  return `          <div id="${s.id}-parallax-title" class="vf-parallax-title" style="position:absolute;inset:0;z-index:${zIdx};display:flex;flex-direction:column;align-items:center;justify-content:${titleJustify};padding:${titlePad};text-align:center;pointer-events:none;will-change:transform,opacity;">
            ${title.eyebrow ? `<div class="vf-parallax-eyebrow" style="display:inline-block;padding:8px 22px;border-radius:999px;background:rgba(9,13,22,0.72);border:1.5px solid ${accent1};color:${accent1};font-size:${eyebrowSize}px;font-weight:800;letter-spacing:0.14em;text-transform:uppercase;margin-bottom:20px;text-shadow:0 2px 12px rgba(0,0,0,0.65);">${escHtml(title.eyebrow)}</div>` : ""}
            ${title.headline ? `<h1 class="vf-parallax-headline" style="font-size:${headlineSize}px;font-weight:900;line-height:1.06;letter-spacing:-0.03em;color:${textColor};text-shadow:0 8px 36px rgba(0,0,0,0.82),0 2px 10px rgba(0,0,0,0.75);max-width:${isPortrait ? "800px" : "82%"};">${escHtml(title.headline)}</h1>` : ""}
            ${title.subtitle ? `<p class="vf-parallax-subtitle" style="font-size:${subSize}px;font-weight:600;color:#e2e8f0;margin-top:18px;text-shadow:0 4px 20px rgba(0,0,0,0.85);max-width:${isPortrait ? "760px" : "68%"};">${escHtml(title.subtitle)}</p>` : ""}
          </div>`;
}

function buildParallaxSceneHtml(s, { dim, accent1, textColor, isPortrait }) {
  const fit = s.visual?.fit === "contain" ? "contain" : "cover";
  const objPos = s.visual?.objectPosition || "center";
  const planeLayers = (s.parallaxPlanes || [])
    .map(
      (p, pIdx) => `          <div id="${s.id}-plane-${pIdx}" class="vf-parallax-plane" data-role="${escHtml(p.role)}" data-depth="${p.depth}" style="position:absolute;inset:-4%;width:108%;height:108%;z-index:${p.zIndex};will-change:transform;pointer-events:none;">
            <img src="${p.stagedSrc}" style="width:100%;height:100%;object-fit:${fit};object-position:${objPos};" alt="" />
          </div>`,
    )
    .join("\n");

  const titleHtml = buildParallaxTitleHtml(s, { dim, accent1, textColor, isPortrait });

  return `        <div id="${s.id}-parallax" class="vf-parallax-stage" data-layout-allow-overflow style="position:absolute;inset:0;overflow:hidden;z-index:1;perspective:1200px;">
${planeLayers}
          <div class="vf-parallax-scrim" style="position:absolute;inset:0;z-index:2;pointer-events:none;background:radial-gradient(ellipse at 50% 45%, rgba(9,13,22,0.12) 0%, rgba(9,13,22,0.48) 100%);"></div>
${titleHtml}
        </div>`;
}

function buildParallaxGsapTweens(s, { tlVar, isFrame0 }) {
  const start = parseFloat(s.startS);
  const dur = parseFloat(s.durS);
  const lines = [];
  (s.parallaxPlanes || []).forEach((p, pIdx) => {
    lines.push(
      `      if (document.getElementById("${s.id}-plane-${pIdx}")) ${tlVar}.fromTo("#${s.id}-plane-${pIdx}", { scale: ${p.scaleFrom}, xPercent: ${p.xFrom}, yPercent: ${p.yFrom} }, { scale: ${p.scaleTo}, xPercent: ${p.xTo}, yPercent: ${p.yTo}, duration: ${dur}, ease: "none" }, ${start});`,
    );
  });
  if (s.parallaxTitle) {
    const revealAt = Math.min(Math.max(0, s.parallaxTitle.revealAtS || 0), Math.max(0, dur - 0.8));
    if (isFrame0 && revealAt <= 0.01) {
      // Frame 0 opens on a finished layered poster and glides smoothly upward between planes
      lines.push(
        `      if (document.getElementById("${s.id}-parallax-title")) ${tlVar}.fromTo("#${s.id}-parallax-title", { opacity: 1, y: 24, scale: 0.96 }, { opacity: 1, y: -18, scale: 1.08, duration: ${dur}, ease: "none" }, ${start});`,
      );
    } else {
      const revealDur = Math.min(0.85, Math.max(0.35, dur * 0.18));
      const driftStart = +(start + revealAt + revealDur).toFixed(3);
      const driftDur = Math.max(0.2, +(dur - revealAt - revealDur).toFixed(3));
      lines.push(
        `      if (document.getElementById("${s.id}-parallax-title")) {`,
        `        ${tlVar}.fromTo("#${s.id}-parallax-title", { opacity: 0, y: 42, scale: 0.92 }, { opacity: 1, y: 0, scale: 1.0, duration: ${revealDur}, ease: "power3.out" }, ${(start + revealAt).toFixed(3)});`,
        `        ${tlVar}.to("#${s.id}-parallax-title", { y: -16, scale: 1.07, duration: ${driftDur}, ease: "none" }, ${driftStart});`,
        `      }`,
      );
    }
  }
  return lines.join("\n");
}

function buildExplainerData(manifest, format, sceneLayouts, totalDurationS) {
  const dim = DIMENSIONS[format] || DIMENSIONS["16:9"];
  const isPortrait = dim.height > dim.width;
  const fps = manifest.fps || 30;
  const words = [];
  const graphics = [];

  const sceneStartById = {};
  for (const s of sceneLayouts) {
    const startS = Number(s.startS);
    const endS = startS + Number(s.durS);
    sceneStartById[s.id] = startS;
    for (const w of s.wordTimings || []) {
      words.push({
        scene: s.id,
        text: w.word,
        start: +(startS + (w.start_ms || 0) / 1000).toFixed(3),
        end: +(startS + (w.end_ms || 0) / 1000).toFixed(3),
      });
    }
    const rawScene = (manifest.scenes || []).find((x) => x.id === s.id) || {};
    const autoSlots = (manifest.compositor_style !== "3d" && !isPortrait)
      ? ["center", "br", "bl", "tl", "mr"]
      : ["bl", "br", "tl", "ml", "mr"];
    (rawScene.graphics || []).forEach((g, gIdx) => {
      const offsetMs = anchorMs({ ...rawScene, duration_ms: s.durMs }, g);
      const start_s = +(startS + offsetMs / 1000).toFixed(3);
      const end_s = g.hold_ms ? Math.min(endS, +(start_s + g.hold_ms / 1000).toFixed(3)) : endS;
      graphics.push({
        scene: s.id,
        kind: g.kind,
        title: g.title || "",
        slot: g.slot || autoSlots[gIdx % autoSlots.length],
        panel: g.panel !== false,
        props: g.props || {},
        start_s,
        end_s,
      });
    });
  }

  const tl = manifest.through_line
    ? {
        ...manifest.through_line,
        states: (manifest.through_line.states || []).map((st) => ({
          ...st,
          start_s: sceneStartById[st.scene] ?? 0,
        })),
      }
    : null;

  return {
    width: dim.width,
    height: dim.height,
    fps,
    duration: Number(totalDurationS),
    brand: manifest.brand || {},
    scenes: sceneLayouts.map((s) => ({
      id: s.id,
      title: s.title,
      start: Number(s.startS),
      end: +(Number(s.startS) + Number(s.durS)).toFixed(3),
      script: s.script,
      visual: s.visual,
      stagedAsset: s.stagedAsset,
    })),
    words,
    graphics,
    through_line: tl,
  };
}

function buildShaderBootstrap({ shaderConfig, buildDir, dim }) {
  if (!shaderConfig) {
    return {
      containerHtml: "",
      moduleScript: "",
      staged: null,
    };
  }
  const engineJs = copyEngineFile("paper-shaders.js", buildDir);
  const staged = stagePaperShadersModule(buildDir);
  const fallbackCss = buildShaderFallbackCss(shaderConfig);
  const containerHtml = `      <div id="vf-shader-bg" class="vf-shader-bg" data-shader-preset="${escHtml(shaderConfig.preset)}" data-layout-allow-overflow style="position:absolute;inset:0;width:100%;height:100%;z-index:0;opacity:${shaderConfig.opacity};pointer-events:none;background:${escHtml(fallbackCss)};"></div>\n      <div class="vf-shader-scrim" data-layout-allow-overflow style="position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;background:radial-gradient(ellipse at 50% 42%, rgba(9,13,22,0.42) 0%, rgba(9,13,22,0.68) 100%);"></div>\n`;
  const configJson = safeInlineJson(shaderConfig);
  const moduleScript = `    <script type="module">
      import { mountPaperShader } from "./${engineJs}";
      const shaderConfig = ${configJson};
      const shaderCtrl = mountPaperShader("#vf-shader-bg", shaderConfig, {
        width: ${dim.width},
        height: ${dim.height},
        moduleUrl: ${safeInlineJson(staged.moduleUrl)},
      });
      window.__vfShader = shaderCtrl;
      window.__vfShaderReady = shaderCtrl.ready;
      if (window.__vfStage && typeof window.__vfStage.onTick === "function") {
        window.__vfStage.onTick((t) => shaderCtrl.setTime(t));
      } else if (window.__timelines && window.__timelines["main"]) {
        const mainTl = window.__timelines["main"];
        const prevUpdate = mainTl.eventCallback("onUpdate");
        mainTl.eventCallback("onUpdate", function () {
          if (typeof prevUpdate === "function") prevUpdate.apply(this, arguments);
          shaderCtrl.setTime(mainTl.time());
        });
      }
      window.addEventListener("hf-seek", (ev) => {
        const t = ev && ev.detail && typeof ev.detail.time === "number"
          ? ev.detail.time
          : (window.__timelines && window.__timelines["main"] ? window.__timelines["main"].time() : 0);
        shaderCtrl.setTime(t);
      });
      const initialT = window.__timelines && window.__timelines["main"] ? window.__timelines["main"].time() : 0;
      shaderCtrl.setTime(initialT);
    </script>`;
  return { containerHtml, moduleScript, staged };
}

function generateEngineHtml({ manifest, format, sceneLayouts, totalDurationS, audioTags, musicTag, buildDir, style, shaderConfig }) {
  const dim = DIMENSIONS[format] || DIMENSIONS["16:9"];
  const isPortrait = dim.height > dim.width;
  const palette = manifest.brand?.palette || ["#090d16", "#8b5cf6", "#f8fafc", "#10b981", "#f59e0b"];
  const primaryBg = palette[0] || "#090d16";
  const accent1 = palette[1] || "#8b5cf6";
  const textColor = palette[2] || "#f8fafc";

  const stageCss = copyEngineFile("stage.css", buildDir);
  const stageJs = copyEngineFile("stage.js", buildDir);
  const vfGraphicsJs = copyEngineFile("vf-graphics.js", buildDir);
  const shader = buildShaderBootstrap({ shaderConfig, buildDir, dim });
  let extraScripts = "";
  let stageInitScript = "";

  const explainerData = buildExplainerData(manifest, format, sceneLayouts, totalDurationS);
  if (shaderConfig) {
    explainerData.shader_background = shaderConfig;
  }
  mkdirSync(buildDir, { recursive: true });
  writeFileSync(join(buildDir, "explainer-data.js"), `window.__EXPLAINER_DATA__ = ${JSON.stringify(explainerData, null, 2)};\n`, "utf8");

  if (style === "illustrated") {
    const illJs = copyEngineFile("illustrated.js", buildDir);
    extraScripts = `    <script src="${illJs}"></script>\n`;
    stageInitScript = `
      const ill = window.IllustratedStage.create("main", "#vf-canvas", { width: ${dim.width}, height: ${dim.height}, duration: ${totalDurationS} });
      const stage = ill.stage;
      window.__vfStage = stage;
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = stage.tl;
      ill.onDraw((frame) => {
        const ctx = frame.ctx;
        ${shaderConfig ? "ctx.clearRect(0, 0, frame.W, frame.H);" : `window.StoryBrush.drawPaper(ctx, frame.W, frame.H, "${primaryBg}", 0.14, 17);`}
        const cx = frame.W * (0.22 + 0.56 * ((frame.t / Math.max(1, ${totalDurationS})) % 1));
        const cy = frame.H * (0.42 + 0.07 * Math.sin(frame.t * 2.1));
        ctx.fillStyle = "${accent1}";
        ctx.beginPath();
        ctx.arc(cx, cy, 78, 0, Math.PI * 2);
        ctx.fill();
        ill.drawLabel(ctx, String(frame.scene.id || "").toUpperCase(), frame.W * 0.5, 160, { size: 42 });
      });
      window.VFOverlays.mount(stage);
      ill.finalize();`;
  } else if (style === "3d") {
    const threeSrc = findCachedThreeJs(buildDir);
    const s3dJs = copyEngineFile("studio3d.js", buildDir);
    extraScripts = `    <script src="${threeSrc}"></script>\n    <script src="${s3dJs}"></script>\n`;
    const keyframes = sceneLayouts.map((s, idx) => ({
      t: Number(s.startS),
      pos: [Math.sin(idx * 1.1) * 4.2, 1.4 + (idx % 2) * 0.6, 7.5 - idx * 0.4],
      target: [0, 0, 0],
      fov: 42,
      roll: 0,
    }));
    stageInitScript = `
      const stage = window.ExplainerStage.create("main", { duration: ${totalDurationS}, width: ${dim.width}, height: ${dim.height} });
      window.__vfStage = stage;
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = stage.tl;
      (window.__EXPLAINER_DATA__.scenes || []).forEach((sc, idx) => {
        const el = document.getElementById("scene-" + sc.id);
        if (!el) return;
        if (idx === 0 && sc.start <= 0.01) {
          window.gsap.set(el, { autoAlpha: 1, y: 0 });
          stage.tl.set(el, { autoAlpha: 1, y: 0 }, 0);
        } else {
          stage.tl.fromTo(el, { autoAlpha: 0, y: 20 }, { autoAlpha: 1, y: 0, duration: 0.4, ease: "power3.out" }, sc.start);
        }
        stage.tl.to(el, { autoAlpha: 0, y: -14, duration: 0.25, ease: "power2.in" }, Math.max(sc.start + 0.4, sc.end - 0.25));
      });
      const samplePose = window.Studio3D ? window.Studio3D.cameraSpline(${JSON.stringify(keyframes)}) : (() => ({ pos: [0,1.2,7.5], target: [0,0,0] }));
      const c3d = document.getElementById("vf-canvas");
      let renderer3d = null, scene3d = null, cam3d = null;
      if (window.THREE && c3d) {
        try {
          renderer3d = new THREE.WebGLRenderer({ canvas: c3d, antialias: true, preserveDrawingBuffer: true${shaderConfig ? ", alpha: true" : ""} });
          renderer3d.setSize(${dim.width}, ${dim.height}, false);${shaderConfig ? "\n          renderer3d.setClearColor(0x000000, 0);" : ""}
          scene3d = new THREE.Scene();
          ${shaderConfig ? "scene3d.background = null;" : `scene3d.background = new THREE.Color("${primaryBg}");`}
          cam3d = new THREE.PerspectiveCamera(42, ${dim.width}/${dim.height}, 0.1, 100);
          const geo = new THREE.TorusKnotGeometry(1.05, 0.32, 96, 20);
          const mat = new THREE.MeshStandardMaterial({ color: "${accent1}", metalness: 0.65, roughness: 0.25 });
          const mesh = new THREE.Mesh(geo, mat);
          mesh.position.y = -0.65;
          scene3d.add(mesh);
          const light = new THREE.DirectionalLight(0xffffff, 1.6);
          light.position.set(4, 6, 5);
          scene3d.add(light);
          scene3d.add(new THREE.AmbientLight(0xffffff, 0.5));
          stage.onTick((t) => {
            const p = samplePose(t);
            cam3d.position.set(p.pos[0], p.pos[1], p.pos[2]);
            cam3d.lookAt(p.target[0], p.target[1], p.target[2]);
            mesh.rotation.y = t * 0.6;
            mesh.rotation.x = t * 0.25;
            renderer3d.render(scene3d, cam3d);
          });
        } catch (_) {}
      }
      window.VFOverlays.mount(stage);
      stage.finalize();`;
  } else {
      const parallaxEngineTweens = sceneLayouts
        .map((s, idx) =>
          s.parallaxPlanes?.length >= 2 || s.parallaxTitle
            ? buildParallaxGsapTweens(s, { tlVar: "stage.tl", isFrame0: idx === 0 && parseFloat(s.startS) <= 0.01 })
            : "",
        )
        .filter(Boolean)
        .join("\n");
      stageInitScript = `
      const stage = window.ExplainerStage.create("main", { duration: ${totalDurationS}, width: ${dim.width}, height: ${dim.height} });
      window.__vfStage = stage;
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = stage.tl;
      stage.camInit({ x: 0, y: 0, scale: 1, rot: 0 });
      (window.__EXPLAINER_DATA__.scenes || []).forEach((sc, idx) => {
        const el = document.getElementById("scene-" + sc.id);
        if (!el) return;
        if (idx === 0 && sc.start <= 0.01) {
          window.gsap.set(el, { autoAlpha: 1, y: 0 });
          stage.tl.set(el, { autoAlpha: 1, y: 0 }, 0);
        } else {
          stage.tl.fromTo(el, { autoAlpha: 0, y: 24 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: "power3.out" }, sc.start);
        }
        stage.tl.to(el, { autoAlpha: 0, y: -16, duration: 0.3, ease: "power2.in" }, Math.max(sc.start + 0.45, sc.end - 0.3));
        stage.camTo(sc.start, { x: (idx % 2 === 0 ? 18 : -18), y: (idx % 3 === 0 ? -10 : 10), scale: idx % 2 === 0 ? 1.03 : 0.99, dur: Math.max(0.8, (sc.end - sc.start) * 0.8) });
      });
${parallaxEngineTweens}
      window.VFOverlays.mount(stage);
      stage.finalize();`;
  }

  const sceneEls = style === "illustrated"
    ? ""
    : sceneLayouts.map((s, idx) => {
    const mediaHtml = s.parallaxPlanes?.length >= 2
      ? buildParallaxSceneHtml(s, { dim, accent1, textColor, isPortrait })
      : (s.visual.source === "image" || s.visual.source === "still" || isParallaxVisual(s.visual)) && s.stagedAsset
        ? `<img src="${s.stagedAsset}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:${s.visual.fit === "contain" ? "contain" : "cover"};object-position:${s.visual.objectPosition || "center"};opacity:0.86;" alt="" />${s.parallaxTitle ? buildParallaxTitleHtml(s, { dim, accent1, textColor, isPortrait, zIndexOverride: 5 }) : ""}`
        : (s.visual.source === "clip" || s.visual.source === "screen_rec") && s.stagedAsset
          ? `<video src="${s.stagedAsset}" data-start="${s.startS}" data-duration="${s.durS}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0.86;" muted playsinline></video>`
          : `<div class="vf-card-center">
             <div class="vf-pill" data-layout-ignore>${escHtml(manifest.title || "EXPLAINER")}</div>
             <h1>${escHtml(s.visual.props?.headline || s.visual.title || s.title)}</h1>
             ${s.visual.props?.label || s.visual.subtitle ? `<p>${escHtml(s.visual.props?.label || s.visual.subtitle)}</p>` : ""}
           </div>`;
    return `      <section id="scene-${s.id}" class="clip vf-scene" data-start="${s.startS}" data-duration="${s.durS}" data-track-index="${idx + 1}">${mediaHtml}</section>`;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${dim.width}, height=${dim.height}" />
    <title>${escHtml(manifest.title || "Video")}</title>
    <link rel="stylesheet" href="${stageCss}" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
    <script src="explainer-data.js"></script>
    <script src="${stageJs}"></script>
${extraScripts}    <script src="${vfGraphicsJs}"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body, #root { width: ${dim.width}px; height: ${dim.height}px; overflow: hidden; background: ${primaryBg}; color: ${textColor}; font-family: Inter, system-ui, sans-serif; position: relative; }
      .vf-cam-viewport { position: absolute; left: -${Math.round(dim.width * 0.5)}px; top: -${Math.round(dim.height * 0.46)}px; width: ${dim.width}px; height: ${dim.height}px; }
      .vf-scene { position: absolute; inset: 0; display: flex; align-items: flex-start; justify-content: center; padding: ${isPortrait ? "320px 136px 520px 136px" : `${Math.round(dim.height * 0.14)}px 80px 180px 80px`}; opacity: 0; visibility: hidden; }
      .vf-card-center { max-width: ${isPortrait ? 808 : Math.round(dim.width * 0.56)}px; text-align: center; z-index: 5;${style === "3d" ? " text-shadow: 0 2px 18px rgba(7,11,20,0.85);" : ""} }
      .vf-card-center h1 { font-size: ${dim.width > 1200 ? 60 : 40}px; font-weight: 800; line-height: 1.15; letter-spacing: -0.02em; }
      .vf-card-center p { font-size: ${dim.width > 1200 ? 28 : 22}px; color: #e2e8f0; margin-top: 14px; }
      .vf-pill { display: inline-block; padding: 6px 18px; border-radius: 999px; background: rgba(9,13,22,0.78); border: 1px solid ${accent1}; color: ${accent1}; font-size: 16px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; margin-bottom: 18px; }
      .vf-graphic { background: rgba(11, 16, 30, 0.92); border: 1px solid rgba(148, 163, 184, 0.35); border-radius: ${dim.width > 1200 ? 18 : 14}px; padding: ${dim.width > 1200 ? "20px 26px" : "14px 18px"}; min-width: ${dim.width > 1200 ? 360 : 220}px; max-width: ${dim.width > 1200 ? 560 : 360}px; box-shadow: 0 12px 32px rgba(0,0,0,0.45); }
      .vf-graphic.vf-slot-center { min-width: 580px; max-width: 920px; padding: 28px 38px; }
      .vf-portrait .vf-graphic.vf-slot-center { min-width: 320px; max-width: 760px; padding: 18px 22px; }
      .vf-graphic.no-panel { background: transparent; border: none; box-shadow: none; }
      .vf-g-title { font: 700 ${dim.width > 1200 ? 16 : 12}px/1.2 ui-monospace, monospace; letter-spacing: 0.08em; text-transform: uppercase; color: ${accent1}; margin-bottom: 8px; }
      .vf-num { font: 800 ${dim.width > 1200 ? 54 : 40}px/1.1 Inter, sans-serif; color: ${textColor}; }
      .vf-sub { font-size: ${dim.width > 1200 ? 22 : 14}px; color: #cbd5e1; margin-top: 6px; }
      .vf-bar-row { display: grid; grid-template-columns: ${dim.width > 1200 ? "110px 1fr 64px" : "70px 1fr 48px"}; align-items: center; gap: ${dim.width > 1200 ? 12 : 8}px; font-size: ${dim.width > 1200 ? 20 : 13}px; margin: ${dim.width > 1200 ? 8 : 4}px 0; }
      .vf-bar-track { height: ${dim.width > 1200 ? 14 : 10}px; border-radius: 999px; background: rgba(255,255,255,0.12); overflow: hidden; }
      .vf-bar-fill { height: 100%; background: ${accent1}; }
      .vf-tally { display: flex; gap: ${dim.width > 1200 ? 10 : 6}px; }
      .vf-pip { width: ${dim.width > 1200 ? 22 : 14}px; height: ${dim.width > 1200 ? 34 : 22}px; border-radius: 4px; background: rgba(255,255,255,0.15); }
      .vf-pip.lit { background: ${accent1}; }
      .vf-stamp { border: 3px solid ${accent1}; color: ${accent1}; padding: ${dim.width > 1200 ? "10px 22px" : "6px 14px"}; font: 900 ${dim.width > 1200 ? 32 : 22}px/1 ui-monospace, monospace; display: inline-block; }
      .vf-term { font: 500 ${dim.width > 1200 ? 22 : 13}px/${dim.width > 1200 ? 1.5 : 1.4} ui-monospace, monospace; color: #a7f3d0; white-space: pre-wrap; }
      .vf-strike, .vf-chk, .vf-tl, .vf-chat, .vf-tag, .vf-label-main { font-size: ${dim.width > 1200 ? 24 : 16}px; line-height: 1.45; }
      .vf-strike s { color: #f87171; }
      .vf-replace { color: #34d399; font-weight: 700; }
      .vf-through-line { position: absolute; top: ${isPortrait ? 270 : 36}px; right: ${isPortrait ? 132 : 44}px; z-index: 30; background: rgba(9, 13, 22, 0.85); border: 1px solid rgba(255,255,255,0.2); border-radius: 10px; padding: 8px 14px; text-align: right; }
      .vf-tl-lbl { font: 600 11px/1.2 ui-monospace, monospace; text-transform: uppercase; color: #94a3b8; }
      .vf-tl-val { font: 800 22px/1.2 ui-monospace, monospace; color: ${accent1}; }
      #word-captions { position: absolute; bottom: ${isPortrait ? 500 : 38}px; left: 50%; transform: translateX(-50%); z-index: 35; background: rgba(9, 13, 22, 0.86); border: 1px solid rgba(255,255,255,0.14); border-radius: 999px; padding: 10px 28px; max-width: ${isPortrait ? "800px" : "84%"}; text-align: center; font-size: ${isPortrait ? 28 : Math.round(dim.width * 0.019)}px; font-weight: 700; line-height: 1.3; }
      .vf-w { color: rgba(248, 250, 252, 0.55); }
      .vf-w.spoken { color: rgba(248, 250, 252, 0.88); }
      .vf-w.active { color: ${accent1}; }
    </style>
  </head>
  <body>
    <div id="root" class="st-stage${isPortrait ? " vf-portrait" : ""}" data-composition-id="main" data-start="0" data-duration="${totalDurationS}" data-width="${dim.width}" data-height="${dim.height}">
${shader.containerHtml}      ${style === "illustrated" || style === "3d" ? `<canvas id="vf-canvas" width="${dim.width}" height="${dim.height}" data-layout-allow-overflow style="position:absolute;inset:0;width:100%;height:100%;opacity:0.88;z-index:1;${shaderConfig ? "background:transparent;" : ""}"></canvas>` : ""}
      <div id="cam-shake" class="st-cam-shake"><div id="cam-pivot" class="st-cam-pivot"><div id="cam" class="st-cam"><div class="vf-cam-viewport">
${sceneEls}
      </div></div></div></div>
${audioTags}
${musicTag}
      <div id="vf-hud" class="st-hud"></div>
      <div id="vf-through-line" class="vf-through-line"></div>
      <div id="word-captions"></div>
    </div>
    <script>
${stageInitScript}
    </script>${shader.moduleScript ? `\n${shader.moduleScript}` : ""}
  </body>
</html>`;
}

export function generateHyperframesHtml(manifest, format, projDir, buildDir) {
  const dim = DIMENSIONS[format] || DIMENSIONS["16:9"];
  const scenes = manifest.scenes || [];
  const style = manifest.compositor_style || "default";
  const shaderConfig = resolveShaderConfig(manifest.shader_background, manifest.brand);
  const palette = manifest.brand?.palette || ["#090d16", "#8b5cf6", "#f8fafc", "#10b981", "#f59e0b"];
  const primaryBg = palette[0] || "#090d16";
  const accent1 = palette[1] || "#8b5cf6";
  const textColor = palette[2] || "#f8fafc";

  let currentTimeMs = 0;
  const sceneLayouts = scenes.map((s, idx) => {
    const hasInOut = Number.isFinite(s.in_ms) && Number.isFinite(s.out_ms);
    const startMs = hasInOut ? s.in_ms : currentTimeMs;
    const durMs = hasInOut
      ? Math.max(1, s.out_ms - s.in_ms)
      : sceneMs(s);
    const startS = (startMs / 1000).toFixed(3);
    const durS = (durMs / 1000).toFixed(3);
    const audioDurS = Math.max(0.05, durMs / 1000 - 0.01).toFixed(3);
    currentTimeMs = Math.max(currentTimeMs + durMs, startMs + durMs);

    let stagedAudio = null;
    if (s._audio) {
      const audioSrc = resolve(projDir, s._audio);
      const aExt = s._audio.split(".").pop() || "mp3";
      stagedAudio = stageAsset(audioSrc, buildDir, `audio/${s.id}.${aExt}`);
    }

    let stagedAsset = null;
    if (s.visual?.asset) {
      const assetSrc = resolve(projDir, s.visual.asset);
      const ext = s.visual.asset.split(".").pop();
      stagedAsset = stageAsset(assetSrc, buildDir, `assets/${s.id}.${ext}`);
    }

    let parallaxPlanes = [];
    let parallaxTitle = null;
    if (isParallaxVisual(s.visual)) {
      const rawPlanes = normalizeParallaxPlanes(s.visual);
      parallaxPlanes = rawPlanes
        .map((p, pIdx) => {
          const planeSrc = resolve(projDir, p.path);
          const ext = p.path.split(".").pop() || "png";
          const stagedSrc = stageAsset(planeSrc, buildDir, `assets/${s.id}-parallax-${p.role}-${pIdx}.${ext}`);
          return stagedSrc ? { ...p, stagedSrc } : null;
        })
        .filter(Boolean);
      parallaxTitle = normalizeParallaxTitle(s);
    }

    return {
      id: s.id || `s${idx + 1}`,
      title: s.title || `Scene ${idx + 1}`,
      script: s.tts_script || (isDialogueScene(s) ? dialogueCombinedScript(s) : "") || s.script || "",
      startS,
      durS,
      audioDurS,
      startMs,
      durMs,
      stagedAudio,
      stagedAsset,
      parallaxPlanes,
      parallaxTitle,
      visual: s.visual || {},
      wordTimings: s.word_timings || [],
      dialogueTimings: s._dialogue_timings || [],
      shotSwitches: s._shot_switches || [],
    };
  });

  const totalDurationS = (
    (Number.isFinite(manifest.audio_master_duration_ms) ? manifest.audio_master_duration_ms : currentTimeMs) / 1000
  ).toFixed(3);
  let stagedMusic = null;
  const masterBed = manifest.audio_master_path || manifest.music;
  if (masterBed) {
    const musicSrc = resolve(projDir, masterBed);
    const mExt = masterBed.split(".").pop() || "mp3";
    stagedMusic = stageAsset(musicSrc, buildDir, `audio/music.${mExt}`);
  }

  const audioTags = sceneLayouts
    .filter((s) => s.stagedAudio)
    .map((s) => `      <audio id="audio-${s.id}" src="${s.stagedAudio}" data-start="${s.startS}" data-duration="${s.audioDurS}" data-track-index="10" data-volume="1"></audio>`)
    .join("\n");

  const musicTag = stagedMusic
    ? `      <audio id="music-bed" src="${stagedMusic}" data-start="0" data-duration="${totalDurationS}" data-track-index="11" data-volume="0.25"></audio>`
    : "";

  if (style !== "default") {
    return generateEngineHtml({ manifest, format, sceneLayouts, totalDurationS, audioTags, musicTag, buildDir, style, shaderConfig });
  }

  const defaultShader = buildShaderBootstrap({ shaderConfig, buildDir, dim });

  // Default simple card/still HyperFrames compositor (with word-level captions upgrade)
  const isPortrait = dim.height > dim.width;
  const sectionTags = sceneLayouts
    .map((s, i) => {
      const trackIdx = i + 1;
      let innerVisual = "";
      if (s.parallaxPlanes?.length >= 2) {
        innerVisual = buildParallaxSceneHtml(s, { dim, accent1, textColor, isPortrait });
      } else if ((s.visual.source === "image" || s.visual.source === "still" || isParallaxVisual(s.visual)) && s.stagedAsset) {
        const fit = s.visual.fit === "contain" ? "contain" : "cover";
        const objPos = s.visual.objectPosition || "center";
        innerVisual = `
          <div id="${s.id}-image-container" style="position: absolute; inset: 0; overflow: hidden; z-index: 1;">
            <img id="${s.id}-img" src="${s.stagedAsset}" style="width: 100%; height: 100%; object-fit: ${fit}; object-position: ${objPos};" alt="" />
          </div>${s.parallaxTitle ? `\n${buildParallaxTitleHtml(s, { dim, accent1, textColor, isPortrait, zIndexOverride: 5 })}` : ""}`;
      } else if ((s.visual.source === "clip" || s.visual.source === "screen_rec") && s.stagedAsset) {
        innerVisual = `
          <div id="${s.id}-video-container" style="position: absolute; inset: 0; overflow: hidden; z-index: 1;">
            <video id="${s.id}-video" src="${s.stagedAsset}" data-start="${s.startS}" data-duration="${s.durS}" style="width: 100%; height: 100%; object-fit: cover;" muted playsinline></video>
          </div>`;
      } else {
        innerVisual = `
          <div style="position: relative; z-index: 5; text-align: center; max-width: ${isPortrait ? 808 : Math.round(dim.width * 0.7)}px;">
            <div id="${s.id}-pill" class="badge-pill">
              <div class="dot" style="background: ${accent1}; box-shadow: 0 0 10px ${accent1};"></div>
              ${escHtml(manifest.title || "EXECUTIVE OVERVIEW")}
            </div>
            <h1 id="${s.id}-headline" style="font-size: ${dim.width > 1200 ? 56 : 38}px; font-weight: 800; line-height: 1.2; letter-spacing: -1px; margin-bottom: 20px;">
              ${escHtml(s.visual.props?.headline || s.visual.title || s.title)}
            </h1>
            ${s.visual.subtitle || s.visual.description
              ? `<div id="${s.id}-sub" style="font-size: ${dim.width > 1200 ? 28 : 20}px; color: #94a3b8; line-height: 1.4;">${escHtml(s.visual.subtitle || s.visual.description)}</div>`
              : ""}
          </div>`;
      }

      const capText = s.wordTimings.length
        ? s.wordTimings.map((w, wi) => `<span id="${s.id}-w-${wi}" class="cap-w">${escHtml(w.word)}</span>`).join(" ")
        : escHtml(s.script);

      const captionsBlock = s.script
        ? `
          <div id="${s.id}-captions" style="position: absolute; bottom: ${isPortrait ? "500px" : "3%"}; left: 50%; transform: translateX(-50%); z-index: 20; background: rgba(9, 13, 22, 0.85); backdrop-filter: blur(12px); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 999px; padding: 10px 28px; max-width: ${isPortrait ? "800px" : "85%"}; pointer-events: none;">
            <p style="font-size: ${isPortrait ? 26 : Math.round(dim.width * 0.018)}px; font-weight: 600; color: #ffffff; text-align: center; line-height: 1.3; margin: 0;">
              ${capText}
            </p>
          </div>`
        : "";

      return `
      <!-- SCENE ${i + 1}: ${s.id} (${s.startS}s - ${s.durS}s) -->
      <section id="${s.id}" class="clip" data-start="${s.startS}" data-duration="${s.durS}" data-track-index="${trackIdx}">
        ${innerVisual}
        ${captionsBlock}
      </section>`;
    })
    .join("\n");

  const gsapTweens = sceneLayouts
    .map((s, idx) => {
      const start = parseFloat(s.startS);
      const dur = parseFloat(s.durS);
      const isFrame0 = idx === 0 && start <= 0.01;
      const wordTweens = s.wordTimings
        .map((w, wi) => `      tl.to("#${s.id}-w-${wi}", { color: "${accent1}", duration: 0.05 }, ${(start + (w.start_ms || 0) / 1000).toFixed(3)});`)
        .join("\n");
      const entryTweens = isFrame0
        ? ""
        : `      if (document.getElementById("${s.id}-pill")) tl.from("#${s.id}-pill", { y: -20, opacity: 0, duration: 0.5, ease: "power3.out" }, ${start + 0.1});
      if (document.getElementById("${s.id}-headline")) tl.from("#${s.id}-headline", { y: 25, opacity: 0, duration: 0.7, ease: "power3.out" }, ${start + 0.3});
      if (document.getElementById("${s.id}-sub")) tl.from("#${s.id}-sub", { y: 20, opacity: 0, duration: 0.6, ease: "power3.out" }, ${start + 0.6});
      if (document.getElementById("${s.id}-captions")) tl.from("#${s.id}-captions", { opacity: 0, y: 15, duration: 0.4, ease: "power2.out" }, ${start + 0.2});`;
      const hasParallax = s.parallaxPlanes?.length >= 2;
      const parallaxTweens = hasParallax || s.parallaxTitle
        ? buildParallaxGsapTweens(s, { tlVar: "tl", isFrame0 })
        : "";
      const sectionTween = hasParallax
        ? `      tl.set("#${s.id}", { scale: 1 }, ${start});`
        : `      tl.fromTo("#${s.id}", { scale: ${isFrame0 ? 1 : 0.98} }, { scale: 1.03, duration: ${dur}, ease: "sine.inOut" }, ${start});`;
      return `
${sectionTween}
${entryTweens}
${parallaxTweens}
      if (document.getElementById("${s.id}-img")) tl.fromTo("#${s.id}-img", { scale: 1.04 }, { scale: 1.10, duration: ${dur}, ease: "sine.inOut" }, ${start});
${wordTweens}`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${dim.width}, height=${dim.height}" />
    <title>${escHtml(manifest.title || "Video")}</title>
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${dim.width}px; height: ${dim.height}px; overflow: hidden; background: ${primaryBg}; color: ${textColor}; font-family: Inter, system-ui, -apple-system, sans-serif; }
      #root { position: relative; width: ${dim.width}px; height: ${dim.height}px; overflow: hidden; }
      .bg-fill { position: absolute; inset: 0; background: radial-gradient(1200px 800px at 50% 45%, rgba(139, 92, 246, 0.16), transparent 75%), ${primaryBg}; z-index: 0; }
      .bg-grid { position: absolute; inset: -60px; background-image: linear-gradient(to right, rgba(255, 255, 255, 0.035) 1px, transparent 1px), linear-gradient(to bottom, rgba(255, 255, 255, 0.035) 1px, transparent 1px); background-size: 60px 60px; z-index: 0; }
      .clip { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: ${isPortrait ? "280px 136px 520px 136px" : "40px"}; z-index: 10; }
      .badge-pill { display: inline-flex; align-items: center; gap: 10px; background: rgba(139, 92, 246, 0.15); border: 1.5px solid rgba(139, 92, 246, 0.5); padding: 8px 22px; border-radius: 999px; font-size: 14px; font-weight: 700; letter-spacing: 1.5px; color: ${accent1}; text-transform: uppercase; margin-bottom: 24px; }
      .dot { width: 8px; height: 8px; border-radius: 50%; }
      .cap-w { color: rgba(255,255,255,0.65); }
    </style>
  </head>
  <body>
    <div id="root" class="${isPortrait ? "vf-portrait" : ""}" data-composition-id="main" data-start="0" data-duration="${totalDurationS}" data-width="${dim.width}" data-height="${dim.height}">
${defaultShader.containerHtml || `      <div class="bg-fill" id="bg-glow"></div>\n      <div class="bg-grid" id="bg-grid"></div>\n`}${audioTags}
${musicTag}
${sectionTags}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      if (document.getElementById("bg-glow")) tl.to("#bg-glow", { opacity: 0.85, duration: ${Math.max(10, totalDurationS / 2)}, ease: "sine.inOut", yoyo: true, repeat: 1 }, 0);
      if (document.getElementById("bg-grid")) tl.to("#bg-grid", { y: "+=60", duration: ${totalDurationS}, ease: "none" }, 0);
${gsapTweens}
      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>${defaultShader.moduleScript ? `\n${defaultShader.moduleScript}` : ""}
  </body>
</html>`;
}

async function main() {
  const req = readStdin();
  const manifestPath = resolve(req.manifest_path);
  const projDir = dirname(manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const format = req.format || manifest.format?.[0] || "16:9";
  const quality = req.quality || "looks";
  const out = resolve(req.out_path);
  mkdirSync(dirname(out), { recursive: true });

  let hyperframesDir = null;
  for (const c of [join(projDir, "hyperframes-promo"), join(projDir, "hyperframes"), projDir]) {
    if (existsSync(join(c, "index.html")) && existsSync(join(c, "hyperframes.json"))) {
      hyperframesDir = c;
      break;
    }
  }

  if (!hyperframesDir) {
    hyperframesDir = join(projDir, ".hyperframes-build");
    mkdirSync(hyperframesDir, { recursive: true });
    const htmlContent = generateHyperframesHtml(manifest, format, projDir, hyperframesDir);
    writeFileSync(join(hyperframesDir, "index.html"), htmlContent, "utf8");
    const hfJson = {
      name: basename(projDir),
      entry: "index.html",
      compositions: {
        main: {
          width: DIMENSIONS[format]?.width || 1920,
          height: DIMENSIONS[format]?.height || 1080,
          fps: manifest.fps || 30,
        },
      },
    };
    writeFileSync(join(hyperframesDir, "hyperframes.json"), JSON.stringify(hfJson, null, 2), "utf8");
  }

  process.stderr.write(`[hyperframes] Running pre-flight check on ${hyperframesDir}...\n`);
  try {
    execFileSync("npx", ["hyperframes", "check"], { cwd: hyperframesDir, env: ENV, stdio: ["ignore", "pipe", "pipe"] });
  } catch (checkErr) {
    process.stderr.write(`[hyperframes] Pre-flight check warning:\n${checkErr.stderr || checkErr.stdout || checkErr.message}\n`);
  }

  if (req.preview) {
    const fps = manifest.fps || 30;
    const samples = [];
    if (Array.isArray(req.at) && req.at.length) {
      req.at.forEach((sec, idx) => samples.push({ id: `t${idx + 1}`, time_s: sec }));
    } else {
      const fracs = (req.preview_samples || 1) >= 2 ? [0.25, 0.75] : [0.6];
      let cursorMs = 0;
      for (const s of manifest.scenes ?? []) {
        const inMs = Number.isFinite(s.in_ms) ? s.in_ms : cursorMs;
        const durMs = Number.isFinite(s.out_ms)
          ? s.out_ms - inMs
          : Number.isFinite(s.duration_ms)
            ? s.duration_ms
            : Math.round((Number.isFinite(s.duration_estimate_s) ? s.duration_estimate_s : 4) * 1000);
        cursorMs = inMs + durMs;
        for (const f of fracs) {
          samples.push({ id: s.id || `s${samples.length + 1}`, time_s: +((inMs + durMs * f) / 1000).toFixed(3) });
        }
      }
    }
    const prevDir = mkdtempSync(join(tmpdir(), "vf-hf-prev-"));
    try {
      const snapArgs = ["hyperframes", "snapshot", ".", "-o", prevDir, "--describe", "false"];
      if (samples.length) snapArgs.push("--at", samples.map((x) => x.time_s).join(","), "--no-end");
      else snapArgs.push("--frames", "8");
      const snapProc = spawnSync("npx", snapArgs, { cwd: hyperframesDir, env: ENV, encoding: "utf8" });
      if (snapProc.status !== 0) {
        process.stderr.write(`[hyperframes] Snapshot failed:\n${snapProc.stderr || snapProc.stdout}\n`);
        process.exit(1);
      }
      const pngs = readdirSync(prevDir).filter((f) => f.endsWith(".png")).sort().map((f) => join(prevDir, f));
      const tileWidth = req.tile_width || 480;
      const cols = Math.max(1, Math.min(req.cols || 4, pngs.length || 1));
      const rows = Math.max(1, Math.ceil((pngs.length || 1) / cols));
      const tileWork = mkdtempSync(join(tmpdir(), "vf-hf-tile-"));
      try {
        for (let i = 0; i < pngs.length; i++) {
          const dst = join(tileWork, `${String(i).padStart(4, "0")}.jpg`);
          execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", pngs[i], "-vf", `scale=${tileWidth}:-2`, "-q:v", "3", dst]);
        }
        execFileSync("ffmpeg", [
          "-nostdin", "-v", "error", "-y",
          "-start_number", "0", "-i", join(tileWork, "%04d.jpg"),
          "-frames:v", "1", "-vf", `tile=${cols}x${rows}`, "-q:v", "3", out,
        ]);
      } finally {
        rmSync(tileWork, { recursive: true, force: true });
      }
      const idxLines = samples.map((e, i) => `${i} ${e.id} ${e.time_s} ${Math.round(e.time_s * fps)}`);
      writeFileSync(`${out}.txt`, idxLines.join("\n") + "\n", "utf8");
      const totalMs = (manifest.scenes || []).reduce((acc, s) => acc + (s.duration_ms || 4000), 0);
      process.stdout.write(JSON.stringify({ preview_path: out, tiles: pngs.length, duration_ms: totalMs }) + "\n");
      return;
    } finally {
      rmSync(prevDir, { recursive: true, force: true });
    }
  }

  process.stderr.write(`[hyperframes] Rendering ${format} (${quality}) to ${out}...\n`);
  const renderArgs = ["hyperframes", "render", "-o", out, "--quality", quality];
  if (req.fps) renderArgs.push("--fps", String(req.fps));
  const renderProc = spawnSync("npx", renderArgs, { cwd: hyperframesDir, env: ENV, encoding: "utf8" });
  if (renderProc.status !== 0) {
    process.stderr.write(`[hyperframes] Render failed:\n${renderProc.stderr || renderProc.stdout}\n`);
    process.exit(1);
  }

  let duration_ms = 0;
  try {
    const probe = JSON.parse(
      execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", out], { env: ENV, encoding: "utf8" }),
    );
    duration_ms = Math.round(parseFloat(probe.format.duration) * 1000);
  } catch {
    duration_ms = Math.round((manifest.scenes || []).reduce((acc, s) => acc + (s.duration_ms || 5000), 0));
  }
  process.stderr.write(`[hyperframes] Render complete: ${out} (${(duration_ms / 1000).toFixed(2)}s)\n`);
  process.stdout.write(JSON.stringify({ video_path: out, duration_ms }) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    process.stderr.write(String(e?.stack || e) + "\n");
    process.exit(1);
  });
}
