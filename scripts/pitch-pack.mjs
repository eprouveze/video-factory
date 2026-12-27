#!/usr/bin/env node
// Pitch pack: the stage before the plan. Two styleframes from a capture of the prospect's site,
// scored against that site's colours, plus the pitch message.
// Reads <project>/pitch.json (never rewrites it) and writes exclusively into <project>/pitch/
// (runs/, frames/, approvals/, and published images). Nothing is ever overwritten; never sends.
//
// usage: node scripts/pitch-pack.mjs <project-dir> [--remake <frame-id>]
//        node scripts/pitch-pack.mjs <project-dir> --approve --by "<who said yes>"
//
// Default adapter is `mock` (local, free). A paid adapter runs only with a spend cap and
// a named person's recorded approval of this exact request. Guide: docs/pitch-pack.md
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { producedAsset } from "./lib/asset-path.mjs";
import { withFileLock } from "./lib/lock.mjs";
import { runAdapter } from "./lib/run-adapter.mjs";
import { makeSpend } from "./lib/spend.mjs";
import { extractPalette, lookOf } from "./palette-score.mjs";
import { hamming } from "./validate-manifest.mjs";

const ROOT = resolve(dirnameFrom(import.meta.url), "..");
const MESSAGE_FIELDS = ["subject", "body", "call_to_action"];
export const MAX_MESSAGE_WORDS = 150;
const PLACEHOLDER = /\[[A-Z][A-Z0-9_ ]+\]|\{\{|<[A-Z][A-Z_ ]+>|\bTODO\b|\bTBD\b|[Ll]orem ipsum/;
const REF_NOTE =
  " Reference image 1 is a capture of the brand's own site: match its colours, contrast and mood. Do not copy its layout, its text or any logo.";
const RUN_DIR_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-[0-9a-f]{8}$/;

function dirnameFrom(url) {
  return resolve(fileURLToPath(url), "..");
}
const sha = (x) => createHash("sha256").update(x).digest("hex");
const filled = (x) => typeof x === "string" && x.trim() !== "";
const outside = (dir, path) => {
  const rel = relative(dir, path);
  return rel.startsWith("..") || isAbsolute(rel);
};
const loadRegistry = () => JSON.parse(readFileSync(join(ROOT, "providers/providers.json"), "utf8"));

// Atomic and exclusive write: unique wx temp file hard-linked into place (fails EEXIST, never overwrites).
function writeExclusive(path, content, link = linkSync) {
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, content, { flag: "wx" });
    link(tmp, path);
  } finally {
    try { unlinkSync(tmp); } catch { /* already absent */ }
  }
}

// Verifies before any paid call or run folder that `dir` is writable and supports exclusive hard links.
function verifyExclusiveStorage(dir, link = linkSync) {
  const tag = `.vf-probe-${process.pid}-${randomBytes(6).toString("hex")}`;
  const src = join(dir, `${tag}.src`);
  const dst = join(dir, `${tag}.dst`);
  try {
    writeFileSync(src, "", { flag: "wx" });
    link(src, dst);
  } catch (e) {
    throw new Error(`storage in ${dir} does not support exclusive publishing (${e?.code ?? e?.message}): refusing to run`);
  } finally {
    try { unlinkSync(dst); } catch { /* absent */ }
    try { unlinkSync(src); } catch { /* absent */ }
  }
}

