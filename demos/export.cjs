'use strict';
// This public demo uses the exact client analysis engine and synthetic fixtures.
// No camera, WeChat account, room, saved sessions or cloud connection are used.
const {
  generateDemo,
  AnalysisEngine,
  KNOWLEDGE,
  RULE_VERSION,
  METHOD_VERSION,
} = require('../MiniProgram/utils/local-analysis');
const scenarios = [
  ['squat', 'mixed', '深蹲', '完整与半程怎样区分？', 'knee_angle', '膝关节角度'],
  ['pushup', 'errors', '俯卧撑', '完成一次就代表动作达标吗？', 'elbow_angle', '肘关节角度'],
  ['plank', 'errors', '平板支撑', '哪些时间算作有效保持？', 'hip_offset', '髋部相对偏移'],
];
const labels = Object.fromEntries(KNOWLEDGE.map((x) => [x.label, x.title]));
const results = scenarios.map(([exercise, scenario, title, question, measure, metric]) => {
  const options = { exercise, view: 'side', target_seconds: 10, target_reps: 5 };
  const engine = new AnalysisEngine(options);
  const frames = generateDemo(exercise, 'side', scenario).map((frame) => {
    const r = engine.processFrame(frame);
    return {
      t: frame.timestamp / 1000,
      xy: frame.landmarks.map((p) => [p.x * frame.width, p.y * frame.height]),
      phase: r.phase_name,
      state: r.phase,
      v: r.features[measure] ?? null,
      reps: r.reps,
      partial: r.partial_reps,
      hold: r.hold_seconds,
      active: r.active_labels,
      events: r.feedback.map((f) => f.label),
    };
  });
  const { summary: s, cycles } = engine.finish();
  const summary = {
    frames: s.frames,
    seconds: s.duration_seconds,
    complete: s.reps,
    partial: s.partial_reps,
    hold: s.hold_seconds,
    posture: s.posture_labels,
  };
  return {
    exercise,
    scenario,
    title,
    question,
    measure,
    metric,
    frames,
    summary,
    cycles: cycles.map((c) => ({ end: c.end_time, complete: c.complete, labels: c.labels })),
  };
});
const data = { synthetic: true, method: METHOD_VERSION, rules: RULE_VERSION, labels, results };
if (process.argv.includes('--full')) process.stdout.write(JSON.stringify(data));
else
  console.log(
    JSON.stringify(
      results.map(({ exercise, scenario, summary }) => ({ exercise, scenario, ...summary })),
      null,
      2
    )
  );
