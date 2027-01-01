#!/usr/bin/env node
// Local frame-pinned browser review server & agent feedback loop.
// Adapted from petergyang/video-explainer scripts/review_page.py (MIT License, Copyright (c) 2026 Peter Yang).
// Pure Node (node:http); zero external runtime dependencies.
//
// Usage:
//   node scripts/review-server.mjs <project-dir> [--video <mp4>] [--port 8791] [--no-open] [--gate <label>] [--timeout 7200]
//   node scripts/review-server.mjs --demo [--port 8791] [--no-open] [--timeout 7200]
//   node scripts/review-server.mjs --poll <project-dir> [--timeout 3600]
//   node scripts/review-server.mjs --ack <project-dir> <batch_id> [--resolution "..."]
//   node scripts/review-server.mjs --status <project-dir>

import http from "node:http";
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync,
  readdirSync, statSync, createReadStream, unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join, dirname, basename, extname } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { addEvent } from "./lib/telemetry-events.mjs";
import { createLiveCommentManager } from "./lib/live-comments.mjs";
import { createScriptedDemoWorker, initDemoProject } from "./lib/scripted-demo-agent.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_TEMPLATE_PATH = join(HERE, "lib", "review-ui.html");
const MAX_PAYLOAD_BYTES = 1048576;

function atomicWrite(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function resolveReviewDir(dirOrReview) {
  const p = resolve(dirOrReview);
  if (basename(p) === "review") return p;
  if (existsSync(join(p, "manifest.json")) || existsSync(join(p, "review"))) return join(p, "review");
  return p;
}

export function extractScenesFromManifest(manifest = {}) {
  const scenes = [];
  let cursorMs = 0;
  for (const s of manifest.scenes ?? []) {
    const inMs = Number.isFinite(s.in_ms) ? s.in_ms : cursorMs;
    const durMs = Number.isFinite(s.out_ms)
      ? Math.max(100, s.out_ms - inMs)
      : Number.isFinite(s.duration_ms)
        ? s.duration_ms
        : Math.round((Number.isFinite(s.duration_estimate_s) ? s.duration_estimate_s : 4) * 1000);
    const outMs = Number.isFinite(s.out_ms) ? s.out_ms : inMs + durMs;
    cursorMs = outMs;
    scenes.push({
      id: s.id || `s${scenes.length + 1}`,
      start: +(inMs / 1000).toFixed(3),
      end: +(outMs / 1000).toFixed(3),
      layout: s.visual?.source || "code",
      visual: s.visual?.visual_brief || s.visual?.component || s.title || "",
      spoken: s.tts_script || s.lyrics_line || "",
    });
  }
  return scenes;
}

export function probeVideo(videoPath) {
  if (!videoPath || !existsSync(videoPath)) return { durationS: 0, fps: 30 };
  try {
    const raw = execFileSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate:format=duration", "-of", "json", videoPath],
      { encoding: "utf8" },
    );
    const j = JSON.parse(raw);
    const dur = parseFloat(j.format?.duration || "0") || 0;
    const rateStr = j.streams?.[0]?.r_frame_rate || "30/1";
    const [n, d] = rateStr.split("/").map(Number);
    const fps = n && d ? Math.round(n / d) : 30;
    return { durationS: dur, fps };
  } catch {
    return { durationS: 0, fps: 30 };
  }
}

export function saveCommentFrames(comments, videoPath, outDir) {
  const frames = {};
  if (!videoPath || !existsSync(videoPath) || !comments?.length) return frames;
  mkdirSync(outDir, { recursive: true });
  for (let i = 0; i < comments.length; i++) {
    const t = Number(comments[i].t || 0);
    const name = `${String(i + 1).padStart(2, "0")}-${t.toFixed(2)}.jpg`;
    const dst = join(outDir, name);
    const r = spawnSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-ss", t.toFixed(3), "-i", videoPath,
      "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", dst,
    ]);
    if (r.status === 0 && existsSync(dst)) {
      frames[i] = dst;
    }
  }
  return frames;
}

