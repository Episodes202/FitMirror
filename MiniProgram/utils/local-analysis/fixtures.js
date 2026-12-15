'use strict';
const { round, clamp, distance } = require('./common');
const SCENARIOS = [
  'standard',
  'errors',
  'half',
  'mixed',
  'interruption',
  'bottom_jitter',
  'pause',
  'calibration_standing',
  'calibration_cycles',
  'calibration_hold',
  'plank_high',
  'plank_sag',
];
const radians = (degrees) => (degrees * Math.PI) / 180;
const integerRoundEven = (value) => {
  const floor = Math.floor(value);
  return value - floor === 0.5 ? (floor % 2 ? floor + 1 : floor) : Math.round(value);
};

function poseLandmarks(exercise, angle, view, error, progress, hipOffset, wobble, width, height) {
  angle = angle == null ? 175 : angle;
  view = view || 'side';
  hipOffset = hipOffset || 0;
  wobble = wobble || 0;
  width = width == null ? 720 : width;
  height = height == null ? 900 : height;
  const points = Array.from({ length: 33 }, () => [360, 350]);
  let nose;
  if (exercise === 'squat') {
    if (view === 'side') {
      const flex = clamp((175 - angle) / 90, 0, 1),
        beta = radians(20 * flex),
        ankle = [425, 790];
      const knee = [ankle[0] + 170 * Math.sin(beta), ankle[1] - 170 * Math.cos(beta)],
        thigh = Math.PI / 2 + beta + radians(angle);
      const hip = [knee[0] + 170 * Math.cos(thigh), knee[1] + 170 * Math.sin(thigh)],
        lean = radians((error ? 82 : 25) * flex + 3);
      const shoulder = [hip[0] + 205 * Math.sin(lean), hip[1] - 205 * Math.cos(lean)],
        elbow = [shoulder[0] + 55, shoulder[1] + 70],
        wrist = [shoulder[0] + 100, shoulder[1] + 120];
      [0, 1].forEach((offset) =>
        [shoulder, elbow, wrist, hip, knee, ankle].forEach((value, i) => {
          points[[11, 13, 15, 23, 25, 27][i] + offset] = [
            value[0] + 10 * offset,
            value[1] + 3 * offset,
          ];
        })
      );
    } else {
      const drop = ((175 - angle) / 125) * 205;
      [
        [0, -1],
        [1, 1],
      ].forEach(([offset, sign]) => {
        // 60 px at a 115 deg bottom is knee_inward ~.31, inside the EC3D
        // knees-inward range (p10 .35) and above the .27 boundary.
        const inward = error ? 60 * Math.max(0, (175 - angle) / 90) : 0;
        points[11 + offset] = [360 + sign * 80, 225 + drop];
        points[13 + offset] = [360 + sign * 125, 305 + drop];
        points[15 + offset] = [360 + sign * 145, 390 + drop];
        points[23 + offset] = [360 + sign * 65, 430 + drop];
        points[25 + offset] = [360 + sign * (90 - inward), 610 + drop * 0.2];
        points[27 + offset] = [360 + sign * 90, 790];
      });
    }
    const shoulder = points[11];
    nose = [shoulder[0] + (view === 'side' ? 18 : 80), shoulder[1] - 60];
  } else {
    const chord = 2 * 145 * Math.sin(radians(angle) / 2);
    let wrist = [195, 715],
      shoulder = [235, wrist[1] - Math.sqrt(Math.max(1, chord * chord - 40 * 40))];
    if (exercise === 'plank') {
      shoulder = [195, 495];
      wrist = [285, 675];
    }
    const ankle = [655, 630],
      dx = ankle[0] - shoulder[0],
      dy = ankle[1] - shoulder[1],
      offset = hipOffset + wobble - (error ? 0.095 : 0);
    const hip = [shoulder[0] + 0.52 * dx + offset * dy, shoulder[1] + 0.52 * dy - offset * dx];
    const knee = [hip[0] + 0.6 * (ankle[0] - hip[0]), hip[1] + 0.6 * (ankle[1] - hip[1])];
    const mx = (shoulder[0] + wrist[0]) / 2,
      my = (shoulder[1] + wrist[1]) / 2,
      armD = distance(shoulder, wrist),
      sagitta = Math.sqrt(Math.max(0, 145 ** 2 - (armD / 2) ** 2));
    let elbow = [
      mx + (sagitta * (wrist[1] - shoulder[1])) / armD,
      my - (sagitta * (wrist[0] - shoulder[0])) / armD,
    ];
    if (exercise === 'plank') elbow = [205, 675];
    [0, 1].forEach((side) =>
      [shoulder, elbow, wrist, hip, knee, ankle].forEach((point, i) => {
        points[[11, 13, 15, 23, 25, 27][i] + side] = [point[0] + 3 * side, point[1] - 7 * side];
      })
    );
    nose = [shoulder[0] - 35, shoulder[1] - 25];
  }
  points[0] = nose;
  for (let i = 1; i < 11; i++)
    points[i] = [nose[0] + ((i % 3) - 1) * 8, nose[1] + (Math.floor(i / 3) - 1) * 4];
  [
    [17, 15],
    [18, 16],
    [19, 15],
    [20, 16],
    [21, 15],
    [22, 16],
  ].forEach(([hand, wristIndex]) => {
    points[hand] = [points[wristIndex][0] + 7, points[wristIndex][1] + 5];
  });
  [
    [29, 27],
    [30, 28],
    [31, 27],
    [32, 28],
  ].forEach(([foot, ankleIndex]) => {
    points[foot] = [points[ankleIndex][0] + (foot < 31 ? 10 : 25), points[ankleIndex][1] + 8];
  });
  const scale = Math.min(width / 720, height / 900),
    xPad = (width - 720 * scale) / 2,
    yPad = (height - 900 * scale) / 2;
  return points.map(([x, y], i) => ({
    x: round((x * scale + xPad) / width, 7),
    y: round((y * scale + yPad) / height, 7),
    z: 0,
    visibility: i % 2 ? 0.98 : 0.96,
  }));
}

