"""Replay the same extracted landmarks across methods, saving reproducible predictions.

Manifest paths are relative to the manifest. A clip supplies frames_path (.json or
.jsonl), or video_path to a consented local video. Human labels never enter engines.
"""

import argparse, json, math, platform, time
from pathlib import Path
from fitmirror.analysis.engine import AnalysisEngine, METHOD_VERSION
from .metrics import validate_dataset


def read_frames(clip, base):
    if clip.get("frames_path"):
        path = (base / clip["frames_path"]).resolve()
        if path.suffix == ".jsonl":
            for line in path.open():
                if line.strip():
                    yield json.loads(line)
        else:
            value = json.loads(path.read_text())
            yield from value.get("frames", []) if isinstance(value, dict) else value
        return
    if not clip.get("video_path"):
        raise ValueError("clip needs frames_path or video_path: " + clip["id"])
    import cv2
    from fitmirror.pose import PoseEstimator

    cap = cv2.VideoCapture(str((base / clip["video_path"]).resolve()))
    pose = None
    try:
        if not cap.isOpened():
            raise ValueError("cannot open video: " + clip["id"])
        fps = cap.get(cv2.CAP_PROP_FPS)
        if not 1 <= fps <= 240:
            raise ValueError("invalid video fps")
        pose = PoseEstimator()
        index = 0
        while True:
            ok, image = cap.read()
            if not ok:
                break
            timestamp = index / fps * 1000
            if timestamp > 1200000:
                raise ValueError("maximum 20 minute clip exceeded")
            if max(image.shape[:2]) > 960:
                scale = 960 / max(image.shape[:2])
                image = cv2.resize(
                    image, (round(image.shape[1] * scale), round(image.shape[0] * scale))
                )
            yield {
                "frame_id": index,
                "timestamp": timestamp,
                "width": image.shape[1],
                "height": image.shape[0],
                "landmarks": pose.estimate(image, timestamp),
                "synthetic": False,
            }
            index += 1
    finally:
        cap.release()
        if pose:
            pose.close()


def prediction_units(engine, report, frames, origin):
    if engine.exercise != "plank":
        return [
            {
                "start": c["start_time"],
                "end": c["end_time"],
                "labels": c["labels"],
                "assessable": True,
                "complete": c["complete"],
                "phase_boundaries": {
                    p["to"]: p["time"]
                    for p in report["state_log"]
                    if c["start_time"] <= p["time"] <= c["end_time"]
                },
            }
            for c in report["cycles"]
            if c["end_time"] > c["start_time"]
        ]
    duration = report["summary"]["duration_seconds"]
    if duration < 1:
        return []
    n = math.floor(duration)
    units = []
    for i in range(n):
        end = duration if i == n - 1 else i + 1
        chunk = [
            f
            for f in frames
            if i <= f["timestamp"] / 1000 - origin < end
            or (i == n - 1 and f["timestamp"] / 1000 - origin == end)
        ]
        valid = [f for f in chunk if f["quality"]["valid"]]
        units.append(
            {
                "start": i,
                "end": end,
                "labels": sorted({label for f in valid for label in f.get("active_labels", [])}),
                "assessable": bool(chunk) and len(valid) / len(chunk) >= 0.9,
                "coverage": len(valid) / len(chunk) if chunk else 0,
            }
        )
    return units


def run(manifest, output, methods):
    clips = json.loads(manifest.read_text())
    validate_dataset(clips)
    output.mkdir(parents=True, exist_ok=True)
    all_predictions = {m: [] for m in methods}
    for index, clip in enumerate(clips):
        params = None
        if clip.get("calibration_path"):
            calibration = json.loads((manifest.parent / clip["calibration_path"]).read_text())
            if (
                calibration.get("status") != "valid"
                or calibration.get("method_version") != METHOD_VERSION
            ):
                raise ValueError("invalid or stale calibration")
            if calibration.get("participant_id") != clip["participant_id"]:
                raise ValueError(
                    "calibration must be explicitly bound to the same anonymous participant_id"
                )
            if (calibration["exercise"], calibration["view"]) != (clip["exercise"], clip["view"]):
                raise ValueError("calibration scope mismatch")
            params = {**calibration["parameters"], "version": calibration["version"]}
        engines = {
            m: AnalysisEngine(
                clip["exercise"],
                clip["view"],
                target_seconds=clip.get("target_seconds", 30),
                parameters=params,
                method=m,
            )
            for m in methods
        }
        traces = {m: [] for m in methods}
        origin = None
        last = -1
        started = time.perf_counter()
        # Index-derived filename prevents manifest identifiers escaping the output folder.
        with (output / f"clip-{index:04d}-landmarks.jsonl").open("w") as log:
            for frame in read_frames(clip, manifest.parent):
                if frame["timestamp"] <= last:
                    raise ValueError("timestamps must increase")
                if origin is None:
                    origin = frame["timestamp"] / 1000
                last = frame["timestamp"]
                if frame.get("synthetic") and not clip.get("synthetic"):
                    raise ValueError("synthetic frame cannot be relabeled as real by manifest")
                frame["synthetic"] = bool(clip.get("synthetic"))
                log.write(json.dumps(frame, ensure_ascii=False, allow_nan=False) + "\n")
                for method, engine in engines.items():
                    result = engine.process_frame(frame)
                    traces[method].append(
                        {
                            key: result.get(key)
                            for key in (
                                "frame_id",
                                "timestamp",
                                "phase",
                                "quality",
                                "active_labels",
                            )
                        }
                    )
        for method, engine in engines.items():
            report = engine.finish()
            s = report["summary"]
            units = prediction_units(engine, report, traces[method], origin or 0)
            prediction = {
                "id": clip["id"],
                "has_output": s["valid_frames"] > 0,
                "reps": s["reps"],
                "hold_seconds": s["hold_seconds"],
                "units": units,
                "quality": {"frames": s["frames"], "valid_frames": s["valid_frames"]},
                "method": method,
                "method_version": METHOD_VERSION,
                "calibration_version": report["calibration_version"],
                "synthetic": bool(clip.get("synthetic")),
            }
            all_predictions[method].append(prediction)
            (output / f"clip-{index:04d}-{method}-report.json").write_text(
                json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)
            )
        print(
            f"{clip['id']}: {len(traces[methods[0]])} frames, {time.perf_counter() - started:.2f}s"
        )
    for method, values in all_predictions.items():
        (output / f"{method}-predictions.json").write_text(
            json.dumps(values, ensure_ascii=False, indent=2, allow_nan=False)
        )
    (output / "run.json").write_text(
        json.dumps(
            {
                "method_version": METHOD_VERSION,
                "methods": methods,
                "manifest": str(manifest.resolve()),
                "platform": platform.platform(),
                "landmark_extraction": "once per clip, shared across methods",
                "plank_window_minimum_valid_frame_fraction": 0.9,
                "privacy": "Local derived landmarks only; original videos remain at their provided paths. Delete this output folder when withdrawing a participant.",
            },
            ensure_ascii=False,
            indent=2,
        )
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--methods",
        nargs="+",
        default=[
            "B0",
            "B1",
            "B2",
            "ours",
            "no_smoothing",
            "no_dtw",
            "no_calibration",
            "no_features",
        ],
    )
    args = parser.parse_args()
    run(args.manifest, args.output, args.methods)


if __name__ == "__main__":
    main()
