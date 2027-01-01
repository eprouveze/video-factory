#!/usr/bin/env node
// Per-project telemetry, computed from raw logs only. Nothing here is self-reported by an agent:
// tokens and models come from harness transcripts, paid spend and yield from take records, and
// human events from an append-only file the operator writes with `event add` / `time add`.
// Same inputs + same rules file = byte-identical facts.jsonl, summary.json and table: `run`
// never reads the clock, never uses randomness, and sorts everything it emits.
//
// usage (full list of flags: --help, and docs/telemetry.md):
//   node scripts/telemetry.mjs run --project <dir> [--rules <file>] [--out <dir>] [--from <ISO>] [--to <ISO>]
//   node scripts/telemetry.mjs event add --project <dir> --kind <kind> ...
//   node scripts/telemetry.mjs event import --project <dir> --file events.jsonl
//   node scripts/telemetry.mjs time add --project <dir> --minutes N --what "..." [--category decide|correct|chores]
//   node scripts/telemetry.mjs qc --project <dir>      loudness, black and freeze frames of the final video
//   node scripts/telemetry.mjs edl --project <dir>     seconds generated against seconds kept in the cut
//   node scripts/telemetry.mjs compare <summary-A.json> <summary-B.json>
// Schema of the rules file and of every output: docs/telemetry.md
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listShots, listTakes, pluginSha, REASONS } from "./take-record.mjs";
import {
  addEvent, creativity, EVENT_KINDS, importEvents, orderEvents, overlapMs, quality, reviewIntervals,
} from "./lib/telemetry-events.mjs";
import {
  backwardCascade, DEFAULT_EDIT_TOOLS, edlSurvival, effortKpis, humanSplit, probeDuration, renderQc,
} from "./lib/telemetry-kpis.mjs";

export { addEvent, EVENT_KINDS, importEvents };

export const TOKEN_FIELDS = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "thinking_tokens",
];
const DEFAULT_IDLE_CAP_MIN = 15;
export const TIME_CATEGORIES = ["decide", "correct", "chores"];
// Older lines carry no origin field: a user line that starts like this was written by the
// harness or by another agent, not typed by a person. The first list starts new work.
const TRIGGER_PREFIXES = [
  "<task-notification",
  "<teammate-message",
  "<cross-session-message",
];
const HARNESS_PREFIXES = [
  "<local-command-stdout",
  "<system-reminder",
  "[Request interrupted",
];

// T3 Code sends every message, typed or automatic, with the same "sdk" origin: only the text
// tells its own notices from what a person typed.
const T3_NOTICES = [
  /^\[T3 Code: /,
  /^Delegated task\b/,
  /^Update on pull request #\d+ \(https?:/,
  /^Pull request #\d+ \(https?:/,
  /^Note: Stop on this thread also stopped/,
  /^Another Claude session sent a message:/,
  /^The thread you launched, \[[^\n]*\]\(t3-thread:/,
  /^Continue where you left off\. Your last turn was cut short/,
  /^Note: the T3 server restarted/,
];
// A restart note can be put in front of the message it held back: that message decides.
const isT3Notice = (text) => {
  const mark = "\n\nUser message:\n";
  const at = text.startsWith("Note: the T3 server restarted") ? text.indexOf(mark) : -1;
  const body = at < 0 ? text : text.slice(at + mark.length);
  return T3_NOTICES.some((p) => p.test(body));
};
// Tools whose result is a person's answer: the time before it is not AI work.
const DIALOG_TOOLS = ["AskUserQuestion", "ExitPlanMode"];

const USAGE = `usage: node scripts/telemetry.mjs <run|event add|event import|time add|qc|edl|compare> [options]
  run      --project DIR [--rules FILE] [--out DIR] [--claude ROOT ...] [--mirror ROOT ...]
           [--codex ROOT ...] [--takes DIR ...] [--from ISO] [--to ISO] [--host NAME] [--home DIR]
           [--edl FILE] [--plugin-sha SHA] [--quiet]
           reads <project>/telemetry/rules.json, writes facts.jsonl + summary.json next to it and
           prints the totals table. Source roots default to ~/.claude/projects, ~/.lex/transcripts
           and ~/.codex/sessions; pass "none" to switch one off.
  event add --project DIR --kind KIND [--at ISO] [--source TEXT] ..., by kind:
           correction|rejection|approval|gate|waiting  --note TEXT [--gate LABEL]
           idea     --element NAME --origin human|ai-chosen|human-seeded-ai-developed|ai-seeded-human-developed|real-system|dropped
                    --proposer human|ai|real-system --labelled-by human|agent --source TEXT
                    [--options-offered N] [--surprise] [--supersedes ELEMENT] [--dropped-origin ORIGIN]
           review   --artifact ID --start ISO --end ISO
           quality  --artifact ID --score 1-5 [--gate LABEL]      (a person's tap; labelled_by is human)
  event import --project DIR --file FILE.jsonl    the same fields, one JSON object per line, all validated first
  time add  --project DIR --minutes N --what TEXT [--at ISO] [--category decide|correct|chores]
  qc       --project DIR [--video FILE]    writes telemetry/render-qc.json (needs ffmpeg)
  edl      --project DIR [--edl FILE]      prints seconds generated vs kept, per shot and per take
  compare  A/summary.json B/summary.json     print every number of A next to B with the difference
`;

// ── small deterministic helpers ─────────────────────────────────────────────────────────
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const secs = (ms) => Math.round(ms) / 1000;
const ratio = (a, b) => (b ? Math.round((a / b) * 1e4) / 1e4 : null);
const usd = (micro) => Math.round(micro / 100) / 1e4;
const iso = (ms) => new Date(ms).toISOString();
const zeroTokens = () => Object.fromEntries(TOKEN_FIELDS.map((f) => [f, 0]));
const addTokens = (into, from) => {
  for (const f of TOKEN_FIELDS) into[f] += from[f] || 0;
  return into;
};
const int = (v) =>
  Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0;

function* readLines(path) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let rest = null;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      const chunk = rest
        ? Buffer.concat([rest, buf.subarray(0, n)])
        : Buffer.from(buf.subarray(0, n));
      let start = 0;
      let nl;
      while ((nl = chunk.indexOf(10, start)) !== -1) {
        yield chunk.toString("utf8", start, nl);
        start = nl + 1;
      }
      rest = start < chunk.length ? chunk.subarray(start) : null;
    }
    if (rest?.length) yield rest.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function readJsonl(path) {
  if (!existsSync(path)) return [];
  const out = [];
  for (const line of readLines(path)) {
    if (!line.trim()) continue;
    out.push(JSON.parse(line));
  }
  return out;
}

// A host directory of a mirror is often a symlink to a mounted bucket: follow it.
function isDir(e, parent) {
  if (e.isDirectory()) return true;
  if (!e.isSymbolicLink()) return false;
  try {
    return statSync(join(parent, e.name)).isDirectory();
  } catch {
    return false;
  }
}

function walkJsonl(dir, out = []) {
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    cmp(a.name, b.name),
  );
  for (const e of entries) {
    if (e.isDirectory()) {
      if (e.name !== "tool-results") walkJsonl(join(dir, e.name), out);
    } else if (e.isFile() && e.name.endsWith(".jsonl"))
      out.push(join(dir, e.name));
  }
  return out;
}

// ── rules ───────────────────────────────────────────────────────────────────────────────
// Keys that start with "//" are comments and are dropped, at any depth.
function stripComments(v) {
  if (Array.isArray(v)) return v.map(stripComments);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .filter(([k]) => !k.startsWith("//"))
        .map(([k, x]) => [k, stripComments(x)]),
    );
  }
  return v;
}

const strList = (v, label) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x))
    throw new Error(`${label} must be a list of non-empty strings`);
  return v;
};

function parseTime(v, label) {
  if (v == null || v === "") return null;
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) throw new Error(`${label} is not an ISO time: ${v}`);
  return ms;
}

