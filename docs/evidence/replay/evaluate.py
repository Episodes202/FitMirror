"""Evaluate all CFRep squats. Scoring is separate from inference."""

import csv
import hashlib
import importlib.metadata
import json
import platform
import statistics
import subprocess
from collections import Counter
from pathlib import Path

import cv2
import os
from extract import INPUT, OUT, REPO, ROOT
from evaluation.metrics import interval_iou, match_units  # noqa: E402

PUBLIC = ROOT / "analysis-output"
PUBLIC.mkdir(exist_ok=True)


def write_csv(file, records):
    with (PUBLIC / file).open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(records[0]))
        writer.writeheader()
        writer.writerows(records)


def evaluate():
    clips = {}
    jobs = []
    counter = Counter()
    paths = sorted(INPUT.glob("squat_*.mp4"))
    assert len(paths) == 22
    for path in paths:
        view = path.stem.split("_")[1]
        key = hashlib.sha256(path.read_bytes()).hexdigest()[:12]
        counter[view] += 1
        code = view[0].upper() + format(counter[view], "02d")
        clips[key] = (code, view, path)
        jobs.append({"key": key, "view": view if view != "diag" else "side"})
    assert len(clips) == 22 and counter == {"side": 8, "front": 7, "diag": 7}
    preds = json.loads(
        subprocess.check_output(["node", str(ROOT / "replay.cjs")], input=json.dumps(jobs).encode())
    )
    assert len(preds) == 132
    (OUT / "predictions.json").write_text(json.dumps(preds), encoding="utf8")
    # First access to reference values for scoring follows the complete replay.
    with (INPUT / "video_config.csv").open(encoding="utf-8-sig") as f:
        labels = {r["video_path"]: r for r in csv.DictReader(f) if r["exercise_type"] == "squat"}
    assert set(labels) == {p.name for p in paths}
    records = []
    detailed = []
    errors = Counter()
    discrepancies = {}
    irregular_edges = {}
    for row in preds:
        code, view, path = clips[row["key"]]
        ref = labels[path.name]
        annot = json.loads(
            next(INPUT.glob(path.stem + "_ViTPose*.json")).read_text(encoding="utf8")
        )
        y = ref["binary_label"]
        valid = y.count("1")
        ann = annot["annotations"]
        assert (
            y
            == annot["binary_label"]
            == "".join({"rep": "1", "no-rep": "0"}[a["label"]] for a in ann)
        )
        assert valid == int(ref["expected_reps"])
        summary_count = annot["metadata"]["ground_truth_rep_count"]
        if valid != summary_count:
            discrepancies[code] = {"rep_labels": valid, "metadata": summary_count}
        n = row["summary"]["frames"]
        assert n == annot["metadata"]["total_frames"] == len(annot["frames"])
        assert all(0 <= a["start"] <= a["end"] < n for a in ann)
        gaps = [b["start"] - a["end"] - 1 for a, b in zip(ann, ann[1:])]
        if any(gaps):
            irregular_edges[code] = [g for g in gaps if g]
        assert all(a["start"] < b["start"] for a, b in zip(ann, ann[1:]))
        fps = row["fps"]
        s = row["summary"]
        assert not s["synthetic"]
        truth = [{"start": a["start"] / fps, "end": (a["end"] + 1) / fps} for a in ann]
        cycles = row["cycles"]
        pairs, miss, extra = match_units(truth, cycles, 0.50)
        loose, _, _ = match_units(truth, cycles, 0.30)
        full = int(s["reps"])
        partial = int(s["partial_reps"])
        total = full + partial
        if row["method"] != "B0":
            assert total == len(cycles) and full == sum(t["complete"] for t in cycles)
        matrix = Counter((int(y[i]), int(cycles[j]["complete"])) for i, j in pairs)
        validframes = s["valid_frames"]
        emitted = validframes > 0
        assert validframes + sum(row["invalid"].values()) == n
        assert len(cycles) == len(pairs) + len(extra) and len(y) == len(pairs) + len(miss)
        if row["method"] == "ours":
            for msg, n_bad in row["invalid"].items():
                errors["关节可见度不足" if "%" in msg else msg] += n_bad
            for i, a in enumerate(ann):
                m = dict(pairs).get(i)
                win = row["trace"][a["start"] : a["end"] + 1]
                angles = [t[1] for t in win if t[1] != None]
                detailed.append(
                    dict(
                        clip=code,
                        attempt=i + 1,
                        judge="pass" if y[i] == "1" else "no-rep",
                        aligned="unmatched"
                        if m is None
                        else ("complete" if cycles[m]["complete"] else "partial"),
                        iou=round(interval_iou(truth[i], cycles[m]), 4) if m is not None else "",
                        valid_pct=round(100 * sum(bool(t[0]) for t in win) / len(win), 2),
                        min_angle=round(min(angles), 2) if angles else "",
                        max_angle=round(max(angles), 2) if angles else "",
                        alerts="|".join(cycles[m]["labels"]) if m is not None else "",
                    )
                )
        records.append(
            dict(
                clip=code,
                view=view,
                engine_view=row["view"],
                method=row["method"],
                frames=n,
                fps=fps,
                usable_frames=validframes,
                has_output=int(emitted),
                reference_attempts=len(y),
                reference_pass=valid,
                full=full,
                partial=partial,
                attempts=total,
                attempt_delta=total - len(y) if emitted else "",
                pass_delta=full - valid if emitted else "",
                n_intervals=len(cycles),
                matches50=len(pairs),
                unmatched=len(miss),
                surplus=len(extra),
                matches30=len(loose),
                pass_full=matrix[1, 1],
                pass_partial=matrix[1, 0],
                invalid_full=matrix[0, 1],
                invalid_partial=matrix[0, 0],
                interruptions=s["interrupted_cycles"],
            )
        )
    fixed = [r for r in records if r["method"] in ("B0", "B1", "ours")]
    write_csv("clips.csv", fixed)
    write_csv("sensitivity.csv", [r for r in records if r not in fixed])
    write_csv("alignment.csv", detailed)
    assert len(detailed) == 270
    audit = {
        "fitmirror_commit": subprocess.check_output(
            ["git", "-C", str(REPO), "rev-parse", "HEAD"], text=True
        ).strip(),
        "source_commit": json.loads((ROOT / "cf.json").read_text(encoding="utf8"))["sha"],
        "n_input_videos": len(clips),
        "n_total_frames": sum(r["frames"] for r in records if r["method"] == "ours"),
        "model_sha256": hashlib.sha256(
            Path(os.environ["FITMIRROR_MODEL_PATH"]).read_bytes()
        ).hexdigest(),
        "mediapipe": importlib.metadata.version("mediapipe"),
        "opencv": cv2.__version__,
        "python": platform.python_version(),
        "node": subprocess.check_output(["node", "--version"], text=True).strip(),
        "js_method": preds[0]["js_version"],
        "js_rules": preds[0]["rules"],
        "metadata_conflicts": discrepancies,
        "gaps_frames": irregular_edges,
        "invalid_frame_reasons": dict(errors),
    }
    (PUBLIC / "audit.json").write_text(
        json.dumps(audit, ensure_ascii=False, indent=2), encoding="utf8"
    )
    print(json.dumps(audit, ensure_ascii=False, indent=2))
    for view in ["main", "side", "front", "diag"]:
        for m in ["B0", "B1", "ours"]:
            group = [
                r
                for r in records
                if (r["view"] == view or (view == "main" and r["view"] != "diag"))
                and r["method"] == m
            ]
            valid = [r for r in group if r["has_output"]]
            print(
                view,
                m,
                len(group),
                len(valid),
                [
                    (
                        col,
                        sum(r[col] == 0 for r in valid),
                        round(statistics.mean(abs(r[col]) for r in valid), 3),
                    )
                    for col in ("attempt_delta", "pass_delta")
                ],
                [
                    sum(r[col] for r in group)
                    for col in (
                        "usable_frames",
                        "reference_attempts",
                        "reference_pass",
                        "full",
                        "partial",
                        "n_intervals",
                        "matches50",
                        "matches30",
                        "pass_full",
                        "pass_partial",
                        "invalid_full",
                        "invalid_partial",
                    )
                ],
            )


if __name__ == "__main__":
    evaluate()
