"""Metrics defined by the FitMirror proposal; undefined quantities remain null.

Units are human cycles for dynamic exercises and fixed 1 s windows for plank.
All units use seconds relative to the clip start and list actual observed labels.
"""

from collections import Counter, defaultdict
from math import isfinite
from statistics import mean
import numpy as np
from scipy.optimize import linear_sum_assignment
from scipy.stats import wilcoxon, rankdata

LABELS = {
    "squat_depth": ("squat", "side"),
    "squat_knee_valgus": ("squat", "front"),
    "squat_trunk_lean": ("squat", "side"),
    "pushup_depth": ("pushup", "side"),
    "pushup_hip_sag": ("pushup", "side"),
    "pushup_instability": ("pushup", "side"),
    "plank_hips_high": ("plank", "side"),
    "plank_hip_sag": ("plank", "side"),
}


def safe_div(a, b):
    return a / b if b else None


def interval_iou(a, b):
    intersection = max(0.0, min(a["end"], b["end"]) - max(a["start"], b["start"]))
    union = max(a["end"], b["end"]) - min(a["start"], b["start"])
    return intersection / union if union > 0 else 0.0


def match_units(truth, prediction, threshold=0.5):
    """Maximum cardinality then maximum IoU bipartite matching, never many-to-one."""
    if not truth or not prediction:
        return [], list(range(len(truth))), list(range(len(prediction)))
    ious = np.array([[interval_iou(a, b) for b in prediction] for a in truth])
    scores = np.where(ious >= threshold, len(truth) + len(prediction) + ious, 0.0)
    rows, cols = linear_sum_assignment(-scores)
    pairs = [(int(i), int(j)) for i, j in zip(rows, cols) if ious[i, j] >= threshold]
    return (
        pairs,
        [i for i in range(len(truth)) if i not in {p[0] for p in pairs}],
        [j for j in range(len(prediction)) if j not in {p[1] for p in pairs}],
    )


def validate_dataset(clips):
    seen = set()
    split_by_person = {}
    issues = []
    for clip in clips:
        cid = clip["id"]
        if cid in seen:
            raise ValueError(f"duplicate clip id: {cid}")
        seen.add(cid)
        if clip.get("synthetic"):
            issues.append(f"{cid}: synthetic, not human validation")
        participant = clip["participant_id"]
        split = clip["split"]
        if split not in ("development", "validation", "test"):
            raise ValueError(f"invalid split: {split}")
        if participant in split_by_person and split_by_person[participant] != split:
            raise ValueError(f"participant leakage across splits: {participant}")
        split_by_person[participant] = split
        if (clip["exercise"], clip["view"]) not in set(LABELS.values()):
            raise ValueError(f"invalid exercise/view: {cid}")
        for unit in clip.get("units", []):
            if (
                not all(isfinite(float(unit[k])) for k in ("start", "end"))
                or unit["end"] <= unit["start"]
            ):
                raise ValueError(f"invalid unit interval: {cid}")
            for label in unit.get("labels", []):
                if label not in LABELS:
                    raise ValueError(f"unknown posture label: {label}")
                if LABELS[label] != (clip["exercise"], clip["view"]):
                    raise ValueError(f"label not observable from this view: {cid}/{label}")
        if clip["exercise"] == "plank" and clip.get("duration_seconds", 0) < 1:
            issues.append(f"{cid}: shorter than 1 s, unassessable plank window")
    return {
        "participants": len(split_by_person),
        "participants_by_split": dict(Counter(split_by_person.values())),
        "issues": issues,
    }


