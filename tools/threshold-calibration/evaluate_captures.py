"""Evaluate and recalibrate the rules on MediaPipe captures from the app's collection mode.

Each capture (FitMirror-capture-*.jsonl, sent from the report page) is one
labelled set: a header line (exercise, view, label, subject, target_reps ...)
then one line per frame [timestamp_ms, [[x, y, visibility] x 33]].

Steps:
  1. replay every capture through the shipped engine (run_engine.js) with the
     app's camera settings;
  2. diagnostic matrix of the collection label vs the engine's labels (current rules);
  3. per rule, leave-one-subject-out thresholds on the same per-set statistics
     (falls back to leave-one-set-out with a single subject) and the confusion
     matrix those thresholds would give;
  4. plank: where correct planks actually sit (hip_offset centre and spread);
  5. push-ups: counts vs target reps, now and over a ready/descent grid.

usage: evaluate_captures.py CAPTURE_DIR [--out report.md]
Needs numpy and Node (the same Node used for the app's tests).
"""

import argparse
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
MOVING = ("descent", "bottom", "ascent")
APP_OPTIONS = {
    "visibility_threshold": 0.55,
    "tracking_visibility_threshold": 0.35,
    "max_frame_gap_seconds": 1.0,
}
LABELS = {
    "squat": [
        "standard",
        "squat_depth",
        "squat_trunk_lean",
        "squat_trunk_shin",
        "squat_knee_valgus",
        "squat_stance_wide",
    ],
    "pushup": ["standard", "pushup_depth", "pushup_hip_sag", "pushup_instability"],
    "plank": ["standard", "plank_hip_sag", "plank_hips_high"],
}
VIEW_OF = {
    "squat_depth": "side",
    "squat_trunk_lean": "side",
    "squat_trunk_shin": "side",
    "squat_knee_valgus": "front",
    "squat_stance_wide": "front",
}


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


def cycle_mean(r):
    v = [c["minimum_angle"] for c in r["cycles"] if c["complete"]]
    return float(np.mean(v)) if v else np.nan


def median_of(key):
    def stat(r):
        v = [f[key] for f in r["frames"] if f.get("valid") and f.get(key) is not None]
        return float(np.median(v)) if v else np.nan

    return stat


# rule -> (statistic, direction: +1 flag if above, -1 flag if below, current threshold)
RULES = {
    "squat_depth": (cycle_mean, +1, 90.0),
    "squat_trunk_lean": (lambda r: sustained(r, "trunk_tilt", +1), +1, 45.0),
    "squat_trunk_shin": (lambda r: sustained(r, "trunk_shin", -1), -1, -15.0),
    "squat_knee_valgus": (lambda r: sustained(r, "knee_inward", +1), +1, 0.27),
    "squat_stance_wide": (lambda r: sustained(r, "stance_ratio", +1, phases=None), +1, 2.3),
    "pushup_depth": (cycle_mean, +1, 100.0),
    "pushup_hip_sag": (lambda r: sustained(r, "hip_offset", -1), -1, -0.065),
    "pushup_instability": (lambda r: sustained(r, "stability", +1), +1, 0.018),
    # worst hip position held for 1 s (a sag in part of the set still counts)
    "plank_hip_sag": (
        lambda r: sustained(r, "hip_offset", -1, phases=None, seconds=1.0),
        -1,
        -0.065,
    ),
    "plank_hips_high": (
        lambda r: sustained(r, "hip_offset", +1, phases=None, seconds=1.0),
        +1,
        0.065,
    ),
}


def load_captures(directory):
    seqs = []
    for path in sorted(glob.glob(os.path.join(directory, "*.jsonl"))):
        with open(path, encoding="utf-8") as f:
            header = json.loads(f.readline())
            if header.get("type") != "capture":
                continue
            frames = [json.loads(line) for line in f if line.strip()]
        if len(frames) < 10 or not header.get("width"):
            print(
                f"skip {os.path.basename(path)}: too few frames or no frame size", file=sys.stderr
            )
            continue
        if header.get("pose_engine") not in (None, "mediapipe", "mediapipe_lite"):
            raise ValueError("This calibration tool requires MediaPipe captures.")
        seqs.append(
            {
                "exercise": header["exercise"],
                "view": header["view"],
                "label": header["label"],
                "subject": header["subject"],
                "session_id": header.get("session_id"),
                "target_reps": header.get("target_reps"),
                "width": header["width"],
                "height": header["height"],
                "fps": 30,
                "timestamps": [fr[0] for fr in frames],
                "frames": [fr[1] for fr in frames],
            }
        )
    return seqs


