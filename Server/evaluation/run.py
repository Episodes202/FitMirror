"""CLI: python -m evaluation.run --manifest manifest.json --predictions predictions.json --output report.json"""

import argparse, json
from pathlib import Path
from .metrics import evaluate, validate_dataset


def main():
    p = argparse.ArgumentParser(
        description="Recompute FitMirror evaluation from predefined human annotations and saved predictions"
    )
    p.add_argument("--manifest", required=True)
    p.add_argument("--predictions", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--split", choices=["development", "validation", "test"])
    p.add_argument("--source", choices=["real", "synthetic"])
    a = p.parse_args()
    clips = json.loads(Path(a.manifest).read_text())
    validate_dataset(clips)
    predictions = json.loads(Path(a.predictions).read_text())
    known = {c["id"] for c in clips}
    if any(v["id"] not in known for v in predictions):
        raise ValueError("prediction id outside original manifest")
    clips = [
        c
        for c in clips
        if (not a.split or c["split"] == a.split)
        and (not a.source or bool(c.get("synthetic")) == (a.source == "synthetic"))
    ]
    if not clips:
        raise ValueError("no clips in selected split/source")
    selected = {c["id"] for c in clips}
    predictions = [v for v in predictions if v["id"] in selected]
    result = evaluate(clips, predictions)
    Path(a.output).parent.mkdir(parents=True, exist_ok=True)
    Path(a.output).write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    print(
        json.dumps(
            {
                k: result[k]
                for k in (
                    "clips",
                    "count_exact_accuracy",
                    "macro_f1",
                    "scorable_frame_coverage",
                    "undefined_labels",
                )
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
