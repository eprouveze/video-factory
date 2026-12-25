#!/usr/bin/env node
// Subtitles (.srt and .vtt) for a narrated film, from the script itself: the words are the ones
// we wrote, never what speech recognition heard.
//
// usage: node scripts/srt-from-script.mjs <manifest.json | lines.json> --out <base>
//          [--max-chars 42] [--max-lines 2] [--gap-label "[music]"] [--gap-min 4] [--duration S]
//   lines.json     [{start, end, text, hold_until?}, ...] in seconds of the FINAL film, or
//                  start_ms / end_ms / hold_until_ms
//   manifest.json  scenes with tts_script (or dialogue turns) and measured duration_ms / word_timings
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toSrt, toVtt } from "./srt-from-words.mjs";

const USAGE = `usage: node scripts/srt-from-script.mjs <manifest.json|lines.json> --out <base> [--max-chars 42] [--max-lines 2] [--gap-label "[music]"] [--gap-min 4] [--duration S]
`;
const OPTIONS = ["out", "max-chars", "max-lines", "gap-label", "gap-min", "duration"];
const tokens = (t) => String(t || "").trim().split(/\s+/).filter(Boolean);

/** Fewest-line wrap with balanced lengths, or null when the words do not fit. */
function wrap(words, maxChars, maxLines) {
  const text = words.join(" ");
  if (text.length <= maxChars) return [text];
  if (maxLines < 2) return null;
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const head = words.slice(0, i).join(" ");
    if (head.length > maxChars) break;
    const rest = wrap(words.slice(i), maxChars, maxLines - 1);
    if (!rest) continue;
    const lines = [head, ...rest];
    const widths = lines.map((l) => l.length);
    const score = lines.length * 1000 + Math.max(...widths) - Math.min(...widths) - (/[,.;:!?—–]$/.test(head) ? 12 : 0);
    if (!best || score < best.score) best = { score, lines };
  }
  return best?.lines ?? null;
}

