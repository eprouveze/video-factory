// Multi-character dialogue scene support:
// - Speaker-to-character/voice resolution & manifest validation
// - Per-turn TTS routing, natural beat-pause audio concatenation, exact turn-level timestamps
// - Shot-switching timeline & speaker-attributed / bilingual (EN/FR) SRT & WebVTT subtitles

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";

export const DEFAULT_TURN_PAUSE_MS = 300;
const DEFAULT_WPM = 150;
const MIN_TURN_EST_MS = 800;

export function isDialogueScene(scene) {
  if (!scene || typeof scene !== "object") return false;
  if (scene.type === "dialogue") return true;
  return Array.isArray(scene.dialogue) && scene.dialogue.length > 0;
}

export function slugifySpeaker(speaker) {
  return (
    String(speaker || "speaker")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "speaker"
  );
}

export function dialogueCombinedScript(scene) {
  if (!Array.isArray(scene?.dialogue)) return String(scene?.tts_script || "");
  return scene.dialogue
    .map((t) => String(t?.text || "").trim())
    .filter(Boolean)
    .join(" ");
}

export function estimateTurnMs(turn) {
  if (Number.isFinite(turn?.duration_ms) && turn.duration_ms > 0) {
    return Math.round(turn.duration_ms);
  }
  const words = String(turn?.text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  if (!words) return MIN_TURN_EST_MS;
  return Math.max(MIN_TURN_EST_MS, Math.round((words / DEFAULT_WPM) * 60000));
}

export function estimateDialogueMs(scene, defaultPauseMs = DEFAULT_TURN_PAUSE_MS) {
  if (Number.isFinite(scene?.duration_ms) && scene.duration_ms > 0) {
    return Math.round(scene.duration_ms);
  }
  if (Number.isFinite(scene?.duration_estimate_s) && scene.duration_estimate_s > 0) {
    return Math.round(scene.duration_estimate_s * 1000);
  }
  const turns = Array.isArray(scene?.dialogue) ? scene.dialogue : [];
  if (!turns.length) return 4000;
  let total = 0;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    total += estimateTurnMs(t);
    const pause =
      t?.pause_ms != null
        ? Math.max(0, Math.round(Number(t.pause_ms) || 0))
        : i < turns.length - 1
          ? defaultPauseMs
          : 0;
    total += pause;
  }
  return total;
}

export function resolveSpeaker(turn, characters = {}, scene = null, brandTone = "") {
  const speaker = typeof turn?.speaker === "string" ? turn.speaker.trim() : "";
  if (!speaker) {
    return {
      ok: false,
      error: "dialogue turn is missing a non-empty speaker id",
      resolved: null,
    };
  }

  const registry = characters && typeof characters === "object" && !Array.isArray(characters) ? characters : {};
  const char = Object.prototype.hasOwnProperty.call(registry, speaker) ? registry[speaker] : null;
  const declaredKeys = Object.keys(registry);

  const inlineVoice = (turn.voice_id || turn.voice || "").trim();
  const charVoice = (char?.voice_id || char?.voice || "").trim();
  const voice_id = inlineVoice || charVoice || "";

  if (!char && !inlineVoice) {
    const caseMatch = declaredKeys.find((k) => k.toLowerCase() === speaker.toLowerCase());
    const hint = caseMatch
      ? ` (did you mean "${caseMatch}"?)`
      : declaredKeys.length
        ? ` (declared characters: ${declaredKeys.join(", ")})`
        : " (manifest.characters is empty)";
    return {
      ok: false,
      error: `speaker "${speaker}" is not declared in manifest.characters${hint}; add characters.${speaker}.voice_id or set turn.voice_id`,
      resolved: null,
    };
  }

  if (!voice_id && !turn.voiceover) {
    return {
      ok: false,
      error: `character "${speaker}" has no voice_id configured; set characters.${speaker}.voice_id or turn.voice_id`,
      resolved: null,
    };
  }

  const toneParts = [char?.tone || brandTone, turn.emotion].map((x) => String(x || "").trim()).filter(Boolean);

  return {
    ok: true,
    error: null,
    resolved: {
      speaker,
      name: (char?.name && String(char.name).trim()) || speaker,
      voice_id: voice_id || null,
      tts_provider: turn.tts_provider || char?.tts_provider || scene?.provider_assignments?.tts || null,
      character_ref: turn.character_ref || char?.character_ref || null,
      ref_packs: Array.isArray(char?.ref_packs) ? char.ref_packs : null,
      tone: toneParts.join(", "),
      color: char?.color || null,
      declared: !!char,
    },
  };
}