// Everything that can be wrong before any adapter runs. Returns a list of messages.
export function checkSpec(spec, projDir) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return ["pitch.json must be a JSON object"];
  const errors = [];
  const capture = spec.site?.capture;
  if (!filled(capture)) errors.push("site.capture is required (an image inside the project)");
  else {
    const path = resolve(projDir, capture);
    if (outside(projDir, path)) errors.push("site.capture must be inside the project");
    else if (!existsSync(path))
      errors.push(`site.capture not found: ${capture}. Make it with: node scripts/capture.mjs <site-url> ${path}`);
    else {
      const real = realpathSync(path);
      if (outside(realpathSync(projDir), real)) errors.push("site.capture must be inside the project");
      else if (!lstatSync(real).isFile()) errors.push("site.capture must be an image file");
    }
  }
  const palette = spec.site?.palette;
  if (palette !== undefined && !(Array.isArray(palette) && palette.length && palette.every((c) => /^#[0-9a-f]{6}$/i.test(c))))
    errors.push('site.palette must be a list of "#rrggbb" colours');
  if (spec.aspect !== undefined && !["16:9", "9:16", "1:1"].includes(spec.aspect))
    errors.push('aspect must be "16:9", "9:16" or "1:1"');
  const min = spec.palette_min_score;
  if (min !== undefined && !(Number.isFinite(min) && min >= 0 && min <= 100))
    errors.push("palette_min_score must be a number from 0 to 100");
  const frames = Array.isArray(spec.styleframes) ? spec.styleframes : [];
  if (frames.length !== 2) errors.push(`styleframes must hold exactly 2 entries, got ${frames.length}`);
  for (const [i, f] of frames.entries()) {
    if (typeof f?.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(f.id))
      errors.push(`styleframes[${i}].id must be lowercase letters, digits and dashes`);
    if (!filled(f?.brief)) errors.push(`styleframes[${i}].brief is required`);
    else if (PLACEHOLDER.test(f.brief)) errors.push(`styleframes[${i}].brief still holds a placeholder`);
  }
  if (frames.length === 2 && typeof frames[0]?.id === "string" && frames[0].id === frames[1]?.id)
    errors.push("styleframes need two different ids");
  const msg = spec.message ?? {};
  for (const k of MESSAGE_FIELDS) {
    if (!filled(msg[k])) errors.push(`message.${k} is required`);
    else if (PLACEHOLDER.test(msg[k])) errors.push(`message.${k} still holds a placeholder`);
  }
  const words = [msg.body, msg.call_to_action].filter(filled).join(" ").split(/\s+/).filter(Boolean).length;
  if (words > MAX_MESSAGE_WORDS) errors.push(`the message is ${words} words, over ${MAX_MESSAGE_WORDS}`);
  return errors;
}

// Model and size choices from gitignored config or env. Credentials excluded so key rotation keeps approval valid.
export function imageSettings(configPath = join(ROOT, ".video-factory/config.json"), env = process.env) {
  let image = {};
  try { image = JSON.parse(readFileSync(configPath, "utf8")).image ?? {}; } catch { /* defaults */ }
  return Object.entries({ ...image, env_model: env.VF_IMAGE_MODEL, env_size: env.VF_IMAGE_SIZE })
    .filter(([k, v]) => v !== undefined && !/key|token|secret/i.test(k))
    .sort(([a], [b]) => (a < b ? -1 : 1));
}

// What a yes covers: pictures asked for, adapter/settings, capture bytes and spend cap. Message excluded.
const requestHash = (spec, ctx) =>
  sha(JSON.stringify([
    ctx.provider, ctx.settings, ctx.aspect, ctx.palette, ctx.captureSha, spec.budget?.cap_usd ?? null,
    spec.styleframes.map((f) => [f.id, f.brief]),
  ]));

// Validates pitch.json and snapshots capture bytes into a read-only run-local file for palette and all adapter calls.
function context(projDir, registry, settings) {
  const specPath = join(projDir, "pitch.json");
  if (!existsSync(specPath)) throw new Error(`no pitch.json in ${projDir}`);
  const spec = JSON.parse(readFileSync(specPath, "utf8"));
  const errors = checkSpec(spec, projDir);
  if (errors.length) throw new Error(errors.join("\n  "));
  const provider = spec.adapter ?? "mock";
  const adapters = registry.capabilities.image.adapters;
  const adapter = typeof provider === "string" && Object.hasOwn(adapters, provider) ? adapters[provider] : null;
  if (!adapter) throw new Error(`unknown image adapter "${provider}"`);
  if (!existsSync(join(ROOT, adapter.path))) throw new Error(`image adapter "${provider}" has no file yet`);
  if (!adapter.refs) throw new Error(`image adapter "${provider}" does not accept reference images`);
  const paid = adapter.tier !== "core";
  if (paid && !(Number.isFinite(spec.budget?.cap_usd) && spec.budget.cap_usd > 0))
    throw new Error(`"${provider}" is a paid adapter: set budget.cap_usd in pitch.json`);

  const projReal = realpathSync(projDir);
  const captureReal = realpathSync(resolve(projDir, spec.site.capture));
  if (outside(projReal, captureReal)) throw new Error("site.capture must be inside the project");
  const captureBytes = readFileSync(captureReal);
  const captureSha = sha(captureBytes);
  const snapDir = mkdtempSync(join(tmpdir(), "vf-pitch-cap-"));
  const cleanup = () => rmSync(snapDir, { recursive: true, force: true });
  try {
    const captureSnapshot = join(snapDir, `capture-${captureSha.slice(0, 12)}${extname(captureReal).toLowerCase() || ".png"}`);
    writeFileSync(captureSnapshot, captureBytes, { mode: 0o400 });
    const ctx = {
      projReal, spec, provider, adapter, paid, captureSnapshot, captureSha, settings, cleanup,
      palette: spec.site.palette ?? extractPalette(captureSnapshot),
      aspect: spec.aspect ?? "16:9",
    };
    ctx.hash = requestHash(spec, ctx);
    return ctx;
  } catch (e) {
    cleanup();
    throw e;
  }
}

// Creates (without recursive) and verifies `rel/` is a real non-symlink directory inside `projDir`.
function ensureSubDir(projDir, rel, { create = false } = {}) {
  const dir = join(projDir, rel);
  if (create) {
    try { mkdirSync(dir); } catch (e) { if (e?.code !== "EEXIST") throw e; }
  }
  let st = null;
  try { st = lstatSync(dir); } catch (e) { if (e?.code !== "ENOENT") throw e; }
  if (st && (!st.isDirectory() || st.isSymbolicLink() || outside(realpathSync(projDir), realpathSync(dir))))
    throw new Error(`${rel}/ must be a directory inside the project`);
  return dir;
}

function withPitchLock(projDir, fn) {
  const pitchDir = ensureSubDir(projDir, "pitch", { create: true });
  const lockPath = join(pitchDir, ".pitch-pack.lock");
  return withFileLock(lockPath, () => fn(pitchDir), {
    owner: "pitch-pack",
    busyError: (info) =>
      new Error(`another pitch-pack run is already in progress for ${projDir} (lock ${lockPath}${info?.pid ? `, pid ${info.pid}` : ""})`),
  });
}

// Append-only numbered JSON records (`<prefix>.json`, `<prefix>.2.json`, ...) used for frames and approvals.
function latestRecord(dir, prefix) {
  if (!existsSync(dir)) return null;
  const matches = readdirSync(dir)
    .map((name) => {
      if (name === `${prefix}.json`) return { name, n: 1 };
      const m = name.startsWith(`${prefix}.`) && /^([2-9]\d*|1\d+)\.json$/.exec(name.slice(prefix.length + 1));
      return m ? { name, n: Number(m[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.n - a.n);
  if (!matches.length) return null;
  try {
    const recPath = join(dir, matches[0].name);
    if (!lstatSync(recPath).isFile()) return null;
    return JSON.parse(readFileSync(recPath, "utf8"));
  } catch {
    return null;
  }
}

function writeNumbered(dir, prefix, obj, link = linkSync) {
  const raw = JSON.stringify(obj, null, 2) + "\n";
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${prefix}.json` : `${prefix}.${n}.json`;
    try { writeExclusive(join(dir, name), raw, link); return name; }
    catch (e) { if (e?.code !== "EEXIST") throw e; }
  }
}

function findApproval(approvalsDir, hash) {
  const rec = latestRecord(approvalsDir, hash);
  return rec?.hash === hash && filled(rec?.by) ? rec : null;
}

function findFrame(projDir, projReal, framesDir, id, key) {
  const rec = latestRecord(framesDir, `${key}-${id}`);
  if (rec?.id !== id || rec?.key !== key || typeof rec.image !== "string" || typeof rec.sha256 !== "string") return null;
  try {
    const file = resolve(projDir, rec.image);
    if (outside(projDir, file) || !lstatSync(file).isFile() || outside(projReal, realpathSync(file))) return null;
    return sha(readFileSync(file)) === rec.sha256 ? rec : null;
  } catch {
    return null;
  }
}

// Publishes a staged image into pitch/ exclusively via hard link, avoiding stem collisions across
// all extensions and retrying with -N on EEXIST so concurrent file creation never causes an overwrite.
function publishImage(stagedPath, pitchDir, stemBase, link = linkSync) {
  const ext = extname(stagedPath).toLowerCase() || ".png";
  const existing = new Set(readdirSync(pitchDir).map((n) => n.toLowerCase()));
  const taken = (stem) => {
    const lc = stem.toLowerCase();
    for (const n of existing) if (n === lc || n.startsWith(`${lc}.`)) return true;
    return false;
  };
  for (let n = 1; ; n++) {
    const stem = n === 1 ? stemBase : `${stemBase}-${n}`;
    if (taken(stem)) continue;
    const name = `${stem}${ext}`;
    try {
      link(stagedPath, join(pitchDir, name));
      return `pitch/${name}`;
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      existing.add(name.toLowerCase());
    }
  }
}

// Latest run is the lexicographically newest timestamped run folder under pitch/runs/.
function listRuns(runsDir) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((n) => RUN_DIR_RE.test(n) && (() => { try { return lstatSync(join(runsDir, n)).isDirectory(); } catch { return false; } })())
    .sort();
}

function nextRunId(runsDir, hash) {
  let ms = Date.now();
  const prev = listRuns(runsDir).at(-1);
  if (prev) {
    const [, y, mo, d, h, mi, s, f] = RUN_DIR_RE.exec(prev);
    const prevMs = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, +f);
    if (prevMs >= ms) ms = prevMs + 1;
  }
  return `${new Date(ms).toISOString().replace(/[-:.]/g, "")}-${hash.slice(0, 8)}`;
}

export function latestRun(projDir) {
  const runsDir = join(projDir, "pitch/runs");
  const last = listRuns(runsDir).at(-1);
  return last ? join(runsDir, last) : null;
}

export function approvePitch(projDir, by, { registry = loadRegistry(), settings = imageSettings(), link = linkSync } = {}) {
  if (!filled(by)) throw new Error('--by "<name>" is required: an approval has to name the person who gave it');
  if (!existsSync(join(projDir, "pitch.json"))) throw new Error(`no pitch.json in ${projDir}`);
  return withPitchLock(projDir, () => {
    const ctx = context(projDir, registry, settings);
    try {
      const approvalsDir = ensureSubDir(projDir, "pitch/approvals", { create: true });
      const name = by.trim();
      const rec = {
        version: "1", hash: ctx.hash, by: name, at: new Date().toISOString(),
        provider: ctx.provider, cap_usd: ctx.spec.budget?.cap_usd ?? null,
      };
      const file = writeNumbered(approvalsDir, ctx.hash, rec, link);
      return { by: name, provider: ctx.provider, cap_usd: rec.cap_usd, hash: ctx.hash, approval_path: `pitch/approvals/${file}` };
    } finally { ctx.cleanup(); }
  });
}

export function buildPitchPack(
  projDir,
  { remake = null, runId = null, registry = loadRegistry(), run = runAdapter, settings = imageSettings(), link = linkSync } = {},
) {
  if (!existsSync(join(projDir, "pitch.json"))) throw new Error(`no pitch.json in ${projDir}`);
  return withPitchLock(projDir, (pitchDir) => {
    const ctx = context(projDir, registry, settings);
    let stageDir = null;
    try {
      const { projReal, spec, provider, adapter, paid, palette, aspect } = ctx;
      if (remake && !spec.styleframes.some((f) => f.id === remake)) throw new Error(`--remake: no styleframe "${remake}"`);
      const min = spec.palette_min_score ?? 60;
      const approvalsDir = ensureSubDir(projDir, "pitch/approvals");
      const framesDir = ensureSubDir(projDir, "pitch/frames");

      const jobs = spec.styleframes.map((f) => {
        const key = sha(JSON.stringify([f.id, provider, settings, aspect, palette, ctx.captureSha, f.brief]));
        return { f, key, old: f.id === remake ? null : findFrame(projDir, projReal, framesDir, f.id, key) };
      });
      const needsGen = jobs.some((j) => !j.old);
      if (paid && needsGen && !findApproval(approvalsDir, ctx.hash))
        throw new Error(
          `"${provider}" is a paid adapter and this request has no valid approval. Show it to the person who pays; after their yes: node scripts/pitch-pack.mjs ${projDir} --approve --by "<their name>"`,
        );

      // Verify exclusive publishing storage before creating a run folder or making any paid call.
      const runsDir = ensureSubDir(projDir, "pitch/runs", { create: true });
      ensureSubDir(projDir, "pitch/frames", { create: true });
      verifyExclusiveStorage(pitchDir, link);
      verifyExclusiveStorage(framesDir, link);
      verifyExclusiveStorage(runsDir, link);

      const id = runId ?? nextRunId(runsDir, ctx.hash);
      if (typeof id !== "string" || !/^[A-Za-z0-9._-]+$/.test(id) || id === "." || id === "..")
        throw new Error(`invalid runId "${id}"`);
      const runDir = join(runsDir, id);
      mkdirSync(runDir); // exclusive: refuses if this run folder already exists

      const packPath = join(runDir, "pitch-pack.json");
      const messagePath = join(runDir, "message.md");
      const pack = {
        version: "1", status: "incomplete", request_hash: ctx.hash, adapter: provider, aspect,
        site: { url: spec.site.url ?? null, capture: spec.site.capture, palette },
        palette_min_score: min, styleframes: [], problems: [],
      };

      const spend = makeSpend({ projDir, manifest: { budget: spec.budget }, registry });
      if (needsGen) stageDir = mkdtempSync(join(pitchDir, ".staging-"));
      const stageReal = stageDir ? realpathSync(stageDir) : null;
      try {
        for (const { f, key, old } of jobs) {
          let frame = old ? { ...old } : null;
          if (!frame) {
            const stagedName = `${f.id}.${provider}.png`;
            const res = spend("image", provider, { scene: `pitch:${f.id}` }, () =>
              run(join(ROOT, adapter.path), {
                brief: `${f.brief}${REF_NOTE} Use these colours: ${palette.join(", ")}.`,
                aspect, refs: [ctx.captureSnapshot], palette, out_path: join(stageDir, stagedName),
              }),
            );
            if (res.image_path && outside(stageDir, resolve(res.image_path)))
              throw new Error(`${f.id}: adapter returned an image outside staging (${res.image_path})`);
            const stagedRel = producedAsset(stageDir, res.image_path, stagedName);
            const stagedPath = join(stageDir, stagedRel);
            if (!lstatSync(stagedPath).isFile() || outside(stageReal, realpathSync(stagedPath)))
              throw new Error(`${f.id}: adapter returned an image outside the project (${stagedRel})`);
            const sha256 = sha(readFileSync(stagedPath));
            const image = publishImage(stagedPath, pitchDir, `${f.id}.${provider}`, link);
            frame = {
              id: f.id, key, image, sha256,
              refs_used: res.refs_used ?? 0, crop_required: res.crop_required ?? false,
            };
            // Recorded exclusively before scoring: a scoring error never loses a paid frame.
            ensureSubDir(projDir, "pitch/frames", { create: true });
            writeNumbered(framesDir, `${frame.key}-${frame.id}`, frame, link);
          }
          pack.styleframes.push(frame);
          frame.look = lookOf(join(projDir, frame.image), palette);
        }

        for (const s of pack.styleframes) {
          if (s.refs_used !== 1) pack.problems.push(`${s.id}: the site capture did not reach the adapter (refs_used ${s.refs_used})`);
          if (s.look.palette_score < min)
            pack.problems.push(`${s.id}: palette score ${s.look.palette_score} < ${min}: remake it (--remake ${s.id}), do not grade it`);
        }
        const [a, b] = pack.styleframes;
        if (hamming(a.look.ahash, b.look.ahash) <= 4) pack.problems.push(`${a.id} and ${b.id} look nearly the same: change one brief`);
        pack.status = pack.problems.length ? "failed" : adapter.mock ? "mock" : "ready";
        if (pack.status === "ready") pack.plan_seed = { brand: { palette, look_ref: a.image } };
        else if (pack.status === "mock") pack.plan_seed = { brand: { palette } };
        const banner = {
          ready: "",
          mock: "> Draft with placeholder pictures: not for sending.\n\n",
          failed: "> The styleframes failed their check: not for sending.\n\n",
        }[pack.status];
        const m = spec.message;
        const md = `${banner}# ${m.subject.trim()}\n\n${m.body.trim()}\n\n${pack.styleframes
          .map((s) => `![${s.id}](${relative(runDir, join(projDir, s.image))})`)
          .join("\n\n")}\n\n${m.call_to_action.trim()}\n`;
        writeExclusive(messagePath, md, link);
        writeExclusive(packPath, JSON.stringify(pack, null, 2) + "\n", link); // written last, after message
        return { ...pack, run_dir: relative(projDir, runDir), pack_path: relative(projDir, packPath), message_path: relative(projDir, messagePath) };
      } catch (err) {
        const { plan_seed: _drop, ...incomplete } = pack;
        try { writeExclusive(packPath, JSON.stringify({ ...incomplete, status: "incomplete" }, null, 2) + "\n", link); } catch { /* already written */ }
        throw err;
      }
    } finally {
      if (stageDir) rmSync(stageDir, { recursive: true, force: true });
      ctx.cleanup();
    }
  });
}

function main() {
  const args = process.argv.slice(2), opts = {}, pos = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--approve") opts.approve = true;
    else if (args[i] === "--by" || args[i] === "--remake") {
      const v = args[++i];
      if (!v || v.startsWith("--")) return usage();
      opts[args[i - 1].slice(2)] = v;
    } else if (args[i].startsWith("--")) return usage();
    else pos.push(args[i]);
  }
  if (pos.length !== 1) return usage();
  const projDir = resolve(pos[0]);
  try {
    if (opts.approve) {
      const a = approvePitch(projDir, opts.by);
      process.stdout.write(`approved by ${a.by}: ${a.provider}, cap $${a.cap_usd ?? 0} (${a.approval_path})\n`);
      return;
    }
    const pack = buildPitchPack(projDir, { remake: opts.remake });
    for (const s of pack.styleframes) process.stderr.write(`  ${s.id}: ${s.image}, palette ${s.look.palette_score}\n`);
    for (const p of pack.problems) process.stderr.write(`  problem: ${p}\n`);
    process.stdout.write(JSON.stringify({
      status: pack.status, run_dir: join(projDir, pack.run_dir),
      pack: join(projDir, pack.pack_path), message: join(projDir, pack.message_path),
    }) + "\n");
    if (pack.status === "failed") process.exitCode = 1;
  } catch (e) {
    process.stderr.write(`pitch-pack: ${e.message}\n`);
    process.exitCode = 1;
  }
}

function usage() {
  process.stderr.write('usage: pitch-pack.mjs <project-dir> [--remake <frame-id>] | <project-dir> --approve --by "<name>"\n');
  process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
