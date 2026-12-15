'use strict';
// On-device port of the auditable Python landmark engine. No HTTP, Node, DOM,
// cloud function, model download, or server is used by this module.
const { clamp, round, mean, median, distance, sortedUnique } = require('./common');
const { makeFeedback } = require('./knowledge');
const { OneEuro, phaseDtw, referenceTemplate } = require('./temporal');
const METHOD_VERSION = 'fitmirror-local-js-1.1.0-provisional';
const PYTHON_REFERENCE_VERSION = 'fitmirror-1.0.0-provisional';
const DEFAULTS = {
  ready_angle: 162,
  descent_angle: 153,
  bottom_angle: 128,
  confirmation_seconds: 0.16,
  stability_tolerance: 0.018,
};
const PARAMETER_BOUNDS = {
  ready_angle: [158, 170],
  descent_angle: [148, 158],
  bottom_angle: [120, 135],
  stability_tolerance: [0.012, 0.026],
};
// Push-up tops often stop short of full 2D lockout: on MM-Fit (side camera,
// 43 fully framed sets) the median per-rep top elbow angle was 163 deg and the
// 25th percentile 158 deg, so a 162 deg return gate counted 157/428 reps;
// 150/145 counted 331/428 (see docs/verification/threshold-calibration.md).
const EXERCISE_DEFAULTS = { pushup: { ready_angle: 150, descent_angle: 145, bottom_angle: 135 } };
const EXERCISE_BOUNDS = { pushup: { ready_angle: [146, 162], descent_angle: [140, 150] } };
// Feedback boundaries re-derived from EC3D (4 subjects, leave-one-subject-out).
const SQUAT_DEPTH_ANGLE = 90,
  SQUAT_DEPTH_HIP_HEIGHT = 0.3,
  KNEE_INWARD = 0.27;
// EC3D leave-one-subject-out (tools/threshold-calibration/calibrate_new_rules.py):
// trunk-shin < -15 deg caught 60/66 "front bended" squats with 4/121 correct
// flagged; stance ratio > 2.3 caught 18/23 "feet too wide" with 0/41 correct.
const TRUNK_SHIN = -15,
  STANCE_WIDE = 2.3;
const defaultsFor = (exercise) => Object.assign({}, DEFAULTS, EXERCISE_DEFAULTS[exercise]);
const boundsFor = (exercise) => Object.assign({}, PARAMETER_BOUNDS, EXERCISE_BOUNDS[exercise]);
const PHASE_NAMES = {
  prepare: '确认起始姿态',
  ready: '准备',
  descent: '下降',
  bottom: '底部确认',
  ascent: '上升',
  recovery: '恢复起始姿态',
  hold: '有效保持',
  invalid_hold: '调整姿态',
  unassessable: '无法评价',
};
const METHODS = [
  'B0',
  'B1',
  'B2',
  'ours',
  'no_smoothing',
  'no_dtw',
  'no_calibration',
  'no_features',
  'ours_no_smoothing',
  'ours_no_dtw',
  'ours_no_calibration',
  'ours_no_features',
];
const JOINT_NAMES = {
  11: '左肩',
  12: '右肩',
  13: '左肘',
  14: '右肘',
  15: '左腕',
  16: '右腕',
  23: '左髋',
  24: '右髋',
  25: '左膝',
  26: '右膝',
  27: '左踝',
  28: '右踝',
};
const clock = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

function angle(a, b, c) {
  const u = [a[0] - b[0], a[1] - b[1]],
    v = [c[0] - b[0], c[1] - b[1]],
    norm = Math.hypot(...u) * Math.hypot(...v);
  if (norm < 1e-8) throw new Error('degenerate_joint');
  return (Math.acos(clamp((u[0] * v[0] + u[1] * v[1]) / norm, -1, 1)) * 180) / Math.PI;
}
function signedHipOffset(shoulder, hip, ankle) {
  const dx = ankle[0] - shoulder[0],
    dy = ankle[1] - shoulder[1],
    length = Math.hypot(dx, dy);
  if (length < 1e-8) throw new Error('degenerate_body');
  let nx = -dy / length,
    ny = dx / length;
  if (ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  return ((hip[0] - shoulder[0]) * nx + (hip[1] - shoulder[1]) * ny) / length;
}
function detrendedRms(points) {
  if (points.length < 5 || points[points.length - 1][0] - points[0][0] < 0.3) return 0;
  const ts = points.map((p) => p[0] - points[0][0]),
    values = points.map((p) => p[1]),
    tm = mean(ts),
    vm = mean(values);
  const denominator = ts.reduce((sum, t) => sum + (t - tm) ** 2, 0);
  const slope =
    ts.reduce((sum, t, i) => sum + (t - tm) * (values[i] - vm), 0) / Math.max(denominator, 1e-8);
  return Math.sqrt(mean(values.map((value, i) => (value - vm - slope * (ts[i] - tm)) ** 2)));
}
function sustainedResidual(trace, key, threshold, seconds) {
  seconds = seconds == null ? 0.3 : seconds;
  let start = null,
    previous = null;
  for (const point of trace) {
    const value = point[key],
      condition = value != null && (threshold >= 0 ? value > threshold : value < threshold);
    if (!condition) start = null;
    else {
      if (start == null || (previous != null && point.time - previous > 0.35)) start = point.time;
      if (point.time - start >= seconds) return true;
    }
    previous = point.time;
  }
  return false;
}

// Per-repetition tempo and peaks for the coaching report. Additive fields only:
// counting, labels and parity-compared cycle fields are unaffected.
function cycleProfile(points, start, end) {
  const finite = (key) => points.map((p) => p[key]).filter((v) => v != null && Number.isFinite(v));
  const extreme = (key, fn) => {
    const v = finite(key);
    return v.length ? round(fn(...v), 4) : null;
  };
  const bottom = points.filter((p) => p.phase === 'bottom');
  const profile = {
    descent_seconds: bottom.length ? round(bottom[0].time - start, 3) : null,
    bottom_seconds: bottom.length
      ? round(bottom[bottom.length - 1].time - bottom[0].time, 3)
      : null,
    ascent_seconds: bottom.length ? round(end - bottom[bottom.length - 1].time, 3) : null,
    peak_trunk_tilt: extreme('trunk_tilt', Math.max),
    peak_knee_inward: extreme('knee_inward', Math.max),
    min_hip_offset: extreme('hip_offset', Math.min),
    max_hip_offset: extreme('hip_offset', Math.max),
    peak_stability: extreme('stability', Math.max),
    samples: points.length,
  };
  if (profile.descent_seconds == null && points.length) {
    // Partial attempt: time to the lowest point and back.
    const lowest = points.reduce((a, b) => (b.angle < a.angle ? b : a));
    Object.assign(profile, {
      descent_seconds: round(lowest.time - start, 3),
      ascent_seconds: round(end - lowest.time, 3),
    });
  }
  return profile;
}
// Compact per-rep keypoints for the report's replay: 15 joints, 12-bit
// coordinates as two base64url characters, at most 24 frames (~1.5 KB/rep).
const REPLAY_JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 31, 32],
  REPLAY_FRAMES = 24;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function packReplay(frames, size) {
  if (!frames || !frames.length || !size) return null;
  const step = Math.max(1, frames.length / REPLAY_FRAMES),
    picked = [];
  for (let i = 0; i < frames.length && picked.length < REPLAY_FRAMES; i += step)
    picked.push(frames[Math.floor(i)]);
  const deepest = frames.reduce((a, b) => (b.angle < a.angle ? b : a));
  if (!picked.includes(deepest))
    picked.splice(
      picked.findIndex((f) => f.time > deepest.time) < 0
        ? picked.length
        : picked.findIndex((f) => f.time > deepest.time),
      0,
      deepest
    );
  const q = (v, extent) => {
    const n = Math.max(0, Math.min(4095, Math.round((v / extent) * 4095)));
    return B64[n >> 6] + B64[n & 63];
  };
  return {
    joints: REPLAY_JOINTS,
    width: size[0],
    height: size[1],
    t0: round(picked[0].time, 3),
    times: picked.map((f) => round(f.time - picked[0].time, 2)),
    deepest: picked.indexOf(deepest),
    angles: picked.map((f) => round(f.angle, 1)),
    trunk: picked.map((f) => (f.trunk_tilt == null ? null : round(f.trunk_tilt, 1))),
    data: picked
      .map((f) =>
        REPLAY_JOINTS.map((j) => q(f.points[j][0], size[0]) + q(f.points[j][1], size[1])).join('')
      )
      .join(''),
  };
}
function unpackReplay(replay) {
  if (!replay || !replay.data) return [];
  const n = replay.joints.length,
    frame = n * 4,
    d = (c) => B64.indexOf(c);
  const frames = [];
  for (let k = 0; k * frame < replay.data.length; k++) {
    const chunk = replay.data.slice(k * frame, (k + 1) * frame),
      points = {};
    replay.joints.forEach((j, i) => {
      const at = i * 4;
      points[j] = [
        (d(chunk[at]) * 64 + d(chunk[at + 1])) / 4095,
        (d(chunk[at + 2]) * 64 + d(chunk[at + 3])) / 4095,
      ];
    });
    frames.push(points);
  }
  return frames;
}
// Plank: mean alignment and sway per 5 s window, to show drift with fatigue.
function holdTimeline(history, seconds) {
  const windows = [];
  history.forEach((f) => {
    if (f.time == null || f.hip_offset == null) return;
    const i = Math.floor(f.time / seconds);
    (windows[i] = windows[i] || { start: i * seconds, hip: [], stability: [] }).hip.push(
      f.hip_offset
    );
    if (f.stability != null) windows[i].stability.push(f.stability);
  });
  return windows
    .filter(Boolean)
    .filter((w) => w.hip.length >= 3)
    .map((w) => ({
      start: w.start,
      end: w.start + seconds,
      hip_offset: round(mean(w.hip), 4),
      stability: w.stability.length ? round(mean(w.stability), 5) : null,
      samples: w.hip.length,
    }));
}

