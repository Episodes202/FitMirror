'use strict';
// Realistic camera dimensions/cadences and anatomical proportion stress tests.
// Coordinates are SYNTHETIC (including the frozen Python fixtures), not recorded
// users or evidence of VisionKit model accuracy. Every input traverses the actual
// official-body23 mapper and the shipping local analysis engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  zlib = require('node:zlib'),
  path = require('node:path');
const local = require('../../MiniProgram/utils/local-analysis');
const pose = require('../../MiniProgram/utils/local-pose');
const reference = JSON.parse(
  zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'python_reference.json.gz')))
);
const dimensions = [
  [320, 568],
  [240, 320],
  [1280, 720],
  [1080, 1920],
];
const copy = (value) => JSON.parse(JSON.stringify(value));
function cameraFrame(frame, width = 320, height = 568, options = {}) {
  const points = frame.landmarks.map((p) => ({
    ...p,
    x: p.x * frame.width,
    y: p.y * frame.height,
  }));
  if (options.stance)
    for (const [offset, sign] of [
      [0, -1],
      [1, 1],
    ]) {
      points[25 + offset].x = points[27 + offset].x = frame.width / 2 + sign * options.stance;
    }
  if (options.torsoScale)
    for (const offset of [0, 1]) {
      points[11 + offset].x =
        points[23 + offset].x +
        options.torsoScale * (points[11 + offset].x - points[23 + offset].x);
      points[11 + offset].y =
        points[23 + offset].y +
        options.torsoScale * (points[11 + offset].y - points[23 + offset].y);
    }
  const scale = Math.min(width / frame.width, height / frame.height),
    ox = (width - frame.width * scale) / 2,
    oy = (height - frame.height * scale) / 2;
  const body = {
    type: 5,
    score: 0.98,
    points: Array.from({ length: 23 }, () => ({ x: 0, y: 0 })),
    confidence: Array(23).fill(0),
  };
  for (const [vk, mp] of pose.BODY_MAP) {
    body.points[vk] = {
      x: (points[mp].x * scale + ox) / width,
      y: (points[mp].y * scale + oy) / height,
    };
    body.confidence[vk] = points[mp].visibility;
  }
  return {
    ...frame,
    width,
    height,
    landmarks: pose.mapAnchor(body),
    synthetic: true,
    pose_source: pose.POSE_SOURCE,
  };
}
function stepFrame(angle, timestamp, view = 'side', dims = dimensions[0]) {
  return cameraFrame(
    { timestamp, width: 720, height: 900, landmarks: local.poseLandmarks('squat', angle, view) },
    ...dims
  );
}
function steps(engine, blocks, interval = 500, start = 0, view = 'side') {
  const results = [];
  let timestamp = start;
  for (const [angle, count] of blocks)
    for (let i = 0; i < count; i++) {
      results.push(engine.processFrame(stepFrame(angle, timestamp, view)));
      timestamp += interval;
    }
  return { results, next: timestamp };
}

test('2 FPS observed descent/bottom confirmation is retained and counts only after full recovery', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat' });
  const down = steps(engine, [
    [175, 2],
    [85, 3],
  ]);
  assert.equal(down.results.at(-1).phase, 'bottom');
  assert.equal(down.results.at(-1).reps, 0);
  assert.equal(down.results.at(-1).counting.reason, 'bottom_confirmed_waiting_rise');
  const up = steps(engine, [[175, 2]], 500, down.next);
  assert.equal(up.results[0].reps, 0);
  assert.equal(up.results.at(-1).reps, 1);
  const report = engine.finish();
  assert.equal(report.summary.partial_reps, 0);
  assert.deepEqual(
    report.state_log.map((s) => s.to),
    ['ready', 'descent', 'bottom', 'ascent', 'recovery', 'ready']
  );
  assert.ok(report.cycles[0].complete && report.cycles[0].end_time > report.cycles[0].start_time);
});

test('direction observed at a step remains valid when the confirmation frame is stationary', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', method: 'no_smoothing' });
  const down = steps(
    engine,
    [
      [175, 5],
      [85, 5],
    ],
    200
  );
  assert.equal(down.results.at(-1).phase, 'bottom');
  assert.equal(engine.reps, 0);
  const up = steps(engine, [[175, 5]], 200, down.next);
  assert.equal(up.results.at(-1).reps, 1);
  assert.deepEqual(
    engine.state_log.map((s) => s.to),
    ['ready', 'descent', 'bottom', 'ascent', 'recovery', 'ready']
  );
});

