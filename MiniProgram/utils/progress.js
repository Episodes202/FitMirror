'use strict';
// Progress series across sessions for the history page chart.
const METRICS = {
  squat: [
    { id: 'depth', name: '底部膝角', unit: '°', lowerBetter: true, note: '越低越深（侧面机位）' },
    { id: 'period', name: '单次用时', unit: '秒', note: '每次动作开始到下一次开始' },
    { id: 'clean', name: '标准动作比例', unit: '%', note: '无姿态提示的完整动作占比' },
    { id: 'reps', name: '完成次数', unit: '次' },
  ],
  pushup: [
    { id: 'depth', name: '底部肘角', unit: '°', lowerBetter: true, note: '越低下得越深' },
    { id: 'period', name: '单次用时', unit: '秒' },
    { id: 'clean', name: '标准动作比例', unit: '%' },
    { id: 'reps', name: '完成次数', unit: '次' },
  ],
  plank: [
    { id: 'hold', name: '有效保持时间', unit: '秒' },
    { id: 'share', name: '姿态有效占比', unit: '%', note: '有效保持 / 总时长' },
  ],
};

function median(v) {
  if (!v.length) return null;
  const s = v.slice().sort((a, b) => a - b),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function value(session, metric) {
  const s = session.summary || {},
    m = session.metrics || {},
    cycles = session.cycles || [];
  if (metric === 'depth')
    return session.exercise === 'squat'
      ? session.view === 'side'
        ? m.min_knee_angle
        : null
      : m.min_elbow_angle;
  if (metric === 'period') {
    const starts = cycles
      .filter((c) => c.complete && c.start_time != null)
      .map((c) => c.start_time);
    return median(
      starts
        .slice(1)
        .map((t, i) => t - starts[i])
        .filter((p) => p > 0 && p < 10)
    );
  }
  if (metric === 'clean') return s.reps ? (100 * (s.acceptable_cycles || 0)) / s.reps : null;
  if (metric === 'reps') return s.reps;
  if (metric === 'hold') return s.hold_seconds;
  if (metric === 'share')
    return s.duration_seconds ? (100 * (s.hold_seconds || 0)) / s.duration_seconds : null;
  return null;
}

// Oldest first, real finished sessions only, at most `limit` points.
function series(sessions, exercise, metric, limit) {
  return (sessions || [])
    .filter(
      (s) =>
        s.exercise === exercise &&
        s.source !== 'demo' &&
        (s.status === 'finished' || s.status === 'completed') &&
        s.summary
    )
    .sort((a, b) => (a.created_at || 0) - (b.created_at || 0))
    .map((s) => ({ id: s.id, time: s.created_at, value: value(s, metric) }))
    .filter((p) => p.value != null && isFinite(p.value))
    .slice(-(limit || 20));
}

function draw(c, points, metric, width, height) {
  c.clearRect(0, 0, width, height);
  const left = 40,
    right = 12,
    top = 14,
    bottom = 24,
    w = width - left - right,
    h = height - top - bottom;
  const values = points.map((p) => p.value),
    lo = Math.min(...values),
    hi = Math.max(...values),
    span = hi - lo || Math.max(1, Math.abs(hi) * 0.1);
  const min = lo - span * 0.15,
    max = hi + span * 0.15;
  // lower-is-better metrics are drawn inverted so "up" always means better
  const y = (v) =>
    metric.lowerBetter ? top + ((v - min) / (max - min)) * h : top + ((max - v) / (max - min)) * h;
  const x = (i) => left + (points.length === 1 ? w / 2 : (i * w) / (points.length - 1));
  c.strokeStyle = '#E6EDE8';
  c.lineWidth = 1;
  c.fillStyle = '#8A9B90';
  c.font = '10px sans-serif';
  [min + (max - min) * 0.15, (min + max) / 2, max - (max - min) * 0.15].forEach((v) => {
    c.beginPath();
    c.moveTo(left, y(v));
    c.lineTo(width - right, y(v));
    c.stroke();
    c.fillText(String(Math.round(v * 10) / 10), 4, y(v) + 3);
  });
  c.strokeStyle = '#1F775E';
  c.lineWidth = 2.5;
  c.beginPath();
  points.forEach((p, i) => (i ? c.lineTo(x(i), y(p.value)) : c.moveTo(x(i), y(p.value))));
  c.stroke();
  c.fillStyle = '#1F775E';
  points.forEach((p, i) => {
    c.beginPath();
    c.arc(x(i), y(p.value), i === points.length - 1 ? 4.5 : 3, 0, Math.PI * 2);
    c.fill();
  });
  c.fillStyle = '#8A9B90';
  c.fillText('第 1 次', left, height - 6);
  if (points.length > 1) c.fillText('第 ' + points.length + ' 次', width - right - 40, height - 6);
}

function summary(points, metric) {
  if (points.length < 2) return points.length ? '再训练几次就能看到变化趋势。' : '';
  const first = points[0].value,
    last = points[points.length - 1].value,
    delta = last - first;
  const better = metric.lowerBetter ? delta < 0 : delta > 0,
    d = Math.round(Math.abs(delta) * 10) / 10;
  if (d === 0) return '与第一次相比基本持平。';
  return '与第一次相比' + (better ? '提升' : '下降') + ' ' + d + ' ' + metric.unit + '。';
}

module.exports = { METRICS, series, value, draw, summary };