export function validateDialogueManifest(manifest) {
  const errors = [];
  const warnings = [];
  const err = (scene, message) => errors.push({ gate: "dialogue", scene, message });
  const warn = (scene, message) => warnings.push({ gate: "dialogue", scene, message });

  const isDialogueMode = manifest?.mode === "dialogue";
  const chars = manifest?.characters;

  if (chars !== undefined) {
    if (!chars || typeof chars !== "object" || Array.isArray(chars)) {
      err(null, "manifest.characters must be an object mapping character ids to voice/ref definitions");
    } else {
      for (const [id, def] of Object.entries(chars)) {
        if (!def || typeof def !== "object" || Array.isArray(def)) {
          err(null, `characters.${id} must be an object`);
          continue;
        }
        const vid = (def.voice_id || def.voice || "").trim();
        if (!vid) {
          warn(null, `characters.${id} has no voice_id; dialogue turns for "${id}" will fail unless turn.voice_id is set`);
        }
      }
    }
  }

  const scenes = manifest?.scenes ?? [];
  let dialogueSceneCount = 0;

  for (const s of scenes) {
    const hasDialogueArray = Array.isArray(s.dialogue);
    const isDlg = s.type === "dialogue" || (hasDialogueArray && s.dialogue.length > 0);
    if (!isDlg) continue;
    dialogueSceneCount += 1;

    if (!hasDialogueArray || s.dialogue.length === 0) {
      err(s.id, "dialogue scene requires a non-empty dialogue array of speaker turns");
      continue;
    }

    s.dialogue.forEach((turn, idx) => {
      const label = `turn ${idx + 1}`;
      if (!turn || typeof turn !== "object" || Array.isArray(turn)) {
        err(s.id, `${label} must be an object with {speaker, text}`);
        return;
      }

      const text = typeof turn.text === "string" ? turn.text.trim() : "";
      if (!text && !turn.voiceover) {
        err(s.id, `${label} (${turn.speaker || "unknown"}): missing non-empty text (or voiceover)`);
      }

      if (turn.pause_ms !== undefined) {
        if (typeof turn.pause_ms !== "number" || !Number.isFinite(turn.pause_ms) || turn.pause_ms < 0) {
          err(s.id, `${label} (${turn.speaker || "unknown"}): pause_ms must be a non-negative number`);
        }
      }

      const res = resolveSpeaker(turn, chars, s, manifest?.brand?.tone || "");
      if (!res.ok) {
        err(s.id, `${label}: ${res.error}`);
      } else if (!res.resolved.declared && chars && Object.keys(chars).length > 0) {
        warn(
          s.id,
          `${label}: speaker "${turn.speaker}" uses inline voice_id without a manifest.characters entry; declare characters.${turn.speaker} for consistent character_ref and speaker labels`,
        );
      }
    });
  }

  if (isDialogueMode && dialogueSceneCount === 0) {
    err(null, 'mode "dialogue" requires at least one scene with a non-empty dialogue beat list');
  }

  return { errors, warnings };
}

