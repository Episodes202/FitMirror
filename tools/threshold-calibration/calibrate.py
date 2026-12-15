"""Leave-one-subject-out threshold selection on engine features of EC3D sequences.

For each rule: per-sequence statistic -> on 3 training subjects pick the
threshold maximizing balanced accuracy -> evaluate on the held-out subject.
Reports the pooled held-out recall / false-positive rate and the threshold
chosen on all 4 subjects.
usage: calibrate.py engine_output.jsonl
"""

import collections
import json
import sys

import numpy as np

rows = [json.loads(line) for line in open(sys.argv[1])]


MOVING = ("descent", "bottom", "ascent")


def series(r, key, phases=None):
    return [
        (f["t"], f[key])
        for f in r["frames"]
        if f.get("valid") and key in f and (phases is None or f["phase"] in phases)
    ]


def sustained(r, key, sign, seconds=0.30, phases=MOVING):
    """Largest value v such that sign*x >= sign*v held for `seconds` (engine's 0.3 s rule)."""
    s = series(r, key, phases)
    if not s:
        return np.nan
    best = -np.inf
    for i, (t0, _) in enumerate(s):
        window = [v for t, v in s[i:] if t - t0 <= seconds]
        if s[-1][0] - t0 >= seconds:
            best = max(best, min(sign * v for v in window))
    return sign * best if np.isfinite(best) else np.nan


def stat_min(key):
    return lambda r: min((v for _, v in series(r, key)), default=np.nan)


def pick(pos, neg, direction):
    """direction +1: flag if value > thr; -1: flag if value < thr."""
    values = np.unique(np.concatenate([pos, neg]))
    cands = (values[:-1] + values[1:]) / 2 if len(values) > 1 else values
    best, thr = -1, None
    for c in cands:
        tpr = np.mean(direction * pos > direction * c)
        fpr = np.mean(direction * neg > direction * c)
        score = tpr - fpr  # Youden J = 2*balanced accuracy - 1
        if score > best + 1e-9:
            best, thr = score, c
    return thr


def evaluate(name, select, positives, negatives, stat, direction, current, confound=()):
    data = [(r["subject"], r["label"], stat(r)) for r in rows if select(r)]
    data = [d for d in data if np.isfinite(d[2])]
    subjects = sorted({d[0] for d in data})
    held = collections.Counter()
    thresholds = []
    for s in subjects:
        train = [d for d in data if d[0] != s]
        thr = pick(
            np.array([d[2] for d in train if d[1] in positives]),
            np.array([d[2] for d in train if d[1] in negatives]),
            direction,
        )
        thresholds.append(thr)
        for d in data:
            if d[0] == s and (d[1] in positives or d[1] in negatives or d[1] in confound):
                held[(d[1], bool(direction * d[2] > direction * thr))] += 1
    final = pick(
        np.array([d[2] for d in data if d[1] in positives]),
        np.array([d[2] for d in data if d[1] in negatives]),
        direction,
    )

    def rate(labels, thr_fn):
        n = sum(1 for d in data if d[1] in labels)
        k = sum(1 for d in data if d[1] in labels and thr_fn(d))
        return f"{k}/{n}"

    loso_rate = (
        lambda labels: f"{sum(held[(l, True)] for l in labels)}/{sum(held[(l, True)] + held[(l, False)] for l in labels)}"
    )
    cur = lambda d: direction * d[2] > direction * current
    print(f"\n## {name}")
    for lab in sorted({d[1] for d in data}):
        v = np.array([d[2] for d in data if d[1] == lab])
        print(
            f"   {lab:15s} n={len(v):3d} p10/50/90 = {np.round(np.percentile(v, [10, 50, 90]), 3)}"
        )
    print(
        f"   current {current}: recall {rate(positives, cur)}  false+ {rate(negatives, cur)}"
        + "".join(f"  {c} {rate([c], cur)}" for c in confound)
    )
    print(
        f"   LOSO thresholds {np.round(thresholds, 3)} -> held-out recall {loso_rate(positives)}  false+ {loso_rate(negatives)}"
        + "".join(f"  {c} {loso_rate([c])}" for c in confound)
    )
    new = lambda d: direction * d[2] > direction * final
    print(
        f"   all-subject threshold {round(final, 3)}: recall {rate(positives, new)}  false+ {rate(negatives, new)}"
        + "".join(f"  {c} {rate([c], new)}" for c in confound)
    )
    return final


