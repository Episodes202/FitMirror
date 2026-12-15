"""Deterministic, visibly synthetic MediaPipe-33 skeletons for integration tests.

These are not human evaluation data. Geometry is constructed in pixel coordinates
and then normalized, so changing image aspect ratio does not change joint angles.
"""

import math

SCENARIOS = (
    "standard",
    "errors",
    "half",
    "mixed",
    "interruption",
    "bottom_jitter",
    "pause",
    "calibration_standing",
    "calibration_cycles",
    "calibration_hold",
    "plank_high",
    "plank_sag",
)


def pose_landmarks(
    exercise,
    angle=175.0,
    view="side",
    error=False,
    progress=0.0,
    hip_offset=0.0,
    wobble=0.0,
    width=720,
    height=900,
):
    points = [(360.0, 350.0) for _ in range(33)]
    if exercise == "squat":
        if view == "side":
            flex = max(0.0, min(1.0, (175 - angle) / 90))
            beta = math.radians(20 * flex)
            ankle = (425.0, 790.0)
            knee = (ankle[0] + 170 * math.sin(beta), ankle[1] - 170 * math.cos(beta))
            thigh = math.pi / 2 + beta + math.radians(angle)
            hip = (knee[0] + 170 * math.cos(thigh), knee[1] + 170 * math.sin(thigh))
            lean = math.radians((82 if error else 25) * flex + 3)
            shoulder = (hip[0] + 205 * math.sin(lean), hip[1] - 205 * math.cos(lean))
            elbow, wrist = (
                (shoulder[0] + 55, shoulder[1] + 70),
                (shoulder[0] + 100, shoulder[1] + 120),
            )
            for offset in (0, 1):
                for idx, value in zip(
                    (11, 13, 15, 23, 25, 27), (shoulder, elbow, wrist, hip, knee, ankle)
                ):
                    points[idx + offset] = (value[0] + 10 * offset, value[1] + 3 * offset)
        else:
            drop = (175 - angle) / 125 * 205
            for offset, sign in ((0, -1), (1, 1)):
                # 60 px at a 115 deg bottom is knee_inward ~.31, inside the EC3D
                # knees-inward range (p10 .35) and above the .27 boundary.
                inward = 60 * max(0.0, (175 - angle) / 90) if error else 0
                points[11 + offset] = (360 + sign * 80, 225 + drop)
                points[13 + offset] = (360 + sign * 125, 305 + drop)
                points[15 + offset] = (360 + sign * 145, 390 + drop)
                points[23 + offset] = (360 + sign * 65, 430 + drop)
                points[25 + offset] = (360 + sign * (90 - inward), 610 + drop * 0.2)
                points[27 + offset] = (360 + sign * 90, 790)
        shoulder = points[11]
        nose = (shoulder[0] + (18 if view == "side" else 80), shoulder[1] - 60)
    else:
        # Two equal arm segments: shoulder-wrist chord encodes the elbow angle.
        distance = 2 * 145 * math.sin(math.radians(angle) / 2)
        wrist = (195.0, 715.0)
        shoulder = (235.0, wrist[1] - math.sqrt(max(1.0, distance * distance - 40 * 40)))
        if exercise == "plank":
            shoulder, wrist = (195.0, 495.0), (285.0, 675.0)
        ankle = (655.0, 630.0)
        dx, dy = ankle[0] - shoulder[0], ankle[1] - shoulder[1]
        length = math.hypot(dx, dy)
        offset = hip_offset + wobble
        if error:
            offset -= 0.095
        # Up-pointing normal (dy, -dx)/length works in either facing direction.
        hip = (shoulder[0] + 0.52 * dx + offset * dy, shoulder[1] + 0.52 * dy - offset * dx)
        knee = (hip[0] + 0.60 * (ankle[0] - hip[0]), hip[1] + 0.60 * (ankle[1] - hip[1]))
        mx, my = (shoulder[0] + wrist[0]) / 2, (shoulder[1] + wrist[1]) / 2
        arm_d = math.dist(shoulder, wrist)
        sagitta = math.sqrt(max(0.0, 145**2 - (arm_d / 2) ** 2))
        elbow = (
            mx + sagitta * (wrist[1] - shoulder[1]) / arm_d,
            my - sagitta * (wrist[0] - shoulder[0]) / arm_d,
        )
        if exercise == "plank":
            elbow = (205.0, 675.0)
        for side in (0, 1):
            for idx, point in zip(
                (11, 13, 15, 23, 25, 27), (shoulder, elbow, wrist, hip, knee, ankle)
            ):
                points[idx + side] = (point[0] + 3 * side, point[1] - 7 * side)
        nose = (shoulder[0] - 35, shoulder[1] - 25)
    points[0] = nose
    for i in range(1, 11):
        points[i] = (nose[0] + (i % 3 - 1) * 8, nose[1] + (i // 3 - 1) * 4)
    for hand, wrist_idx in ((17, 15), (18, 16), (19, 15), (20, 16), (21, 15), (22, 16)):
        points[hand] = (points[wrist_idx][0] + 7, points[wrist_idx][1] + 5)
    for foot, ankle_idx in ((29, 27), (30, 28), (31, 27), (32, 28)):
        points[foot] = (points[ankle_idx][0] + (10 if foot < 31 else 25), points[ankle_idx][1] + 8)
    # Construct at the canonical canvas; adapt to target dimensions isotropically.
    scale = min(width / 720.0, height / 900.0)
    x_pad, y_pad = (width - 720 * scale) / 2, (height - 900 * scale) / 2
    return [
        {
            "x": round((x * scale + x_pad) / width, 7),
            "y": round((y * scale + y_pad) / height, 7),
            "z": 0.0,
            "visibility": 0.98 if i % 2 else 0.96,
        }
        for i, (x, y) in enumerate(points)
    ]


def generate_demo(exercise, view="side", scenario="standard", speed=1.0):
    if (
        exercise not in ("squat", "pushup", "plank")
        or view not in ("front", "side")
        or (exercise != "squat" and view != "side")
    ):
        raise ValueError("unsupported_exercise_or_view")
    if scenario not in SCENARIOS:
        raise ValueError("unsupported_demo_scenario")
    if not 0.25 <= float(speed) <= 3.0:
        raise ValueError("demo_speed_must_be_between_0.25_and_3")
    fps = 20
    frames = []

    def add(
        seconds,
        angle_fn=lambda p: 175.0,
        error=False,
        offset_fn=lambda p: 0.0,
        lost=False,
        wobble=False,
    ):
        n = max(2, round(seconds * fps / speed))
        for i in range(n):
            p = i / (n - 1)
            t = len(frames) / fps
            landmarks = pose_landmarks(
                exercise,
                angle_fn(p),
                view,
                error,
                p,
                offset_fn(p),
                0.07 * math.sin(t * 18) if wobble else 0.0,
            )
            if lost:
                for point in landmarks:
                    point["visibility"] = 0.05
            frames.append(
                {
                    "frame_id": len(frames),
                    "timestamp": round(t * 1000),
                    "width": 720,
                    "height": 900,
                    "landmarks": landmarks,
                    "synthetic": True,
                    "scenario": scenario,
                }
            )

    if scenario == "calibration_standing":
        # Caller selects squat/side for this stage, including plank/pushup users.
        add(4.0)
    elif scenario == "calibration_hold":
        add(12.0)
    elif exercise == "plank":
        if scenario in ("errors", "plank_high", "plank_sag"):
            add(3.0)
            add(4.0, offset_fn=lambda p: 0.12 if scenario != "plank_sag" else -0.12)
            add(4.0, offset_fn=lambda p: -0.12 if scenario == "errors" else 0.0)
            add(4.0)
        elif scenario == "interruption":
            add(5.0)
            add(1.2, lost=True)
            add(5.0)
        else:
            add(15.0)
    else:
        add(1.0)
        count = (
            3
            if scenario == "calibration_cycles"
            else 2
            if scenario == "half"
            else 7
            if scenario == "mixed"
            else 5
        )
        for cycle in range(count):
            partial = scenario == "half" or (scenario == "mixed" and cycle >= 5)
            bottom = 140.0 if partial else (115.0 if scenario == "errors" else 85.0)
            error = scenario == "errors"
            add(
                0.85,
                lambda p, b=bottom: 175 - (175 - b) * (0.5 - 0.5 * math.cos(math.pi * p)),
                error=error,
                wobble=error and exercise == "pushup",
            )
            if scenario == "interruption" and cycle == 2:
                add(0.8, lambda p, b=bottom: b, lost=True)
            add(
                3.0 if scenario == "pause" else 0.45,
                lambda p, b=bottom: b
                + (3 * math.sin(p * 12 * math.pi) if scenario == "bottom_jitter" else 0.0),
                error=error,
                wobble=error and exercise == "pushup",
            )
            add(
                0.85,
                lambda p, b=bottom: b + (175 - b) * (0.5 - 0.5 * math.cos(math.pi * p)),
                error=error,
                wobble=error and exercise == "pushup",
            )
            add(0.6)
    return frames
