#!/usr/bin/env node
// Fetch, attribute, and normalize web/Wikimedia/local images and clips for Video Factory.
// Adapted from petergyang/video-explainer scripts/media.py (MIT License, Copyright (c) 2026 Peter Yang).
//
// Usage:
//   node scripts/media.mjs image <URL_OR_wikimedia:QUERY_OR_PATH> <OUT_PATH> [--credit "..."]
//   node scripts/media.mjs clip  <URL_OR_wikimedia:QUERY_OR_PATH> <OUT_MP4>  [--start 0] [--duration 6] [--fps 30] [--keep-audio] [--credit "..."]

import {
  existsSync, mkdirSync, writeFileSync, readFileSync, appendFileSync,
  mkdtempSync, rmSync, statSync,
} from "node:fs";
import { resolve, join, dirname, extname, relative } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const PUBLIC_UA = "VideoFactory/0.5 (https://github.com/eprouveze/video-factory; media-helper)";
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SKIP_WIKI_EXTS = [".pdf", ".djvu", ".ogg", ".ogv", ".oga", ".webm", ".wav", ".mp3", ".flac", ".mid", ".stl"];
const CHALLENGE_MARKERS = ["cf-chl", "cloudflare", "turnstile", "g-recaptcha", "hcaptcha", "verify you are human", "captcha"];

function stripHtml(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectChallengeHtml(htmlText) {
  const sample = String(htmlText || "").slice(0, 8192).toLowerCase();
  return CHALLENGE_MARKERS.some((m) => sample.includes(m));
}

export function searchQueryFallbacks(query) {
  const words = String(query || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const minWords = Math.min(2, words.length);
  const out = [];
  for (let n = words.length; n >= minWords; n--) {
    out.push(words.slice(0, n).join(" "));
  }
  return out;
}

export function parseCommonsHit(pages = []) {
  const sorted = [...pages].sort((a, b) => (a.index ?? 999) - (b.index ?? 999));
  for (const page of sorted) {
    const title = String(page.title || "");
    if (SKIP_WIKI_EXTS.some((ext) => title.toLowerCase().endsWith(ext))) continue;
    const info = page.imageinfo?.[0];
    if (!info) continue;
    const mime = String(info.mime || "").toLowerCase();
    const imgUrl = info.thumburl || info.url;
    if (!imgUrl) continue;
    if (mime && !mime.startsWith("image/") && !info.thumburl) continue;
    const ext = info.extmetadata || {};
    let author = stripHtml(ext.Artist?.value || "");
    if (author.length > 64) author = `${author.slice(0, 61).trimEnd()}...`;
    const license = stripHtml(ext.LicenseShortName?.value || "");
    const license_url = stripHtml(ext.LicenseUrl?.value || "");
    const credit = [author, license, "Wikimedia Commons"].filter(Boolean).join(" / ");
    return {
      url: imgUrl,
      author,
      license,
      license_url,
      credit,
      page_url: info.descriptionurl || imgUrl,
    };
  }
  return null;
}

export function detectProjectRoot(outPath) {
  let cur = dirname(resolve(outPath));
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(cur, "manifest.json")) || existsSync(join(cur, "project.json"))) {
      return cur;
    }
    const parent = dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

export function recordAttribution(outPath, entry) {
  const absOut = resolve(outPath);
  const record = {
    ...entry,
    asset: absOut,
    fetched_at: entry.fetched_at || new Date().toISOString(),
  };
  writeFileSync(`${absOut}.attribution.json`, JSON.stringify(record, null, 2) + "\n", "utf8");
  const projRoot = detectProjectRoot(absOut);
  if (projRoot) {
    const attrDir = join(projRoot, "assets");
    mkdirSync(attrDir, { recursive: true });
    const rel = relative(projRoot, absOut).replace(/\\/g, "/");
    appendFileSync(join(attrDir, "ATTRIBUTION.jsonl"), JSON.stringify({ ...record, asset: rel }) + "\n", "utf8");
  }
  return record;
}

export function probeMedia(filePath) {
  let raw;
  try {
    raw = execFileSync(
      "ffprobe",
      [
        "-v", "error",
        "-show_entries", "format=duration:stream=codec_type,width,height,pix_fmt",
        "-of", "json",
        filePath,
      ],
      { encoding: "utf8" },
    );
  } catch (err) {
    throw new Error(`ffprobe failed on ${filePath}: ${err.message}`);
  }
  const info = JSON.parse(raw);
  const v = (info.streams || []).find((s) => s.codec_type === "video") || {};
  return {
    width: parseInt(v.width || "0", 10),
    height: parseInt(v.height || "0", 10),
    pix_fmt: String(v.pix_fmt || ""),
    duration: parseFloat(info.format?.duration || "0") || 0,
  };
}

function hasAlpha(pixFmt) {
  return /(rgba|bgra|argb|abgr|ya8|ya16|yuva|pal8)/i.test(pixFmt || "");
}

async function fetchJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": PUBLIC_UA }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.json();
}

