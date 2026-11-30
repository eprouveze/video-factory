// Tests for W2: local frame-pinned browser review server (Pure Node HTTP + Range + poll/ack + telemetry).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");

function makeTestProject() {
  const dir = mkdtempSync(join(tmpdir(), "vf-w2-rev-"));
  mkdirSync(join(dir, "output"), { recursive: true });
  mkdirSync(join(dir, "telemetry"), { recursive: true });
  writeFileSync(join(dir, "telemetry", "rules.json"), JSON.stringify({ name: "t" }));
  const video = join(dir, "output", "film.mp4");
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=4",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", video,
  ]);
  const manifest = {
    version: "1",
    title: "review-test",
    format: ["16:9"],
    fps: 30,
    scenes: [
      { id: "s1", tts_script: "Opening line $& $$ </script>.", duration_ms: 2000, visual: { source: "code", component: "TitleCard" } },
      { id: "s2", tts_script: "Closing line.", duration_ms: 2000, visual: { source: "code", component: "CTA" } },
    ],
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { dir, video, manifest };
}

test("review-server.mjs serves UI, HTTP Range video, validates security guards, and handles 50 pinned notes + poll/ack + telemetry", async () => {
  const mod = await import("../scripts/review-server.mjs");
  assert.equal(typeof mod.createReviewServer, "function");
  assert.equal(typeof mod.pollFeedback, "function");
  assert.equal(typeof mod.acknowledgeFeedback, "function");

  const { dir, video } = makeTestProject();
  const srv = await mod.createReviewServer({ projDir: dir, videoPath: video, gate: "Gate 8", port: 0 });
  try {
    const base = srv.url.replace(/\/$/, "");
    // 1. UI HTML contains scenes + FPS
    const htmlRes = await fetch(base + "/");
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /"id":"s1"/);
    assert.match(html, /"id":"s2"/);
    assert.match(html, /FPS = 30/);
    assert.ok(!html.includes("</script>."), "raw </script> in narration must be escaped");
    assert.ok(html.includes("$& $$"), "$& and $$ in narration must not be corrupted by String.replace");

    // 2. HTTP Range 206 + HEAD /video + invalid Range 416
    const rHead = await fetch(base + "/video", { method: "HEAD" });
    assert.equal(rHead.status, 200);
    assert.equal(rHead.headers.get("accept-ranges"), "bytes");
    const r206 = await fetch(base + "/video", { headers: { Range: "bytes=0-1023" } });
    assert.equal(r206.status, 206);
    assert.equal(r206.headers.get("accept-ranges"), "bytes");
    assert.match(r206.headers.get("content-range") || "", /^bytes 0-1023\/\d+$/);
    const buf = await r206.arrayBuffer();
    assert.equal(buf.byteLength, 1024);

    const r416 = await fetch(base + "/video", { headers: { Range: "bytes=999999999-" } });
    assert.equal(r416.status, 416);

    // 3. Origin guard 403 & invalid JSON 400
    const r403 = await fetch(base + "/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example", Host: new URL(base).host },
      body: JSON.stringify({ comments: [], overall: "" }),
    });
    assert.equal(r403.status, 403);

    const r400 = await fetch(base + "/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    });
    assert.equal(r400.status, 400);

    // 4. Realistic 50 pinned-frame comments + quality score + review window
    const reviewStart = new Date(Date.now() - 15000).toISOString();
    const comments = Array.from({ length: 50 }, (_, i) => ({
      t: +(0.05 + (i * 3.8) / 50).toFixed(3),
      scene: i < 25 ? "s1" : "s2",
      reason: i % 2 === 0 ? "taste" : "continuity",
      note: `Pinned frame note ${i + 1}`,
    }));
    const rPost = await fetch(base + "/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        comments,
        overall: "Tighten pacing in s2.",
        quality_score: 4,
        review_start_at: reviewStart,
      }),
    });
    assert.equal(rPost.status, 200);
    const postJson = await rPost.json();
    assert.equal(postJson.ok, true);
    assert.ok(postJson.batch_id);
    assert.ok(existsSync(join(dir, "review", "feedback.md")));
    assert.ok(existsSync(join(dir, "review", "feedback-batches", `${postJson.batch_id}.json`)));
    assert.ok(existsSync(join(dir, "review", "frames", postJson.batch_id, "01-0.05.jpg")));

    // 5. Poll returns batch; Ack clears it & emits telemetry events
    const polled = await mod.pollFeedback(join(dir, "review"), { timeoutMs: 250 });
    assert.equal(polled.batch_id, postJson.batch_id);
    assert.equal(polled.approved, false);
    assert.equal(polled.notes.length, 50);

    const acked = mod.acknowledgeFeedback(join(dir, "review"), postJson.batch_id, {
      projDir: dir,
      resolution: "Fixed pacing in s2",
    });
    assert.equal(acked.status, "acknowledged");

    const secondPoll = await mod.pollFeedback(join(dir, "review"), { timeoutMs: 120 });
    assert.equal(secondPoll.status, "timeout");

    const evLines = readFileSync(join(dir, "telemetry", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const kinds = new Set(evLines.map((e) => e.kind));
    assert.ok(kinds.has("review"), "must emit review event");
    assert.ok(kinds.has("quality"), "must emit quality tap event");
    assert.ok(kinds.has("correction"), "must emit correction event for feedback batch");

    // 6. Empty comments/overall => approved=true => telemetry approval event
    const rApp = await fetch(base + "/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comments: [], overall: "", quality_score: 5 }),
    });
    const appJson = await rApp.json();
    const polledApp = await mod.pollFeedback(join(dir, "review"), { timeoutMs: 250 });
    assert.equal(polledApp.approved, true);
    mod.acknowledgeFeedback(join(dir, "review"), appJson.batch_id, { projDir: dir });
    const evLines2 = readFileSync(join(dir, "telemetry", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(evLines2.some((e) => e.kind === "approval"), "must emit approval event when approved");
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
