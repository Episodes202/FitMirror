'use strict';
// Per-repetition skeleton replay for the report page, from the compact
// keypoints the engine stores on each cycle (engine.js packReplay).
const { unpackReplay } = require('./local-analysis/engine');

const EDGES = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
  [27, 31],
  [28, 32],
];

// Frames in canvas pixels, fitted (same scale for all frames) into width x height.
function layout(cycle, width, height, pad) {
  const replay = cycle && cycle.replay,
    frames = unpackReplay(replay);
  if (!frames.length) return null;
  pad = pad == null ? 18 : pad;
  const W = replay.width,
    H = replay.height,
    xs = [],
    ys = [];
  frames.forEach((f) =>
    Object.values(f).forEach(([x, y]) => {
      xs.push(x * W);
      ys.push(y * H);
    })
  );
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  const scale = Math.min(
    (width - 2 * pad) / Math.max(maxX - minX, 1),
    (height - 2 * pad) / Math.max(maxY - minY, 1)
  );
  const ox = (width - (maxX - minX) * scale) / 2,
    oy = (height - (maxY - minY) * scale) / 2;
  const toCanvas = (f) => {
    const out = {};
    Object.keys(f).forEach((j) => {
      out[j] = [ox + (f[j][0] * W - minX) * scale, oy + (f[j][1] * H - minY) * scale];
    });
    return out;
  };
  return {
    frames: frames.map(toCanvas),
    times: replay.times,
    deepest: replay.deepest,
    angles: replay.angles || [],
    trunk: replay.trunk || [],
  };
}

function annotation(exercise, view, cycle, plan) {
  if (!plan) return [];
  const i = plan.deepest,
    side = cycle.side === 'right' ? 1 : 0,
    lines = [];
  if (view !== 'front' && plan.angles[i] != null)
    lines.push({
      joint: (exercise === 'squat' ? 25 : 13) + side,
      text: (exercise === 'squat' ? '膝角 ' : '肘角 ') + Math.round(plan.angles[i]) + '°',
    });
  if (exercise === 'squat' && view !== 'front' && plan.trunk[i] != null)
    lines.push({ joint: 11 + side, text: '躯干 ' + Math.round(plan.trunk[i]) + '°' });
  return lines;
}

function paint(c, plan, index, options) {
  const f = plan.frames[index],
    bad = options.bad,
    deepest = index === plan.deepest;
  c.clearRect(0, 0, options.width, options.height);
  c.fillStyle = '#17332a';
  c.fillRect(0, 0, options.width, options.height);
  // faint trail of the deepest frame for context
  const ghost = plan.frames[plan.deepest];
  c.strokeStyle = 'rgba(255,255,255,.18)';
  c.lineWidth = 3;
  EDGES.forEach(([a, b]) => {
    if (ghost[a] && ghost[b]) {
      c.beginPath();
      c.moveTo(...ghost[a]);
      c.lineTo(...ghost[b]);
      c.stroke();
    }
  });
  c.strokeStyle = bad ? '#FF6B5E' : '#7DE3BC';
  c.fillStyle = bad ? '#FFD9D5' : '#E7FFF6';
  c.lineWidth = 4;
  EDGES.forEach(([a, b]) => {
    if (f[a] && f[b]) {
      c.beginPath();
      c.moveTo(...f[a]);
      c.lineTo(...f[b]);
      c.stroke();
    }
  });
  Object.values(f).forEach((p) => {
    c.beginPath();
    c.arc(p[0], p[1], 3.5, 0, Math.PI * 2);
    c.fill();
  });
  if (deepest) {
    c.font = '13px sans-serif';
    c.fillStyle = '#FFD166';
    (options.labels || []).forEach((l) => {
      const p = f[l.joint];
      if (p) {
        c.beginPath();
        c.arc(p[0], p[1], 8, 0, Math.PI * 2);
        c.strokeStyle = '#FFD166';
        c.lineWidth = 2;
        c.stroke();
        c.fillText(l.text, p[0] + 12, p[1] - 6);
      }
    });
    c.fillText('最低点', 10, 20);
  }
}

module.exports = { layout, annotation, paint, EDGES };