export function loadRules(file, { home = homedir() } = {}) {
  const bytes = readFileSync(file);
  const raw = stripComments(JSON.parse(bytes.toString("utf8")));
  const paths = (list) =>
    list.flatMap((p) => {
      const clean = p.length > 1 ? p.replace(/\/+$/, "") : p;
      return clean.startsWith("~/")
        ? [clean, join(home, clean.slice(2))]
        : [clean];
    });
  const a = raw.attribution ?? {};
  const attribution = {
    path_prefixes: paths(strList(a.path_prefixes, "attribution.path_prefixes")),
    repos: strList(a.repos, "attribution.repos"),
    branches: strList(a.branches, "attribution.branches"),
    ids: strList(a.ids, "attribution.ids"),
  };
  if (!Object.values(attribution).some((l) => l.length))
    throw new Error("rules: attribution needs at least one matcher");
  const classOrder = strList(raw.class_order, "class_order");
  if (!classOrder.length) throw new Error("rules: class_order is required");
  if (!classOrder.includes(raw.default_class))
    throw new Error("rules: default_class must be one of class_order");
  if (!Array.isArray(raw.classes))
    throw new Error("rules: classes must be a list");
  const classes = raw.classes.map((c, i) => {
    if (!classOrder.includes(c.class))
      throw new Error(`rules: classes[${i}].class must be one of class_order`);
    const rule = {
      name: c.name ?? `${c.class}#${i + 1}`,
      class: c.class,
      tools: strList(c.tools, `classes[${i}].tools`),
      contains: strList(c.contains, `classes[${i}].contains`),
      path_prefixes: paths(
        strList(c.path_prefixes, `classes[${i}].path_prefixes`),
      ),
      ids: strList(c.ids, `classes[${i}].ids`),
      cwd_prefixes: paths(
        strList(c.cwd_prefixes, `classes[${i}].cwd_prefixes`),
      ),
    };
    if (
      !rule.tools.length &&
      !rule.contains.length &&
      !rule.path_prefixes.length &&
      !rule.ids.length &&
      !rule.cwd_prefixes.length
    ) {
      throw new Error(`rules: classes[${i}] has no matcher`);
    }
    return rule;
  });
  const cap = raw.idle_cap_minutes ?? DEFAULT_IDLE_CAP_MIN;
  if (!Number.isFinite(cap) || cap < 0)
    throw new Error("rules: idle_cap_minutes must be a number >= 0");
  return {
    name: raw.name ?? null,
    window: {
      from: parseTime(raw.window?.from, "window.from"),
      to: parseTime(raw.window?.to, "window.to"),
    },
    idle_cap_ms: Math.round(cap * 60000),
    attribution,
    class_order: classOrder,
    default_class: raw.default_class,
    classes,
    dropped: paths(strList(raw.dropped, "dropped")),
    takes_dirs: strList(raw.takes_dirs, "takes_dirs"),
    final_video: typeof raw.final_video === "string" ? raw.final_video : null,
    edl: typeof raw.edl === "string" ? raw.edl : null,
    shot_elements: Object.fromEntries(
      Object.entries(raw.shot_elements ?? {}).map(([k, v]) => [k, strList(v, `shot_elements.${k}`)]),
    ),
    phases: (raw.phases ?? []).map((ph, i) => ({
      name: String(ph.name ?? `phase-${i + 1}`),
      gate: ph.gate != null ? String(ph.gate) : null,
      artifacts: paths(strList(ph.artifacts, `phases[${i}].artifacts`)),
    })),
    edit_tools: raw.edit_tools ? strList(raw.edit_tools, "edit_tools") : DEFAULT_EDIT_TOOLS,
    qc: raw.qc && typeof raw.qc === "object" ? raw.qc : {},
    targets: Object.fromEntries(
      Object.entries(raw.targets ?? {}).filter(([, v]) => typeof v === "number" && Number.isFinite(v)),
    ),
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

const underPath = (p, prefix) =>
  p === prefix || p.startsWith(prefix.endsWith("/") ? prefix : prefix + "/");
const globMatch = (pattern, value) =>
  pattern.endsWith("*")
    ? value.startsWith(pattern.slice(0, -1))
    : value === pattern;

// Why a turn belongs to the project: the first matcher that hits, in a fixed order.
function attributionOf(turn, rules) {
  const a = rules.attribution;
  for (const cwd of turn.cwds) {
    for (const p of a.path_prefixes) if (underPath(cwd, p)) return `cwd:${p}`;
    for (const r of a.repos)
      if (cwd.split("/").includes(r.split("/").pop())) return `repo:${r}`;
  }
  for (const r of a.repos) if (turn.repoText.includes(r)) return `repo:${r}`;
  for (const b of turn.branches)
    for (const pat of a.branches) if (globMatch(pat, b)) return `branch:${pat}`;
  for (const resp of turn.responses) {
    for (const tool of resp.tools) {
      for (const p of a.path_prefixes)
        if (tool.text.includes(p)) return `path:${p}`;
      for (const r of a.repos) if (tool.text.includes(r)) return `repo:${r}`;
      for (const id of a.ids) if (tool.text.includes(id)) return `id:${id}`;
    }
  }
  return null;
}

function classOfTool(tool, cwd, rules) {
  for (const rule of rules.classes) {
    if (rule.tools.length && !rule.tools.some((t) => globMatch(t, tool.name)))
      continue;
    const textual =
      rule.contains.length +
      rule.path_prefixes.length +
      rule.ids.length +
      rule.cwd_prefixes.length;
    if (!textual) return { class: rule.class, rule: rule.name };
    if (
      rule.contains.some((s) => tool.text.includes(s)) ||
      rule.path_prefixes.some((s) => tool.text.includes(s)) ||
      rule.ids.some((s) => tool.text.includes(s)) ||
      (cwd && rule.cwd_prefixes.some((s) => underPath(cwd, s)))
    )
      return { class: rule.class, rule: rule.name };
  }
  return { class: rules.default_class, rule: "default" };
}

// Class of each response in one turn. With tool calls: the majority class, ties broken by
// class_order. Without: the turn's most recent classified response, else its first, else the default.
function classifyTurn(turn, rules) {
  for (const resp of turn.responses) {
    if (!resp.tools.length) continue;
    const votes = new Map();
    for (const tool of resp.tools) {
      const c = classOfTool(tool, resp.cwd, rules);
      const v = votes.get(c.class) ?? { n: 0, rule: c.rule };
      v.n += 1;
      votes.set(c.class, v);
    }
    let best = null;
    for (const cls of rules.class_order) {
      const v = votes.get(cls);
      if (v && (!best || v.n > best.n))
        best = { class: cls, n: v.n, rule: v.rule };
    }
    resp.class = best.class;
    resp.class_rule = best.rule;
    resp.rework =
      rules.dropped.length > 0 &&
      resp.tools.every((t) => rules.dropped.some((d) => t.text.includes(d)));
  }
  const first = turn.responses.find((r) => r.tools.length);
  let recent = null;
  for (const resp of turn.responses) {
    if (resp.tools.length) {
      recent = resp;
      continue;
    }
    const src = recent ?? first;
    resp.class = src ? src.class : rules.default_class;
    resp.class_rule = recent
      ? "inherit-previous"
      : first
        ? "inherit-first"
        : "default";
    resp.rework = false;
  }
}

// ── parsers: every harness is reduced to the same event list ────────────────────────────
// event = { ts, kind: "human" | "answer" | "trigger" | "response" | "other", cwd, branch, resp? }
const inWindow = (ts, win) =>
  (win.from == null || ts >= win.from) && (win.to == null || ts < win.to);

function userKind(o, text) {
  if (o.isCompactSummary) return "other";
  const origin =
    o.origin?.kind ??
    o.turnOrigin ??
    (o.promptSource === "system" ? "system" : null);
  const viaT3 = origin === "sdk" && o.entrypoint === "t3-code";
  if (origin && origin !== "human" && !viaT3) return "trigger";
  if (o.isMeta) return "other";
  if (origin === "human") return "human";
  if (viaT3 && isT3Notice(text)) return "trigger";
  if (TRIGGER_PREFIXES.some((p) => text.startsWith(p))) return "trigger";
  return HARNESS_PREFIXES.some((p) => text.startsWith(p)) ? "other" : "human";
}

// A dialog that failed (bad input, a timeout) was not answered; a refusal was.
const answered = (block) =>
  block.is_error !== true ||
  /denied by user|user (doesn't|does not|didn't|did not) want|user rejected/i.test(
    JSON.stringify(block.content ?? ""),
  );

function parseClaude(file, { harness, host, win, subagent }) {
  const base = basename(file, ".jsonl");
  const s = {
    harness,
    host,
    file,
    session: base,
    subagent,
    agent: subagent ? base : null,
    link: null,
    events: [],
    repoText: "",
    mergedLines: 0,
  };
  const responses = new Map();
  const dialogs = new Set(); // tool_use ids that wait for a person
  let lineNo = 0;
  let sessionSeen = false;
  for (const line of readLines(file)) {
    lineNo += 1;
    if (!line.includes('"timestamp"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(o.timestamp);
    if (Number.isNaN(ts) || !inWindow(ts, win)) continue;
    if (!sessionSeen && typeof o.sessionId === "string") {
      s.session = o.sessionId;
      sessionSeen = true;
    }
    const ev = {
      ts,
      kind: "other",
      cwd: typeof o.cwd === "string" ? o.cwd : null,
      branch: typeof o.gitBranch === "string" ? o.gitBranch : null,
      // Only model and tool traffic proves the loop was running; hook and bookkeeping
      // lines can be written hours later, when a session is reopened.
      active: o.type === "assistant" || o.type === "user",
    };
    const msg = o.message;
    if (o.type === "assistant" && msg && typeof msg === "object") {
      if (msg.model === "<synthetic>") continue;
      const hasId = msg.id != null || o.requestId != null;
      const key = hasId
        ? `${msg.id ?? ""}|${o.requestId ?? ""}`
        : `${harness}:${base}#${lineNo}`;
      let resp = responses.get(key);
      if (!resp) {
        resp = {
          key,
          global: hasId,
          ts,
          model:
            typeof msg.model === "string" && msg.model ? msg.model : "unknown",
          usage: zeroTokens(),
          usageReported: false,
          version: typeof o.version === "string" ? o.version : null,
          tools: [],
          toolIds: new Set(),
          cwd: ev.cwd,
          sidechain: subagent || o.isSidechain === true,
        };
        responses.set(key, resp);
        ev.kind = "response";
        ev.resp = resp;
      } else s.mergedLines += 1;
      const u = msg.usage;
      if (u && typeof u === "object") {
        resp.usageReported = true;
        const seen = {
          input_tokens: int(u.input_tokens),
          output_tokens: int(u.output_tokens),
          cache_read_input_tokens: int(u.cache_read_input_tokens),
          cache_creation_input_tokens: int(u.cache_creation_input_tokens),
          thinking_tokens: int(u.output_tokens_details?.thinking_tokens),
        };
        // One response is written once per content block; a later line can carry a larger count.
        for (const f of TOKEN_FIELDS)
          resp.usage[f] = Math.max(resp.usage[f], seen[f]);
      }
      for (const block of Array.isArray(msg.content) ? msg.content : []) {
        if (block?.type !== "tool_use") continue;
        if (block.id != null) {
          if (resp.toolIds.has(block.id)) continue;
          resp.toolIds.add(block.id);
          if (DIALOG_TOOLS.includes(block.name)) dialogs.add(block.id);
        }
        resp.tools.push({
          name: String(block.name ?? ""),
          text: `${block.name ?? ""} ${JSON.stringify(block.input ?? null)}`,
        });
      }
    } else if (
      o.type === "user" &&
      msg &&
      typeof msg === "object" &&
      !subagent &&
      o.isSidechain !== true
    ) {
      const c = msg.content;
      const blocks = Array.isArray(c) ? c : [];
      const typed =
        typeof c === "string" || blocks.some((b) => b?.type !== "tool_result");
      if (typed) {
        const text =
          typeof c === "string"
            ? c
            : String(blocks.find((b) => b?.type === "text")?.text ?? "");
        ev.kind = userKind(o, text.trimStart());
      } else {
        const reply = blocks.find((b) => dialogs.has(b.tool_use_id));
        if (reply) ev.kind = answered(reply) ? "answer" : "trigger";
      }
    }
    s.events.push(ev);
  }
  if (subagent) {
    const meta = join(dirname(file), `${base}.meta.json`);
    if (existsSync(meta)) {
      try {
        s.link = JSON.parse(readFileSync(meta, "utf8")).toolUseId ?? null;
      } catch {
        s.link = null;
      }
    }
  }
  return s;
}

// Codex rollout: one `token_usage_record` per model response (older files only have
// `event_msg/token_count`, which repeats, so a count whose running total did not move is skipped).
// A response owns the tool calls written since the previous one. input_tokens includes the cached part.
function parseCodex(file, { host, win }) {
  const s = {
    harness: "codex",
    host,
    file,
    session: basename(file, ".jsonl"),
    subagent: false,
    agent: null,
    link: null,
    events: [],
    repoText: "",
    mergedLines: 0,
  };
  const rows = [];
  for (const line of readLines(file)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* a torn last line is not data */
    }
  }
  const hasRecords = rows.some((o) => o.type === "token_usage_record");
  let model = "unknown";
  let cwd = null;
  let branch = null;
  let pending = [];
  let lastTotal = null;
  let n = 0;
  for (const o of rows) {
    const p = o.payload && typeof o.payload === "object" ? o.payload : {};
    if (o.type === "session_meta") {
      s.session = p.id ?? p.session_id ?? s.session;
      s.version = typeof p.cli_version === "string" ? p.cli_version : null;
      cwd = p.cwd ?? cwd;
      branch = p.git?.branch ?? branch;
      s.repoText = String(p.git?.repository_url ?? "");
    } else if (o.type === "turn_context") {
      model = p.model ?? model;
      cwd = p.cwd ?? cwd;
    }
    const ts = Date.parse(o.timestamp);
    if (Number.isNaN(ts) || !inWindow(ts, win)) continue;
    const ev = { ts, kind: "other", cwd, branch, active: true };
    if (
      o.type === "response_item" &&
      ["function_call", "custom_tool_call", "local_shell_call"].includes(p.type)
    ) {
      const body = p.arguments ?? p.input ?? p.action ?? null;
      pending.push({
        name: String(p.name ?? p.type),
        text: `${p.name ?? p.type} ${typeof body === "string" ? body : JSON.stringify(body)}`,
      });
    } else if (o.type === "event_msg" && p.type === "task_started") {
      const trigger = p.turn_attribution?.turn_trigger ?? null;
      ev.kind = trigger === "exec" ? "trigger" : "human";
      ev.turnStart = true;
    }
    let u = null;
    if (hasRecords && o.type === "token_usage_record") u = p.usage ?? null;
    else if (
      !hasRecords &&
      o.type === "event_msg" &&
      p.type === "token_count" &&
      p.info
    ) {
      const total = JSON.stringify(p.info.total_token_usage ?? null);
      if (total !== lastTotal) u = p.info.last_token_usage ?? null;
      lastTotal = total;
    }
    if (u) {
      n += 1;
      const cached = int(u.cached_input_tokens);
      ev.kind = "response";
      ev.resp = {
        key: `codex|${s.session}|${p.response_id ?? n}`,
        global: true,
        ts,
        model,
        usageReported: true,
        usage: {
          input_tokens: Math.max(0, int(u.input_tokens) - cached),
          output_tokens: int(u.output_tokens),
          cache_read_input_tokens: cached,
          cache_creation_input_tokens: int(u.cache_write_input_tokens),
          thinking_tokens: int(u.reasoning_output_tokens),
        },
        tools: pending,
        toolIds: new Set(),
        cwd,
        version: s.version ?? null,
        sidechain: false,
      };
      pending = [];
    }
    s.events.push(ev);
  }
  return s;
}

// A turn starts at a human message and runs to the next one. Inside it, a harness trigger
// (background-task notice, scheduler, peer message) opens a new segment: AI time is the sum of
// the segments, and the silence before a trigger is reported as idle, not as work.
function buildTurns(s) {
  const turns = [];
  let cur = null;
  const open = (ev, human) => {
    cur = {
      session: s.session,
      start: ev.ts,
      end: ev.ts,
      human,
      segments: [{ start: ev.ts, end: ev.ts, steps: [ev.ts] }],
      cwds: [],
      branches: [],
      responses: [],
      repoText: s.repoText,
      attr: null,
      toolCalls: 0,
    };
    turns.push(cur);
  };
  for (const ev of s.events) {
    const preamble = cur && cur.implicit && !cur.responses.length;
    if (ev.turnStart && preamble) {
      // session header lines before the first declared turn belong to that turn
      cur.implicit = false;
      cur.human = ev.kind === "human";
    } else if (ev.kind === "human" || (ev.turnStart && cur))
      open(ev, ev.kind === "human");
    else if (!cur) {
      if (!ev.active) continue;
      open(ev, false);
      cur.implicit = true;
    } else if (ev.kind === "trigger" || ev.kind === "answer")
      cur.segments.push({
        start: ev.ts,
        end: ev.ts,
        steps: [ev.ts],
        answer: ev.kind === "answer",
      });
    const seg = cur.segments[cur.segments.length - 1];
    if (ev.active && ev.ts > seg.end) {
      seg.end = ev.ts;
      seg.steps.push(ev.ts);
    }
    if (ev.active && ev.ts > cur.end) cur.end = ev.ts;
    if (ev.cwd && !cur.cwds.includes(ev.cwd)) cur.cwds.push(ev.cwd);
    if (ev.branch && !cur.branches.includes(ev.branch))
      cur.branches.push(ev.branch);
    if (ev.resp) {
      cur.responses.push(ev.resp);
      cur.toolCalls += ev.resp.tools.length;
    }
  }
  const used = new Map();
  for (const t of turns) {
    const id = `${s.session}@${iso(t.start)}`;
    const n = used.get(id) ?? 0;
    used.set(id, n + 1);
    t.id = n ? `${id}#${n + 1}` : id;
  }
  return turns;
}

// A chat tool that resumes a session can copy its history into a new transcript, with the same
// timestamps and response ids. Sessions that share a response are one family; analyze() counts
// each stretch of time once per family, and what each copy did on its own in full.
function familyOf(mains) {
  const parent = new Map(mains.map((s) => [s, s]));
  const root = (s) => {
    while (parent.get(s) !== s) s = parent.get(s);
    return s;
  };
  const holder = new Map(); // response id -> first session that has it
  for (const s of mains)
    for (const t of s.turns)
      for (const r of t.responses) {
        if (!r.global) continue;
        if (holder.has(r.key)) parent.set(root(s), root(holder.get(r.key)));
        else holder.set(r.key, s);
      }
  return root;
}

// ── collection ──────────────────────────────────────────────────────────────────────────
function collectSessions(sources, rules, win) {
  const sessions = [];
  const owner = new Map(); // file identity -> index of the root that supplied it first
  let root = 0;
  const fresh = (f) => win.from == null || statSync(f).mtimeMs >= win.from;
  const take = (identity) => {
    if (owner.has(identity) && owner.get(identity) !== root) return false;
    owner.set(identity, root);
    return true;
  };
  const claudeTree = (dir, host, harness) => {
    for (const f of walkJsonl(dir)) {
      const subagent = f.split("/").includes("subagents");
      const identity = `${harness}:${subagent ? basename(dirname(dirname(f))) + "/" : ""}${basename(f)}`;
      if (!fresh(f) || !take(identity)) continue;
      sessions.push(parseClaude(f, { harness, host, win, subagent }));
    }
  };
  for (const dir of sources.claude) {
    claudeTree(dir, sources.host, "claude-code");
    root += 1;
  }
  for (const dir of sources.mirror) {
    if (!existsSync(dir)) continue;
    for (const h of readdirSync(dir, { withFileTypes: true })
      .filter((e) => isDir(e, dir))
      .map((e) => e.name)
      .sort(cmp)) {
      claudeTree(join(dir, h, "claude"), h, "claude-code");
      claudeTree(join(dir, h, "agy-converted"), h, "agy");
      root += 1;
    }
  }
  for (const dir of sources.codex) {
    for (const f of walkJsonl(dir)) {
      if (!fresh(f) || !take(`codex:${basename(f)}`)) continue;
      sessions.push(parseCodex(f, { host: sources.host, win }));
    }
    root += 1;
  }
  return sessions.filter((s) => s.events.length);
}

function readTakes(dirs, win) {
  const takes = [];
  for (const dir of dirs) {
    for (const shot of listShots(dir)) {
      for (const t of listTakes(dir, shot)) {
        const at = t.created_utc ? Date.parse(t.created_utc) : NaN;
        if (!Number.isNaN(at) && !inWindow(at, win)) continue;
        takes.push(t);
      }
    }
  }
  return takes;
}

export function analyze({
  rules,
  sources,
  win,
  events = [],
  declared = [],
  takes = [],
  sha = null,
  finalDurationS = null,
}) {
  const ordered = orderEvents(
    events.filter((e) => inWindow(Date.parse(e.at), win)),
  );
  const reviews = reviewIntervals(ordered);
  const sessions = collectSessions(sources, rules, win);
  const mains = sessions.filter((s) => !s.subagent);
  const subs = sessions.filter((s) => s.subagent);
  const spawnedBy = new Map(); // tool_use id -> turn that made the call
  for (const s of sessions) {
    s.turns = buildTurns(s);
    if (s.subagent && s.turns.length > 1) {
      // A subagent transcript is one unit of work, whatever it contains.
      const [first, ...more] = s.turns;
      for (const t of more) {
        first.segments.push(...t.segments);
        first.responses.push(...t.responses);
        first.toolCalls += t.toolCalls;
        for (const c of t.cwds) if (!first.cwds.includes(c)) first.cwds.push(c);
        for (const b of t.branches)
          if (!first.branches.includes(b)) first.branches.push(b);
        if (t.end > first.end) first.end = t.end;
      }
      s.turns = [first];
    }
    for (const t of s.turns)
      for (const r of t.responses)
        for (const id of r.toolIds)
          if (!spawnedBy.has(id)) spawnedBy.set(id, t);
  }
  for (const s of mains) {
    let prev = null;
    for (const t of s.turns) {
      t.attr =
        attributionOf(t, rules) ??
        (t.toolCalls === 0 && prev ? "inherit" : null);
      prev = t.attr;
    }
  }
  // Copies of a chat hold the same call: the copy that reached the project decides.
  for (const s of mains)
    for (const t of s.turns)
      if (t.attr)
        for (const r of t.responses)
          for (const id of r.toolIds)
            if (!spawnedBy.get(id)?.attr) spawnedBy.set(id, t);
  const resolveSub = (s) => {
    const t = s.turns[0];
    if (t.resolved) return;
    t.resolved = true;
    const parent = s.link ? spawnedBy.get(s.link) : null;
    if (parent && parent !== t) {
      const owner = subs.find((x) => x.turns[0] === parent);
      if (owner) resolveSub(owner);
      // The spawning turn decides; a subagent that touches the project on its own
      // (its parent turn was about something else) is still project work.
      t.attr = parent.attr ? "parent" : attributionOf(t, rules);
      t.parent = parent.parent ?? parent.id;
    } else {
      t.attr = attributionOf(t, rules);
      t.parent = null;
    }
  };
  for (const s of subs) resolveSub(s);

  // tokens: one row per response, deduplicated across every source by (message id, request id)
  const seen = new Map(); // response key -> has an attributed turn claimed it
  const facts = [];
  const edits = []; // edit-tool calls of attributed responses, for the backward cascade
  let duplicates = 0;
  let mergedLines = 0;
  for (const s of sessions) {
    mergedLines += s.mergedLines;
    for (const t of s.turns) {
      classifyTurn(t, rules);
      for (const r of t.responses) {
        if (r.global) {
          // A copied chat can hold a turn from before it touched the project. That copy must
          // not take the response from the one that did.
          const claimed = seen.get(r.key);
          if (claimed !== undefined) duplicates += 1;
          if (claimed) continue;
          seen.set(r.key, t.attr != null);
        }
        if (!t.attr) continue;
        if (rules.phases.length)
          for (const tool of r.tools)
            if (rules.edit_tools.includes(tool.name))
              edits.push({ ts: r.ts, text: tool.text });
        facts.push({
          ts: iso(r.ts),
          host: s.host,
          harness: s.harness,
          session: s.session,
          sidechain: r.sidechain,
          agent: s.agent,
          model: r.model,
          ...r.usage,
          usage_reported: r.usageReported,
          tool_calls: r.tools.length,
          class: r.class,
          class_rule: r.class_rule,
          turn: s.subagent ? (t.parent ?? t.id) : t.id,
          attribution_rule: t.attr,
          rework: r.rework,
          harness_version: r.version ?? null,
          plugin_sha: sha,
          response: r.key,
        });
      }
    }
  }
  facts.sort(
    (a, b) =>
      cmp(a.ts, b.ts) ||
      cmp(a.host, b.host) ||
      cmp(a.harness, b.harness) ||
      cmp(a.session, b.session) ||
      cmp(a.response, b.response),
  );

  // time
  const time = {
    ai_ms: 0,
    ai_idle_ms: 0,
    subagent_ms: 0,
    human_active_ms: 0,
    away_ms: 0,
    turns: 0,
    human_turns: 0,
    subagents: 0,
  };
  const countedTurns = new Set();
  const usedSessions = new Set();
  const gaps = [];
  const aiMsByClass = {};
  // A gap that overlaps a review is not capped: the reviewed part is review time,
  // the rest is keyboard time.
  const humanGap = (from, to, until) => {
    const gap = Math.max(0, to - from);
    const reviewed = Math.min(gap, overlapMs(from, to, reviews));
    const keyboard =
      reviewed > 0 ? gap - reviewed : Math.min(gap, rules.idle_cap_ms);
    time.human_active_ms += keyboard;
    if (!reviewed) time.away_ms += Math.max(0, gap - rules.idle_cap_ms);
    gaps.push({ start: from, until, keyboard_ms: keyboard });
  };
  const root = familyOf(mains);
  const families = new Map(); // family -> what is already counted
  const byAge = [...mains].sort(
    (a, b) => (a.turns[0]?.start ?? 0) - (b.turns[0]?.start ?? 0),
  );
  for (const s of byAge) {
    if (!families.has(root(s)))
      families.set(root(s), {
        moments: new Set(),
        steps: new Set(),
        waits: new Map(),
        work: new Map(), // segment start -> every moment some copy was active in it
      });
    const seen = families.get(root(s));
    // The same message ends the same wait in every copy.
    const wait = (after, from, to, until, human) => {
      const old = seen.waits.get(to);
      if (old) old.until = Math.max(old.until, until);
      else seen.waits.set(to, { after, from, to, until, human });
    };
    s.turns.forEach((t, i) => {
      if (!t.attr || countedTurns.has(t.id)) return;
      countedTurns.add(t.id);
      const known = seen.moments.has(t.start);
      let turnAi = 0;
      t.segments.forEach((seg, k) => {
        if (!seen.work.has(seg.start)) seen.work.set(seg.start, new Set());
        seg.steps.forEach((step, n) => {
          seen.moments.add(step);
          seen.work.get(seg.start).add(step);
          if (n === 0) return;
          const stretch = `${seg.steps[n - 1]}-${step}`;
          if (seen.steps.has(stretch)) return;
          seen.steps.add(stretch);
          turnAi += step - seg.steps[n - 1];
        });
        const prev = t.segments[k - 1];
        if (prev)
          wait(prev.start, prev.end, seg.start, seg.end, seg.answer === true);
      });
      const next = s.turns[i + 1];
      if (next?.human)
        wait(t.segments.at(-1).start, t.end, next.start, next.end, true);
      if (!known) {
        time.turns += 1;
        if (t.human) time.human_turns += 1;
      }
      if (!known || turnAi > 0) usedSessions.add(`${s.harness}:${s.session}`);
      time.ai_ms += turnAi;
      // a turn's AI time is split between the classes by its responses
      if (!t.responses.length)
        aiMsByClass.unclassified = (aiMsByClass.unclassified ?? 0) + turnAi;
      for (const r of t.responses)
        aiMsByClass[r.class] =
          (aiMsByClass[r.class] ?? 0) + turnAi / t.responses.length;
    });
  }
  for (const { waits, work } of families.values())
    for (const w of waits.values()) {
      // it began when the copy that worked longest before it stopped
      let from = Math.min(w.from, w.to);
      for (const step of work.get(w.after) ?? [])
        if (step <= w.to && step > from) from = step;
      if (w.human) humanGap(from, w.to, w.until);
      else time.ai_idle_ms += w.to - from;
    }
  for (const s of subs) {
    const t = s.turns[0];
    if (!t.attr) continue;
    time.subagents += 1;
    time.subagent_ms += t.end - t.start;
  }

  // token roll-ups
  const group = (keyOf, fieldsOf) => {
    const m = new Map();
    for (const f of facts) {
      const k = keyOf(f);
      if (!m.has(k))
        m.set(k, { ...fieldsOf(f), responses: 0, ...zeroTokens() });
      const row = m.get(k);
      row.responses += 1;
      addTokens(row, f);
    }
    return [...m.entries()].sort((a, b) => cmp(a[0], b[0])).map(([, v]) => v);
  };
  const total = { responses: facts.length, ...zeroTokens() };
  for (const f of facts) addTokens(total, f);
  const byClass = rules.class_order.map((c) => {
    const row = { class: c, responses: 0, ...zeroTokens() };
    for (const f of facts) if (f.class === c) addTokens(row, f).responses += 1;
    return row;
  });
  const rework = { responses: 0, ...zeroTokens() };
  for (const f of facts) if (f.rework) addTokens(rework, f).responses += 1;
  const prompt =
    total.input_tokens +
    total.cache_read_input_tokens +
    total.cache_creation_input_tokens;

  // paid spend and yield: take records only
  const spendRows = new Map();
  const shots = new Map();
  let spendMicro = 0;
  let unpriced = 0;
  for (const t of takes) {
    const provider =
      typeof t.provider === "string" && t.provider ? t.provider : null;
    const k = `${provider ?? ""}\u0000${t.model}`;
    if (!spendRows.has(k))
      spendRows.set(k, {
        provider,
        model: t.model,
        takes: 0,
        takes_without_cost: 0,
        micro: 0,
      });
    const row = spendRows.get(k);
    row.takes += 1;
    // the amount the provider billed, when the record has it; else the estimate
    const amount =
      typeof t.billed_usd === "number" ? t.billed_usd : t.cost_estimate_usd;
    if (typeof amount === "number" && Number.isFinite(amount)) {
      const micro = Math.round(amount * 1e6);
      row.micro += micro;
      spendMicro += micro;
    } else {
      row.takes_without_cost += 1;
      unpriced += 1;
    }
    if (!shots.has(t.shot_id))
      shots.set(t.shot_id, { shot: t.shot_id, takes: 0, kept: 0 });
    const shot = shots.get(t.shot_id);
    shot.takes += 1;
    if (t.verdict === "usable") shot.kept += 1;
  }
  const perShot = [...shots.values()].sort((a, b) => cmp(a.shot, b.shot));
  const kept = perShot.reduce((n, s) => n + s.kept, 0);
  const thrown = takes.filter((t) => ["redo", "dropped"].includes(t.verdict));
  const byReason = [...REASONS, "unspecified"].map((reason) => ({
    reason,
    takes: thrown.filter((t) => (t.reason ?? "unspecified") === reason).length,
    of: thrown.length,
  }));

  // human events
  const evs = ordered;
  const byKind = Object.fromEntries(
    EVENT_KINDS.map((k) => [k, evs.filter((e) => e.kind === k).length]),
  );
  const gates = evs
    .filter((e) => e.kind === "gate")
    .map((e, i, all) => ({
      gate: e.gate ?? e.note ?? "",
      at: e.at,
      since_previous_s: i
        ? secs(Date.parse(e.at) - Date.parse(all[i - 1].at))
        : null,
    }));
  const waiting = { resolved: 0, open: 0, total_s: 0, intervals: [] };
  let waitingSince = null;
  let waitingMs = 0;
  for (const e of evs) {
    if (e.kind === "waiting" && waitingSince == null) waitingSince = e.at;
    else if (
      (e.kind === "approval" || e.kind === "rejection") &&
      waitingSince != null
    ) {
      const ms = Date.parse(e.at) - Date.parse(waitingSince);
      waitingMs += ms;
      waiting.resolved += 1;
      waiting.intervals.push({
        from: waitingSince,
        to: e.at,
        ended_by: e.kind,
        seconds: secs(ms),
      });
      waitingSince = null;
    }
  }
  if (waitingSince != null) waiting.open = 1;
  waiting.total_s = secs(waitingMs);
  const decl = declared.filter(
    (d) => d.at == null || inWindow(Date.parse(d.at), win),
  );
  const declaredMin = decl.reduce((n, d) => n + d.minutes, 0);
  const reviewMs = reviews.reduce((n, [a, b]) => n + (b - a), 0);
  const versions = [
    ...new Set(facts.map((f) => `${f.harness}\u0000${f.harness_version ?? ""}`)),
  ]
    .sort(cmp)
    .map((k) => {
      const [harness, version] = k.split("\u0000");
      return { harness, harness_version: version || null };
    });

  const summary = {
    schema: 1,
    project: rules.name,
    rules_sha256: rules.sha256,
    window: {
      from: win.from == null ? null : iso(win.from),
      to: win.to == null ? null : iso(win.to),
    },
    idle_cap_minutes: rules.idle_cap_ms / 60000,
    sources: {
      sessions: usedSessions.size,
      subagent_transcripts: time.subagents,
      responses: facts.length,
      duplicate_lines_merged: mergedLines,
      duplicate_responses_dropped: duplicates,
    },
    tokens: {
      total,
      by_model_harness: group(
        (f) => `${f.model}\u0000${f.harness}`,
        (f) => ({ model: f.model, harness: f.harness }),
      ),
      by_class: byClass,
      cache_hit_ratio: ratio(total.cache_read_input_tokens, prompt),
      rework,
    },
    time: {
      turns: time.turns,
      human_turns: time.human_turns,
      ai_s: secs(time.ai_ms),
      ai_idle_s: secs(time.ai_idle_ms),
      subagent_parallel_s: secs(time.subagent_ms),
      human_keyboard_s: secs(time.human_active_ms),
      human_review_s: secs(reviewMs),
      declared_minutes: declaredMin,
      // keyboard + review + declared; the declared part is a person's word, not a measurement
      human_total_s: secs(time.human_active_ms + reviewMs + declaredMin * 60000),
      away_s: secs(time.away_ms),
      split: humanSplit({ gaps, reviewMs, declared: decl, ordered }),
      declared: decl.map((d) => ({
        at: d.at ?? null,
        minutes: d.minutes,
        what: d.what,
        category: d.category ?? null,
      })),
    },
    spend: {
      total_usd: usd(spendMicro),
      takes_without_cost: unpriced,
      by_provider_model: [...spendRows.entries()]
        .sort((a, b) => cmp(a[0], b[0]))
        .map(([, r]) => ({
          provider: r.provider,
          model: r.model,
          takes: r.takes,
          takes_without_cost: r.takes_without_cost,
          usd: usd(r.micro),
        })),
    },
    yield: {
      takes: takes.length,
      kept,
      ratio: ratio(kept, takes.length),
      failed: takes.filter((t) => t.verdict === "failed").length,
      thrown_away: thrown.length,
      by_reason: byReason,
      by_shot: perShot.map((s) => ({ ...s, ratio: ratio(s.kept, s.takes) })),
    },
    events: { by_kind: byKind, gates, waiting },
    quality: quality(ordered),
    creativity: creativity(ordered),
    versions: { plugin_sha: sha, harnesses: versions },
  };
  if (rules.phases.length)
    summary.cascade = backwardCascade({ phases: rules.phases, edits, ordered });
  summary.final_render = { duration_s: finalDurationS };
  summary.kpis = effortKpis({
    summary,
    aiMsByClass,
    finalDurationS,
    targets: rules.targets,
  });
  return { facts, summary };
}

// ── rendering ───────────────────────────────────────────────────────────────────────────
function hms(s) {
  const t = Math.round(s);
  const pad = (n) => String(n).padStart(2, "0");
  return `${Math.floor(t / 3600)}h${pad(Math.floor((t % 3600) / 60))}m${pad(t % 60)}s`;
}

function table(head, rows) {
  const all = [head, ...rows].map((r) =>
    r.map((c) => (c == null ? "-" : String(c))),
  );
  const w = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  const numeric = head.map(
    (_, i) =>
      rows.length > 0 &&
      rows.every((r) => typeof r[i] === "number" || r[i] == null),
  );
  return all
    .map((r) =>
      r
        .map((c, i) => (numeric[i] ? c.padStart(w[i]) : c.padEnd(w[i])))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

const frac = (n, d) => `${n}/${d}`;

// Quality, effort, creativity and the optional blocks. A ratio always shows what it is made of.
function renderDerived(s) {
  const q = s.quality;
  const c = s.creativity;
  const out = [
    "QUALITY (a person's 1-5 tap)",
    table(
      ["gate", "n", "mean", "1", "2", "3", "4", "5"],
      [
        ...q.by_gate.map((g) => [g.gate, g.n, g.mean, ...Object.values(g.scores)]),
        ["ALL", q.n, q.mean, ...Object.values(q.scores)],
      ],
    ),
    `gates without a tap: ${frac(q.skip.skipped, q.skip.gates)}` +
      (q.skip.share == null ? "" : ` = ${q.skip.share}`),
  ];
  if (q.skip.retire) out.push("QUALITY TAP: skipped >30%, retire per rule");
  out.push(
    "",
    `EFFORT KPIs (quality mean ${q.mean ?? "-"}, n=${q.n})`,
    table(
      ["kpi", "value", "numerator", "denominator", "target", "vs target"],
      s.kpis.map((k) => [k.kpi, k.value, k.numerator, k.denominator, k.target ?? null, k.vs_target ?? null]),
    ),
    "",
    `CREATIVITY (${c.elements} elements: ${c.live} live, ${c.dropped} dropped)`,
    table(
      ["origin", "count", "of", "share"],
      c.by_origin.map((o) => [o.origin, o.count, o.of, o.share]),
    ),
    table(
      ["labelled by", "AI kept", "AI kept + AI dropped", "AI acceptance", "options", "decisions", "mean options", "surprise (declared)", "re-proposals"],
      [
        ["ALL", c],
        ...c.by_labelled_by.map((b) => [b.labelled_by, b]),
      ].map(([label, x]) => [
        label,
        x.ai_acceptance.numerator,
        x.ai_acceptance.denominator,
        x.ai_acceptance.rate,
        x.options_offered.options,
        x.options_offered.decisions,
        x.options_offered.mean,
        x.surprise_declared,
        x.reproposals,
      ]),
    ),
  );
  if (s.cascade) {
    out.push(
      "",
      `BACKWARD CASCADE: ${s.cascade.edits} edits to an earlier phase after a later gate`,
      table(
        ["phase", "edits after a later gate", "later gate at"],
        s.cascade.by_phase.map((p) => [p.phase, p.edits_after_later_gate, p.later_gate_at]),
      ),
    );
  }
  if (s.edl_survival) {
    const e = s.edl_survival;
    out.push(
      "",
      `EDL SURVIVAL: ${e.kept_s}s kept of ${e.generated_s}s generated = ${e.ratio ?? "-"} (${e.unmatched_rows} rows, ${e.unmatched_s}s, match no take)`,
      table(
        ["shot", "takes", "generated s", "kept s", "ratio"],
        e.by_shot.map((r) => [r.shot, r.takes, r.generated_s, r.kept_s, r.ratio]),
      ),
    );
  }
  if (s.render_qc) {
    const r = s.render_qc;
    out.push(
      "",
      `RENDER QC (${r.ffmpeg_version}): ${r.duration_s}s, ${r.loudness_lufs ?? "-"} LUFS, ` +
        `black ${r.black?.count ?? "-"} (${r.black?.total_s ?? "-"}s), freeze ${r.freeze?.count ?? "-"} (${r.freeze?.total_s ?? "-"}s)`,
    );
  }
  if (s.outcome) {
    out.push(
      "",
      "OUTCOME (after publication)",
      table(
        ["window", "status", "views", "avg view s", "avg view %", "likes", "comments", "subscribers gained"],
        (s.outcome.windows ?? []).map((w) => [
          w.window, w.status, w.metrics?.views ?? null, w.metrics?.averageViewDuration ?? null,
          w.metrics?.averageViewPercentage ?? null, w.metrics?.likes ?? null, w.metrics?.comments ?? null,
          w.metrics?.subscribersGained ?? null,
        ]),
      ),
    );
  }
  return out;
}

export function renderSummary(s) {
  const tok = (r) => [
    r.responses,
    r.input_tokens,
    r.output_tokens,
    r.cache_read_input_tokens,
    r.cache_creation_input_tokens,
    r.thinking_tokens,
  ];
  const head = [
    "responses",
    "input",
    "output",
    "cache_read",
    "cache_write",
    "thinking",
  ];
  const t = s.time;
  const out = [
    `telemetry: ${s.project ?? "(unnamed)"}   window ${s.window.from ?? "open"} .. ${s.window.to ?? "open"}`,
    `sources: ${s.sources.sessions} sessions, ${s.sources.subagent_transcripts} subagent transcripts, ${s.sources.responses} responses` +
      ` (${s.sources.duplicate_lines_merged} duplicate lines merged, ${s.sources.duplicate_responses_dropped} duplicate responses dropped)`,
    "",
    "TOKENS by model x harness",
    table(
      ["model", "harness", ...head],
      [
        ...s.tokens.by_model_harness.map((r) => [
          r.model,
          r.harness,
          ...tok(r),
        ]),
        ["TOTAL", "", ...tok(s.tokens.total)],
      ],
    ),
    "",
    "TOKENS by class",
    table(
      ["class", ...head],
      [
        ...s.tokens.by_class.map((r) => [r.class, ...tok(r)]),
        ["rework (subset)", ...tok(s.tokens.rework)],
      ],
    ),
    `cache-hit ratio: ${s.tokens.cache_hit_ratio ?? "-"}`,
    "",
    "TIME",
    table(
      ["measure", "value", "seconds"],
      [
        ["AI (turns)", hms(t.ai_s), t.ai_s],
        ["AI idle inside turns", hms(t.ai_idle_s), t.ai_idle_s],
        [
          "subagents (parallel)",
          hms(t.subagent_parallel_s),
          t.subagent_parallel_s,
        ],
        [
          `human at the keyboard (cap ${s.idle_cap_minutes} min)`,
          hms(t.human_keyboard_s),
          t.human_keyboard_s,
        ],
        ["human reviewing", hms(t.human_review_s), t.human_review_s],
        [
          "declared (not measured)",
          hms(t.declared_minutes * 60),
          t.declared_minutes * 60,
        ],
        [
          "human total (keyboard + review + declared)",
          hms(t.human_total_s),
          t.human_total_s,
        ],
        ["away", hms(t.away_s), t.away_s],
      ],
    ),
    `human time split: decide ${hms(t.split.decide_s)}, correct ${hms(t.split.correct_s)}, chores ${hms(t.split.chores_s)}, not derivable ${hms(t.split.unclassified_s)}`,
    `turns: ${t.turns} (${t.human_turns} started by a person)`,
    "",
    "PAID SPEND (take records only)",
    table(
      ["provider", "model", "takes", "no cost", "usd"],
      [
        ...s.spend.by_provider_model.map((r) => [
          r.provider,
          r.model,
          r.takes,
          r.takes_without_cost,
          r.usd.toFixed(4),
        ]),
        [
          "TOTAL",
          "",
          s.yield.takes,
          s.spend.takes_without_cost,
          s.spend.total_usd.toFixed(4),
        ],
      ],
    ),
    "",
    "YIELD (takes kept = verdict usable)",
    table(
      ["shot", "takes", "kept", "ratio"],
      [
        ...s.yield.by_shot.map((r) => [r.shot, r.takes, r.kept, r.ratio]),
        ["ALL", s.yield.takes, s.yield.kept, s.yield.ratio],
      ],
    ),
    `failed calls: ${s.yield.failed} of ${s.yield.takes} takes`,
    `thrown away (redo or dropped) by reason, of ${s.yield.thrown_away}: ` +
      s.yield.by_reason.map((r) => `${r.reason} ${r.takes}`).join(", "),
    "",
    "HUMAN EVENTS",
    table(
      ["kind", "count"],
      EVENT_KINDS.map((k) => [k, s.events.by_kind[k]]),
    ),
    ...s.events.gates.map(
      (g) =>
        `gate ${g.gate} at ${g.at}: ${g.since_previous_s == null ? "first gate" : `${hms(g.since_previous_s)} after the previous gate`}`,
    ),
    `waiting on a person: ${hms(s.events.waiting.total_s)} over ${s.events.waiting.resolved} resolved, ${s.events.waiting.open} still open`,
    "",
    ...renderDerived(s),
  ];
  return out.join("\n") + "\n";
}

// Every number in a summary, as "path -> value"; rows of a breakdown are named by their string fields.
function flatten(v, path, out) {
  if (typeof v === "number") out.set(path, v);
  else if (Array.isArray(v)) {
    v.forEach((item, i) => {
      const label =
        item && typeof item === "object"
          ? Object.values(item)
              .filter((x) => typeof x === "string")
              .join("/") || String(i)
          : String(i);
      flatten(item, `${path}[${label}]`, out);
    });
  } else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v))
      flatten(x, path ? `${path}.${k}` : k, out);
  return out;
}

export function compareSummaries(a, b) {
  const skip = (p) =>
    p === "schema" ||
    p.startsWith("time.declared[") ||
    p.startsWith("events.waiting.intervals");
  const fa = flatten(a, "", new Map());
  const fb = flatten(b, "", new Map());
  const paths = [...new Set([...fa.keys(), ...fb.keys()])]
    .filter((p) => !skip(p))
    .sort(cmp);
  const num = (n) =>
    n == null ? null : Number.isInteger(n) ? n : Number(n.toFixed(4));
  const rows = paths.map((p) => {
    const x = fa.get(p) ?? null;
    const y = fb.get(p) ?? null;
    return [
      p,
      num(x),
      num(y),
      x != null && y != null ? num(y - x) : null,
      x != null && y != null ? ratio(y, x) : null,
    ];
  });
  return (
    `A: ${a.project ?? "(unnamed)"}   B: ${b.project ?? "(unnamed)"}\n` +
    table(["metric", "A", "B", "B-A", "B/A"], rows) +
    "\n"
  );
}

// ── operator records ────────────────────────────────────────────────────────────────────
const telemetryDir = (project) => join(resolve(project), "telemetry");

function stamp(at, now) {
  if (at == null) return now.toISOString();
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) throw new Error(`--at is not an ISO time: ${at}`);
  return new Date(ms).toISOString();
}

export function addTime(
  project,
  { minutes, what, at, category },
  { now = new Date() } = {},
) {
  if (category != null && !TIME_CATEGORIES.includes(category))
    throw new Error(`--category must be one of ${TIME_CATEGORIES.join(", ")}`);
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0)
    throw new Error("--minutes must be a positive number");
  if (!what) throw new Error("--what is required");
  const rec = {
    at: stamp(at, now),
    minutes: m,
    what: String(what),
    ...(category ? { category } : {}),
    declared: true,
  };
  mkdirSync(telemetryDir(project), { recursive: true });
  appendFileSync(
    join(telemetryDir(project), "declared-time.jsonl"),
    JSON.stringify(rec) + "\n",
  );
  return rec;
}

function loadEdl(project, rules, given) {
  const file = given ?? (rules.edl ? resolve(project, rules.edl) : null);
  if (!file || !existsSync(resolve(file))) return null;
  return {
    edl: JSON.parse(readFileSync(resolve(file), "utf8")),
    edlDir: dirname(resolve(file)),
  };
}

function projectContext(opts) {
  const project = resolve(opts.project);
  const rules = loadRules(
    opts.rules ?? join(telemetryDir(project), "rules.json"),
    { home: opts.home ?? homedir() },
  );
  const takesDirs = opts.takes?.length
    ? opts.takes.map((d) => resolve(d))
    : (rules.takes_dirs.length ? rules.takes_dirs : ["takes"]).map((d) =>
        resolve(project, d),
      );
  return { project, rules, takesDirs };
}

// Seconds generated against seconds kept in the final cut, per shot and per take.
export function runEdl(opts) {
  const { project, rules, takesDirs } = projectContext(opts);
  const edl = loadEdl(project, rules, opts.edl);
  if (!edl) throw new Error("no EDL: pass --edl FILE or set `edl` in the rules file");
  return edlSurvival({
    ...edl,
    project,
    takes: readTakes(takesDirs, { from: null, to: null }),
    shotElements: rules.shot_elements,
  });
}

// Loudness, black and freeze frames, duration of the final video -> telemetry/render-qc.json
export function runQc(opts) {
  const { project, rules } = projectContext(opts);
  const file = opts.video ?? rules.final_video;
  if (!file) throw new Error("no final video: pass --video FILE or set `final_video` in the rules file");
  const qc = renderQc(resolve(project, file), rules.qc);
  const out = resolve(opts.out ?? telemetryDir(project));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "render-qc.json"), JSON.stringify(qc, null, 2) + "\n");
  return qc;
}

