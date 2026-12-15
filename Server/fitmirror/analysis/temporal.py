"""Causal filtering and bounded, phase-local DTW without per-cycle rescaling."""

import math


class OneEuro:
    """Casiez et al. 2012; only current and previous observations are used."""

    def __init__(self, min_cutoff=1.4, beta=0.03, derivative_cutoff=1.0):
        self.min_cutoff, self.beta, self.derivative_cutoff = min_cutoff, beta, derivative_cutoff
        self.x = self.raw = self.dx = self.t = None

    @staticmethod
    def alpha(cutoff, dt):
        return 1.0 / (1.0 + 1.0 / (2.0 * math.pi * cutoff * dt))

    def __call__(self, value, timestamp):
        if self.t is None:
            self.x, self.raw, self.dx, self.t = value, value, 0.0, timestamp
            return value
        dt = timestamp - self.t
        if dt <= 0:
            return self.x
        derivative = (value - self.raw) / dt
        a = self.alpha(self.derivative_cutoff, dt)
        self.dx = a * derivative + (1 - a) * self.dx
        a = self.alpha(self.min_cutoff + self.beta * abs(self.dx), dt)
        self.x = a * value + (1 - a) * self.x
        self.raw, self.t = value, timestamp
        return self.x


def uniform_points(points, limit=60):
    """Choose actual observations nearest uniformly spaced times; no future smoothing."""
    if len(points) <= limit:
        return points
    start, end = points[0]["time"], points[-1]["time"]
    indices, cursor = [], 0
    for i in range(limit):
        target = start + (end - start) * i / (limit - 1)
        while cursor + 1 < len(points) and abs(points[cursor + 1]["time"] - target) < abs(
            points[cursor]["time"] - target
        ):
            cursor += 1
        if not indices or indices[-1] != cursor:
            indices.append(cursor)
    return [points[i] for i in indices]


def phase_dtw(observations, reference, scales, weights=None, band=0.20):
    """Weighted L1 DTW in normalized phase-progress band, max 60 raw points/phase.

    ``scales`` are fixed development/reference scales, never per-user min/max.
    Return signed residuals, matched times and explicit failure if no path exists.
    """
    left, right = uniform_points(observations), uniform_points(reference)
    keys = list(scales)
    if not left or not right or len(left) < 2 or len(right) < 2 or not keys:
        return {"valid": False, "reason": "insufficient_phase_samples", "distance": None}
    weights = weights or {k: 1.0 / len(keys) for k in keys}
    n, m = len(left), len(right)
    cost, previous = {(0, 0): 0.0}, {}
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            if abs((i - 1) / (n - 1) - (j - 1) / (m - 1)) > band + 1e-9:
                continue
            local = sum(
                weights.get(k, 1.0) * abs(left[i - 1][k] - right[j - 1][k]) / scales[k]
                for k in keys
            )
            candidates = [
                (cost.get(p, math.inf), p) for p in ((i - 1, j - 1), (i - 1, j), (i, j - 1))
            ]
            best, parent = min(candidates)
            if math.isfinite(best):
                cost[(i, j)], previous[(i, j)] = best + local, parent
    if (n, m) not in cost:
        return {"valid": False, "reason": "no_alignment_path", "distance": None, "band": band}
    path, current = [], (n, m)
    while current != (0, 0):
        i, j = current
        path.append((i - 1, j - 1))
        current = previous[current]
    path.reverse()
    residuals = {}
    for k in keys:
        values = [left[i][k] - right[j][k] for i, j in path]
        worst = max(range(len(values)), key=lambda idx: abs(values[idx]))
        residuals[k] = {
            "mean_signed": round(sum(values) / len(values), 6),
            "mean_absolute": round(sum(map(abs, values)) / len(values), 6),
            "max_absolute": round(abs(values[worst]), 6),
            "worst_time": left[path[worst][0]]["time"],
            "scale": scales[k],
        }
    # One residual per observed timestamp avoids artificially extending a
    # violation when DTW repeats the same input point along a horizontal path.
    residual_trace = []
    for i in sorted({i for i, _ in path}):
        matched = [j for ii, j in path if ii == i]
        residual_trace.append(
            {
                "time": left[i]["time"],
                **{k: sum(left[i][k] - right[j][k] for j in matched) / len(matched) for k in keys},
            }
        )
    return {
        "valid": True,
        "distance": round(cost[n, m] / len(path), 6),
        "path_length": len(path),
        "observed_points": n,
        "reference_points": m,
        "band": band,
        "residuals": residuals,
        "matched_times": [[left[i]["time"], right[j]["time"]] for i, j in path],
        "residual_trace": residual_trace,
        "review_status": "provisional",
    }


def reference_template(exercise, view, phase):
    """Explicit synthetic engineering template pending reviewed development data."""
    result = []
    for i in range(30):
        p = i / 29
        if phase == "descent":
            angle = 158 - 68 * p
        elif phase == "ascent":
            angle = 95 + 75 * p
        else:
            angle = 90.0
        result.append(
            {
                "time": p,
                "angle": angle,
                "trunk_tilt": 18 + 10 * (170 - angle) / 80,
                "hip_offset": 0.0,
                "knee_inward": 0.0,
                "stability": 0.0,
            }
        )
    return result
