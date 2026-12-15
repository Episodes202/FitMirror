'use strict';
// Node is used ONLY by this development harness. The shipped modules use none
// of fs/zlib/assert or these compressed Python fixture data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const path = require('node:path');
const local = require('../../MiniProgram/utils/local-analysis');
const { phaseDtw, OneEuro } = require('../../MiniProgram/utils/local-analysis/temporal');
const data = JSON.parse(
  zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'python_reference.json.gz')))
);
let checks = 0,
  replayFrames = 0,
  revisedPhaseFrames = 0,
  revisedPhaseTransitions = 0,
  maximumDtwDifference = 0;
function test(name, run) {
  run();
  checks++;
  console.log('PASS ' + name);
}
function near(actual, expected, tolerance, context) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${context}: ${actual} vs ${expected}`
  );
}
function replay(testCase, frames, method, expected) {
  const engine = new local.AnalysisEngine({
    exercise: testCase.exercise,
    view: testCase.view,
    target_seconds: 10,
    method,
  });
  const migratedFrontStart = testCase.id === 'squat-front-start_bottom' && method === 'ours';
  frames.forEach((frame, index) => {
    const result = engine.processFrame(frame);
    replayFrames++;
    assert.equal(result.timestamp, frame.timestamp);
    if (expected.trace.length) {
      const observed = {
        phase: result.phase,
        valid: result.quality.valid,
        reps: result.reps,
        partial_reps: result.partial_reps,
        hold_seconds: result.hold_seconds,
        active_labels: result.active_labels,
      };
      const reference = expected.trace[index];
      // Counts/quality/labels remain EXACTLY equal to the frozen Python 1.0
      // reference. The only allowed migration is the explicitly identified
      // front-start-bottom fixture: its improved neutral detector becomes ready
      // on frames 22/23, .10 s earlier. Do not rewrite the original reference.
      if (observed.phase !== reference.phase) {
        assert.ok(
          migratedFrontStart,
          `${testCase.id}/${method}/unexpected phase migration outside the explicit whitelist`
        );
        assert.ok([22, 23].includes(index));
        assert.equal(observed.phase, 'ready');
        assert.equal(reference.phase, 'prepare');
        const future = expected.trace.filter(
          (_, j) => j >= index && frames[j].timestamp - frame.timestamp <= 160.001
        );
        assert.ok(
          future.some((item) => item.phase === observed.phase),
          `${testCase.id}/${method}/phase must only advance within confirmation window`
        );
        revisedPhaseFrames++;
      }
      assert.deepEqual(
        Object.assign({}, observed, { phase: reference.phase }),
        reference,
        `${testCase.id}/${method}/frame ${index}`
      );
    }
    for (const feedback of result.feedback)
      if (feedback.active) {
        assert.equal(feedback.emission, 'realtime');
        assert.equal(feedback.evidence.time, (frame.timestamp - frames[0].timestamp) / 1000);
      }
    if (!result.quality.valid) {
      assert.deepEqual(result.active_labels, []);
      assert.deepEqual(result.feedback, []);
    }
  });
  const report = engine.finish();
  for (const [key, value] of Object.entries(expected.summary))
    assert.deepEqual(report.summary[key], value, `${testCase.id}/${method}/${key}`);
  assert.equal(report.cycles.length, expected.cycles.length);
  assert.equal(
    report.state_log.length,
    expected.state_log.length,
    `${testCase.id}/${method}/state log length`
  );
  report.state_log.forEach((entry, i) => {
    const reference = expected.state_log[i];
    if (entry.time !== reference.time) {
      assert.ok(
        migratedFrontStart,
        `${testCase.id}/${method}/unexpected state timing migration outside the explicit whitelist`
      );
      assert.equal(i, 0);
      assert.equal(entry.time, 1.1);
      assert.equal(reference.time, 1.2);
      assert.ok(
        entry.time <= reference.time + 0.000001 && entry.time >= reference.time - 0.160001,
        `${testCase.id}/${method}/phase time shift`
      );
      revisedPhaseTransitions++;
    }
    assert.deepEqual(
      Object.assign({}, entry, { time: reference.time }),
      reference,
      `${testCase.id}/${method}/state log ${i}`
    );
  });
  report.cycles.forEach((cycle, i) => {
    const reference = expected.cycles[i];
    for (const key of ['start_time', 'end_time', 'complete', 'labels'])
      assert.deepEqual(cycle[key], reference[key], `${testCase.id}/${method}/cycle ${i}/${key}`);
    near(
      cycle.minimum_angle,
      reference.minimum_angle,
      migratedFrontStart ? 0.00001 : 0.000001,
      'minimum_angle'
    );
    assert.equal(cycle.dtw.length, reference.dtw.length);
    cycle.dtw.forEach((match, j) => {
      const referenceMatch = reference.dtw[j];
      assert.equal(match.valid, referenceMatch.valid);
      if (match.valid) {
        const difference = Math.abs(match.distance - referenceMatch.distance);
        maximumDtwDifference = Math.max(maximumDtwDifference, difference);
        // Changed phase membership legitimately changes DTW. Keep an explicit
        // bounded migration check while retaining exact count/label/cycle
        // boundaries and independent DTW numeric tests below.
        near(
          match.distance,
          referenceMatch.distance,
          migratedFrontStart ? 0.00003 : 0.000003,
          'phase DTW distance after 1.1 phase-boundary fix'
        );
        assert.ok(match.observed_points <= 60 && match.reference_points <= 60);
        assert.equal(match.band, 0.2);
      }
    });
  });
  assert.equal(report.method_version, local.METHOD_VERSION);
  assert.equal(report.analysis_location, 'device');
  assert.equal(report.time_basis, 'seconds_since_first_frame');
  assert.equal(engine.finish(), report);
  return report;
}

for (const testCase of data.cases)
  for (const method of data.methods) {
    test(`Python input parity ${testCase.id}/${method}`, () =>
      replay(testCase, testCase.frames, method, testCase.expected[method]));
  }
for (const variation of data.variations) {
  test(`Python boundary parity ${variation.id}`, () => {
    let frames = JSON.parse(
      JSON.stringify(data.cases.find((c) => c.id === variation.base_id).frames)
    );
    if (variation.transform === 'epoch')
      frames.forEach((f) => {
        f.timestamp += 1791903600123;
      });
    else if (variation.transform === 'start_bottom') frames = frames.slice(37);
    else {
      const core = new Set([11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]);
      frames.forEach((f) => {
        f.landmarks = f.landmarks.map((p, i) =>
          core.has(i) ? p : { x: 0, y: 0, z: 0, visibility: 0 }
        );
      });
    }
    replay(variation, frames, 'ours', variation.expected);
  });
}
test('JS geometric fixture generator matches actual Python input geometry', () => {
  for (const reference of data.cases) {
    const frames = local.generateDemo(reference.exercise, reference.view, reference.scenario);
    assert.equal(frames.length, reference.frames.length);
    frames.forEach((f, i) => {
      assert.equal(f.timestamp, reference.frames[i].timestamp);
      f.landmarks.forEach((point, j) => {
        ['x', 'y', 'z', 'visibility'].forEach((key) =>
          near(
            point[key],
            reference.frames[i].landmarks[j][key],
            0.00000011,
            `fixture ${reference.id}/${i}/${j}/${key}`
          )
        );
      });
    });
  }
});
test('local calibration bounds match Python function unit test', () => {
  const source = Object.assign({}, data.calibration_function_unit_test.source, {
    method_version: local.METHOD_VERSION,
    evidence_source: 'local_landmark_analysis',
  });
  const records = [{ id: 'calibration-function-unit-test', calibration_data: source }];
  const result = local.calibrate('squat', 'side', records);
  assert.equal(result.status, 'valid');
  for (const [key, value] of Object.entries(
    data.calibration_function_unit_test.expected_parameters
  ))
    near(result.parameters[key], value, 0.000001, 'calibration ' + key);
  assert.equal(result.version, local.calibrate('squat', 'side', records).version);
  assert.equal(result.fixed_boundaries.hip_sag, -0.065);
  assert.equal(result.fixed_boundaries.knee_inward, 0.27);
  const synthetic = local.calibrate('squat', 'side', [
    { source: 'demo', calibration_data: source },
  ]);
  assert.equal(synthetic.status, 'fallback');
  assert.equal(synthetic.synthetic, true);
  assert.equal(
    local.calibrate('squat', 'side', [{ standing_seconds: 100, hold_seconds: 100 }]).status,
    'fallback'
  );
  assert.equal(
    local.calibrate('squat', 'side', [
      { calibration_data: Object.assign({}, source, { posture_labels: ['squat_depth'] }) },
    ]).status,
    'fallback'
  );
});
test('same-label local retest and incompatible methods are distinguished', () => {
  function record(scenario, id) {
    const engine = new local.AnalysisEngine({ exercise: 'pushup' });
    local.generateDemo('pushup', 'side', scenario).forEach((f) => engine.processFrame(f));
    return Object.assign(
      {
        id,
        owner: 'same-local-user',
        exercise: 'pushup',
        view: 'side',
        target_reps: 5,
        synthetic: true,
      },
      engine.finish()
    );
  }
  const before = record('errors', 'before'),
    after = record('standard', 'after');
  after.baseline_session_id = before.id;
  const result = local.compareReports(before, after);
  assert.ok(result.comparable);
  for (const label of ['pushup_depth', 'pushup_hip_sag', 'pushup_instability'])
    assert.ok(
      result.metrics.some((m) => m.label === label && m.improved && !m.target_label_present_after)
    );
  assert.equal(
    local.compareReports(
      before,
      Object.assign({}, after, { method_version: data.python_method_version })
    ).comparable,
    false
  );
  assert.equal(
    local.compareReports(before, Object.assign({}, after, { target_reps: 10 })).comparable,
    false
  );
});
test('causal filter and independent DTW amplitude evidence', () => {
  const prefix = Array.from({ length: 20 }, (_, i) => Math.sin(i / 5));
  const filter = (values) => {
    const f = new OneEuro();
    return values.map((v, i) => f.filter(v, i / 30));
  };
  assert.deepEqual(filter(prefix), filter(prefix.concat([1000, -1000])).slice(0, prefix.length));
  const observed = Array.from({ length: 200 }, (_, i) => ({
    time: i / 100,
    angle: 130 - (i / 199) * 20,
  }));
  const reference = Array.from({ length: 50 }, (_, i) => ({
    time: i / 30,
    angle: 100 - (i / 49) * 20,
  }));
  const alignment = phaseDtw(observed, reference, { angle: 45 });
  assert.ok(
    alignment.valid && alignment.distance > 0.5 && alignment.residuals.angle.mean_signed > 25
  );
  assert.ok(alignment.observed_points <= 60);
  assert.equal(phaseDtw(observed.slice(0, 2), reference, { angle: 45 }, null, 0).valid, false);
});
test('unknown/unseen required joints and duplicate time do not count', () => {
  const engine = new local.AnalysisEngine({ exercise: 'plank' }),
    frame = data.cases.find((c) => c.id === 'plank-side-standard').frames[0];
  engine.processFrame(frame);
  assert.equal(engine.processFrame(frame).status, 'unassessable');
  const poor = JSON.parse(JSON.stringify(frame));
  poor.timestamp = 50;
  [11, 12, 23, 24].forEach((i) => {
    poor.landmarks[i].visibility = 0;
  });
  const result = engine.processFrame(poor);
  assert.equal(result.quality.valid, false);
  assert.equal(result.hold_seconds, 0);
  assert.deepEqual(result.active_labels, []);
});
test('knowledge has exactly ten provisional posture labels and independent duration task', () => {
  assert.equal(local.KNOWLEDGE.filter((k) => k.kind === 'posture').length, 10);
  assert.equal(local.KNOWLEDGE.filter((k) => k.kind === 'task').length, 1);
  assert.ok(local.KNOWLEDGE.every((k) => k.review_status === 'provisional'));
});
test('pixel aspect correction and unavailable required joints remain honest', () => {
  const values = [];
  for (const [width, height] of [
    [720, 900],
    [1280, 720],
    [720, 1280],
  ]) {
    const engine = new local.AnalysisEngine({ exercise: 'squat' });
    const frame = {
      timestamp: 0,
      width,
      height,
      landmarks: local.poseLandmarks('squat', 94, 'side', false, 0, 0, 0, width, height),
    };
    const result = engine.processFrame(frame);
    assert.ok(result.quality.valid);
    values.push(result.features.knee_angle);
  }
  values.forEach((value) => near(value, 94, 0.001, 'pixel-scaled angle'));
  const frame = { timestamp: 0, width: 0, height: 900, landmarks: local.poseLandmarks('squat') };
  assert.equal(new local.AnalysisEngine().processFrame(frame).quality.valid, false);
  frame.width = 720;
  [11, 12].forEach((i) => {
    frame.landmarks[i].visibility = 0;
  });
  assert.equal(new local.AnalysisEngine().processFrame(frame).quality.valid, false);
});
assert.equal(revisedPhaseFrames, 2);
assert.equal(revisedPhaseTransitions, 1);
console.log(
  JSON.stringify(
    {
      status: 'passed',
      checks,
      python_input_method_cases: data.cases.length * data.methods.length,
      boundary_cases: data.variations.length,
      replay_frames: replayFrames,
      synthetic: true,
      method_version: local.METHOD_VERSION,
      compatibility:
        'Exact Python 1.0 counts, quality, labels, cycle intervals and phase behavior except the explicit squat-front-start_bottom/ours migration: exactly 2 phase frames and 1 transition may advance <=0.16s, DTW tolerance 0.00003 (all other cases 0.000003).',
      revised_phase_frames: revisedPhaseFrames,
      revised_phase_transitions: revisedPhaseTransitions,
      maximum_dtw_difference: maximumDtwDifference,
      limitation:
        'Only algorithm compatibility on actual exported Python synthetic fixtures; no claim of real-camera recognition accuracy.',
    },
    null,
    2
  )
);
