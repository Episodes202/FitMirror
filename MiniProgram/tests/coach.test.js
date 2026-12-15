'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const L = require('../utils/local-analysis');
const coach = require('../utils/coach');
const { norms } = require('../utils/coach-norms');

function session(exercise, view, scenario, extra) {
  const engine = new L.AnalysisEngine(
    Object.assign({ exercise, view, target_reps: 5, target_seconds: 10 }, extra)
  );
  L.generateDemo(exercise, view, scenario).forEach((frame) => engine.processFrame(frame));
  return Object.assign(
    {
      id: exercise + view + scenario,
      exercise,
      view,
      status: 'finished',
      source: 'camera',
      created_at: 1000,
    },
    engine.finish()
  );
}

test('squat with depth and trunk errors puts those first and flags every rep', () => {
  const c = coach.build(session('squat', 'side', 'errors'), []);
  assert.equal(c.verdict.tone, 'bad');
  assert.deepEqual(
    c.priorities
      .slice(0, 2)
      .map((p) => p.key)
      .sort(),
    ['squat_depth', 'squat_trunk_lean']
  );
  assert.ok(c.priorities.every((p) => p.cues.length && p.title && p.why));
  assert.equal(c.reps.length, 5);
  assert.ok(c.reps.every((r) => r.flags.includes('偏浅') && r.tone === 'warn'));
  assert.equal(c.plan.title, '质量优先');
});

test('reference wording says a shallow squat is shallower than most correct samples', () => {
  const c = coach.build(session('squat', 'side', 'standard'), []);
  const depth = c.references.find((r) => r.name.startsWith('底部膝角'));
  assert.equal(depth.you, '85°');
  assert.match(depth.note, /比超过 90%的标准深蹲样本浅/);
  assert.equal(
    coach.rank(norms.squat.min_knee_angle.correct.p50, norms.squat.min_knee_angle.correct),
    0.5
  );
});

test('front view coaches knee tracking and defers depth to the side camera', () => {
  const c = coach.build(session('squat', 'front', 'errors'), []);
  assert.equal(c.priorities[0].key, 'squat_knee_valgus');
  assert.ok(!c.references.some((r) => r.name.startsWith('底部膝角')));
  assert.ok(c.findings.some((f) => f.title === '深度请用侧面复测'));
});

test('2-for-2: volume goes up only after two sessions beat the target by two reps', () => {
  const now = session('squat', 'side', 'mixed');
  now.summary = Object.assign({}, now.summary, {
    reps: 7,
    target_reps: 5,
    target_achieved: true,
    acceptable_cycles: 7,
    partial_reps: 0,
  });
  now.created_at = 2000;
  const previous = {
    id: 'p',
    exercise: 'squat',
    view: 'side',
    status: 'finished',
    source: 'camera',
    created_at: 1000,
    summary: { reps: 7, target_reps: 5 },
  };
  assert.equal(coach.build(now, [previous]).plan.title, '可以加量了');
  assert.equal(coach.build(now, []).plan.title, '巩固当前目标');
  assert.equal(
    coach.build(now, [Object.assign({}, previous, { source: 'demo' })]).plan.title,
    '巩固当前目标',
    'demo sessions never count as history'
  );
  assert.ok(coach.build(now, [previous]).plan.items.every((i) => i.label && i.value));
});

test('plank: recovering toward the line is not reported as hips rising', () => {
  const c = coach.build(session('plank', 'side', 'plank_sag'), []);
  assert.ok(c.timeline.length >= 2);
  assert.ok(!c.findings.some((f) => f.title === '后段臀部抬高'));
  const sagging = session('plank', 'side', 'standard');
  sagging.timeline = [
    { start: 0, end: 5, hip_offset: 0, samples: 50 },
    { start: 5, end: 10, hip_offset: -0.03, samples: 50 },
    { start: 10, end: 15, hip_offset: -0.07, samples: 50 },
  ];
  assert.ok(coach.build(sagging, []).findings.some((f) => f.title === '后段腰部下沉'));
});

test('push-up errors coach depth and hip line with concrete drills', () => {
  const c = coach.build(session('pushup', 'side', 'errors'), []);
  const keys = c.priorities.map((p) => p.key);
  assert.ok(keys.includes('pushup_depth') && keys.includes('pushup_hip_sag'));
  assert.ok(c.priorities.find((p) => p.key === 'pushup_depth').easier.includes('上斜'));
});

test('sessions without per-rep profiles (cloud / older records) still get advice', () => {
  const s = session('squat', 'side', 'errors');
  s.cycles = s.cycles.map((c) => {
    const copy = Object.assign({}, c);
    delete copy.profile;
    return copy;
  });
  const c = coach.build(s, []);
  assert.ok(c.priorities.length && c.plan);
  assert.equal(coach.build({ exercise: 'squat' }, []), null);
});

test('low coverage asks to fix the camera first', () => {
  const s = session('squat', 'side', 'standard');
  s.summary = Object.assign({}, s.summary, { coverage: 0.5 });
  assert.equal(coach.build(s, []).priorities[0].key, 'setup');
});

test('generated norms are ordered percentile bands', () => {
  const bands = [];
  const walk = (o) =>
    Object.values(o).forEach((v) => {
      if (v && typeof v === 'object') {
        if ('p50' in v && 'n' in v) bands.push(v);
        else walk(v);
      }
    });
  walk(norms);
  assert.ok(bands.length >= 10);
  bands.forEach((b) =>
    assert.ok(b.p10 <= b.p25 && b.p25 <= b.p50 && b.p50 <= b.p75 && b.p75 <= b.p90 && b.n >= 5)
  );
});
