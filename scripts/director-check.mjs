#!/usr/bin/env node
// Director check: the questions a person asks when watching closely, put to a model that watches and
// listens to a few seconds at a time. A whole-film pass (critique-video.mjs) misses most of these:
// a chair that jumps between shots, a click with no hand moving, a face that changes mid-shot.
// Three passes: "windows" (short overlapping clips, picture + sound), "close" (full-size stills of each
// shot, for hands and faces) and "places" (one still per shot, side by side, to compare the same room,
// people and objects across the film). Then repeats of one defect are merged into one line.
// Transport is `agy` only (flat subscription), like critique-video.mjs.
//
// Usage: node scripts/director-check.mjs <film> [--script film.srt] [--facts facts.md] [--out dir]
//          [--window 12] [--overlap 3] [--jobs 6] [--only windows|close|places] [--from S] [--to S]
//          [--model gemini-4-neon-medium] [--timeout 240] [--dry-run]
// --facts: what only the maker knows. People (hair, age, height, who is an adult), how each name is
//          said, what stands where in each room, deliberate oddities to ignore.
// Output: <out>/director-check.json and .md (findings to verify by eye), raw replies in <out>/raw/.
// Finished parts are kept: run again to resume. Exit: 0 every part answered, 1 error or a part missing.

import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join, basename, extname } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { extractJson } from "./critique-video.mjs";

export const WINDOW_CHECKS = {
  words_match: "Does the picture show what the narration says at that moment? Is any sentence cut short, or an important thing said but never shown (or shown and never explained)? Could a line be misread, for example a playful fight that sounds like a real quarrel?",
  sound_action: "For EVERY distinct sound effect: which visible action makes it, and do both happen at the same instant? For EVERY visible event that should make a sound (door, camera, glass, wave, object appearing): is there one? Give both times. One action with several parts (press, flash, shutter) must happen together.",
  sound_real: "Does each effect sound like the real thing, or like a phone alert, beep or synthetic noise? Does each voice sound like a real person of the right age?",
  names: "Is every name, place and foreign word pronounced correctly, and the same way each time?",
  pop_in: "Compare the start, middle and end of every shot: does a person, chair, wall, fireplace or any object appear, vanish, multiply or move by itself inside the shot?",
  same_person: "Does each person keep the same face, hair, sex, build and clothes for the whole shot and in the next one? Is any face distorted or frightening? Do they match the facts?",
  size: "Compare people standing or sitting side by side: is an adult drawn as small as a child, or an object the wrong size?",
  hands_tools: "Look at every hand: is it on the thing it uses (fingers ON the keys, not beside)? Is each tool held the right way round and used on the right thing (spoon, knife, drumstick, camera)?",
  same_room: "Across each cut that stays in one place: are sofa, table, doors, windows, walls and people in the same positions? Seen through a door or window, does the other place match its own shots, with the same people in it?",
  gaze: "Are people looking at what they react to? Does anyone arrive from the wrong side, or from outside when they were already inside?",
  physical: "Does anything stand, pass through or join in an impossible way (a door behind a table it should be set into, an object floating)?",
  time_place: "If the story jumps in time or place, can a first-time viewer tell? Does the film end on a clear closing picture or card, not on plain black?",
};

export const PLACE_CHECKS = {
  same_room: "Group the stills that show the same place, from any angle. In each group compare the position of sofa, table, chairs, doors, windows, tree, fireplace and walls. List every difference that turning the camera cannot explain.",
  same_people: "Group the stills by person. List every change of hair colour, age, build, face, clothes or height next to the same neighbours, and every clash with the facts.",
  who_is_there: "In shots of one gathering, who is missing or added from one still to the next without a reason?",
  same_object: "List important objects (doors, table, cake, vehicles) whose shape, colour, size or place changes between stills.",
};

export const CLOSE_CHECKS = {
  hands_tools: "For EACH visible hand, name what it touches and what it should touch. Typing: are the fingertips on the keys, or on the desk beside the keyboard? Stirring: is the hollow of the spoon turned the way a cook would hold it? Drumming: does the stick hit a drum, or a plate? Holding: do the fingers close around the thing?",
  face_change: "Follow EACH person from still to still. Does the same figure turn into someone else: another face, sex, age, hair, beard, build or clothes? Name what changed and between which stills.",
  face_wrong: "Is any face distorted, melted, asymmetrical or frightening at full size? Look at eyes, mouth and jaw of every person.",
};