def evaluate(clips, predictions):
    validation = validate_dataset(clips)
    if len({c["split"] for c in clips}) > 1:
        raise ValueError("evaluate one split at a time; do not pool development/validation/test")
    if len({bool(c.get("synthetic")) for c in clips}) > 1:
        raise ValueError("evaluate synthetic and real samples separately")
    if len({p["id"] for p in predictions}) != len(predictions):
        raise ValueError("duplicate prediction id")
    byid = {p["id"]: p for p in predictions}
    unexpected = set(byid) - {c["id"] for c in clips}
    if unexpected:
        raise ValueError("predictions outside predefined manifest: " + ",".join(sorted(unexpected)))
    counts = {label: Counter() for label in LABELS}
    people = defaultdict(lambda: defaultdict(Counter))
    exact = []
    count_errors = []
    hold_errors = []
    phase_errors = []
    missing_clips = []
    matched_units = 0
    total_units = 0
    records = []
    total_frames = 0
    scored_frames = 0
    unknown_frame_counts = []
    for clip in clips:
        pred = byid.get(clip["id"])
        valid = pred is not None and pred.get("has_output", True)
        if pred is not None and bool(pred.get("synthetic")) != bool(clip.get("synthetic")):
            raise ValueError("prediction source does not match manifest: " + clip["id"])
        if not valid:
            missing_clips.append(clip["id"])
        quality = pred.get("quality", {}) if pred else {}
        expected_frames = clip.get("frame_count", quality.get("frames"))
        if expected_frames is None:
            unknown_frame_counts.append(clip["id"])
        else:
            valid_frames = quality.get("valid_frames", 0) if valid else 0
            if not 0 <= valid_frames <= expected_frames:
                raise ValueError("invalid frame quality counts")
            total_frames += expected_frames
            scored_frames += valid_frames
        if clip["exercise"] != "plank":
            observed = pred.get("reps") if valid else None
            exact.append(observed is not None and observed == clip["reps"])
            # A no-output clip cannot be silently assigned a numeric MAE observation.
            if observed is not None:
                count_errors.append(abs(observed - clip["reps"]))
        elif valid and pred.get("hold_seconds") is not None:
            hold_errors.append(abs(pred["hold_seconds"] - clip["hold_seconds"]))
        truth = clip.get("units", [])
        out = [u for u in pred.get("units", []) if u.get("assessable", True)] if valid else []
        pairs, missed, extra = match_units(truth, out)
        total_units += len(truth)
        matched_units += len(pairs)
        labels = [
            label for label, scope in LABELS.items() if scope == (clip["exercise"], clip["view"])
        ]
        for label in labels:
            local = Counter()
            for i, j in pairs:
                actual = label in truth[i].get("labels", [])
                detected = label in out[j].get("labels", [])
                local[
                    "tp" if actual and detected else "fn" if actual else "fp" if detected else "tn"
                ] += 1
                if not actual and detected:
                    local["matched_negative_fp"] += 1
            for i in missed:
                if label in truth[i].get("labels", []):
                    local["fn"] += 1
                else:
                    local["unassessed_negative"] += 1
            for j in extra:
                if label in out[j].get("labels", []):
                    local["fp"] += 1
                    local["unmatched_prediction_fp"] += 1
            counts[label].update(local)
            people[clip["participant_id"]][label].update(local)
        for i, j in pairs:
            for phase, point in truth[i].get("phase_boundaries", {}).items():
                if phase in out[j].get("phase_boundaries", {}):
                    phase_errors.append(abs(point - out[j]["phase_boundaries"][phase]))
        records.append(
            {
                "id": clip["id"],
                "participant_id": clip["participant_id"],
                "matched_units": len(pairs),
                "missed_units": len(missed),
                "extra_units": len(extra),
                "has_output": valid,
            }
        )

    def metrics(c):
        tp, fp, fn, tn = (c.get(k, 0) for k in ("tp", "fp", "fn", "tn"))
        return dict(
            c,
            precision=safe_div(tp, tp + fp),
            recall=safe_div(tp, tp + fn),
            f1=safe_div(2 * tp, 2 * tp + fp + fn),
            false_positive_rate=safe_div(
                c.get("matched_negative_fp", 0), c.get("matched_negative_fp", 0) + tn
            ),
        )

    label_metrics = {label: metrics(c) for label, c in counts.items()}
    f1s = [v["f1"] for v in label_metrics.values()]
    result = {
        "manifest": validation,
        "clips": len(clips),
        "count_exact_accuracy": mean(exact) if exact else None,
        "count_mae_scored_clips": mean(count_errors) if count_errors else None,
        "count_mae_denominator": len(count_errors),
        "hold_seconds_mae": mean(hold_errors) if hold_errors else None,
        "hold_mae_denominator": len(hold_errors),
        "phase_boundary_mae_seconds": mean(phase_errors) if phase_errors else None,
        "unit_match_rate": safe_div(matched_units, total_units),
        "scorable_frame_coverage": safe_div(scored_frames, total_frames)
        if not unknown_frame_counts
        else None,
        "coverage_unknown_clips": unknown_frame_counts,
        "output_clip_completion_rate": safe_div(len(clips) - len(missing_clips), len(clips)),
        "evaluation_split": clips[0]["split"] if clips else None,
        "synthetic": bool(clips[0].get("synthetic")) if clips else None,
        "unscored_clips": missing_clips,
        "labels": label_metrics,
        "macro_f1": mean(f1s) if all(v is not None for v in f1s) else None,
        "macro_f1_scope": list(LABELS),
        "undefined_labels": [k for k, v in label_metrics.items() if v["f1"] is None],
        "per_participant": {
            person: {k: metrics(v) for k, v in data.items()} for person, data in people.items()
        },
        "records": records,
        "interpretation": "Synthetic and real samples must be reported separately. Undefined labels are not silently excluded from the eight-label macro average.",
    }
    return result


