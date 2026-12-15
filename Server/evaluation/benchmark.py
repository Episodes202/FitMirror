"""Reproducible synthetic method/ablation matrix, NOT human-subject evaluation.

Run: python evaluation/benchmark.py --output evaluation/results/synthetic_benchmark.json
This runs identical generated 33-landmark inputs through every method, bypassing
pose estimation. Timing is algorithm CPU work, not camera-to-display latency.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import platform
import statistics
import sys
import time

SERVER = Path(__file__).resolve().parents[1]
if str(SERVER) not in sys.path:
    sys.path.insert(0, str(SERVER))

from fitmirror.analysis.engine import AnalysisEngine, DEFAULTS, METHOD_VERSION, EXERCISE_DEFAULTS
from fitmirror.analysis.fixtures import generate_demo
from fitmirror.analysis.knowledge import RULE_VERSION

METHOD_CONFIGS = {
    "B0": "单帧固定角度阈值穿越；相同质量门控和特征输入",
    "B1": "固定边界与时长确认状态机；无DTW和个体校准",
    "B2": "状态机、相同多维特征、阶段DTW；通用参数",
    "ours": "状态机、多维特征、阶段DTW、受限校准接口；本合成矩阵使用通用参数",
    "no_smoothing": "完整方法仅移除One Euro平滑",
    "no_dtw": "完整方法仅移除阶段DTW",
    "no_calibration": "完整方法仅移除个体校准；合成数据下与未校准完整方法参数一致",
    "no_features": "完整方法移除躯干、髋偏移、内扣与波动质量分项；保留主角度和计数",
}

SCENARIOS = ("standard", "errors", "mixed", "bottom_jitter", "pause", "interruption")
VIEWS = (("squat", "side"), ("squat", "front"), ("pushup", "side"), ("plank", "side"))


def expected(exercise, view, scenario):
    labels = []
    if scenario == "errors":
        labels = {
            ("squat", "side"): ["squat_depth", "squat_trunk_lean"],
            ("squat", "front"): ["squat_knee_valgus"],
            ("pushup", "side"): ["pushup_depth", "pushup_hip_sag", "pushup_instability"],
            ("plank", "side"): ["plank_hips_high", "plank_hip_sag"],
        }[(exercise, view)]
    if scenario == "mixed" and exercise in ("squat", "pushup") and view == "side":
        labels = ["squat_depth" if exercise == "squat" else "pushup_depth"]
    return {
        "reps": 0 if exercise == "plank" else 4 if scenario == "interruption" else 5,
        "partial_reps": 2 if scenario == "mixed" and exercise != "plank" else 0,
        "posture_labels": labels,
        "expected_basis": "手工构造的关键点几何和情景定义，不是人工标注的真人视频",
    }


def run_benchmark():
    cases, timing_by_method = [], {method: [] for method in METHOD_CONFIGS}
    for exercise, view in VIEWS:
        for scenario in SCENARIOS:
            frames = generate_demo(exercise, view, scenario)
            predictions = {}
            for method in METHOD_CONFIGS:
                engine = AnalysisEngine(
                    exercise, view, target_seconds=10, target_reps=5, method=method
                )
                frame_predictions = []
                start = time.perf_counter()
                for frame in frames:
                    outcome = engine.process_frame(frame)
                    frame_predictions.append(
                        {
                            "frame_id": outcome["frame_id"],
                            "timestamp": outcome["timestamp"],
                            "phase": outcome["phase"],
                            "quality": outcome["quality"],
                            "reps": outcome["reps"],
                            "partial_reps": outcome["partial_reps"],
                            "hold_seconds": outcome["hold_seconds"],
                            "active_labels": outcome["active_labels"],
                            "labels": [f["label"] for f in outcome["feedback"]],
                        }
                    )
                report = engine.finish()
                elapsed = time.perf_counter() - start
                timing_by_method[method].append(elapsed * 1000 / len(frames))
                report["frame_predictions"] = frame_predictions
                report["algorithm_timing"] = {
                    "elapsed_seconds": elapsed,
                    "mean_ms_per_input_frame": elapsed * 1000 / len(frames),
                    "landmark_processing_frames_per_second": len(frames) / max(elapsed, 1e-9),
                    "scope": "synthetic_landmarks_only_includes_cycle_dtw_and_finish",
                    "pose_inference_included": False,
                    "network_and_rendering_included": False,
                }
                predictions[method] = report
            cases.append(
                {
                    "id": f"{exercise}-{view}-{scenario}",
                    "exercise": exercise,
                    "view": view,
                    "scenario": scenario,
                    "synthetic": True,
                    "input_frames": len(frames),
                    "input_fps": 20,
                    "fixture_version": "geometry-1.0",
                    "expected": expected(exercise, view, scenario),
                    "predictions": predictions,
                    "scenario_note": "静态动作不定义5+2次数；mixed、抖动、停顿场景保持标准静态输入"
                    if exercise == "plank" and scenario in ("mixed", "bottom_jitter", "pause")
                    else None,
                }
            )
    summaries = {}
    for method in METHOD_CONFIGS:
        dynamic = [c for c in cases if c["exercise"] != "plank"]
        absolute_errors = [
            abs(c["predictions"][method]["summary"]["reps"] - c["expected"]["reps"])
            for c in dynamic
        ]
        summaries[method] = {
            "synthetic_dynamic_cases": len(dynamic),
            "exact_count_cases": sum(e == 0 for e in absolute_errors),
            "synthetic_count_mae": statistics.mean(absolute_errors),
            "mean_algorithm_ms_per_frame": statistics.mean(timing_by_method[method]),
            "human_accuracy_claim": False,
        }
    return {
        "schema_version": "synthetic-benchmark-1.0",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "synthetic": True,
        "method_version": METHOD_VERSION,
        "rule_version": RULE_VERSION,
        "template_version": "synthetic-reference-1.0-provisional",
        "review_status": "provisional",
        "hardware": {
            "platform": platform.platform(),
            "machine": platform.machine(),
            "python": platform.python_version(),
        },
        "method_configurations": METHOD_CONFIGS,
        "generic_parameters": DEFAULTS,
        "exercise_overrides": EXERCISE_DEFAULTS,
        "input_contract": "相同33关键点、720×900像素尺度、20Hz时间戳，不经姿态模型",
        "limitations": [
            "合成数据仅证明程序路径可运行，不能替代20名参与者/240段基础视频/机位对照计划。",
            "未测量摄像头、MediaPipe推理、网络或显示耗时，不宣称达到15 FPS或300 ms端到端目标。",
            "未提供真人标签Macro-F1、跨用户误报、校准增益、教练审核或反馈因果效果。",
            "本矩阵不从合成输入建立个人校准；B2、ours及no_calibration可有一致结果。",
        ],
        "summary": summaries,
        "cases": cases,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output", type=Path, default=SERVER / "evaluation/results/synthetic_benchmark.json"
    )
    args = parser.parse_args()
    result = run_benchmark()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "output": str(args.output.resolve()),
                "synthetic": True,
                "cases": len(result["cases"]),
                "methods": list(METHOD_CONFIGS),
                "summary": result["summary"],
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