/** Overlapping windows covering [from, to]; a short tail joins the last window. */
export function planWindows(durationS, { window = 12, overlap = 3, from = 0, to = durationS } = {}) {
  if (!(window > overlap && overlap >= 0)) throw new Error("--window must be larger than --overlap");
  const end = Math.min(to, durationS), out = [];
  if (!(from >= 0 && from < end)) throw new Error("nothing to check between --from and --to");
  for (let s = from; ; s += window - overlap) {
    if (end - (s + window) <= overlap) { out.push({ start: +s.toFixed(3), end: +end.toFixed(3) }); return out; }
    out.push({ start: +s.toFixed(3), end: +(s + window).toFixed(3) });
  }
}

export function parseSrt(text) {
  const t = (x) => { const [h, m, s] = x.replace(",", ".").split(":").map(Number); return h * 3600 + m * 60 + s; };
  return String(text).replace(/\r/g, "").split(/\n\n+/).flatMap((b) => {
    const m = b.match(/(\d+:\d+:\d+[,.]\d+)\s*-->\s*(\d+:\d+:\d+[,.]\d+)[^\n]*\n([\s\S]+)/);
    return m ? [{ start: t(m[1]), end: t(m[2]), text: m[3].replace(/\n/g, " ").trim() }] : [];
  });
}

const RULES = `Use only your own eyes and ears on the attached files. Do NOT use shell tools, ffmpeg or scripts, and read no other file.
Answer EVERY check: go through it item by item before you decide. "pass" needs evidence of what you compared. Use "not_seen" when it does not apply here or you cannot tell. Never invent a defect. Being stylised or painted is not a defect.`;

export function buildWindowPrompt({ durationS, lines, facts }) {
  return `You are checking ${durationS.toFixed(1)} seconds cut out of a longer film. Watch and LISTEN to "clip.mp4". "strip.jpg" shows two frames per second of the same clip, read left to right, top to bottom.
${RULES}
${facts ? `\nFACTS from the maker (true; a clash with them is a defect):\n"""\n${facts}\n"""\n` : ""}
NARRATION in this clip (seconds from the clip's start):
${lines.length ? lines.map((l) => `${l.start.toFixed(1)}-${l.end.toFixed(1)}: ${l.text}`).join("\n") : "(none, or no script supplied)"}

CHECKS:
${Object.entries(WINDOW_CHECKS).map(([k, q]) => `- ${k}: ${q}`).join("\n")}

Reply with ONLY one JSON object. One entry per defect ("fail"), and one entry for each check with none:
{"checks":[{"check":"<name>","verdict":"pass|fail|not_seen","start_s":0.0,"end_s":0.0,"severity":"high|medium|low","evidence":"what you saw or heard, and where"}]}
Times are seconds from the start of THIS clip.`;
}

