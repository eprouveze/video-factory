#!/usr/bin/env node
// Optional review backend on the `v2` CLI (v2.video). The default stays scripts/review-server.mjs;
// a project opts in with manifest `review: { backend: "v2", private: bool }`.
//
// usage:
//   node scripts/review-v2.mjs init <project> [--film output/film.mp4]
//   node scripts/review-v2.mjs save <project> --gate "<label>" --summary "<text>" --prompt "<owner words>" ...
//        --model <id> [--resolves <id> ...] [--film output/film.mp4]
//   node scripts/review-v2.mjs push <project> [--owner-approved "<owner's words, verbatim>"]
//   node scripts/review-v2.mjs diff <project>
//   node scripts/review-v2.mjs comments <project> [--json]
//
// Binary: $V2_BIN, else `v2` on PATH, else ~/.local/bin/v2. Missing binary exits 3: use review-server.mjs.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addEvent } from "./lib/telemetry-events.mjs";
import { listShots, listTakes } from "./take-record.mjs";
import { reviewErrors } from "./validate-manifest.mjs";

export const EXIT_NO_BINARY = 3;
export const EXIT_INCOMPLETE = 4;
export const DEFAULT_FILM = "output/film.mp4";
const INSTALL_HELP =
  "v2 CLI not found. Install it from https://github.com/agentnativeinc/v2 (MIT), or set V2_BIN to its path.\n" +
  'Fallback: use the local review server (node scripts/review-server.mjs <project> --gate "<label>").';

export class V2Error extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

// Locate the v2 binary; returns an absolute path or null.
export function findV2(env = process.env) {
  const isFile = (p) => existsSync(p) && statSync(p).isFile();
  if (env.V2_BIN) return isFile(env.V2_BIN) ? resolve(env.V2_BIN) : null;
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const p = join(dir, "v2");
    if (isFile(p)) return p;
  }
  const home = join(env.HOME ?? homedir(), ".local", "bin", "v2");
  return isFile(home) ? home : null;
}

