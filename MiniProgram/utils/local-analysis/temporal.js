'use strict';
const { round, mean } = require('./common');

class OneEuro {
  constructor(options) {
    const p = options || {};
    this.minCutoff = p.minCutoff == null ? 1.4 : p.minCutoff;
    this.beta = p.beta == null ? 0.03 : p.beta;
    this.derivativeCutoff = p.derivativeCutoff == null ? 1 : p.derivativeCutoff;
    this.x = this.raw = this.dx = this.t = null;
  }
  alpha(cutoff, dt) {
    return 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
  }
  filter(value, timestamp) {
    if (this.t == null) {
      this.x = this.raw = value;
      this.dx = 0;
      this.t = timestamp;
      return value;
    }
    const dt = timestamp - this.t;
    if (dt <= 0) return this.x;
    const derivative = (value - this.raw) / dt;
    let a = this.alpha(this.derivativeCutoff, dt);
    this.dx = a * derivative + (1 - a) * this.dx;
    a = this.alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt);
    this.x = a * value + (1 - a) * this.x;
    this.raw = value;
    this.t = timestamp;
    return this.x;
  }
}

function uniformPoints(points, limit) {
  limit = limit == null ? 60 : limit;
  if (points.length <= limit) return points;
  const start = points[0].time,
    end = points[points.length - 1].time,
    indices = [];
  let cursor = 0;
  for (let i = 0; i < limit; i++) {
    const target = start + ((end - start) * i) / (limit - 1);
    while (
      cursor + 1 < points.length &&
      Math.abs(points[cursor + 1].time - target) < Math.abs(points[cursor].time - target)
    )
      cursor++;
    if (!indices.length || indices[indices.length - 1] !== cursor) indices.push(cursor);
  }
  return indices.map((i) => points[i]);
}

function phaseDtw(observations, reference, scales, weights, band) {
  band = band == null ? 0.2 : band;
  const left = uniformPoints(observations),
    right = uniformPoints(reference),
    keys = Object.keys(scales);
  if (left.length < 2 || right.length < 2 || !keys.length)
    return { valid: false, reason: 'insufficient_phase_samples', distance: null };
  if (!weights) {
    weights = {};
    keys.forEach((k) => {
      weights[k] = 1 / keys.length;
    });
  }
  const n = left.length,
    m = right.length;
  const costs = Array.from({ length: n + 1 }, () => Array(m + 1).fill(Infinity));
  const previous = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null));
  costs[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (Math.abs((i - 1) / (n - 1) - (j - 1) / (m - 1)) > band + 1e-9) continue;
      const local = keys.reduce(
        (sum, k) =>
          sum +
          ((weights[k] == null ? 1 : weights[k]) * Math.abs(left[i - 1][k] - right[j - 1][k])) /
            scales[k],
        0
      );
      const candidates = [
        [i - 1, j - 1],
        [i - 1, j],
        [i, j - 1],
      ];
      let best = Infinity,
        parent = null;
      candidates.forEach((p) => {
        if (costs[p[0]][p[1]] < best) {
          best = costs[p[0]][p[1]];
          parent = p;
        }
      });
      if (Number.isFinite(best)) {
        costs[i][j] = best + local;
        previous[i][j] = parent;
      }
    }
  }
  if (!Number.isFinite(costs[n][m]))
    return { valid: false, reason: 'no_alignment_path', distance: null, band };
  const path = [];
  let current = [n, m];
  while (current[0] || current[1]) {
    path.push([current[0] - 1, current[1] - 1]);
    current = previous[current[0]][current[1]];
  }
  path.reverse();
  const residuals = {};
  keys.forEach((k) => {
    const values = path.map(([i, j]) => left[i][k] - right[j][k]);
    let worst = 0;
    values.forEach((v, index) => {
      if (Math.abs(v) > Math.abs(values[worst])) worst = index;
    });
    residuals[k] = {
      mean_signed: round(mean(values)),
      mean_absolute: round(mean(values.map(Math.abs))),
      max_absolute: round(Math.abs(values[worst])),
      worst_time: left[path[worst][0]].time,
      scale: scales[k],
    };
  });
  const indices = Array.from(new Set(path.map((p) => p[0]))).sort((a, b) => a - b);
  const residualTrace = indices.map((i) => {
    const matched = path.filter((p) => p[0] === i).map((p) => p[1]),
      point = { time: left[i].time };
    keys.forEach((k) => {
      point[k] = mean(matched.map((j) => left[i][k] - right[j][k]));
    });
    return point;
  });
  return {
    valid: true,
    distance: round(costs[n][m] / path.length),
    path_length: path.length,
    observed_points: n,
    reference_points: m,
    band,
    residuals,
    matched_times: path.map(([i, j]) => [left[i].time, right[j].time]),
    residual_trace: residualTrace,
    review_status: 'provisional',
  };
}

function referenceTemplate(exercise, view, phase) {
  // Explicit engineering reference; not collected or coach-approved human motion.
  return Array.from({ length: 30 }, (_, i) => {
    const p = i / 29,
      angle = phase === 'descent' ? 158 - 68 * p : phase === 'ascent' ? 95 + 75 * p : 90;
    return {
      time: p,
      angle,
      trunk_tilt: 18 + (10 * (170 - angle)) / 80,
      hip_offset: 0,
      knee_inward: 0,
      stability: 0,
    };
  });
}
module.exports = { OneEuro, uniformPoints, phaseDtw, referenceTemplate };
