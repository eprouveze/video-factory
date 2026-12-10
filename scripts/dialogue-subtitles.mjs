#!/usr/bin/env node
// Generate speaker-attributed (and optional EN/FR bilingual) .srt and .vtt subtitles
// from a dialogue manifest's turn-level timings.
//
// usage: node scripts/dialogue-subtitles.mjs <manifest.json> --out <base>
//          [--lang auto|primary|secondary|bilingual]
//          [--no-speaker-labels]
//          [--label-style colon|bracket]
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDialogueCues, dialogueToSrt, dialogueToVtt } from "./lib/dialogue.mjs";

const USAGE = `usage: node scripts/dialogue-subtitles.mjs <manifest.json> --out <base> [--lang auto|primary|secondary|bilingual] [--no-speaker-labels] [--label-style colon|bracket]
`;

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-speaker-labels") {
      opts.speakerLabels = false;
    } else if (arg.startsWith("--")) {
      if (argv[i + 1] == null) {
        process.stderr.write(`${arg} needs a value\n${USAGE}`);
        return 2;
      }
      opts[arg.slice(2)] = argv[++i];
    } else {
      pos.push(arg);
    }
  }
  if (pos.length !== 1 || !opts.out) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const manifest = JSON.parse(readFileSync(resolve(pos[0]), "utf8"));
    const cues = buildDialogueCues(manifest, {
      speakerLabels: opts.speakerLabels,
      lang: opts.lang,
      labelStyle: opts["label-style"],
    });
    const base = resolve(opts.out);
    writeFileSync(`${base}.srt`, dialogueToSrt(cues));
    writeFileSync(`${base}.vtt`, dialogueToVtt(cues));
    process.stdout.write(`wrote ${base}.srt and ${base}.vtt (${cues.length} cues)\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`dialogue-subtitles: ${e.message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
