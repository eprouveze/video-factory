#!/usr/bin/env node
// stt adapter — Google Colab Pro+ GPU faster-whisper with WORD-LEVEL timestamps.
// Contract: providers/CONTRACTS.md (stt).
// stdin  {audio_path, out_path?, language?}
// stdout {text, words:[{word,start,end}], segments:[{text,start,end}], duration}
//   (start/end in seconds; out_path, if given, gets the same JSON written to disk)
// Delegates to ~/Dev/lex/scripts/colab-whisper.py (wallet-backed Colab Hosted MCP).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_SCRIPT = join(homedir(), "Dev", "lex", "scripts", "colab-whisper.py");
const log = (...a) => process.stderr.write(a.join(" ") + "\n");
const fail = (m, c = 1) => {
  log("colab whisper: " + m);
  process.exit(c);
};

export function mapColabWhisper(j) {
  const words = (j.words || [])
    .filter(
      (w) =>
        typeof w.start === "number" &&
        typeof w.end === "number" &&
        typeof w.word === "string" &&
        w.word.trim(),
    )
    .map((w) => ({ word: w.word.trim(), start: w.start, end: w.end }));
  const segments = (j.segments || [])
    .filter(
      (s) =>
        typeof s.start === "number" &&
        typeof s.end === "number" &&
        typeof s.text === "string" &&
        s.text.trim(),
    )
    .map((s) => ({ text: s.text.trim(), start: s.start, end: s.end }));
  const duration =
    typeof j.duration === "number"
      ? j.duration
      : words.length
        ? words[words.length - 1].end
        : 0;
  return { text: String(j.text || "").trim(), words, segments, duration };
}

export function buildRunnerArgs(req, scriptPath = process.env.COLAB_WHISPER_SCRIPT || DEFAULT_SCRIPT) {
  const args = [scriptPath, "--audio", req.audio_path, "--json"];
  if (req.language) args.push("--language", req.language);
  if (process.env.COLAB_WHISPER_GPU) args.push("--gpu", process.env.COLAB_WHISPER_GPU);
  if (process.env.COLAB_WHISPER_MODEL) args.push("--model", process.env.COLAB_WHISPER_MODEL);
  return args;
}

async function main() {
  const raw = readFileSync(0, "utf8").trim();
  if (!raw) fail("empty stdin; expected JSON {audio_path, out_path?, language?}", 2);
  let req;
  try {
    req = JSON.parse(raw);
  } catch (err) {
    fail("invalid JSON stdin: " + err.message, 2);
  }
  if (!req.audio_path || !existsSync(req.audio_path)) {
    fail("audio_path missing or unreadable: " + req.audio_path, 2);
  }
  const scriptPath = process.env.COLAB_WHISPER_SCRIPT || DEFAULT_SCRIPT;
  if (!existsSync(scriptPath)) {
    fail("colab-whisper.py not found at " + scriptPath, 2);
  }
  const proc = spawnSync("python3", buildRunnerArgs(req, scriptPath), {
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    fail((proc.stderr || proc.stdout || "non-zero exit").trim(), 1);
  }
  let parsed;
  try {
    parsed = JSON.parse(proc.stdout);
  } catch (err) {
    fail("could not parse colab-whisper JSON output: " + err.message, 1);
  }
  const out = mapColabWhisper(parsed);
  if (req.out_path) {
    writeFileSync(resolve(req.out_path), JSON.stringify(out, null, 2) + "\n", "utf8");
  }
  process.stdout.write(JSON.stringify(out) + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
