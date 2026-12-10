// Deterministic procedural shader background runtime for HyperFrames compositions.
// Bridges @paper-design/shaders WebGL2 ShaderMount (speed=0, seek-driven setFrame)
// with a deterministic Canvas 2D fallback so frame-by-frame capture never stalls or fails.

const DEFAULT_SIZING = {
  fit: "cover",
  scale: 1,
  rotation: 0,
  offsetX: 0,
  offsetY: 0,
  originX: 0.5,
  originY: 0.5,
  worldWidth: 0,
  worldHeight: 0,
};

/**
 * Compute deterministic shader frame time in milliseconds from a timeline timestamp in seconds.
 */
export function computeFrameMs(timeSeconds, config = {}) {
  const t = Number(timeSeconds);
  const safeT = Number.isFinite(t) ? t : 0;
  const speed = Number.isFinite(Number(config.speed)) ? Number(config.speed) : 0.4;
  const offset = Number.isFinite(Number(config.frameOffsetMs)) ? Number(config.frameOffsetMs) : 0;
  return Math.round(safeT * 1000 * speed + offset);
}

/**
 * Map a normalized shader config into fragment shader source, uniforms, and mipmap list
 * for a loaded `@paper-design/shaders` ESM module.
 */
export function buildShaderSpec(paperMod, config) {
  if (!paperMod || !config) {
    throw new Error("VFPaperShader: shader module and config are required");
  }
  const p = { ...DEFAULT_SIZING, ...(config.params || {}) };
  const toColor = (hex) => paperMod.getShaderColorFromString(hex);
  const fitMap = paperMod.ShaderFitOptions || { none: 0, contain: 1, cover: 2 };
  const sizingUniforms = {
    u_fit: fitMap[p.fit] ?? fitMap.cover ?? 2,
    u_scale: p.scale ?? 1,
    u_rotation: p.rotation ?? 0,
    u_offsetX: p.offsetX ?? 0,
    u_offsetY: p.offsetY ?? 0,
    u_originX: p.originX ?? 0.5,
    u_originY: p.originY ?? 0.5,
    u_worldWidth: p.worldWidth ?? 0,
    u_worldHeight: p.worldHeight ?? 0,
  };

  if (config.preset === "liquid-metal") {
    const shapes = paperMod.LiquidMetalShapes || { none: 0, circle: 1, daisy: 2, diamond: 3, metaballs: 4 };
    return {
      fragmentShader: paperMod.liquidMetalFragmentShader,
      mipmaps: ["u_image"],
      uniforms: {
        ...sizingUniforms,
        u_colorBack: toColor(p.colorBack || "#090d16"),
        u_colorTint: toColor(p.colorTint || "#8b5cf6"),
        u_image: paperMod.emptyPixel,
        u_contour: p.contour ?? 0.4,
        u_distortion: p.distortion ?? 0.14,
        u_softness: p.softness ?? 0.22,
        u_repetition: p.repetition ?? 2.2,
        u_shiftRed: p.shiftRed ?? 0.25,
        u_shiftBlue: p.shiftBlue ?? 0.3,
        u_angle: p.angle ?? 70,
        u_isImage: false,
        u_shape: shapes[p.shape] ?? 0,
      },
    };
  }

  if (config.preset === "dot-orbit") {
    const colors = Array.isArray(p.colors) && p.colors.length ? p.colors : ["#8b5cf6", "#10b981", "#f59e0b"];
    return {
      fragmentShader: paperMod.dotOrbitFragmentShader,
      mipmaps: [],
      uniforms: {
        ...sizingUniforms,
        u_colorBack: toColor(p.colorBack || "#090d16"),
        u_colors: colors.map(toColor),
        u_colorsCount: colors.length,
        u_size: p.size ?? 0.38,
        u_sizeRange: p.sizeRange ?? 0.25,
        u_spreading: p.spreading ?? 0.85,
        u_stepsPerColor: p.stepsPerColor ?? 2,
        u_noiseTexture: typeof paperMod.getShaderNoiseTexture === "function" ? paperMod.getShaderNoiseTexture() : undefined,
      },
    };
  }

  if (config.preset === "grain-gradient") {
    const colors = Array.isArray(p.colors) && p.colors.length ? p.colors : ["#8b5cf6", "#10b981", "#f59e0b"];
    const shapes = paperMod.GrainGradientShapes || { wave: 1, dots: 2, truchet: 3, corners: 4, ripple: 5, blob: 6, sphere: 7 };
    return {
      fragmentShader: paperMod.grainGradientFragmentShader,
      mipmaps: [],
      uniforms: {
        ...sizingUniforms,
        u_colorBack: toColor(p.colorBack || "#090d16"),
        u_colors: colors.map(toColor),
        u_colorsCount: colors.length,
        u_softness: p.softness ?? 0.55,
        u_intensity: p.intensity ?? 0.45,
        u_noise: p.noise ?? 0.22,
        u_shape: shapes[p.shape] ?? shapes.corners ?? 4,
        u_noiseTexture: typeof paperMod.getShaderNoiseTexture === "function" ? paperMod.getShaderNoiseTexture() : undefined,
      },
    };
  }

  // Default: mesh-gradient
  const colors = Array.isArray(p.colors) && p.colors.length ? p.colors : ["#090d16", "#8b5cf6", "#10b981", "#f59e0b"];
  return {
    fragmentShader: paperMod.meshGradientFragmentShader,
    mipmaps: [],
    uniforms: {
      ...sizingUniforms,
      u_colors: colors.map(toColor),
      u_colorsCount: colors.length,
      u_distortion: p.distortion ?? 0.65,
      u_swirl: p.swirl ?? 0.32,
      u_grainMixer: p.grainMixer ?? 0.08,
      u_grainOverlay: p.grainOverlay ?? 0.06,
    },
  };
}

