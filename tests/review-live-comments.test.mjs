// Tests for live comments on review-server.mjs:
// - seen -> working -> new version ready lifecycle
// - before/after frame capture for 3 real code-driven scripted changes (bigger title, other colour, slower move)
// - two comments on the same scene handled in order, not lost
// - editing a comment while work is running restarts that work
// - "undo this" reverts a comment cleanly without clobbering other comments
// - closing the page halfway loses no comment (persisted on server + survives disconnect & reload)

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { createReviewServer, probeVideo } from "../scripts/review-server.mjs";
import { initDemoProject, SCRIPTED_AGENT_LABEL } from "../scripts/lib/scripted-demo-agent.mjs";

function readRgbSample(imagePath) {
  // Decode JPEG to raw 64x36 RGB24 pixels via ffmpeg so we can compare real image content
  return execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-i", imagePath,
    "-vf", "scale=64:36", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ]);
}

function meanAbsPixelDiff(bufA, bufB) {
  assert.equal(bufA.length, bufB.length);
  let sum = 0;
  for (let i = 0; i < bufA.length; i++) sum += Math.abs(bufA[i] - bufB[i]);
  return sum / bufA.length;
}

function cornerRgb(buf) {
  // Pixel at (x=10, y=28) in 64x36 grid is pure scene background (below accent bar, left of center text)
  const idx = (28 * 64 + 10) * 3;
  return [buf[idx], buf[idx + 1], buf[idx + 2]];
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error("Timed out waiting for condition");
}

function extractFrameRgbFromVideo(videoPath, tSec) {
  return execFileSync("ffmpeg", [
    "-nostdin", "-v", "error",
    "-ss", Number(tSec).toFixed(3), "-i", videoPath,
    "-frames:v", "1", "-vf", "scale=64:36",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ]);
}

