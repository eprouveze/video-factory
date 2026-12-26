#!/usr/bin/env node
// Reference producer — what /video-factory:video does, scripted.
// For each scene: TTS-first (audio + word timings), write the MEASURED duration back into the
// manifest (so the compositor times to real audio), enforce the WPM quality gate.
// usage: node scripts/produce.mjs <project-dir>   (expects <project-dir>/manifest.json)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { estimateCost, imageRefs, isApproved } from "./lib/manifest-lib.mjs";
import { validate } from "./validate-manifest.mjs";
import { checkMotionGates } from "./lib/motion-gates.mjs";
import { makeSpend, SpendRefused } from "./lib/spend.mjs";
import { lookOf } from "./palette-score.mjs";
import { beatMap } from "./beat-map.mjs";
import { snapToGrid } from "./snap-grid.mjs";
import { fitLength } from "./lib/fit-length.mjs";
import { buildClipPrompt } from "./lib/camera-moves.mjs";
import { runAdapter, resolveTtsFallbackChain } from "./lib/run-adapter.mjs";
import {
  isDialogueScene,
  produceDialogueScene,
  estimateTurnMs,
  alignTurnDisplayWords,
} from "./lib/dialogue.mjs";
import { resolveContinuityRef, recordClipLastFrame } from "./lib/continuity.mjs";
import { buildProducerClipRequest, shouldGenerateRefLock } from "./lib/clip-request.mjs";
import { producedAsset } from "./lib/asset-path.mjs";
import {
  isParallaxVisual,
  normalizeParallaxPlanes,
  parallaxInputFingerprint,
  unstackStillToPlanes,
  NB3_UNSTACK_EST_USD,
  resolveNb3Script,
} from "./lib/parallax.mjs";

