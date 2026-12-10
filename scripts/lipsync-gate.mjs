#!/usr/bin/env node
// Offline lip-sync verification gate CLI (zero paid APIs, zero MediaPipe dependency).
// Usage:
//   node scripts/lipsync-gate.mjs <clip.mp4> <vocal.wav> [--offset-s 0] [--max-lag 0.4] [--min-corr 0.25] [--max-abs-lag 0.2] [--json]
// Exit: 0 on pass, 1 on fail, 2 on usage/missing file.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkClipLipSync, DEFAULT_LIPSYNC_THRESHOLDS } from "./lib/lipsync-gate.mjs";

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json" || a === "--help" || a === "-h") {
      opts[a.replace(/^-+/, "")] = true;
    } else if (a.startsWith("--") && i + 1 < argv.length) {
      opts[a.slice(2)] = argv[++i];
    } else {
      pos.push(a);
    }
  }
  return { pos, opts };
}

function main() {
  const { pos, opts } = parseArgs(process.argv.slice(2));
  if (opts.help || opts.h || pos.length < 2) {
    process.stderr.write(
      "Usage: node scripts/lipsync-gate.mjs <clip.mp4> <vocal.wav> [--offset-s 0] [--max-lag 0.4] [--min-corr 0.25] [--max-abs-lag 0.2] [--json]\n",
    );
    process.exit(opts.help || opts.h ? 0 : 2);
  }
  const [clipPath, audioPath] = pos;
  if (!existsSync(resolve(clipPath))) {
    process.stderr.write(`lipsync-gate: clip not found: ${clipPath}\n`);
    process.exit(2);
  }
  if (!existsSync(resolve(audioPath))) {
    process.stderr.write(`lipsync-gate: audio not found: ${audioPath}\n`);
    process.exit(2);
  }

  const report = checkClipLipSync({
    clipPath,
    audioPath,
    offsetS: opts["offset-s"] ? Number(opts["offset-s"]) : 0,
    maxLagS: opts["max-lag"] ? Number(opts["max-lag"]) : 0.4,
    thresholds: {
      minCorr: opts["min-corr"] ? Number(opts["min-corr"]) : DEFAULT_LIPSYNC_THRESHOLDS.minCorr,
      maxAbsLagS: opts["max-abs-lag"] ? Number(opts["max-abs-lag"]) : DEFAULT_LIPSYNC_THRESHOLDS.maxAbsLagS,
      ...(opts["min-motion-range"] ? { minMotionRange: Number(opts["min-motion-range"]) } : {}),
    },
  });

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    const status = report.passed ? "PASS" : "FAIL";
    process.stdout.write(
      `lipsync-gate [${status}]: corr=${report.corr} (corr0=${report.corr0}) lag=${report.lag_s}s motion_range=${report.motion_range} frames=${report.frames}\n`,
    );
    for (const r of report.reasons) {
      process.stdout.write(`  - ${r}\n`);
    }
  }
  process.exit(report.passed ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