const MAX_DOWNLOAD_BYTES = 150 * 1024 * 1024;

async function downloadFile(url, destPath) {
  const isWiki = /wikimedia\.org|wikipedia\.org/i.test(url);
  const uas = isWiki ? [PUBLIC_UA, BROWSER_UA] : [BROWSER_UA, PUBLIC_UA];
  let lastErr = null;
  for (const ua of uas) {
    try {
      const r = await fetch(url, {
        headers: {
          "User-Agent": ua,
          Accept: "image/avif,image/webp,image/*,video/*,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(30000),
      });
      const ctype = (r.headers.get("content-type") || "").toLowerCase();
      const lenHdr = Number(r.headers.get("content-length") || 0);
      if (lenHdr > MAX_DOWNLOAD_BYTES) {
        throw new Error(`remote asset exceeds 150 MB limit (${lenHdr} bytes) at ${url}`);
      }
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_DOWNLOAD_BYTES) {
        throw new Error(`remote asset exceeds 150 MB limit (${buf.length} bytes) at ${url}`);
      }
      const isMediaMime = ctype.startsWith("image/") || ctype.startsWith("video/") || ctype === "application/octet-stream";
      if (!r.ok || !isMediaMime) {
        const sample = buf.subarray(0, 8192).toString("utf8");
        if (detectChallengeHtml(sample)) {
          throw new Error(`anti-bot/CAPTCHA challenge detected at ${url}; use an open asset instead`);
        }
        if (!r.ok) {
          lastErr = `HTTP ${r.status} for ${url}`;
          continue;
        }
        if (ctype.includes("text/html") || ctype.includes("xhtml")) {
          lastErr = `URL returned ${ctype} instead of media (${url})`;
          continue;
        }
      }
      writeFileSync(destPath, buf);
      return;
    } catch (err) {
      if (/anti-bot|CAPTCHA|exceeds 150 MB/i.test(err.message)) throw err;
      lastErr = err.message;
    }
  }
  throw new Error(`could not download ${url}: ${lastErr}`);
}

async function searchWikimediaImage(query) {
  const attempts = searchQueryFallbacks(query);
  if (!attempts.length) throw new Error("wikimedia: empty search query");
  const baseParams = {
    action: "query",
    prop: "imageinfo",
    iiprop: "url|extmetadata|mime",
    iiurlwidth: "1600",
    format: "json",
  };
  for (const attempt of attempts) {
    const qs = new URLSearchParams({
      ...baseParams,
      generator: "search",
      gsrnamespace: "6",
      gsrsearch: attempt,
      gsrlimit: "12",
    });
    const data = await fetchJson(`https://commons.wikimedia.org/w/api.php?${qs}`);
    const hit = parseCommonsHit(Object.values(data.query?.pages || {}));
    if (hit) return hit;
  }
  const wpQs = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrsearch: query,
    gsrlimit: "3",
    prop: "pageimages",
    piprop: "name",
    format: "json",
  });
  const wp = await fetchJson(`https://en.wikipedia.org/w/api.php?${wpQs}`);
  for (const p of Object.values(wp.query?.pages || {})) {
    if (!p.pageimage) continue;
    const qs = new URLSearchParams({ ...baseParams, titles: `File:${p.pageimage}` });
    const data = await fetchJson(`https://commons.wikimedia.org/w/api.php?${qs}`);
    const hit = parseCommonsHit(Object.values(data.query?.pages || {}));
    if (hit) return hit;
  }
  throw new Error(`no Wikimedia Commons image found for '${query}'`);
}