export function formatNotesMarkdown({ comments = [], overall = "", quality_score = null, gate = null }, scenes, videoPath, frames = {}) {
  const byId = Object.fromEntries((scenes || []).map((s) => [s.id, s]));
  const lines = [`# Review notes: ${videoPath ? basename(videoPath) : "storyboard"}`, ""];
  if (gate) lines.push(`Gate: ${gate}`, "");
  if (Number.isInteger(quality_score)) lines.push(`Quality tap: ${quality_score}/5`, "");
  comments.forEach((c, i) => {
    const s = byId[c.scene] || {};
    const mins = Math.floor(c.t / 60);
    const secs = (c.t % 60).toFixed(2).padStart(5, "0");
    const reasonTag = c.reason ? ` [${c.reason}]` : "";
    lines.push(`## ${mins}:${secs} · ${c.scene}${reasonTag} (${s.layout || ""}, ${s.visual || ""})`);
    if (s.spoken) lines.push(`Says: “${s.spoken}”`);
    if (frames[i]) lines.push(`Frame: ${frames[i]}`);
    lines.push("", c.note, "");
  });
  if (overall && overall.trim()) {
    lines.push("## Overall", overall.trim(), "");
  }
  if (!comments.length && !(overall && overall.trim())) {
    lines.push("Looks good. No notes.", "");
  }
  return lines.join("\n").trim() + "\n";
}

function pendingBatchFiles(reviewDir) {
  const acked = new Set(readJsonSafe(join(reviewDir, "acknowledged.json"), []));
  const folder = join(reviewDir, "feedback-batches");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => f.endsWith(".json") && !acked.has(f.slice(0, -5)))
    .sort()
    .map((f) => join(folder, f));
}

export function agentStatus(reviewDir) {
  const dir = resolveReviewDir(reviewDir);
  const lease = readJsonSafe(join(dir, "listener.json"), {});
  const received = readJsonSafe(join(dir, "received.json"), {});
  const pending = pendingBatchFiles(dir);
  const listening = Date.now() - (lease.at || 0) < 10000;
  const state = listening
    ? "listening"
    : pending.length && Date.now() - (received.at || 0) < 1800000
      ? "received"
      : "idle";
  return { state, pending: pending.length };
}

export async function pollFeedback(reviewDirOrProj, { timeoutMs = 3600000 } = {}) {
  const reviewDir = resolveReviewDir(reviewDirOrProj);
  mkdirSync(reviewDir, { recursive: true });
  const leasePath = join(reviewDir, "listener.json");
  const currentLease = readJsonSafe(leasePath, {});
  if (Date.now() - (currentLease.at || 0) < 10000 && currentLease.pid !== process.pid) {
    throw new Error("Another agent is already listening for this review.");
  }
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      atomicWrite(leasePath, JSON.stringify({ token, pid: process.pid, at: Date.now() }));
      const pending = pendingBatchFiles(reviewDir);
      if (pending.length) {
        const batch = readJsonSafe(pending[0]);
        if (batch) {
          atomicWrite(join(reviewDir, "received.json"), JSON.stringify({ batch_id: batch.batch_id, at: Date.now() }));
          return batch;
        }
      }
      await new Promise((r) => setTimeout(r, Math.min(250, Math.max(20, deadline - Date.now()))));
    }
    return { status: "timeout" };
  } finally {
    const latest = readJsonSafe(leasePath, {});
    if (latest.token === token && existsSync(leasePath)) {
      try { unlinkSync(leasePath); } catch {}
    }
  }
}

