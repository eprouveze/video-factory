// Procedural WebGL shader background presets backed by @paper-design/shaders.
// Designed for deterministic frame-by-frame HyperFrames rendering (speed=0, seek-driven setFrame)
// with a clean Canvas 2D procedural fallback when WebGL2 or the shader module is unavailable.

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");

export const PAPER_SHADERS_CDN_VERSION = "0.0.84";
export const PAPER_SHADERS_CDN_URL = `https://cdn.jsdelivr.net/npm/@paper-design/shaders@${PAPER_SHADERS_CDN_VERSION}/dist/index.js`;

const DEFAULT_PALETTE = ["#090d16", "#8b5cf6", "#f8fafc", "#10b981", "#f59e0b"];

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGBA_COLOR_RE =
  /^rgba?\(\s*(?:\d{1,3}%?)\s*,\s*(?:\d{1,3}%?)\s*,\s*(?:\d{1,3}%?)(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i;

export function isValidShaderColor(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) || RGBA_COLOR_RE.test(trimmed);
}

/**
 * Safely serialize JSON for embedding inside an inline HTML `<script>` block.
 * Escapes `<`, `>`, `&`, and Unicode line separators so values cannot break out of `<script>`.
 */
export function safeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function normalizePresetName(raw) {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function finiteOr(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function sanitizeColor(value, fallback) {
  if (isValidShaderColor(value)) return value.trim();
  return fallback;
}

function sanitizeColors(list, fallback) {
  if (!Array.isArray(list)) return [...fallback];
  const cleaned = list
    .filter((c) => isValidShaderColor(c))
    .map((c) => c.trim())
    .slice(0, 10);
  return cleaned.length ? cleaned : [...fallback];
}

function extractBrandColors(brand = {}) {
  const raw = Array.isArray(brand?.palette) && brand.palette.length ? brand.palette : DEFAULT_PALETTE;
  const bg = sanitizeColor(raw[0], DEFAULT_PALETTE[0]);
  const accent = sanitizeColor(raw[1], DEFAULT_PALETTE[1]);
  const text = sanitizeColor(raw[2], DEFAULT_PALETTE[2]);
  const secondary = sanitizeColor(raw[3], DEFAULT_PALETTE[3]);
  const highlight = sanitizeColor(raw[4], DEFAULT_PALETTE[4]);
  return { bg, accent, text, secondary, highlight, raw };
}

export const SHADER_PRESETS = Object.freeze({
  "liquid-metal": {
    id: "liquid-metal",
    shader: "liquidMetal",
    description: "Flowing metallic ripples driven by deterministic timeline seeks.",
    defaultSpeed: 0.45,
    defaultOpacity: 0.82,
    buildParams(brand, overrides = {}) {
      const { bg, accent } = extractBrandColors(brand);
      return {
        colorBack: sanitizeColor(overrides.colorBack, bg),
        colorTint: sanitizeColor(overrides.colorTint, accent),
        repetition: clamp(overrides.repetition, 0.5, 10, 2.2),
        softness: clamp(overrides.softness, 0, 1, 0.22),
        shiftRed: clamp(overrides.shiftRed, -1, 1, 0.25),
        shiftBlue: clamp(overrides.shiftBlue, -1, 1, 0.3),
        distortion: clamp(overrides.distortion, 0, 1, 0.14),
        contour: clamp(overrides.contour, 0, 1, 0.4),
        angle: finiteOr(overrides.angle, 70),
        shape: ["none", "circle", "daisy", "diamond", "metaballs"].includes(overrides.shape)
          ? overrides.shape
          : "none",
        fit: ["none", "contain", "cover"].includes(overrides.fit) ? overrides.fit : "cover",
        scale: clamp(overrides.scale, 0.1, 4, 1),
        rotation: finiteOr(overrides.rotation, 0),
        offsetX: finiteOr(overrides.offsetX, 0),
        offsetY: finiteOr(overrides.offsetY, 0),
      };
    },
  },
  "mesh-gradient": {
    id: "mesh-gradient",
    shader: "meshGradient",
    description: "Organic multi-color flowing mesh surface locked to the brand palette.",
    defaultSpeed: 0.35,
    defaultOpacity: 0.85,
    buildParams(brand, overrides = {}) {
      const { bg, accent, secondary, highlight } = extractBrandColors(brand);
      const defaultColors = [bg, accent, secondary, highlight];
      return {
        colors: sanitizeColors(overrides.colors, defaultColors),
        distortion: clamp(overrides.distortion, 0, 1, 0.65),
        swirl: clamp(overrides.swirl, 0, 1, 0.32),
        grainMixer: clamp(overrides.grainMixer, 0, 1, 0.08),
        grainOverlay: clamp(overrides.grainOverlay, 0, 1, 0.06),
        fit: ["none", "contain", "cover"].includes(overrides.fit) ? overrides.fit : "cover",
        scale: clamp(overrides.scale, 0.1, 4, 1),
        rotation: finiteOr(overrides.rotation, 0),
        offsetX: finiteOr(overrides.offsetX, 0),
        offsetY: finiteOr(overrides.offsetY, 0),
      };
    },
  },
  "dot-orbit": {
    id: "dot-orbit",
    shader: "dotOrbit",
    description: "Geometric orbiting dot lattice synced to timeline frames.",
    defaultSpeed: 0.55,
    defaultOpacity: 0.78,
    buildParams(brand, overrides = {}) {
      const { bg, accent, secondary, highlight } = extractBrandColors(brand);
      const defaultColors = [accent, secondary, highlight];
      return {
        colorBack: sanitizeColor(overrides.colorBack, bg),
        colors: sanitizeColors(overrides.colors, defaultColors),
        size: clamp(overrides.size, 0.05, 1, 0.38),
        sizeRange: clamp(overrides.sizeRange, 0, 1, 0.25),
        spreading: clamp(overrides.spreading, -2, 2, 0.85),
        stepsPerColor: Math.round(clamp(overrides.stepsPerColor, 1, 4, 2)),
        fit: ["none", "contain", "cover"].includes(overrides.fit) ? overrides.fit : "none",
        scale: clamp(overrides.scale, 0.1, 4, 0.75),
        rotation: finiteOr(overrides.rotation, 0),
        offsetX: finiteOr(overrides.offsetX, 0),
        offsetY: finiteOr(overrides.offsetY, 0),
      };
    },
  },
  "grain-gradient": {
    id: "grain-gradient",
    shader: "grainGradient",
    description: "Textured ambient grain gradient surface for calm motion explainers.",
    defaultSpeed: 0.4,
    defaultOpacity: 0.84,
    buildParams(brand, overrides = {}) {
      const { bg, accent, secondary, highlight } = extractBrandColors(brand);
      const defaultColors = [accent, secondary, highlight];
      const validShapes = ["wave", "dots", "truchet", "corners", "ripple", "blob", "sphere"];
      return {
        colorBack: sanitizeColor(overrides.colorBack, bg),
        colors: sanitizeColors(overrides.colors, defaultColors),
        softness: clamp(overrides.softness, 0, 1, 0.55),
        intensity: clamp(overrides.intensity, 0, 1, 0.45),
        noise: clamp(overrides.noise, 0, 1, 0.22),
        shape: validShapes.includes(overrides.shape) ? overrides.shape : "corners",
        fit: ["none", "contain", "cover"].includes(overrides.fit) ? overrides.fit : "cover",
        scale: clamp(overrides.scale, 0.1, 4, 1),
        rotation: finiteOr(overrides.rotation, 0),
        offsetX: finiteOr(overrides.offsetX, 0),
        offsetY: finiteOr(overrides.offsetY, 0),
      };
    },
  },
});

export const SHADER_PRESET_NAMES = Object.freeze(Object.keys(SHADER_PRESETS));

/**
 * Validate a raw manifest `shader_background` entry without throwing.
 * Returns an array of error messages (empty when valid or omitted).
 */
export function validateShaderBackground(input) {
  const issues = [];
  if (input == null || input === false || input === "" || input === "none") {
    return issues;
  }
  if (typeof input === "string") {
    const normalized = normalizePresetName(input);
    if (normalized === "none") return issues;
    if (!SHADER_PRESETS[normalized]) {
      issues.push(
        `unknown shader_background preset "${input}" (expected one of: none, ${SHADER_PRESET_NAMES.join(", ")})`,
      );
    }
    return issues;
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    issues.push("shader_background must be a preset name string or configuration object");
    return issues;
  }
  const normalized = normalizePresetName(input.preset ?? "mesh-gradient");
  if (normalized === "none") return issues;
  if (!SHADER_PRESETS[normalized]) {
    issues.push(
      `unknown shader_background.preset "${input.preset}" (expected one of: none, ${SHADER_PRESET_NAMES.join(", ")})`,
    );
  }
  if (input.opacity !== undefined) {
    const op = Number(input.opacity);
    if (!Number.isFinite(op) || op < 0 || op > 1) {
      issues.push("shader_background.opacity must be a number between 0 and 1");
    }
  }
  if (input.speed !== undefined && !Number.isFinite(Number(input.speed))) {
    issues.push("shader_background.speed must be a finite number");
  }
  if (input.fallback !== undefined && !["canvas2d", "css"].includes(input.fallback)) {
    issues.push('shader_background.fallback must be "canvas2d" or "css"');
  }
  if (input.colorBack !== undefined && !isValidShaderColor(input.colorBack)) {
    issues.push("shader_background.colorBack must be a valid hex or rgb/rgba color");
  }
  if (input.colorTint !== undefined && !isValidShaderColor(input.colorTint)) {
    issues.push("shader_background.colorTint must be a valid hex or rgb/rgba color");
  }
  if (input.colors !== undefined) {
    if (!Array.isArray(input.colors) || input.colors.some((c) => !isValidShaderColor(c))) {
      issues.push("shader_background.colors must be an array of valid hex or rgb/rgba colors");
    }
  }
  return issues;
}

/**
 * Resolve manifest `shader_background` + `brand` into a deterministic normalized config.
 * Returns `null` when omitted or explicitly set to `"none"` / `false`.
 */
export function resolveShaderConfig(input, brand = {}) {
  if (input == null || input === false || input === "") return null;

  let presetName = "";
  let overrides = {};
  if (typeof input === "string") {
    presetName = normalizePresetName(input);
  } else if (typeof input === "object" && !Array.isArray(input)) {
    presetName = normalizePresetName(input.preset ?? "mesh-gradient");
    overrides = input;
  } else {
    throw new Error("shader_background must be a preset string or configuration object");
  }

  if (!presetName || presetName === "none") return null;

  const preset = SHADER_PRESETS[presetName];
  if (!preset) {
    throw new Error(
      `Unknown shader_background preset "${presetName}". Valid presets: ${SHADER_PRESET_NAMES.join(", ")}`,
    );
  }

  const brandColors = extractBrandColors(brand);
  const params = preset.buildParams(brand, overrides);
  const speed = finiteOr(overrides.speed, preset.defaultSpeed);
  const opacity = clamp(overrides.opacity, 0, 1, preset.defaultOpacity);
  const frameOffsetMs = Math.round(finiteOr(overrides.frameOffsetMs, 0));
  const fallback = overrides.fallback === "css" ? "css" : "canvas2d";

  return {
    preset: preset.id,
    shader: preset.shader,
    speed,
    opacity,
    frameOffsetMs,
    fallback,
    params,
    palette: {
      background: brandColors.bg,
      accent: brandColors.accent,
      secondary: brandColors.secondary,
      highlight: brandColors.highlight,
    },
  };
}

/**
 * Build a deterministic CSS gradient fallback string for the shader container,
 * ensuring immediate visual continuity before WebGL/Canvas paints or when fallback="css".
 */
export function buildShaderFallbackCss(config) {
  if (!config) return "";
  const bg = config.params?.colorBack || config.palette?.background || DEFAULT_PALETTE[0];
  const accent = config.params?.colorTint || config.params?.colors?.[1] || config.palette?.accent || DEFAULT_PALETTE[1];
  const secondary = config.params?.colors?.[2] || config.palette?.secondary || DEFAULT_PALETTE[3];

  if (config.preset === "liquid-metal") {
    return `linear-gradient(135deg, ${bg} 0%, ${accent}33 48%, ${bg} 100%)`;
  }
  if (config.preset === "dot-orbit") {
    return `radial-gradient(circle at 30% 35%, ${accent}30 0%, transparent 55%), radial-gradient(circle at 72% 68%, ${secondary}28 0%, transparent 55%), ${bg}`;
  }
  return `radial-gradient(circle at 26% 30%, ${accent}40 0%, transparent 58%), radial-gradient(circle at 76% 72%, ${secondary}33 0%, transparent 60%), ${bg}`;
}

function copyJsTree(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    const srcPath = join(srcDir, entry);
    const dstPath = join(dstDir, entry);
    const st = statSync(srcPath);
    if (st.isDirectory()) {
      copyJsTree(srcPath, dstPath);
    } else if (entry.endsWith(".js")) {
      copyFileSync(srcPath, dstPath);
    }
  }
}

function findLocalPaperShadersDist(pkgRoot) {
  if (pkgRoot) {
    const explicit = join(pkgRoot, "dist");
    if (existsSync(join(explicit, "index.js"))) return explicit;
    if (existsSync(join(pkgRoot, "index.js"))) return pkgRoot;
    return null;
  }

  const direct = join(REPO_ROOT, "node_modules", "@paper-design", "shaders", "dist");
  if (existsSync(join(direct, "index.js"))) return direct;

  try {
    const req = createRequire(import.meta.url);
    const entry = req.resolve("@paper-design/shaders");
    const distDir = dirname(entry);
    if (existsSync(join(distDir, "index.js"))) return distDir;
  } catch {
    // Package not installed locally; fall back to CDN URL.
  }
  return null;
}

/**
 * Stage `@paper-design/shaders` ESM runtime into `buildDir/engines/paper-shaders/`
 * when available locally so headless renders stay 100% offline-safe, or return the
 * pinned CDN ESM URL when running without local node_modules.
 */
export function stagePaperShadersModule(buildDir, { pkgRoot } = {}) {
  const localDist = findLocalPaperShadersDist(pkgRoot);
  if (localDist) {
    const dstDir = join(buildDir, "engines", "paper-shaders");
    copyJsTree(localDist, dstDir);
    return {
      moduleUrl: "./engines/paper-shaders/index.js",
      source: "local",
    };
  }
  return {
    moduleUrl: PAPER_SHADERS_CDN_URL,
    source: "cdn",
  };
}
