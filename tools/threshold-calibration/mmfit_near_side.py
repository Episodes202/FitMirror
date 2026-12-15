"""Mark the far-side arm of MM-Fit push-ups as low visibility.

MM-Fit 2D pose has no per-joint confidence, so both sides would otherwise get
the same visibility and the engine (which picks the more visible side) can lock
onto the occluded far arm. The near arm is the one whose median-filtered elbow
angle actually cycles (larger p95-p5 range).
usage: mmfit_near_side.py sets.jsonl out.jsonl
"""

import json
import sys

import numpy as np


def angle(F, a, b, c):
    u, v = F[:, a] - F[:, b], F[:, c] - F[:, b]
    cos = (u * v).sum(1) / np.maximum(np.linalg.norm(u, axis=1) * np.linalg.norm(v, axis=1), 1e-6)
    return np.degrees(np.arccos(np.clip(cos, -1, 1)))


def medfilt(x, k=9):
    p = np.pad(x, k // 2, mode="edge")
    return np.array([np.median(p[i : i + k]) for i in range(len(x))])


with open(sys.argv[2], "w") as out:
    for line in open(sys.argv[1]):
        s = json.loads(line)
        if s["exercise"] == "pushup":
            F = np.array(s["frames"])[:, :, :2] * [s["width"], s["height"]]
            amp = [
                np.subtract(*np.percentile(medfilt(angle(F, 11 + o, 13 + o, 15 + o)), [95, 5]))
                for o in (0, 1)
            ]
            far = 0 if amp[1] > amp[0] else 1  # MediaPipe: even index = right side
            s["near"] = "right" if far == 0 else "left"
            for lm in s["frames"]:
                for i in range(11, 33):
                    if i % 2 == (1 if far == 0 else 0) and lm[i][2] > 0:
                        lm[i][2] = 0.5
        out.write(json.dumps(s) + "\n")
