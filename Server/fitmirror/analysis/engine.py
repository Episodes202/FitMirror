"""Camera-landmark analysis with observable quality gates and timestamp-based states.

All normative boundaries and synthetic references are provisional engineering
configuration. They are intentionally fixed and versioned, not learned from users.
"""

from collections import deque
import math
import statistics
import time

from .knowledge import feedback as make_feedback
from .temporal import OneEuro, phase_dtw, reference_template

METHOD_VERSION = "fitmirror-1.0.0-provisional"
DEFAULTS = {
    "ready_angle": 162.0,
    "descent_angle": 153.0,
    "bottom_angle": 128.0,
    "confirmation_seconds": 0.16,
    "stability_tolerance": 0.018,
}
PARAMETER_BOUNDS = {
    "ready_angle": (158.0, 170.0),
    "descent_angle": (148.0, 158.0),
    "bottom_angle": (120.0, 135.0),
    "stability_tolerance": (0.012, 0.026),
}
# Push-up tops often stop short of full 2D lockout: on MM-Fit (side camera,
# 43 fully framed sets) the median per-rep top elbow angle was 163 deg and the
# 25th percentile 158 deg, so a 162 deg return gate counted 157/428 reps;
# 150/145 counted 331/428 (see docs/verification/threshold-calibration.md).
EXERCISE_DEFAULTS = {
    "pushup": {"ready_angle": 150.0, "descent_angle": 145.0, "bottom_angle": 135.0}
}
EXERCISE_BOUNDS = {"pushup": {"ready_angle": (146.0, 162.0), "descent_angle": (140.0, 150.0)}}
# Feedback boundaries re-derived from EC3D (4 subjects, leave-one-subject-out).
SQUAT_DEPTH_ANGLE, SQUAT_DEPTH_HIP_HEIGHT, KNEE_INWARD = 90.0, 0.30, 0.27
# EC3D leave-one-subject-out (tools/threshold-calibration/calibrate_new_rules.py):
# trunk-shin < -15 deg caught 60/66 "front bended" squats with 4/121 correct
# flagged; stance ratio > 2.3 caught 18/23 "feet too wide" with 0/41 correct.
TRUNK_SHIN, STANCE_WIDE = -15.0, 2.3


def defaults_for(exercise):
    return {**DEFAULTS, **EXERCISE_DEFAULTS.get(exercise, {})}


def bounds_for(exercise):
    return {**PARAMETER_BOUNDS, **EXERCISE_BOUNDS.get(exercise, {})}


PHASE_NAMES = {
    "prepare": "确认起始姿态",
    "ready": "准备",
    "descent": "下降",
    "bottom": "底部确认",
    "ascent": "上升",
    "recovery": "恢复起始姿态",
    "hold": "有效保持",
    "invalid_hold": "调整姿态",
    "unassessable": "无法评价",
}
METHODS = {
    "B0",
    "B1",
    "B2",
    "ours",
    "no_smoothing",
    "no_dtw",
    "no_calibration",
    "no_features",
    "ours_no_smoothing",
    "ours_no_dtw",
    "ours_no_calibration",
    "ours_no_features",
}


def angle(a, b, c):
    u, v = (a[0] - b[0], a[1] - b[1]), (c[0] - b[0], c[1] - b[1])
    norm = math.hypot(*u) * math.hypot(*v)
    if norm < 1e-8:
        raise ValueError("degenerate_joint")
    return math.degrees(math.acos(max(-1.0, min(1.0, (u[0] * v[0] + u[1] * v[1]) / norm))))


def signed_hip_offset(shoulder, hip, ankle):
    dx, dy = ankle[0] - shoulder[0], ankle[1] - shoulder[1]
    length = math.hypot(dx, dy)
    if length < 1e-8:
        raise ValueError("degenerate_body")
    nx, ny = -dy / length, dx / length
    if ny > 0:
        nx, ny = -nx, -ny
    return ((hip[0] - shoulder[0]) * nx + (hip[1] - shoulder[1]) * ny) / length


def detrended_rms(points):
    if len(points) < 5 or points[-1][0] - points[0][0] < 0.3:
        return 0.0
    ts = [p[0] - points[0][0] for p in points]
    values = [p[1] for p in points]
    tm, vm = statistics.mean(ts), statistics.mean(values)
    denom = sum((t - tm) ** 2 for t in ts)
    slope = sum((t - tm) * (v - vm) for t, v in zip(ts, values)) / max(denom, 1e-8)
    return math.sqrt(
        sum((v - vm - slope * (t - tm)) ** 2 for t, v in zip(ts, values)) / len(values)
    )


def sustained_residual(trace, key, threshold, seconds=0.30):
    start = previous = None
    for point in trace:
        value = point.get(key)
        condition = value is not None and (
            value > threshold if threshold >= 0 else value < threshold
        )
        if not condition:
            start = None
        else:
            if start is None or (previous is not None and point["time"] - previous > 0.35):
                start = point["time"]
            if point["time"] - start >= seconds:
                return True
        previous = point["time"]
    return False


