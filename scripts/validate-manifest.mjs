#!/usr/bin/env node
// Manifest audit: the machine gates a plan must pass BEFORE a human reviews it, and again
// after production. Exit 0 = every gate passes; exit 1 = at least one error.
//
// usage: node scripts/validate-manifest.mjs <manifest.json | project-dir>
//          [--require-approval]   also fail unless the approval hash matches
//          [--json]               machine-readable result on stdout
//
// Gates (each has a negative-control test in tests/):
//   ids          scene ids unique, graphics well-formed
//   hook         readable on-screen premise inside the first second
//   graphics     every narrated sentence has an explaining graphic, entering on a spoken word
//   variety      enough graphic kinds; never the same kind three times running
//   through-line one escalating device carried across the whole video
//   animations   named animations: known, complete, one lead per moment, readable once at rest
//   transitions  known, short, never on the first scene, nothing moving under them
//   pacing       no shot under the minimum outside a declared run; treatments never repeat
//   frames       the scenes' frames add up to the length of the film
//   hold         key content rests on screen 1.5 s or more after it settles
//   ease         counters roll from one number to another, never snap
//   stagger      repeated elements arrive one after the other, and all of them arrive
//   fonts        the brand font is loaded before frame 0
//   canvas       no declared box leaves the frame, in any output format
//   generated-text  text belongs in code, never in a generated image or clip
//   approval     (--require-approval) the plan is unchanged since a person approved it
//   budget       the estimate fits under the cap, and every paid adapter has a price
//   grid         (after snap-grid) every cut lands on a beat of the music bed
//   look         (after production) generated stills are on-palette, large enough, not duplicates
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  sentences,
  anchorIndex,
  anchorMs,
  sceneMs,
  cutFrames,
  tokens,
  isApproved,
  approvalHash,
  estimateCost,
} from "./lib/manifest-lib.mjs";
import { validateShaderBackground } from "../providers/compositor/paper-shaders.mjs";
import { isDialogueScene, validateDialogueManifest } from "./lib/dialogue.mjs";
import { checkAnimations, explainedTokens } from "./lib/animation-gates.mjs";
import { animationText, firstTextMs, isStage } from "./lib/animation-schedule.mjs";
import {
  isParallaxVisual,
  normalizeParallaxTitle,
  validateParallaxVisual,
} from "./lib/parallax.mjs";
import {
  TEXT_GRAPHIC_KINDS,
  VERTICAL_SAFE_ZONE,
  minReadingTimeMs,
  extractGraphicText,
  extractSceneCardText,
  isSceneEndCard,
  checkBoxInVerticalSafeZone,
  checkReadingTimeAndSafeZone,
} from "./lib/reading-safezone.mjs";
import { checkMotionGates } from "./lib/motion-gates.mjs";

export {
  TEXT_GRAPHIC_KINDS,
  VERTICAL_SAFE_ZONE,
  minReadingTimeMs,
  extractGraphicText,
  extractSceneCardText,
  isSceneEndCard,
  checkBoxInVerticalSafeZone,
  checkReadingTimeAndSafeZone,
};

export const GRAPHIC_KINDS = [
  "counter",
  "bar",
  "gauge",
  "tally",
  "stamp",
  "tag",
  "label",
  "terminal",
  "chat",
  "strike",
  "checklist",
  "timeline",
];

const TEXT_IN_BRIEF =
  /\b(text|caption|headline|title|label|logo|sign|word|words|number|numbers|chart|graph|diagram|ui|interface|screenshot|menu|subtitle)s?\b/i;

export const hamming = (a, b) => {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
};

// Shared with scripts/review-v2.mjs so a bad review block fails the same way in both.
export function reviewErrors(review) {
  const out = [];
  if (review == null) return out;
  if (typeof review !== "object" || Array.isArray(review)) {
    return ["review must be an object { backend, private }"];
  }
  if (review.backend != null && !["local", "v2"].includes(review.backend)) {
    out.push(`review.backend must be "local" or "v2", got ${JSON.stringify(review.backend)}`);
  }
  if (review.private != null && typeof review.private !== "boolean") {
    out.push("review.private must be true or false");
  }
  return out;
}

