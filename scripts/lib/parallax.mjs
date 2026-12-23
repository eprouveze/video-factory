// 2.5D NB3 Unstack Parallax visual mode helpers.
// Shared across manifest validation, producer unstacking, HyperFrames, and Remotion.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, relative } from "node:path";
import { spawnSync } from "node:child_process";

export const PARALLAX_SOURCE = "parallax-2.5d";
export const NB3_UNSTACK_EST_USD = 0.07; // 1 NB3 2K unstack call (~$0.07; 2-pass <= $0.14/video)

export function isParallaxVisual(visual) {
  if (!visual || typeof visual !== "object") return false;
  return visual.source === PARALLAX_SOURCE || visual.mode === PARALLAX_SOURCE;
}

function defaultPlaneCurve(role, depth, pushStrength = 1) {
  const s = Number.isFinite(pushStrength) ? Math.max(0.2, Math.min(2.5, pushStrength)) : 1;
  const d = Number.isFinite(depth)
    ? Math.max(0, Math.min(1, depth))
    : role === "bg"
      ? 0
      : role === "mid"
        ? 0.5
        : 1;
  // Back-to-front differential Z-push + subtle opposing horizontal drift
  const scaleFrom = +(1.04 - d * 0.04).toFixed(4);
  const scaleTo = +(scaleFrom + (0.08 + d * 0.12) * s).toFixed(4);
  const xFrom = +((-0.8 + d * 2.4) * s).toFixed(3);
  const xTo = +((0.8 - d * 2.4) * s).toFixed(3);
  const yFrom = +((0.4 + d * 0.8) * s).toFixed(3);
  const yTo = +((-0.4 - d * 0.8) * s).toFixed(3);
  return { depth: d, scaleFrom, scaleTo, xFrom, xTo, yFrom, yTo };
}

export function normalizeParallaxPlanes(visual) {
  if (!visual || typeof visual !== "object") return [];
  const cfg = visual.parallax && typeof visual.parallax === "object" ? visual.parallax : {};
  const pushStrength = Number.isFinite(cfg.push_strength) ? cfg.push_strength : 1;

  let raw = [];
  if (Array.isArray(cfg.planes) && cfg.planes.length) {
    raw = cfg.planes;
  } else if (cfg.bg && cfg.fg) {
    raw.push({ role: "bg", path: cfg.bg, depth: 0 });
    if (cfg.mid) raw.push({ role: "mid", path: cfg.mid, depth: 0.5 });
    raw.push({ role: "fg", path: cfg.fg, depth: 1 });
  } else if (Array.isArray(visual._parallax_planes) && visual._parallax_planes.length) {
    raw = visual._parallax_planes;
  }

  const normalized = raw
    .filter((p) => p && typeof p.path === "string" && p.path.trim())
    .slice(0, 3)
    .map((p, idx, arr) => {
      const inferredRole =
        p.role ||
        (idx === 0 ? "bg" : idx === arr.length - 1 ? "fg" : "mid");
      const inferredDepth =
        typeof p.depth === "number" && Number.isFinite(p.depth)
          ? p.depth
          : inferredRole === "bg"
            ? 0
            : inferredRole === "fg"
              ? 1
              : 0.5;
      const curve = defaultPlaneCurve(inferredRole, inferredDepth, pushStrength);
      return {
        role: inferredRole,
        path: p.path.trim(),
        depth: curve.depth,
        scaleFrom: Number.isFinite(p.scale_from) ? p.scale_from : curve.scaleFrom,
        scaleTo: Number.isFinite(p.scale_to) ? p.scale_to : curve.scaleTo,
        xFrom: Number.isFinite(p.x_from) ? p.x_from : curve.xFrom,
        xTo: Number.isFinite(p.x_to) ? p.x_to : curve.xTo,
        yFrom: Number.isFinite(p.y_from) ? p.y_from : curve.yFrom,
        yTo: Number.isFinite(p.y_to) ? p.y_to : curve.yTo,
      };
    })
    .sort((a, b) => a.depth - b.depth);

  // Assign deterministic z-index layers so title sits at zIndex 2 (between bg=1 and mid=3/fg=4)
  return normalized.map((p, idx) => ({
    ...p,
    zIndex: idx === 0 ? 1 : normalized.length === 3 && idx === 1 ? 3 : 4,
  }));
}

