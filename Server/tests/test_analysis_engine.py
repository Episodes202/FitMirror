"""Synthetic engineering verification; not a claim of accuracy on human video."""

import copy
import math
import statistics

import pytest

from fitmirror.analysis.engine import (
    AnalysisEngine,
    angle,
    signed_hip_offset,
    sustained_residual,
    PARAMETER_BOUNDS,
)
from fitmirror.analysis.fixtures import generate_demo, pose_landmarks
from fitmirror.analysis.temporal import OneEuro, phase_dtw
from fitmirror.analysis.calibration import calibrate
from fitmirror.analysis.knowledge import KNOWLEDGE


def run(exercise="squat", view="side", scenario="standard", **kwargs):
    engine = AnalysisEngine(exercise, view, **kwargs)
    outputs = [engine.process_frame(f) for f in generate_demo(exercise, view, scenario)]
    return engine, engine.finish(), outputs


@pytest.mark.parametrize(
    "exercise,view", [("squat", "side"), ("squat", "front"), ("pushup", "side")]
)
@pytest.mark.parametrize(
    "scenario,complete,partial",
    [
        ("standard", 5, 0),
        ("half", 0, 2),
        ("mixed", 5, 2),
        ("bottom_jitter", 5, 0),
        ("pause", 5, 0),
        ("interruption", 4, 0),
    ],
)
def test_complete_partial_jitter_pause_and_recovery(exercise, view, scenario, complete, partial):
    _, report, _ = run(exercise, view, scenario)
    assert report["summary"]["reps"] == complete
    assert report["summary"]["partial_reps"] == partial
    if scenario == "interruption":
        assert report["summary"]["interrupted_cycles"] == 1
        assert any(
            s["reason"] == "tracking_interruption_reconfirm_start" for s in report["state_log"]
        )


@pytest.mark.parametrize(
    "exercise,view,labels",
    [
        ("squat", "side", {"squat_depth", "squat_trunk_lean"}),
        ("squat", "front", {"squat_knee_valgus"}),
        ("pushup", "side", {"pushup_depth", "pushup_hip_sag", "pushup_instability"}),
        ("plank", "side", {"plank_hips_high", "plank_hip_sag"}),
    ],
)
def test_all_eight_posture_labels_with_view_constraints(exercise, view, labels):
    _, report, _ = run(exercise, view, "errors", target_seconds=10)
    assert set(report["summary"]["posture_labels"]) == labels
    if exercise != "plank":
        assert report["summary"]["reps"] == 5, "count and quality are independent"
    for issue in report["feedback"]:
        assert issue["review_status"] == "provisional"
        assert all(
            k in issue for k in ("phase", "body_part", "advice", "retest_metric", "evidence")
        )


def test_plank_valid_time_and_task_are_separate():
    _, good, _ = run("plank", target_seconds=10)
    _, bad, outputs = run("plank", scenario="errors", target_seconds=10)
    assert 14.5 <= good["summary"]["hold_seconds"] <= 15.0
    assert good["summary"]["target_achieved"] is True
    assert 6 <= bad["summary"]["hold_seconds"] <= 7
    assert "plank_duration" not in bad["summary"]["posture_labels"]
    assert any(i["label"] == "plank_duration" and i["kind"] == "task" for i in bad["feedback"])
    for first, second in zip(outputs, outputs[1:]):
        if second["phase"] == "invalid_hold":
            assert second["hold_seconds"] == first["hold_seconds"]


def test_no_stale_results_or_time_during_missing_landmarks():
    _, report, outputs = run("plank", scenario="interruption")
    invalid = [o for o in outputs if not o["quality"]["valid"]]
    assert invalid and all(o["features"] == {} and o["feedback"] == [] for o in invalid)
    assert len({o["hold_seconds"] for o in invalid}) == 1
    assert report["summary"]["hold_seconds"] < 10