function generateDemo(exercise, view, scenario, speed) {
  view = view || 'side';
  scenario = scenario || 'standard';
  speed = speed == null ? 1 : Number(speed);
  if (
    !['squat', 'pushup', 'plank'].includes(exercise) ||
    !['side', 'front'].includes(view) ||
    (exercise !== 'squat' && view !== 'side')
  )
    throw new Error('unsupported_exercise_or_view');
  if (!SCENARIOS.includes(scenario)) throw new Error('unsupported_demo_scenario');
  if (!(speed >= 0.25 && speed <= 3)) throw new Error('demo_speed_must_be_between_0.25_and_3');
  const fps = 20,
    frames = [];
  function add(seconds, angleFn, error, offsetFn, lost, wobble) {
    angleFn = angleFn || (() => 175);
    offsetFn = offsetFn || (() => 0);
    const count = Math.max(2, integerRoundEven((seconds * fps) / speed));
    for (let i = 0; i < count; i++) {
      const p = i / (count - 1),
        t = frames.length / fps;
      const landmarks = poseLandmarks(
        exercise,
        angleFn(p),
        view,
        error,
        p,
        offsetFn(p),
        wobble ? 0.07 * Math.sin(t * 18) : 0
      );
      if (lost)
        landmarks.forEach((point) => {
          point.visibility = 0.05;
        });
      frames.push({
        frame_id: frames.length,
        timestamp: integerRoundEven(t * 1000),
        width: 720,
        height: 900,
        landmarks,
        synthetic: true,
        scenario,
      });
    }
  }
  if (scenario === 'calibration_standing') add(4);
  else if (scenario === 'calibration_hold') add(12);
  else if (exercise === 'plank') {
    if (['errors', 'plank_high', 'plank_sag'].includes(scenario)) {
      add(3);
      add(4, null, false, () => (scenario !== 'plank_sag' ? 0.12 : -0.12));
      add(4, null, false, () => (scenario === 'errors' ? -0.12 : 0));
      add(4);
    } else if (scenario === 'interruption') {
      add(5);
      add(1.2, null, false, null, true);
      add(5);
    } else add(15);
  } else {
    add(1);
    const count =
      scenario === 'calibration_cycles'
        ? 3
        : scenario === 'half'
          ? 2
          : scenario === 'mixed'
            ? 7
            : 5;
    for (let cycle = 0; cycle < count; cycle++) {
      const partial = scenario === 'half' || (scenario === 'mixed' && cycle >= 5),
        bottom = partial ? 140 : scenario === 'errors' ? 115 : 85,
        error = scenario === 'errors',
        wobble = error && exercise === 'pushup';
      add(
        0.85,
        (p) => 175 - (175 - bottom) * (0.5 - 0.5 * Math.cos(Math.PI * p)),
        error,
        null,
        false,
        wobble
      );
      if (scenario === 'interruption' && cycle === 2) add(0.8, () => bottom, false, null, true);
      add(
        scenario === 'pause' ? 3 : 0.45,
        (p) => bottom + (scenario === 'bottom_jitter' ? 3 * Math.sin(p * 12 * Math.PI) : 0),
        error,
        null,
        false,
        wobble
      );
      add(
        0.85,
        (p) => bottom + (175 - bottom) * (0.5 - 0.5 * Math.cos(Math.PI * p)),
        error,
        null,
        false,
        wobble
      );
      add(0.6);
    }
  }
  return frames;
}
module.exports = { generateDemo, poseLandmarks, SCENARIOS };