export function acknowledgeFeedback(reviewDirOrProj, batchId, { projDir = null, resolution = "" } = {}) {
  const reviewDir = resolveReviewDir(reviewDirOrProj);
  if (!/^[0-9]+-[a-f0-9]{8}$/.test(batchId)) {
    throw new Error(`Invalid feedback batch ID: ${batchId}`);
  }
  const batchPath = join(reviewDir, "feedback-batches", `${batchId}.json`);
  if (!existsSync(batchPath)) {
    throw new Error(`Feedback batch does not exist: ${batchId}`);
  }
  const batch = readJsonSafe(batchPath, {});
  const ackPath = join(reviewDir, "acknowledged.json");
  const acked = new Set(readJsonSafe(ackPath, []));
  acked.add(batchId);
  atomicWrite(ackPath, JSON.stringify([...acked].sort(), null, 2));

  // Record structured review, quality, and approval/correction telemetry when configured
  const projectRoot = projDir
    ? resolve(projDir)
    : basename(reviewDir) === "review"
      ? dirname(reviewDir)
      : null;
  if (projectRoot && existsSync(join(projectRoot, "telemetry", "rules.json"))) {
    const artifact = batch.artifact || "review-video";
    const endIso = batch.submitted_at || new Date().toISOString();
    const startMs = Date.parse(batch.review_start_at || "");
    const endMs = Date.parse(endIso);
    const startIso = Number.isFinite(startMs) && startMs < endMs
      ? new Date(startMs).toISOString()
      : new Date(endMs - 1000).toISOString();

    addEvent(projectRoot, {
      kind: "review",
      artifact,
      start: startIso,
      end: endIso,
      source: "review-server",
      ...(batch.gate ? { note: `gate:${batch.gate}` } : {}),
    });

    if (Number.isInteger(batch.quality_score) && batch.quality_score >= 1 && batch.quality_score <= 5) {
      addEvent(projectRoot, {
        kind: "quality",
        artifact,
        score: batch.quality_score,
        labelled_by: "human",
        source: "review-server",
        ...(batch.gate ? { gate: batch.gate } : {}),
      });
    }

    if (batch.approved) {
      addEvent(projectRoot, {
        kind: "approval",
        note: `Approved ${artifact} via review-server`,
        source: "review-server",
        ...(batch.gate ? { gate: batch.gate } : {}),
      });
    } else {
      const noteSummary = `${batch.notes?.length || 0} note(s)${batch.overall ? `: ${batch.overall}` : ""}${resolution ? ` -> ${resolution}` : ""}`;
      addEvent(projectRoot, {
        kind: "correction",
        note: noteSummary,
        source: "review-server",
        ...(batch.gate ? { gate: batch.gate } : {}),
      });
    }
  }

  return { status: "acknowledged", batch_id: batchId };
}

function guessContentType(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".webm") return "video/webm";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".png") return "image/png";
  return "application/octet-stream";
}

function serveFileWithRange(req, res, filePath) {
  if (!filePath || !existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const size = statSync(filePath).size;
  const ctype = guessContentType(filePath);
  const isHead = req.method === "HEAD";
  const rng = req.headers.range;
  if (!rng) {
    res.writeHead(200, { "Content-Type": ctype, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" });
    if (isHead) { res.end(); return; }
    const stream = createReadStream(filePath);
    stream.on("error", () => { if (!res.headersSent) res.writeHead(500); res.destroy(); });
    res.on("close", () => stream.destroy());
    stream.pipe(res);
    return;
  }
  const m = /^bytes=(\d*)-(\d*)$/.exec(rng.trim());
  if (!m || (!m[1] && !m[2])) {
    res.writeHead(416, { "Content-Range": `bytes */${size}`, "Content-Length": 0 });
    res.end();
    return;
  }
  let start, end;
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) {
    res.writeHead(416, { "Content-Range": `bytes */${size}`, "Content-Length": 0 });
    res.end();
    return;
  }
  res.writeHead(206, {
    "Content-Type": ctype,
    "Accept-Ranges": "bytes",
    "Content-Range": `bytes ${start}-${end}/${size}`,
    "Content-Length": end - start + 1,
    "Cache-Control": "no-cache",
  });
  if (isHead) { res.end(); return; }
  const stream = createReadStream(filePath, { start, end });
  stream.on("error", () => { if (!res.headersSent) res.writeHead(500); res.destroy(); });
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

function checkSameOrigin(req, res) {
  const origin = req.headers.origin;
  const fetchSite = req.headers["sec-fetch-site"];
  if (fetchSite && !["same-origin", "none"].includes(String(fetchSite))) {
    res.writeHead(403);
    res.end("Forbidden cross-site request");
    return false;
  }
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) {
        res.writeHead(403);
        res.end("Forbidden origin");
        return false;
      }
    } catch {
      res.writeHead(403);
      res.end("Forbidden origin");
      return false;
    }
  }
  return true;
}