function runV2(project, args, { inherit = false } = {}) {
  const bin = findV2();
  if (!bin) throw new V2Error(INSTALL_HELP, EXIT_NO_BINARY);
  const r = spawnSync(bin, args, {
    cwd: resolve(project),
    encoding: "utf8",
    stdio: inherit
      ? ["inherit", "inherit", "inherit"]
      : ["ignore", "pipe", "pipe"],
  });
  if (r.error) throw new V2Error(`could not run ${bin}: ${r.error.message}`);
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

// ── secrets never go into a prompt, summary or change line (they are uploaded) ──────────
const SECRET_PATTERNS = [
  // Authorization header: the whole value, scheme included (also quoted JSON names/values).
  /\bauthorization\b["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|(?:Bearer|Basic|Token)\s+\S+|\S+)/gi,
  /\b(?:api[_-]?key|access[_-]?key|key|secret|token|password|passwd|auth)\b["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|\S+)/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:sk|pk|rk|xai|fal|key|ghp|gho|ghs|hf)[-_][A-Za-z0-9_-]{12,}/g,
  /\bAKIA[0-9A-Z]{12,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g,
];
export function redact(text) {
  let out = String(text ?? "");
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[REDACTED]");
  return out;
}

// ── manifest ─────────────────────────────────────────────────────────────────────────────
function readManifest(project) {
  const p = join(resolve(project), "manifest.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
}
// Fails closed: an invalid review block (e.g. "private":"yes") never reaches an upload.
export function reviewConfig(manifest) {
  const errs = reviewErrors(manifest?.review);
  if (errs.length) throw new V2Error(`manifest review is invalid: ${errs.join("; ")}`);
  const r = manifest?.review ?? {};
  return { backend: r.backend ?? "local", private: r.private === true };
}

// ── time + change lines ──────────────────────────────────────────────────────────────────
export function fmtTime(ms) {
  const s = Math.max(0, ms) / 1000;
  const m = Math.floor(s / 60);
  const sec = Math.round((s - m * 60) * 10) / 10;
  const whole = Number.isInteger(sec)
    ? String(sec).padStart(2, "0")
    : sec.toFixed(1).padStart(4, "0");
  return `${m}:${whole}`;
}

function sceneSpans(manifest) {
  const spans = new Map();
  let cursor = 0;
  for (const s of manifest.scenes ?? []) {
    const start = s.in_ms ?? cursor;
    const end = s.out_ms ?? start + (s.duration_ms ?? 0);
    spans.set(s.id, [start, end]);
    cursor = end;
  }
  return spans;
}

// One `video` change per shot whose latest usable take has a result file inside the project;
// otherwise a single whole-video change for the render.
export function buildChanges(project, { film = DEFAULT_FILM } = {}) {
  const root = resolve(project);
  const manifest = readManifest(root);
  const spans = sceneSpans(manifest);
  const takesDir = join(root, "takes");
  const changes = [];
  for (const shot of listShots(takesDir)) {
    const usable = listTakes(takesDir, shot).filter(
      (t) => t.verdict === "usable" && t.result_path,
    );
    const take = usable[usable.length - 1];
    if (!take) continue;
    // take-record hashes a relative result against the writer's cwd and stores it as given:
    // try that, then project-relative.
    const rp = take.result_path;
    const abs = (isAbsolute(rp) ? [rp] : [resolve(rp), resolve(root, rp)]).find(
      (c) => existsSync(c) && !relative(root, c).startsWith(".."),
    );
    if (!abs) continue;
    const rel = relative(root, abs);
    const span = spans.get(shot);
    const when =
      span && span[1] > span[0]
        ? `${fmtTime(span[0])}-${fmtTime(span[1])} `
        : "";
    // only the description is redacted: the path must stay the real file
    changes.push(
      `${when}video ${rel}: ${redact(`shot ${shot} take ${take.take} (${take.model})`)}`,
    );
  }
  if (!changes.length) {
    if (!existsSync(resolve(root, film)))
      throw new V2Error(
        `no take results and no film at ${film}: render before saving`,
      );
    changes.push(`video ${film}: full render`);
  }
  return changes;
}

// ── subcommands ──────────────────────────────────────────────────────────────────────────
export function init(project, { film = DEFAULT_FILM } = {}) {
  const root = resolve(project);
  reviewConfig(readManifest(root));
  if (!existsSync(join(root, ".v2"))) {
    const r = runV2(root, ["init"]);
    if (r.status !== 0)
      throw new V2Error(`v2 init failed: ${(r.stderr || r.stdout).trim()}`);
  }
  const cfgPath = join(root, ".v2", "config.json");
  const cfg = existsSync(cfgPath)
    ? JSON.parse(readFileSync(cfgPath, "utf8"))
    : { assemble: "" };
  cfg.render = film;
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
  return cfg;
}

export function buildSaveArgs(
  project,
  { gate, summary, prompts = [], model, resolves = [], film = DEFAULT_FILM },
) {
  reviewConfig(readManifest(project));
  if (!summary) throw new V2Error("save: --summary is required");
  if (!prompts.length)
    throw new V2Error(
      "save: at least one --prompt (the owner's words) is required",
    );
  if (!model) throw new V2Error("save: --model is required");
  const title = redact(gate ? `${gate}: ${summary}` : summary);
  const args = ["save", "-m", title];
  for (const p of prompts) args.push("--prompt", redact(p));
  args.push("--model", model);
  args.push("--render", film); // else v2 selects the configured render, which may not exist
  for (const c of buildChanges(project, { film })) args.push("--change", c);
  for (const id of resolves) args.push("--resolves", id);
  return args;
}

export function save(project, opts) {
  const r = runV2(project, buildSaveArgs(project, opts));
  if (r.status !== 0)
    throw new V2Error(`v2 save failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

export function push(project, { ownerApproved } = {}, now = new Date()) {
  const cfg = reviewConfig(readManifest(project));
  const words = (ownerApproved ?? "").trim();
  if (cfg.private && !words) {
    throw new V2Error(
      "push refused: this project is private (manifest review.private). Uploading needs the owner's approval: " +
        'ask them, then pass --owner-approved "<their words, verbatim>". Until then use `diff` (local, nothing uploads).',
    );
  }
  if (cfg.private) {
    addEvent(project, {
      kind: "approval",
      at: now.toISOString(),
      source: "review-v2",
      note: `v2 push approved by owner: "${redact(words)}"`,
    });
  }
  const r = runV2(project, ["push"]);
  if (r.status !== 0)
    throw new V2Error(`v2 push failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

export function diff(project) {
  const r = runV2(project, ["diff"], { inherit: true });
  return r.status;
}

// `v2 comments` has no machine-readable flag. Real shape (v0.12.4, cmd/v2/comments.go):
//   "N open comment(s). Times are in that version's video. ..."
//   "<id> on v<N> at <time>: <text>"                              the user's own comment
//   "<id> on v<N> at <time>, from <who> (not the user: ...): <text>"  someone else's; label before the text
//   "  reply from <who>[ (not the user: ...)]: <text>"            indented replies
//   "  drawing: <path> (that frame, ...)"                         optional
// <time> is M:SS[.ff] or H:MM:SS[.ff]. from_owner is false for anything labelled "not the user".
const HEADER =
  /^([A-Za-z0-9]+) on (v\d+) at (\d+:\d{2}(?::\d{2})?(?:\.\d+)?)(?:, from (.+?) \(not the user[^)]*\))?:\s*(.*)$/;
export function parseComments(out) {
  const comments = [];
  let cur = null;
  let afterBlank = true;
  for (const raw of String(out ?? "").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const t = line.trim();
    if (!t) {
      afterBlank = true;
      continue;
    }
    const wasBlank = afterBlank;
    afterBlank = false;
    if (
      /^no open comments/i.test(t) ||
      /^\d+ open comment/i.test(t) ||
      /^After saving, run /i.test(t)
    )
      continue;
    const indented = /^\s/.test(line);
    const draw = t.match(/^drawing:\s*(\S+)/i);
    if (draw && cur) {
      cur.drawing = draw[1];
      continue;
    }
    const rep = indented && t.match(/^reply from (.+?)(\s*\(not the user[^)]*\))?:\s*(.*)$/i);
    if (rep && cur) {
      cur.replies.push({
        from: rep[1].trim(),
        text: rep[3],
        ...(rep[2] ? { from_owner: false } : {}),
      });
      continue;
    }
    const m = !indented && t.match(HEADER);
    if (m) {
      cur = {
        id: m[1],
        version: m[2],
        time: m[3],
        text: m[5],
        from_owner: m[4] == null,
        replies: [],
      };
      if (m[4] != null) cur.by = m[4].trim();
      comments.push(cur);
    } else if (cur && (indented || !wasBlank)) {
      cur.text += `\n${t}`; // continuation of a multi-line comment
    }
  }
  return comments.map(({ replies, ...c }) =>
    replies.length ? { ...c, replies } : c,
  );
}

// { comments, warnings, incomplete }: v2 prints a warning to stderr (and still exits 0) when it
// could not read the remote comments, so an empty list is only "confirmed empty" without one.
export function commentsResult(project) {
  const r = runV2(project, ["comments"]);
  if (r.status !== 0)
    throw new V2Error(`v2 comments failed: ${(r.stderr || r.stdout).trim()}`);
  const warnings = r.stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  return {
    comments: parseComments(r.stdout),
    warnings,
    incomplete: warnings.length > 0,
  };
}

export function comments(project) {
  return commentsResult(project).comments;
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const multi = new Set(["prompt", "resolves"]);
  const o = { _: [], prompt: [], resolves: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[++i];
      if (v == null) throw new V2Error(`--${k} needs a value`, 2);
      if (multi.has(k)) o[k].push(v);
      else o[k.replace(/-/g, "_")] = v;
    } else o._.push(a);
  }
  return o;
}

export function main(argv) {
  const [cmd, ...rest] = argv;
  const o = parseArgs(rest);
  const project = o._[0];
  if (!cmd || !project)
    throw new V2Error(
      "usage: review-v2.mjs <init|save|push|diff|comments> <project> [options]",
      2,
    );
  const film = o.film ?? DEFAULT_FILM;
  switch (cmd) {
    case "init":
      init(project, { film });
      return `v2 project ready: ${resolve(project)} (render ${film})`;
    case "save":
      return save(project, {
        gate: o.gate,
        summary: o.summary,
        prompts: o.prompt,
        model: o.model,
        resolves: o.resolves,
        film,
      });
    case "push":
      return push(project, { ownerApproved: o.owner_approved });
    case "diff":
      process.exitCode = diff(project);
      return "";
    case "comments": {
      const { comments: list, warnings, incomplete } = commentsResult(project);
      if (incomplete) {
        for (const w of warnings) process.stderr.write(`review-v2: ${w}\n`);
        process.exitCode = EXIT_INCOMPLETE; // the list may be short: not a confirmed result
      }
      if (o.json) return JSON.stringify(list, null, 2);
      if (!list.length)
        return incomplete
          ? "no comments found, but the list is INCOMPLETE (see warning)"
          : "no open comments";
      return list
        .map(
          (c) =>
            `${c.id}  ${c.version}  ${c.time}  ${c.text}${c.from_owner ? "" : `  (not from the owner${c.by ? `: ${c.by}` : ""})`}${c.drawing ? `\n  drawing: ${c.drawing}` : ""}`,
        )
        .join("\n");
    }
    default:
      throw new V2Error(`unknown subcommand: ${cmd}`, 2);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const out = main(process.argv.slice(2));
    if (out) process.stdout.write(out + "\n");
  } catch (e) {
    process.stderr.write(`review-v2: ${e.message}\n`);
    process.exit(e.code ?? 1);
  }
}
