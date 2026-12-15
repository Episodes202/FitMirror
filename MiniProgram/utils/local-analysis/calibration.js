'use strict';
const { KNEE_INWARD, METHOD_VERSION, boundsFor, defaultsFor } = require('./engine');
const { clamp, median, mean, round, fingerprint } = require('./common');

function calibrate(exercise, view, sessions) {
  sessions = sessions || [];
  if (
    !['squat', 'pushup', 'plank'].includes(exercise) ||
    !['side', 'front'].includes(view) ||
    (exercise !== 'squat' && view !== 'side')
  )
    throw new Error('unsupported_exercise_or_view');
  const generic = defaultsFor(exercise),
    bounds = boundsFor(exercise);
  const evidence = sessions.map((s) => Object.assign({}, s.calibration_data || {}));
  const version = 'local-cal-1.0-' + fingerprint({ exercise, view, evidence });
  const result = {
    exercise,
    view,
    status: 'fallback',
    parameters: Object.assign({}, generic, { version: 'generic-1.0' }),
    generic_parameters: generic,
    adjustments: {},
    bounds,
    reason: '缺少可靠的校准证据，继续使用通用参数',
    version,
    review_status: 'provisional',
    method_version: METHOD_VERSION,
    created_at: new Date().toISOString(),
    source_session_ids: sessions.map((s) => s.id || null),
    fixed_boundaries: {
      hip_sag: -0.065,
      hips_high: 0.065,
      knee_inward: KNEE_INWARD,
      trunk_tilt: 45,
    },
    evidence: { standing_seconds: 0, stable_hold_seconds: 0, complete_cycles: 0 },
    alpha: 0.25,
    analysis_location: 'device',
  };
  if (!sessions.length) return result;
  if (
    sessions.some(
      (s, i) =>
        evidence[i].synthetic || s.synthetic || s.source === 'demo' || (s.summary || {}).synthetic
    )
  )
    return Object.assign(result, {
      reason: '合成演示数据仅验证流程，不能作为真实个人校准；已回退通用参数',
      synthetic: true,
    });
  if (
    evidence.some(
      (e) => e.evidence_source !== 'local_landmark_analysis' || e.method_version !== METHOD_VERSION
    )
  )
    return Object.assign(result, {
      reason: '缺少当前本地引擎的关键点证据，填写秒数不能替代实际采集',
    });
  if (evidence.some((e) => !(e.coverage >= 0.9)))
    return Object.assign(result, { reason: '校准片段可评价覆盖率不足90%，请重新采集' });
  if (evidence.some((e) => e.posture_labels && e.posture_labels.length))
    return Object.assign(result, { reason: '校准片段存在姿态偏差，不能用错误历史放宽规范边界' });
  const standing = [],
    motion = [],
    hold = [];
  sessions.forEach((session, i) => {
    const data = evidence[i],
      stage = session.calibration_stage;
    if (stage === 'standing') standing.push(data);
    else if (['motion', 'cycles'].includes(stage)) motion.push(data);
    else if (stage === 'hold') hold.push(data);
    else {
      if (data.standing_seconds >= 3) standing.push(data);
      if (data.cycle_min_angles && data.cycle_min_angles.length) motion.push(data);
      if (data.stable_hold_seconds >= 10) hold.push(data);
    }
  });
  if (motion.concat(hold).some((d) => d.exercise !== exercise || d.view !== view))
    return Object.assign(result, { reason: '动作或机位与校准目标不一致，已回退通用参数' });
  const standingDuration = Math.max(0, ...standing.map((d) => d.standing_seconds || 0)),
    holdDuration = Math.max(0, ...hold.map((d) => d.stable_hold_seconds || 0));
  const angles = [];
  motion.forEach((d) => angles.push(...(d.cycle_min_angles || [])));
  result.evidence = {
    standing_seconds: standingDuration,
    stable_hold_seconds: holdDuration,
    complete_cycles: angles.length,
  };
  const missing = [];
  if (standingDuration < 3) missing.push('连续自然站立至少3秒');
  if (exercise !== 'plank' && angles.length < 3) missing.push('同机位至少3次完整校准动作');
  if (holdDuration < 10) missing.push('连续标准起始姿态保持至少10秒');
  if (missing.length)
    return Object.assign(result, { reason: '缺少实际证据：' + missing.join('、') });
  if (angles.some((a) => !Number.isFinite(a)))
    return Object.assign(result, { reason: '校准角度证据无效，已回退通用参数' });
  if (angles.length >= 3 && Math.sqrt(mean(angles.map((a) => (a - mean(angles)) ** 2))) > 10)
    return Object.assign(result, {
      reason: '三次动作活动范围不一致（标准差超过10度），已回退通用参数',
    });
  const ready = motion
      .concat(hold)
      .map((d) => d.ready_angle_median)
      .filter((v) => v != null),
    stability = hold.map((d) => d.stability_median).filter((v) => v != null);
  if (ready.concat(stability).some((a) => !Number.isFinite(a)))
    return Object.assign(result, { reason: '校准姿态证据无效，已回退通用参数' });
  const readyMedian = ready.length ? median(ready) : 175;
  const proposed = {
    ready_angle: generic.ready_angle + 0.25 * (readyMedian - 175),
    descent_angle: generic.descent_angle + 0.25 * (readyMedian - 175),
    bottom_angle: generic.bottom_angle + 0.25 * ((angles.length ? median(angles) : 85) - 85),
    stability_tolerance:
      generic.stability_tolerance + 0.25 * ((stability.length ? median(stability) : 0.004) - 0.004),
  };
  Object.keys(proposed).forEach((name) => {
    result.parameters[name] = round(clamp(proposed[name], ...bounds[name]), 5);
    result.adjustments[name] = round(result.parameters[name] - generic[name], 5);
  });
  result.parameters.version = version;
  return Object.assign(result, {
    status: 'valid',
    reason: '已在本机根据实际姿态证据完成有边界参数校准；严重姿态边界保持固定',
  });
}
module.exports = { calibrate };
