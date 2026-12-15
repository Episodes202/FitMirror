const NAMES = { squat: '深蹲', pushup: '俯卧撑', plank: '平板支撑' };
const EXERCISES = [
  {
    id: 'squat',
    name: '深蹲',
    en: 'SQUAT',
    description: '稳定下蹲，感受每一次进步',
    detail: '完整周期 · 深度 / 躯干 / 膝盖',
    views: ['侧面', '正面'],
    target: 5,
    unit: '次',
    color: 'green',
    image: '/assets/squat.png',
  },
  {
    id: 'pushup',
    name: '俯卧撑',
    en: 'PUSH-UP',
    description: '控制起落，找到稳定的节奏',
    detail: '完整周期 · 幅度 / 身体稳定性',
    views: ['侧面'],
    target: 5,
    unit: '次',
    color: 'blue',
    image: '/assets/pushup.png',
  },
  {
    id: 'plank',
    name: '平板支撑',
    en: 'PLANK',
    description: '保持一条线，让核心更稳定',
    detail: '有效保持 · 臀部 / 腰部姿态',
    views: ['侧面'],
    target: 30,
    unit: '秒',
    color: 'orange',
    image: '/assets/plank.png',
  },
];
function number(v, d = 1) {
  return typeof v === 'number' && isFinite(v) ? Number(v.toFixed(d)) : '—';
}
function date(v) {
  if (!v) return '时间未记录';
  const d = new Date(typeof v === 'number' && v < 1e11 ? v * 1000 : v);
  return isNaN(d.getTime())
    ? String(v)
    : [d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('/') +
        ' ' +
        [d.getHours(), d.getMinutes()].map((x) => String(x).padStart(2, '0')).join(':');
}
function record(s) {
  const m = s.summary || {};
  return Object.assign({}, s, {
    name: NAMES[s.exercise] || s.exercise,
    dateLabel: date(s.created_at || s.started_at),
    value: s.exercise === 'plank' ? number(m.hold_seconds || 0) : m.reps || 0,
    unit: s.exercise === 'plank' ? '秒' : '次',
    viewLabel: s.view === 'front' ? '正面' : '侧面',
    sourceLabel: s.source === 'demo' ? '模拟样例' : s.source === 'video' ? '视频分析' : '相机训练',
    statusLabel: s.status === 'finished' || s.status === 'completed' ? '已完成' : '进行中',
    coverageLabel: typeof m.coverage === 'number' ? Math.round(m.coverage * 100) + '%' : '—',
  });
}
const PHASES = {
  ready: '准备',
  standing: '自然站立',
  descent: '下降',
  bottom: '底部确认',
  ascent: '上升',
  recovery: '恢复',
  hold: '保持',
  finish: '本轮结束',
  cycle: '完整周期',
  'descent/ascent': '下降 / 上升',
  'descent/bottom': '下降 / 底部',
};
const METRICS = {
  min_knee_angle: '底部膝角',
  trunk_shin: '躯干与小腿夹角差',
  stance_ratio: '站距 / 髋宽',
  knee_angle: '膝角',
  min_elbow_angle: '底部肘角',
  elbow_angle: '肘角',
  trunk_tilt: '躯干倾角',
  hip_offset: '髋部归一化偏移',
  knee_inward: '膝内移比例',
  stability: '身体波动',
  shoulder_drop: '肩部下降距离',
  hold_seconds: '有效保持时间',
  dtw_distance: '阶段轨迹距离',
};
const UNITS = { degree: '°', second: ' s', ratio: '（归一化）' };
function evidence(e) {
  if (!e) return '暂无量化证据';
  if (typeof e === 'string') return METRICS[e] || e;
  const parts = [];
  if (e.metric) parts.push(METRICS[e.metric] || e.metric);
  if (e.value !== undefined)
    parts.push('实测 ' + number(e.value, 3) + (UNITS[e.unit] || e.unit || ''));
  if (e.threshold !== undefined)
    parts.push(
      '边界 ' +
        (typeof e.threshold === 'object' ? JSON.stringify(e.threshold) : number(e.threshold, 3)) +
        (UNITS[e.unit] || e.unit || '')
    );
  if (e.time !== undefined) parts.push('时间 ' + number(e.time) + ' s');
  return parts.join(' · ') || JSON.stringify(e);
}
function feedback(f, index = 0) {
  return Object.assign({}, f, {
    feedbackKey:
      String(f.label || 'feedback') +
      '-' +
      index +
      '-' +
      String((f.evidence && f.evidence.time) || ''),
    evidenceText: evidence(f.evidence),
    phaseLabel: PHASES[f.phase] || f.phase || '阶段见记录',
    retestName: METRICS[f.retest_metric] || f.retest_metric,
    bodyLabel: f.body_part || '姿态',
    reviewLabel:
      f.review_status === 'reviewed' || f.review_status === 'approved'
        ? '已审核'
        : '工程规则 · 待专业审核',
  });
}
function comparison(item) {
  const coverage = item.key === 'coverage';
  const scale = coverage ? 100 : 1;
  const format = (value) =>
    number(typeof value === 'number' ? value * scale : value, coverage ? 1 : 3);
  return Object.assign({}, item, {
    beforeText: format(item.before),
    afterText: format(item.after),
    deltaText: format(item.delta),
    unit: coverage
      ? '%'
      : { degree: '°', second: '秒', ratio: '归一化比例' }[item.unit] || item.unit || '',
    deltaUnit: coverage
      ? '个百分点'
      : { degree: '°', second: '秒', ratio: '归一化比例' }[item.unit] || item.unit || '',
  });
}
function rows(object) {
  return Object.keys(object || {}).map((key) => ({
    key,
    value: typeof object[key] === 'object' ? JSON.stringify(object[key]) : String(object[key]),
  }));
}
const LABELS = {
  squat_depth: '深度不足',
  squat_knee_valgus: '膝内扣',
  squat_trunk_lean: '躯干前倾',
  squat_trunk_shin: '膝过度前移',
  squat_stance_wide: '站距过宽',
  pushup_depth: '幅度不足',
  pushup_hip_sag: '塌腰',
  pushup_instability: '不稳定',
  plank_hips_high: '臀部过高',
  plank_hip_sag: '腰部下沉',
};
module.exports = { NAMES, LABELS, EXERCISES, number, date, record, feedback, comparison, rows };