def run_engine(seqs, work, extra=None):
    src, dst = os.path.join(work, "in.jsonl"), os.path.join(work, "out.jsonl")
    with open(src, "w") as f:
        for s in seqs:
            f.write(json.dumps(s) + "\n")
    node = os.environ.get("NODE", shutil.which("node") or "node")
    payload = {"options": APP_OPTIONS}
    payload.update(extra or {})
    subprocess.run(
        [node, os.path.join(HERE, "run_engine.js"), src, dst, "1", json.dumps(payload)], check=True
    )
    return [json.loads(line) for line in open(dst)]


def engine_labels(r):
    return {k.split(":")[0] for k in r["labels"]} | set(r["report_labels"])


def predicted(labels, exercise):
    labels = sorted(set(labels) & (set(LABELS[exercise]) - {"standard"}))
    if not labels:
        return "standard"
    return labels[0] if len(labels) == 1 else "multiple"


def confusion(rows, exercise, predict):
    names = [*LABELS[exercise], "multiple"]
    m = np.zeros((len(names), len(names)), int)
    for r in rows:
        if r["label"] in names:
            m[names.index(r["label"]), names.index(predict(r))] += 1
    return names, m


def table(names, m):
    short = [n.replace("squat_", "").replace("pushup_", "").replace("plank_", "") for n in names]
    lines = [
        "| 真实 \\ 判定 | " + " | ".join(short) + " | 正确率 |",
        "|" + "---|" * (len(names) + 2),
    ]
    for i, n in enumerate(short):
        total = m[i].sum()
        lines.append(
            f"| {n} | " + " | ".join(str(v) for v in m[i]) + f" | {m[i, i]}/{total} |"
            if total
            else f"| {n} | " + " | ".join("0" for _ in names) + " | — |"
        )
    acc = np.trace(m) / m.sum() if m.sum() else float("nan")
    return "\n".join(lines) + f"\n\n与采集标签单选一致率 {np.trace(m)}/{m.sum()} = {acc:.0%}"


def pick(pos, neg, direction):
    if not len(pos) or not len(neg):
        return None
    values = np.unique(np.concatenate([pos, neg]))
    if len(values) < 2:
        return None
    best, thr = -1, None
    for c in (values[:-1] + values[1:]) / 2:
        score = np.mean(direction * pos > direction * c) - np.mean(direction * neg > direction * c)
        if score > best + 1e-9:
            best, thr = score, c
    return thr