function readJsonBody(req, res, cb) {
  const chunks = [];
  let totalBytes = 0;
  let aborted = false;
  req.on("data", (chunk) => {
    if (aborted) return;
    totalBytes += chunk.length;
    if (totalBytes > MAX_PAYLOAD_BYTES) {
      aborted = true;
      res.writeHead(413);
      res.end("Payload too large");
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (aborted) return;
    let data;
    try {
      data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not object");
    } catch {
      res.writeHead(400);
      res.end("Invalid JSON");
      return;
    }
    cb(data);
  });
}

export async function createReviewServer({
  projDir,
  videoPath = null,
  gate = null,
  port = 8791,
  commentWorker = null,
  stepDelayMs = 600,
  renderDelayMs = 700,
} = {}) {
  const root = resolve(projDir);
  const manifestPath = join(root, "manifest.json");
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : { scenes: [], fps: 30 };
  const scenes = extractScenesFromManifest(manifest);
  const reviewDir = join(root, "review");
  mkdirSync(reviewDir, { recursive: true });

  const previewContact = join(root, "output", "preview-contact.jpg");
  const resolvedVideo = videoPath && existsSync(resolve(videoPath)) ? resolve(videoPath) : null;
  const hasVideo = !!resolvedVideo;
  const probe = hasVideo ? probeVideo(resolvedVideo) : { durationS: scenes.at(-1)?.end || 10, fps: manifest.fps || 30 };
  const dur = Math.max(0.5, probe.durationS || scenes.at(-1)?.end || 10);
  const fps = probe.fps || manifest.fps || 30;

  // Generate poster for video or use preview contact sheet
  const posterPath = join(reviewDir, "poster.jpg");
  if (hasVideo) {
    spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", resolvedVideo, "-frames:v", "1", "-q:v", "3", posterPath]);
  } else if (existsSync(previewContact)) {
    writeFileSync(posterPath, readFileSync(previewContact));
  }

  const sseClients = new Set();
  const broadcastState = (snapshot) => {
    const payload = `event: state\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const client of sseClients) {
      try { client.write(payload); } catch { sseClients.delete(client); }
    }
  };

  const resolvedWorker = commentWorker === "scripted-demo"
    ? createScriptedDemoWorker({ baseVideoPath: resolvedVideo, stepDelayMs, renderDelayMs })
    : commentWorker;

  const liveManager = createLiveCommentManager({
    reviewDir,
    baseVideoPath: resolvedVideo,
    fps,
    worker: resolvedWorker,
    onStateChange: broadcastState,
  });

  const liveConfig = {
    enabled: true,
    agentEnabled: !!resolvedWorker,
    scripted: !!resolvedWorker?.scripted,
    agentLabel: resolvedWorker?.label || "Live queue (no worker attached)",
    suggestions: resolvedWorker?.suggestions || [],
  };

  const safeJson = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  const uiHtml = readFileSync(UI_TEMPLATE_PATH, "utf8")
    .replace("__VIDEO_SRC__", () => (hasVideo ? `/video?v=${liveManager.getVideoVersion()}` : ""))
    .replace("__POSTER_SRC__", () => (existsSync(posterPath) ? `/poster?v=${Date.now()}` : ""))
    .replace("__SCENES_JSON__", () => safeJson(scenes))
    .replace("__DUR__", () => String(dur))
    .replace("__FPS__", () => String(fps))
    .replace("__HAS_VIDEO__", () => (hasVideo ? "true" : "false"))
    .replace("__GATE_JSON__", () => safeJson(gate || null))
    .replace("__LIVE_CONFIG_JSON__", () => safeJson(liveConfig));

  const versionStamp = Date.now();
  const artifactName = resolvedVideo ? basename(resolvedVideo) : "preview-storyboard";

  const sseKeepalive = setInterval(() => {
    for (const client of sseClients) {
      try { client.write(": ping\n\n"); } catch { sseClients.delete(client); }
    }
  }, 15000);
  sseKeepalive.unref();

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || "/").split("?")[0];
    if (req.method === "GET" || req.method === "HEAD") {
      if (reqPath === "/" || reqPath === "/index.html") {
        const body = Buffer.from(uiHtml, "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
      if (reqPath === "/api/health") {
        const body = JSON.stringify({ ok: true, reviewDir, projDir: root, liveComments: true });
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
      if (reqPath === "/api/status") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify(agentStatus(reviewDir)));
        return;
      }
      if (reqPath === "/api/version") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify({ version: versionStamp, videoVersion: liveManager.getVideoVersion() }));
        return;
      }
      if (reqPath === "/api/comments") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify(liveManager.getState()));
        return;
      }
      if (reqPath === "/api/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        sseClients.add(res);
        res.write(`event: state\ndata: ${JSON.stringify(liveManager.getState())}\n\n`);
        req.on("close", () => { sseClients.delete(res); });
        return;
      }
      if (reqPath.startsWith("/api/live-frames/")) {
        const rawName = decodeURIComponent(reqPath.slice("/api/live-frames/".length));
        const framePath = liveManager.resolveFramePath(rawName);
        if (!framePath) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        serveFileWithRange(req, res, framePath);
        return;
      }
      if (reqPath === "/video") {
        serveFileWithRange(req, res, liveManager.getActiveVideoPath());
        return;
      }
      if (reqPath === "/poster") {
        serveFileWithRange(req, res, existsSync(posterPath) ? posterPath : null);
        return;
      }
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    if (req.method === "POST" && reqPath === "/api/comments") {
      if (!checkSameOrigin(req, res)) return;
      readJsonBody(req, res, (data) => {
        if (typeof data.t !== "number" || !Number.isFinite(data.t) || typeof data.note !== "string" || !data.note.trim()) {
          res.writeHead(400);
          res.end("Invalid comment payload");
          return;
        }
        if (data.scene !== undefined && typeof data.scene !== "string") {
          res.writeHead(400);
          res.end("Invalid scene");
          return;
        }
        const comment = liveManager.addComment({
          t: data.t,
          frame: Number.isInteger(data.frame) ? data.frame : Math.round(data.t * fps),
          scene: data.scene || scenes[0]?.id || "s1",
          reason: typeof data.reason === "string" && data.reason.trim() ? data.reason.trim() : undefined,
          note: data.note,
        });
        res.writeHead(201, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
        res.end(JSON.stringify({ ok: true, comment, state: liveManager.getState() }));
      });
      return;
    }

    const undoMatch = req.method === "POST" && /^\/api\/comments\/([a-zA-Z0-9_-]+)\/undo$/.exec(reqPath);
    if (undoMatch) {
      if (!checkSameOrigin(req, res)) return;
      const updated = liveManager.undoComment(undoMatch[1]);
      if (!updated) {
        res.writeHead(404);
        res.end("Comment not found");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
      res.end(JSON.stringify({ ok: true, comment: updated, state: liveManager.getState() }));
      return;
    }

    const commentMatch = /^\/api\/comments\/([a-zA-Z0-9_-]+)$/.exec(reqPath);
    if (commentMatch && req.method === "PATCH") {
      if (!checkSameOrigin(req, res)) return;
      readJsonBody(req, res, (data) => {
        if (typeof data.note !== "string" || !data.note.trim()) {
          res.writeHead(400);
          res.end("Invalid comment note");
          return;
        }
        const updated = liveManager.editComment(commentMatch[1], {
          note: data.note,
          reason: data.reason,
        });
        if (!updated) {
          res.writeHead(404);
          res.end("Comment not found");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
        res.end(JSON.stringify({ ok: true, comment: updated, state: liveManager.getState() }));
      });
      return;
    }

    if (commentMatch && req.method === "DELETE") {
      if (!checkSameOrigin(req, res)) return;
      const ok = liveManager.deleteComment(commentMatch[1]);
      if (!ok) {
        res.writeHead(404);
        res.end("Comment not found");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
      res.end(JSON.stringify({ ok: true, state: liveManager.getState() }));
      return;
    }

    if (req.method === "POST" && reqPath === "/api/feedback") {
      if (!checkSameOrigin(req, res)) return;
      readJsonBody(req, res, (data) => {
        try {
          if (data.comments !== undefined && !Array.isArray(data.comments)) throw new Error("comments");
          if (data.overall !== undefined && typeof data.overall !== "string") throw new Error("overall");
          for (const c of data.comments || []) {
            if (!c || typeof c !== "object" || typeof c.t !== "number" || typeof c.note !== "string" || typeof c.scene !== "string") {
              throw new Error("comment item");
            }
          }
        } catch {
          res.writeHead(400);
          res.end("Invalid feedback JSON");
          return;
        }

        const activeVideo = liveManager.getActiveVideoPath();
        const comments = data.comments || [];
        const overall = (data.overall || "").trim();
        const qualityScore = Number.isInteger(data.quality_score) ? data.quality_score : null;
        const batchId = `${Date.now()}000000-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
        const frames = saveCommentFrames(comments, activeVideo, join(reviewDir, "frames", batchId));
        const markdown = formatNotesMarkdown({ comments, overall, quality_score: qualityScore, gate }, scenes, activeVideo, frames);
        const batchFolder = join(reviewDir, "feedback-batches");
        const mdPath = join(batchFolder, `${batchId}.md`);
        atomicWrite(mdPath, markdown);

        const approved = comments.length === 0 && !overall;
        const batch = {
          status: "feedback",
          batch_id: batchId,
          artifact: artifactName,
          gate: gate || null,
          submitted_at: new Date().toISOString(),
          review_start_at: data.review_start_at || null,
          quality_score: qualityScore,
          approved,
          feedback_path: mdPath,
          feedback: markdown,
          notes: comments.map((c, idx) => ({
            ...c,
            frame: Number.isInteger(c.frame) ? c.frame : Math.round(c.t * fps),
            frame_path: frames[idx] || null,
          })),
          overall,
        };
        atomicWrite(join(batchFolder, `${batchId}.json`), JSON.stringify(batch, null, 2));
        atomicWrite(join(reviewDir, "feedback.md"), markdown);

        const reply = JSON.stringify({ ok: true, batch_id: batchId, agent: agentStatus(reviewDir).state });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(reply);
      });
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, "127.0.0.1", () => resolveListen());
  });
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}/`;
  atomicWrite(join(reviewDir, "review-server.json"), JSON.stringify({ url, pid: process.pid, started_at: new Date().toISOString() }, null, 2));

  return {
    url,
    port: addr.port,
    reviewDir,
    liveManager,
    close: async () => {
      clearInterval(sseKeepalive);
      for (const client of sseClients) {
        try { client.end(); } catch {}
      }
      sseClients.clear();
      await liveManager.close();
      await new Promise((r) => server.close(() => r()));
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d = null) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const has = (k) => args.includes(k);

  if (!args.length || has("--help") || has("-h")) {
    process.stderr.write(
      "Usage:\n" +
      "  node scripts/review-server.mjs <project-dir> [--video <mp4>] [--port 8791] [--no-open] [--gate <label>] [--timeout 7200]\n" +
      "  node scripts/review-server.mjs --demo [--dir <demo-dir>] [--port 8791] [--no-open] [--timeout 7200]\n" +
      "  node scripts/review-server.mjs --poll <project-dir> [--timeout 3600]\n" +
      "  node scripts/review-server.mjs --ack <project-dir> <batch_id> [--resolution '...']\n" +
      "  node scripts/review-server.mjs --status <project-dir>\n",
    );
    process.exit(2);
  }

  if (has("--demo")) {
    const demoDir = resolve(opt("--dir", join(tmpdir(), "vf-live-comments-demo")));
    const demo = await initDemoProject(demoDir);
    const port = Number(opt("--port", "8791"));
    const timeoutSec = Number(opt("--timeout", "7200"));
    const stepDelayMs = Number(opt("--step-delay", "600"));
    const renderDelayMs = Number(opt("--render-delay", "700"));
    let srv;
    try {
      srv = await createReviewServer({
        projDir: demo.projDir,
        videoPath: demo.videoPath,
        gate: "Scripted Demo",
        port,
        commentWorker: "scripted-demo",
        stepDelayMs,
        renderDelayMs,
      });
    } catch {
      srv = await createReviewServer({
        projDir: demo.projDir,
        videoPath: demo.videoPath,
        gate: "Scripted Demo",
        port: 0,
        commentWorker: "scripted-demo",
        stepDelayMs,
        renderDelayMs,
      });
    }
    process.stdout.write(
      `Live comments demo (scripted stand-in, no model call): ${srv.url}\n` +
      `Demo project dir: ${demo.projDir}\n`,
    );
    if (!has("--no-open") && process.platform === "darwin") {
      spawnSync("open", [srv.url], { stdio: "ignore" });
    }
    await new Promise((r) => setTimeout(r, timeoutSec * 1000));
    await srv.close();
    return;
  }

  if (has("--poll")) {
    const dir = opt("--poll");
    const timeoutMs = Number(opt("--timeout", "3600")) * 1000;
    const batch = await pollFeedback(dir, { timeoutMs });
    process.stdout.write(JSON.stringify(batch) + "\n");
    process.exit(batch.status === "timeout" ? 1 : 0);
  }

  if (has("--ack")) {
    const idx = args.indexOf("--ack");
    const dir = args[idx + 1];
    const batchId = args[idx + 2];
    const resolution = opt("--resolution", "");
    const out = acknowledgeFeedback(dir, batchId, { resolution });
    process.stdout.write(JSON.stringify(out) + "\n");
    return;
  }

  if (has("--status")) {
    const dir = opt("--status");
    process.stdout.write(JSON.stringify(agentStatus(dir)) + "\n");
    return;
  }

  const VALUE_FLAGS = new Set(["--video", "--port", "--gate", "--timeout", "--poll", "--status", "--resolution"]);
  const projArg = args.find((x, i) => !x.startsWith("--") && !VALUE_FLAGS.has(args[i - 1] ?? ""));
  const projDir = resolve(projArg || ".");
  let videoPath = opt("--video", null);
  if (!videoPath && existsSync(join(projDir, "output"))) {
    const mp4s = readdirSync(join(projDir, "output"))
      .filter((f) => f.endsWith(".mp4"))
      .map((f) => join(projDir, "output", f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    videoPath = mp4s[0] || null;
  }

  const port = Number(opt("--port", "8791"));
  const gate = opt("--gate", null);
  const timeoutSec = Number(opt("--timeout", "7200"));
  let srv;
  try {
    srv = await createReviewServer({ projDir, videoPath, gate, port });
  } catch {
    srv = await createReviewServer({ projDir, videoPath, gate, port: 0 });
  }
  process.stdout.write(`Review page: ${srv.url}\nPoll for feedback with: node scripts/review-server.mjs --poll ${projDir}\n`);

  if (!has("--no-open") && process.platform === "darwin") {
    spawnSync("open", [srv.url], { stdio: "ignore" });
  }

  await new Promise((r) => setTimeout(r, timeoutSec * 1000));
  await srv.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  });
}
