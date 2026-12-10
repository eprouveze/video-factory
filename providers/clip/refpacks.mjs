// JSON RefPack & role-alias compiler for multi-reference video clip adapters.
// Pure Node ESM, zero external dependencies, zero network calls.
//
// Supports single packs ({ name, role, images?, videos?, audio?, description? })
// and recursive bundle packs ({ name, bundle: true, packs: [...] }), inline or
// loaded from *.refpack.json files with paths resolved relative to each JSON file.

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

export const REFPACK_ROLES = Object.freeze([
  "character",
  "outfit",
  "location",
  "item",
  "motion",
  "audio",
  "style",
]);

const ROLE_LABELS = Object.freeze({
  character: "Character",
  outfit: "Outfit",
  location: "Location",
  item: "Item",
  motion: "Motion",
  audio: "Audio",
  style: "Style",
});

const ALIAS_PATTERN =
  /<\s*(character|outfit|location|item|motion|audio|style)\s+(-?\d+)\s*>/gi;

function normalizeRole(role, packName) {
  const norm = typeof role === "string" ? role.trim().toLowerCase() : "";
  if (!REFPACK_ROLES.includes(norm)) {
    throw new Error(
      `RefPack error: pack "${packName || "unnamed"}" has invalid role "${role}" (expected one of: ${REFPACK_ROLES.join(", ")})`,
    );
  }
  return norm;
}

function resolveMediaList(raw, fieldName, packName, baseDir) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error(
      `RefPack error: pack "${packName}" field "${fieldName}" must be an array of file paths`,
    );
  }
  return raw.map((entry, idx) => {
    if (typeof entry !== "string" || !entry.trim()) {
      throw new Error(
        `RefPack error: pack "${packName}" ${fieldName}[${idx}] must be a non-empty path string`,
      );
    }
    const trimmed = entry.trim();
    return isAbsolute(trimmed) ? trimmed : resolve(baseDir, trimmed);
  });
}

function loadPackJson(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`RefPack error: pack file not found: ${filePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    throw new Error(
      `RefPack error: failed to parse JSON in ${filePath}: ${err.message}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      `RefPack error: pack file ${filePath} must contain a JSON object`,
    );
  }
  return parsed;
}

function flattenEntry(entry, baseDir, ancestry, out) {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    if (!trimmed) {
      throw new Error("RefPack error: pack path string cannot be empty");
    }
    const absPath = isAbsolute(trimmed) ? trimmed : resolve(baseDir, trimmed);
    if (ancestry.has(absPath)) {
      throw new Error(
        `RefPack error: circular bundle reference detected: ${absPath}`,
      );
    }
    const data = loadPackJson(absPath);
    const nextAncestry = new Set(ancestry);
    nextAncestry.add(absPath);
    flattenObject(data, dirname(absPath), nextAncestry, out, absPath);
    return;
  }

  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(
      "RefPack error: each pack must be a JSON file path or pack object",
    );
  }

  flattenObject(entry, baseDir, ancestry, out, null);
}

function flattenObject(obj, baseDir, ancestry, out, sourcePath) {
  const isBundle = Boolean(obj.bundle) || Array.isArray(obj.packs);
  if (isBundle) {
    const bundleName = obj.name || sourcePath || "unnamed-bundle";
    if (!Array.isArray(obj.packs) || obj.packs.length === 0) {
      throw new Error(
        `RefPack error: bundle "${bundleName}" must define a non-empty "packs" array`,
      );
    }
    for (const child of obj.packs) {
      flattenEntry(child, baseDir, ancestry, out);
    }
    return;
  }

  const name =
    typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim()
      : sourcePath || `pack-${out.length + 1}`;
  const role = normalizeRole(obj.role, name);
  const images = resolveMediaList(obj.images, "images", name, baseDir);
  const videos = resolveMediaList(obj.videos, "videos", name, baseDir);
  const audio = resolveMediaList(obj.audio, "audio", name, baseDir);

  if (!images.length && !videos.length && !audio.length) {
    throw new Error(
      `RefPack error: pack "${name}" (role: ${role}) must include at least one image, video, or audio path`,
    );
  }

  const description =
    typeof obj.description === "string" ? obj.description.trim() : "";

  out.push({
    name,
    role,
    description,
    images,
    videos,
    audio,
    source_path: sourcePath,
  });
}

/**
 * Resolve and recursively flatten an array of pack objects or JSON file paths
 * into deterministic normalized single-pack descriptors with absolute media paths.
 */
export function loadRefPacks(packs, opts = {}) {
  if (packs === undefined || packs === null) return [];
  if (!Array.isArray(packs)) {
    throw new Error("RefPack error: ref_packs must be an array");
  }
  const baseDir = opts.baseDir ? resolve(opts.baseDir) : process.cwd();
  const flat = [];
  for (const entry of packs) {
    flattenEntry(entry, baseDir, new Set(), flat);
  }
  return flat;
}

function formatSlotPhrase(labels) {
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
}