export function normalizeParallaxTitle(scene) {
  const v = scene?.visual ?? {};
  const cfg = v.parallax && typeof v.parallax === "object" ? v.parallax : {};
  const overlayObj =
    v.overlay && typeof v.overlay === "object"
      ? v.overlay
      : typeof v.overlay === "string"
        ? { text: v.overlay }
        : {};
  const headline =
    cfg.headline ||
    cfg.title ||
    overlayObj.text ||
    v.props?.headline ||
    v.title ||
    "";
  const eyebrow = cfg.eyebrow || overlayObj.eyebrow || v.props?.eyebrow || "";
  const subtitle = cfg.subtitle || v.subtitle || v.props?.subtext || "";
  const position = cfg.title_position || "between"; // "between" (z=2) | "front" (z=5)
  const align = ["upper", "center", "lower"].includes(cfg.title_align) ? cfg.title_align : "center";
  const revealAtS = Number.isFinite(cfg.title_reveal_at_s) ? cfg.title_reveal_at_s : 0;
  if (!headline && !eyebrow && !subtitle) return null;
  return {
    eyebrow: String(eyebrow).trim(),
    headline: String(headline).trim(),
    subtitle: String(subtitle).trim(),
    position,
    align,
    zIndex: position === "front" ? 5 : 2,
    revealAtS,
  };
}

export function validateParallaxVisual(scene) {
  const errors = [];
  const warnings = [];
  const v = scene?.visual;
  if (!isParallaxVisual(v)) return { errors, warnings };

  const cfg = v.parallax && typeof v.parallax === "object" ? v.parallax : {};
  const planes = normalizeParallaxPlanes(v);

  if (Array.isArray(cfg.planes)) {
    if (cfg.planes.length < 2 || cfg.planes.length > 3) {
      errors.push({
        gate: "parallax",
        scene: scene.id,
        message: `visual.parallax.planes must contain 2 or 3 planes (got ${cfg.planes.length})`,
      });
    }
    for (let i = 0; i < cfg.planes.length; i++) {
      const p = cfg.planes[i];
      if (!p || typeof p.path !== "string" || !p.path.trim()) {
        errors.push({
          gate: "parallax",
          scene: scene.id,
          message: `visual.parallax.planes[${i}] requires a non-empty path`,
        });
      }
      if (p?.depth !== undefined && (typeof p.depth !== "number" || !Number.isFinite(p.depth) || p.depth < 0 || p.depth > 1)) {
        errors.push({
          gate: "parallax",
          scene: scene.id,
          message: `visual.parallax.planes[${i}].depth must be a number in [0, 1]`,
        });
      }
    }
  } else if (cfg.bg || cfg.fg || cfg.mid) {
    if (!cfg.bg || !cfg.fg) {
      errors.push({
        gate: "parallax",
        scene: scene.id,
        message: "visual.parallax shorthand requires both bg and fg paths (mid alone is invalid)",
      });
    }
  } else if (!v.asset && planes.length < 2) {
    errors.push({
      gate: "parallax",
      scene: scene.id,
      message: "parallax-2.5d scene requires visual.asset (still to unstack) or 2-3 visual.parallax.planes",
    });
  }

  if (cfg.size && !["1K", "2K", "4K"].includes(cfg.size)) {
    errors.push({
      gate: "parallax",
      scene: scene.id,
      message: `visual.parallax.size must be 1K, 2K, or 4K (got ${JSON.stringify(cfg.size)})`,
    });
  }

  if (cfg.push_strength !== undefined && (typeof cfg.push_strength !== "number" || !Number.isFinite(cfg.push_strength) || cfg.push_strength <= 0)) {
    errors.push({
      gate: "parallax",
      scene: scene.id,
      message: "visual.parallax.push_strength must be a positive number",
    });
  }

  if (cfg.two_pass && cfg.mid_desc) {
    warnings.push({
      gate: "parallax",
      scene: scene.id,
      message: `two_pass + mid_desc uses 4 NB3 calls (~$${(4 * NB3_UNSTACK_EST_USD).toFixed(2)}), exceeding the $0.14/video target`,
    });
  }

  return { errors, warnings };
}

export function parallaxInputFingerprint(scene, projDir) {
  const v = scene?.visual ?? {};
  const cfg = v.parallax && typeof v.parallax === "object" ? v.parallax : {};
  const h = createHash("sha256");
  h.update(
    JSON.stringify({
      asset: v.asset || "",
      size: cfg.size || "2K",
      fg_desc: cfg.fg_desc || "",
      bg_desc: cfg.bg_desc || "",
      mid_desc: cfg.mid_desc || "",
      two_pass: Boolean(cfg.two_pass),
    }),
  );
  if (v.asset && projDir) {
    const abs = resolve(projDir, v.asset);
    if (existsSync(abs)) h.update(readFileSync(abs));
  }
  return h.digest("hex");
}

