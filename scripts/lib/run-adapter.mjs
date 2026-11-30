// Shared provider adapter runner & TTS fallback resolution.
// Dispatches .mjs (node), .sh (bash), and .py (python3) executables uniformly via JSON stdin/stdout.
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

export function hasLocalVoiceVenv() {
  const venvDir = process.env.VIDEO_FACTORY_VOICE_VENV || join(homedir(), ".cache", "video-factory", "voice-venv");
  return existsSync(join(venvDir, "bin", "python"));
}

export function runAdapter(adapterPath, reqPayload, { encoding = "utf8" } = {}) {
  let cmd = "node";
  let args = [adapterPath];
  if (adapterPath.endsWith(".sh")) {
    cmd = "bash";
    args = [adapterPath];
  } else if (adapterPath.endsWith(".py")) {
    cmd = "python3";
    args = [adapterPath];
  }
  const stdout = execFileSync(cmd, args, {
    input: JSON.stringify(reqPayload),
    encoding,
  });
  return stdout ? JSON.parse(stdout) : {};
}

export function resolveTtsFallbackChain(registry, { primary, hasKokoroVenv = hasLocalVoiceVenv() } = {}) {
  const adapters = registry?.capabilities?.tts?.adapters ?? {};
  const fallback = registry?.capabilities?.tts?.fallback || "say";
  const chain = [];
  if (hasKokoroVenv && adapters.kokoro && primary !== "kokoro") {
    chain.push("kokoro");
  }
  if (adapters[fallback] && primary !== fallback && !chain.includes(fallback)) {
    chain.push(fallback);
  }
  return chain;
}