for (const view of ['side', 'front'])
  for (const fps of [2, 3, 5, 10, 15, 30]) {
    test(`Python fixed standard input through VK23 at ${fps} FPS/${view} counts five across four camera aspect ratios`, () => {
      const source = reference.cases.find((c) => c.id === `squat-${view}-standard`).frames;
      for (const dims of dimensions) {
        const engine = new local.AnalysisEngine({ exercise: 'squat', view });
        for (let i = 0; i / fps <= source.at(-1).timestamp / 1000; i++) {
          const t = i / fps,
            sample = source[Math.min(source.length - 1, Math.round(t * 20))];
          const result = engine.processFrame({
            ...cameraFrame(sample, ...dims),
            timestamp: 1791903600000 + Math.round(t * 1000),
          });
          assert.equal(
            result.quality.valid,
            true,
            JSON.stringify({ view, fps, dims, reason: result.quality.reason })
          );
        }
        const report = engine.finish();
        assert.equal(report.summary.reps, 5, JSON.stringify({ view, fps, dims }));
        assert.equal(report.summary.partial_reps, 0);
        assert.equal(report.summary.coverage, 1);
        assert.ok(report.cycles.every((c) => c.complete && c.duration_seconds > 0));
      }
    });
  }

for (const [stance, torsoScale] of [
  [120, 1],
  [150, 1],
  [120, 1.4],
]) {
  test(`frontal standing reference accepts wide stance ${stance} and torso scale ${torsoScale}`, () => {
    const source = reference.cases.find((c) => c.id === 'squat-front-standard').frames;
    const engine = new local.AnalysisEngine({ exercise: 'squat', view: 'front' });
    const first = engine.processFrame(cameraFrame(source[0], 320, 568, { stance, torsoScale }));
    assert.equal(first.quality.valid, true);
    assert.ok(first.features.knee_angle < 168 && first.features.knee_angle >= 150);
    assert.notEqual(engine.front_reference, null);
    for (const frame of source.slice(1))
      engine.processFrame(cameraFrame(frame, 320, 568, { stance, torsoScale }));
    const report = engine.finish();
    assert.equal(report.summary.reps, 5);
    assert.equal(report.summary.coverage, 1);
  });
}

test('starting at the bottom cannot establish frontal neutral or invent a repetition', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', view: 'front' });
  const down = steps(engine, [[85, 15]], 200, 0, 'front');
  assert.equal(engine.front_reference, null);
  assert.equal(engine.reps, 0);
  assert.equal(engine.current, null);
  assert.equal(down.results.at(-1).counting.reason, 'standing_reference_required');
  const up = steps(engine, [[175, 5]], 200, down.next, 'front');
  assert.equal(up.results.at(-1).phase, 'ready');
  assert.equal(engine.reps, 0);
  steps(
    engine,
    [
      [85, 5],
      [175, 5],
    ],
    200,
    up.next,
    'front'
  );
  assert.equal(engine.finish().summary.reps, 1);
});

test('bottom-only, a one-frame excursion and shallow recovery never count as full squats', () => {
  let engine = new local.AnalysisEngine({ exercise: 'squat' });
  steps(
    engine,
    [
      [175, 5],
      [85, 20],
    ],
    200
  );
  let report = engine.finish();
  assert.equal(report.summary.reps, 0);
  assert.equal(report.summary.partial_reps, 1);
  engine = new local.AnalysisEngine({ exercise: 'squat', method: 'no_smoothing' });
  steps(
    engine,
    [
      [175, 8],
      [85, 1],
      [175, 8],
    ],
    50
  );
  assert.equal(engine.finish().summary.reps, 0);
  engine = new local.AnalysisEngine({ exercise: 'squat' });
  steps(
    engine,
    [
      [175, 5],
      [140, 6],
      [175, 5],
    ],
    200
  );
  report = engine.finish();
  assert.equal(report.summary.reps, 0);
  assert.equal(report.summary.partial_reps, 1);
});

test('one weak required joint is explicit even if mean confidence exceeds 80 percent', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat' }),
    frame = stepFrame(175, 0);
  frame.landmarks[27].visibility = frame.landmarks[28].visibility = 0.3;
  const result = engine.processFrame(frame);
  assert.equal(result.quality.valid, false);
  assert.ok(result.quality.score > 0.8);
  assert.equal(result.quality.minimum_score, 0.3);
  assert.deepEqual(result.quality.missing_joints, [
    { index: 27, name: '左踝', score: 0.3, threshold: 0.55 },
  ]);
  assert.match(result.quality.reason, /左踝可见度30%/);
  assert.equal(result.counting.reason, 'tracking_unreliable');
});