export function synthesizeTurnWordTimings(text, duration_ms) {
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length || !duration_ms || duration_ms <= 0) return [];
  const weights = words.map((w) => {
    let weight = Math.max(1, w.length);
    if (/[,;]/.test(w)) weight += 2;
    if (/[.!?]/.test(w)) weight += 4;
    return weight;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const padStart = Math.min(80, Math.floor(duration_ms * 0.03));
  const availableDur = Math.max(60, duration_ms - padStart * 2);
  let currentMs = padStart;
  return words.map((word, i) => {
    const rawDur = Math.round((weights[i] / totalWeight) * availableDur);
    const remaining = Math.max(1, duration_ms - currentMs);
    const wordDur = Math.min(remaining, Math.max(60, rawDur));
    const start_ms = currentMs;
    const end_ms = Math.min(duration_ms, start_ms + wordDur);
    currentMs = Math.min(duration_ms, end_ms + 15);
    return { word, start_ms, end_ms };
  });
}

export function alignTurnDisplayWords(displayText, heardTimings) {
  const shown = String(displayText || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!shown.length || !heardTimings?.length) return heardTimings || [];
  const n = shown.length;
  const m = heardTimings.length;

  // Recognition misspells, drops and invents words ("Dora Aman" for "Doraemon"), so positions and
  // even equal counts prove nothing. Anchor on the words both sides share (longest common
  // subsequence), then place only the words in between.
  const norm = (w) => String(w ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const a = shown.map(norm);
  const b = heardTimings.map((t) => norm(t.word));
  const lcs = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = a[i] && a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);

  const out = new Array(n);
  const spread = (i0, i1, j0, j1) => {
    const count = i1 - i0;
    if (count <= 0) return;
    if (count === j1 - j0) {
      for (let k = 0; k < count; k++) out[i0 + k] = { ...heardTimings[j0 + k], word: shown[i0 + k] };
      return;
    }
    // no heard word in this gap: share the pause between the two anchors
    const from = j1 > j0 ? heardTimings[j0].start_ms : j0 > 0 ? heardTimings[j0 - 1].end_ms : heardTimings[0].start_ms;
    const to = j1 > j0 ? heardTimings[j1 - 1].end_ms : j1 < m ? heardTimings[j1].start_ms : heardTimings[m - 1].end_ms;
    const step = Math.max(0, to - from) / count;
    for (let k = 0; k < count; k++)
      out[i0 + k] = {
        word: shown[i0 + k],
        start_ms: Math.round(from + k * step),
        end_ms: Math.round(from + (k + 1) * step),
      };
  };
  let i = 0;
  let j = 0;
  let gi = 0;
  let gj = 0;
  while (i < n && j < m) {
    if (a[i] && a[i] === b[j]) {
      spread(gi, i, gj, j);
      out[i] = { ...heardTimings[j], word: shown[i] };
      gi = ++i;
      gj = ++j;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }
  spread(gi, n, gj, m);
  // A word recognition dropped with no pause to sit in shares the time of the word next to it.
  for (let k = 0; k < n; k++) {
    if (out[k].end_ms > out[k].start_ms) continue;
    let last = k;
    while (last + 1 < n && out[last + 1].end_ms <= out[last + 1].start_ms) last++;
    const from = k > 0 ? k - 1 : 0;
    const to = k > 0 ? last : Math.min(n - 1, last + 1);
    const t0 = out[from].start_ms;
    const step = (out[to].end_ms - t0) / (to - from + 1);
    for (let q = from; q <= to; q++)
      out[q] = { ...out[q], start_ms: Math.round(t0 + (q - from) * step), end_ms: Math.round(t0 + (q - from + 1) * step) };
    k = to;
  }
  return out;
}

// Build deterministic ffmpeg arguments that normalize sample rate/channels across
// heterogeneous TTS voices and append exact silence padding after each turn.
export function buildFfmpegConcatArgs(segments, outPath) {
  if (!Array.isArray(segments) || !segments.length) {
    throw new Error("concatTurnAudio requires at least one audio segment");
  }
  const args = ["-y", "-hide_banner", "-loglevel", "error"];
  for (const seg of segments) {
    args.push("-i", seg.audio_path);
  }
  const filterParts = [];
  const concatInputs = [];
  segments.forEach((seg, idx) => {
    const pauseS = Math.max(0, (Number(seg.pause_after_ms) || 0) / 1000);
    const padFilter = pauseS > 0 ? `,apad=pad_dur=${pauseS.toFixed(3)}` : "";
    filterParts.push(
      `[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo${padFilter}[a${idx}]`,
    );
    concatInputs.push(`[a${idx}]`);
  });
  filterParts.push(`${concatInputs.join("")}concat=n=${segments.length}:v=0:a=1[out]`);
  args.push(
    "-filter_complex",
    filterParts.join(";"),
    "-map",
    "[out]",
    "-c:a",
    "libmp3lame",
    "-q:a",
    "2",
    outPath,
  );
  return { args, filterComplex: filterParts.join(";") };
}

export function concatTurnAudio(segments, outPath, { exec = execFileSync } = {}) {
  mkdirSync(dirname(outPath), { recursive: true });
  const { args } = buildFfmpegConcatArgs(segments, outPath);
  exec("ffmpeg", args, { stdio: "pipe" });
  return { audio_path: outPath };
}

export function produceDialogueScene({
  scene,
  manifest,
  projDir,
  synthesizeTurn,
  concatAudio = concatTurnAudio,
  defaultPauseMs = DEFAULT_TURN_PAUSE_MS,
}) {
  if (!isDialogueScene(scene)) {
    throw new Error(`scene "${scene?.id || "?"}" is not a dialogue scene`);
  }
  if (typeof synthesizeTurn !== "function") {
    throw new Error("produceDialogueScene requires a synthesizeTurn callback");
  }
  const turns = scene.dialogue;
  if (!Array.isArray(turns) || !turns.length) {
    throw new Error(`scene "${scene.id}": dialogue array is empty`);
  }

  const characters = manifest?.characters || {};
  const brandTone = manifest?.brand?.tone || "";
  const dialogue_timings = [];
  const shot_switches = [];
  const word_timings = [];
  const concatSegments = [];

  let cursorMs = 0;

  for (let idx = 0; idx < turns.length; idx++) {
    const turn = turns[idx];
    const resolution = resolveSpeaker(turn, characters, scene, brandTone);
    if (!resolution.ok) {
      throw new Error(`scene "${scene.id}" turn ${idx + 1}: ${resolution.error}`);
    }
    const resolved = resolution.resolved;
    const outRel = turn.voiceover
      ? turn.voiceover
      : join("audio", `${scene.id}-turn-${String(idx).padStart(2, "0")}-${slugifySpeaker(resolved.speaker)}.mp3`);
    const outPath = projDir ? join(projDir, outRel) : outRel;

    const prevTurn = idx > 0 ? turns[idx - 1] : null;
    const nextTurn = idx < turns.length - 1 ? turns[idx + 1] : null;

    const synth = synthesizeTurn({
      turn,
      index: idx,
      resolved,
      prevTurn,
      nextTurn,
      outPath,
      outRel,
      scene,
      manifest,
    });

    const durMs = Math.max(1, Math.round(Number(synth?.duration_ms) || estimateTurnMs(turn)));
    const startMs = cursorMs;
    const endMs = startMs + durMs;
    const pauseAfterMs =
      turn.pause_ms != null
        ? Math.max(0, Math.round(Number(turn.pause_ms)))
        : idx < turns.length - 1
          ? defaultPauseMs
          : 0;

    let turnWords = Array.isArray(synth?.word_timings) && synth.word_timings.length
      ? synth.word_timings
      : synthesizeTurnWordTimings(turn.text, durMs);

    // Always show the written words: timings may come from speech recognition, which misspells names.
    if (turn.text) {
      turnWords = alignTurnDisplayWords(turn.text, turnWords);
    }

    const offsetWords = turnWords.map((w) => {
      const localStart = Math.max(0, Math.min(Math.round(w.start_ms ?? 0), Math.max(0, durMs - 10)));
      const localEnd = Math.max(localStart, Math.min(Math.round(w.end_ms ?? durMs), durMs));
      return {
        word: w.word,
        start_ms: startMs + localStart,
        end_ms: startMs + localEnd,
        speaker: resolved.speaker,
        turn_index: idx,
      };
    });
    word_timings.push(...offsetWords);

    const turnTiming = {
      index: idx,
      speaker: resolved.speaker,
      speaker_name: resolved.name,
      voice_id: resolved.voice_id,
      ...(resolved.character_ref ? { character_ref: resolved.character_ref } : {}),
      text: String(turn.text || "").trim(),
      ...(turn.text_fr ? { text_fr: String(turn.text_fr).trim() } : {}),
      ...(turn.emotion ? { emotion: turn.emotion } : {}),
      audio_path: synth?.audio_rel || outRel,
      start_ms: startMs,
      end_ms: endMs,
      duration_ms: durMs,
      pause_after_ms: pauseAfterMs,
      ...(turn.shot ? { shot: turn.shot } : {}),
      word_timings: offsetWords,
    };
    dialogue_timings.push(turnTiming);

    const switchEndMs = endMs + pauseAfterMs;
    shot_switches.push({
      turn_index: idx,
      speaker: resolved.speaker,
      speaker_name: resolved.name,
      ...(resolved.character_ref ? { character_ref: resolved.character_ref } : {}),
      ...(resolved.ref_packs ? { ref_packs: resolved.ref_packs } : {}),
      start_ms: startMs,
      end_ms: switchEndMs,
      shot: turn.shot || scene.visual?.shot || null,
    });

    concatSegments.push({
      audio_path: synth?.audio_path || outPath,
      pause_after_ms: pauseAfterMs,
    });

    cursorMs = switchEndMs;
  }

  const sceneAudioRel = join("audio", `${scene.id}.mp3`);
  const sceneAudioPath = projDir ? join(projDir, sceneAudioRel) : sceneAudioRel;
  concatAudio(concatSegments, sceneAudioPath);

  const combined_script = dialogueCombinedScript(scene);

  scene._audio = sceneAudioRel;
  scene.duration_ms = cursorMs;
  scene.word_timings = word_timings;
  scene._dialogue_timings = dialogue_timings;
  scene._shot_switches = shot_switches;

  return {
    audio_rel: sceneAudioRel,
    audio_path: sceneAudioPath,
    duration_ms: cursorMs,
    word_timings,
    dialogue_timings,
    shot_switches,
    combined_script,
  };
}

// ── Speaker-attributed & bilingual (EN/FR) subtitle generation ─────────────────────────

function formatSubtitleTime(ms, sep) {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3600000);
  const m = Math.floor((t % 3600000) / 60000);
  const s = Math.floor((t % 60000) / 1000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(t % 1000, 3)}`;
}

export const formatSrtTime = (ms) => formatSubtitleTime(ms, ",");
export const formatVttTime = (ms) => formatSubtitleTime(ms, ".");

/**
 * Build turn-level subtitle cues from either a single dialogue scene or a full manifest.
 * Supports speaker labels ("Ambassador: ...") and EN/FR bilingual output when turns carry `text_fr`.
 */
export function buildDialogueCues(source, options = {}) {
  const isManifest = Array.isArray(source?.scenes);
  const manifestSub = isManifest ? source.subtitles || {} : {};
  const speakerLabels = options.speakerLabels ?? manifestSub.speaker_labels ?? true;
  const lang = options.lang ?? (options.bilingual ?? manifestSub.bilingual ? "bilingual" : "auto");
  const labelStyle = options.labelStyle ?? "colon"; // "colon" -> "Name: text" | "bracket" -> "[Name] text"

  const formatLine = (speakerName, text) => {
    if (!speakerLabels || !speakerName) return text;
    return labelStyle === "bracket" ? `[${speakerName}] ${text}` : `${speakerName}: ${text}`;
  };

  const scenes = isManifest ? source.scenes : [source];
  const characters = isManifest ? source.characters || {} : options.characters || {};
  const cues = [];
  let sceneOffsetMs = options.offsetMs ?? 0;

  for (const s of scenes) {
    if (!s) continue;
    const durMs =
      Number.isFinite(s.duration_ms)
        ? s.duration_ms
        : s.in_ms != null && s.out_ms != null
          ? s.out_ms - s.in_ms
          : isDialogueScene(s)
            ? estimateDialogueMs(s)
            : Math.round((s.duration_estimate_s ?? 4) * 1000);

    if (isDialogueScene(s)) {
      const timings = Array.isArray(s._dialogue_timings) && s._dialogue_timings.length
        ? s._dialogue_timings
        : synthesizeEstimatedTurnTimings(s, characters);

      for (const t of timings) {
        const start_ms = sceneOffsetMs + Math.round(t.start_ms);
        const end_ms = sceneOffsetMs + Math.round(t.end_ms);
        if (!(end_ms > start_ms)) continue;

        const speakerName = t.speaker_name || characters[t.speaker]?.name || t.speaker;
        const primary = String(t.text || "").trim();
        const secondary = String(t.text_fr || "").trim();
        const lines = [];

        if (lang === "secondary") {
          lines.push(formatLine(speakerName, secondary || primary));
        } else if (lang === "primary") {
          lines.push(formatLine(speakerName, primary));
        } else {
          // "bilingual" or "auto" (includes secondary line whenever text_fr is present)
          lines.push(formatLine(speakerName, primary));
          if (secondary) lines.push(secondary);
        }

        cues.push({
          index: cues.length + 1,
          scene_id: s.id,
          turn_index: t.index,
          speaker: t.speaker,
          speaker_name: speakerName,
          start_ms,
          end_ms,
          text: lines.join("\n"),
        });
      }
    }
    sceneOffsetMs += durMs;
  }

  return cues;
}

function synthesizeEstimatedTurnTimings(scene, characters) {
  const turns = scene.dialogue || [];
  let cursor = 0;
  return turns.map((turn, idx) => {
    const dur = estimateTurnMs(turn);
    const pause =
      turn.pause_ms != null
        ? Math.max(0, Math.round(turn.pause_ms))
        : idx < turns.length - 1
          ? DEFAULT_TURN_PAUSE_MS
          : 0;
    const item = {
      index: idx,
      speaker: turn.speaker,
      speaker_name: characters?.[turn.speaker]?.name || turn.speaker,
      text: turn.text,
      text_fr: turn.text_fr,
      start_ms: cursor,
      end_ms: cursor + dur,
      duration_ms: dur,
      pause_after_ms: pause,
    };
    cursor += dur + pause;
    return item;
  });
}

export const dialogueToSrt = (cues) =>
  cues
    .map((c) => `${c.index}\n${formatSrtTime(c.start_ms)} --> ${formatSrtTime(c.end_ms)}\n${c.text}\n`)
    .join("\n");

export const dialogueToVtt = (cues) =>
  "WEBVTT\n\n" +
  cues
    .map((c) => `${formatVttTime(c.start_ms)} --> ${formatVttTime(c.end_ms)}\n${c.text}\n`)
    .join("\n");