export function run(opts) {
  const project = resolve(opts.project);
  const home = opts.home ?? homedir();
  const rules = loadRules(
    opts.rules ?? join(telemetryDir(project), "rules.json"),
    { home },
  );
  const win = {
    from:
      opts.from != null ? parseTime(opts.from, "--from") : rules.window.from,
    to: opts.to != null ? parseTime(opts.to, "--to") : rules.window.to,
  };
  const roots = (given, fallback) =>
    (given?.length ? given : [fallback])
      .filter((d) => d !== "none")
      .map((d) => resolve(d));
  const sources = {
    host: opts.host ?? hostname().split(".")[0],
    claude: roots(opts.claude, join(home, ".claude", "projects")),
    mirror: roots(opts.mirror, join(home, ".lex", "transcripts")),
    codex: roots(opts.codex, join(home, ".codex", "sessions")),
  };
  const takesDirs = opts.takes?.length
    ? opts.takes.map((d) => resolve(d))
    : (rules.takes_dirs.length ? rules.takes_dirs : ["takes"]).map((d) =>
        resolve(project, d),
      );
  const tdir = telemetryDir(project);
  const takes = readTakes(takesDirs, win);
  const finalVideo = rules.final_video
    ? resolve(project, rules.final_video)
    : null;
  const { facts, summary } = analyze({
    rules,
    sources,
    win,
    events: readJsonl(join(tdir, "events.jsonl")),
    declared: readJsonl(join(tdir, "declared-time.jsonl")),
    takes,
    sha: opts["plugin-sha"] ?? pluginSha(),
    finalDurationS: probeDuration(finalVideo),
  });
  if (summary.project == null) summary.project = basename(project);
  // Results of the other subcommands, when they have been run for this project.
  const edl = loadEdl(project, rules, opts.edl);
  if (edl) summary.edl_survival = edlSurvival({ ...edl, project, takes, shotElements: rules.shot_elements });
  const readJson = (name) =>
    existsSync(join(tdir, name))
      ? JSON.parse(readFileSync(join(tdir, name), "utf8"))
      : null;
  const qc = readJson("render-qc.json");
  if (qc) summary.render_qc = qc;
  const outcome = readJson("outcome.json");
  if (outcome) summary.outcome = outcome;
  const out = resolve(opts.out ?? tdir);
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "facts.jsonl"),
    facts.map((f) => JSON.stringify(f) + "\n").join(""),
  );
  writeFileSync(
    join(out, "summary.json"),
    JSON.stringify(summary, null, 2) + "\n",
  );
  return { facts, summary, out, text: renderSummary(summary) };
}

