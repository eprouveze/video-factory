#!/usr/bin/env node
// Standalone CLI to unstack an approved still into 2-3 transparent PNG parallax planes via nb3.py.
// Usage: node scripts/parallax-unstack.mjs <image> --out-dir <dir> [--size 2K] [--fg-desc ...] [--bg-desc ...] [--mid-desc ...] [--two-pass]
import { resolve } from "node:path";
import { unstackStillToPlanes } from "./lib/parallax.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};

const imagePath = args.find((a) => !a.startsWith("--"));
const outDir = flag("out-dir");
if (!imagePath || !outDir) {
  process.stderr.write(
    "usage: node scripts/parallax-unstack.mjs <image> --out-dir <dir> [--size 1K|2K|4K] [--fg-desc ...] [--bg-desc ...] [--mid-desc ...] [--two-pass]\n",
  );
  process.exit(1);
}

const res = unstackStillToPlanes({
  imagePath: resolve(imagePath),
  outDir: resolve(outDir),
  size: flag("size", "2K"),
  fgDesc: flag("fg-desc"),
  bgDesc: flag("bg-desc"),
  midDesc: flag("mid-desc"),
  twoPass: args.includes("--two-pass"),
});

process.stdout.write(JSON.stringify(res, null, 2) + "\n");
process.exit(res.ok ? 0 : 2);
