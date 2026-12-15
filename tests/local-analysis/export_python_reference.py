"""Export actual Python fixture inputs + engine outputs for JS parity tests.

The compressed development data lives outside MiniProgram and is not shipped.
These synthetic cases are engineering checks, not human accuracy measurements.
"""

from pathlib import Path
import copy
import gzip
import json
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "Server"))
from fitmirror.analysis.engine import AnalysisEngine, METHOD_VERSION
from fitmirror.analysis.fixtures import generate_demo
from fitmirror.analysis.calibration import calibrate

METHODS = ["B0", "B1", "B2", "ours", "no_smoothing", "no_dtw", "no_calibration", "no_features"]
SUMMARY_KEYS = [
    "reps",
    "partial_reps",
    "interrupted_cycles",
    "hold_seconds",
    "coverage",
    "frames",
    "valid_frames",
    "duration_seconds",
    "target_achieved",
    "posture_labels",
    "acceptable_cycles",
]


def expectation(exercise, view, frames, method):
    engine = AnalysisEngine(exercise, view, target_seconds=10, method=method)
    trace = []
    for frame in frames:
        result = engine.process_frame(frame)
        if method == "ours":
            trace.append(
                {
                    "phase": result["phase"],
                    "valid": result["quality"]["valid"],
                    "reps": result["reps"],
                    "partial_reps": result["partial_reps"],
                    "hold_seconds": result["hold_seconds"],
                    "active_labels": result["active_labels"],
                }
            )
    report = engine.finish()
    return {
        "summary": {key: report["summary"][key] for key in SUMMARY_KEYS},
        "cycles": [
            {
                key: cycle[key]
                for key in ["start_time", "end_time", "complete", "labels", "minimum_angle", "dtw"]
            }
            for cycle in report["cycles"]
        ],
        "state_log": report["state_log"],
        "trace": trace,
        "metrics": report["metrics"],
        "calibration_data": report["calibration_data"],
    }


def main():
    cases = []
    for exercise, view in [
        ("squat", "side"),
        ("squat", "front"),
        ("pushup", "side"),
        ("plank", "side"),
    ]:
        for scenario in [
            "standard",
            "errors",
            "mixed",
            "half",
            "interruption",
            "bottom_jitter",
            "pause",
        ]:
            frames = generate_demo(exercise, view, scenario)
            cases.append(
                {
                    "id": f"{exercise}-{view}-{scenario}",
                    "exercise": exercise,
                    "view": view,
                    "scenario": scenario,
                    "frames": frames,
                    "expected": {
                        method: expectation(exercise, view, frames, method) for method in METHODS
                    },
                }
            )
    variations = []
    core = {11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28}
    for exercise, view in [
        ("squat", "side"),
        ("squat", "front"),
        ("pushup", "side"),
        ("plank", "side"),
    ]:
        for transform in ["epoch", "core_only"] + ([] if exercise == "plank" else ["start_bottom"]):
            frames = copy.deepcopy(generate_demo(exercise, view))
            if transform == "epoch":
                for f in frames:
                    f["timestamp"] += 1791903600123
            elif transform == "core_only":
                for f in frames:
                    f["landmarks"] = [
                        p if i in core else {"x": 0.0, "y": 0.0, "z": 0.0, "visibility": 0.0}
                        for i, p in enumerate(f["landmarks"])
                    ]
            else:
                frames = frames[37:]
            variations.append(
                {
                    "id": f"{exercise}-{view}-{transform}",
                    "exercise": exercise,
                    "view": view,
                    "base_id": f"{exercise}-{view}-standard",
                    "transform": transform,
                    "expected": expectation(exercise, view, frames, "ours"),
                }
            )
    source = {
        "exercise": "squat",
        "view": "side",
        "standing_seconds": 4.0,
        "stable_hold_seconds": 12.0,
        "ready_angle_median": 172.0,
        "cycle_min_angles": [85.0, 87.0, 86.0],
        "stability_median": 0.004,
        "coverage": 1.0,
        "posture_labels": [],
        "synthetic": False,
        "evidence_source": "server_landmark_analysis",
        "method_version": METHOD_VERSION,
    }
    calibration = calibrate(
        "squat", "side", [{"id": "calibration-function-unit-test", "calibration_data": source}]
    )
    data = {
        "schema": "python-js-parity-1",
        "synthetic": True,
        "python_method_version": METHOD_VERSION,
        "methods": METHODS,
        "cases": cases,
        "variations": variations,
        "calibration_function_unit_test": {
            "source": source,
            "expected_parameters": {
                k: v for k, v in calibration["parameters"].items() if k != "version"
            },
        },
    }
    output = Path(__file__).with_name("python_reference.json.gz")
    output.write_bytes(
        gzip.compress(
            json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode(),
            mtime=0,
        )
    )
    print(
        json.dumps(
            {
                "path": str(output),
                "base_cases": len(cases),
                "methods": len(METHODS),
                "variations": len(variations),
                "bytes": output.stat().st_size,
            }
        )
    )


if __name__ == "__main__":
    main()