export function resolveNb3Script() {
  const candidates = [
    process.env.NB3_SCRIPT,
    join(homedir(), ".claude", "skills", "image", "nb3.py"),
    join(homedir(), ".gemini", "config", "skills", "image", "nb3.py"),
  ].filter(Boolean);
  for (const c of candidates) {
    const abs = resolve(c);
    if (existsSync(abs)) return abs;
  }
  return null;
}

function parseNb3Json(stdout) {
  const raw = String(stdout || "").trim();
  if (!raw) return null;
  const idx = raw.indexOf("{");
  if (idx < 0) return null;
  try {
    return JSON.parse(raw.slice(idx));
  } catch {
    return null;
  }
}

export function unstackStillToPlanes({
  imagePath,
  outDir,
  projDir,
  size = "2K",
  fgDesc,
  bgDesc,
  midDesc,
  twoPass = false,
  nb3Script,
  spawnFn = spawnSync,
} = {}) {
  const script = nb3Script || resolveNb3Script();
  if (!script) {
    return {
      ok: false,
      fallback: true,
      reason: "nb3.py not found (set NB3_SCRIPT or install ~/.claude/skills/image/nb3.py)",
      planes: [],
      calls: 0,
      est_usd: 0,
    };
  }
  const absImg = resolve(imagePath);
  if (!existsSync(absImg)) {
    return {
      ok: false,
      fallback: true,
      reason: `source still not found: ${absImg}`,
      planes: [],
      calls: 0,
      est_usd: 0,
    };
  }
  const absOut = resolve(outDir);
  mkdirSync(absOut, { recursive: true });

  const runPass = (srcImg, passDir, fDesc, bDesc) => {
    const args = [script, "unstack", srcImg, "--out-dir", passDir, "--size", size];
    if (fDesc) args.push("--fg-desc", fDesc);
    if (bDesc) args.push("--bg-desc", bDesc);
    if (twoPass) args.push("--two-pass");
    const res = spawnFn("python3", args, { encoding: "utf8" });
    const report = parseNb3Json(res.stdout);
    const passed = res.status === 0 && Boolean(report?.gate?.passed);
    return { status: res.status, report, passed, stderr: (res.stderr || "").trim() };
  };

  const pass1 = runPass(absImg, absOut, fgDesc, bgDesc);
  const callsPass1 = twoPass ? 2 : 1;
  if (!pass1.passed) {
    return {
      ok: false,
      fallback: true,
      reason: pass1.report?.gate
        ? `nb3 unstack gate failed (has_alpha=${pass1.report.gate.has_alpha}, pixel_aligned=${pass1.report.gate.pixel_aligned})`
        : `nb3 unstack failed (exit ${pass1.status}): ${pass1.stderr || "no report"}`,
      report: pass1.report,
      planes: [],
      calls: callsPass1,
      est_usd: +(callsPass1 * NB3_UNSTACK_EST_USD).toFixed(4),
    };
  }

  const toRel = (p) => (projDir ? relative(resolve(projDir), resolve(p)) : resolve(p));
  let bgPath = pass1.report.bg.path;
  const fgPath = pass1.report.fg.path;
  let midPath = null;
  let totalCalls = callsPass1;

  if (midDesc && bgPath && existsSync(bgPath)) {
    const midDir = join(absOut, "mid-pass");
    mkdirSync(midDir, { recursive: true });
    const pass2 = runPass(bgPath, midDir, midDesc, bgDesc || "the far background scene");
    totalCalls += twoPass ? 2 : 1;
    if (pass2.passed) {
      midPath = pass2.report.fg.path;
      bgPath = pass2.report.bg.path;
    }
  }

  const planes = [{ role: "bg", path: toRel(bgPath), depth: 0 }];
  if (midPath) planes.push({ role: "mid", path: toRel(midPath), depth: 0.5 });
  planes.push({ role: "fg", path: toRel(fgPath), depth: 1 });

  return {
    ok: true,
    fallback: false,
    planes,
    report: pass1.report,
    calls: totalCalls,
    est_usd: +(totalCalls * NB3_UNSTACK_EST_USD).toFixed(4),
  };
}
