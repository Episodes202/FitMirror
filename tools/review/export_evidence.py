"""Export comparable, timing-free benchmark results and UI demo manifests."""

import csv
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "Server"))
from evaluation.benchmark import run_benchmark


def main():
    out = ROOT / "docs" / "evidence"
    out.mkdir(parents=True, exist_ok=True)
    result = run_benchmark()
    rows = []
    for c in result["cases"]:
        for m, prediction in c["predictions"].items():
            s = prediction["summary"]
            rows.append(
                dict(
                    scenario=c["id"],
                    method=m,
                    synthetic=True,
                    expected_reps=c["expected"]["reps"] if c["exercise"] != "plank" else "",
                    reps=s["reps"] if c["exercise"] != "plank" else "",
                    partial_reps=s["partial_reps"],
                    hold_seconds=s["hold_seconds"],
                    frames=s["frames"],
                    valid_frames=s["valid_frames"],
                    feedback=",".join(sorted(set(f["label"] for f in prediction["feedback"]))),
                )
            )
    with (out / "synthetic.csv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    report = {
        m: {k: v for k, v in r.items() if not k.startswith("mean_algorithm")}
        for m, r in result["summary"].items()
    }
    report["method"] = result["method_version"]
    report["rules"] = result["rule_version"]
    report["scope"] = "synthetic_landmarks_only"
    (out / "summary.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    demo = subprocess.check_output(["node", str(ROOT / "demos" / "export.cjs")])
    (out / "demos.json").write_bytes(demo.replace(b"\r\n", b"\n"))
    print(len(rows), "synthetic scenario-method pairs")
    for row in rows:
        if row["reps"] != row["expected_reps"]:
            print(row)


if __name__ == "__main__":
    main()
