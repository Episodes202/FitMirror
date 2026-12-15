'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const L = require('../utils/local-analysis');
const replay = require('../utils/replay');
const progress = require('../utils/progress');

function finished(exercise, view, scenario, created) {
  const e = new L.AnalysisEngine({ exercise, view, target_seconds: 10 });
  L.generateDemo(exercise, view, scenario).forEach((f) => e.processFrame(f));
  return Object.assign(
    {
      id: scenario + created,
      exercise,
      view,
      status: 'finished',
      source: 'camera',
      created_at: created,
    },
    e.finish()
  );
}

test('replay fits every frame inside the canvas and annotates the deepest frame', () => {
  const s = finished('squat', 'side', 'errors', 1),
    cycle = s.cycles[0];
  const plan = replay.layout(cycle, 300, 200);
  assert.ok(plan.frames.length >= 20 && plan.frames.length <= 25);
  plan.frames.forEach((f) =>
    Object.values(f).forEach(([x, y]) => assert.ok(x >= 0 && x <= 300 && y >= 0 && y <= 200))
  );
  assert.equal(plan.angles[plan.deepest], Math.min(...plan.angles));
  const labels = replay.annotation('squat', 'side', cycle, plan);
  assert.deepEqual(
    labels.map((l) => l.text.split(' ')[0]),
    ['膝角', '躯干']
  );
  assert.equal(replay.layout({}, 300, 200), null);
});

test('progress series uses real finished sessions in time order', () => {
  const sessions = [
    finished('squat', 'side', 'errors', 1),
    finished('squat', 'side', 'standard', 2),
    Object.assign(finished('squat', 'side', 'standard', 3), { source: 'demo' }),
  ];
  const depth = progress.series(sessions, 'squat', 'depth');
  assert.deepEqual(
    depth.map((p) => Math.round(p.value)),
    [115, 85]
  );
  const metric = progress.METRICS.squat.find((m) => m.id === 'depth');
  assert.match(progress.summary(depth, metric), /提升 30 °/);
  assert.equal(progress.series(sessions, 'squat', 'clean')[1].value, 100);
  assert.ok(progress.series(sessions, 'squat', 'period')[0].value > 1);
  const plank = progress.series([finished('plank', 'side', 'standard', 1)], 'plank', 'hold');
  assert.ok(plank[0].value > 10);
});