/** Split words into the fewest cues that fit, ending cues at punctuation when possible. */
function chunk(words, maxChars, maxLines) {
  if (wrap(words, maxChars, maxLines)) return [words];
  let fit = 0;
  while (fit < words.length && wrap(words.slice(0, fit + 1), maxChars, maxLines)) fit++;
  if (!fit) throw new Error(`"${words[0]}" is longer than ${maxChars} characters`);
  let cut = fit;
  for (const mark of [/[.!?]["”’)]?$/, /[,;:—–]$/]) {
    const at = words.slice(0, fit).findLastIndex((w, i) => mark.test(w) && i + 1 >= fit * 0.4);
    if (at >= 0) {
      cut = at + 1;
      break;
    }
  }
  return [words.slice(0, cut), ...chunk(words.slice(cut), maxChars, maxLines)];
}

const ms = (row, key) => (row[`${key}_ms`] != null ? Number(row[`${key}_ms`]) : row[key] != null ? Number(row[key]) * 1000 : undefined);

/** Script lines from a manifest, on the same clock as the compositor (in_ms, else back to back). */
export function linesFromManifest(manifest) {
  const lines = [];
  let cursor = 0;
  for (const s of manifest.scenes || []) {
    const start = Number.isFinite(s.in_ms) ? s.in_ms : cursor;
    const dur = Number.isFinite(s.out_ms) && Number.isFinite(s.in_ms) ? s.out_ms - s.in_ms : s.duration_ms;
    const turns = s.dialogue_timings?.length ? s.dialogue_timings : null;
    if ((turns || s.tts_script) && !(dur > 0)) throw new Error(`scene ${s.id}: no measured duration_ms (run produce first)`);
    if (turns) {
      let last = null;
      for (const t of turns) {
        const who = t.speaker_name || t.speaker;
        lines.push({ start_ms: start + t.start_ms, end_ms: start + t.end_ms, text: who && who !== last ? `${who}: ${t.text}` : t.text });
        last = who;
      }
    } else if (s.tts_script) {
      const words = tokens(s.tts_script);
      const wt = s.word_timings?.length === words.length ? s.word_timings : null;
      lines.push({
        start_ms: start + (wt ? wt[0].start_ms : 0),
        end_ms: start + (wt ? wt.at(-1).end_ms : dur),
        text: s.tts_script,
        ...(wt ? { times: wt.map((w) => [start + w.start_ms, start + w.end_ms]) } : {}),
      });
    }
    cursor = Math.max(cursor, start) + (dur || 0);
  }
  return lines;
}

export function buildScriptCues(rows, { maxChars = 42, maxLines = 2, gapLabel, gapMinMs = 4000, durationMs } = {}) {
  const cues = [];
  rows.forEach((row, n) => {
    const words = tokens(row.text);
    const start = ms(row, "start");
    const end = ms(row, "end");
    const at = `line ${n + 1} ("${String(row.text ?? "").slice(0, 40)}")`;
    if (!words.length) throw new Error(`${at}: no text`);
    if (!(start >= 0) || !(end > start)) throw new Error(`${at}: needs start and end, with end after start`);
    const prev = cues.at(-1);
    if (prev && start < prev.spoken_end) throw new Error(`${at}: starts before the previous line ends`);
    if (prev && prev.end_ms > start) prev.end_ms = start;
    const hold = Math.max(end, ms(row, "hold_until") ?? end);
    const parts = chunk(words, maxChars, maxLines);
    const total = words.join(" ").length;
    let w = 0;
    let chars = 0;
    parts.forEach((part, k) => {
      const from = row.times ? row.times[w][0] : start + ((end - start) * chars) / total;
      w += part.length;
      chars += part.join(" ").length + 1;
      const last = k === parts.length - 1;
      const to = last ? hold : row.times ? row.times[w][0] : start + ((end - start) * chars) / total;
      cues.push({ start_ms: from, end_ms: to, spoken_end: last ? end : to, text: wrap(part, maxChars, maxLines).join("\n") });
    });
  });
  if (!cues.length) throw new Error("no spoken lines found");
  const out = [];
  let at = 0;
  const gap = (to) => {
    if (gapLabel && to - at >= gapMinMs) out.push({ start_ms: at + 200, end_ms: Math.min(to - 200, at + 5200), text: gapLabel });
  };
  for (const c of cues) {
    gap(c.start_ms);
    out.push({ start_ms: c.start_ms, end_ms: c.end_ms, text: c.text });
    at = c.end_ms;
  }
  if (durationMs) {
    if (at > durationMs) throw new Error(`the last line ends at ${at / 1000}s, after the film (${durationMs / 1000}s)`);
    gap(durationMs);
  }
  return out.map((c, i) => ({ index: i + 1, ...c }));
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  const pos = [];
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) pos.push(argv[i]);
    else {
      const key = argv[i].slice(2);
      if (!OPTIONS.includes(key) || argv[i + 1] == null) {
        process.stderr.write(`bad option ${argv[i]}\n${USAGE}`);
        return 2;
      }
      o[key] = argv[++i];
    }
  }
  if (pos.length !== 1 || !o.out) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const raw = JSON.parse(readFileSync(resolve(pos[0]), "utf8"));
    const cues = buildScriptCues(Array.isArray(raw) ? raw : linesFromManifest(raw), {
      maxChars: Number(o["max-chars"] ?? 42),
      maxLines: Number(o["max-lines"] ?? 2),
      gapLabel: o["gap-label"],
      gapMinMs: Number(o["gap-min"] ?? 4) * 1000,
      durationMs: o.duration ? Number(o.duration) * 1000 : undefined,
    });
    const base = resolve(o.out);
    writeFileSync(`${base}.srt`, toSrt(cues));
    writeFileSync(`${base}.vtt`, toVtt(cues));
    process.stdout.write(`wrote ${base}.srt and ${base}.vtt (${cues.length} cues)\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`srt-from-script: ${e.message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
