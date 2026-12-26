#!/usr/bin/env node
// CLI for the animation catalogue: look a move up, then get a ready recipe for it.
//
// Usage:
//   node scripts/animation-move.mjs list [--category <cat>] [--json]
//   node scripts/animation-move.mjs get <id-or-slug> [--json]
//   node scripts/animation-move.mjs build --move <id-or-slug> [--target manifest|remotion|html|python] ...
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { EASINGS, motionFrames } from "./lib/motion.mjs";
import {
  ROOT, knownProps, listAnimations, loadCatalogue, manifestRecipe, missingProps, propErrors, pythonRecipe, remotionRecipe, requireAnimation,
} from "./lib/animation-moves.mjs";
import { REGIONS } from "./lib/animation-draw.mjs";
import { buildAnimationPage } from "./lib/animation-html.mjs";
import { greyBoxAnimation, greyBoxDataUri } from "./lib/grey-box.mjs";

const USAGE = `Usage:
  node scripts/animation-move.mjs list [--category <category>] [--json]
  node scripts/animation-move.mjs get <id-or-slug> [--json]
  node scripts/animation-move.mjs build --move <id-or-slug> [--target manifest|remotion|html|python]
       [--props '<json>'] [--anchor "<spoken word>" | --at <ms>] [--duration <ms>] [--easing <name>]
       [--region full|upper|lower|left|right] [--exit <slug> --hold <ms>]
       [--fps 30] [--format 16:9|9:16|1:1] [--palette "#bg,#accent,#text"] [--out <file>]
       [--grey-box]   html only: plain boxes instead of the pictures, to judge the timing first
`;
const SIZES = { "16:9": [1920, 1080], "9:16": [1080, 1920], "1:1": [1080, 1080] };
const TARGETS = ["manifest", "remotion", "html", "python"];

const propsLine = (e) =>
  [
    ...e.props.required.map((k) => `${k} (required)`),
    ...(e.props.one_of ? [`one of: ${e.props.one_of.map((s) => s.join(" + ")).join(" | ")}`] : []),
    ...e.props.optional,
  ].join(", ") || "none";

export function describe(e) {
  const frames = e.duration_ms ? ` (${motionFrames(e.duration_ms, 24)} frames at 24 fps, ${motionFrames(e.duration_ms, 30)} at 30)` : "";
  return [
    `ID:            ${e.id}`,
    `Slug:          ${e.slug}`,
    `Name:          ${e.name}`,
    `Category:      ${e.category}`,
    `It says:       ${e.says}`,
    `When to use:   ${e.when_to_use}`,
    `When not:      ${e.when_not}`,
    `Duration:      ${e.duration_ms ? `${e.duration_ms} ms${frames}` : "set by the content (text length or shot length)"}`,
    `Easing:        ${e.easing}`,
    `Stagger:       ${e.stagger_ms ? `${e.stagger_ms} ms to the second item (or item_anchors)` : "none"}`,
    `Hold at rest:  ${e.min_hold_ms ? `${e.min_hold_ms} ms or more` : "none"}`,
    `Drawn by:      ${{ animation: "scene.animations[]", exit: "scene.animations[].exit", transition: "scene.transition_in", graphic: `scene.graphics[] kind "${e.recipe.graphic}"`, shot: "visual.shot.motion", parallax: "visual.source parallax-2.5d" }[e.recipe.kind]}`,
    `Props:         ${propsLine(e)}`,
    "",
  ].join("\n");
}

