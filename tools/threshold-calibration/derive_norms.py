"""Reference ranges for the coaching report, measured with the shipped engine.

Inputs are engine outputs (run_engine.js on EC3D projections, run_mmfit.js on
MM-Fit sets), so every number uses the same feature definitions the phone
measures. Writes MiniProgram/utils/coach-norms.js.
usage: derive_norms.py ec3d_engine.jsonl mmfit_engine.jsonl
"""

import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parents[2] / "MiniProgram" / "utils" / "coach-norms.js"
SIDE = ("side", "side+20", "side-20")


def band(values, digits=1):
    v = np.array([x for x in values if x is not None and np.isfinite(x)], float)
    if len(v) < 5:
        return None
    p = np.percentile(v, [10, 25, 50, 75, 90])
    return {
        "p10": round(p[0], digits),
        "p25": round(p[1], digits),
        "p50": round(p[2], digits),
        "p75": round(p[3], digits),
        "p90": round(p[4], digits),
        "n": int(len(v)),
    }


def prof(c, key):
    return (c.get("profile") or {}).get(key)


def fatigue(values):
    """Last-three / first-three rep period ratio."""
    return statistics.mean(values[-3:]) / statistics.mean(values[:3])


def periods(cycles):
    """Seconds from one complete rep's start to the next (the real cadence; the
    threshold-to-threshold cycle duration omits the time spent at the top)."""
    starts = [c["start_time"] for c in cycles if c["complete"]]
    return [b - a for a, b in zip(starts, starts[1:]) if 0 < b - a < 10]


def set_stat(sets, fn):
    out = []
    for cycles in sets:
        p = periods(cycles)
        if len(p) >= 5:
            out.append(fn(p))
    return out


def main(ec3d_path, mm_path):
    ec3d = [json.loads(line) for line in open(ec3d_path)]
    mm = [json.loads(line) for line in open(mm_path)]
    reps = lambda rows: [c for r in rows for c in r["cycles"] if c["complete"]]

    side_ok = [
        r
        for r in ec3d
        if r["exercise"] == "squat" and r["view"] in SIDE and r["label"] == "correct"
    ]
    side_shallow = [
        r
        for r in ec3d
        if r["exercise"] == "squat" and r["view"] in SIDE and r["label"] == "not_low_enough"
    ]
    front_ok = [
        r
        for r in ec3d
        if r["exercise"] == "squat" and r["view"] == "front" and r["label"] == "correct"
    ]
    front_valgus = [
        r
        for r in ec3d
        if r["exercise"] == "squat" and r["view"] == "front" and r["label"] == "knees_inward"
    ]
    # rep-to-rep depth variation of the same person doing correct squats (EC3D, side 0 deg)
    groups = defaultdict(list)
    for r in ec3d:
        if r["exercise"] == "squat" and r["view"] == "side" and r["label"] == "correct":
            groups[r["subject"]] += [c["minimum_angle"] for c in r["cycles"] if c["complete"]]
    depth_sd = {s: round(statistics.pstdev(v), 1) for s, v in groups.items() if len(v) >= 5}

    framed = lambda ex: [
        r
        for r in mm
        if r["exercise"] == ex and r["valid_ratio"] >= 0.9 and r["shoulder_ratio"] <= 1
    ]
    mm_squat, mm_push = framed("squat"), framed("pushup")
    push_sets = [r["cycles"] for r in mm_push]
    squat_sets = [r["cycles"] for r in mm_squat]

    norms = {
        "squat": {
            "min_knee_angle": {
                "correct": band(c["minimum_angle"] for c in reps(side_ok)),
                "not_low_enough": band(c["minimum_angle"] for c in reps(side_shallow)),
                "unit": "degree",
                "source": "EC3D 标准深蹲 / 深度不够，侧面 0°±20° 投影",
            },
            "min_hip_height": {
                "correct": band((c["minimum_hip_height"] for c in reps(side_ok)), 2),
                "not_low_enough": band((c["minimum_hip_height"] for c in reps(side_shallow)), 2),
                "unit": "ratio",
                "source": "EC3D，髋高于膝的距离 / 小腿长度",
            },
            "peak_trunk_tilt": {
                "correct": band(prof(c, "peak_trunk_tilt") for c in reps(side_ok)),
                "unit": "degree",
                "source": "EC3D 标准深蹲，侧面",
            },
            "peak_knee_inward": {
                "correct": band((prof(c, "peak_knee_inward") for c in reps(front_ok)), 2),
                "knees_inward": band((prof(c, "peak_knee_inward") for c in reps(front_valgus)), 2),
                "unit": "ratio",
                "source": "EC3D 标准深蹲 / 膝内扣，正面",
            },
            "depth_sd_within_person": {
                "values": depth_sd,
                "p50": round(statistics.median(depth_sd.values()), 1) if depth_sd else None,
                "unit": "degree",
                "source": "EC3D 同一人多次标准深蹲的底部膝角标准差",
            },
            "rep_period_seconds": {
                "typical": band((p for cycles in squat_sets for p in periods(cycles)), 2),
                "unit": "second",
                "source": "MM-Fit 64 组深蹲，相邻两次动作开始的间隔",
            },
            "fatigue_ratio": {
                "typical": band(set_stat(squat_sets, fatigue), 2),
                "unit": "ratio",
                "source": "MM-Fit 每组最后 3 次 / 前 3 次的动作间隔",
            },
        },
        "pushup": {
            "min_elbow_angle": {
                "typical": band(c["minimum_angle"] for c in reps(mm_push)),
                "unit": "degree",
                "source": "MM-Fit 43 组全身入镜的侧面俯卧撑（OpenPose 偶有手臂错位，宜看 25–75 分位）",
            },
            "rep_period_seconds": {
                "typical": band((p for cycles in push_sets for p in periods(cycles)), 2),
                "unit": "second",
                "source": "MM-Fit 43 组俯卧撑，相邻两次动作开始的间隔",
            },
            "fatigue_ratio": {
                "typical": band(set_stat(push_sets, fatigue), 2),
                "unit": "ratio",
                "source": "MM-Fit 每组最后 3 次 / 前 3 次的动作间隔",
            },
            "min_hip_offset": {
                "typical": band((prof(c, "min_hip_offset") for c in reps(mm_push)), 3),
                "unit": "ratio",
                "source": "MM-Fit（无动作质量标签，仅作分布参考）",
            },
        },
    }
    meta = {
        "generated_by": "tools/threshold-calibration/derive_norms.py",
        "engine": "MiniProgram/utils/local-analysis/engine.js",
        "datasets": {
            "EC3D": "Zhao et al., ACCV 2022, 4 名受试者，OpenPose 多视角三角化 3D",
            "MM-Fit": "Strömbäck et al., UbiComp 2020, 10 人 21 次训练，OpenPose 2D",
        },
        "caveat": "参考范围来自 OpenPose 骨架经本机引擎测得，与 MediaPipe 实测存在系统差异；仅作对照，不是医学或个人化标准。",
    }
    OUT.write_text(
        "/* Generated by tools/threshold-calibration/derive_norms.py. Do not edit. */\n"
        "'use strict';\n"
        f"module.exports={json.dumps({'meta': meta, 'norms': norms}, ensure_ascii=False, indent=1)};\n",
        encoding="utf-8",
    )
    print(json.dumps(norms, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
