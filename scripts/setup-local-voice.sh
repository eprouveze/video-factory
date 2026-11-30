#!/usr/bin/env bash
# Prepare zero-key local voice for Video Factory: Kokoro-82M TTS + Parakeet word alignment
# inside an isolated Python venv (~/.cache/video-factory/voice-venv).
# Adapted from petergyang/video-explainer scripts/setup.sh (MIT License, Copyright (c) 2026 Peter Yang).
set -euo pipefail

VENV_DIR="${VIDEO_FACTORY_VOICE_VENV:-$HOME/.cache/video-factory/voice-venv}"

for cmd in python3 ffmpeg node npx; do
  command -v "$cmd" >/dev/null || { echo "missing required tool: $cmd" >&2; exit 1; }
done

if [ ! -x "$VENV_DIR/bin/python" ]; then
  echo "Creating isolated voice venv at $VENV_DIR..."
  mkdir -p "$(dirname "$VENV_DIR")"
  if command -v uv >/dev/null 2>&1; then
    uv venv "$VENV_DIR" --python 3.12 || uv venv "$VENV_DIR"
  else
    python3 -m venv "$VENV_DIR"
  fi
fi

VENV_PY="$VENV_DIR/bin/python"

if ! "$VENV_PY" -c "import kokoro_onnx, soundfile, numpy" 2>/dev/null; then
  echo "Installing kokoro-onnx, soundfile, numpy into $VENV_DIR..."
  if command -v uv >/dev/null 2>&1; then
    uv pip install -q -p "$VENV_PY" kokoro-onnx soundfile numpy
  else
    "$VENV_PY" -m pip install -q --disable-pip-version-check kokoro-onnx soundfile numpy
  fi
fi

echo "Ensuring HyperFrames Parakeet alignment model..."
npx -y hyperframes@0.9.79 models install parakeet >/dev/null

TMP_WAV="$(mktemp -u).wav"
trap 'rm -f "$TMP_WAV"' EXIT
echo "Warming up Kokoro TTS weights..."
HYPERFRAMES_PYTHON="$VENV_PY" npx -y hyperframes@0.9.79 tts "Ready." -o "$TMP_WAV" --json >/dev/null
echo "ready: Kokoro-82M + Parakeet installed in $VENV_DIR"
