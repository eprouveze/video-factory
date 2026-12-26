#!/usr/bin/env node
// Pitch pack: the stage before the plan. Two styleframes made from a capture of the
// prospect's site, scored against that site's colours, plus the pitch message.
// Reads <project>/pitch.json, writes <project>/pitch/. It never sends anything.
//
// usage: node scripts/pitch-pack.mjs <project-dir> [--remake <frame-id>]
//        node scripts/pitch-pack.mjs <project-dir> --approve --by "<who said yes>"
//
// The default adapter is `mock` (local, free). A paid adapter runs only with a spend cap and
// a person's recorded approval of this exact request. Guide: docs/pitch-pack.md
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { producedAsset } from "./lib/asset-path.mjs";
import { runAdapter } from "./lib/run-adapter.mjs";
import { makeSpend } from "./lib/spend.mjs";
import { extractPalette, lookOf } from "./palette-score.mjs";
import { hamming } from "./validate-manifest.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MESSAGE_FIELDS = ["subject", "body", "call_to_action"];
export const MAX_MESSAGE_WORDS = 150;
const PLACEHOLDER = /\[[A-Z][A-Z0-9_ ]+\]|\{\{|<[A-Z][A-Z_ ]+>|\bTODO\b|\bTBD\b|[Ll]orem ipsum/;
const REF_NOTE =
  " Reference image 1 is a capture of the brand's own site: match its colours, contrast and mood. Do not copy its layout, its text or any logo.";

const sha = (x) => createHash("sha256").update(x).digest("hex");
// Written beside the target, then renamed: a failed write cannot destroy the file it replaces.
const writeJson = (path, value) => {
  writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2) + "\n");
  renameSync(`${path}.tmp`, path);
};
const outside = (dir, path) => {
  const rel = relative(dir, path);
  return rel.startsWith("..") || isAbsolute(rel);
};
const filled = (x) => typeof x === "string" && x.trim() !== "";

// Everything that can be wrong before any adapter runs. Returns a list of messages.
export function checkSpec(spec, projDir) {
  const errors = [];
  const capture = spec.site?.capture;
  if (!filled(capture)) errors.push("site.capture is required (an image inside the project)");
  else {
    const path = resolve(projDir, capture);
    if (outside(projDir, path)) errors.push("site.capture must be inside the project");
    else if (!existsSync(path))
      errors.push(`site.capture not found: ${capture}. Make it with: node scripts/capture.mjs <site-url> ${path}`);
    // a link inside the project may point outside it, and the capture is sent to the provider
    else if (outside(realpathSync(projDir), realpathSync(path))) errors.push("site.capture must be inside the project");
  }
  const palette = spec.site?.palette;
  if (
    palette !== undefined &&
    !(Array.isArray(palette) && palette.length && palette.every((c) => /^#[0-9a-f]{6}$/i.test(c)))
  )
    errors.push('site.palette must be a list of "#rrggbb" colours');
  if (spec.aspect !== undefined && !["16:9", "9:16", "1:1"].includes(spec.aspect))
    errors.push('aspect must be "16:9", "9:16" or "1:1"');
  const min = spec.palette_min_score;
  if (min !== undefined && !(Number.isFinite(min) && min >= 0 && min <= 100))
    errors.push("palette_min_score must be a number from 0 to 100");
  const frames = Array.isArray(spec.styleframes) ? spec.styleframes : [];
  if (frames.length !== 2) errors.push(`styleframes must hold exactly 2 entries, got ${frames.length}`);
  for (const [i, f] of frames.entries()) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(f?.id ?? "")) errors.push(`styleframes[${i}].id must be lowercase letters, digits and dashes`);
    if (!filled(f?.brief)) errors.push(`styleframes[${i}].brief is required`);
    else if (PLACEHOLDER.test(f.brief)) errors.push(`styleframes[${i}].brief still holds a placeholder`);
  }
  if (frames.length === 2 && frames[0]?.id === frames[1]?.id) errors.push("styleframes need two different ids");
  const msg = spec.message ?? {};
  for (const k of MESSAGE_FIELDS) {
    if (!filled(msg[k])) errors.push(`message.${k} is required`);
    else if (PLACEHOLDER.test(msg[k])) errors.push(`message.${k} still holds a placeholder`);
  }
  const words = [msg.body, msg.call_to_action].filter(filled).join(" ").split(/\s+/).filter(Boolean).length;
  if (words > MAX_MESSAGE_WORDS) errors.push(`the message is ${words} words, over ${MAX_MESSAGE_WORDS}`);
  return errors;
}