export function validate(manifest, { registry, requireApproval = false } = {}) {
  const errors = [];
  const warnings = [];
  const err = (gate, scene, message) => errors.push({ gate, scene, message });
  const warn = (gate, scene, message) =>
    warnings.push({ gate, scene, message });

  const scenes = manifest.scenes ?? [];
  for (const msg of validateShaderBackground(manifest.shader_background)) {
    err("shader_background", null, msg);
  }
  for (const msg of reviewErrors(manifest.review)) err("review", null, msg);
  const isMusic = manifest.mode === "music";
  const isDialogue = manifest.mode === "dialogue";
  const rules = {
    min_shot_ms: isMusic ? 400 : 1000,
    max_static_ms: 4000,
    min_graphic_kinds: 6,
    through_line: !isMusic && !isDialogue,
    graphic_per_sentence: !isMusic && !isDialogue,
    reading_time: true,
    safe_zone: true,
    ...(manifest.rules ?? {}),
  };

  // ── dialogue-mode & dialogue-scene spine ───────────────────────────────────────────
  const dlgAudit = validateDialogueManifest(manifest);
  errors.push(...dlgAudit.errors);
  warnings.push(...dlgAudit.warnings);

  // ── music-mode spine ───────────────────────────────────────────────────────────────
  if (isMusic) {
    if (!manifest.audio_master_path && !manifest.music) {
      err("music", null, "music mode requires audio_master_path (or music)");
    }
    const masterMs = manifest.audio_master_duration_ms;
    if (!Number.isFinite(masterMs) || masterMs <= 0) {
      err("music", null, "music mode requires measured audio_master_duration_ms > 0");
    }
    if (!scenes.length) {
      err("music", null, "music mode requires at least one scene/shot");
    } else {
      let cursor = 0;
      for (let i = 0; i < scenes.length; i++) {
        const s = scenes[i];
        if (s.in_ms == null || s.out_ms == null) {
          err("music", s.id, "music-mode shot requires integer in_ms and out_ms");
          continue;
        }
        if (s.out_ms <= s.in_ms) {
          err("music", s.id, `out_ms (${s.out_ms}) must be > in_ms (${s.in_ms})`);
        }
        if (i === 0 && s.in_ms !== 0) {
          err("music", s.id, `first shot must start at in_ms=0 (got ${s.in_ms})`);
        } else if (i > 0 && s.in_ms !== cursor) {
          err("music", s.id, `shot in_ms (${s.in_ms}) does not match prior out_ms (${cursor}); gaps/overlaps are forbidden`);
        }
        cursor = s.out_ms;
        if (s.tts_script && String(s.tts_script).trim()) {
          err("music", s.id, "music mode forbids synthetic tts_script narration");
        }
        const v = s.visual ?? {};
        if (v.source === "placeholder") {
          if (!s.tech_test_placeholder) {
            err("music", s.id, "placeholder visual requires tech_test_placeholder: true (internal QA only)");
          } else {
            warn("music", s.id, "uses tech_test_placeholder (internal QA only, never ship)");
          }
        } else if ((v.source === "image" || v.source === "clip") && !v.asset) {
          err("music", s.id, `missing visual.asset for ${v.source} shot (title-card substitution is forbidden in music mode)`);
        } else if (v.source === "code" && !s.tech_test_placeholder && !(isStage(s) && s.animations?.length)) {
          // a shot drawn on purpose with named animations is not a substitute for a missing picture
          err("music", s.id, "silent title-card substitution (visual.source='code') is forbidden in music mode unless marked tech_test_placeholder");
        }
      }
      if (Number.isFinite(masterMs) && cursor !== masterMs) {
        err("music", null, `shots end at ${cursor} ms but audio_master_duration_ms is ${masterMs} ms`);
      }
    }
  }

  // ── ids & parallax-2.5d ────────────────────────────────────────────────────────────
  const seen = new Set();
  for (const s of scenes) {
    if (seen.has(s.id)) err("ids", s.id, `duplicate scene id "${s.id}"`);
    seen.add(s.id);
    const pAudit = validateParallaxVisual(s);
    errors.push(...pAudit.errors);
    warnings.push(...pAudit.warnings);
    for (const g of s.graphics ?? []) {
      if (!GRAPHIC_KINDS.includes(g.kind))
        err(
          "ids",
          s.id,
          `unknown graphic kind "${g.kind}" (one of ${GRAPHIC_KINDS.join(", ")})`,
        );
      if (!g.anchor) err("ids", s.id, `graphic "${g.kind}" has no anchor word`);
    }
  }

  // ── named animations & transitions ─────────────────────────────────────────────────
  const moves = checkAnimations(manifest, { rules });
  errors.push(...moves.errors);
  warnings.push(...moves.warnings);

  // ── hook ───────────────────────────────────────────────────────────────────────────
  const first = scenes[0];
  if (!isMusic && !isDialogue) {
    if (!manifest.hook?.text) err("hook", null, "hook.text is missing");
    else if (tokens(manifest.hook.text).length > 12)
      err(
        "hook",
        null,
        `hook.text is ${tokens(manifest.hook.text).length} words; keep it to 12 so it reads in a second`,
      );
    if (first) {
      const v = first.visual ?? {};
      const p = v.props ?? {};
      const cardText =
        v.source === "code" && (p.headline || p.value || p.eyebrow || p.quote);
      const overlay = !!v.overlay;
      const pTitle = isParallaxVisual(v) ? normalizeParallaxTitle(first) : null;
      const parallaxTitle = Boolean(pTitle && (pTitle.revealAtS ?? 0) <= 1.0);
      const earlyGraphic = (first.graphics ?? []).some(
        (g) => anchorMs(first, g) <= 1000,
      );
      const earlyAnimation = moves.items
        .get(first.id)
        .some((a) => animationText(a.anim) && firstTextMs(a) <= 1000);
      if (!cardText && !overlay && !parallaxTitle && !earlyGraphic && !earlyAnimation)
        err(
          "hook",
          first.id,
          "nothing readable is on screen by 1.0 s: give the first scene explicit card copy (props.headline/value), an overlay, an animation with text, or a graphic anchored in its first second",
        );
    }
  }

  // ── graphics: one explaining graphic per narrated sentence, entering on a spoken word ──
  const kindSeq = [];
  for (const s of scenes) {
    const sents = sentences(s.tts_script);
    const covered = new Array(sents.length).fill(false);
    const v = s.visual ?? {};
    // a code card IS the graphic for the sentence it opens on
    if (v.source === "code" && !isStage(s) && sents.length) {
      covered[0] = true;
      kindSeq.push({ kind: `card:${v.component ?? "TitleCard"}`, scene: s.id });
    }
    const placed = [];
    for (const g of s.graphics ?? []) {
      if (!g.anchor) continue;
      const idx = anchorIndex(s.tts_script, g.anchor, g.occurrence ?? 1);
      if (idx < 0) {
        err(
          "graphics",
          s.id,
          `graphic "${g.kind}" is anchored on "${g.anchor}", which the narration never says`,
        );
        continue;
      }
      const si = sents.findIndex((x) => idx >= x.from && idx < x.to);
      if (si >= 0) covered[si] = true;
      placed.push({ kind: g.kind, idx });
    }
    const animated = moves.items.get(s.id) ?? [];
    for (const a of animated) {
      const said = explainedTokens(s, a);
      for (const idx of said) {
        const si = sents.findIndex((x) => idx >= x.from && idx < x.to);
        if (si >= 0) covered[si] = true;
      }
      placed.push({ kind: `anim:${a.anim.move}`, idx: said[0] ?? 0 });
    }
    placed
      .sort((a, b) => a.idx - b.idx)
      .forEach((g) => kindSeq.push({ kind: g.kind, scene: s.id }));
    if (rules.graphic_per_sentence && !s.stillness)
      sents.forEach((x, i) => {
        if (!covered[i])
          err(
            "graphics",
            s.id,
            `no graphic explains: "${x.text}" (add one anchored on a word in it, or set scene.stillness with the reason)`,
          );
      });

    for (const g of s.graphics ?? []) {
      if (rules.reading_time !== false && TEXT_GRAPHIC_KINDS.has(g.kind) && extractGraphicText(g)) {
        continue;
      }
      const left = sceneMs(s) - anchorMs(s, g);
      if (g.anchor && anchorIndex(s.tts_script, g.anchor, g.occurrence ?? 1) >= 0 && left < 1000)
        warn("pacing", s.id, `graphic "${g.kind}" enters on "${g.anchor}" with ${Math.round(left)} ms left in the scene; anchor it earlier or it will not be read`);
    }
    // longest stretch with nothing new arriving on screen
    const marks = [
      0,
      ...(s.graphics ?? []).map((g) => anchorMs(s, g)),
      // a finished first frame has no beats of its own
      ...animated.filter((a) => !a.poster).flatMap((a) => [a.at, a.at + a.settle, ...(a.cues ?? []).filter(Number.isFinite).map((c) => a.at + c)]).filter((t) => t < sceneMs(s)),
      sceneMs(s),
    ].sort((a, b) => a - b);
    const gap = Math.max(...marks.slice(1).map((t, i) => t - marks[i]));
    if (gap > rules.max_static_ms && !s.stillness && v.source !== "clip" && !isParallaxVisual(v) && !isDialogueScene(s))
      warn(
        "pacing",
        s.id,
        `${(gap / 1000).toFixed(1)} s with nothing new on screen (limit ${rules.max_static_ms / 1000} s)`,
      );
  }

  // ── variety ────────────────────────────────────────────────────────────────────────
  for (let i = 2; i < kindSeq.length; i++)
    if (
      kindSeq[i].kind === kindSeq[i - 1].kind &&
      kindSeq[i].kind === kindSeq[i - 2].kind
    )
      err(
        "variety",
        kindSeq[i].scene,
        `"${kindSeq[i].kind}" three times in a row; change the form`,
      );
  const distinct = new Set(kindSeq.map((k) => k.kind)).size;
  const need = Math.min(
    rules.min_graphic_kinds,
    Math.ceil(kindSeq.length * 0.6),
  );
  if (kindSeq.length >= 4 && distinct < need)
    err(
      "variety",
      null,
      `${distinct} graphic kinds across ${kindSeq.length} graphics; need at least ${need}`,
    );

  // ── through-line ───────────────────────────────────────────────────────────────────
  const tl = manifest.through_line;
  if (rules.through_line) {
    if (!tl)
      err(
        "through-line",
        null,
        "no through_line: name the one device every scene carries (a counter, a clock, a progress bar, a tag)",
      );
    else {
      const st = tl.states ?? [];
      if (st.length < 2)
        err(
          "through-line",
          null,
          "through_line needs at least two states; a device that never changes is decoration",
        );
      if (st.length && scenes.length && st[0].scene !== scenes[0].id)
        err(
          "through-line",
          null,
          `through_line must start in the first scene ("${scenes[0].id}")`,
        );
      let last = -1;
      st.forEach((x, i) => {
        const at = scenes.findIndex((s) => s.id === x.scene);
        if (at < 0)
          err(
            "through-line",
            x.scene,
            `through_line state points at unknown scene "${x.scene}"`,
          );
        else if (at <= last)
          err(
            "through-line",
            x.scene,
            "through_line states must follow scene order",
          );
        else last = at;
        if (i && String(x.value) === String(st[i - 1].value))
          err(
            "through-line",
            x.scene,
            `through_line repeats the value "${x.value}"; each state must move it on`,
          );
      });
    }
  }

  // ── pacing ─────────────────────────────────────────────────────────────────────────
  scenes.forEach((s, i) => {
    const ms = sceneMs(s);
    if (ms < rules.min_shot_ms && !s.run)
      err(
        "pacing",
        s.id,
        `shot is ${ms} ms; nothing under ${rules.min_shot_ms} ms outside a declared run (scene.run: true)`,
      );
    const prev = scenes[i - 1];
    const m = (x) =>
      x?.visual?.source === "image" ? (x.visual.shot?.motion ?? "push") : null;
    if (prev && m(s) && m(s) === m(prev))
      err(
        "pacing",
        s.id,
        `still treatment "${m(s)}" repeats from "${prev.id}"; never the same move twice in a row`,
      );
  });

  // ── reading-time & 9:16 safe-zone ──────────────────────────────────────────────────
  errors.push(
    ...checkReadingTimeAndSafeZone(manifest, { isMusic, isDialogue, rules }),
  );

  // ── frames, hold, ease, stagger, fonts, canvas ─────────────────────────────────────
  errors.push(...checkMotionGates(manifest, { rules }));

  // ── generated text ─────────────────────────────────────────────────────────────────
  for (const s of scenes) {
    const v = s.visual ?? {};
    if (
      (v.source === "image" || v.source === "clip") &&
      !v.asset &&
      TEXT_IN_BRIEF.test(v.visual_brief ?? "")
    )
      warn(
        "generated-text",
        s.id,
        "the brief asks a generator for text, numbers or interface; draw those in code (graphics / overlay) and keep the plate textless",
      );
  }
  if (
    (manifest.compositor ?? "remotion") !== "remotion" &&
    (manifest.compositor_style ?? "default") === "default" &&
    (tl || scenes.some((s) => s.graphics?.length))
  )
    warn(
      "graphics",
      null,
      "graphics and the through-line render in the remotion compositor (or hyperframes with compositor_style: 'motion') only",
    );

  // ── approval ───────────────────────────────────────────────────────────────────────
  if (manifest.approval && !isApproved(manifest))
    (requireApproval ? err : warn)(
      "approval",
      null,
      "the plan changed after it was approved; it needs approval again",
    );
  if (requireApproval && !manifest.approval)
    err(
      "approval",
      null,
      "not approved (run scripts/approve.mjs after the human review)",
    );

  // ── budget ─────────────────────────────────────────────────────────────────────────
  const cost = registry ? estimateCost(manifest, registry) : null;
  const b = manifest.budget;
  if (b && cost) {
    if (b.frozen && cost.calls.length)
      err("budget", null, "budget.frozen is set: no paid call may run");
    if (typeof b.cap_usd === "number") {
      if (cost.unpriced.length)
        err(
          "budget",
          null,
          `a cap is set but these paid adapters have no est_usd in providers.json: ${cost.unpriced.join(", ")}`,
        );
      // generated seconds run about twice the seconds that reach the cut
      const planned = cost.est_usd * 2;
      if (planned > b.cap_usd)
        err(
          "budget",
          null,
          `estimate $${planned.toFixed(2)} (list price x2 for retakes) is over the $${b.cap_usd} cap`,
        );
    }
  }

  // ── grid: cuts on beats ────────────────────────────────────────────────────────────
  const grid = manifest.grid;
  if (grid?.snapped && Array.isArray(grid.beats_ms) && grid.beats_ms.length) {
    const fps = manifest.fps ?? 30;
    const tol = Math.max(30, 500 / fps + 1);
    const cuts = cutFrames(manifest).slice(0, -1);
    for (const c of cuts) {
      const d = Math.min(...grid.beats_ms.map((t) => Math.abs(t - c.ms)));
      if (d > tol)
        err(
          "grid",
          c.id,
          `cut after "${c.id}" is ${d.toFixed(0)} ms off the nearest beat (tolerance ${tol.toFixed(0)} ms); re-run snap-grid`,
        );
    }
  }

  // ── look ───────────────────────────────────────────────────────────────────────────
  const minScore = manifest.brand?.palette_min_score ?? 60;
  const looks = scenes.filter((s) => s._look);
  for (const s of looks) {
    const l = s._look;
    if (typeof l.palette_score === "number" && l.palette_score < minScore)
      err(
        "look",
        s.id,
        `palette score ${l.palette_score} is under ${minScore}; remake it at the source, do not grade it`,
      );
    if (l.width && Math.min(l.width, l.height ?? l.width) < 800)
      err(
        "look",
        s.id,
        `plate is ${l.width}x${l.height}; check and build on 800 px or more`,
      );
  }
  for (let i = 0; i < looks.length; i++)
    for (let j = i + 1; j < looks.length; j++)
      if (
        looks[i]._look.ahash &&
        looks[j]._look.ahash &&
        hamming(looks[i]._look.ahash, looks[j]._look.ahash) <= 4
      )
        err(
          "look",
          looks[j].id,
          `plate is a near-duplicate of "${looks[i].id}"; one image per shot`,
        );

  // ── aspect ─────────────────────────────────────────────────────────────────────────
  // Warn when a scene's image provider cannot produce one of the manifest's formats, so the
  // crop is a decision on record instead of a surprise in the compositor. Only fires for
  // adapters that declare `native_aspects`; undeclared providers are left alone.
  const imgReg = registry?.capabilities?.image;
  if (imgReg) {
    for (const s of scenes) {
      const provider = s.provider_assignments?.image || imgReg.default;
      const adapter = imgReg.adapters?.[provider];
      const native = adapter?.native_aspects;
      if (!Array.isArray(native) || !native.length) continue;
      for (const fmt of manifest.format ?? []) {
        if (!native.includes(fmt))
          warn(
            "aspect",
            s.id,
            `${provider} cannot produce ${fmt} natively (it offers ${native.join(", ")}); this still will be cropped`,
          );
      }
    }
  }

  return {
    pass: errors.length === 0,
    errors,
    warnings,
    stats: {
      scenes: scenes.length,
      graphics: kindSeq.length,
      graphic_kinds: distinct,
      duration_s: +(scenes.reduce((a, s) => a + sceneMs(s), 0) / 1000).toFixed(
        2,
      ),
      est_usd: cost ? +cost.est_usd.toFixed(2) : null,
      paid_calls: cost ? cost.calls.length : null,
      approval_hash: approvalHash(manifest),
      approved: isApproved(manifest),
    },
  };
}