test('default gap protection gives a specific reason instead of silently showing valid uncounted frames', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat' });
  engine.processFrame(stepFrame(175, 0));
  const result = engine.processFrame(stepFrame(175, 700));
  assert.equal(result.quality.valid, true);
  assert.equal(result.phase, 'prepare');
  assert.equal(result.counting.reason, 'sampling_gap');
  assert.match(result.counting.message, /采样间隔过长/);
  assert.equal(engine.finish().sampling_policy.max_frame_gap_seconds, 0.65);
});

test('explicit live 700 ms cadence supports slow full cycles without counting calibration gaps', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', max_frame_gap_seconds: 1 });
  const result = steps(
    engine,
    [
      [175, 3],
      [85, 3],
      [175, 3],
    ],
    700
  );
  assert.equal(result.results.at(-1).reps, 1);
  const report = engine.finish();
  assert.equal(report.summary.coverage, 1);
  assert.equal(report.summary.interrupted_cycles, 0);
  assert.equal(report.sampling_policy.max_frame_gap_seconds, 1);
  assert.equal(report.calibration_data.standing_seconds, 0);
  assert.equal(report.calibration_data.stable_hold_seconds, 0);
});

test('exact 1000 ms camera intervals remain inclusive after fractional-second offsets and epoch timestamps', () => {
  for (const origin of [0, 1791903600000]) {
    const engine = new local.AnalysisEngine({ exercise: 'squat', max_frame_gap_seconds: 1 });
    const observations = [
      [0, 175],
      [300, 175],
      [1300, 175],
      [2300, 175],
      [3300, 175],
      [4300, 85],
      [5300, 85],
      [6300, 85],
      [7300, 85],
      [8300, 175],
      [9300, 175],
    ];
    for (const [timestamp, angle] of observations) {
      const result = engine.processFrame(stepFrame(angle, origin + timestamp));
      assert.equal(result.quality.valid, true);
      assert.notEqual(result.counting.reason, 'sampling_gap');
    }
    const report = engine.finish();
    assert.equal(report.summary.reps, 1);
    assert.equal(report.summary.interrupted_cycles, 0);
    assert.ok(!report.state_log.some((s) => s.reason === 'frame_gap_reconfirm_start'));
  }
});

test('1001 ms remains an interruption at the inclusive camera boundary', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', max_frame_gap_seconds: 1 });
  const down = steps(
    engine,
    [
      [175, 3],
      [85, 3],
    ],
    500
  );
  // down.next is already 500 ms after the last processed frame.
  const result = engine.processFrame(stepFrame(175, down.next + 501));
  assert.equal(result.counting.reason, 'sampling_gap');
  assert.equal(result.reps, 0);
  assert.equal(engine.finish().summary.interrupted_cycles, 1);
});

test('a 700 ms calibration gap resets continuous runs while dynamic tracking remains active', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', max_frame_gap_seconds: 1 });
  for (const timestamp of [0, 600, 1200, 1800, 2500, 3100, 3700]) {
    const result = engine.processFrame(stepFrame(175, timestamp));
    assert.equal(result.quality.valid, true);
    assert.notEqual(result.counting.reason, 'sampling_gap');
  }
  const evidence = engine.calibrationData();
  assert.equal(evidence.standing_seconds, 1.8);
  assert.equal(evidence.stable_hold_seconds, 1.8);
  // Ten seconds spread across sub-threshold runs are not a continuous hold.
  const split = new local.AnalysisEngine({ exercise: 'squat', max_frame_gap_seconds: 1 });
  let timestamp = 0;
  for (let segment = 0; segment < 10; segment++) {
    for (let i = 0; i < 4; i++) {
      split.processFrame(stepFrame(175, timestamp));
      timestamp += 600;
    }
    timestamp += 100;
  }
  assert.equal(split.calibrationData().standing_seconds, 1.8);
  assert.equal(split.calibrationData().stable_hold_seconds, 1.8);
});

test('650 ms calibration intervals remain contiguous at the strict duration boundary', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', max_frame_gap_seconds: 1 });
  for (const timestamp of [0, 300, 950, 1600, 2250, 2900, 3550])
    engine.processFrame(stepFrame(175, timestamp));
  const evidence = engine.calibrationData();
  assert.equal(evidence.standing_seconds, 3.55);
  assert.equal(evidence.stable_hold_seconds, 3.55);
});