def recalibrate(rows, exercise):
    """Per rule: held-out flags per set (subject-out, or set-out with one subject) and the all-data threshold."""
    groups = sorted({r["subject"] for r in rows})
    by_subject = len(groups) >= 2
    flags, report = defaultdict(set), []
    for rule, (stat, direction, current) in RULES.items():
        if not rule.startswith(exercise):
            continue
        applicable = [r for r in rows if VIEW_OF.get(rule, r["view"]) == r["view"]]
        data = [(r, stat(r)) for r in applicable]
        data = [(r, v) for r, v in data if np.isfinite(v)]
        pos = [v for r, v in data if r["label"] == rule]
        neg = [v for r, v in data if r["label"] == "standard"]
        if len(pos) < 2 or len(neg) < 2:
            report.append(
                f"- `{rule}`：标准与该错误各需至少 2 组（现有 {len(neg)} / {len(pos)}），保持当前阈值 {current}"
            )
            for r, v in data:
                if direction * v > direction * current:
                    flags[id(r)].add(rule)
            continue
        for r, v in data:
            key = r["subject"] if by_subject else r["session_id"]
            train = [
                (x, y) for x, y in data if (x["subject"] if by_subject else x["session_id"]) != key
            ]
            thr = pick(
                np.array([y for x, y in train if x["label"] == rule]),
                np.array([y for x, y in train if x["label"] == "standard"]),
                direction,
            )
            if thr is None:
                thr = current
            if direction * v > direction * thr:
                flags[id(r)].add(rule)
        final = pick(np.array(pos), np.array(neg), direction)
        if final is None:
            report.append(f"- {rule} 无可分的阈值，保留当前值。")
            continue
        report.append(
            f"- `{rule}`：当前 {current} → 建议 {round(float(final), 3)}（标准 n={len(neg)} 中位数 {np.median(neg):.3f}，错误 n={len(pos)} 中位数 {np.median(pos):.3f}）"
        )
    return (
        flags,
        report,
        "leave-one-subject-out" if by_subject else "leave-one-set-out（只有 1 名受试者）",
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("captures")
    ap.add_argument("--out", default="capture-evaluation.md")
    args = ap.parse_args()
    seqs = load_captures(args.captures)
    if not seqs:
        sys.exit("no captures found")
    work = tempfile.mkdtemp(prefix="fitmirror-eval-")
    rows = run_engine(seqs, work)
    out = [
        f"# MediaPipe 采集数据评估",
        "",
        f"{len(rows)} 组采集，受试者 {sorted({r['subject'] for r in rows})}",
        "",
    ]
    for exercise in ("squat", "pushup", "plank"):
        ex_rows = [r for r in rows if r["exercise"] == exercise]
        if not ex_rows:
            continue
        out += [
            f"## {exercise}",
            "",
            "标签分布："
            + "、".join(
                f"{k} {v}"
                for k, v in sorted(Counter((r["label"], r["view"]) for r in ex_rows).items())
            ),
            "",
        ]
        names, m = confusion(ex_rows, exercise, lambda r: predicted(engine_labels(r), exercise))
        out += ["### 当前阈值（引擎原样）", "", table(names, m), ""]
        flags, notes, scheme = recalibrate(ex_rows, exercise)
        names, m2 = confusion(ex_rows, exercise, lambda r: predicted(flags[id(r)], exercise))
        out += [
            f"### 重新标定后（{scheme}，按集合统计量离线判定）",
            "",
            table(names, m2),
            "",
            *notes,
            "",
        ]
        if exercise != "plank":
            err = [r["reps"] - (r["target_reps"] or 0) for r in ex_rows if r["target_reps"]]
            out += [
                f"训练目标差值（不代表独立计数误差）：{sum(e == 0 for e in err)}/{len(err)} 组与目标次数完全一致，绝对差均值 {np.mean(np.abs(err)):.2f} 次",
                "",
            ]
        if exercise == "plank":
            std = [median_of("hip_offset")(r) for r in ex_rows if r["label"] == "standard"]
            std = [v for v in std if np.isfinite(v)]
            if std:
                out += [
                    f"平板支撑中心：标准动作髋偏移中位数 {np.median(std):+.3f}（10–90% {np.percentile(std, 10):+.3f}～{np.percentile(std, 90):+.3f}，n={len(std)}）。"
                    f"当前判定带以 0 为中心 ±0.065；若中位数偏离 0 超过 0.02，应把判定带中心移到该值。",
                    "",
                ]
        if exercise == "pushup":
            out += ["俯卧撑计数网格（起始角 / 下降角 → 完全一致组数，计数总和 / 目标总和）：", ""]
            target = sum(r["target_reps"] or 0 for r in ex_rows)
            subset = [s for s in seqs if s["exercise"] == "pushup"]
            for ready, descent in [(162, 153), (155, 148), (150, 145), (148, 140)]:
                g = run_engine(
                    subset,
                    work,
                    {"parameters": {"pushup": {"ready_angle": ready, "descent_angle": descent}}},
                )
                exact = sum(r["reps"] == r["target_reps"] for r in g)
                out.append(
                    f"- {ready} / {descent}：{exact}/{len(g)} 组，{sum(r['reps'] for r in g)}/{target} 次"
                )
            out.append("")
    shutil.rmtree(work, ignore_errors=True)
    with open(args.out, "w", encoding="utf8") as f:
        f.write("\n".join(out) + "\n")
    print("\n".join(out))


if __name__ == "__main__":
    main()