export function buildPlacesPrompt({ stills, facts }) {
  return `The attached images "sheet-*.jpg" hold one still per shot of a film, in order. Each has its number in the corner. Times:
${stills.map((s) => `#${s.n}: ${s.time.toFixed(1)}s`).join(", ")}
${RULES}
${facts ? `\nFACTS from the maker (true; a clash with them is a defect):\n"""\n${facts}\n"""\n` : ""}
CHECKS:
${Object.entries(PLACE_CHECKS).map(([k, q]) => `- ${k}: ${q}`).join("\n")}

Reply with ONLY one JSON object. One entry per defect ("fail"), and one entry for each check with none:
{"checks":[{"check":"<name>","verdict":"pass|fail|not_seen","stills":[1,2],"severity":"high|medium|low","evidence":"which stills, and what differs"}]}`;
}

export function buildClosePrompt({ stills, facts }) {
  return `The attached images "still-*.jpg" are full-size stills from ONE part of a film, in time order: ${stills.map((s) => `still-${String(s.n).padStart(2, "0")} at ${s.time.toFixed(1)}s`).join(", ")}. Open every one of them.
${RULES}
${facts ? `\nFACTS from the maker (true; a clash with them is a defect):\n"""\n${facts}\n"""\n` : ""}
CHECKS:
${Object.entries(CLOSE_CHECKS).map(([k, q]) => `- ${k}: ${q}`).join("\n")}

Reply with ONLY one JSON object. One entry per defect ("fail"), and one entry for each check with none:
{"checks":[{"check":"<name>","verdict":"pass|fail|not_seen","stills":[1,2],"severity":"high|medium|low","evidence":"which person or hand, in which stills, and what is wrong"}]}`;
}

export function buildMergePrompt(findings) {
  return `Below are possible defects found in one film by several separate looks, so the same defect is often listed many times.
Group the entries that ONE correction would fix (the same person's wrong hair in many shots is one group; two different rooms are two groups). Use every id exactly once. Do not judge, drop or soften anything. Use no tools.
${findings.map((f, i) => `${i}. [${f.start_s}-${f.end_s}s] ${f.check}: ${f.evidence.slice(0, 400)}`).join("\n")}

Reply with ONLY one JSON object: {"groups":[{"title":"the defect in one plain sentence","ids":[0,4]}]}`;
}

/** Groups from the merge reply. An id the model forgot stays as its own line, so nothing is lost. */
export function applyMerge(findings, obj) {
  if (!Array.isArray(obj?.groups)) throw new Error("no groups array");
  const rank = { high: 0, medium: 1, low: 2 }, used = new Set(), out = [];
  const add = (title, ids) => {
    const f = ids.map((i) => findings[i]);
    out.push({ title, severity: f.map((x) => x.severity).sort((a, b) => rank[a] - rank[b])[0], times: f.map((x) => [x.start_s, x.end_s]).sort((a, b) => a[0] - b[0]), checks: [...new Set(f.map((x) => x.check))], findings: ids });
  };
  for (const g of obj.groups) {
    const ids = [...new Set((g.ids ?? []).map(Number))].filter((i) => findings[i] && !used.has(i));
    ids.forEach((i) => used.add(i));
    if (ids.length) add(String(g.title || findings[ids[0]].evidence), ids);
  }
  findings.forEach((f, i) => { if (!used.has(i)) add(f.evidence, [i]); });
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.times[0][0] - b.times[0][0]);
}

/** Validate one reply. Throws when a check is unanswered, so silence never reads as a pass. */
export function normaliseReply(obj, checks, { offset = 0, length = Infinity, stills } = {}) {
  if (!Array.isArray(obj?.checks)) throw new Error("no checks array");
  const rows = obj.checks.filter((c) => c && checks[c.check]);
  const missing = Object.keys(checks).filter((k) => !rows.some((c) => c.check === k));
  if (missing.length) throw new Error(`unanswered checks: ${missing.join(", ")}`);
  return rows.map((c) => {
    if (!["pass", "fail", "not_seen"].includes(c.verdict)) throw new Error(`${c.check}: bad verdict "${c.verdict}"`);
    const r = { check: c.check, verdict: c.verdict, evidence: String(c.evidence ?? "").trim() };
    if (c.verdict !== "fail") return r;
    if (!r.evidence) throw new Error(`${c.check}: fail without evidence`);
    r.severity = ["high", "medium", "low"].includes(c.severity) ? c.severity : "medium";
    if (stills) {
      r.stills = (c.stills ?? []).map(Number).filter((n) => stills.some((s) => s.n === n));
      const times = r.stills.map((n) => stills.find((s) => s.n === n).time);
      r.start_s = times.length ? Math.min(...times) : 0; r.end_s = times.length ? Math.max(...times) : 0;
    } else {
      const clamp = (x) => Math.max(0, Math.min(length, Number(x) || 0));
      r.start_s = +(offset + clamp(c.start_s)).toFixed(1);
      r.end_s = +Math.max(r.start_s, offset + clamp(c.end_s)).toFixed(1);
    }
    return r;
  });
}

const run = (cmd, args, opts = {}) => new Promise((ok, bad) => {
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
  let o = "", e = "";
  p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (e += d));
  p.on("error", bad);
  p.on("close", (c) => (c === 0 ? ok(o + (opts.both ? e : "")) : bad(new Error(`${cmd} exit ${c}: ${(e || o).slice(-300)}`))));
});
const ff = (...args) => run("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args]);

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

async function ask({ dir, prompt, a, parse }) {
  const local = join(process.env.HOME || "", ".local", "bin", "agy");
  const bin = process.env.AGY_BIN || (existsSync(local) ? local : "agy");
  let why = "";
  for (let k = 1; k <= 2; k++) {
    const p = why ? `${prompt}\n\nYour previous reply could not be used (${why}). Reply again with ONLY the complete JSON object.` : prompt;
    try {
      const raw = await run(bin, ["--model", a.model, "-p", p], { cwd: dir, timeout: a.timeout * 1000 });
      writeFileSync(join(dir, `reply.${k}.txt`), raw);
      return parse(extractJson(raw));
    } catch (e) { why = e.message.slice(0, 200); }
  }
  throw new Error(why);
}

function parseArgs(argv) {
  const a = { _: [], window: 12, overlap: 3, jobs: 6, model: "gemini-4-neon-medium", timeout: 240 };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === "--dry-run") a.dry = true;
    else if (["--window", "--overlap", "--jobs", "--timeout", "--from", "--to"].includes(x)) {
      a[x.slice(2)] = Number(argv[++i]);
      if (!Number.isFinite(a[x.slice(2)])) throw new Error(`${x} needs a number`);
    } else if (["--script", "--facts", "--out", "--only", "--model"].includes(x)) a[x.slice(2)] = argv[++i];
    else if (x.startsWith("--")) throw new Error(`unknown option ${x}`);
    else a._.push(x);
  }
  return a;
}

export function toMarkdown(r) {
  const t = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const cell = (s) => s.replace(/\|/g, "/").replace(/\n/g, " ");
  const when = (ts) => ts.slice(0, 4).map(([x]) => t(x)).join(", ") + (ts.length > 4 ? ` +${ts.length - 4}` : "");
  const rows = r.defects.map((d) => `| ${when(d.times)} | ${d.severity} | ${d.checks.join(", ")} | ${cell(d.title)} |`);
  const all = r.findings.map((f) => `- ${t(f.start_s)}-${t(f.end_s)} ${f.check}: ${cell(f.evidence)}`);
  return `# Director check: ${basename(r.video)}\n\n${r.defects.length} possible defects (${r.findings.length} sightings). Look at each one in the film before changing anything.\n${r.missing.length ? `\n**NOT CHECKED:** ${r.missing.join("; ")}\n` : ""}\n| Time | Severity | Check | What |\n|---|---|---|---|\n${rows.join("\n")}\n\n## Every sighting\n\n${all.join("\n")}\n`;
}

export async function main(argv) {
  const a = parseArgs(argv);
  const film = a._[0] && resolve(a._[0]);
  if (!film || !existsSync(film)) { console.error("usage: director-check.mjs <film> [--script film.srt] [--facts facts.md] [--out dir]"); return 1; }
  for (const k of ["script", "facts"]) if (a[k] && !existsSync(a[k])) throw new Error(`--${k}: no such file ${a[k]}`);
  const pr = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", film], { encoding: "utf8" });
  const dur = Number(pr.stdout);
  if (!(dur > 0)) throw new Error("cannot read the film's length");
  const lines = a.script ? parseSrt(readFileSync(a.script, "utf8")) : [];
  if (a.script && !lines.length) throw new Error("--script holds no subtitle lines");
  const facts = a.facts ? readFileSync(a.facts, "utf8").trim() : "";
  if (a.only && !["windows", "close", "places"].includes(a.only)) throw new Error("--only takes windows, close or places");
  const windows = a.only && a.only !== "windows" ? [] : planWindows(dur, { window: a.window, overlap: a.overlap, from: a.from ?? 0, to: a.to ?? dur });
  const clipLines = (w) => lines.filter((l) => l.end > w.start && l.start < w.end).map((l) => ({ ...l, start: l.start - w.start, end: l.end - w.start }));
  if (a.dry) { console.log(`${windows.length} windows\n\n${windows.length ? buildWindowPrompt({ durationS: windows[0].end - windows[0].start, lines: clipLines(windows[0]), facts }) : ""}`); return 0; }

  const out = resolve(a.out || `director-check-${basename(film, extname(film))}`);
  mkdirSync(join(out, "raw"), { recursive: true });
  const rows = [], missing = [];
  const part = async (name, label, fn) => {
    const dir = join(out, "raw", name), done = join(dir, "done.json");
    try {
      if (!existsSync(done)) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); writeFileSync(done, JSON.stringify(await fn(dir))); }
      rows.push(...JSON.parse(readFileSync(done, "utf8")).map((r) => ({ ...r, part: name })));
      console.error(`ok ${label}`);
    } catch (e) { missing.push(`${label} (${e.message.slice(0, 120)})`); console.error(`MISSING ${label}: ${e.message}`); }
  };

  const jobs = windows.map((w) => () => part(`w-${w.start}-${w.end}`, `${w.start}-${w.end}s`, async (dir) => {
    const len = w.end - w.start;
    await ff("-ss", String(w.start), "-t", String(len), "-i", film, "-vf", "scale=-2:720", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "160k", join(dir, "clip.mp4"));
    await ff("-i", join(dir, "clip.mp4"), "-vf", `fps=2,scale=640:-2,tile=4x${Math.max(1, Math.ceil((len * 2) / 4))}`, "-frames:v", "1", "-q:v", "3", join(dir, "strip.jpg"));
    return ask({ dir, a, prompt: buildWindowPrompt({ durationS: len, lines: clipLines(w), facts }), parse: (o) => normaliseReply(o, WINDOW_CHECKS, { offset: w.start, length: len }) });
  }));

  if (!a.only || a.only === "close") {
    for (const w of planWindows(dur, { window: 10, overlap: 1, from: a.from ?? 0, to: a.to ?? dur })) jobs.push(() => part(`c-${w.start}-${w.end}`, `close-up ${w.start}-${w.end}s`, async (dir) => {
      const set = [];
      for (let t = w.start + 0.5; t < w.end; t += 1.25) set.push({ n: set.length + 1, time: t });
      await pool(set, 2, (s) => ff("-ss", s.time.toFixed(3), "-i", film, "-frames:v", "1", "-vf", "scale='min(1920,iw)':-2", "-q:v", "2", join(dir, `still-${String(s.n).padStart(2, "0")}.jpg`)));
      return ask({ dir, a, prompt: buildClosePrompt({ stills: set, facts }), parse: (o) => normaliseReply(o, CLOSE_CHECKS, { stills: set }) });
    }));
  }

  if (!a.only || a.only === "places") {
    const log = await run("ffmpeg", ["-nostdin", "-i", film, "-vf", "scale=320:-2,select='gt(scene,0.2)',showinfo", "-an", "-f", "null", "-"], { both: true });
    const cuts = [0, ...[...log.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])), dur];
    const stills = [];
    for (let i = 1; i < cuts.length; i++) {
      const len = cuts[i] - cuts[i - 1];
      if (len < 0.5) continue;
      const k = Math.max(1, Math.round(len / 6)); // long moving takes hold several views
      for (let j = 0; j < k; j++) stills.push({ n: stills.length + 1, time: cuts[i - 1] + (len * (j + 0.5)) / k });
    }
    const per = 18, step = 12; // overlapping groups, so neighbours are always compared once
    for (let g = 0; g === 0 || g + per - step < stills.length; g += step) {
      const set = stills.slice(g, g + per);
      jobs.push(() => part(`places-${set[0].n}-${set.at(-1).n}`, `stills ${set[0].n}-${set.at(-1).n}`, async (dir) => {
        await pool(set, 3, (s) => ff("-ss", s.time.toFixed(3), "-i", film, "-frames:v", "1", "-vf", `scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:-1:-1,drawtext=text='#${s.n}':x=12:y=12:fontsize=44:fontcolor=white:box=1:boxcolor=black@0.7`, "-q:v", "3", join(dir, `s${String(set.indexOf(s)).padStart(2, "0")}.jpg`)));
        for (let i = 0; i < set.length; i += 6) await ff("-start_number", String(i), "-i", join(dir, "s%02d.jpg"), "-vf", "tile=2x3", "-frames:v", "1", "-q:v", "3", join(dir, `sheet-${i / 6 + 1}.jpg`));
        return ask({ dir, a, prompt: buildPlacesPrompt({ stills: set, facts }), parse: (o) => normaliseReply(o, PLACE_CHECKS, { stills: set }) });
      }));
    }
  }

  await pool(jobs, a.jobs, (j) => j());
  const findings = rows.filter((r) => r.verdict === "fail").sort((x, y) => x.start_s - y.start_s);
  let defects = applyMerge(findings, { groups: [] });
  if (findings.length > 1) {
    const dir = join(out, "raw", "merge");
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    try { defects = await ask({ dir, a, prompt: buildMergePrompt(findings), parse: (o) => applyMerge(findings, o) }); }
    catch (e) { console.error(`repeats not merged: ${e.message}`); }
  }
  const result = { schema: "video-factory/director-check@1", video: film, duration_s: dur, model: a.model, created_at: new Date().toISOString(), parts: jobs.length, missing, defects, findings, answers: rows.length };
  writeFileSync(join(out, "director-check.json"), JSON.stringify(result, null, 2) + "\n");
  writeFileSync(join(out, "director-check.md"), toMarkdown(result));
  console.log(`${defects.length} possible defects (${findings.length} sightings), ${jobs.length - missing.length}/${jobs.length} parts checked -> ${join(out, "director-check.md")}`);
  return missing.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
}
