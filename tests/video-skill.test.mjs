// Tests for W6: public /video skill documentation coverage and stealth hygiene gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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

const read = (p) => readFileSync(join(ROOT, p), "utf8");
const dirs = (p) =>
  readdirSync(join(ROOT, p), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
const mdFiles = (p) => readdirSync(join(ROOT, p)).filter((f) => f.endsWith(".md")).map((f) => `${p}/${f}`);

const SKILLS = dirs("skills");
const SKILL_FILES = SKILLS.map((s) => `skills/${s}/SKILL.md`);
const COMMAND_FILES = mdFiles("commands");
const GUIDES = [...SKILL_FILES, ...COMMAND_FILES, ...mdFiles("agents"), ...mdFiles("docs"), "README.md"];

test("no skill or command contains a dollar sign followed by a digit (the harness replaces it with arguments)", () => {
  for (const file of [...SKILL_FILES, ...COMMAND_FILES]) {
    const hit = read(file).split("\n").findIndex((l) => /\$\d/.test(l));
    assert.equal(hit, -1, `${file}:${hit + 1} has a dollar sign before a digit; write "0.08 USD" instead`);
  }
});

test("skills/video/SKILL.md lists every other skill as a companion, and only skills that exist", () => {
  const listed = [...read("skills/video/SKILL.md").matchAll(/^- \[`skills\/([\w-]+)\/SKILL\.md`\]/gm)]
    .map((m) => m[1])
    .sort();
  assert.deepEqual(listed, SKILLS.filter((s) => s !== "video"));
});

test("making-of is routed from the README and from the type table in commands/video.md", () => {
  for (const file of ["README.md", "commands/video.md"]) {
    assert.ok(read(file).includes("skills/making-of/SKILL.md"), `${file} must point to the making-of skill`);
  }
});

test("every skill has frontmatter whose name matches its folder", () => {
  for (const s of SKILLS) {
    const fm = read(`skills/${s}/SKILL.md`).match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    assert.match(fm, new RegExp(`^name: ${s}$`, "m"), `skills/${s} frontmatter name`);
    assert.match(fm, /^description: \S/m, `skills/${s} needs a description`);
  }
});

test("the rule count quoted in skills/video/SKILL.md matches the numbered rules in quality-rules", () => {
  const rules = read("skills/quality-rules/SKILL.md").match(/^## \d+\. /gm).length;
  const quoted = Number(read("skills/video/SKILL.md").match(/The (\d+) encodable rules/)?.[1]);
  assert.equal(quoted, rules);
});

test("commands/new.md offers exactly the templates that exist", () => {
  const offered = read("commands/new.md").match(/templates: ([^"]+)"/)[1].split("|").map((s) => s.trim()).sort();
  assert.deepEqual(offered, dirs("templates"));
});

test("package.json and plugin.json carry the same version", () => {
  assert.equal(JSON.parse(read("package.json")).version, JSON.parse(read(".claude-plugin/plugin.json")).version);
});

test("every repository file named in the guides exists", () => {
  const ref = /(?<![\w./<>$-])(?:scripts|docs|skills|commands|agents|providers|templates)\/[\w./-]+\.(?:mjs|js|py|sh|md|json)\b/g;
  const missing = [];
  let seen = 0;
  for (const file of GUIDES) {
    for (const [path] of read(file).matchAll(ref)) {
      seen++;
      if (!existsSync(join(ROOT, path))) missing.push(`${file}: ${path}`);
    }
  }
  assert.ok(seen > 100, `expected to check many paths, matched ${seen}`);
  assert.deepEqual(missing, []);
});

test("skills, commands, agents and docs hold no home paths, share links, or email addresses", () => {
  for (const file of GUIDES) {
    const body = read(file);
    for (const pattern of [
      /\/(?:Users|home)\/[a-z]/i,
      /(?:drive|docs)\.google\.com\//i,
      /\/Volumes\//,
      /\bUC[\w-]{22}\b/,
      /[\w.+-]+@(?!example\.)[\w-]+\.(?:com|org|net|fr|jp|io)\b/i,
    ]) {
      assert.equal(pattern.test(body), false, `${file} must not contain ${pattern}`);
    }
  }
});