const number = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a number of 0 or more (got "${v}")`);
  return n;
};

export function build(o) {
  const entry = requireAnimation(o.move);
  const target = o.target ?? "manifest";
  if (!TARGETS.includes(target)) throw new Error(`--target must be one of ${TARGETS.join(", ")}`);
  let props;
  if (o.props !== undefined) {
    try {
      props = JSON.parse(o.props);
    } catch (e) {
      throw new Error(`--props is not valid JSON: ${e.message}`);
    }
    if (!props || typeof props !== "object" || Array.isArray(props)) throw new Error("--props must be a JSON object");
    if (entry.recipe.kind === "animation") {
      const missing = missingProps(entry, props);
      if (missing.length) throw new Error(`"${entry.slug}" needs: ${missing.join("; ")}`);
      const types = propErrors(entry, props);
      if (types.length) throw new Error(`"${entry.slug}": ${types.join("; ")}`);
      const unknown = Object.keys(props).filter((k) => !knownProps(entry).has(k));
      if (unknown.length) throw new Error(`"${entry.slug}" does not know: ${unknown.join(", ")} (it takes ${propsLine(entry)})`);
    }
  }
  if (o.easing !== undefined && !Object.hasOwn(EASINGS, o.easing)) throw new Error(`--easing must be one of ${Object.keys(EASINGS).join(", ")}`);
  if (o.region !== undefined && !REGIONS.includes(o.region)) throw new Error(`--region must be one of ${REGIONS.join(", ")}`);
  const exit = o.exit ? requireAnimation(o.exit) : null;
  if (exit && exit.recipe.kind !== "exit") throw new Error(`"${exit.slug}" is not an exit`);
  if (exit && o.hold === undefined) throw new Error("--exit needs --hold <ms>: how long the drawing stays before it leaves");
  const fps = number(o.fps, "fps") ?? 30;
  if (!fps) throw new Error("--fps must be above 0");
  for (const k of ["duration", "hold"]) if (number(o[k], k) === 0) throw new Error(`--${k} must be above 0`);
  const opts = {
    props, fps, anchor: o.anchor, easing: o.easing, region: o.region, exit: exit?.slug,
    atMs: number(o.at, "at"), durationMs: number(o.duration, "duration"), holdMs: number(o.hold, "hold"),
  };
  if (o["grey-box"] && target !== "html") throw new Error("--grey-box goes with --target html; for a whole film use scripts/render-manifest.mjs --grey-box");
  if (target === "python") return pythonRecipe(entry, opts);
  if (target === "remotion") return remotionRecipe(entry, opts);
  const { field, value } = manifestRecipe(entry, opts);
  if (target === "manifest") return o.json ? JSON.stringify({ field, value }, null, 2) + "\n" : `// ${field}\n${JSON.stringify(value, null, 2)}\n`;
  if (field !== "scene.animations[]") throw new Error(`"${entry.slug}" has no page of its own: it is drawn by the compositor (${field}). Use --target manifest.`);
  const [width, height] = SIZES[o.format ?? "16:9"] ?? [];
  if (!width) throw new Error(`--format must be one of ${Object.keys(SIZES).join(", ")}`);
  // an anchor needs a narration to be found in; a page made for one move starts it at once
  const { anchor, ...anim } = value;
  return buildAnimationPage([o["grey-box"] ? greyBoxAnimation(anim, greyBoxDataUri) : anim], {
    width, height, fps, title: entry.name,
    brand: o.palette ? { palette: o.palette.split(",").map((s) => s.trim()) } : {},
    assetBase: props ? "" : pathToFileURL(resolve(ROOT, "examples/animation-moves")).href + "/",
  });
}

function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" }, help: { type: "boolean", short: "h" }, "grey-box": { type: "boolean" },
      ...Object.fromEntries(["category", "move", "target", "props", "anchor", "at", "duration", "easing", "region", "exit", "hold", "fps", "format", "palette", "out"].map((k) => [k, { type: "string" }])),
    },
  });
  const cmd = positionals[0] ?? "list";
  if (o.help) return process.stdout.write(USAGE);
  if (cmd === "list") {
    const list = listAnimations({ category: o.category });
    if (!list.length) throw new Error(`No category "${o.category}" (one of ${loadCatalogue().categories.join(", ")})`);
    if (o.json) return process.stdout.write(JSON.stringify(list, null, 2) + "\n");
    for (const a of list) process.stdout.write(`${a.id.padEnd(3)} | ${a.category.padEnd(17)} | ${a.slug.padEnd(17)} | ${a.says}\n`);
    return process.stdout.write(`\nTotal: ${list.length} animations\n`);
  }
  if (cmd === "get") {
    const e = requireAnimation(positionals[1] ?? o.move);
    return process.stdout.write(o.json ? JSON.stringify(e, null, 2) + "\n" : describe(e));
  }
  if (cmd === "build") {
    const text = build({ ...o, move: o.move ?? positionals[1] });
    if (!o.out) return process.stdout.write(text);
    const out = resolve(o.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
    return process.stderr.write(`Wrote ${out}\n`);
  }
  throw new Error(`Unknown command "${cmd}"\n${USAGE}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
}