async function searchWikimediaVideo(query) {
  const qs = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrnamespace: "6",
    gsrsearch: `${query} filetype:video`,
    gsrlimit: "10",
    prop: "imageinfo",
    iiprop: "url|extmetadata|mime",
    format: "json",
  });
  const data = await fetchJson(`https://commons.wikimedia.org/w/api.php?${qs}`);
  const pages = Object.values(data.query?.pages || {}).sort((a, b) => (a.index ?? 999) - (b.index ?? 999));
  for (const p of pages) {
    const info = p.imageinfo?.[0];
    const mime = String(info?.mime || "").toLowerCase();
    if (!info?.url || !mime.startsWith("video/")) continue;
    const ext = info.extmetadata || {};
    const author = stripHtml(ext.Artist?.value || "").slice(0, 60);
    const license = stripHtml(ext.LicenseShortName?.value || "");
    const license_url = stripHtml(ext.LicenseUrl?.value || "");
    return {
      url: info.url,
      author,
      license,
      license_url,
      credit: [author, license, "Wikimedia Commons"].filter(Boolean).join(" / "),
      page_url: info.descriptionurl || info.url,
    };
  }
  throw new Error(`no Wikimedia Commons video found for '${query}'`);
}

export function normalizeImageFile(rawPath, outPath) {
  const out = resolve(outPath);
  const ext = extname(out).toLowerCase();
  if (![".jpg", ".jpeg", ".png"].includes(ext)) {
    throw new Error(`output image must end in .jpg, .jpeg, or .png: ${outPath}`);
  }
  mkdirSync(dirname(out), { recursive: true });
  const info = probeMedia(rawPath);
  if (!info.width || !info.height) throw new Error(`unreadable image: ${rawPath}`);

  const scaleVf = "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease";
  if (ext === ".png") {
    const pix = hasAlpha(info.pix_fmt) ? "rgba" : "rgb24";
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", rawPath, "-vf", scaleVf, "-frames:v", "1", "-pix_fmt", pix, out]);
  } else {
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", rawPath, "-vf", `${scaleVf},scale=trunc(iw/2)*2:trunc(ih/2)*2`, "-frames:v", "1", "-q:v", "2", out]);
  }
  return probeMedia(out);
}

export function normalizeClipFile(rawPath, outPath, { start = 0, duration = 6, fps = 30, keepAudio = false } = {}) {
  const out = resolve(outPath);
  if (!out.toLowerCase().endsWith(".mp4")) throw new Error(`output clip must end in .mp4: ${outPath}`);
  mkdirSync(dirname(out), { recursive: true });
  const vf = `scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=${fps}`;
  const args = ["-nostdin", "-v", "error", "-y"];
  if (start > 0) args.push("-ss", start.toFixed(3));
  args.push("-i", rawPath, "-t", duration.toFixed(3), "-vf", vf, "-r", String(fps), "-c:v", "libx264", "-crf", "19", "-g", "15", "-pix_fmt", "yuv420p");
  if (keepAudio) args.push("-c:a", "aac", "-b:a", "160k");
  else args.push("-an");
  args.push("-movflags", "+faststart", out);
  execFileSync("ffmpeg", args);
  return probeMedia(out);
}

export function ingestImage({ source, outPath, credit = "" }) {
  const local = source.startsWith("file://") ? source.slice(7) : source;
  if (!existsSync(local)) throw new Error(`image source not found: ${source}`);
  const meta = normalizeImageFile(local, outPath);
  const attr = recordAttribution(outPath, {
    kind: "image",
    source_url: resolve(local),
    author: "",
    license: "",
    license_url: "",
    credit,
    width: meta.width,
    height: meta.height,
  });
  return { image_path: resolve(outPath), ...meta, attribution: attr };
}