class AnalysisEngine {
  constructor(options) {
    const p = options || {},
      exercise = p.exercise || 'squat',
      view = p.view || 'side',
      method = p.method || 'ours';
    if (!['squat', 'pushup', 'plank'].includes(exercise) || !['side', 'front'].includes(view))
      throw new Error('unsupported_exercise_or_view');
    if (view === 'front' && exercise !== 'squat') throw new Error('front_view_only_supports_squat');
    if (!METHODS.includes(method)) throw new Error('unsupported_analysis_method');
    this.exercise = exercise;
    this.view = view;
    this.method = method;
    // A live camera may explicitly permit slow, sequential device inference.
    // Imported video/default evaluation keep the strict .65 s policy; plank
    // never widens it because unobserved time must not become valid hold time.
    this.max_frame_gap_seconds =
      exercise === 'plank'
        ? 0.65
        : clamp(Number.isFinite(p.max_frame_gap_seconds) ? p.max_frame_gap_seconds : 0.65, 0.65, 1);
    // Joint visibility gate with hysteresis. Tracking starts at
    // visibility_threshold; once established (or inside a cycle) a joint may
    // fall to tracking_visibility_threshold. Device detectors report much
    // lower confidence for a hip folded behind the thigh at squat depth than
    // MediaPipe does. Defaults (.55/.55) preserve the Python reference.
    this.visibility_threshold = clamp(
      Number.isFinite(p.visibility_threshold) ? p.visibility_threshold : 0.55,
      0.05,
      0.95
    );
    this.tracking_visibility_threshold = clamp(
      Number.isFinite(p.tracking_visibility_threshold)
        ? p.tracking_visibility_threshold
        : this.visibility_threshold,
      0.05,
      this.visibility_threshold
    );
    this.target_seconds = Math.max(1, Number(p.target_seconds == null ? 30 : p.target_seconds));
    this.target_reps = Math.max(1, Math.trunc(p.target_reps == null ? 5 : p.target_reps));
    if (!Number.isFinite(this.target_seconds) || !Number.isFinite(this.target_reps))
      throw new Error('invalid_target');
    const supplied = p.parameters || {};
    this.ablations = {};
    ['smoothing', 'dtw', 'calibration', 'features'].forEach((k) => {
      this.ablations[k] =
        method.endsWith('no_' + k) || Boolean((supplied.ablations || {})['no_' + k]);
    });
    this.parameters = defaultsFor(exercise);
    this.calibration_version = 'generic-1.0';
    if (!['B0', 'B1', 'B2'].includes(method) && !this.ablations.calibration) {
      const bounds = boundsFor(exercise);
      Object.keys(bounds).forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(supplied, key)) {
          if (!Number.isFinite(Number(supplied[key])))
            throw new Error('invalid_calibration_parameter');
          this.parameters[key] = clamp(Number(supplied[key]), ...bounds[key]);
        }
      });
      this.calibration_version = supplied.version || supplied.calibration_version || 'generic-1.0';
    }
    this.use_dtw = !['B0', 'B1'].includes(method) && !this.ablations.dtw;
    this.phase = 'prepare';
    this.side = null;
    this.last_time =
      this.start_time =
      this.invalid_since =
      this.timestamp_origin_ms =
      this.last_timestamp_ms =
        null;
    this.last_valid = false;
    this.last_points = this.last_angle = this.previous_primary = null;
    this.filters = {};
    this.confirmations = {};
    this.motion_evidence = {};
    this.quality_details = {};
    this.last_reset_reason = null;
    this.frames = this.valid_frames = this.reps = this.partial_reps = this.interrupted_cycles = 0;
    this.hold_seconds = 0;
    this.cycles = [];
    this.state_log = [];
    this.feedback = [];
    this.latencies = [];
    this.features_history = [];
    this.current = null;
    this.current_labels = new Set();
    this.label_since = {};
    this.label_last = {};
    this.hip_window = [];
    this.front_reference = this.shoulder_reference = null;
    this.standing_run = this.standing_seconds = this.hold_run = this.stable_hold_seconds = 0;
    this.ready_angles = [];
    this.synthetic = this.finished = false;
    this.finished_report = null;
  }
  _confirmed(key, condition, now, seconds) {
    if (!condition) {
      delete this.confirmations[key];
      return false;
    }
    if (this.confirmations[key] == null) this.confirmations[key] = now;
    return (
      now - this.confirmations[key] >=
      (seconds == null ? this.parameters.confirmation_seconds : seconds) - 1e-9
    );
  }
  _motionEvidence(key, condition, now, direction) {
    if (!condition) {
      delete this.motion_evidence[key];
      return { confirmed: false, directed: false };
    }
    // Threshold evidence is continuous across adjacent FSM phases. At a low
    // sample rate one observation may confirm both descent and the bottom; a
    // phase transition must not discard those already-observed milliseconds.
    const evidence = this.motion_evidence[key] || { since: now, directed: false };
    evidence.directed = evidence.directed || Boolean(direction);
    this.motion_evidence[key] = evidence;
    return {
      confirmed: now - evidence.since >= this.parameters.confirmation_seconds - 1e-9,
      directed: evidence.directed,
    };
  }
  _transition(phase, now, reason) {
    if (this.phase === phase) return;
    this.state_log.push({
      from: this.phase,
      to: phase,
      time: round(now, 4),
      reason,
      side: this.side,
    });
    this.phase = phase;
    this.confirmations = {};
  }
  _reset(now, reason) {
    if (this.current) {
      this.interrupted_cycles++;
      this.state_log.push({
        from: this.phase,
        to: 'aborted',
        time: now,
        reason,
        cycle_start: this.current.start_time,
      });
    }
    this.current = null;
    this.current_labels.clear();
    this.filters = {};
    this.hip_window = [];
    this.label_since = {};
    this.confirmations = {};
    this.motion_evidence = {};
    this.last_angle = this.previous_primary = this.last_points = this.side = null;
    this.last_reset_reason = reason;
    // Preserve observed neutral references across fixed-camera interruptions.
    this._transition('prepare', now, reason);
  }
  resetTracking(reason) {
    if (this.finished) throw new Error('session_already_finished');
    reason = reason || 'capture_restarted';
    const previous = this.phase;
    this._reset(this.last_time || 0, reason);
    if (previous === 'prepare')
      this.state_log.push({
        from: previous,
        to: 'prepare',
        time: this.last_time || 0,
        reason,
        side: null,
      });
    // A restarted camera is a different coordinate reference even if its next
    // timestamp is close. Completed counts survive, unfinished motion cannot.
    this.front_reference = this.shoulder_reference = null;
    this.last_valid = false;
    this.invalid_since = null;
    this.standing_run = this.hold_run = 0;
    this.quality_details = {};
    return {
      phase: this.phase,
      reps: this.reps,
      partial_reps: this.partial_reps,
      interrupted_cycles: this.interrupted_cycles,
    };
  }
  _quality(landmarks, width, height) {
    this.quality_details = { minimum_score: 0, missing_joints: [], required_joints: [] };
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
      return [false, 0, '图像尺寸无效，无法校正像素尺度', null];
    if (!Array.isArray(landmarks) || landmarks.length !== 33)
      return [false, 0, '尚未检测到完整人体，请调整距离并保持全身入镜', null];
    let points, confidence;
    try {
      points = landmarks.map((p) => [Number(p.x) * width, Number(p.y) * height]);
      confidence = landmarks.map((p) => Number(p.visibility == null ? 0 : p.visibility));
      if (!points.every((p) => p.every(Number.isFinite)) || !confidence.every(Number.isFinite))
        throw new Error('invalid_points');
    } catch (_) {
      return [false, 0, '关键点数据无效', null];
    }
    const base = this.exercise === 'squat' ? [11, 23, 25, 27] : [11, 13, 15, 23, 25, 27];
    let required;
    if (this.view === 'front') required = base.concat(base.map((p) => p + 1)).sort((a, b) => a - b);
    else {
      if (this.side == null || (['prepare', 'ready'].includes(this.phase) && !this.current))
        this.side =
          Math.min(...base.map((i) => confidence[i])) >=
          Math.min(...base.map((i) => confidence[i + 1]))
            ? 'left'
            : 'right';
      required = base.map((p) => p + (this.side === 'right' ? 1 : 0));
    }
    const score = mean(required.map((i) => confidence[i]));
    const threshold =
      this.last_valid || this.current
        ? this.tracking_visibility_threshold
        : this.visibility_threshold;
    this.quality_details = {
      minimum_score: round(Math.min(...required.map((i) => confidence[i])), 3),
      required_joints: required.slice(),
      missing_joints: required
        .filter((i) => confidence[i] < threshold)
        .map((i) => ({
          index: i,
          name: JOINT_NAMES[i],
          score: round(confidence[i], 3),
          threshold,
        })),
    };
    if (this.quality_details.missing_joints.length)
      return [
        false,
        score,
        this.quality_details.missing_joints
          .map((j) => j.name + '可见度' + Math.round(j.score * 100) + '%')
          .join('、') +
          '，低于' +
          Math.round(threshold * 100) +
          '%；请保持这些关节入镜',
        null,
      ];
    if (
      required.some(
        (i) =>
          !(
            points[i][0] >= 0.015 * width &&
            points[i][0] <= 0.985 * width &&
            points[i][1] >= 0.015 * height &&
            points[i][1] <= 0.985 * height
          )
      )
    )
      return [false, score, '身体被画面裁切，请退后并保持全身入镜', null];
    const offset = this.view === 'side' && this.side === 'right' ? 1 : 0;
    const shoulder = points[11 + offset],
      hip = points[23 + offset],
      ankle = points[27 + offset],
      torso = distance(shoulder, hip);
    if (
      torso < Math.min(width, height) * 0.045 ||
      distance(hip, ankle) < Math.min(width, height) * 0.075
    )
      return [false, score, '人体过小或关键点重叠，请调整距离', null];
    if (this.view === 'front' && Math.abs(points[23][0] - points[24][0]) < torso * 0.22)
      return [false, score, '请正对摄像头，正面机位需要左右髋清晰可见', null];
    if (
      this.view === 'side' &&
      Math.min(confidence[11], confidence[12]) >= 0.55 &&
      distance(points[11], points[12]) > torso * 0.7
    )
      return [false, score, '侧面角度偏离过大，请侧身对准摄像头', null];
    if (
      ['plank', 'pushup'].includes(this.exercise) &&
      Math.abs(ankle[0] - shoulder[0]) / Math.max(distance(shoulder, ankle), 1) < 0.65
    )
      return [false, score, '请使用侧面横向支撑姿态，并保持肩髋踝入镜', null];
    if (
      this.last_points &&
      Math.max(...required.map((i) => distance(points[i], this.last_points[i]))) >
        0.27 * Math.hypot(width, height)
    ) {
      this.last_points = points;
      return [false, score, '关键点发生不连续跳变，等待稳定跟踪', null];
    }
    return [true, score, '关键点可靠', points];
  }
  _extract(points, now) {
    const side = this.view === 'side' && this.side === 'right' ? 1 : 0;
    const [shoulder, elbow, wrist, hip, knee, ankle] = [11, 13, 15, 23, 25, 27].map(
      (i) => points[i + side]
    );
    const torso = distance(shoulder, hip),
      kneeAngle = angle(hip, knee, ankle),
      elbowAngle = this.exercise === 'squat' ? null : angle(shoulder, elbow, wrist);
    const tilt =
      (Math.atan2(Math.abs(shoulder[0] - hip[0]), Math.abs(shoulder[1] - hip[1])) * 180) / Math.PI;
    const hipOffset = signedHipOffset(shoulder, hip, ankle),
      hipHeight = (knee[1] - hip[1]) / Math.max(distance(knee, ankle), 1);
    let inward = 0,
      leftInward = 0,
      rightInward = 0,
      primary;
    if (this.view === 'front') {
      const width = Math.abs(points[23][0] - points[24][0]),
        center = (points[23][0] + points[24][0]) / 2;
      leftInward = Math.max(
        0,
        ((points[25][0] - points[27][0]) * (points[27][0] < center ? 1 : -1)) / width
      );
      rightInward = Math.max(
        0,
        ((points[26][0] - points[28][0]) * (points[28][0] < center ? 1 : -1)) / width
      );
      inward = Math.max(leftInward, rightInward);
      // A frontal knee angle is a coronal projection, not the side-view knee
      // extension angle: a normal wide stance can project below 168 degrees.
      // Establish neutral only with BOTH legs extended and hips sufficiently
      // above knees, normalized by each shin rather than torso proportions.
      const pelvisY = (points[23][1] + points[24][1]) / 2;
      const uprightCandidate = [0, 1].every(
        (i) =>
          angle(points[23 + i], points[25 + i], points[27 + i]) >= 150 &&
          (points[25 + i][1] - points[23 + i][1]) /
            Math.max(distance(points[25 + i], points[27 + i]), 1) >=
            0.7
      );
      if (this.front_reference == null && uprightCandidate) this.front_reference = pelvisY;
      else if (
        this.front_reference != null &&
        ['prepare', 'ready'].includes(this.phase) &&
        uprightCandidate
      )
        this.front_reference = Math.min(this.front_reference, pelvisY);
      primary =
        this.front_reference == null
          ? 0
          : clamp(175 - (125 * (pelvisY - this.front_reference)) / torso, 40, 180);
    } else primary = this.exercise === 'squat' ? kneeAngle : elbowAngle;
    if (this.shoulder_reference == null) this.shoulder_reference = shoulder[1];
    // Myer et al. 2014: trunk roughly parallel to the shin at depth.
    const shinTilt =
      (Math.atan2(Math.abs(knee[0] - ankle[0]), Math.max(Math.abs(ankle[1] - knee[1]), 1e-6)) *
        180) /
      Math.PI;
    const hipWidth = Math.max(Math.abs(points[23][0] - points[24][0]), 1e-6),
      ankleWidth = Math.abs(points[27][0] - points[28][0]);
    const f = {
      shin_tilt: shinTilt,
      trunk_shin: tilt - shinTilt,
      stance_ratio: this.view === 'front' ? ankleWidth / hipWidth : null,
      knee_ankle_ratio:
        this.view === 'front'
          ? Math.abs(points[25][0] - points[26][0]) / Math.max(ankleWidth, 1e-6)
          : null,
      angle: primary,
      knee_angle: kneeAngle,
      elbow_angle: elbowAngle,
      trunk_tilt: tilt,
      hip_offset: hipOffset,
      hip_height: hipHeight,
      knee_inward: inward,
      left_knee_inward: leftInward,
      right_knee_inward: rightInward,
      shoulder_drop: (shoulder[1] - this.shoulder_reference) / torso,
      torso_length: torso,
      pelvis_y: hip[1],
      shoulder_y: shoulder[1],
      torso_leg_ratio: torso / Math.max(distance(hip, knee) + distance(knee, ankle), 1),
    };
    if (!this.ablations.smoothing)
      [
        'angle',
        'knee_angle',
        'elbow_angle',
        'trunk_tilt',
        'hip_offset',
        'hip_height',
        'knee_inward',
        'shoulder_drop',
      ].forEach((key) => {
        if (f[key] == null) return;
        const beta = key.includes('angle') || key === 'trunk_tilt' ? 0.04 : 0.8;
        if (!this.filters[key]) this.filters[key] = new OneEuro({ beta });
        f[key] = this.filters[key].filter(f[key], now);
      });
    this.hip_window.push([now, f.hip_offset]);
    while (this.hip_window.length && now - this.hip_window[0][0] > 0.8) this.hip_window.shift();
    f.stability = detrendedRms(this.hip_window);
    f.side = this.side || 'both';
    f.angle_semantics =
      this.view === 'front' ? 'frontal_pelvis_displacement_proxy' : 'pixel_corrected_joint_angle';
    return f;
  }
  _emit(label, value, threshold, now, phase, branch, extra) {
    const cycleKey = this.exercise === 'plank' ? -1 : this.cycles.length,
      key = cycleKey + ':' + label;
    this.current_labels.add(label);
    if (
      this.label_last[key] != null &&
      now - this.label_last[key] < (this.exercise === 'plank' ? 5 : 1000)
    )
      return null;
    const result = makeFeedback(
      label,
      value,
      threshold,
      now,
      phase || this.phase,
      Object.assign({ branch: branch || 'absolute' }, extra || {})
    );
    this.feedback.push(result);
    this.label_last[key] = now;
    return result;
  }
  _posture(f, now) {
    if (this.ablations.features) return [];
    let candidates = [];
    if (
      this.exercise === 'squat' &&
      this.view === 'side' &&
      ['descent', 'bottom', 'ascent'].includes(this.phase)
    )
      candidates.push(
        ['squat_trunk_lean', f.trunk_tilt > 45, f.trunk_tilt, 45],
        ['squat_trunk_shin', f.trunk_shin < TRUNK_SHIN, f.trunk_shin, TRUNK_SHIN]
      );
    else if (this.exercise === 'squat' && this.view === 'front') {
      // A wide stance puts the knees inside the ankles without valgus; report the stance instead.
      const wide = f.stance_ratio > STANCE_WIDE;
      candidates.push(['squat_stance_wide', wide, f.stance_ratio, STANCE_WIDE]);
      if (['descent', 'ascent', 'bottom'].includes(this.phase) && !wide)
        candidates.push([
          'squat_knee_valgus',
          f.knee_inward > KNEE_INWARD,
          f.knee_inward,
          KNEE_INWARD,
        ]);
    } else if (this.exercise === 'pushup')
      candidates = [
        ['pushup_hip_sag', f.hip_offset < -0.065, f.hip_offset, -0.065],
        [
          'pushup_instability',
          f.stability > this.parameters.stability_tolerance,
          f.stability,
          this.parameters.stability_tolerance,
        ],
      ];
    else if (this.exercise === 'plank')
      candidates = [
        ['plank_hips_high', f.hip_offset > 0.065, f.hip_offset, 0.065],
        ['plank_hip_sag', f.hip_offset < -0.065, f.hip_offset, -0.065],
      ];
    const applicable = candidates.map((c) => c[0]),
      result = [];
    Object.keys(this.label_since).forEach((label) => {
      if (!applicable.includes(label)) delete this.label_since[label];
    });
    candidates.forEach(([label, condition, value, threshold]) => {
      if (!condition) {
        delete this.label_since[label];
        return;
      }
      if (this.label_since[label] == null) this.label_since[label] = now;
      if (now - this.label_since[label] >= 0.3) {
        const extra = { duration_seconds: round(now - this.label_since[label], 3) };
        this._emit(label, value, threshold, now, null, 'absolute', extra);
        result.push(
          Object.assign(
            makeFeedback(
              label,
              value,
              threshold,
              now,
              this.phase,
              Object.assign({ branch: 'absolute' }, extra)
            ),
            { active: true, emission: 'realtime' }
          )
        );
      }
    });
    return result;
  }
  _newCycle(now, f) {
    this.current = {
      start_time: now,
      side: this.side,
      minimum_angle: f.angle,
      points: [],
      labels: [],
      max_shoulder_drop: f.shoulder_drop,
      minimum_hip_height: f.hip_height,
    };
    this.current_labels.clear();
  }
  _complete(now, complete, reason) {
    complete = complete == null ? true : complete;
    reason = reason || 'full_cycle';
    if (!this.current) return null;
    const current = this.current,
      points = current.points;
    delete current.points;
    current.profile = cycleProfile(points, current.start_time, now);
    current.replay = packReplay(current.replay, this.frame_size);
    Object.assign(current, {
      end_time: now,
      duration_seconds: now - current.start_time,
      index: this.cycles.length + 1,
      complete,
      reason,
      quality_independent_of_count: true,
      template_version: 'synthetic-reference-1.0-provisional',
    });
    const countedAtCrossing = current._counted_at_crossing || false;
    delete current._counted_at_crossing;
    if (complete && !countedAtCrossing) this.reps++;
    else if (!complete) this.partial_reps++;
    if (this.view === 'side') {
      if (
        this.exercise === 'squat' &&
        (current.minimum_angle > SQUAT_DEPTH_ANGLE ||
          current.minimum_hip_height > SQUAT_DEPTH_HIP_HEIGHT)
      )
        this._emit(
          'squat_depth',
          current.minimum_angle,
          SQUAT_DEPTH_ANGLE,
          now,
          'bottom',
          'absolute',
          {
            hip_height: current.minimum_hip_height,
            hip_height_threshold: SQUAT_DEPTH_HIP_HEIGHT,
            complete_cycle: complete,
          }
        );
      else if (
        this.exercise === 'pushup' &&
        (current.minimum_angle > 100 || current.max_shoulder_drop < 0.25)
      )
        this._emit('pushup_depth', current.minimum_angle, 100, now, 'bottom', 'absolute', {
          shoulder_drop: current.max_shoulder_drop,
          shoulder_drop_threshold: 0.25,
          complete_cycle: complete,
        });
    }
    const stances = points
      .map((p) => p.stance_ratio)
      .filter((v) => v != null)
      .sort((a, b) => a - b);
    const wideStance = stances.length > 0 && stances[stances.length >> 1] > STANCE_WIDE;
    current.dtw = [];
    if (this.use_dtw && complete) {
      const scales = { angle: 45 };
      if (!this.ablations.features)
        Object.assign(
          scales,
          this.view === 'front'
            ? { knee_inward: 0.18 }
            : this.exercise === 'squat'
              ? { trunk_tilt: 25 }
              : { hip_offset: 0.065, stability: 0.018 }
        );
      ['descent', 'bottom', 'ascent'].forEach((phase) => {
        const selected = points.filter((p) => p.phase === phase),
          match = phaseDtw(selected, referenceTemplate(this.exercise, this.view, phase), scales);
        Object.assign(match, {
          phase,
          template_id: `${this.exercise}-${this.view}-${phase}-synthetic-v1`,
          source: 'synthetic_engineering_reference',
          review_status: 'provisional',
        });
        current.dtw.push(match);
        if (!match.valid || selected[selected.length - 1].time - selected[0].time < 0.3) return;
        const trace = match.residual_trace,
          extra = {
            template_id: match.template_id,
            metric_semantics: 'directed_template_residual',
          };
        const emitResidual = (label, key, threshold) => {
          if (sustainedResidual(trace, key, threshold))
            this._emit(
              label,
              threshold >= 0
                ? Math.max(...trace.map((p) => p[key]))
                : Math.min(...trace.map((p) => p[key])),
              threshold,
              now,
              phase,
              'trajectory',
              extra
            );
        };
        if (this.view === 'side' && this.exercise === 'squat')
          emitResidual('squat_trunk_lean', 'trunk_tilt', 24);
        if (this.exercise === 'pushup') {
          emitResidual('pushup_hip_sag', 'hip_offset', -0.065);
          emitResidual('pushup_instability', 'stability', this.parameters.stability_tolerance);
        }
        // The front template's knee_inward is 0, so the residual is the absolute
        // value; keep both branches on the calibrated boundary.
        if (this.view === 'front' && !wideStance)
          emitResidual('squat_knee_valgus', 'knee_inward', KNEE_INWARD);
        if (this.view === 'side' && phase === 'bottom')
          emitResidual(this.exercise === 'squat' ? 'squat_depth' : 'pushup_depth', 'angle', 15);
      });
    }
    current.labels = Array.from(this.current_labels).sort();
    current.posture_acceptable = !current.labels.length;
    this.cycles.push(current);
    this.current = null;
    this.current_labels.clear();
    this._transition('recovery', now, reason);
    this._transition('ready', now, 'starting_posture_reconfirmed');
    return current;
  }
  _recordPoint(f, now, phase) {
    this.current.minimum_angle = Math.min(this.current.minimum_angle, f.angle);
    this.current.max_shoulder_drop = Math.max(this.current.max_shoulder_drop, f.shoulder_drop);
    this.current.minimum_hip_height = Math.min(this.current.minimum_hip_height, f.hip_height);
    this.current.points.push(Object.assign({}, f, { time: now, phase }));
    if (this.last_points && this.frame_size)
      (this.current.replay = this.current.replay || []).push({
        time: now,
        points: this.last_points,
        angle: f.angle,
        trunk_tilt: f.trunk_tilt,
      });
  }
  _dynamic(f, now, dt) {
    const value = f.angle,
      velocity = this.last_angle != null && dt > 0 ? (value - this.last_angle) / dt : 0;
    this.last_angle = value;
    const top = value >= this.parameters.ready_angle,
      descent = value < this.parameters.descent_angle;
    if (this.method === 'B0') {
      const crossing =
        this.previous_primary != null &&
        this.previous_primary > this.parameters.bottom_angle &&
        value <= this.parameters.bottom_angle;
      this.previous_primary = value;
      if (descent && !this.current) this._newCycle(now, f);
      if (crossing && this.current && !this.current._counted_at_crossing) {
        this.reps++;
        this.current._counted_at_crossing = true;
        this.current.count_event_time = now;
      }
      const phase = top
        ? 'ready'
        : value <= this.parameters.bottom_angle
          ? 'bottom'
          : velocity > 0
            ? 'ascent'
            : 'descent';
      this._transition(phase, now, 'B0_frame_threshold');
      if (this.current) {
        this._recordPoint(f, now, phase);
        if (top)
          return this._complete(
            now,
            Boolean(this.current._counted_at_crossing),
            'B0_threshold_event_reset'
          );
        if (this.current.points.length > 1800 || now - this.current.start_time > 45)
          this._reset(now, 'cycle_timeout_reconfirm_start');
      }
      return null;
    }
    const downEvidence = this._motionEvidence('descent', descent, now, velocity < -1);
    const bottomEvidence = this._motionEvidence(
      'bottom',
      value <= this.parameters.bottom_angle,
      now
    );
    const topEvidence = this._motionEvidence('top', top, now);
    const riseEvidence = this._motionEvidence(
      'rise',
      Boolean(this.current) && value >= this.current.minimum_angle + 8,
      now,
      velocity > 1
    );
    if (this.phase === 'prepare') {
      if (topEvidence.confirmed) {
        this._transition('ready', now, 'initial_posture_confirmed');
        this.last_reset_reason = null;
      }
    } else if (this.phase === 'ready') {
      if (downEvidence.confirmed && downEvidence.directed) {
        this._newCycle(now, f);
        this._transition('descent', now, 'decreasing_angle_below_exit_threshold');
        if (bottomEvidence.confirmed)
          this._transition('bottom', now, 'counting_amplitude_confirmed');
      }
    } else if (this.phase === 'descent') {
      // At ordinary frame rates retain the phase-local confirmation window
      // used for trajectory segmentation. With sparse sampling a whole
      // confirmation window fits between observations: credit the threshold
      // evidence already seen on entry instead of requiring a redundant frame.
      if (
        this._confirmed('bottom', value <= this.parameters.bottom_angle, now) ||
        (dt >= this.parameters.confirmation_seconds && bottomEvidence.confirmed)
      )
        this._transition('bottom', now, 'counting_amplitude_confirmed');
      else if (topEvidence.confirmed)
        return this._complete(now, false, 'returned_without_bottom_confirmation');
    } else if (this.phase === 'bottom') {
      if (riseEvidence.confirmed && riseEvidence.directed) {
        this._transition('ascent', now, 'rising_above_bottom_hysteresis');
        if (topEvidence.confirmed) return this._complete(now);
      }
    } else if (this.phase === 'ascent' && topEvidence.confirmed) return this._complete(now);
    if (this.current) {
      this._recordPoint(f, now, this.phase);
      if (this.current.points.length > 1800 || now - this.current.start_time > 45)
        this._reset(now, 'cycle_timeout_reconfirm_start');
    }
    return null;
  }
  _countingDiagnostic(valid, reason, features) {
    const base = {
      phase: this.phase,
      reason: '',
      message: '',
      required_action: '',
      complete_cycle_required: this.exercise !== 'plank',
      angle: features ? round(features.angle, 2) : null,
      thresholds: {
        ready: this.parameters.ready_angle,
        descent: this.parameters.descent_angle,
        bottom: this.parameters.bottom_angle,
      },
      reset_reason: this.last_reset_reason,
    };
    if (!valid)
      return Object.assign(base, {
        reason: 'tracking_unreliable',
        message: reason,
        required_action: 'restore_tracking',
      });
    if (this.exercise === 'plank')
      return Object.assign(
        base,
        this.phase === 'hold'
          ? {
              reason: 'hold_accumulating',
              message: '姿态有效，正在累计保持时间',
              required_action: 'keep_holding',
            }
          : {
              reason: 'hold_not_confirmed',
              message: '请保持肩、髋、踝稳定对齐，确认后开始计时',
              required_action: 'align_body',
            }
      );
    if (this.phase === 'prepare') {
      if (this.view === 'front' && this.front_reference == null)
        return Object.assign(base, {
          reason: 'standing_reference_required',
          message: '请先自然站直，双侧髋、膝、踝入镜，建立正面起始位置',
          required_action: 'stand_upright',
        });
      return Object.assign(base, {
        reason:
          this.last_reset_reason === 'frame_gap_reconfirm_start'
            ? 'sampling_gap'
            : 'starting_posture_required',
        message:
          this.last_reset_reason === 'frame_gap_reconfirm_start'
            ? '采样间隔过长，已中断未完成动作；请恢复起始姿态重新确认'
            : this.exercise === 'squat'
              ? '请先站直并稍作保持，确认后再下蹲'
              : '请先伸直手臂保持起始支撑姿态',
        required_action: 'confirm_start',
      });
    }
    if (this.phase === 'ready')
      return Object.assign(base, {
        reason:
          features.angle < this.parameters.descent_angle
            ? 'descent_pending_confirmation'
            : 'ready_for_next_cycle',
        message:
          features.angle < this.parameters.descent_angle
            ? '已观察到下降，等待连续姿态确认'
            : '起始姿态已确认，完成下降和起身后计数',
        required_action: 'begin_or_continue_descent',
      });
    if (this.phase === 'descent')
      return Object.assign(base, {
        reason: 'bottom_not_confirmed',
        message: '已开始下降，请继续完成动作幅度并起身',
        required_action: 'reach_bottom_then_rise',
      });
    if (this.phase === 'bottom')
      return Object.assign(base, {
        reason: 'bottom_confirmed_waiting_rise',
        message: '已达到计数幅度，请完整起身；回到起始姿态后计数',
        required_action: 'return_to_start',
      });
    return Object.assign(base, {
      reason: 'recovery_not_confirmed',
      message:
        this.exercise === 'squat'
          ? '正在起身，请站直并稍作保持以完成本次计数'
          : '正在回推，请伸直手臂以完成本次计数',
      required_action: 'confirm_recovery',
    });
  }
  processFrame(frame) {
    const started = clock();
    if (this.finished) throw new Error('session_already_finished');
    const timestampMs = Number(frame.timestamp == null ? 0 : frame.timestamp);
    if (!Number.isFinite(timestampMs)) throw new Error('invalid_timestamp');
    this.frames++;
    this.synthetic = this.synthetic || Boolean(frame.synthetic);
    const result = {
      frame_id: frame.frame_id == null ? this.frames - 1 : frame.frame_id,
      timestamp: frame.timestamp,
      exercise: this.exercise,
      view: this.view,
      method_version: METHOD_VERSION,
      calibration_version: this.calibration_version,
      feedback: [],
      active_labels: [],
      features: {},
      landmarks: frame.landmarks || [],
      analysis_location: 'device',
    };
    if (this.last_timestamp_ms != null && timestampMs <= this.last_timestamp_ms) {
      this.label_since = {};
      this.confirmations = {};
      this.motion_evidence = {};
      this.last_valid = false;
      const reason = '帧时间戳必须严格递增';
      return Object.assign(result, {
        quality: { valid: false, score: 0, minimum_score: 0, missing_joints: [], reason },
        counting: this._countingDiagnostic(false, reason),
        status: 'unassessable',
        phase: 'unassessable',
        phase_name: '无法评价',
        reps: this.reps,
        partial_reps: this.partial_reps,
        hold_seconds: round(this.hold_seconds, 3),
        processing_ms: 0,
      });
    }
    if (this.timestamp_origin_ms == null) {
      this.timestamp_origin_ms = timestampMs;
      this.start_time = 0;
    }
    const now = (timestampMs - this.timestamp_origin_ms) / 1000;
    // Compare intervals from raw millisecond timestamps. Subtracting separately
    // rounded relative seconds can make exactly 1000 ms appear greater than 1 s.
    const dt = this.last_timestamp_ms == null ? 0 : (timestampMs - this.last_timestamp_ms) / 1000;
    this.last_timestamp_ms = timestampMs;
    this.last_time = now;
    if (dt > this.max_frame_gap_seconds) {
      this._reset(now, 'frame_gap_reconfirm_start');
      this.last_valid = false;
      this.standing_run = this.hold_run = 0;
    }
    // Evaluate elapsed loss on recovery too: one missing frame at a slow live
    // cadence can represent >.5 s even when the next frame is already valid.
    if (this.invalid_since != null && now - this.invalid_since >= 0.5)
      this._reset(now, 'tracking_interruption_reconfirm_start');
    const frameWidth = Number(frame.width == null ? 640 : frame.width),
      frameHeight = Number(frame.height == null ? 480 : frame.height);
    let [valid, score, reason, points] = this._quality(frame.landmarks, frameWidth, frameHeight);
    this.frame_size = [frameWidth, frameHeight];
    let features, displayPhase;
    if (valid) {
      try {
        features = this._extract(points, now);
      } catch (_) {
        valid = false;
        reason = '关键关节几何退化，请调整机位';
      }
    }
    if (!valid) {
      if (this.invalid_since == null) this.invalid_since = now;
      if (now - this.invalid_since >= 0.5)
        this._reset(now, 'tracking_interruption_reconfirm_start');
      this.confirmations = {};
      this.motion_evidence = {};
      this.label_since = {};
      this.last_valid = false;
      this.standing_run = this.hold_run = 0;
      displayPhase = 'unassessable';
    } else {
      this.invalid_since = null;
      this.valid_frames++;
      this.last_points = points;
      features.time = now;
      Object.keys(features).forEach((key) => {
        result.features[key] =
          typeof features[key] === 'number' ? round(features[key]) : features[key];
      });
      this.features_history.push(features);
      if (this.exercise === 'plank') {
        const good = Math.abs(features.hip_offset) <= 0.065 && features.knee_angle >= 150;
        if (good) {
          if (this.phase === 'hold' && this.last_valid && dt <= 0.65) this.hold_seconds += dt;
          else if (this._confirmed('hold', true, now, 0.3))
            this._transition('hold', now, 'stable_alignment_confirmed');
        } else this._transition('invalid_hold', now, 'posture_outside_hold_boundary');
        result.feedback = this._posture(features, now);
      } else {
        const feedbackStart = this.feedback.length,
          cycle = this._dynamic(features, now, dt),
          cycleFeedback = cycle ? this.feedback.slice(feedbackStart) : [];
        if (this.phase === 'ready' && features.angle >= this.parameters.ready_angle)
          this.shoulder_reference = features.shoulder_y;
        result.feedback = this._posture(features, now);
        if (cycle) {
          result.cycle = cycle;
          result.feedback.push(
            ...cycleFeedback.map((item) =>
              Object.assign({}, item, { active: false, emission: 'cycle_summary' })
            )
          );
        }
      }
      result.active_labels = sortedUnique(
        result.feedback.filter((item) => item.active).map((item) => item.label)
      );
      const upright =
        this.exercise === 'squat' && features.knee_angle >= 160 && features.trunk_tilt < 20;
      const holdGood =
        this.exercise === 'plank'
          ? this.phase === 'hold'
          : this.exercise === 'pushup'
            ? this.phase === 'ready' && Math.abs(features.hip_offset) < 0.065
            : this.phase === 'ready' && features.trunk_tilt < 20;
      // Calibration duration evidence stays stricter than the optional live
      // dynamic-cycle gap allowance; it does not fill slow-sampling intervals.
      const contiguousCalibration = this.last_valid && dt <= 0.65;
      const safeDt = contiguousCalibration ? dt : 0;
      if (!contiguousCalibration) this.standing_run = this.hold_run = 0;
      this.standing_run = upright ? this.standing_run + safeDt : 0;
      this.hold_run = holdGood ? this.hold_run + safeDt : 0;
      this.standing_seconds = Math.max(this.standing_seconds, this.standing_run);
      this.stable_hold_seconds = Math.max(this.stable_hold_seconds, this.hold_run);
      if (this.phase === 'ready') this.ready_angles.push(features.angle);
      this.last_valid = true;
      displayPhase = this.phase;
    }
    const elapsed = clock() - started;
    this.latencies.push(elapsed);
    return Object.assign(result, {
      quality: Object.assign({ valid, score: round(score, 3), reason }, this.quality_details),
      counting: this._countingDiagnostic(valid, reason, features),
      status: !valid
        ? 'unassessable'
        : ['prepare', 'ready'].includes(this.phase)
          ? 'ready'
          : 'evaluating',
      phase: displayPhase,
      phase_name: PHASE_NAMES[displayPhase],
      reps: this.reps,
      partial_reps: this.partial_reps,
      hold_seconds: round(this.hold_seconds, 3),
      processing_ms: round(elapsed, 3),
    });
  }
  calibrationData() {
    return {
      exercise: this.exercise,
      view: this.view,
      standing_seconds: round(this.standing_seconds, 3),
      stable_hold_seconds: round(this.stable_hold_seconds, 3),
      ready_angle_median: median(this.ready_angles),
      cycle_min_angles: this.cycles.filter((c) => c.complete).map((c) => c.minimum_angle),
      stability_median: median(this.features_history.map((f) => f.stability)),
      body_proportions: {
        torso_leg_ratio: median(this.features_history.map((f) => f.torso_leg_ratio)),
      },
      coverage: this.frames ? this.valid_frames / this.frames : 0,
      posture_labels: sortedUnique(
        this.feedback.filter((f) => f.kind === 'posture').map((f) => f.label)
      ),
      synthetic: this.synthetic,
      method_version: METHOD_VERSION,
      evidence_source: 'local_landmark_analysis',
    };
  }
  finish() {
    if (this.finished) return this.finished_report;
    if (this.current) {
      const countedEvent = this.method === 'B0' && Boolean(this.current._counted_at_crossing);
      this._complete(
        this.last_time || 0,
        countedEvent,
        countedEvent ? 'B0_counted_event_at_session_end' : 'session_ended_before_full_recovery'
      );
    }
    if (this.exercise === 'plank' && this.hold_seconds < this.target_seconds)
      this._emit(
        'plank_duration',
        this.hold_seconds,
        this.target_seconds,
        this.last_time || 0,
        'finish'
      );
    this.finished = true;
    const postureLabels = sortedUnique(
      this.feedback.filter((f) => f.kind === 'posture').map((f) => f.label)
    );
    const duration = Math.max(0, (this.last_time || 0) - (this.start_time || 0)),
      orderedLatency = this.latencies.slice().sort((a, b) => a - b),
      metrics = {};
    [
      'knee_angle',
      'elbow_angle',
      'trunk_tilt',
      'hip_offset',
      'knee_inward',
      'stability',
      'shoulder_drop',
    ].forEach((key) => {
      const values = this.features_history.map((p) => p[key]).filter((v) => v != null);
      metrics[key] = values.length
        ? {
            min: round(
              values.reduce((a, b) => Math.min(a, b)),
              5
            ),
            max: round(
              values.reduce((a, b) => Math.max(a, b)),
              5
            ),
            mean: round(mean(values), 5),
          }
        : { min: null, max: null, mean: null };
    });
    const full = this.cycles.filter((c) => c.complete),
      distances = [];
    this.cycles.forEach((c) =>
      c.dtw.forEach((d) => {
        if (d.valid) distances.push(d.distance);
      })
    );
    Object.assign(metrics, {
      min_knee_angle:
        full.length && this.exercise === 'squat' && this.view === 'side'
          ? mean(full.map((c) => c.minimum_angle))
          : null,
      min_elbow_angle:
        full.length && this.exercise === 'pushup' ? mean(full.map((c) => c.minimum_angle)) : null,
      hold_seconds: round(this.hold_seconds, 3),
      dtw_distance: mean(distances),
    });
    const achieved =
      this.exercise === 'plank'
        ? this.hold_seconds >= this.target_seconds
        : this.reps >= this.target_reps;
    const summary = {
      reps: this.reps,
      partial_reps: this.partial_reps,
      interrupted_cycles: this.interrupted_cycles,
      hold_seconds: round(this.hold_seconds, 3),
      target_reps: this.target_reps,
      target_seconds: this.target_seconds,
      target_achieved: achieved,
      coverage: this.frames ? round(this.valid_frames / this.frames, 5) : 0,
      duration_seconds: round(duration, 3),
      frames: this.frames,
      valid_frames: this.valid_frames,
      average_latency_ms: this.latencies.length ? round(mean(this.latencies), 3) : 0,
      p95_latency_ms: orderedLatency.length
        ? round(
            orderedLatency[
              Math.min(orderedLatency.length - 1, Math.ceil(0.95 * orderedLatency.length) - 1)
            ],
            3
          )
        : 0,
      fps: duration ? round(this.frames / duration, 2) : 0,
      posture_labels: postureLabels,
      task_completion: {
        achieved,
        kind: this.exercise === 'plank' ? 'duration' : 'repetitions',
        target: this.exercise === 'plank' ? this.target_seconds : this.target_reps,
        actual: this.exercise === 'plank' ? round(this.hold_seconds, 3) : this.reps,
      },
      acceptable_cycles: this.cycles.filter((c) => c.complete && c.posture_acceptable).length,
      review_status: 'provisional',
      synthetic: this.synthetic,
      latency_scope: 'local_landmark_analysis_only_not_camera_to_display',
    };
    this.finished_report = {
      summary,
      feedback: this.feedback,
      cycles: this.cycles,
      state_log: this.state_log,
      metrics,
      method: this.method,
      method_version: METHOD_VERSION,
      calibration_version: this.calibration_version,
      calibration_data: this.calibrationData(),
      parameters: this.parameters,
      ablations: this.ablations,
      review_status: 'provisional',
      time_basis: 'seconds_since_first_frame',
      timestamp_origin_ms: this.timestamp_origin_ms,
      analysis_location: 'device',
      reference_method_version: PYTHON_REFERENCE_VERSION,
      sampling_policy: {
        max_frame_gap_seconds: this.max_frame_gap_seconds,
        confirmation_seconds: this.parameters.confirmation_seconds,
        invalid_tracking_reset_seconds: 0.5,
      },
      timeline: this.exercise === 'plank' ? holdTimeline(this.features_history, 5) : null,
    };
    return this.finished_report;
  }
  // Aliases keep diagnostic tooling compatible with exported Python field names.
  process_frame(frame) {
    return this.processFrame(frame);
  }
  calibration_data() {
    return this.calibrationData();
  }
}
module.exports = {
  AnalysisEngine,
  packReplay,
  unpackReplay,
  REPLAY_JOINTS,
  METHOD_VERSION,
  PYTHON_REFERENCE_VERSION,
  DEFAULTS,
  PARAMETER_BOUNDS,
  EXERCISE_DEFAULTS,
  EXERCISE_BOUNDS,
  SQUAT_DEPTH_ANGLE,
  SQUAT_DEPTH_HIP_HEIGHT,
  KNEE_INWARD,
  TRUNK_SHIN,
  STANCE_WIDE,
  defaultsFor,
  boundsFor,
  PHASE_NAMES,
  METHODS,
  angle,
  signedHipOffset,
  detrendedRms,
  sustainedResidual,
};
