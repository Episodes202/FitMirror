'use strict';
// Real-time coaching during training: which joints to mark red, which
// reference lines to draw, and what to say. Pure logic; drawing is in pose.js
// and audio in voice.js.

// Joint offsets are for the left side; the right side adds 1 (MediaPipe pairs).
const CUES = {
  squat_knee_valgus: {
    voice: 'knees_out',
    text: '膝盖向外，对准脚尖',
    joints: [25, 26],
    guide: 'toe_lines',
    both: true,
  },
  squat_stance_wide: {
    voice: 'feet_narrow',
    text: '双脚收窄到与肩同宽',
    joints: [27, 28],
    guide: 'hip_width',
    both: true,
  },
  squat_trunk_lean: {
    voice: 'chest_up',
    text: '挺胸，躯干再直一点',
    joints: [11, 23],
    guide: 'shin_parallel',
  },
  squat_trunk_shin: {
    voice: 'hips_back',
    text: '臀部向后坐，膝盖别太往前',
    joints: [25, 27, 11],
    guide: 'shin_parallel',
  },
  squat_depth: { voice: 'go_lower', text: '再蹲低一点', joints: [23, 25], guide: 'knee_level' },
  pushup_hip_sag: { voice: 'hips_up', text: '收紧腹部，别塌腰', joints: [23], guide: 'body_line' },
  pushup_instability: {
    voice: 'steady',
    text: '放慢，保持稳定',
    joints: [11, 23],
    guide: 'body_line',
  },
  pushup_depth: { voice: 'push_lower', text: '再下低一点', joints: [13], guide: null },
  plank_hip_sag: { voice: 'hips_up', text: '收紧腹部，别塌腰', joints: [23], guide: 'body_line' },
  plank_hips_high: { voice: 'hips_down', text: '臀部放低', joints: [23], guide: 'body_line' },
};
const SHALLOW = ['squat_depth', 'pushup_depth'];
const CUE_INTERVAL_MS = 4000;

function joints(cue, side) {
  const o = side === 'right' ? 1 : 0;
  return cue.both ? cue.joints : cue.joints.map((j) => j + o);
}

// Reference lines in normalized landmark coordinates (frame space).
function guides(kind, lm, side, aspect) {
  const o = side === 'right' ? 1 : 0,
    ok = (i) => lm[i] && lm[i].visibility >= 0.35,
    P = (i) => [lm[i].x, lm[i].y];
  if (kind === 'toe_lines') {
    // Vertical line up from each foot: where the knee should track.
    return [0, 1]
      .filter((s) => ok(25 + s) && (ok(31 + s) || ok(27 + s)))
      .map((s) => {
        const foot = ok(31 + s) ? P(31 + s) : P(27 + s),
          top = lm[23 + s] ? lm[23 + s].y : foot[1] - 0.3;
        return [foot, [foot[0], top]];
      });
  }
  if (kind === 'hip_width' && ok(11) && ok(12)) {
    // Shoulder-width marks down to the floor.
    const floor = Math.max(ok(27) ? lm[27].y : 1, ok(28) ? lm[28].y : 1) + 0.02;
    return [
      [
        [lm[11].x, lm[11].y],
        [lm[11].x, floor],
      ],
      [
        [lm[12].x, lm[12].y],
        [lm[12].x, floor],
      ],
    ];
  }
  if (kind === 'shin_parallel' && ok(23 + o) && ok(25 + o) && ok(27 + o)) {
    // Through the hip, parallel to the shin: where the trunk should point (Myer et al. 2014).
    const hip = P(23 + o),
      knee = P(25 + o),
      ankle = P(27 + o);
    const dx = (knee[0] - ankle[0]) * aspect,
      dy = knee[1] - ankle[1],
      len = Math.hypot(dx, dy) || 1;
    const reach = ok(11 + o)
      ? Math.hypot((lm[11 + o].x - hip[0]) * aspect, lm[11 + o].y - hip[1])
      : 0.25;
    return [[hip, [hip[0] + ((dx / len) * reach) / aspect, hip[1] + (dy / len) * reach]]];
  }
  if (kind === 'knee_level' && ok(25 + o)) {
    // Horizontal line at knee height: hips should reach it (thigh parallel).
    const k = P(25 + o);
    return [
      [
        [k[0] - 0.12, k[1]],
        [k[0] + 0.12, k[1]],
      ],
    ];
  }
  if (kind === 'body_line' && ok(11 + o) && ok(27 + o)) return [[P(11 + o), P(27 + o)]];
  return [];
}

function create(options) {
  const exercise = options.exercise,
    now = options.now || (() => Date.now());
  const state = { lastCue: {}, reps: 0, hold: 0, lastPlankCall: 0, side: 'left' };
  return {
    // result: frame result from the store; returns {overlay, speech:[clip keys], tip}
    update(result, landmarks, aspect) {
      const speech = [],
        q = result.quality || {},
        f = result.features || {};
      if (f.side === 'right' || f.side === 'left') state.side = f.side;
      const active = q.valid ? (result.active_labels || []).filter((l) => CUES[l]) : [];
      const overlay = { highlight: [], guides: [], cues: [] };
      active.forEach((label) => {
        const cue = CUES[label];
        overlay.highlight.push(...joints(cue, state.side));
        overlay.guides.push(...guides(cue.guide, landmarks || [], state.side, aspect || 1));
        overlay.cues.push(cue.text);
        const t = now();
        if (!state.lastCue[label] || t - state.lastCue[label] >= CUE_INTERVAL_MS) {
          state.lastCue[label] = t;
          speech.push(cue.voice);
        }
      });
      // Count and quality of each completed repetition.
      if (exercise !== 'plank' && (result.reps || 0) > state.reps) {
        state.reps = result.reps;
        speech.length = 0; // the count takes priority over cues in the same frame
        speech.push('n' + Math.min(30, state.reps));
        const labels = (result.cycle && result.cycle.labels) || [];
        speech.push(
          !labels.length
            ? 'standard'
            : labels.some((l) => SHALLOW.includes(l))
              ? 'shallow'
              : 'check_form'
        );
      }
      if (exercise === 'plank') {
        const held = Math.floor(Number(result.hold_seconds || 0));
        const mark = Math.floor(held / 10) * 10;
        if (mark >= 10 && mark > state.lastPlankCall && mark <= 60) {
          state.lastPlankCall = mark;
          speech.push('s' + mark);
        }
        if (options.target && held >= options.target && !state.targetCalled) {
          state.targetCalled = true;
          speech.push('target_done');
        }
      }
      return { overlay, speech, tip: overlay.cues[0] || '' };
    },
  };
}

// Text spoken by each clip (tools/voice/build_voice.sh renders them).
const CLIPS = Object.assign(
  {
    standard: '标准',
    shallow: '偏浅',
    check_form: '注意姿态',
    target_done: '目标达成',
    knees_out: '膝盖向外',
    feet_narrow: '双脚收窄',
    chest_up: '挺胸',
    hips_back: '臀部向后坐',
    go_lower: '再蹲低一点',
    hips_up: '收紧腹部',
    steady: '放慢，保持稳定',
    push_lower: '再下低一点',
    hips_down: '臀部放低',
    start: '开始',
  },
  ...Array.from({ length: 30 }, (_, i) => ({ ['n' + (i + 1)]: String(i + 1) })),
  ...[10, 20, 30, 40, 50, 60].map((s) => ({ ['s' + s]: s + '秒' }))
);

module.exports = { create, CUES, CLIPS, guides };
