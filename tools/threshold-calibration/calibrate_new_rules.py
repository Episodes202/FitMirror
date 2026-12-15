"""Leave-one-subject-out thresholds for the trunk-shin and stance-width rules.

Same procedure as calibrate.py (Youden J on 3 subjects, test on the 4th), on
engine features of EC3D projections (run_engine.js output that includes
trunk_shin / stance_ratio / knee_inward).
usage: calibrate_new_rules.py engine_output.jsonl
"""

import json
import sys

import numpy as np

rows = [json.loads(line) for line in open(sys.argv[1])]
MOVING = ("descent", "bottom", "ascent")
SIDE = ("side", "side+20", "side-20")


def sustained(r, key, sign, phases=MOVING, seconds=0.30):
    s = [
        (f["t"], f[key])
        for f in r["frames"]
        if f.get("valid") and f.get(key) is not None and (phases is None or f["phase"] in phases)
    ]
    best = -np.inf
    for i, (t0, _) in enumerate(s):
        if s[-1][0] - t0 >= seconds:
            best = max(best, min(sign * v for t, v in s[i:] if t - t0 <= seconds))
    return sign * best if np.isfinite(best) else np.nan


def pick(pos, neg, direction):
    values = np.unique(np.concatenate([pos, neg]))
    best, thr = -1, None
    for c in (values[:-1] + values[1:]) / 2:
        score = np.mean(direction * pos > direction * c) - np.mean(direction * neg > direction * c)
        if score > best + 1e-9:
            best, thr = score, c
    return thr


def loso(name, select, positives, negatives, stat, direction, confound=()):
    data = [(r["subject"], r["label"], stat(r)) for r in rows if select(r)]
    data = [d for d in data if np.isfinite(d[2])]
    held, thresholds = {}, []
    for s in sorted({d[0] for d in data}):
        train = [d for d in data if d[0] != s]
        thr = pick(
            np.array([d[2] for d in train if d[1] in positives]),
            np.array([d[2] for d in train if d[1] in negatives]),
            direction,
        )
        thresholds.append(thr)
        for d in data:
            if d[0] == s:
                held.setdefault(d[1], []).append(direction * d[2] > direction * thr)
    final = pick(
        np.array([d[2] for d in data if d[1] in positives]),
        np.array([d[2] for d in data if d[1] in negatives]),
        direction,
    )
    print(f"\n## {name}")
    for lab in sorted({d[1] for d in data}):
        v = np.array([d[2] for d in data if d[1] == lab])
        tag = " <- target" if lab in positives else " (confound)" if lab in confound else ""
        print(
            f"   {lab:15s} n={len(v):3d} p10/50/90 {np.round(np.percentile(v, [10, 50, 90]), 3)}  held-out flagged {sum(held[lab])}/{len(held[lab])}{tag}"
        )
    print(
        f"   LOSO thresholds {np.round(thresholds, 3)}; all-subject threshold {round(float(final), 3)}"
    )


loso(
    "trunk-shin: sustained lowest (trunk_tilt - shin_tilt) in descent/bottom/ascent, side views (deg)",
    lambda r: r["exercise"] == "squat" and r["view"] in SIDE,
    {"front_bended"},
    {"correct", "feet_too_wide", "not_low_enough", "unknown"},
    lambda r: sustained(r, "trunk_shin", -1),
    -1,
    confound=("knees_inward",),
)
loso(
    "stance: sustained stance_ratio (ankle distance / hip width), front view, any phase",
    lambda r: r["exercise"] == "squat" and r["view"] == "front",
    {"feet_too_wide"},
    {"correct", "knees_inward", "not_low_enough", "front_bended", "unknown"},
    lambda r: sustained(r, "stance_ratio", +1, phases=None),
    +1,
)