export function loadManifest(arg) {
  let p = resolve(arg || ".");
  if (existsSync(p) && statSync(p).isDirectory()) p = join(p, "manifest.json");
  return { path: p, manifest: JSON.parse(readFileSync(p, "utf8")) };
}

export function loadRegistry() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return JSON.parse(
    readFileSync(join(root, "providers/providers.json"), "utf8"),
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const { path, manifest } = loadManifest(
    args.find((a) => !a.startsWith("--")),
  );
  const res = validate(manifest, {
    registry: loadRegistry(),
    requireApproval: flags.has("--require-approval"),
  });
  if (flags.has("--json"))
    process.stdout.write(JSON.stringify(res, null, 2) + "\n");
  else {
    const line = (x) =>
      `  [${x.gate}]${x.scene ? ` ${x.scene}:` : ""} ${x.message}\n`;
    process.stdout.write(`${path}\n`);
    res.errors.forEach((e) => process.stdout.write(`ERROR${line(e)}`));
    res.warnings.forEach((w) => process.stdout.write(`warn ${line(w)}`));
    const s = res.stats;
    process.stdout.write(
      `${res.pass ? "PASS" : "FAIL"}: ${res.errors.length} errors, ${res.warnings.length} warnings · ${s.scenes} scenes, ${s.graphics} graphics in ${s.graphic_kinds} kinds, ${s.duration_s} s` +
        (s.paid_calls
          ? ` · ${s.paid_calls} paid calls, about $${s.est_usd} at list`
          : "") +
        ` · ${s.approved ? "approved" : "not approved"}\n`,
    );
  }
  process.exit(res.pass ? 0 : 1);
}