def test_pixel_aspect_correction_and_directed_offset():
    values = []
    for width, height in [(720, 900), (1280, 720), (720, 1280)]:
        engine = AnalysisEngine("squat")
        result = engine.process_frame(
            dict(
                timestamp=0,
                width=width,
                height=height,
                landmarks=pose_landmarks("squat", 94.0, width=width, height=height),
            )
        )
        values.append(result["features"]["knee_angle"])
    assert max(values) - min(values) < 0.001
    assert abs(values[0] - 94.0) < 0.001
    assert signed_hip_offset((0, 0), (5, -1), (10, 0)) == pytest.approx(0.1)
    assert signed_hip_offset((10, 0), (5, -1), (0, 0)) == pytest.approx(0.1)
    assert signed_hip_offset((0, 0), (5, 1), (10, 0)) == pytest.approx(-0.1)
    with pytest.raises(ValueError):
        angle((0, 0), (0, 0), (1, 2))


def test_quality_rejects_missing_nonfinite_clipped_and_bad_view():
    for mutation in (
        lambda p: p[:32],
        lambda p: [dict(q, x=float("nan")) if i == 11 else q for i, q in enumerate(p)],
        lambda p: [dict(q, x=1.1) if i in (11, 12) else q for i, q in enumerate(p)],
    ):
        f = generate_demo("squat")[0]
        f["landmarks"] = mutation(f["landmarks"])
        output = AnalysisEngine().process_frame(f)
        assert not output["quality"]["valid"] and output["features"] == {}
    f = generate_demo("squat", "front")[0]
    assert not AnalysisEngine("squat", "side").process_frame(f)["quality"]["valid"]


def test_one_euro_is_causal_and_deterministic():
    prefix = [math.sin(i / 5) + (0.1 if i % 2 else -0.1) for i in range(30)]

    def filtered(values):
        f = OneEuro()
        return [f(v, i / 30) for i, v in enumerate(values)]

    assert filtered(prefix) == filtered(prefix + [1000] * 10)[: len(prefix)]
    assert filtered(prefix) == filtered(prefix)


def test_dtw_preserves_amplitude_and_enforces_point_and_progress_bounds():
    observed = [{"time": i / 100, "angle": 130 - 20 * i / 299} for i in range(300)]
    reference = [{"time": i / 30, "angle": 100 - 20 * i / 59} for i in range(60)]
    output = phase_dtw(observed, reference, {"angle": 45})
    assert output["valid"] and output["observed_points"] <= 60
    assert output["distance"] > 0.5
    assert output["residuals"]["angle"]["mean_signed"] > 25
    for t, r in output["matched_times"]:
        assert abs(t / observed[-1]["time"] - r / reference[-1]["time"]) <= 0.205
    assert not phase_dtw([], reference, {"angle": 45})["valid"]
    assert not phase_dtw(observed[:2], reference, {"angle": 45}, band=0.0)["valid"]


@pytest.mark.parametrize(
    "method", ["B0", "B1", "B2", "ours", "no_smoothing", "no_dtw", "no_calibration", "no_features"]
)
def test_baselines_and_single_ablations_are_executable(method):
    _, report, _ = run(method=method)
    assert report["method"] == method
    assert report["summary"]["reps"] == 5
    has_alignment = any(c["dtw"] for c in report["cycles"])
    assert has_alignment == (method not in ("B0", "B1", "no_dtw"))


def test_absolute_errors_survive_without_dtw_and_calibration_cannot_relax_severe_boundaries():
    _, report, _ = run(
        "pushup",
        scenario="errors",
        method="no_dtw",
        parameters={"hip_sag": -1.0, "bottom_angle": 9999.0, "stability_tolerance": 100.0},
    )
    assert report["parameters"]["bottom_angle"] == PARAMETER_BOUNDS["bottom_angle"][1]
    assert "pushup_hip_sag" in report["summary"]["posture_labels"]
    assert not any(c["dtw"] for c in report["cycles"])