class AnalysisEngine:
    def __init__(
        self,
        exercise="squat",
        view="side",
        target_seconds=30,
        parameters=None,
        method="ours",
        target_reps=5,
    ):
        if exercise not in ("squat", "pushup", "plank") or view not in ("side", "front"):
            raise ValueError("unsupported_exercise_or_view")
        if view == "front" and exercise != "squat":
            raise ValueError("front_view_only_supports_squat")
        if method not in METHODS:
            raise ValueError("unsupported_analysis_method")
        self.exercise, self.view, self.method = exercise, view, method
        self.target_seconds, self.target_reps = (
            max(1.0, float(target_seconds)),
            max(1, int(target_reps)),
        )
        supplied = dict(parameters or {})
        self.ablations = {k: False for k in ("smoothing", "dtw", "calibration", "features")}
        for k in self.ablations:
            self.ablations[k] = method.endswith("no_" + k) or bool(
                supplied.get("ablations", {}).get("no_" + k)
            )
        self.parameters = defaults_for(exercise)
        self.calibration_version = "generic-1.0"
        if method not in ("B0", "B1", "B2") and not self.ablations["calibration"]:
            for key, bounds in bounds_for(exercise).items():
                if key in supplied:
                    self.parameters[key] = max(bounds[0], min(bounds[1], float(supplied[key])))
            self.calibration_version = supplied.get(
                "version", supplied.get("calibration_version", "generic-1.0")
            )
        self.use_dtw = method not in ("B0", "B1") and not self.ablations["dtw"]
        self.phase, self.side = "prepare", None
        self.last_time = self.start_time = self.invalid_since = None
        self.timestamp_origin_ms = self.last_timestamp_ms = None
        self.last_valid = False
        self.last_points = None
        self.last_angle = None
        self.previous_primary = None
        self.filters, self.confirmations, self.directions = {}, {}, {}
        self.frames = self.valid_frames = self.reps = self.partial_reps = (
            self.interrupted_cycles
        ) = 0
        self.hold_seconds = 0.0
        self.cycles, self.state_log, self.feedback = [], [], []
        self.latencies, self.features_history = [], []
        self.current = None
        self.current_labels, self.label_since, self.label_last = set(), {}, {}
        self.hip_window = deque()
        self.front_reference = self.shoulder_reference = None
        self.standing_run = self.standing_seconds = self.hold_run = self.stable_hold_seconds = 0.0
        self.ready_angles = []
        self.synthetic = False
        self.finished = False
        self.finished_report = None

    def _confirmed(self, key, condition, now, seconds=None):
        if not condition:
            self.confirmations.pop(key, None)
            return False
        self.confirmations.setdefault(key, now)
        return (
            now - self.confirmations[key]
            >= (seconds if seconds is not None else self.parameters["confirmation_seconds"]) - 1e-9
        )

    def _directed(self, key, condition, moving):
        """Direction seen at any frame while `condition` held, as in the JS engine:
        a slow movement can settle just past a threshold before the window confirms."""
        if not condition:
            self.directions.pop(key, None)
            return False
        if moving:
            self.directions[key] = True
        return self.directions.get(key, False)

    def _transition(self, phase, now, reason):
        if self.phase == phase:
            return
        self.state_log.append(
            {
                "from": self.phase,
                "to": phase,
                "time": round(now, 4),
                "reason": reason,
                "side": self.side,
            }
        )
        self.phase = phase
        self.confirmations.clear()
        self.directions.clear()

    def _reset(self, now, reason):
        if self.current:
            self.interrupted_cycles += 1
            self.state_log.append(
                {
                    "from": self.phase,
                    "to": "aborted",
                    "time": now,
                    "reason": reason,
                    "cycle_start": self.current["start_time"],
                }
            )
        self.current = None
        self.current_labels.clear()
        self.filters.clear()
        self.hip_window.clear()
        self.label_since.clear()
        self.last_angle = self.previous_primary = None
        self.last_points = None
        # A fixed-camera interruption invalidates the motion cycle, not the last
        # observed neutral reference. Reinitializing from a recovered bottom frame
        # would incorrectly call that bent pose the new starting posture.
        self.side = None
        self._transition("prepare", now, reason)

    def _quality(self, landmarks, width, height):
        if not isinstance(landmarks, list) or len(landmarks) != 33:
            return False, 0.0, "需要完整的33个人体关键点", None
        try:
            points = [(float(p["x"]) * width, float(p["y"]) * height) for p in landmarks]
            confidence = [float(p.get("visibility", 0)) for p in landmarks]
            if not all(math.isfinite(c) for point in points for c in point) or not all(
                math.isfinite(v) for v in confidence
            ):
                raise ValueError
        except (TypeError, KeyError, ValueError):
            return False, 0.0, "关键点数据无效", None
        base = [11, 23, 25, 27] if self.exercise == "squat" else [11, 13, 15, 23, 25, 27]
        if self.view == "front":
            required = sorted(base + [p + 1 for p in base])
        else:
            if self.side is None or (self.phase in ("prepare", "ready") and self.current is None):
                self.side = (
                    "left"
                    if min(confidence[i] for i in base) >= min(confidence[i + 1] for i in base)
                    else "right"
                )
            required = [p + (self.side == "right") for p in base]
        score = sum(confidence[i] for i in required) / len(required)
        if min(confidence[i] for i in required) < 0.55:
            return False, score, "关键关节可见度不足，请保持全身入镜", None
        if any(
            not (
                0.015 * width <= points[i][0] <= 0.985 * width
                and 0.015 * height <= points[i][1] <= 0.985 * height
            )
            for i in required
        ):
            return False, score, "身体被画面裁切，请退后并保持全身入镜", None
        offset = int(self.side == "right") if self.view == "side" else 0
        shoulder, hip, ankle = points[11 + offset], points[23 + offset], points[27 + offset]
        torso = math.dist(shoulder, hip)
        if torso < min(width, height) * 0.045 or math.dist(hip, ankle) < min(width, height) * 0.075:
            return False, score, "人体过小或关键点重叠，请调整距离", None
        if self.view == "front" and abs(points[23][0] - points[24][0]) < torso * 0.22:
            return False, score, "请正对摄像头，正面机位需要左右髋清晰可见", None
        if (
            self.view == "side"
            and min(confidence[11], confidence[12]) >= 0.55
            and math.dist(points[11], points[12]) > torso * 0.70
        ):
            return False, score, "侧面角度偏离过大，请侧身对准摄像头", None
        if (
            self.exercise in ("plank", "pushup")
            and abs(ankle[0] - shoulder[0]) / max(math.dist(shoulder, ankle), 1.0) < 0.65
        ):
            return False, score, "请使用侧面横向支撑姿态，并保持肩髋踝入镜", None
        if self.last_points and max(
            math.dist(points[i], self.last_points[i]) for i in required
        ) > 0.27 * math.hypot(width, height):
            self.last_points = points
            return False, score, "关键点发生不连续跳变，等待稳定跟踪", None
        return True, score, "关键点可靠", points

    def _extract(self, points, now):
        side = int(self.side == "right") if self.view == "side" else 0
        shoulder, elbow, wrist, hip, knee, ankle = [
            points[i + side] for i in (11, 13, 15, 23, 25, 27)
        ]
        torso = math.dist(shoulder, hip)
        knee_angle = angle(hip, knee, ankle)
        # Occluded hands do not invalidate squat features. Only compute angles
        # whose requisite joints were included in this exercise's quality gate.
        elbow_angle = angle(shoulder, elbow, wrist) if self.exercise != "squat" else None
        tilt = math.degrees(math.atan2(abs(shoulder[0] - hip[0]), abs(shoulder[1] - hip[1])))
        hip_offset = signed_hip_offset(shoulder, hip, ankle)
        hip_height = (knee[1] - hip[1]) / max(math.dist(knee, ankle), 1.0)
        inward = left_inward = right_inward = 0.0
        if self.view == "front":
            width = abs(points[23][0] - points[24][0])
            center = (points[23][0] + points[24][0]) / 2
            left_inward = max(
                0.0, (points[25][0] - points[27][0]) * (1 if points[27][0] < center else -1) / width
            )
            right_inward = max(
                0.0, (points[26][0] - points[28][0]) * (1 if points[28][0] < center else -1) / width
            )
            inward = max(left_inward, right_inward)
            pelvis_y = (points[23][1] + points[24][1]) / 2
            upright_candidate = knee_angle >= 168.0 and (knee[1] - hip[1]) / torso >= 0.65
            if self.front_reference is None and upright_candidate:
                self.front_reference = pelvis_y
            elif (
                self.front_reference is not None
                and self.phase in ("prepare", "ready")
                and upright_candidate
            ):
                self.front_reference = min(self.front_reference, pelvis_y)
            primary = (
                max(40.0, min(180.0, 175 - 125 * (pelvis_y - self.front_reference) / torso))
                if self.front_reference is not None
                else 0.0
            )
        else:
            primary = knee_angle if self.exercise == "squat" else elbow_angle
        if self.shoulder_reference is None:
            self.shoulder_reference = shoulder[1]
        # Myer et al. 2014: trunk roughly parallel to the shin at depth.
        shin_tilt = math.degrees(
            math.atan2(abs(knee[0] - ankle[0]), max(abs(ankle[1] - knee[1]), 1e-6))
        )
        hip_width = max(abs(points[23][0] - points[24][0]), 1e-6)
        ankle_width = abs(points[27][0] - points[28][0])
        extra = {
            "shin_tilt": shin_tilt,
            "trunk_shin": tilt - shin_tilt,
            "stance_ratio": ankle_width / hip_width if self.view == "front" else None,
            "knee_ankle_ratio": abs(points[25][0] - points[26][0]) / max(ankle_width, 1e-6)
            if self.view == "front"
            else None,
        }
        features = {
            "angle": primary,
            "knee_angle": knee_angle,
            "elbow_angle": elbow_angle,
            "trunk_tilt": tilt,
            "hip_offset": hip_offset,
            "hip_height": hip_height,
            "knee_inward": inward,
            "left_knee_inward": left_inward,
            "right_knee_inward": right_inward,
            "shoulder_drop": (shoulder[1] - self.shoulder_reference) / torso,
            "torso_length": torso,
            "pelvis_y": hip[1],
            "shoulder_y": shoulder[1],
            "torso_leg_ratio": torso / max(math.dist(hip, knee) + math.dist(knee, ankle), 1.0),
            **extra,
        }
        if not self.ablations["smoothing"]:
            for key in (
                "angle",
                "knee_angle",
                "elbow_angle",
                "trunk_tilt",
                "hip_offset",
                "hip_height",
                "knee_inward",
                "shoulder_drop",
            ):
                if features[key] is None:
                    continue
                beta = 0.04 if "angle" in key or key == "trunk_tilt" else 0.8
                features[key] = self.filters.setdefault(key, OneEuro(beta=beta))(features[key], now)
        self.hip_window.append((now, features["hip_offset"]))
        while self.hip_window and now - self.hip_window[0][0] > 0.8:
            self.hip_window.popleft()
        features["stability"] = detrended_rms(self.hip_window)
        features.update(
            side=self.side or "both",
            angle_semantics="frontal_pelvis_displacement_proxy"
            if self.view == "front"
            else "pixel_corrected_joint_angle",
        )
        return features

    def _emit(self, label, value, threshold, now, phase=None, branch="absolute", **extra):
        cycle_key = len(self.cycles) if self.exercise != "plank" else -1
        key = (cycle_key, label)
        self.current_labels.add(label)
        if key in self.label_last and now - self.label_last[key] < (
            5.0 if self.exercise == "plank" else 1000.0
        ):
            return None
        result = make_feedback(
            label, value, threshold, now, phase or self.phase, branch=branch, **extra
        )
        self.feedback.append(result)
        self.label_last[key] = now
        return result

    def _posture(self, f, now):
        if self.ablations["features"]:
            return []
        candidates = []
        if (
            self.exercise == "squat"
            and self.view == "side"
            and self.phase in ("descent", "bottom", "ascent")
        ):
            candidates.append(("squat_trunk_lean", f["trunk_tilt"] > 45.0, f["trunk_tilt"], 45.0))
            candidates.append(
                ("squat_trunk_shin", f["trunk_shin"] < TRUNK_SHIN, f["trunk_shin"], TRUNK_SHIN)
            )
        elif self.exercise == "squat" and self.view == "front":
            # A wide stance puts the knees inside the ankles without valgus; report the stance instead.
            wide = f["stance_ratio"] > STANCE_WIDE
            candidates.append(("squat_stance_wide", wide, f["stance_ratio"], STANCE_WIDE))
            if self.phase in ("descent", "ascent", "bottom") and not wide:
                candidates.append(
                    (
                        "squat_knee_valgus",
                        f["knee_inward"] > KNEE_INWARD,
                        f["knee_inward"],
                        KNEE_INWARD,
                    )
                )
        elif self.exercise == "pushup":
            candidates.extend(
                [
                    ("pushup_hip_sag", f["hip_offset"] < -0.065, f["hip_offset"], -0.065),
                    (
                        "pushup_instability",
                        f["stability"] > self.parameters["stability_tolerance"],
                        f["stability"],
                        self.parameters["stability_tolerance"],
                    ),
                ]
            )
        elif self.exercise == "plank":
            candidates.extend(
                [
                    ("plank_hips_high", f["hip_offset"] > 0.065, f["hip_offset"], 0.065),
                    ("plank_hip_sag", f["hip_offset"] < -0.065, f["hip_offset"], -0.065),
                ]
            )
        result = []
        applicable_labels = {candidate[0] for candidate in candidates}
        for label in list(self.label_since):
            if label not in applicable_labels:
                self.label_since.pop(label, None)
        for label, condition, value, threshold in candidates:
            if condition:
                self.label_since.setdefault(label, now)
                if now - self.label_since[label] >= 0.30:
                    duration = round(now - self.label_since[label], 3)
                    # History is an event log, whereas UI feedback describes this
                    # valid frame. Throttling the log must never hide an active
                    # violation or force a client to reuse stale measurements.
                    self._emit(label, value, threshold, now, duration_seconds=duration)
                    item = make_feedback(
                        label,
                        value,
                        threshold,
                        now,
                        self.phase,
                        branch="absolute",
                        duration_seconds=duration,
                    )
                    item.update(active=True, emission="realtime")
                    result.append(item)
            else:
                self.label_since.pop(label, None)
        return result

    def _new_cycle(self, now, f):
        self.current = {
            "start_time": now,
            "side": self.side,
            "minimum_angle": f["angle"],
            "points": [],
            "labels": [],
            "max_shoulder_drop": f["shoulder_drop"],
            "minimum_hip_height": f["hip_height"],
        }
        self.current_labels.clear()

    def _complete(self, now, complete=True, reason="full_cycle"):
        if not self.current:
            return None
        current = self.current
        points = current.pop("points")
        current.update(
            end_time=now,
            duration_seconds=now - current["start_time"],
            index=len(self.cycles) + 1,
            complete=complete,
            reason=reason,
            quality_independent_of_count=True,
            template_version="synthetic-reference-1.0-provisional",
        )
        counted_at_crossing = current.pop("_counted_at_crossing", False)
        if complete and not counted_at_crossing:
            self.reps += 1
        elif not complete:
            self.partial_reps += 1
        if self.view == "side":
            if self.exercise == "squat" and (
                current["minimum_angle"] > SQUAT_DEPTH_ANGLE
                or current["minimum_hip_height"] > SQUAT_DEPTH_HIP_HEIGHT
            ):
                self._emit(
                    "squat_depth",
                    current["minimum_angle"],
                    SQUAT_DEPTH_ANGLE,
                    now,
                    "bottom",
                    hip_height=current["minimum_hip_height"],
                    hip_height_threshold=SQUAT_DEPTH_HIP_HEIGHT,
                    complete_cycle=complete,
                )
            elif self.exercise == "pushup" and (
                current["minimum_angle"] > 100.0 or current["max_shoulder_drop"] < 0.25
            ):
                self._emit(
                    "pushup_depth",
                    current["minimum_angle"],
                    100.0,
                    now,
                    "bottom",
                    shoulder_drop=current["max_shoulder_drop"],
                    shoulder_drop_threshold=0.25,
                    complete_cycle=complete,
                )
        stances = sorted(p["stance_ratio"] for p in points if p.get("stance_ratio") is not None)
        wide_stance = bool(stances) and stances[len(stances) // 2] > STANCE_WIDE
        current["dtw"] = []
        if self.use_dtw and complete:
            scales = {"angle": 45.0}
            if not self.ablations["features"]:
                scales.update(
                    {"knee_inward": 0.18}
                    if self.view == "front"
                    else (
                        {"trunk_tilt": 25.0}
                        if self.exercise == "squat"
                        else {"hip_offset": 0.065, "stability": 0.018}
                    )
                )
            for phase in ("descent", "bottom", "ascent"):
                selected = [p for p in points if p["phase"] == phase]
                match = phase_dtw(
                    selected, reference_template(self.exercise, self.view, phase), scales
                )
                match.update(
                    phase=phase,
                    template_id=f"{self.exercise}-{self.view}-{phase}-synthetic-v1",
                    source="synthetic_engineering_reference",
                    review_status="provisional",
                )
                current["dtw"].append(match)
                if match["valid"] and selected[-1]["time"] - selected[0]["time"] >= 0.3:
                    residuals = match["residuals"]
                    # Directional residuals are label-specific evidence; distance is never a score.
                    trace = match["residual_trace"]
                    if (
                        self.view == "side"
                        and self.exercise == "squat"
                        and sustained_residual(trace, "trunk_tilt", 24.0)
                    ):
                        self._emit(
                            "squat_trunk_lean",
                            max(p["trunk_tilt"] for p in trace),
                            24.0,
                            now,
                            phase,
                            branch="trajectory",
                            template_id=match["template_id"],
                            metric_semantics="directed_template_residual",
                        )
                    if self.exercise == "pushup" and sustained_residual(
                        trace, "hip_offset", -0.065
                    ):
                        self._emit(
                            "pushup_hip_sag",
                            min(p["hip_offset"] for p in trace),
                            -0.065,
                            now,
                            phase,
                            branch="trajectory",
                            template_id=match["template_id"],
                            metric_semantics="directed_template_residual",
                        )
                    # The front template's knee_inward is 0, so the residual is the
                    # absolute value; keep both branches on the calibrated boundary.
                    if (
                        self.view == "front"
                        and not wide_stance
                        and sustained_residual(trace, "knee_inward", KNEE_INWARD)
                    ):
                        self._emit(
                            "squat_knee_valgus",
                            max(p["knee_inward"] for p in trace),
                            KNEE_INWARD,
                            now,
                            phase,
                            branch="trajectory",
                            template_id=match["template_id"],
                            metric_semantics="directed_template_residual",
                        )
                    if self.exercise == "pushup" and sustained_residual(
                        trace, "stability", self.parameters["stability_tolerance"]
                    ):
                        self._emit(
                            "pushup_instability",
                            max(p["stability"] for p in trace),
                            self.parameters["stability_tolerance"],
                            now,
                            phase,
                            branch="trajectory",
                            template_id=match["template_id"],
                            metric_semantics="directed_template_residual",
                        )
                    if (
                        self.view == "side"
                        and phase == "bottom"
                        and sustained_residual(trace, "angle", 15.0)
                    ):
                        self._emit(
                            "squat_depth" if self.exercise == "squat" else "pushup_depth",
                            max(p["angle"] for p in trace),
                            15.0,
                            now,
                            phase,
                            branch="trajectory",
                            template_id=match["template_id"],
                            metric_semantics="directed_template_residual",
                        )
        current["labels"] = sorted(self.current_labels)
        current["posture_acceptable"] = not current["labels"]
        self.cycles.append(current)
        self.current = None
        self.current_labels.clear()
        self._transition("recovery", now, reason)
        self._transition("ready", now, "starting_posture_reconfirmed")
        return current

    def _dynamic(self, f, now, dt):
        value = f["angle"]
        velocity = (value - self.last_angle) / dt if self.last_angle is not None and dt > 0 else 0.0
        self.last_angle = value
        top = value >= self.parameters["ready_angle"]
        descent = value < self.parameters["descent_angle"]
        if self.method == "B0":
            # Explicit naive threshold-crossing baseline; quality gating remains identical.
            crossing = (
                self.previous_primary is not None
                and self.previous_primary > self.parameters["bottom_angle"] >= value
            )
            self.previous_primary = value
            if descent and self.current is None:
                self._new_cycle(now, f)
            # Count immediately on the crossing, then re-arm only after the
            # return threshold. The event's surrounding interval is retained
            # for the same period-IoU evaluator used by the other methods;
            # a zero-length event would otherwise be silently discarded.
            if crossing and self.current and not self.current.get("_counted_at_crossing"):
                self.reps += 1
                self.current["_counted_at_crossing"] = True
                self.current["count_event_time"] = now
            phase = (
                "ready"
                if top
                else "bottom"
                if value <= self.parameters["bottom_angle"]
                else "ascent"
                if velocity > 0
                else "descent"
            )
            self._transition(phase, now, "B0_frame_threshold")
            if self.current:
                self.current["minimum_angle"] = min(self.current["minimum_angle"], value)
                self.current["minimum_hip_height"] = min(
                    self.current["minimum_hip_height"], f["hip_height"]
                )
                self.current["max_shoulder_drop"] = max(
                    self.current["max_shoulder_drop"], f["shoulder_drop"]
                )
                self.current["points"].append(dict(f, time=now, phase=phase))
                if top:
                    return self._complete(
                        now,
                        bool(self.current.get("_counted_at_crossing")),
                        "B0_threshold_event_reset",
                    )
                if len(self.current["points"]) > 1800 or now - self.current["start_time"] > 45.0:
                    self._reset(now, "cycle_timeout_reconfirm_start")
            return None
        if self.phase == "prepare":
            if self._confirmed("start", top, now):
                self._transition("ready", now, "initial_posture_confirmed")
        elif self.phase == "ready":
            directed = self._directed("descent", descent, velocity < -1.0)
            if self._confirmed("descent", descent, now) and directed:
                self._new_cycle(now, f)
                self._transition("descent", now, "decreasing_angle_below_exit_threshold")
        elif self.phase == "descent":
            if self._confirmed("bottom", value <= self.parameters["bottom_angle"], now):
                self._transition("bottom", now, "counting_amplitude_confirmed")
            elif self._confirmed("partial", top, now):
                return self._complete(now, False, "returned_without_bottom_confirmation")
        elif self.phase == "bottom":
            minimum = self.current["minimum_angle"]
            directed = self._directed("rise", value >= minimum + 8.0, velocity > 1.0)
            if self._confirmed("rise", value >= minimum + 8.0, now) and directed:
                self._transition("ascent", now, "rising_above_bottom_hysteresis")
        elif self.phase == "ascent":
            if self._confirmed("top", top, now):
                return self._complete(now)
        if self.current:
            self.current["minimum_angle"] = min(self.current["minimum_angle"], value)
            self.current["max_shoulder_drop"] = max(
                self.current["max_shoulder_drop"], f["shoulder_drop"]
            )
            self.current["minimum_hip_height"] = min(
                self.current["minimum_hip_height"], f["hip_height"]
            )
            self.current["points"].append(dict(f, time=now, phase=self.phase))
            # Extremely long/incomplete tracks cannot grow an unbounded frame buffer.
            if len(self.current["points"]) > 1800 or now - self.current["start_time"] > 45.0:
                self._reset(now, "cycle_timeout_reconfirm_start")
        return None

    def process_frame(self, frame):
        started = time.perf_counter()
        if self.finished:
            raise ValueError("session_already_finished")
        timestamp_ms = float(frame.get("timestamp", 0))
        if not math.isfinite(timestamp_ms):
            raise ValueError("invalid_timestamp")
        self.frames += 1
        self.synthetic = self.synthetic or bool(frame.get("synthetic", False))
        result = {
            "frame_id": frame.get("frame_id", self.frames - 1),
            "timestamp": frame.get("timestamp"),
            "exercise": self.exercise,
            "view": self.view,
            "method_version": METHOD_VERSION,
            "calibration_version": self.calibration_version,
            "feedback": [],
            "active_labels": [],
            "features": {},
            "landmarks": frame.get("landmarks", []),
        }
        if self.last_timestamp_ms is not None and timestamp_ms <= self.last_timestamp_ms:
            self.label_since.clear()
            self.confirmations.clear()
            self.directions.clear()
            self.last_valid = False
            result.update(
                quality={"valid": False, "score": 0.0, "reason": "帧时间戳必须严格递增"},
                status="unassessable",
                phase="unassessable",
                phase_name="无法评价",
                reps=self.reps,
                partial_reps=self.partial_reps,
                hold_seconds=round(self.hold_seconds, 3),
                processing_ms=0.0,
            )
            return result
        if self.timestamp_origin_ms is None:
            self.timestamp_origin_ms = timestamp_ms
            self.start_time = 0.0
        # Subtract in milliseconds before converting to seconds. Epoch input
        # and a zero-based recording then produce identical causal decisions
        # and relative evidence, without loss from large floating-point seconds.
        now = (timestamp_ms - self.timestamp_origin_ms) / 1000.0
        self.last_timestamp_ms = timestamp_ms
        dt = now - self.last_time if self.last_time is not None else 0.0
        self.last_time = now
        if dt > 0.65:
            self._reset(now, "frame_gap_reconfirm_start")
            self.last_valid = False
            self.standing_run = self.hold_run = 0.0
        valid, score, reason, points = self._quality(
            frame.get("landmarks"), float(frame.get("width", 640)), float(frame.get("height", 480))
        )
        if valid:
            try:
                features = self._extract(points, now)
            except (ValueError, ZeroDivisionError):
                valid, reason = False, "关键关节几何退化，请调整机位"
        if not valid:
            if self.invalid_since is None:
                self.invalid_since = now
            if now - self.invalid_since >= 0.50:
                self._reset(now, "tracking_interruption_reconfirm_start")
            self.confirmations.clear()
            self.directions.clear()
            self.label_since.clear()
            self.last_valid = False
            self.standing_run = self.hold_run = 0.0
            display_phase = "unassessable"
        else:
            self.invalid_since = None
            self.valid_frames += 1
            self.last_points = points
            features["time"] = now
            result["features"] = {
                k: round(v, 6) if isinstance(v, float) else v for k, v in features.items()
            }
            self.features_history.append(features)
            cycle = None
            if self.exercise == "plank":
                good = abs(features["hip_offset"]) <= 0.065 and features["knee_angle"] >= 150.0
                if good:
                    if self.phase == "hold" and self.last_valid and dt <= 0.65:
                        self.hold_seconds += dt
                    elif self._confirmed("hold", True, now, 0.3):
                        self._transition("hold", now, "stable_alignment_confirmed")
                else:
                    self._transition("invalid_hold", now, "posture_outside_hold_boundary")
                result["feedback"] = self._posture(features, now)
            else:
                feedback_start = len(self.feedback)
                cycle = self._dynamic(features, now, dt)
                cycle_feedback = self.feedback[feedback_start:] if cycle else []
                if self.phase == "ready" and features["angle"] >= self.parameters["ready_angle"]:
                    self.shoulder_reference = features["shoulder_y"]
                result["feedback"] = self._posture(features, now)
                if cycle:
                    result["cycle"] = cycle
                    result["feedback"].extend(
                        dict(item, active=False, emission="cycle_summary")
                        for item in cycle_feedback
                    )
            result["active_labels"] = sorted(
                {item["label"] for item in result["feedback"] if item.get("active")}
            )
            if self.exercise == "squat":
                upright = features["knee_angle"] >= 160.0 and features["trunk_tilt"] < 20.0
            else:
                upright = False
            hold_good = (
                (self.phase == "hold")
                if self.exercise == "plank"
                else (
                    self.phase == "ready" and abs(features["hip_offset"]) < 0.065
                    if self.exercise == "pushup"
                    else self.phase == "ready" and features["trunk_tilt"] < 20.0
                )
            )
            safe_dt = dt if self.last_valid and dt <= 0.65 else 0.0
            self.standing_run = self.standing_run + safe_dt if upright else 0.0
            self.hold_run = self.hold_run + safe_dt if hold_good else 0.0
            self.standing_seconds = max(self.standing_seconds, self.standing_run)
            self.stable_hold_seconds = max(self.stable_hold_seconds, self.hold_run)
            if self.phase == "ready":
                self.ready_angles.append(features["angle"])
            self.last_valid = True
            display_phase = self.phase
        elapsed = (time.perf_counter() - started) * 1000.0
        self.latencies.append(elapsed)
        result.update(
            quality={"valid": valid, "score": round(score, 3), "reason": reason},
            status="unassessable"
            if not valid
            else "ready"
            if self.phase in ("prepare", "ready")
            else "evaluating",
            phase=display_phase,
            phase_name=PHASE_NAMES[display_phase],
            reps=self.reps,
            partial_reps=self.partial_reps,
            hold_seconds=round(self.hold_seconds, 3),
            processing_ms=round(elapsed, 3),
        )
        return result

    def calibration_data(self):
        return {
            "exercise": self.exercise,
            "view": self.view,
            "standing_seconds": round(self.standing_seconds, 3),
            "stable_hold_seconds": round(self.stable_hold_seconds, 3),
            "ready_angle_median": statistics.median(self.ready_angles)
            if self.ready_angles
            else None,
            "cycle_min_angles": [c["minimum_angle"] for c in self.cycles if c["complete"]],
            "stability_median": statistics.median([f["stability"] for f in self.features_history])
            if self.features_history
            else None,
            "body_proportions": {
                "torso_leg_ratio": statistics.median(
                    [f["torso_leg_ratio"] for f in self.features_history]
                )
                if self.features_history
                else None
            },
            "coverage": self.valid_frames / self.frames if self.frames else 0.0,
            "posture_labels": sorted({f["label"] for f in self.feedback if f["kind"] == "posture"}),
            "synthetic": self.synthetic,
            "method_version": METHOD_VERSION,
            "evidence_source": "server_landmark_analysis",
        }

    def finish(self):
        if self.finished:
            return self.finished_report
        if self.current:
            counted_event = self.method == "B0" and bool(self.current.get("_counted_at_crossing"))
            self._complete(
                self.last_time or 0,
                counted_event,
                "B0_counted_event_at_session_end"
                if counted_event
                else "session_ended_before_full_recovery",
            )
        if self.exercise == "plank" and self.hold_seconds < self.target_seconds:
            self._emit(
                "plank_duration",
                self.hold_seconds,
                self.target_seconds,
                self.last_time or 0,
                "finish",
            )
        self.finished = True
        posture_labels = sorted(
            {item["label"] for item in self.feedback if item["kind"] == "posture"}
        )
        duration = max(0.0, (self.last_time or 0.0) - (self.start_time or 0.0))
        sorted_latency = sorted(self.latencies)
        metrics = {}
        for key in (
            "knee_angle",
            "elbow_angle",
            "trunk_tilt",
            "hip_offset",
            "knee_inward",
            "stability",
            "shoulder_drop",
        ):
            values = [p[key] for p in self.features_history if p[key] is not None]
            metrics[key] = (
                {
                    "min": round(min(values), 5),
                    "max": round(max(values), 5),
                    "mean": round(statistics.mean(values), 5),
                }
                if values
                else {"min": None, "max": None, "mean": None}
            )
        full = [c for c in self.cycles if c["complete"]]
        metrics.update(
            min_knee_angle=statistics.mean([c["minimum_angle"] for c in full])
            if full and self.exercise == "squat" and self.view == "side"
            else None,
            min_elbow_angle=statistics.mean([c["minimum_angle"] for c in full])
            if full and self.exercise == "pushup"
            else None,
            hold_seconds=round(self.hold_seconds, 3),
            dtw_distance=statistics.mean(
                [d["distance"] for c in self.cycles for d in c["dtw"] if d["valid"]]
            )
            if any(d["valid"] for c in self.cycles for d in c["dtw"])
            else None,
        )
        achieved = (
            self.hold_seconds >= self.target_seconds
            if self.exercise == "plank"
            else self.reps >= self.target_reps
        )
        summary = {
            "reps": self.reps,
            "partial_reps": self.partial_reps,
            "interrupted_cycles": self.interrupted_cycles,
            "hold_seconds": round(self.hold_seconds, 3),
            "target_reps": self.target_reps,
            "target_seconds": self.target_seconds,
            "target_achieved": achieved,
            "coverage": round(self.valid_frames / self.frames, 5) if self.frames else 0.0,
            "duration_seconds": round(duration, 3),
            "frames": self.frames,
            "valid_frames": self.valid_frames,
            "average_latency_ms": round(statistics.mean(self.latencies), 3)
            if self.latencies
            else 0.0,
            "p95_latency_ms": round(
                sorted_latency[
                    min(len(sorted_latency) - 1, math.ceil(0.95 * len(sorted_latency)) - 1)
                ],
                3,
            )
            if sorted_latency
            else 0.0,
            "fps": round(self.frames / duration, 2) if duration else 0.0,
            "posture_labels": posture_labels,
            "task_completion": {
                "achieved": achieved,
                "kind": "duration" if self.exercise == "plank" else "repetitions",
                "target": self.target_seconds if self.exercise == "plank" else self.target_reps,
                "actual": round(self.hold_seconds, 3) if self.exercise == "plank" else self.reps,
            },
            "acceptable_cycles": sum(
                c["complete"] and c["posture_acceptable"] for c in self.cycles
            ),
            "review_status": "provisional",
            "synthetic": self.synthetic,
            "latency_scope": "landmark_analysis_only_not_camera_to_display",
        }
        self.finished_report = {
            "summary": summary,
            "feedback": self.feedback,
            "cycles": self.cycles,
            "state_log": self.state_log,
            "metrics": metrics,
            "method": self.method,
            "method_version": METHOD_VERSION,
            "calibration_version": self.calibration_version,
            "calibration_data": self.calibration_data(),
            "parameters": self.parameters,
            "ablations": self.ablations,
            "review_status": "provisional",
            "time_basis": "seconds_since_first_frame",
            "timestamp_origin_ms": self.timestamp_origin_ms,
        }
        return self.finished_report
