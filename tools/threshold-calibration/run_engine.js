'use strict';
// Feed projected EC3D sequences through the Mini Program AnalysisEngine.
// usage: node run_engine.js in.jsonl out.jsonl [stride] [extraJSON]
// extraJSON: {"options": {...engine options}, "parameters": {"pushup": {"ready_angle": 150}}}
const fs = require('fs');
const readline = require('readline');
const { AnalysisEngine } = require(
  require('path').join(__dirname, '../../MiniProgram/utils/local-analysis/engine.js')
);

const [input, output, strideArg, paramsArg] = process.argv.slice(2);
const stride = Number(strideArg || 2);
const extra = paramsArg ? JSON.parse(paramsArg) : {};
const KEYS = [
  'angle',
  'knee_angle',
  'elbow_angle',
  'trunk_tilt',
  'hip_offset',
  'hip_height',
  'knee_inward',
  'left_knee_inward',
  'right_knee_inward',
  'torso_leg_ratio',
  'shin_tilt',
  'trunk_shin',
  'stance_ratio',
  'knee_ankle_ratio',
  'stability',
  'shoulder_drop',
];

(async () => {
  const out = fs.createWriteStream(output);
  for await (const line of readline.createInterface({ input: fs.createReadStream(input) })) {
    const seq = JSON.parse(line);
    const engine = new AnalysisEngine(
      Object.assign(
        { exercise: seq.exercise, view: seq.view === 'front' ? 'front' : 'side' },
        extra.options
      )
    );
    if (extra.parameters && extra.parameters[seq.exercise])
      Object.assign(engine.parameters, extra.parameters[seq.exercise]);
    const frames = [],
      labels = {},
      invalid = {};
    let reps = 0,
      partial = 0,
      cycles = [];
    seq.frames.forEach((lm, i) => {
      if (i % stride) return;
      // Captures carry real timestamps and visibility; projected datasets use fps and .95.
      const landmarks = lm.map(([x, y, v]) => ({ x, y, z: 0, visibility: v == null ? 0.95 : v }));
      const timestamp = seq.timestamps
        ? seq.timestamps[i] - seq.timestamps[0]
        : Math.round((i * 1000) / seq.fps);
      const r = engine.processFrame({
        frame_id: i,
        timestamp,
        width: seq.width,
        height: seq.height,
        landmarks,
      });
      if (!r.quality.valid) invalid[r.quality.reason] = (invalid[r.quality.reason] || 0) + 1;
      const f = { t: timestamp / 1000, phase: r.phase, valid: r.quality.valid };
      KEYS.forEach((k) => {
        if (r.features[k] != null) f[k] = r.features[k];
      });
      frames.push(f);
      (r.feedback || []).forEach((item) => {
        const key =
          item.label +
          ':' +
          ((item.evidence && item.evidence.branch) || item.branch || '?') +
          ':' +
          (item.emission || 'event');
        labels[key] = (labels[key] || 0) + 1;
      });
      if (r.cycle) cycles.push(r.cycle);
      reps = r.reps;
      partial = r.partial_reps;
    });
    const report = engine.finish ? engine.finish() : null;
    const all = report && report.feedback ? report.feedback.map((f) => f.label) : [];
    out.write(
      JSON.stringify({
        exercise: seq.exercise,
        subject: seq.subject,
        label: seq.label,
        rep: seq.rep,
        view: seq.view,
        session_id: seq.session_id,
        target_reps: seq.target_reps,
        reps,
        partial,
        labels,
        report_labels: [...new Set(all)],
        invalid,
        frames,
        cycles: cycles.map((c) => ({
          start_time: c.start_time,
          complete: c.complete,
          minimum_angle: c.minimum_angle,
          minimum_hip_height: c.minimum_hip_height,
          duration_seconds: c.duration_seconds,
          labels: c.labels,
          profile: c.profile,
        })),
      }) + '\n'
    );
  }
  out.end();
})();