function synthesizeWordTimings(text, duration_ms) {
  const words = (text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length || !duration_ms) return [];
  const weights = words.map(w => {
    let weight = Math.max(1, w.length);
    if (/[,;]/.test(w)) weight += 2;
    if (/[.!?]/.test(w)) weight += 4;
    return weight;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const padStart = Math.min(150, Math.floor(duration_ms * 0.05));
  const availableDur = Math.max(100, duration_ms - padStart * 2);
  let currentMs = padStart;
  return words.map((word, i) => {
    const wordDur = Math.max(120, Math.round((weights[i] / totalWeight) * availableDur));
    const start_ms = currentMs;
    const end_ms = Math.min(duration_ms - 20, start_ms + wordDur);
    currentMs = end_ms + 30;
    return { word, start_ms, end_ms };
  });
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projDir = resolve(process.argv[2] || ".");
const manifestPath = join(projDir, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const tone = manifest.brand?.tone || "";

mkdirSync(join(projDir, "audio"), { recursive: true });

const reg = JSON.parse(
  readFileSync(join(ROOT, "providers/providers.json"), "utf8"),
);
const adapterPath = (cap, name) =>
  join(ROOT, reg.capabilities[cap].adapters[name].path);

// ── gates before any spend ─────────────────────────────────────────────────────────────
// The plan must pass its audit, and if it will make a paid call it must carry an approval
// that still matches its content. Both are checked here, in the runner.
const audit = validate(manifest, { registry: reg });
for (const w of audit.warnings)
  process.stderr.write(`  warn [${w.gate}] ${w.scene ?? ""} ${w.message}\n`);
if (!audit.pass) {
  for (const e of audit.errors)
    process.stderr.write(`  ERROR [${e.gate}] ${e.scene ?? ""} ${e.message}\n`);
  process.stderr.write("produce: the plan fails its audit (scripts/validate-manifest.mjs); nothing was run\n");
  process.exit(1);
}
const planned = estimateCost(manifest, reg);
if (planned.calls.length && !isApproved(manifest)) {
  process.stderr.write(
    `produce: ${planned.calls.length} paid call(s) planned and the plan is ${manifest.approval ? "changed since it was approved" : "not approved"}.\n` +
      `  Show the storyboard to a person, then: node scripts/approve.mjs ${projDir} --by "<name>"\n`,
  );
  process.exit(3);
}
const spend = makeSpend({ projDir, manifest, registry: reg });
process.on("uncaughtException", (e) => {
  if (e instanceof SpendRefused) {
    save(); // keep what was produced so the run resumes
    process.stderr.write(`produce: stopped before spending: ${e.message}\n`);
    process.exit(4);
  }
  try {
    save(); // keep what was produced so a resumed run does not pay for it twice
  } catch {}
  process.stderr.write(String(e?.stack || e) + "\n");
  process.exit(1);
});
const styleSuffix = manifest.brand?.style_suffix ? ` ${manifest.brand.style_suffix.trim()}` : "";
const save = () => writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
// Reference images must reach the provider or the run stops: refuse before spending when
// the adapter does not declare `refs`, and after the call when it reports a different count.
const refsGuard = (iprov, refs, sceneId) => {
  if (refs?.length && !reg.capabilities.image.adapters[iprov]?.refs)
    throw new Error(
      `${sceneId}: image adapter "${iprov}" does not accept reference images, and this scene has ${refs.length}. Pick an adapter with "refs": true or remove the references.`,
    );
};
const refsSent = (ir, refs, sceneId) => {
  if (refs?.length && ir.refs_used !== refs.length)
    throw new Error(
      `${sceneId}: ${refs.length} reference image(s) requested, adapter reports ${ir.refs_used ?? 0} sent.`,
    );
};
const lookCheck = (s, rel) => {
  try {
    s._look = lookOf(join(projDir, rel), manifest.brand?.palette);
    const min = manifest.brand?.palette_min_score ?? 60;
    if (typeof s._look.palette_score === "number" && s._look.palette_score < min)
      process.stderr.write(`  ${s.id}: ⚠️ palette score ${s._look.palette_score} < ${min}: remake it, do not grade it\n`);
  } catch (e) {
    process.stderr.write(`  ${s.id}: look check skipped: ${String(e).slice(0, 80)}\n`);
  }
};

const tts = (req) => {
  const prov =
    req.provider ||
    manifest.provider_assignments?.tts ||
    reg.capabilities?.tts?.default ||
    "elevenlabs";
  const primaryAdapter = adapterPath("tts", prov);
  try {
    const res = spend("tts", prov, { scene: req.scene, seconds: req.est_seconds ?? 0 }, () =>
      runAdapter(primaryAdapter, req),
    );
    if (!res.word_timings || res.word_timings.length === 0) {
      res.word_timings = synthesizeWordTimings(req.text, res.duration_ms);
    }
    return res;
  } catch (err) {
    if (err instanceof SpendRefused) throw err;
    const fallbacks = resolveTtsFallbackChain(reg, { primary: prov });
    let lastErr = err;
    for (const fallback of fallbacks) {
      process.stderr.write(`  TTS ${prov} failed (${String(lastErr).slice(0, 60)}); trying fallback ${fallback}...\n`);
      try {
        const fbPath = adapterPath("tts", fallback);
        const res = spend("tts", fallback, { scene: req.scene, seconds: req.est_seconds ?? 0 }, () =>
          runAdapter(fbPath, req),
        );
        if (!res.word_timings || res.word_timings.length === 0) {
          res.word_timings = synthesizeWordTimings(req.text, res.duration_ms);
        }
        return res;
      } catch (fbErr) {
        if (fbErr instanceof SpendRefused) throw fbErr;
        lastErr = fbErr;
      }
    }
    throw lastErr;
  }
};

const scenes = manifest.scenes || [];
for (let i = 0; i < scenes.length; i++) {
  const s = scenes[i];

  // narration about to be measured again: the length kept from an earlier take is stale
  if (!s._audio && (s.tts_script || s.tts_phonetic || s.voiceover || isDialogueScene(s))) delete s.audio_ms;

  // real-voice voiceover — a scene can supply a pre-recorded clip (e.g. the speaker's ACTUAL
  // voice pulled from a recording via scripts/extract-voice.mjs) instead of TTS. Use it as the
  // scene audio, measure its real duration, and recover caption word-timings via STT if absent.
  if (s.voiceover && !s._audio) {
    const vp = join(projDir, s.voiceover);
    s._audio = s.voiceover;
    s.duration_ms = Math.round(
      parseFloat(
        execFileSync("ffprobe", [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "csv=p=0",
          vp,
        ]).toString(),
      ) * 1000,
    );
    if (!s.word_timings && s.captions !== "none") {
      try {
        let r;
        try {
          const sttProv = reg.capabilities.stt.default;
          r = spend("stt", sttProv, { scene: s.id, seconds: s.duration_ms / 1000 }, () =>
            runAdapter(adapterPath("stt", sttProv), { audio_path: vp }),
          );
        } catch (primarySttErr) {
          if (reg.capabilities.stt.adapters?.parakeet) {
            r = runAdapter(adapterPath("stt", "parakeet"), { audio_path: vp });
          } else {
            throw primarySttErr;
          }
        }
        s.word_timings = r.word_timings?.length
          ? r.word_timings
          : (r.words || []).map((w) => ({
              word: w.word.trim(),
              start_ms: Math.round(w.start * 1000),
              end_ms: Math.round(w.end * 1000),
            }));
        // Recognition gives the times; the script, when there is one, gives the words.
        if (s.tts_script) s.word_timings = alignTurnDisplayWords(s.tts_script, s.word_timings);
      } catch (e) {
        process.stderr.write(
          `  ${s.id}: voiceover stt skipped: ${String(e).slice(0, 80)}\n`,
        );
      }
    }
    process.stderr.write(
      `  ${s.id}: voiceover ${s.duration_ms}ms (real voice)${s.word_timings ? ` · ${s.word_timings.length} words` : ""}\n`,
    );
  }

  // multi-character dialogue scene — route each turn to its character's voice, concatenate
  // with natural beat pauses, and write turn-level timings + shot switches back to manifest.
  if (isDialogueScene(s) && !s._audio) {
    const res = produceDialogueScene({
      scene: s,
      manifest,
      projDir,
      synthesizeTurn: ({ turn, resolved, prevTurn, nextTurn, outPath, outRel }) => {
        if (turn.voiceover) {
          const vp = join(projDir, turn.voiceover);
          const duration_ms = Math.round(
            parseFloat(
              execFileSync("ffprobe", [
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "csv=p=0",
                vp,
              ]).toString(),
            ) * 1000,
          );
          return { audio_path: vp, audio_rel: turn.voiceover, duration_ms, word_timings: [] };
        }
        const spokenText = (turn.phonetic || turn.text || "").trim();
        const r = tts({
          text: spokenText,
          voice: resolved.voice_id,
          tone: resolved.tone || tone,
          provider: resolved.tts_provider || s.provider_assignments?.tts,
          prev_text: prevTurn ? (prevTurn.phonetic || prevTurn.text) : undefined,
          next_text: nextTurn ? (nextTurn.phonetic || nextTurn.text) : undefined,
          out_path: outPath,
          scene: s.id,
          est_seconds: estimateTurnMs(turn) / 1000,
        });
        return {
          audio_path: r.audio_path || outPath,
          audio_rel: outRel,
          duration_ms: r.duration_ms,
          word_timings: r.word_timings || [],
        };
      },
    });
    process.stderr.write(
      `  ${s.id}: dialogue ${res.duration_ms}ms · ${res.dialogue_timings.length} turns · ${res.word_timings.length} words\n`,
    );
    save();
  }

  // narration — skip silent / clip-only / dialogue scenes (idempotent: skip if already produced)
  // Ear vs eye decoupling: use s.tts_phonetic for spoken audio if provided, keeping s.tts_script for captions
  if (!isDialogueScene(s) && (s.tts_script || s.tts_phonetic) && !s._audio) {
    const spokenText = (s.tts_phonetic || s.tts_script || "").trim();
    if (spokenText) {
      const r = tts({
        text: spokenText,
        tone,
        provider: s.provider_assignments?.tts,
        prev_text: scenes[i - 1]?.tts_phonetic || scenes[i - 1]?.tts_script,
        next_text: scenes[i + 1]?.tts_phonetic || scenes[i + 1]?.tts_script,
        out_path: join(projDir, "audio", `${s.id}.mp3`),
        scene: s.id,
        est_seconds: s.duration_estimate_s ?? 4,
      });
      const rawTimings = s.tts_script && r.word_timings?.length
        ? alignTurnDisplayWords(s.tts_script, r.word_timings)
        : r.word_timings;
      s.duration_ms = r.duration_ms; // TTS-first write-back
      s._audio = join("audio", `${s.id}.mp3`);
      s.word_timings = (rawTimings || []).map((t) => ({
        ...t,
        start_ms: Math.min(t.start_ms, Math.max(0, s.duration_ms - 20)),
        end_ms: Math.min(t.end_ms, s.duration_ms),
      }));
      const words = (spokenText.match(/\S+/g) || []).length;
      const wpm = words / (r.duration_ms / 60000);
      const [lo, hi] = s.quality_gate?.speaking_rate_wpm || [120, 180];
      const flag =
        wpm < lo || wpm > hi
          ? `  ⚠️ WPM ${wpm.toFixed(0)} outside [${lo},${hi}]`
          : "";
      process.stderr.write(
        `  ${s.id}: tts ${r.duration_ms}ms · ${r.word_timings.length} words · ${wpm.toFixed(0)} wpm${flag}${s.tts_phonetic ? " (phonetic)" : ""}\n`,
      );
      save();
    }
  }

  // generative b-roll — clip scenes with no supplied asset
  if (s.visual?.source === "clip" && !s.visual.asset) {
    const rawBrief = s.visual.visual_brief || s.title || s.tts_script || "";
    const imageBrief = rawBrief + styleSuffix;
    const aspect = manifest.format?.[0] || "16:9";

    // reference-frame locking & shot-to-shot continuity:
    // If continuity_refs[0] is set (image path, video clip path, "prev", or scene ID),
    // resolve it (auto-extracting the prior clip's last frame if needed).
    // If reference mode (ref_images/ref_audio/ref_videos/ref_packs) is active, skip ref_lock
    // because H3 forbids mixing first/last frame with reference inputs.
    const cont = s.continuity_refs?.[0]
      ? resolveContinuityRef(s.continuity_refs[0], { scenes, sceneIndex: i, projDir })
      : { refFramePath: null, extracted: false, sourceSceneId: null };
    let refFrame = cont.refFramePath;
    if (shouldGenerateRefLock(s, manifest, refFrame)) {
      const iprov =
        s.provider_assignments?.image || reg.capabilities.image.default;
      const fr = imageRefs(s, manifest.brand, projDir, { continuity: false });
      refsGuard(iprov, fr.refs, s.id);
      const ir = spend("image", iprov, { scene: s.id }, () =>
        JSON.parse(
          execFileSync("node", [adapterPath("image", iprov)], {
            input: JSON.stringify({
              brief: imageBrief + fr.note,
              aspect,
              refs: fr.refs,
              out_path: join(projDir, "frames", `${s.id}.png`),
            }),
            encoding: "utf8",
          }),
        ),
      );
      refsSent(ir, fr.refs, s.id);
      refFrame = ir.image_path;
      lookCheck(s, producedAsset(projDir, ir.image_path, `frames/${s.id}.png`));
      process.stderr.write(`  ${s.id}: ref-frame via ${iprov}\n`);
    }

    const move = s.visual?.shot?.move;
    const clipBrief = move
      ? buildClipPrompt({
          move,
          brief: rawBrief,
          refFrame,
          styleSuffix: manifest.brand?.style_suffix || "",
        })
      : imageBrief;
    const prov = s.provider_assignments?.clip || reg.capabilities.clip.default;
    const clipS = s.duration_ms ? Math.round(s.duration_ms / 1000) : 6;
    const clipPayload = buildProducerClipRequest({
      scene: s,
      manifest,
      projDir,
      refFrame,
      clipBrief,
      aspect,
      durationS: clipS,
      outPath: join(projDir, "clips", `${s.id}.mp4`),
    });
    const r = spend("clip", prov, { scene: s.id, seconds: clipS }, () =>
      JSON.parse(
        execFileSync("node", [adapterPath("clip", prov)], {
          input: JSON.stringify(clipPayload),
          encoding: "utf8",
        }),
      ),
    );
    s.visual.asset = `clips/${s.id}.mp4`;
    s.visual._generated = true;
    try {
      recordClipLastFrame(s, projDir);
    } catch (e) {
      process.stderr.write(`  ${s.id}: last-frame extraction skipped: ${String(e).slice(0, 80)}\n`);
    }
    save();
    if (!s.duration_ms) s.duration_ms = r.duration_ms;
    process.stderr.write(
      `  ${s.id}: clip via ${prov}${move ? ` [${move}]` : ""}${refFrame ? " (i2v from ref)" : ""} · ${r.duration_ms}ms\n`,
    );
  }

  // generative image scenes (source:image, no supplied asset).
  // Text-heavy briefs (charts/labels/UI/words) auto-route to gpt-image — far better at text-in-image.
  if (s.visual?.source === "image" && !s.visual.asset) {
    const brief = (s.visual.visual_brief || s.title || "") + styleSuffix;
    const textHeavy =
      /\b(text|label|chart|diagram|graph|word|title|caption|number|stat|sign|logo|ui|screen|interface|headline|menu|axis|radar)\b/i.test(
        brief,
      );
    let iprov = s.provider_assignments?.image || reg.capabilities.image.default;
    if (textHeavy && reg.capabilities.image.adapters["gpt-image"])
      iprov = "gpt-image";
    const sr = imageRefs(s, manifest.brand, projDir);
    refsGuard(iprov, sr.refs, s.id);
    const ir = spend("image", iprov, { scene: s.id }, () =>
      JSON.parse(
        execFileSync("node", [adapterPath("image", iprov)], {
          input: JSON.stringify({
            brief: brief + sr.note,
            aspect: manifest.format?.[0] || "16:9",
            refs: sr.refs,
            out_path: join(projDir, "assets", `${s.id}.png`),
          }),
          encoding: "utf8",
        }),
      ),
    );
    refsSent(ir, sr.refs, s.id);
    if (sr.refs) s.visual._refs_used = sr.refs.length;
    s.visual.asset = producedAsset(projDir, ir.image_path, `assets/${s.id}.png`);
    s.visual._generated = true;
    lookCheck(s, s.visual.asset);
    save();
    process.stderr.write(
      `  ${s.id}: image via ${iprov}${textHeavy ? " (text-heavy)" : ""}\n`,
    );
  }

  // 2.5D NB3 unstack parallax — split an approved still into 2-3 transparent PNG planes
  if (isParallaxVisual(s.visual) && s.visual.asset) {
    const pCfg = s.visual.parallax ?? {};
    const hasAuthorPlanes =
      (Array.isArray(pCfg.planes) && pCfg.planes.length >= 2) ||
      Boolean(pCfg.bg && pCfg.fg);
    const fp = parallaxInputFingerprint(s, projDir);
    const gate = s.visual._parallax_gate;
    const cachedPass = gate?.fingerprint === fp && gate?.passed && normalizeParallaxPlanes(s.visual).length >= 2;
    const cachedFail = gate?.fingerprint === fp && gate?.fallback === true && !pCfg.retry;
    if (!hasAuthorPlanes && !cachedPass && !cachedFail) {
      const outDir = join(projDir, "assets", "parallax", s.id);
      const unstackUsd = NB3_UNSTACK_EST_USD * (pCfg.two_pass ? 2 : 1) * (pCfg.mid_desc ? 2 : 1);
      const unstack = () => unstackStillToPlanes({
        imagePath: join(projDir, s.visual.asset),
        outDir,
        projDir,
        size: pCfg.size || "2K",
        fgDesc: pCfg.fg_desc,
        bgDesc: pCfg.bg_desc,
        midDesc: pCfg.mid_desc,
        twoPass: Boolean(pCfg.two_pass),
      });
      const res = resolveNb3Script()
        ? spend("image", "nano-banana-pro", { scene: s.id, est_usd: unstackUsd }, unstack)
        : unstack();
      s.visual._parallax_gate = {
        passed: res.ok,
        fallback: res.fallback,
        calls: res.calls,
        est_usd: res.est_usd,
        fingerprint: fp,
        ...(res.reason ? { reason: res.reason } : {}),
      };
      if (res.ok) {
        s.visual._parallax_planes = res.planes;
        save();
        process.stderr.write(
          `  ${s.id}: parallax-2.5d unstacked ${res.planes.length} planes via nb3.py (~$${res.est_usd.toFixed(2)})\n`,
        );
      } else if (pCfg.fallback_to_flat === false) {
        throw new Error(`${s.id}: parallax-2.5d unstack failed: ${res.reason}`);
      } else {
        delete s.visual._parallax_planes;
        save();
        process.stderr.write(
          `  ${s.id}: parallax-2.5d unstack gate failed (${res.reason}); falling back to flat still\n`,
        );
      }
    }
  }

  // sfx — generate one-shots from briefs (s.sfx: string[]) → s._sfx (paths)
  if (Array.isArray(s.sfx) && s.sfx.length && !s._sfx) {
    s._sfx = [];
    const sprov = reg.capabilities.sfx.default;
    s.sfx.forEach((brief, k) => {
      try {
        spend("sfx", sprov, { scene: s.id }, () => {
          execFileSync("node", [adapterPath("sfx", sprov)], {
            input: JSON.stringify({
              brief,
              out_path: join(projDir, "audio", `${s.id}-sfx${k}.mp3`),
            }),
            encoding: "utf8",
          });
          return {};
        });
        s._sfx.push(`audio/${s.id}-sfx${k}.mp3`);
      } catch (e) {
        if (e instanceof SpendRefused) throw e;
        process.stderr.write(
          `  ${s.id}: sfx skipped: ${String(e).slice(0, 80)}\n`,
        );
      }
    });
    process.stderr.write(`  ${s.id}: sfx ×${s._sfx.length} via ${sprov}\n`);
  }
}

// music bed for the whole video (sound design — layer 4)
if (!manifest.music) {
  const total = scenes.reduce(
    (a, s) => a + (s.duration_ms ?? (s.duration_estimate_s ?? 4) * 1000),
    0,
  );
  const musicBrief =
    manifest.brand?.music_style ||
    "calm cinematic underscore, subtle and unobtrusive";
  const mprov = reg.capabilities.music.default;
  try {
    // room for the holds snap-grid adds so every cut lands on a beat
    const bedMs = total + scenes.length * 900;
    const mr = spend("music", mprov, { seconds: bedMs / 1000 }, () =>
      JSON.parse(
        execFileSync("node", [adapterPath("music", mprov)], {
          input: JSON.stringify({
            brief: musicBrief,
            duration_ms: bedMs,
            out_path: join(projDir, "audio", "music.mp3"),
          }),
          encoding: "utf8",
        }),
      ),
    );
    manifest.music = "audio/music.mp3";
    manifest._music_generated = true;
    process.stderr.write(`  music: ${mprov} · ${mr.duration_ms}ms\n`);
  } catch (e) {
    if (e instanceof SpendRefused) throw e;
    process.stderr.write(`  music skipped: ${String(e).slice(0, 120)}\n`);
  }
}

// the grid: measure the bed's beats and hold each scene so its cut lands on one
if (manifest.music && !manifest.grid) {
  try {
    const beats = beatMap(join(projDir, manifest.music));
    const r = snapToGrid(manifest, beats);
    process.stderr.write(
      manifest.grid.snapped
        ? `  grid: ${beats.bpm} BPM · ${r.snapped} cuts on beats · ${r.held_ms}ms of holds\n`
        : `  grid: not snapped (${manifest.grid.reason}); cuts stay on word boundaries\n`,
    );
  } catch (e) {
    process.stderr.write(`  grid skipped: ${String(e).slice(0, 120)}\n`);
  }
}

// a fixed-length film: hold the scenes so the measured narration lands on target_duration_s
if (manifest.target_duration_s != null && manifest.mode !== "music") {
  const fit = fitLength(manifest);
  if (!fit.ok) {
    delete manifest.grid; // the next run measures new narration, so it must snap again
    save();
    process.stderr.write(
      `produce: ${fit.message}.\n` +
        `  Edit the script, remove "_audio" from each scene you changed, get the plan approved again and re-run.\n`,
    );
    process.exit(5);
  }
  process.stderr.write(
    `  length: ${manifest.target_duration_s} s · ${fit.held_ms}ms held ${fit.how === "end" ? "on the last scene" : "across all scenes"}\n`,
  );
}

save();

// Measured lengths replaced the estimates the plan was audited on: run the timing gates again.
// Everything is saved first, so a failure here costs no paid work.
const timing = checkMotionGates(manifest, { rules: manifest.rules });
if (timing.length) {
  for (const e of timing)
    process.stderr.write(`  ERROR [${e.gate}] ${e.scene ?? ""} ${e.message}\n`);
  process.stderr.write("produce: all assets are saved, but the measured plan fails its timing gates; fix the manifest before rendering\n");
  process.exit(1);
}
process.stdout.write(`produced ${scenes.length} scenes → ${manifestPath}\n`);
