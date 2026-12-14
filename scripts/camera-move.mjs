#!/usr/bin/env node
// CLI for inspecting the 46 camera movements and building structured 5-slot clip prompts.
//
// Usage:
//   node scripts/camera-move.mjs list [--category <cat>] [--json]
//   node scripts/camera-move.mjs get <id-or-slug> [--json]
//   node scripts/camera-move.mjs build --move <id-or-slug> --brief "<scene>" [--ref-context "<text>"] [--style "<suffix>"] [--no-text-guard]
//                                      [--lighting "<text>"] [--composition "<text>"] [--depth "<text>"] [--colour "<text>"]

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listMoves, getMove, buildClipPrompt } from "./lib/camera-moves.mjs";
import { generateBlenderBlueprintScript } from "./lib/blender-blueprint.mjs";

function usage() {
  process.stderr.write(
    [
      "Usage:",
      "  node scripts/camera-move.mjs list [--category <category>] [--json]",
      "  node scripts/camera-move.mjs get <id-or-slug> [--json]",
      '  node scripts/camera-move.mjs build --move <id-or-slug> --brief "<scene>" [--ref-context "<text>"] [--style "<suffix>"] [--no-text-guard]',
      '                                  [--lighting "<text>"] [--composition "<text>"] [--depth "<text>"] [--colour "<text>"]',
      '                                  [--blender-blueprint [--frames 120] [--fps 24] [--aspect 16:9] [--scene-spec architectural] [--blueprint-out <file.py>] [--json]]',
      "",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  const flags = new Set();
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (
      a === "--json" ||
      a === "--no-text-guard" ||
      a === "--ref-frame" ||
      a === "--blender-blueprint" ||
      a === "--help" ||
      a === "-h"
    ) {
      flags.add(a);
    } else if (a.startsWith("--")) {
      const key = a.slice(2);
      const val = argv[i + 1];
      if (val !== undefined && !val.startsWith("--")) {
        opts[key] = val;
        i++;
      } else {
        flags.add(a);
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, opts, positional };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { flags, opts, positional } = parseArgs(process.argv.slice(2));
  const cmd = positional[0] || "list";

  if (flags.has("--help") || flags.has("-h")) {
    usage();
    process.exit(0);
  }

  if (cmd === "list") {
    const moves = listMoves({ category: opts.category });
    if (flags.has("--json")) {
      process.stdout.write(JSON.stringify(moves, null, 2) + "\n");
    } else {
      for (const m of moves) {
        process.stdout.write(
          `${m.id.padEnd(4)} | ${m.category.padEnd(15)} | ${m.slug.padEnd(24)} | ${m.name} — ${m.intent}\n`,
        );
      }
      process.stdout.write(`\nTotal: ${moves.length} camera movements\n`);
    }
    process.exit(0);
  }

  if (cmd === "get") {
    const target = positional[1] || opts.move || opts.id;
    if (!target) {
      usage();
      process.exit(2);
    }
    const move = getMove(target);
    if (!move) {
      process.stderr.write(`Unknown camera movement: "${target}"\n`);
      process.exit(1);
    }
    if (flags.has("--json")) {
      process.stdout.write(JSON.stringify(move, null, 2) + "\n");
    } else {
      process.stdout.write(
        [
          `ID:              ${move.id}`,
          `Slug:            ${move.slug}`,
          `Name:            ${move.name}`,
          `Category:        ${move.category}`,
          `Remotion Motion: ${move.remotion_motion}`,
          `Intent:          ${move.intent}`,
          `When to Use:     ${move.when_to_use}`,
          `Prompt:          ${move.prompt}`,
          "",
        ].join("\n"),
      );
    }
    process.exit(0);
  }

  if (cmd === "build") {
    const moveArg = opts.move || positional[1];
    if (!moveArg) {
      process.stderr.write("build requires --move <id-or-slug>\n");
      usage();
      process.exit(2);
    }
    try {
      const out = buildClipPrompt({
        move: moveArg,
        brief: opts.brief || "",
        refFrame: flags.has("--ref-frame")
          ? "ref.png"
          : opts["ref-frame"] || null,
        refContext: opts["ref-context"] || "",
        styleSuffix: opts.style || "",
        noTextGuard: flags.has("--no-text-guard"),
        lighting: opts.lighting || "",
        composition: opts.composition || "",
        depth: opts.depth || "",
        colour: opts.colour || opts.color || "",
      });
      if (flags.has("--blender-blueprint")) {
        const bp = generateBlenderBlueprintScript({
          move: moveArg,
          brief: opts.brief || "",
          frames: opts.frames ? Number(opts.frames) : 120,
          fps: opts.fps ? Number(opts.fps) : 24,
          aspect: opts.aspect || "16:9",
          sceneSpec: opts["scene-spec"] || "architectural",
        });
        let blueprintOutPath = null;
        if (opts["blueprint-out"]) {
          blueprintOutPath = resolve(opts["blueprint-out"]);
          mkdirSync(dirname(blueprintOutPath), { recursive: true });
          writeFileSync(blueprintOutPath, bp.script, "utf8");
        }
        if (flags.has("--json")) {
          process.stdout.write(
            JSON.stringify(
              {
                move: bp.move,
                prompt: out,
                frames: bp.frames,
                fps: bp.fps,
                aspect: bp.aspect,
                resolution: bp.resolution,
                keyframes: bp.keyframes,
                blender_script: bp.script,
                ...(blueprintOutPath ? { blueprint_out: blueprintOutPath } : {}),
              },
              null,
              2,
            ) + "\n",
          );
        } else if (blueprintOutPath) {
          process.stdout.write(out + "\n");
          process.stderr.write(`Wrote Blender blueprint script to ${blueprintOutPath}\n`);
        } else {
          process.stdout.write(
            out + "\n\n# --- BLENDER BLUEPRINT PYTHON ---\n" + bp.script,
          );
        }
      } else {
        process.stdout.write(out + "\n");
      }
      process.exit(0);
    } catch (e) {
      process.stderr.write(String(e.message || e) + "\n");
      process.exit(1);
    }
  }

  usage();
  process.exit(2);
}
