// Tests for W6: public /video skill documentation coverage and stealth hygiene gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

test("skills/video/SKILL.md documents all v0.5 capabilities and passes stealth gate", () => {
  const raw = readFileSync(join(ROOT, "skills/video/SKILL.md"), "utf8");
  // Strip YAML frontmatter (author name is permitted in frontmatter metadata)
  const body = raw.replace(/^---\n[\s\S]*?\n---\n/, "");

  for (const forbidden of [/\/Users\//i, /golden corpus/i, /lex-sings/i, /emmanuel/i]) {
    assert.equal(forbidden.test(body), false, `SKILL.md body must not contain private identifier matching ${forbidden}`);
  }

  for (const required of [
    "--preview",
    "review-server.mjs",
    "capture.mjs",
    "media.mjs",
    "setup-local-voice.sh",
    "compositor_style",
    "quick-explainer",
    "5-question",
    "parallel",
  ]) {
    assert.ok(body.toLowerCase().includes(required.toLowerCase()), `SKILL.md must document "${required}"`);
  }
});
