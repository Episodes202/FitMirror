'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../utils/local-analysis');
const live = require('../utils/live-coach');
const { shadowPose } = require('../utils/shadow');

function run(exercise, view, scenario, clock) {
  const engine = new L.AnalysisEngine({ exercise, view, target_seconds: 10 });
  const coach = live.create({ exercise, target: 10, now: () => clock.t });
  const out = [];
  L.generateDemo(exercise, view, scenario).forEach((frame) => {
    clock.t = frame.timestamp;
    const result = engine.processFrame(frame);
    out.push({
      result,
      frame,
      coach: coach.update(result, frame.landmarks, frame.width / frame.height),
    });
  });
  return out;
}

test('each completed rep is counted aloud with a standard / shallow verdict', () => {
  const good = run('squat', 'side', 'standard', { t: 0 }).flatMap((o) => o.coach.speech);
  assert.deepEqual(
    good.filter((k) => /^n\d+$/.test(k)),
    ['n1', 'n2', 'n3', 'n4', 'n5']
  );
  assert.equal(good.filter((k) => k === 'standard').length, 5);
  const bad = run('squat', 'side', 'errors', { t: 0 }).flatMap((o) => o.coach.speech);
  assert.equal(bad.filter((k) => k === 'shallow').length, 5);
});

test('posture cues mark the right joints, draw a guide and are rate-limited', () => {
  const frames = run('squat', 'front', 'errors', { t: 0 });
  const flagged = frames.filter((o) => o.coach.overlay.highlight.length);
  assert.ok(flagged.length);
  assert.deepEqual(flagged[0].coach.overlay.highlight, [25, 26]);
  assert.ok(flagged[0].coach.overlay.guides.length === 2, 'one toe line per foot');
  assert.equal(flagged[0].coach.tip, '膝盖向外，对准脚尖');
  const said = frames.flatMap((o) => o.coach.speech).filter((k) => k === 'knees_out');
  const span = (frames[frames.length - 1].frame.timestamp - frames[0].frame.timestamp) / 1000;
  assert.ok(said.length >= 1 && said.length <= Math.ceil(span / 4) + 1, 'at most one cue per 4 s');
});

test('plank announces every 10 s and the target', () => {
  const said = run('plank', 'side', 'standard', { t: 0 }).flatMap((o) => o.coach.speech);
  assert.ok(said.includes('s10') && said.includes('target_done'));
});

test('squat shadow keeps the user segment lengths, matches the knee angle and stands on the ankle', () => {
  const frame = L.generateDemo('squat', 'side', 'standard')[40],
    W = frame.width,
    H = frame.height;
  const lm = frame.landmarks,
    P = (i) => [lm[i].x * W, lm[i].y * H];
  const knee = L.angle(P(23), P(25), P(27));
  const s = shadowPose('squat', 'side', lm, W, H, { side: 'left', knee_angle: knee }, {});
  const S = (i) => [s[i].x * W, s[i].y * H],
    d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  assert.ok(Math.abs(d(S(25), S(27)) - d(P(25), P(27))) < 0.5);
  assert.ok(Math.abs(d(S(23), S(25)) - d(P(23), P(25))) < 0.5);
  assert.ok(Math.abs(L.angle(S(23), S(25), S(27)) - knee) < 0.5);
  assert.deepEqual(S(27).map(Math.round), P(27).map(Math.round));
});

test('plank / push-up shadow puts hip and knee on the shoulder-ankle line', () => {
  const frame = L.generateDemo('plank', 'side', 'plank_sag')[100],
    W = frame.width,
    H = frame.height;
  const s = shadowPose('plank', 'side', frame.landmarks, W, H, { side: 'left' }, {});
  const S = (i) => [s[i].x * W, s[i].y * H];
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  assert.ok(Math.abs(cross(S(11), S(27), S(23))) < 1 && Math.abs(cross(S(11), S(27), S(25))) < 1);
});

test('every voice key has a bundled clip', () => {
  const dir = path.join(__dirname, '../assets/voice');
  Object.keys(live.CLIPS).forEach((k) => assert.ok(fs.existsSync(path.join(dir, k + '.m4a')), k));
  Object.values(live.CUES).forEach((c) => assert.ok(live.CLIPS[c.voice], c.voice));
});
