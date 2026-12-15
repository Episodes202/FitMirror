'use strict';
// Semi-transparent "standard movement" skeleton drawn next to the user's.
// Squat (side): posed at the user's current knee angle with the trunk / shin
// tilt correct EC3D squatters had at that depth (utils/shadow-template.js),
// built from the user's own segment lengths and anchored at their ankle, so it
// moves with them. Squat (front): knees over the feet. Push-up / plank:
// synthetic straight shoulder-ankle line. Returns normalized landmarks (33
// slots, null where nothing is drawn).
const TEMPLATE = require('./shadow-template');
const RAD = Math.PI / 180;

function lookup(knee) {
  const k = Math.max(TEMPLATE[0].knee, Math.min(TEMPLATE[TEMPLATE.length - 1].knee, knee));
  for (let i = 1; i < TEMPLATE.length; i++) {
    const a = TEMPLATE[i - 1],
      b = TEMPLATE[i];
    if (k <= b.knee) {
      const w = (k - a.knee) / (b.knee - a.knee || 1);
      return { trunk: a.trunk + w * (b.trunk - a.trunk), shin: a.shin + w * (b.shin - a.shin) };
    }
  }
  const last = TEMPLATE[TEMPLATE.length - 1];
  return { trunk: last.trunk, shin: last.shin };
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const usable = (p) =>
  p &&
  Number.isFinite(p.x) &&
  Number.isFinite(p.y) &&
  (p.visibility == null || p.visibility >= 0.35);

function squatSide(px, side, facing, kneeAngle) {
  const o = side === 'right' ? 1 : 0,
    shoulder = px[11 + o],
    hip = px[23 + o],
    knee = px[25 + o],
    ankle = px[27 + o];
  const shinLen = dist(knee, ankle),
    thighLen = dist(hip, knee),
    torsoLen = dist(shoulder, hip);
  const { trunk, shin } = lookup(kneeAngle),
    d = facing;
  const K = [
    ankle[0] + d * shinLen * Math.sin(shin * RAD),
    ankle[1] - shinLen * Math.cos(shin * RAD),
  ];
  const u = [(ankle[0] - K[0]) / shinLen, (ankle[1] - K[1]) / shinLen],
    k = kneeAngle * RAD;
  const rotate = (t) => [
    u[0] * Math.cos(t) - u[1] * Math.sin(t),
    u[0] * Math.sin(t) + u[1] * Math.cos(t),
  ];
  const a = rotate(k),
    b = rotate(-k),
    v = d * a[0] <= d * b[0] ? a : b; // thigh goes back from the knee
  const H = [K[0] + thighLen * v[0], K[1] + thighLen * v[1]];
  const S = [H[0] + d * torsoLen * Math.sin(trunk * RAD), H[1] - torsoLen * Math.cos(trunk * RAD)];
  const arm = 0.55 * torsoLen,
    E = [S[0] + d * arm * 0.95, S[1] + arm * 0.3],
    W = [E[0] + d * arm, E[1] - arm * 0.05];
  const N = [
    S[0] + d * 0.12 * torsoLen + d * 0.35 * torsoLen * Math.sin(trunk * RAD),
    S[1] - 0.35 * torsoLen * Math.cos(trunk * RAD),
  ];
  const out = {
    0: N,
    [11 + o]: S,
    [13 + o]: E,
    [15 + o]: W,
    [23 + o]: H,
    [25 + o]: K,
    [27 + o]: ankle,
  };
  if (px[31 + o]) out[31 + o] = px[31 + o];
  return out;
}

function squatFront(px) {
  const out = {};
  [0, 1].forEach((o) => {
    const hip = px[23 + o],
      knee = px[25 + o],
      ankle = px[27 + o],
      toe = px[31 + o] || ankle;
    out[23 + o] = hip;
    out[27 + o] = ankle;
    out[25 + o] = [(ankle[0] + toe[0]) / 2, knee[1]]; // knee tracks over the foot
  });
  out[11] = px[11];
  out[12] = px[12];
  return out;
}

function straightLine(px, side) {
  const o = side === 'right' ? 1 : 0,
    shoulder = px[11 + o],
    hip = px[23 + o],
    knee = px[25 + o],
    ankle = px[27 + o];
  const dx = ankle[0] - shoulder[0],
    dy = ankle[1] - shoulder[1],
    len2 = dx * dx + dy * dy || 1;
  const along = (p) => {
    const t = ((p[0] - shoulder[0]) * dx + (p[1] - shoulder[1]) * dy) / len2;
    return [shoulder[0] + t * dx, shoulder[1] + t * dy];
  };
  return {
    [11 + o]: shoulder,
    [13 + o]: px[13 + o],
    [15 + o]: px[15 + o],
    [23 + o]: along(hip),
    [25 + o]: along(knee),
    [27 + o]: ankle,
  };
}

// landmarks: 33 normalized points; features: engine result features (side, knee_angle).
function shadowPose(exercise, view, landmarks, width, height, features, state) {
  if (!Array.isArray(landmarks) || landmarks.length !== 33 || !features) return null;
  const side = features.side === 'right' ? 'right' : 'left',
    o = side === 'right' ? 1 : 0;
  const need =
    view === 'front' ? [11, 12, 23, 24, 25, 26, 27, 28] : [11 + o, 23 + o, 25 + o, 27 + o];
  if (!need.every((i) => usable(landmarks[i]))) return null;
  const px = landmarks.map((p) => (usable(p) ? [p.x * width, p.y * height] : null));
  let out;
  if (exercise === 'squat' && view === 'side') {
    if (!Number.isFinite(features.knee_angle)) return null;
    const ankle = px[27 + o],
      toe = px[31 + o],
      knee = px[25 + o];
    let facing =
      toe && Math.abs(toe[0] - ankle[0]) > 2
        ? Math.sign(toe[0] - ankle[0])
        : Math.abs(knee[0] - ankle[0]) > 4
          ? Math.sign(knee[0] - ankle[0])
          : 0;
    if (state) {
      if (facing) state.facing = facing;
      else facing = state.facing || 1;
    }
    out = squatSide(px, side, facing || 1, Math.min(178, features.knee_angle));
  } else if (exercise === 'squat') out = squatFront(px);
  else out = straightLine(px, side);
  const result = new Array(33).fill(null);
  Object.keys(out).forEach((i) => {
    const p = out[i];
    if (p) result[i] = { x: p[0] / width, y: p[1] / height, visibility: 1 };
  });
  return result;
}

module.exports = { shadowPose, lookup };