SIDE = ("side", "side+20", "side-20")
deep = {"correct", "feet_too_wide", "knees_inward", "front_bended"}
evaluate(
    "squat depth: cycle minimum knee angle (side views, deg)",
    lambda r: r["exercise"] == "squat" and r["view"] in SIDE,
    {"not_low_enough"},
    deep,
    stat_min("angle"),
    +1,
    105,
)
evaluate(
    "squat depth: minimum hip_height (side views)",
    lambda r: r["exercise"] == "squat" and r["view"] in SIDE,
    {"not_low_enough"},
    deep,
    stat_min("hip_height"),
    +1,
    0.65,
)
evaluate(
    "squat knee valgus: sustained knee_inward (front view)",
    lambda r: r["exercise"] == "squat" and r["view"] == "front",
    {"knees_inward"},
    {"correct", "not_low_enough", "front_bended"},
    lambda r: sustained(r, "knee_inward", +1),
    +1,
    0.18,
    confound=("feet_too_wide",),
)
evaluate(
    "squat trunk lean: sustained trunk_tilt (side views; no forward-lean label in EC3D)",
    lambda r: r["exercise"] == "squat" and r["view"] in SIDE,
    {"front_bended"},
    {"correct", "feet_too_wide", "knees_inward", "not_low_enough"},
    lambda r: sustained(r, "trunk_tilt", +1),
    +1,
    45,
)
evaluate(
    "plank sag: median hip_offset (side views)",
    lambda r: r["exercise"] == "plank" and r["view"] in SIDE,
    {"banana_back"},
    {"correct"},
    lambda r: float(np.median([v for _, v in series(r, "hip_offset")])),
    -1,
    -0.065,
)
evaluate(
    "plank pike: median hip_offset (side views)",
    lambda r: r["exercise"] == "plank" and r["view"] in SIDE,
    {"rolled_back"},
    {"correct"},
    lambda r: float(np.median([v for _, v in series(r, "hip_offset")])),
    +1,
    0.065,
)


def grid(name, select, positives, negatives, stat, direction, values):
    data = [(r["subject"], r["label"], stat(r)) for r in rows if select(r)]
    print(f"\n## grid: {name}")
    for v in values:
        flag = lambda d: direction * d[2] > direction * v
        pos = [d for d in data if d[1] in positives]
        neg = [d for d in data if d[1] in negatives]
        per = {
            s: f"{sum(flag(d) for d in pos if d[0] == s)}/{sum(1 for d in pos if d[0] == s)}"
            for s in sorted({d[0] for d in data})
        }
        print(
            f"   {v:>7}: recall {sum(map(flag, pos))}/{len(pos)} ({np.mean([flag(d) for d in pos]):.0%})  false+ {sum(map(flag, neg))}/{len(neg)} ({np.mean([flag(d) for d in neg]):.0%})  recall by subject {per}"
        )


grid(
    "squat depth min knee angle",
    lambda r: r["exercise"] == "squat" and r["view"] in SIDE,
    {"not_low_enough"},
    deep,
    stat_min("angle"),
    +1,
    [70, 75, 80, 85, 90, 95, 105],
)
grid(
    "squat depth min hip_height",
    lambda r: r["exercise"] == "squat" and r["view"] in SIDE,
    {"not_low_enough"},
    deep,
    stat_min("hip_height"),
    +1,
    [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.65],
)
