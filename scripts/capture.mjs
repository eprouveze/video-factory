#!/usr/bin/env node
// Capture a web page at 2x retina scale via headless Chrome for real-asset/recap scenes.
// Adapted from petergyang/video-explainer scripts/capture.py (MIT License, Copyright (c) 2026 Peter Yang).
//
// Usage:
//   node scripts/capture.mjs <url> <out.png> [--width 960] [--height 4000] [--mobile] [--wait-ms 8000]

import { existsSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { probeMedia, recordAttribution } from "./media.mjs";

export function buildChromeCaptureArgs({ url, out, width = 960, height = 4000, mobile = false, waitMs = 8000 }) {
  const w = mobile ? 540 : width;
  const h = Math.max(200, Math.round(height / 2));
  return [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=2",
    `--window-size=${w},${h}`,
    `--virtual-time-budget=${waitMs}`,
    `--screenshot=${out}`,
    url,
  ];
}

export function findChromeBinary() {
  const candidates = [
    process.env.VIDEO_FACTORY_CHROME,
    process.env.REMOTION_BROWSER_EXECUTABLE,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  for (const bin of ["google-chrome", "chromium", "chromium-browser"]) {
    const r = spawnSync("which", [bin], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  const hf = spawnSync("npx", ["hyperframes", "browser", "path"], { encoding: "utf8" });
  if (hf.status === 0 && hf.stdout.trim()) {
    const lines = hf.stdout.trim().split(/\r?\n/);
    const last = lines[lines.length - 1]?.trim();
    if (last && existsSync(last)) return last;
  }
  return null;
}

function main() {
  const args = process.argv.slice(2);
  const opt = (k, d = null) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const has = (k) => args.includes(k);
  const VALUE_FLAGS = new Set(["--width", "--height", "--wait-ms"]);
  const positional = args.filter((x, i) => !x.startsWith("--") && !VALUE_FLAGS.has(args[i - 1] ?? ""));

  if (positional.length < 2 || has("--help") || has("-h")) {
    process.stderr.write("Usage: node scripts/capture.mjs <url> <out.png> [--width 960] [--height 4000] [--mobile] [--wait-ms 8000]\n");
    process.exit(2);
  }

  const [url, outArg] = positional;
  const out = resolve(outArg);
  const width = Number(opt("--width", "960"));
  const height = Number(opt("--height", "4000"));
  const waitMs = Number(opt("--wait-ms", "8000"));
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0 || !Number.isFinite(waitMs) || waitMs < 0) {
    process.stderr.write("capture: --width, --height must be > 0 and --wait-ms >= 0\n");
    process.exit(2);
  }
  const chrome = findChromeBinary();
  if (!chrome) {
    process.stderr.write("capture: no Chrome/Chromium binary found (set VIDEO_FACTORY_CHROME or run `npx hyperframes browser ensure`).\n");
    process.exit(1);
  }

  mkdirSync(dirname(out), { recursive: true });
  const chromeArgs = buildChromeCaptureArgs({
    url,
    out,
    width,
    height,
    mobile: has("--mobile"),
    waitMs,
  });

  const res = spawnSync(chrome, chromeArgs, { encoding: "utf8", timeout: Math.max(20000, waitMs + 15000) });
  if (res.error || res.status !== 0 || !existsSync(out)) {
    process.stderr.write(`capture: Chrome failed to capture ${url} (status=${res.status}, ${res.error?.message || res.stderr || "no output"})\n`);
    process.exit(1);
  }
  let meta;
  try {
    meta = probeMedia(out);
  } catch (err) {
    process.stderr.write(`capture: invalid screenshot output at ${out}: ${err.message}\n`);
    process.exit(1);
  }
  const captured_at = new Date().toISOString();
  const attribution = recordAttribution(out, {
    kind: "capture",
    source_url: url,
    author: "",
    license: "Captured webpage",
    license_url: url,
    credit: `Captured ${url}`,
    width: meta.width,
    height: meta.height,
    fetched_at: captured_at,
  });

  process.stdout.write(JSON.stringify({
    image_path: out,
    width: meta.width,
    height: meta.height,
    url,
    captured_at,
    attribution,
  }) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