function parseHexToRgb(hex) {
  const raw = String(hex || "").trim().replace(/^#/, "");
  if (raw.length === 3) {
    return [
      parseInt(raw[0] + raw[0], 16) || 9,
      parseInt(raw[1] + raw[1], 16) || 13,
      parseInt(raw[2] + raw[2], 16) || 22,
    ];
  }
  if (raw.length >= 6) {
    return [
      parseInt(raw.slice(0, 2), 16) || 0,
      parseInt(raw.slice(2, 4), 16) || 0,
      parseInt(raw.slice(4, 6), 16) || 0,
    ];
  }
  return [139, 92, 246];
}

function rgba(hex, alpha) {
  const [r, g, b] = parseHexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

/**
 * Deterministic Canvas 2D fallback renderer keyed strictly on timestamp `t` (seconds).
 * Produces visually distinct, smoothly animated surfaces matching each preset without WebGL.
 */
export function renderFallbackFrame(ctx, width, height, timeSeconds, config = {}) {
  if (!ctx) return;
  const t = (Number.isFinite(Number(timeSeconds)) ? Number(timeSeconds) : 0) * (Number(config.speed) || 0.4);
  const p = config.params || {};
  const bg = p.colorBack || config.palette?.background || "#090d16";
  const accent = p.colorTint || p.colors?.[1] || config.palette?.accent || "#8b5cf6";
  const secondary = p.colors?.[2] || config.palette?.secondary || "#10b981";
  const highlight = p.colors?.[3] || config.palette?.highlight || "#f59e0b";

  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  if (config.preset === "liquid-metal") {
    const bands = Math.max(4, Math.round((p.repetition || 2.2) * 3));
    const angleRad = ((p.angle ?? 70) * Math.PI) / 180;
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angleRad * 0.25);
    const span = Math.hypot(width, height);
    for (let i = 0; i < bands; i++) {
      const phase = t * 1.4 + i * 1.15;
      const offset = ((i / bands) - 0.5) * span + Math.sin(phase) * (span * 0.06);
      const grad = ctx.createLinearGradient(offset - 140, -span / 2, offset + 140, span / 2);
      grad.addColorStop(0, rgba(bg, 0));
      grad.addColorStop(0.42, rgba(accent, 0.24));
      grad.addColorStop(0.5, rgba("#f8fafc", 0.32));
      grad.addColorStop(0.58, rgba(accent, 0.2));
      grad.addColorStop(1, rgba(bg, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(offset - 180, -span / 2, 360, span);
    }
    ctx.restore();
    return;
  }

  if (config.preset === "dot-orbit") {
    const colors = Array.isArray(p.colors) && p.colors.length ? p.colors : [accent, secondary, highlight];
    const cell = Math.max(44, Math.round(88 / Math.max(0.25, p.scale || 0.75)));
    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;
    const orbit = cell * 0.24 * (p.spreading ?? 0.85);
    const baseRadius = Math.max(3, cell * 0.14 * (p.size ?? 0.38));

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const seed = r * 31 + c * 17;
        const phase = t * 1.8 + seed * 0.37;
        const cx = c * cell + Math.cos(phase) * orbit;
        const cy = r * cell + Math.sin(phase * 1.13) * orbit;
        const rad = baseRadius * (0.75 + 0.25 * Math.sin(seed + t));
        ctx.fillStyle = rgba(colors[(r + c) % colors.length], 0.55);
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    return;
  }

  // mesh-gradient & grain-gradient
  const palette = Array.isArray(p.colors) && p.colors.length >= 2 ? p.colors : [bg, accent, secondary, highlight];
  const orbs = [
    { x: 0.24 + 0.16 * Math.sin(t * 0.85), y: 0.32 + 0.14 * Math.cos(t * 0.72), r: 0.56, color: palette[1] || accent, a: 0.42 },
    { x: 0.76 + 0.14 * Math.cos(t * 0.63 + 1.2), y: 0.66 + 0.15 * Math.sin(t * 0.81 + 0.8), r: 0.62, color: palette[2] || secondary, a: 0.36 },
    { x: 0.52 + 0.18 * Math.sin(t * 0.51 + 2.4), y: 0.22 + 0.16 * Math.cos(t * 0.67 + 1.9), r: 0.5, color: palette[3] || highlight, a: 0.28 },
  ];
  for (const orb of orbs) {
    const cx = orb.x * width;
    const cy = orb.y * height;
    const rad = Math.max(width, height) * orb.r;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    grad.addColorStop(0, rgba(orb.color, orb.a));
    grad.addColorStop(0.55, rgba(orb.color, orb.a * 0.35));
    grad.addColorStop(1, rgba(bg, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();
}

/**
 * Mount a seek-safe procedural shader surface into a DOM container.
 * Attempts WebGL2 via `@paper-design/shaders` ShaderMount (speed=0, driven by setFrame)
 * and falls back cleanly to the deterministic Canvas 2D renderer if WebGL or module load fails.
 */
export function mountPaperShader(containerOrSel, config, options = {}) {
  const container =
    typeof containerOrSel === "string"
      ? globalThis.document?.querySelector(containerOrSel)
      : containerOrSel;

  if (!container || !config) {
    return {
      mode: "noop",
      ready: Promise.resolve("noop"),
      setTime() {},
      dispose() {},
    };
  }

  const width = Number(options.width) || container.clientWidth || 1920;
  const height = Number(options.height) || container.clientHeight || 1080;
  const rawModuleUrl = options.moduleUrl || "./engines/paper-shaders/index.js";
  const resolvedModuleUrl = (() => {
    if (/^(https?:|data:|blob:|file:)/.test(rawModuleUrl)) return rawModuleUrl;
    const base = globalThis.document?.baseURI || globalThis.location?.href;
    if (base) {
      try {
        return new URL(rawModuleUrl, base).href;
      } catch {
        // fall through
      }
    }
    return rawModuleUrl;
  })();
  const loader = options.loadModule || ((url) => import(url));

  let disposed = false;
  let mode = config.fallback === "css" ? "css" : "canvas2d";
  let lastTimeS = 0;
  let webglMount = null;
  let webglHost = null;
  let fallbackCanvas = null;
  let fallbackCtx = null;

  if (config.fallback !== "css" && typeof globalThis.document?.createElement === "function") {
    fallbackCanvas = globalThis.document.createElement("canvas");
    fallbackCanvas.className = "vf-shader-fallback";
    fallbackCanvas.width = width;
    fallbackCanvas.height = height;
    fallbackCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;";
    container.appendChild(fallbackCanvas);
    try {
      fallbackCtx = fallbackCanvas.getContext("2d");
      if (fallbackCtx) {
        renderFallbackFrame(fallbackCtx, width, height, 0, config);
      }
    } catch {
      fallbackCtx = null;
    }
  }
  if (container.dataset) {
    container.dataset.shaderMode = mode;
  }

  function setTime(seconds) {
    if (disposed) return;
    lastTimeS = Number.isFinite(Number(seconds)) ? Number(seconds) : 0;
    if (webglMount) {
      webglMount.setFrame(computeFrameMs(lastTimeS, config));
    } else if (fallbackCtx) {
      renderFallbackFrame(fallbackCtx, width, height, lastTimeS, config);
    }
  }

  const ready = (async () => {
    try {
      const paperMod = await loader(resolvedModuleUrl);
      if (disposed) return "disposed";
      if (!paperMod || typeof paperMod.ShaderMount !== "function") {
        throw new Error("ShaderMount export missing");
      }
      const spec = buildShaderSpec(paperMod, config);
      webglHost = globalThis.document.createElement("div");
      webglHost.className = "vf-shader-webgl";
      webglHost.style.cssText = "position:absolute;inset:0;width:100%;height:100%;";
      container.appendChild(webglHost);

      const initialFrame = computeFrameMs(lastTimeS, config);
      webglMount = new paperMod.ShaderMount(
        webglHost,
        spec.fragmentShader,
        spec.uniforms,
        { preserveDrawingBuffer: true, alpha: true, antialias: true },
        0,
        initialFrame,
        1,
        Math.max(width * height * 2, 1920 * 1080),
        spec.mipmaps,
      );
      webglMount.setFrame(initialFrame);
      mode = "webgl";
      if (container.dataset) container.dataset.shaderMode = "webgl";
      if (fallbackCanvas && fallbackCanvas.parentNode) {
        fallbackCanvas.parentNode.removeChild(fallbackCanvas);
        fallbackCanvas = null;
        fallbackCtx = null;
      }
      return "webgl";
    } catch {
      if (webglHost && webglHost.parentNode) {
        webglHost.parentNode.removeChild(webglHost);
      }
      webglHost = null;
      webglMount = null;
      mode = fallbackCtx ? "canvas2d" : "css";
      if (container.dataset) container.dataset.shaderMode = mode;
      if (fallbackCtx) {
        renderFallbackFrame(fallbackCtx, width, height, lastTimeS, config);
      }
      return mode;
    }
  })();

  function dispose() {
    disposed = true;
    if (webglMount && typeof webglMount.dispose === "function") {
      try {
        webglMount.dispose();
      } catch {
        // ignore dispose errors
      }
    }
    webglMount = null;
    if (webglHost && webglHost.parentNode) webglHost.parentNode.removeChild(webglHost);
    if (fallbackCanvas && fallbackCanvas.parentNode) fallbackCanvas.parentNode.removeChild(fallbackCanvas);
    webglHost = null;
    fallbackCanvas = null;
    fallbackCtx = null;
  }

  return {
    get mode() {
      return mode;
    },
    ready,
    setTime,
    dispose,
  };
}

if (typeof globalThis !== "undefined") {
  globalThis.VFPaperShader = {
    mount: mountPaperShader,
    computeFrameMs,
    buildShaderSpec,
    renderFallbackFrame,
  };
}
