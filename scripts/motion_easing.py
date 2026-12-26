#!/usr/bin/env python3
"""Motion maths for films drawn frame by frame in Python (PIL, cairo, matplotlib, numpy).

Mirror of scripts/lib/motion.mjs: same names, same numbers. tests/motion-easing.test.mjs
compares the two, so change both together. Standard library only.

    from motion_easing import progress, stagger_offsets, lerp
    t = frame / fps * 1000                       # ms since the film (or the scene) started
    k = progress(t, start=800, dur=450)          # 0..1, eased
    y = lerp(24, 0, k); alpha = round(255 * k)

Run it to print a sample table: python3 scripts/motion_easing.py
"""
import json
import math

BACK = 1.2
MIN_MOTION_FRAMES = 4

EASINGS = {
    "linear": lambda k: k,
    "out-cubic": lambda k: 1 - (1 - k) ** 3,
    "out-quint": lambda k: 1 - (1 - k) ** 5,
    "in-cubic": lambda k: k**3,
    "in-out-cubic": lambda k: 4 * k**3 if k < 0.5 else 1 - (-2 * k + 2) ** 3 / 2,
    "in-out-sine": lambda k: (1 - math.cos(math.pi * k)) / 2,
    "out-back": lambda k: 1 + (BACK + 1) * (k - 1) ** 3 + BACK * (k - 1) ** 2,
}


def clamp01(v):
    return 0.0 if v < 0 else 1.0 if v > 1 else v


def lerp(a, b, k):
    return a + (b - a) * k


def ease(name, k):
    return EASINGS[name](clamp01(k))


def progress(t, start, dur, easing="out-cubic"):
    if not dur > 0:
        return 1.0 if t >= start else 0.0
    return ease(easing, (t - start) / dur)


def stagger_offsets(n, step=120, shrink=0.86, max_ms=900):
    out, at, gap = [], 0.0, float(step)
    for _ in range(n):
        out.append(at)
        at += gap
        gap *= shrink
    if out and out[-1] > max_ms:
        out = [v * max_ms / out[-1] for v in out]
    return out


def ms_to_frames(ms, fps=30):
    # floor(x + 0.5), not round(): Python rounds halves to even, JavaScript rounds them up
    return max(0, math.floor(ms / 1000 * fps + 0.5))


def motion_frames(ms, fps=30):
    return max(MIN_MOTION_FRAMES, ms_to_frames(ms, fps))


def land_on(word_ms, settle_ms):
    return max(0, word_ms - settle_ms)


if __name__ == "__main__":
    points = [i / 20 for i in range(21)]
    print(json.dumps({
        "easings": {name: [ease(name, k) for k in points] for name in EASINGS},
        "stagger": {str(n): stagger_offsets(n) for n in (0, 1, 3, 8, 20)},
        "progress": [progress(t, 200, 450) for t in range(0, 1000, 50)],
        "frames": [[ms_to_frames(ms, fps), motion_frames(ms, fps)] for fps in (24, 30) for ms in (0, 50, 250, 450, 700)],
        "land_on": [land_on(1000, 450), land_on(100, 450)],
    }))
