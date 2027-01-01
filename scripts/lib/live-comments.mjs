// Live frame-pinned comment store, ordered worker queue, before/after frame capture,
// mid-work restart on edit, and per-comment undo. Pure Node + ffmpeg.

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { runFfmpegAsync } from "./scripted-demo-agent.mjs";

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

export async function extractFrameJpeg(videoPath, tSec, outPath, { signal } = {}) {
  if (!videoPath || !existsSync(videoPath)) return null;
  mkdirSync(dirname(outPath), { recursive: true });
  const tmp = `${outPath}.${randomUUID()}.tmp.jpg`;
  const t = Math.max(0, Number(tSec) || 0);
  try {
    await runFfmpegAsync(
      [
        "-nostdin", "-v", "error", "-y",
        "-ss", t.toFixed(3), "-i", videoPath,
        "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "4",
        tmp,
      ],
      { signal },
    );
    if (!existsSync(tmp)) return null;
    renameSync(tmp, outPath);
    return outPath;
  } catch (err) {
    if (existsSync(tmp)) {
      try { unlinkSync(tmp); } catch {}
    }
    if (err?.name === "AbortError") throw err;
    return null;
  }
}

export function createLiveCommentManager({
  reviewDir,
  baseVideoPath = null,
  fps = 30,
  worker = null,
  onStateChange = null,
} = {}) {
  const storePath = join(reviewDir, "live-comments.json");
  const liveDir = join(reviewDir, "live");
  const framesDir = join(liveDir, "frames");
  const videosDir = join(liveDir, "videos");
  mkdirSync(framesDir, { recursive: true });
  mkdirSync(videosDir, { recursive: true });

  const initial = readJsonSafe(storePath, null);
  const state = {
    version: 1,
    videoVersion: Number.isInteger(initial?.videoVersion) ? initial.videoVersion : 1,
    activeVideoRel: typeof initial?.activeVideoRel === "string" ? initial.activeVideoRel : null,
    nextSeq: Number.isInteger(initial?.nextSeq) ? initial.nextSeq : 1,
    comments: Array.isArray(initial?.comments) ? initial.comments : [],
  };

  // Recover comments interrupted in "working" from a previous process exit
  let recovered = false;
  for (const c of state.comments) {
    if (c.status === "working") {
      c.status = "seen";
      recovered = true;
    }
  }

  let closed = false;
  let running = false;
  let needsRebuild = false;
  let currentJob = null; // { commentId, revision, abortController }
  let idleResolvers = [];

  function persist() {
    atomicWrite(storePath, JSON.stringify(state, null, 2));
  }

  function notify() {
    if (typeof onStateChange === "function") {
      try { onStateChange(getPublicState()); } catch {}
    }
  }

  function resolveIdleIfDone() {
    if (!running && !needsRebuild && !findNextQueued()) {
      const waiters = idleResolvers;
      idleResolvers = [];
      for (const r of waiters) r();
    }
  }

  function getActiveVideoPath() {
    if (state.activeVideoRel) {
      const candidate = join(reviewDir, state.activeVideoRel);
      if (existsSync(candidate)) return candidate;
    }
    return baseVideoPath && existsSync(baseVideoPath) ? baseVideoPath : null;
  }

  function getVideoVersion() {
    return state.videoVersion;
  }

  function findNextQueued() {
    return state.comments
      .filter((c) => c.status === "seen")
      .sort((a, b) => a.seq - b.seq)[0] || null;
  }

  function getAppliedCommentsUpTo(targetSeq = Infinity) {
    return state.comments
      .filter((c) => c.status === "new version ready" && c.seq <= targetSeq)
      .sort((a, b) => a.seq - b.seq);
  }

  function getActiveCommentsForComment(target) {
    // All already-ready comments plus the target comment itself, ordered by seq
    const active = state.comments.filter(
      (c) => (c.status === "new version ready" && c.id !== target.id) || c.id === target.id,
    );
    return active.sort((a, b) => a.seq - b.seq);
  }

  function formatCommentPublic(c) {
    return {
      ...c,
      before_url: c.before_frame ? `/api/live-frames/${encodeURIComponent(basename(c.before_frame))}` : null,
      after_url: c.after_frame ? `/api/live-frames/${encodeURIComponent(basename(c.after_frame))}` : null,
    };
  }

  function getPublicState() {
    return {
      videoVersion: state.videoVersion,
      agentEnabled: !!worker,
      scripted: !!worker?.scripted,
      agentLabel: worker?.label || "Live queue (no worker attached)",
      suggestions: worker?.suggestions || [],
      comments: state.comments
        .slice()
        .sort((a, b) => a.seq - b.seq)
        .map(formatCommentPublic),
    };
  }

  async function runRebuild(signal) {
    if (!worker?.rebuildVideo) return;
    const active = getAppliedCommentsUpTo(Infinity);
    const nextVer = state.videoVersion + 1;
    const outPath = join(videosDir, `v${nextVer}.mp4`);
    const res = await worker.rebuildVideo({ activeComments: active, outVideoPath: outPath, signal });
    if (signal.aborted || closed) return;
    if (res?.videoPath && existsSync(res.videoPath)) {
      state.videoVersion = nextVer;
      state.activeVideoRel = join("live", "videos", `v${nextVer}.mp4`);
      persist();
      notify();
    }
  }

  async function processOne(comment) {
    const rev = comment.revision;
    const ac = new AbortController();
    currentJob = { commentId: comment.id, revision: rev, abortController: ac };

    try {
      const beforeVideoPath = getActiveVideoPath();
      const beforeName = `${comment.id}-r${rev}-before.jpg`;
      const beforePath = join(framesDir, beforeName);
      if (!comment.before_frame && beforeVideoPath) {
        const extracted = await extractFrameJpeg(beforeVideoPath, comment.t, beforePath, { signal: ac.signal });
        if (extracted) {
          comment.before_frame = beforeName;
          persist();
        }
      }

      const nextVer = state.videoVersion + 1;
      const outPath = join(videosDir, `v${nextVer}.mp4`);
      const activeComments = getActiveCommentsForComment(comment);

      const res = await worker.applyComment({
        comment: { ...comment },
        activeComments: activeComments.map((x) => ({ ...x })),
        beforeVideoPath,
        outVideoPath: outPath,
        signal: ac.signal,
        onWorking: () => {
          if (ac.signal.aborted || closed) return;
          const live = state.comments.find((x) => x.id === comment.id);
          if (!live || live.revision !== rev || live.status === "undone") return;
          live.status = "working";
          live.started_at = new Date().toISOString();
          live.updated_at = live.started_at;
          persist();
          notify();
        },
      });

      if (ac.signal.aborted || closed) return;
      const live = state.comments.find((x) => x.id === comment.id);
      if (!live || live.revision !== rev || live.status === "undone") return;

      const renderedPath = res?.videoPath && existsSync(res.videoPath) ? res.videoPath : outPath;
      const afterName = `${comment.id}-r${rev}-after.jpg`;
      const afterPath = join(framesDir, afterName);
      if (renderedPath && existsSync(renderedPath)) {
        const extracted = await extractFrameJpeg(renderedPath, live.t, afterPath, { signal: ac.signal });
        if (extracted) live.after_frame = afterName;
        state.videoVersion = nextVer;
        state.activeVideoRel = join("live", "videos", `v${nextVer}.mp4`);
      }

      live.status = "new version ready";
      live.ready_at = new Date().toISOString();
      live.updated_at = live.ready_at;
      live.video_version = state.videoVersion;
      live.change_label = res?.changeLabel || "Updated video";
      live.agent_label = res?.agentLabel || worker.label || null;
      persist();
      notify();
    } catch (err) {
      if (err?.name === "AbortError" || ac.signal.aborted || closed) {
        return;
      }
      const live = state.comments.find((x) => x.id === comment.id);
      if (live && live.revision === rev && live.status !== "undone") {
        live.status = "failed";
        live.error = err?.message || String(err);
        live.updated_at = new Date().toISOString();
        persist();
        notify();
      }
    } finally {
      if (currentJob?.abortController === ac) {
        currentJob = null;
      }
    }
  }

  async function pumpQueue() {
    if (running || closed || !worker) {
      resolveIdleIfDone();
      return;
    }
    running = true;
    try {
      while (!closed) {
        if (needsRebuild) {
          needsRebuild = false;
          const ac = new AbortController();
          currentJob = { commentId: "__rebuild__", revision: 0, abortController: ac };
          try {
            await runRebuild(ac.signal);
          } catch (err) {
            if (err?.name !== "AbortError") {
              // ignore non-abort rebuild failure only after surfacing
            }
          } finally {
            if (currentJob?.abortController === ac) currentJob = null;
          }
          continue;
        }
        const next = findNextQueued();
        if (!next) break;
        await processOne(next);
      }
    } finally {
      running = false;
      if (!closed && (needsRebuild || findNextQueued())) {
        queueMicrotask(() => { pumpQueue(); });
      } else {
        resolveIdleIfDone();
      }
    }
  }

  function addComment({ t, frame = null, scene, reason = undefined, note }) {
    const cleanNote = String(note || "").trim();
    if (!cleanNote) throw new Error("Empty comment note");
    const ts = +Math.max(0, Number(t) || 0).toFixed(3);
    const now = new Date().toISOString();
    const record = {
      id: `c-${Date.now()}-${randomUUID().slice(0, 6)}`,
      seq: state.nextSeq++,
      t: ts,
      frame: Number.isInteger(frame) ? frame : Math.round(ts * fps),
      scene: String(scene || "s1"),
      ...(reason ? { reason: String(reason) } : {}),
      note: cleanNote,
      status: "seen",
      revision: 1,
      restarts: 0,
      created_at: now,
      updated_at: now,
      started_at: null,
      ready_at: null,
      undone_at: null,
      change_label: null,
      agent_label: worker?.label || null,
      before_frame: null,
      after_frame: null,
      video_version: null,
    };
    state.comments.push(record);
    persist();
    notify();
    if (worker) pumpQueue();
    return formatCommentPublic(record);
  }

  function editComment(id, { note, reason }) {
    const c = state.comments.find((x) => x.id === id);
    if (!c) return null;
    const cleanNote = String(note || "").trim();
    if (!cleanNote) throw new Error("Empty comment note");

    const wasWorking = c.status === "working" || currentJob?.commentId === id;
    const wasReady = c.status === "new version ready";
    c.note = cleanNote;
    if (reason !== undefined) {
      if (reason) c.reason = String(reason);
      else delete c.reason;
    }
    c.revision = (c.revision || 1) + 1;
    if (wasWorking || wasReady) c.restarts = (c.restarts || 0) + 1;
    c.status = "seen";
    c.updated_at = new Date().toISOString();
    c.started_at = null;
    c.ready_at = null;
    c.undone_at = null;
    c.change_label = null;
    c.after_frame = null;
    c.error = null;
    persist();
    notify();

    if (currentJob?.commentId === id) {
      currentJob.abortController.abort("comment-edited");
    }
    if (worker) pumpQueue();
    return formatCommentPublic(c);
  }

  function undoComment(id) {
    const c = state.comments.find((x) => x.id === id);
    if (!c) return null;
    const wasApplied = c.status === "new version ready";
    const wasWorking = currentJob?.commentId === id;

    c.status = "undone";
    c.undone_at = new Date().toISOString();
    c.updated_at = c.undone_at;
    persist();
    notify();

    if (wasWorking) {
      currentJob.abortController.abort("comment-undone");
    }
    if (wasApplied && worker?.rebuildVideo) {
      needsRebuild = true;
      pumpQueue();
    }
    return formatCommentPublic(c);
  }

  function deleteComment(id) {
    const idx = state.comments.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    const [removed] = state.comments.splice(idx, 1);
    const wasApplied = removed.status === "new version ready";
    persist();
    notify();

    if (currentJob?.commentId === id) {
      currentJob.abortController.abort("comment-deleted");
    }
    if (wasApplied && worker?.rebuildVideo) {
      needsRebuild = true;
      pumpQueue();
    }
    return true;
  }

  function resolveFramePath(filename) {
    if (!filename || !/^[a-zA-Z0-9._-]+\.jpg$/.test(filename)) return null;
    const full = join(framesDir, filename);
    return existsSync(full) ? full : null;
  }

  function waitForIdle() {
    if (!running && !needsRebuild && !findNextQueued()) return Promise.resolve();
    return new Promise((r) => idleResolvers.push(r));
  }

  async function close() {
    closed = true;
    if (currentJob) {
      currentJob.abortController.abort("server-close");
    }
    const deadline = Date.now() + 2000;
    while (running && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    resolveIdleIfDone();
  }

  if (recovered || !existsSync(storePath)) {
    persist();
  }
  if (worker && findNextQueued()) {
    pumpQueue();
  }

  return {
    getState: getPublicState,
    getActiveVideoPath,
    getVideoVersion,
    addComment,
    editComment,
    undoComment,
    deleteComment,
    resolveFramePath,
    waitForIdle,
    close,
  };
}
