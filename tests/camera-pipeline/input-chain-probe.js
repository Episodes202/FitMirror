'use strict';
/* Independent diagnostic inputs. These are synthetic boundaries, not human validation. */
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const { AnalysisEngine } = require('../../MiniProgram/utils/local-analysis/engine');
const { generateDemo } = require('../../MiniProgram/utils/local-analysis/fixtures');
const pose = require('../../MiniProgram/utils/local-pose');
function evaluate(view, { wide = false, stride = 1, mapped = false, score = 0.98 } = {}) {
  const engine = new AnalysisEngine({ exercise: 'squat', view });
  let valid = 0,
    initialKnee = null;
  const frames = generateDemo('squat', view, 'standard');
  for (let i = 0; i < frames.length; i += stride) {
    const frame = JSON.parse(JSON.stringify(frames[i]));
    if (wide)
      for (const [offset, sign] of [
        [0, -1],
        [1, 1],
      ])
        for (const index of [25, 27]) frame.landmarks[index + offset].x = (360 + sign * 120) / 720;
    if (mapped) {
      const anchor = {
        score,
        confidence: Array(23).fill(0.98),
        points: Array.from({ length: 23 }, () => ({ x: 0.5, y: 0.5 })),
      };
      for (const [vk, index] of pose.BODY_MAP)
        anchor.points[vk] = { x: frame.landmarks[index].x, y: frame.landmarks[index].y };
      frame.landmarks = pose.mapAnchor(anchor);
    }
    const result = engine.processFrame(frame);
    valid += Number(result.quality.valid);
    if (i === 0) initialKnee = result.features.knee_angle;
  }
  const report = engine.finish();
  return {
    view,
    wide,
    stride,
    nominal_fps: 20 / stride,
    mapped,
    score,
    reps: report.summary.reps,
    partial: report.summary.partial_reps,
    valid_frames: valid,
    frames: report.summary.frames,
    initial_knee: initialKnee == null ? null : initialKnee,
    front_reference: engine.front_reference == null ? null : engine.front_reference,
    phases: [...new Set(report.state_log.map((item) => item.to))],
  };
}
const cases = [
  evaluate('side'),
  evaluate('front'),
  evaluate('front', { wide: true }),
  evaluate('side', { mapped: true }),
  evaluate('front', { mapped: true }),
  evaluate('side', { stride: 14 }),
  evaluate('side', { mapped: true, score: 0.54 }),
];
assert.equal(cases[0].reps, 5);
assert.equal(cases[1].reps, 5);
assert.equal(cases[3].reps, cases[0].reps);
assert.equal(cases[4].reps, cases[1].reps);
const sources = [
  'MiniProgram/utils/local-analysis/engine.js',
  'MiniProgram/utils/local-analysis/fixtures.js',
  'MiniProgram/utils/local-pose.js',
];
const source_sha256 = Object.fromEntries(
  sources.map((file) => [
    file,
    crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(root, file)))
      .digest('hex'),
  ])
);
console.log(
  JSON.stringify(
    {
      recorded_at_utc: new Date().toISOString(),
      scope:
        'Synthetic diagnostic of coordinate mapping and sample timing. Not camera/model/human accuracy acceptance.',
      invariants_checked: [
        'high-confidence direct baseline 5 repetitions',
        'body23 to 33-slot mapping preserves both baseline counts',
      ],
      source_sha256,
      cases,
    },
    null,
    2
  )
);
