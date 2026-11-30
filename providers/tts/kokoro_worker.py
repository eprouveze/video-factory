#!/usr/bin/env python3
"""Local Kokoro-82M synthesis worker for providers/tts/kokoro.mjs.
Adapted from petergyang/video-explainer scripts/narrate.py (MIT License, Copyright (c) 2026 Peter Yang).
"""
import argparse
import os
import sys
import numpy as np
import soundfile as sf
import kokoro_onnx


def _split_create(model, text, voice_id, speed):
    try:
        return model.create(text, voice=voice_id, speed=float(speed))
    except IndexError as err:
        if "size 510" not in str(err) or len(text) < 2:
            raise
        mid = len(text) // 2
        cuts = [i + 1 for i, ch in enumerate(text) if (ch in "。！？.!?\n" or ch.isspace()) and 0 < i < len(text) - 1]
        at = min(cuts, key=lambda i: abs(i - mid)) if cuts else mid
        ls, lr = _split_create(model, text[:at], voice_id, speed)
        rs, _ = _split_create(model, text[at:], voice_id, speed)
        return np.concatenate([np.asarray(ls), np.asarray(rs)]), lr


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--text-file", required=True)
    ap.add_argument("--voice", default="af_heart")
    ap.add_argument("--speed", type=float, default=1.0)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    model_path = os.path.expanduser("~/.cache/hyperframes/tts/models/kokoro-v1.0.onnx")
    voices_path = os.path.expanduser("~/.cache/hyperframes/tts/voices/voices-v1.0.bin")
    if not (os.path.isfile(model_path) and os.path.isfile(voices_path)):
        sys.stderr.write("Kokoro weights missing; run scripts/setup-local-voice.sh first.\n")
        sys.exit(2)

    text = open(args.text_file, encoding="utf-8").read().strip()
    model = kokoro_onnx.Kokoro(model_path, voices_path)
    samples, sr = _split_create(model, text, args.voice, args.speed)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    sf.write(args.out, samples, sr)


if __name__ == "__main__":
    main()