def agreement(a, b):
    if len(a) != len(b) or not a:
        raise ValueError("two nonempty aligned annotations required")
    observed = sum(x == y for x, y in zip(a, b)) / len(a)
    ca, cb = Counter(a), Counter(b)
    expected = sum(ca[x] * cb[x] for x in set(a) | set(b)) / len(a) ** 2
    return {
        "n": len(a),
        "agreement": observed,
        "cohen_kappa": (observed - expected) / (1 - expected) if expected < 1 else None,
        "rater_a_frequency": dict(ca),
        "rater_b_frequency": dict(cb),
        "disagreements": [i for i, (x, y) in enumerate(zip(a, b)) if x != y],
    }


def paired_changes(rows):
    """Rows contain one predefined metric per participant, never frame-level pseudo-replication."""
    if len({r["participant_id"] for r in rows}) != len(rows):
        raise ValueError("aggregate each participant before paired testing")
    delta = np.array([r["after"] - r["before"] for r in rows], dtype=float)
    if not len(delta) or not np.isfinite(delta).all():
        raise ValueError("finite nonempty paired data required")
    nonzero = delta[delta != 0]
    ranks = rankdata(abs(nonzero))
    effect = (
        float((sum(ranks[nonzero > 0]) - sum(ranks[nonzero < 0])) / sum(ranks))
        if len(nonzero)
        else 0.0
    )
    test = (
        wilcoxon(delta, zero_method="wilcox", alternative="two-sided", method="auto")
        if len(nonzero)
        else None
    )
    return {
        "n": len(rows),
        "rows": rows,
        "deltas": delta.tolist(),
        "mean_change": float(np.mean(delta)),
        "median_change": float(np.median(delta)),
        "zero_differences": int(sum(delta == 0)),
        "absolute_rank_ties": len(nonzero) - len(set(abs(nonzero))),
        "wilcoxon_statistic": float(test.statistic) if test else None,
        "wilcoxon_p": float(test.pvalue) if test else None,
        "rank_biserial_effect": effect,
        "method": "scipy.stats.wilcoxon, zero_method=wilcox, alternative=two-sided, method=auto",
        "limitation": "Exploratory paired association; training practice effects and lack of a control group limit causal interpretation.",
    }