def test_side_stays_locked_when_visible_side_confidence_changes_mid_cycle():
    frames = generate_demo("squat")
    engine = AnalysisEngine()
    locked = None
    changed = False
    for frame in frames:
        if engine.current and not changed:
            locked = engine.side
            changed = True
        if changed and engine.current:
            for i, p in enumerate(frame["landmarks"]):
                p["visibility"] = 0.7 if (i % 2 == (1 if locked == "left" else 0)) else 0.99
        out = engine.process_frame(frame)
        if changed and engine.current:
            assert out["features"]["side"] == locked
        if changed and engine.reps:
            break
    assert changed and engine.reps == 1


def test_nonmonotonic_timestamp_never_counts_and_finish_is_idempotent():
    engine = AnalysisEngine()
    frame = generate_demo("squat")[0]
    engine.process_frame(frame)
    duplicate = engine.process_frame(frame)
    assert duplicate["status"] == "unassessable"
    assert engine.finish() == engine.finish()
    with pytest.raises(ValueError):
        engine.process_frame(frame)


def test_calibration_rejects_asserted_durations_and_synthetic_evidence():
    assert calibrate("squat", "side", [])["status"] == "fallback"
    assert (
        calibrate("squat", "side", [{"standing_seconds": 30, "hold_seconds": 15}])["status"]
        == "fallback"
    )
    _, report, _ = run(scenario="calibration_hold")
    report["calibration_stage"] = "hold"
    assert "合成" in calibrate("squat", "side", [report])["reason"]


def test_calibration_bounds_version_consistency_and_failure_paths():
    # Hand-authored server evidence here tests calibration plumbing, not real-user validation.
    data = {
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
    }
    sessions = [{"id": "unit-test", "calibration_data": data}]
    result = calibrate("squat", "side", sessions)
    assert result["status"] == "valid"
    for key, (low, high) in PARAMETER_BOUNDS.items():
        assert low <= result["parameters"][key] <= high
    assert result["version"] == calibrate("squat", "side", sessions)["version"]
    assert result["fixed_boundaries"]["hip_sag"] == -0.065
    invalid = copy.deepcopy(sessions)
    invalid[0]["calibration_data"]["posture_labels"] = ["squat_knee_valgus"]
    assert calibrate("squat", "side", invalid)["status"] == "fallback"
    invalid = copy.deepcopy(sessions)
    invalid[0]["calibration_data"]["cycle_min_angles"] = [50.0, 80.0, 130.0]
    assert calibrate("squat", "side", invalid)["status"] == "fallback"


def test_ten_posture_rules_and_separate_task_rule_are_explicitly_provisional():
    assert len([r for r in KNOWLEDGE if r["kind"] == "posture"]) == 10
    assert len([r for r in KNOWLEDGE if r["kind"] == "task"]) == 1
    assert all(r["review_status"] == "provisional" for r in KNOWLEDGE)


def test_missing_hands_do_not_prevent_squat_evaluation():
    frame = generate_demo("squat")[0]
    for idx in (13, 14, 15, 16):
        frame["landmarks"][idx] = {"x": 0.0, "y": 0.0, "z": 0.0, "visibility": 0.0}
    result = AnalysisEngine().process_frame(frame)
    assert result["quality"]["valid"]
    assert result["features"]["elbow_angle"] is None


def test_trajectory_branch_requires_contiguous_residual_duration():
    assert sustained_residual([{"time": i / 10, "x": 0.2} for i in range(8)], "x", 0.1)
    assert not sustained_residual(
        [{"time": i / 10, "x": 0.2 if i % 2 else 0} for i in range(8)], "x", 0.1
    )
    assert not sustained_residual([{"time": 0, "x": 0.2}, {"time": 10, "x": 0.2}], "x", 0.1)


@pytest.mark.parametrize("stride", [1, 2])
def test_confirmation_uses_seconds_under_frame_decimation(stride):
    engine = AnalysisEngine()
    for frame in generate_demo("squat")[::stride]:
        engine.process_frame(frame)
    assert engine.finish()["summary"]["reps"] == 5