// CLI flag -> event field
const EVENT_FLAGS = [
  ["kind", "kind"], ["at", "at"], ["note", "note"], ["gate", "gate"], ["source", "source"],
  ["element", "element"], ["origin", "origin"], ["proposer", "proposer"],
  ["labelled-by", "labelled_by"], ["options-offered", "options_offered"],
  ["surprise", "surprise"], ["supersedes", "supersedes"], ["dropped-origin", "dropped_origin"],
  ["artifact", "artifact"], ["score", "score"], ["start", "start"], ["end", "end"],
];

// ── CLI ─────────────────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { _: [] };
  const many = new Set(["claude", "mirror", "codex", "takes"]);
  const flags = new Set(["quiet", "surprise"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      opts._.push(a);
      continue;
    }
    const k = a.slice(2);
    if (flags.has(k)) {
      opts[k] = true;
      continue;
    }
    const v = argv[++i];
    if (v == null) throw new Error(`${a} needs a value`);
    if (many.has(k)) (opts[k] ??= []).push(v);
    else opts[k] = v;
  }
  return opts;
}

function main(argv) {
  if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return argv.length ? 0 : 2;
  }
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n${USAGE}`);
    return 2;
  }
  const [cmd, sub] = o._;
  try {
    if (cmd === "compare") {
      if (o._.length !== 3)
        throw new Error("compare needs two summary.json paths");
      const load = (p) => JSON.parse(readFileSync(resolve(p), "utf8"));
      process.stdout.write(compareSummaries(load(o._[1]), load(o._[2])));
      return 0;
    }
    const known =
      ["run", "qc", "edl"].includes(cmd) ||
      (cmd === "event" && ["add", "import"].includes(sub)) ||
      (cmd === "time" && sub === "add");
    if (!known) {
      process.stderr.write(`unknown command: ${o._.join(" ")}\n${USAGE}`);
      return 2;
    }
    if (!o.project) throw new Error("--project is required");
    const print = (v) => process.stdout.write(JSON.stringify(v, null, 2) + "\n");
    if (cmd === "run") {
      const r = run(o);
      if (!o.quiet) process.stdout.write(r.text);
    } else if (cmd === "qc") print(runQc(o));
    else if (cmd === "edl") print(runEdl(o));
    else if (cmd === "event" && sub === "import") {
      if (!o.file) throw new Error("--file is required");
      process.stdout.write(JSON.stringify(importEvents(o.project, o.file)) + "\n");
    } else if (cmd === "event") {
      const raw = {};
      for (const [flag, field] of EVENT_FLAGS)
        if (o[flag] != null) raw[field] = o[flag];
      process.stdout.write(JSON.stringify(addEvent(o.project, raw)) + "\n");
    } else process.stdout.write(JSON.stringify(addTime(o.project, o)) + "\n");
    return 0;
  } catch (e) {
    process.stderr.write(`telemetry: ${e.message}\n`);
    return 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exit(main(process.argv.slice(2)));
}