function findReferencedAliases(brief) {
  if (typeof brief !== "string" || !brief) return [];
  const refs = [];
  const seen = new Set();
  for (const match of brief.matchAll(ALIAS_PATTERN)) {
    const role = match[1].toLowerCase();
    const index = Number(match[2]);
    const key = `${role}:${index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({
      raw: match[0],
      role,
      index,
      canonical: `<${ROLE_LABELS[role]} ${index}>`,
    });
  }
  return refs;
}

/**
 * Compile RefPacks + shot brief into sequential global media slots (`Picture 1..N`,
 * `Video 1..N`, `Audio 1..N`), role-indexed aliases (`<Character 1>`, `<Outfit 1>`, ...),
 * pre-flight missing-slot validation, Auto-Outfit binding, and compiled prompt text.
 */
export function compileRefPacks(packs, brief = "", opts = {}) {
  const flat = loadRefPacks(packs, opts);
  const text = typeof brief === "string" ? brief : "";
  const autoOutfit = opts.auto_outfit !== false;
  const allowRawPrompt = Boolean(opts.allow_raw_prompt);

  let pictureCursor = Number.isInteger(opts.imageOffset) && opts.imageOffset > 0 ? opts.imageOffset : 0;
  let videoCursor = Number.isInteger(opts.videoOffset) && opts.videoOffset > 0 ? opts.videoOffset : 0;
  let audioCursor = Number.isInteger(opts.audioOffset) && opts.audioOffset > 0 ? opts.audioOffset : 0;

  const roleCounts = Object.fromEntries(REFPACK_ROLES.map((r) => [r, 0]));
  const byAlias = new Map();
  const slots = [];
  const ref_images = [];
  const ref_videos = [];
  const ref_audio = [];

  for (const pack of flat) {
    roleCounts[pack.role] += 1;
    const index = roleCounts[pack.role];
    const alias = `<${ROLE_LABELS[pack.role]} ${index}>`;

    const pictures = [];
    for (const imgPath of pack.images) {
      pictureCursor += 1;
      pictures.push(`Picture ${pictureCursor}`);
      ref_images.push(imgPath);
    }

    const videos = [];
    for (const vidPath of pack.videos) {
      videoCursor += 1;
      videos.push(`Video ${videoCursor}`);
      ref_videos.push(vidPath);
    }

    const audio = [];
    for (const audPath of pack.audio) {
      audioCursor += 1;
      audio.push(`Audio ${audioCursor}`);
      ref_audio.push(audPath);
    }

    const slot_labels = [...pictures, ...videos, ...audio];
    const entry = {
      alias,
      role: pack.role,
      index,
      name: pack.name,
      description: pack.description,
      pictures,
      videos,
      audio,
      slot_labels,
      images: pack.images,
      video_paths: pack.videos,
      audio_paths: pack.audio,
    };

    slots.push(entry);
    byAlias.set(`${pack.role}:${index}`, entry);
  }

  // Pre-flight missing-slot gate: refuse unresolved <Role N> references before any API call.
  const referenced = findReferencedAliases(text);
  for (const ref of referenced) {
    if (!byAlias.has(`${ref.role}:${ref.index}`)) {
      const count = roleCounts[ref.role] || 0;
      if (count === 0) {
        throw new Error(
          `RefPack error: brief references ${ref.canonical}, but no ${ref.role} pack is attached`,
        );
      }
      throw new Error(
        `RefPack error: brief references ${ref.canonical}, but only ${count} ${ref.role} pack(s) attached`,
      );
    }
  }

  if (allowRawPrompt || slots.length === 0) {
    return {
      slots,
      ref_images,
      ref_videos,
      ref_audio,
      compiled_brief: text,
      auto_outfit_applied: false,
      allow_raw_prompt: allowRawPrompt,
    };
  }

  // Resolve <Role N> tokens inside the brief to their concrete global slot labels.
  const resolvedBody = text.replace(ALIAS_PATTERN, (full, rawRole, rawIdx) => {
    const entry = byAlias.get(`${rawRole.toLowerCase()}:${Number(rawIdx)}`);
    return entry ? formatSlotPhrase(entry.slot_labels) : full;
  });

  // Build structured reference preamble.
  const preambleLines = slots.map((s) => {
    const desc = s.description ? ` — ${s.description}` : "";
    return `- ${s.alias} (${s.name}): ${s.slot_labels.join(", ")}${desc}`;
  });

  // Auto-Outfit: when both a character pack and <Outfit 1> are attached and the brief
  // did not explicitly reference <Outfit 1>, inject a concise wearing-outfit binding.
  const char1 = byAlias.get("character:1");
  const outfit1 = byAlias.get("outfit:1");
  const briefMentionsOutfit1 = referenced.some(
    (r) => r.role === "outfit" && r.index === 1,
  );
  let autoOutfitApplied = false;
  const bindingLines = [];

  if (autoOutfit && char1 && outfit1 && !briefMentionsOutfit1) {
    autoOutfitApplied = true;
    bindingLines.push(
      `Wardrobe: ${formatSlotPhrase(char1.slot_labels)} wears the outfit from ${formatSlotPhrase(outfit1.slot_labels)}.`,
    );
  }

  const sections = [`Reference slots:\n${preambleLines.join("\n")}`];
  if (bindingLines.length) {
    sections.push(bindingLines.join("\n"));
  }
  if (resolvedBody.trim()) {
    sections.push(resolvedBody.trim());
  }

  return {
    slots,
    ref_images,
    ref_videos,
    ref_audio,
    compiled_brief: sections.join("\n\n"),
    auto_outfit_applied: autoOutfitApplied,
    allow_raw_prompt: false,
  };
}

/**
 * Pure dry-run preview returning compiled slots, flattened media paths,
 * and compiled brief with zero network calls.
 */
export function inspectRefPacks(packs, brief = "", opts = {}) {
  return compileRefPacks(packs, brief, opts);
}