@pytest.mark.parametrize(
    "exercise,view", [("squat", "side"), ("squat", "front"), ("pushup", "side")]
)
def test_starting_at_bottom_requires_new_start_pose(exercise, view):
    engine = AnalysisEngine(exercise, view)
    # Drop the initial standing and first descent; first visible action is a rise.
    for frame in generate_demo(exercise, view)[37:]:
        engine.process_frame(frame)
    report = engine.finish()
    assert report["summary"]["reps"] == 4
    assert report["summary"]["posture_labels"] == []


def test_persistent_realtime_feedback_has_fresh_evidence_and_deduplicated_history():
    engine = AnalysisEngine("plank", method="no_smoothing")
    active = []
    for i in range(50):
        frame = {
            "timestamp": i * 50,
            "width": 720,
            "height": 900,
            "landmarks": pose_landmarks("plank", hip_offset=0.08 + i * 0.0007),
        }
        result = engine.process_frame(frame)
        if i >= 7:
            assert result["active_labels"] == ["plank_hips_high"]
            assert len(result["feedback"]) == 1
            issue = result["feedback"][0]
            assert issue["active"] and issue["emission"] == "realtime"
            assert issue["evidence"]["time"] == pytest.approx(i * 0.05)
            assert issue["evidence"]["value"] == pytest.approx(
                result["features"]["hip_offset"], abs=0.00001
            )
            active.append(issue)
    assert len(active) > 40 and len(engine.feedback) == 1
    assert active[0]["evidence"]["value"] < active[-1]["evidence"]["value"]
    assert active[0]["evidence"]["time"] < active[-1]["evidence"]["time"]


def test_active_feedback_clears_on_good_or_invalid_frame_and_reconfirms():
    engine = AnalysisEngine("plank", method="no_smoothing")

    def frame(index, offset=0.1, invalid=False):
        landmarks = pose_landmarks("plank", hip_offset=offset)
        if invalid:
            for p in landmarks:
                p["visibility"] = 0.01
        return {"timestamp": index * 50, "width": 720, "height": 900, "landmarks": landmarks}

    for i in range(12):
        result = engine.process_frame(frame(i))
    assert result["active_labels"]
    good = engine.process_frame(frame(12, 0.0))
    assert not good["active_labels"] and not good["feedback"]
    assert not engine.process_frame(frame(13))["active_labels"]
    for i in range(14, 22):
        result = engine.process_frame(frame(i))
    assert result["active_labels"]
    invalid = engine.process_frame(frame(22, invalid=True))
    assert not invalid["active_labels"] and not invalid["feedback"]
    assert not engine.process_frame(frame(23))["active_labels"]
    for i in range(24, 32):
        result = engine.process_frame(frame(i))
    assert result["active_labels"]
    assert len(engine.feedback) == 1, (
        "recurring UI snapshots must not bypass event-log deduplication"
    )


def test_dynamic_feedback_stays_visible_and_cycle_feedback_is_separate():
    _, report, outputs = run("pushup", scenario="errors")
    sag = [o for o in outputs if "pushup_hip_sag" in o["active_labels"]]
    assert len(sag) > 50
    assert all(
        any(i["label"] == "pushup_hip_sag" and i["emission"] == "realtime" for i in o["feedback"])
        for o in sag
    )
    finished = [o for o in outputs if o.get("cycle")]
    assert len(finished) == 5
    assert all(
        any(
            i["label"] == "pushup_depth" and i["emission"] == "cycle_summary" for i in o["feedback"]
        )
        for o in finished
    )
    assert len(report["feedback"]) < sum(len(o["feedback"]) for o in outputs) / 5