test("live comments: lifecycle (seen -> working -> new version ready), 3 real scripted changes, before/after frames, exact duration", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-live-demo-"));
  const demo = await initDemoProject(dir);
  const srv = await createReviewServer({
    projDir: demo.projDir,
    videoPath: demo.videoPath,
    gate: "Scripted Demo",
    port: 0,
    commentWorker: "scripted-demo",
    stepDelayMs: 80,
    renderDelayMs: 80,
  });

  try {
    const base = srv.url.replace(/\/$/, "");

    // UI includes scripted stand-in label and live controls
    const html = await (await fetch(base + "/")).text();
    assert.match(html, /Scripted demo stand-in \(no model call\)/);
    assert.match(html, /Undo this/);
    assert.match(html, /\/api\/comments/);

    // Subscribe to SSE to observe real seen -> working -> new version ready transitions
    const seenStatuses = [];
    const sseAbort = new AbortController();
    const ssePromise = (async () => {
      const res = await fetch(base + "/api/events", { signal: sseAbort.signal });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (dataLine) {
            const snap = JSON.parse(dataLine.slice(6));
            if (snap.comments?.[0]) {
              const st = snap.comments[0].status;
              if (seenStatuses.at(-1) !== st) seenStatuses.push(st);
            }
          }
        }
      }
    })().catch(() => {});

    // 1) Bigger title on s1
    const r1 = await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 1.2, scene: "s1", note: "Make the title bigger" }),
    });
    assert.equal(r1.status, 201);
    const body1 = await r1.json();
    assert.equal(body1.comment.status, "seen");

    await srv.liveManager.waitForIdle();
    await waitFor(() => seenStatuses.includes("new version ready"), { timeoutMs: 5000 });
    sseAbort.abort();
    await ssePromise;

    assert.deepEqual(seenStatuses, ["seen", "working", "new version ready"]);

    // 2) Other colour on s1
    const r2 = await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 1.5, scene: "s1", note: "Use a warm terracotta colour" }),
    });
    assert.equal(r2.status, 201);
    await srv.liveManager.waitForIdle();

    // 3) Slower move on s2
    const r3 = await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 4.0, scene: "s2", note: "Make the card move slower" }),
    });
    assert.equal(r3.status, 201);
    await srv.liveManager.waitForIdle();

    const state = await (await fetch(base + "/api/comments")).json();
    assert.equal(state.scripted, true);
    assert.equal(state.agentLabel, SCRIPTED_AGENT_LABEL);
    assert.equal(state.comments.length, 3);
    assert.equal(state.videoVersion, 4);

    for (const c of state.comments) {
      assert.equal(c.status, "new version ready");
      assert.match(c.change_label, /^Scripted:/);
      assert.ok(c.before_url && c.after_url, "must expose before and after URLs");
      const bRes = await fetch(base + c.before_url);
      const aRes = await fetch(base + c.after_url);
      assert.equal(bRes.status, 200);
      assert.equal(aRes.status, 200);
      const bPath = srv.liveManager.resolveFramePath(c.before_frame);
      const aPath = srv.liveManager.resolveFramePath(c.after_frame);
      const diff = meanAbsPixelDiff(readRgbSample(bPath), readRgbSample(aPath));
      assert.ok(diff > 1.0, `Expected visible pixel change for "${c.note}", got diff=${diff}`);
    }

    // Duration fidelity gate: rendered video stays exact 6.0s
    const probe = probeVideo(srv.liveManager.getActiveVideoPath());
    assert.ok(Math.abs(probe.durationS - 6.0) <= 0.1, `Expected 6.0s duration, got ${probe.durationS}`);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two comments on the same scene are handled in order and neither is lost", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-live-order-"));
  const demo = await initDemoProject(dir);
  const executionOrder = [];
  const baseWorker = (await import("../scripts/lib/scripted-demo-agent.mjs")).createScriptedDemoWorker({
    baseVideoPath: demo.videoPath,
    stepDelayMs: 60,
    renderDelayMs: 60,
  });
  const spyWorker = {
    ...baseWorker,
    async applyComment(ctx) {
      executionOrder.push({ phase: "start", id: ctx.comment.id, seq: ctx.comment.seq });
      const res = await baseWorker.applyComment(ctx);
      executionOrder.push({ phase: "end", id: ctx.comment.id, seq: ctx.comment.seq });
      return res;
    },
  };

  const srv = await createReviewServer({
    projDir: demo.projDir,
    videoPath: demo.videoPath,
    port: 0,
    commentWorker: spyWorker,
  });

  try {
    const base = srv.url.replace(/\/$/, "");
    // Post two comments on the same scene s1 back-to-back without waiting
    const [res1, res2] = await Promise.all([
      fetch(base + "/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ t: 1.0, scene: "s1", note: "Make the title bigger" }),
      }),
      fetch(base + "/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ t: 1.4, scene: "s1", note: "Switch to deep teal colour" }),
      }),
    ]);
    assert.equal(res1.status, 201);
    assert.equal(res2.status, 201);
    const c1 = (await res1.json()).comment;
    const c2 = (await res2.json()).comment;

    await srv.liveManager.waitForIdle();

    const state = await (await fetch(base + "/api/comments")).json();
    assert.equal(state.comments.length, 2);
    assert.ok(state.comments.every((c) => c.status === "new version ready"));

    // Strict serialized order: first comment starts and finishes before second starts
    assert.equal(executionOrder.length, 4);
    assert.equal(executionOrder[0].phase, "start");
    assert.equal(executionOrder[1].phase, "end");
    assert.equal(executionOrder[0].seq, executionOrder[1].seq);
    assert.equal(executionOrder[2].phase, "start");
    assert.equal(executionOrder[3].phase, "end");
    assert.equal(executionOrder[2].seq, executionOrder[3].seq);
    assert.ok(executionOrder[0].seq < executionOrder[2].seq);

    // Final video has teal background AND bigger title (both changes preserved)
    const finalRgb = extractFrameRgbFromVideo(srv.liveManager.getActiveVideoPath(), 1.2);
    const [r, g, b] = cornerRgb(finalRgb);
    assert.ok(g > r + 40 && b > r + 40, `Expected teal background (#0f5c5c), got rgb(${r},${g},${b})`);
    assert.notEqual(c1.id, c2.id);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("editing a comment while work is running restarts that work and applies the updated note", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-live-restart-"));
  const demo = await initDemoProject(dir);
  const srv = await createReviewServer({
    projDir: demo.projDir,
    videoPath: demo.videoPath,
    port: 0,
    commentWorker: "scripted-demo",
    stepDelayMs: 30,
    renderDelayMs: 500,
  });

  try {
    const base = srv.url.replace(/\/$/, "");
    const rCreate = await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 1.2, scene: "s1", note: "Make the title bigger" }),
    });
    const { comment } = await rCreate.json();

    // Wait until it enters "working"
    await waitFor(async () => {
      const st = await (await fetch(base + "/api/comments")).json();
      return st.comments.find((c) => c.id === comment.id)?.status === "working";
    });

    // Edit while running -> must abort and restart
    const rEdit = await fetch(`${base}/api/comments/${comment.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "Change to warm terracotta colour" }),
    });
    assert.equal(rEdit.status, 200);
    const edited = (await rEdit.json()).comment;
    assert.equal(edited.revision, 2);
    assert.ok(edited.restarts >= 1, "restart counter must increment");
    assert.equal(edited.status, "seen");

    await srv.liveManager.waitForIdle();

    const finalState = await (await fetch(base + "/api/comments")).json();
    const done = finalState.comments.find((c) => c.id === comment.id);
    assert.equal(done.status, "new version ready");
    assert.equal(done.revision, 2);
    assert.match(done.change_label, /warm terracotta/i);
    assert.doesNotMatch(done.change_label, /bigger title/i);

    // Confirm rendered pixels actually have warm terracotta (#7c2d12: red dominates)
    const rgb = extractFrameRgbFromVideo(srv.liveManager.getActiveVideoPath(), 1.2);
    const [r, g, b] = cornerRgb(rgb);
    assert.ok(r > g + 40 && r > b + 60, `Expected warm terracotta background, got rgb(${r},${g},${b})`);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("undo this reverts one comment while keeping other comments, and undoing all restores baseline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-live-undo-"));
  const demo = await initDemoProject(dir);
  const baselineRgb = extractFrameRgbFromVideo(demo.videoPath, 1.2);
  const srv = await createReviewServer({
    projDir: demo.projDir,
    videoPath: demo.videoPath,
    port: 0,
    commentWorker: "scripted-demo",
    stepDelayMs: 20,
    renderDelayMs: 20,
  });

  try {
    const base = srv.url.replace(/\/$/, "");
    const c1 = (await (await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 1.2, scene: "s1", note: "Make the title bigger" }),
    })).json()).comment;
    await srv.liveManager.waitForIdle();

    const c2 = (await (await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 1.2, scene: "s1", note: "Change to warm terracotta colour" }),
    })).json()).comment;
    await srv.liveManager.waitForIdle();

    const bothRgb = extractFrameRgbFromVideo(srv.liveManager.getActiveVideoPath(), 1.2);

    // Undo c1 (bigger title), keeping c2 (warm terracotta colour)
    const u1 = await fetch(`${base}/api/comments/${c1.id}/undo`, { method: "POST" });
    assert.equal(u1.status, 200);
    await srv.liveManager.waitForIdle();

    const afterUndo1Rgb = extractFrameRgbFromVideo(srv.liveManager.getActiveVideoPath(), 1.2);
    assert.ok(meanAbsPixelDiff(bothRgb, afterUndo1Rgb) > 1.0, "Undoing bigger title must change frame pixels");
    const [r, g, b] = cornerRgb(afterUndo1Rgb);
    assert.ok(r > g + 40 && r > b + 60, `Expected c2 terracotta colour to remain, got rgb(${r},${g},${b})`);

    // Undo c2 -> restores exact baseline
    const u2 = await fetch(`${base}/api/comments/${c2.id}/undo`, { method: "POST" });
    assert.equal(u2.status, 200);
    await srv.liveManager.waitForIdle();

    const restoredRgb = extractFrameRgbFromVideo(srv.liveManager.getActiveVideoPath(), 1.2);
    const diffToBase = meanAbsPixelDiff(baselineRgb, restoredRgb);
    assert.ok(diffToBase < 0.5, `Expected baseline restore, got diff=${diffToBase}`);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("closing the page halfway loses no comment (survives mid-work client disconnect and server reload)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-live-close-"));
  const demo = await initDemoProject(dir);
  let srv = await createReviewServer({
    projDir: demo.projDir,
    videoPath: demo.videoPath,
    port: 0,
    commentWorker: "scripted-demo",
    stepDelayMs: 60,
    renderDelayMs: 120,
  });

  try {
    const base = srv.url.replace(/\/$/, "");
    // Open page & SSE stream like a browser tab
    const pageRes = await fetch(base + "/");
    assert.equal(pageRes.status, 200);
    const tabAbort = new AbortController();
    const sseRes = await fetch(base + "/api/events", { signal: tabAbort.signal });
    assert.equal(sseRes.status, 200);

    // Leave two comments and immediately close the browser tab halfway through work
    const r1 = await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 1.2, scene: "s1", note: "Make the title bigger" }),
    });
    const r2 = await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 4.0, scene: "s2", note: "Make the card move slower" }),
    });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);

    // Close page / drop SSE immediately while work is still running
    tabAbort.abort();

    // Immediately verify comments are already durably saved on disk
    const storePath = join(dir, "review", "live-comments.json");
    assert.ok(existsSync(storePath));
    const savedEarly = JSON.parse(readFileSync(storePath, "utf8"));
    assert.equal(savedEarly.comments.length, 2);

    // Background agent finishes both comments even with zero open browser tabs
    await srv.liveManager.waitForIdle();

    // Reopen page on same server -> both comments present & ready with before/after frames
    const reopened = await (await fetch(base + "/api/comments")).json();
    assert.equal(reopened.comments.length, 2);
    assert.ok(reopened.comments.every((c) => c.status === "new version ready"));
    assert.ok(reopened.comments.every((c) => c.before_url && c.after_url));

    // Also restart server completely and confirm zero loss across restart
    const savedVideoVersion = reopened.videoVersion;
    await srv.close();
    srv = await createReviewServer({
      projDir: demo.projDir,
      videoPath: demo.videoPath,
      port: 0,
      commentWorker: "scripted-demo",
      stepDelayMs: 20,
      renderDelayMs: 20,
    });
    const base2 = srv.url.replace(/\/$/, "");
    const afterRestart = await (await fetch(base2 + "/api/comments")).json();
    assert.equal(afterRestart.comments.length, 2);
    assert.equal(afterRestart.videoVersion, savedVideoVersion);
    assert.ok(afterRestart.comments.every((c) => c.status === "new version ready"));
    for (const c of afterRestart.comments) {
      assert.equal((await fetch(base2 + c.before_url)).status, 200);
      assert.equal((await fetch(base2 + c.after_url)).status, 200);
    }
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("live comment endpoints enforce origin guard, input validation, and frame path safety", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-live-sec-"));
  const demo = await initDemoProject(dir);
  const srv = await createReviewServer({
    projDir: demo.projDir,
    videoPath: demo.videoPath,
    port: 0,
    commentWorker: "scripted-demo",
  });

  try {
    const base = srv.url.replace(/\/$/, "");
    const host = new URL(base).host;

    // Cross-origin POST rejected
    const r403 = await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example", Host: host },
      body: JSON.stringify({ t: 1, scene: "s1", note: "hi" }),
    });
    assert.equal(r403.status, 403);

    // Empty note rejected
    const r400 = await fetch(base + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: 1, scene: "s1", note: "   " }),
    });
    assert.equal(r400.status, 400);

    // Frame path traversal rejected
    const rTrav = await fetch(base + "/api/live-frames/..%2F..%2Fmanifest.json");
    assert.equal(rTrav.status, 404);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