test('live gap allowance is capped and a longer outage interrupts instead of joining a cycle', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', max_frame_gap_seconds: 100 });
  const down = steps(
    engine,
    [
      [175, 3],
      [85, 3],
    ],
    700
  );
  const first = engine.processFrame(stepFrame(175, down.next + 500));
  assert.equal(first.counting.reason, 'sampling_gap');
  assert.equal(first.reps, 0);
  steps(engine, [[175, 3]], 700, down.next + 1200);
  const report = engine.finish();
  assert.equal(report.summary.reps, 0);
  assert.equal(report.summary.interrupted_cycles, 1);
  assert.equal(report.sampling_policy.max_frame_gap_seconds, 1);
});

test('one missing observation at slow cadence resets on recovery after at least half a second', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', max_frame_gap_seconds: 1 });
  const down = steps(
    engine,
    [
      [175, 3],
      [85, 3],
    ],
    700
  );
  const missing = stepFrame(85, down.next);
  missing.landmarks.forEach((p) => {
    p.visibility = 0;
  });
  assert.equal(engine.processFrame(missing).quality.valid, false);
  steps(engine, [[175, 3]], 700, down.next + 700);
  const report = engine.finish();
  assert.equal(report.summary.reps, 0);
  assert.equal(report.summary.interrupted_cycles, 1);
  assert.ok(report.state_log.some((s) => s.reason === 'tracking_interruption_reconfirm_start'));
});

test('plank never inherits the live dynamic gap allowance or credits unseen holding time', () => {
  const engine = new local.AnalysisEngine({ exercise: 'plank', max_frame_gap_seconds: 1 });
  const source = reference.cases.find((c) => c.id === 'plank-side-standard').frames[0];
  for (let i = 0; i < 12; i++) engine.processFrame({ ...cameraFrame(source), timestamp: i * 700 });
  const report = engine.finish();
  assert.equal(report.summary.hold_seconds, 0);
  assert.equal(report.sampling_policy.max_frame_gap_seconds, 0.65);
});

test('capture reset preserves completed counts and discards unfinished motion and coordinate references', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat', view: 'front' });
  const completed = steps(
    engine,
    [
      [175, 5],
      [85, 5],
      [175, 5],
    ],
    200,
    0,
    'front'
  );
  assert.equal(engine.reps, 1);
  const down = steps(engine, [[85, 5]], 200, completed.next, 'front');
  assert.equal(engine.phase, 'bottom');
  assert.notEqual(engine.front_reference, null);
  engine.resetTracking('camera_changed');
  assert.equal(engine.reps, 1);
  assert.equal(engine.interrupted_cycles, 1);
  assert.equal(engine.current, null);
  assert.equal(engine.front_reference, null);
  assert.equal(engine.shoulder_reference, null);
  assert.deepEqual(engine.filters, {});
  assert.deepEqual(engine.motion_evidence, {});
  assert.equal(engine.last_valid, false);
  const resumed = steps(
    engine,
    [
      [85, 3],
      [175, 5],
    ],
    200,
    down.next,
    'front'
  );
  assert.equal(engine.reps, 1);
  assert.equal(resumed.results.at(-1).phase, 'ready');
  assert.ok(engine.state_log.some((s) => s.reason === 'camera_changed' && s.to === 'aborted'));
  steps(
    engine,
    [
      [85, 5],
      [175, 5],
    ],
    200,
    resumed.next,
    'front'
  );
  assert.equal(engine.finish().summary.reps, 2);
});

test('explicit reset during a sub-650 ms pause cannot join both halves of a cycle', () => {
  const engine = new local.AnalysisEngine({ exercise: 'squat' }),
    down = steps(
      engine,
      [
        [175, 5],
        [85, 5],
      ],
      100
    );
  engine.resetTracking();
  steps(engine, [[175, 5]], 100, down.next);
  const report = engine.finish();
  assert.equal(report.summary.reps, 0);
  assert.equal(report.summary.interrupted_cycles, 1);
  assert.ok(report.state_log.some((s) => s.reason === 'capture_restarted'));
  assert.throws(() => engine.resetTracking(), /session_already_finished/);
});

test('the upgraded engine version separates its reports from pre-fix comparisons', () => {
  assert.equal(local.METHOD_VERSION, 'fitmirror-local-js-1.1.0-provisional');
  const engine = new local.AnalysisEngine({ exercise: 'squat' });
  steps(
    engine,
    [
      [175, 5],
      [85, 5],
      [175, 5],
    ],
    200
  );
  const report = { ...engine.finish(), id: 'new', owner: 'user', exercise: 'squat', view: 'side' };
  const old = {
    ...copy(report),
    id: 'old',
    method_version: 'fitmirror-local-js-1.0.0-provisional',
  };
  assert.equal(local.compareReports(old, report).comparable, false);
});