@pytest.mark.parametrize(
    "exercise,view,scenario",
    [
        ("squat", "side", "errors"),
        ("squat", "front", "interruption"),
        ("pushup", "side", "errors"),
        ("plank", "side", "errors"),
    ],
)
def test_epoch_and_zero_based_timestamps_produce_identical_relative_evidence(
    exercise, view, scenario
):
    origin = 1791903600123
    zero, epoch = AnalysisEngine(exercise, view), AnalysisEngine(exercise, view)
    for frame in generate_demo(exercise, view, scenario):
        out_zero = zero.process_frame(frame)
        original_ms = origin + frame["timestamp"]
        out_epoch = epoch.process_frame(dict(frame, timestamp=original_ms))
        assert out_epoch["timestamp"] == original_ms
        for key in (
            "features",
            "feedback",
            "active_labels",
            "phase",
            "reps",
            "partial_reps",
            "hold_seconds",
        ):
            assert out_epoch[key] == out_zero[key]
    report_zero, report_epoch = zero.finish(), epoch.finish()
    for key in ("cycles", "state_log", "feedback", "metrics", "calibration_data"):
        assert report_zero[key] == report_epoch[key]
    assert report_epoch["time_basis"] == "seconds_since_first_frame"
    assert report_epoch["timestamp_origin_ms"] == origin
    assert report_zero["summary"]["duration_seconds"] == report_epoch["summary"]["duration_seconds"]
    assert all(
        0 <= item["evidence"]["time"] <= report_epoch["summary"]["duration_seconds"]
        for item in report_epoch["feedback"]
    )


@pytest.mark.parametrize("origin", [0, 1791903600123])
def test_raw_timestamp_order_and_gaps_remain_strict_with_relative_clock(origin):
    engine = AnalysisEngine("plank", method="no_smoothing")
    base = {"width": 720, "height": 900, "landmarks": pose_landmarks("plank")}
    for offset in (0, 50, 100, 150, 200, 250, 300, 350, 400):
        result = engine.process_frame(dict(base, timestamp=origin + offset))
    hold_before = result["hold_seconds"]
    for offset in (400, 399, -50):
        result = engine.process_frame(dict(base, timestamp=origin + offset))
        assert result["status"] == "unassessable"
        assert result["hold_seconds"] == hold_before
        assert engine.last_timestamp_ms == origin + 400
        assert engine.timestamp_origin_ms == origin
    result = engine.process_frame(dict(base, timestamp=origin + 3000))
    assert result["features"]["time"] == 3.0
    assert result["hold_seconds"] == hold_before
    assert any(
        s["reason"] == "frame_gap_reconfirm_start" and s["time"] == 3.0 for s in engine.state_log
    )


@pytest.mark.parametrize(
    "exercise,view", [("squat", "side"), ("squat", "front"), ("pushup", "side")]
)
def test_b0_threshold_events_have_nonzero_evaluable_intervals(exercise, view):
    from evaluation.predict import prediction_units

    engine, report, outputs = run(exercise, view, method="B0")
    assert report["summary"]["reps"] == 5
    assert report["summary"]["posture_labels"] == []
    assert len(report["cycles"]) == 5
    for cycle in report["cycles"]:
        assert cycle["start_time"] < cycle["count_event_time"] < cycle["end_time"]
        assert cycle["duration_seconds"] > 1.0
        assert cycle["reason"] == "B0_threshold_event_reset"
    assert any(o["reps"] == 1 and not o.get("cycle") for o in outputs), (
        "B0 still counts at crossing, before returning to top"
    )
    units = prediction_units(engine, report, outputs, 0.0)
    assert len(units) == 5, "the shared prediction exporter must retain B0 evaluation units"
    for index, unit in enumerate(units):
        reference_start = 1.0 + index * 2.75
        reference_end = reference_start + 2.15
        intersection = max(
            0.0, min(unit["end"], reference_end) - max(unit["start"], reference_start)
        )
        union = max(unit["end"], reference_end) - min(unit["start"], reference_start)
        assert intersection / union >= 0.5, (
            "B0 event context must match the same full-motion reference at IoU .5"
        )