export function ingestClip({ source, outPath, start = 0, duration = 6, fps = 30, keepAudio = false, credit = "" }) {
  const local = source.startsWith("file://") ? source.slice(7) : source;
  if (!existsSync(local)) throw new Error(`video source not found: ${source}`);
  const meta = normalizeClipFile(local, outPath, { start, duration, fps, keepAudio });
  const attr = recordAttribution(outPath, {
    kind: "clip",
    source_url: resolve(local),
    author: "",
    license: "",
    license_url: "",
    credit,
    width: meta.width,
    height: meta.height,
    duration: +meta.duration.toFixed(3),
  });
  return { clip_path: resolve(outPath), ...meta, attribution: attr };
}

async function runCli() {
  const args = process.argv.slice(2);
  const sub = args[0];
  if (!sub || sub === "--help" || sub === "-h" || !["image", "clip"].includes(sub)) {
    process.stderr.write(
      "Usage:\n" +
      "  node scripts/media.mjs image <URL|wikimedia:query|path> <out.jpg|png> [--credit '...']\n" +
      "  node scripts/media.mjs clip  <URL|wikimedia:query|path> <out.mp4> [--start 0] [--duration 6] [--fps 30] [--keep-audio] [--credit '...']\n",
    );
    process.exit(2);
  }
  const opt = (k, d = null) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const has = (k) => args.includes(k);
  const source = args[1];
  const outPath = args[2];
  if (!source || !outPath) {
    process.stderr.write("Missing <source> or <outPath>\n");
    process.exit(2);
  }
  const creditOverride = opt("--credit", "");
  const tmp = mkdtempSync(join(tmpdir(), "vf-media-"));
  try {
    let meta = { source_url: source, author: "", license: "", license_url: "", credit: creditOverride };
    let localInput = source;
    if (source.toLowerCase().startsWith("wikimedia:")) {
      const q = source.slice("wikimedia:".length);
      const hit = sub === "image" ? await searchWikimediaImage(q) : await searchWikimediaVideo(q);
      localInput = join(tmp, sub === "image" ? "wiki.img" : "wiki.vid");
      await downloadFile(hit.url, localInput);
      meta = {
        source_url: hit.page_url,
        author: hit.author,
        license: hit.license,
        license_url: hit.license_url,
        credit: creditOverride || hit.credit,
      };
    } else if (/^https?:\/\//i.test(source)) {
      localInput = join(tmp, sub === "image" ? "dl.img" : "dl.mp4");
      await downloadFile(source, localInput);
    } else {
      localInput = source.startsWith("file://") ? source.slice(7) : source;
      if (!existsSync(localInput)) throw new Error(`source not found: ${source}`);
    }

    const startVal = Number(opt("--start", "0"));
    const durVal = Number(opt("--duration", "6"));
    const fpsVal = Number(opt("--fps", "30"));
    if (sub === "clip") {
      if (!Number.isFinite(startVal) || startVal < 0) throw new Error(`invalid --start: ${opt("--start", "0")}`);
      if (!Number.isFinite(durVal) || durVal <= 0) throw new Error(`invalid --duration: ${opt("--duration", "6")}`);
      if (!Number.isFinite(fpsVal) || fpsVal <= 0) throw new Error(`invalid --fps: ${opt("--fps", "30")}`);
    }

    const res = sub === "image"
      ? normalizeImageFile(localInput, outPath)
      : normalizeClipFile(localInput, outPath, {
          start: startVal,
          duration: durVal,
          fps: fpsVal,
          keepAudio: has("--keep-audio"),
        });

    const attribution = recordAttribution(outPath, {
      kind: sub,
      ...meta,
      width: res.width,
      height: res.height,
      ...(sub === "clip" ? { duration: +res.duration.toFixed(3) } : {}),
    });
    process.stdout.write(JSON.stringify({ out_path: resolve(outPath), ...res, attribution }) + "\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    process.stderr.write(`media: ${err.message}\n`);
    process.exit(1);
  });
}