// Model and size choices the adapters read from the gitignored config or the environment.
// Credentials are left out: rotating a key does not change what is generated.
export function imageSettings(configPath = join(ROOT, ".video-factory/config.json"), env = process.env) {
  let image = {};
  try {
    image = JSON.parse(readFileSync(configPath, "utf8")).image ?? {};
  } catch {
    // no config, or an unreadable one: the adapters fall back to their defaults too
  }
  return Object.entries({ ...image, env_model: env.VF_IMAGE_MODEL, env_size: env.VF_IMAGE_SIZE })
    .filter(([k, v]) => v !== undefined && !/key|token|secret/i.test(k))
    .sort(([a], [b]) => (a < b ? -1 : 1));
}

// What a yes covers: the pictures asked for, who makes them and the most it may cost.
// The message is left out, because rewording it costs nothing.
const requestHash = (spec, ctx) =>
  sha(
    JSON.stringify([
      ctx.provider, ctx.settings, ctx.aspect, ctx.palette, ctx.captureSha, spec.budget?.cap_usd ?? null,
      spec.styleframes.map((f) => [f.id, f.brief]),
    ]),
  );

function context(projDir, registry, settings) {
  const specPath = join(projDir, "pitch.json");
  if (!existsSync(specPath)) throw new Error(`no pitch.json in ${projDir}`);
  const spec = JSON.parse(readFileSync(specPath, "utf8"));
  const errors = checkSpec(spec, projDir);
  if (errors.length) throw new Error(errors.join("\n  "));
  const provider = spec.adapter ?? "mock";
  const adapter = registry.capabilities.image.adapters[provider];
  if (!adapter) throw new Error(`unknown image adapter "${provider}"`);
  if (!existsSync(join(ROOT, adapter.path))) throw new Error(`image adapter "${provider}" has no file yet`);
  if (!adapter.refs) throw new Error(`image adapter "${provider}" does not accept reference images`);
  const paid = adapter.tier !== "core";
  if (paid && !(Number.isFinite(spec.budget?.cap_usd) && spec.budget.cap_usd > 0))
    throw new Error(`"${provider}" is a paid adapter: set budget.cap_usd in pitch.json`);
  const capture = resolve(projDir, spec.site.capture);
  const ctx = {
    specPath, spec, provider, adapter, paid, capture, settings,
    captureSha: sha(readFileSync(capture)),
    palette: spec.site.palette ?? extractPalette(capture),
    aspect: spec.aspect ?? "16:9",
  };
  ctx.hash = requestHash(spec, ctx);
  return ctx;
}

const loadRegistry = () => JSON.parse(readFileSync(join(ROOT, "providers/providers.json"), "utf8"));

export function approvePitch(projDir, by, { registry = loadRegistry(), settings = imageSettings() } = {}) {
  if (!filled(by)) throw new Error('--by "<name>" is required: an approval has to name the person who gave it');
  const ctx = context(projDir, registry, settings);
  ctx.spec.approval = { hash: ctx.hash, by, at: new Date().toISOString() };
  writeJson(ctx.specPath, ctx.spec);
  return { by, provider: ctx.provider, cap_usd: ctx.spec.budget?.cap_usd ?? null };
}

// The last run's pack and message must not look current once the request may have changed.
// Its frame records stay, so nothing already made is lost.
function markStale(packPath, messagePath) {
  if (existsSync(messagePath)) writeFileSync(messagePath, "> Pitch pack incomplete: run the stage again.\n");
  if (!existsSync(packPath)) return [];
  const { plan_seed, ...pack } = JSON.parse(readFileSync(packPath, "utf8"));
  writeJson(packPath, { ...pack, status: "incomplete" });
  return pack.styleframes ?? [];
}

// A new picture never replaces an older one: a plan may already point at that file.
function freeName(projDir, stem) {
  const taken = (s) => [".png", ".jpg", ".webp"].some((ext) => existsSync(join(projDir, s + ext)));
  let name = stem;
  for (let n = 2; taken(name); n++) name = `${stem}-${n}`;
  return `${name}.png`;
}

