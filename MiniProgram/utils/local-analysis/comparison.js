'use strict';
const { BY_LABEL } = require('./knowledge');
const { round } = require('./common');

function compareReports(baseline, report) {
  if (!baseline && !report.baseline_session_id) return null;
  const comparison = {
    baseline_session_id: report.baseline_session_id || (baseline && baseline.id) || null,
    comparable: false,
    reason: '',
    metrics: [],
  };
  if (!baseline) return Object.assign(comparison, { reason: '基线记录已删除' });
  const checks = [
    ['exercise', '动作'],
    ['view', '机位'],
    ['method_version', '方法版本'],
    ['calibration_version', '校准版本'],
    ['synthetic', '真实/合成来源'],
  ];
  const mismatch = checks
    .filter(([key]) => baseline[key] !== report[key])
    .map(([, title]) => title);
  if (baseline.owner != null && report.owner != null && baseline.owner !== report.owner)
    mismatch.push('匿名用户');
  const getTarget = (record, key) =>
    record[key] == null ? (record.summary || {})[key] : record[key];
  const targetKey = report.exercise === 'plank' ? 'target_seconds' : 'target_reps';
  if (getTarget(baseline, targetKey) !== getTarget(report, targetKey))
    mismatch.push(report.exercise === 'plank' ? '目标时长' : '目标次数');
  if (mismatch.length)
    return Object.assign(comparison, { reason: '无法直接比较：' + mismatch.join('、') + '不一致' });
  const beforeSummary = baseline.summary || {},
    afterSummary = report.summary || {};
  if (!beforeSummary.valid_frames || !afterSummary.valid_frames)
    return Object.assign(comparison, { reason: '有效姿态数据不足，不能判断改善' });
  if (report.exercise !== 'plank' && (!(beforeSummary.reps >= 1) || !(afterSummary.reps >= 1)))
    return Object.assign(comparison, {
      reason: '至少一轮没有完整动作周期，不能推断目标偏差是否改善',
    });
  if (
    report.exercise === 'plank' &&
    (!(beforeSummary.duration_seconds >= 1) || !(afterSummary.duration_seconds >= 1))
  )
    return Object.assign(comparison, { reason: '保持片段不足1秒，没有可比较的时间窗' });
  comparison.comparable = true;
  comparison.reason = '同一匿名用户、动作、机位与版本的描述性比较；变化不等于反馈的因果效果';
  [
    ['reps', '完整次数', '次', false],
    ['partial_reps', '半程尝试', '次', true],
    ['hold_seconds', '有效保持', '秒', false],
    ['coverage', '可评价覆盖率', '比例', false],
  ].forEach(([key, name, unit, lower]) => {
    const before = beforeSummary[key],
      after = afterSummary[key];
    if (Number.isFinite(before) && Number.isFinite(after)) {
      const delta = round(after - before, 4);
      comparison.metrics.push({
        key,
        name,
        before,
        after,
        delta,
        improved: lower ? delta < 0 : delta > 0,
        unit,
      });
    }
  });
  const seen = new Set();
  (baseline.feedback || []).forEach((issue) => {
    const label = issue.label,
      rule = BY_LABEL[label];
    if (seen.has(label) || !rule) return;
    seen.add(label);
    const key = rule.retest_metric;
    const value = (record) => {
      const metric = (record.metrics || {})[key];
      return metric && typeof metric === 'object'
        ? metric[label.includes('sag') ? 'min' : 'max']
        : metric;
    };
    const before = value(baseline),
      after = value(report);
    if (!Number.isFinite(before) || !Number.isFinite(after)) return;
    comparison.metrics.push({
      key,
      label,
      name: rule.title,
      before: round(before, 5),
      after: round(after, 5),
      delta: round(after - before, 5),
      improved:
        label === 'plank_duration' || label.includes('sag') ? after > before : after < before,
      unit: rule.unit || '',
      target_label_present_after: (afterSummary.posture_labels || []).includes(label),
    });
  });
  return comparison;
}
module.exports = { compareReports, buildComparison: compareReports };
