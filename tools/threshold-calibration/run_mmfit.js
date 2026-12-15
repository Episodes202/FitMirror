'use strict';
// usage: node run_mmfit.js sets.jsonl out.jsonl stride view [paramsJSON]
const fs = require('fs'),
  readline = require('readline');
const { AnalysisEngine } = require(
  require('path').join(__dirname, '../../MiniProgram/utils/local-analysis/engine.js')
);
const [input, output, strideArg, viewArg, paramsArg] = process.argv.slice(2);
const stride = Number(strideArg),
  extra = paramsArg ? JSON.parse(paramsArg) : {};
(async () => {
  const out = fs.createWriteStream(output);
  for await (const line of readline.createInterface({ input: fs.createReadStream(input) })) {
    const s = JSON.parse(line),
      view = s.exercise === 'squat' ? viewArg : 'side';
    const engine = new AnalysisEngine({ exercise: s.exercise, view });
    if (extra.parameters && s.exercise === extra.exercise)
      Object.assign(engine.parameters, extra.parameters);
    const invalid = {},
      labels = {};
    let reps = 0,
      partial = 0,
      valid = 0,
      n = 0;
    const cycles = [];
    s.frames.forEach((lm, i) => {
      if (i % stride) return;
      n++;
      const r = engine.processFrame({
        frame_id: i,
        timestamp: Math.round(((s.frame_ids[i] - s.frame_ids[0]) * 1000) / s.fps),
        width: s.width,
        height: s.height,
        landmarks: lm.map(([x, y, v]) => ({ x, y, z: 0, visibility: v })),
      });
      if (r.quality.valid) valid++;
      else invalid[r.quality.reason] = (invalid[r.quality.reason] || 0) + 1;
      (r.feedback || []).forEach((f) => {
        labels[f.label] = (labels[f.label] || 0) + 1;
      });
      if (r.cycle)
        cycles.push({
          start_time: r.cycle.start_time,
          complete: r.cycle.complete,
          minimum_angle: r.cycle.minimum_angle,
          minimum_hip_height: r.cycle.minimum_hip_height,
          duration_seconds: r.cycle.duration_seconds,
          labels: r.cycle.labels,
          profile: r.cycle.profile,
        });
      reps = r.reps;
      partial = r.partial_reps;
    });
    out.write(
      JSON.stringify({
        workout: s.workout,
        exercise: s.exercise,
        view,
        reps_true: s.reps_true,
        reps,
        partial,
        shoulder_ratio: s.shoulder_ratio,
        valid_ratio: +(valid / n).toFixed(3),
        invalid,
        labels,
        cycles,
      }) + '\n'
    );
  }
  out.end();
})();