export function buildPitchPack(
  projDir,
  { remake = null, registry = loadRegistry(), run = runAdapter, settings = imageSettings() } = {},
) {
  const packPath = join(projDir, "pitch/pitch-pack.json");
  const messagePath = join(projDir, "pitch/message.md");
  const before = markStale(packPath, messagePath);
  const ctx = context(projDir, registry, settings);
  const { spec, provider, adapter, paid, palette, aspect } = ctx;
  if (remake && !spec.styleframes.some((f) => f.id === remake)) throw new Error(`--remake: no styleframe "${remake}"`);
  const min = spec.palette_min_score ?? 60;

  // A frame is kept while its own request and its file are unchanged, so a second run never
  // pays again for a picture it already has.
  const jobs = spec.styleframes.map((f) => {
    const key = sha(JSON.stringify([provider, settings, aspect, palette, ctx.captureSha, f.brief]));
    const old = before.find((b) => b.id === f.id && b.key === key);
    const file = old && join(projDir, old.image);
    const last = old && existsSync(file) && sha(readFileSync(file)) === old.sha256 ? old : null;
    return { f, key, last, old: f.id === remake ? null : last };
  });
  if (paid && jobs.some((j) => !j.old) && spec.approval?.hash !== ctx.hash)
    throw new Error(
      `"${provider}" is a paid adapter and this request has no valid approval. Show it to the person who pays; after their yes: node scripts/pitch-pack.mjs ${projDir} --approve --by "<their name>"`,
    );

  const pack = {
    version: "1",
    status: "incomplete",
    adapter: provider,
    aspect,
    site: { url: spec.site.url ?? null, capture: spec.site.capture, palette },
    palette_min_score: min,
    styleframes: [],
    problems: [],
  };
  mkdirSync(dirname(packPath), { recursive: true });
  const save = () => {
    // frames not reached yet stay recorded, so a stopped run does not lose them
    const kept = jobs.filter((j) => j.last && !pack.styleframes.some((s) => s.id === j.f.id)).map((j) => j.last);
    writeJson(packPath, { ...pack, styleframes: [...pack.styleframes, ...kept] });
  };
  save();

  const spend = makeSpend({ projDir, manifest: { budget: spec.budget }, registry });
  for (const { f, key, old } of jobs) {
    let frame = old;
    if (!frame) {
      const requested = freeName(projDir, `pitch/${f.id}.${provider}`);
      const res = spend("image", provider, { scene: `pitch:${f.id}` }, () =>
        run(join(ROOT, adapter.path), {
          brief: `${f.brief}${REF_NOTE} Use these colours: ${palette.join(", ")}.`,
          aspect,
          refs: [ctx.capture],
          palette,
          out_path: join(projDir, requested),
        }),
      );
      const image = producedAsset(projDir, res.image_path, requested);
      frame = {
        id: f.id, key, image,
        sha256: sha(readFileSync(join(projDir, image))),
        refs_used: res.refs_used ?? 0,
        crop_required: res.crop_required ?? false,
      };
    }
    // recorded before it is scored: a scoring error must not lose a picture already paid for
    pack.styleframes.push(frame);
    save();
    frame.look = lookOf(join(projDir, frame.image), palette);
    save();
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
  writeFileSync(
    messagePath,
    `${banner}# ${m.subject.trim()}\n\n${m.body.trim()}\n\n${pack.styleframes
      .map((s) => `![${s.id}](${relative("pitch", s.image)})`)
      .join("\n\n")}\n\n${m.call_to_action.trim()}\n`,
  );
  // last, so a final status always has its message next to it
  save();
  return pack;
}

function main() {
  const args = process.argv.slice(2);
  const opts = {};
  const pos = [];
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
      process.stdout.write(`approved by ${a.by}: ${a.provider}, cap $${a.cap_usd ?? 0}\n`);
      return;
    }
    const pack = buildPitchPack(projDir, { remake: opts.remake });
    for (const s of pack.styleframes) process.stderr.write(`  ${s.id}: ${s.image}, palette ${s.look.palette_score}\n`);
    for (const p of pack.problems) process.stderr.write(`  problem: ${p}\n`);
    process.stdout.write(JSON.stringify({ status: pack.status, pack: join(projDir, "pitch/pitch-pack.json") }) + "\n");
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
