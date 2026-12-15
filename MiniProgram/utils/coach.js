'use strict';
// Turns a finished session into coaching: what went well, what to fix first
// (with cues, a drill and an easier variant), per-rep detail, comparison with
// dataset reference ranges and a concrete plan for the next session.
// Reference ranges come from utils/coach-norms.js (EC3D / MM-Fit measured with
// this app's engine); advice is general training guidance, not medical advice.
const NORMS = require('./coach-norms').norms;

const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const median = (v) => {
  if (!v.length) return null;
  const s = v.slice().sort((a, b) => a - b),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sd = (v) => {
  if (v.length < 2) return null;
  const m = mean(v);
  return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
};
const fmt = (v, d = 0) => (v == null || !isFinite(v) ? '—' : Number(v.toFixed(d)).toString());
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const finite = (v) => v.filter((x) => x != null && isFinite(x));

// Share of reference samples below `value`, interpolated between stored percentiles.
function rank(value, band) {
  if (!band || value == null) return null;
  const pts = [
    [band.p10, 0.1],
    [band.p25, 0.25],
    [band.p50, 0.5],
    [band.p75, 0.75],
    [band.p90, 0.9],
  ];
  if (value <= pts[0][0]) return 0.1;
  if (value >= pts[4][0]) return 0.9;
  for (let i = 1; i < pts.length; i++) {
    if (value <= pts[i][0]) {
      const [x0, y0] = pts[i - 1],
        [x1, y1] = pts[i];
      return x1 === x0 ? y1 : y0 + ((y1 - y0) * (value - x0)) / (x1 - x0);
    }
  }
  return 0.9;
}
const pct = (r) =>
  r <= 0.1 ? '不到 10%' : r >= 0.9 ? '超过 90%' : '约 ' + Math.round(r * 100) + '%';

// Coaching content per issue. Cues follow common coaching practice; the squat
// depth and trunk criteria follow Myer et al. 2014 (thigh at least parallel,
// trunk roughly parallel to the shin), push-up depth the usual ~90 deg elbow.
const LIBRARY = {
  setup: {
    title: '先把机位摆对',
    why: '本轮有较多画面无法评价，后面的结论可信度有限。',
    cues: [
      '手机放在约 2–3 米外、与髋部同高，全身（头到脚）留在画面内',
      '深蹲测深度和躯干用侧面，测膝内扣用正面；俯卧撑和平板只用侧面',
      '避免背光和宽松衣物遮挡膝、髋、踝',
    ],
    drill: '正式训练前先站好看预览：骨架稳定贴合、关节点不跳动再开始',
    easier: null,
  },
  squat_depth: {
    title: '蹲得再深一点',
    why: '底部没有到大腿约与地面平行，臀部和大腿后侧参与少，动作幅度不完整。',
    cues: [
      '先屈髋把臀部向后送，再屈膝，像坐向身后的椅子',
      '膝盖顺着脚尖方向前移，脚跟始终踩实',
      '下到大腿约与地面平行再起身，不追求一次到位',
    ],
    drill: '箱式深蹲：身后放一把约膝盖高的椅子，臀部轻触后起身，每周把高度降低一点',
    easier: '脚跟离地或踝很紧时：站距略宽、脚尖外展 15–30°，或脚跟下垫一本薄书',
  },
  squat_trunk_lean: {
    title: '控制躯干前倾',
    why: '躯干前倾过大会把更多负荷转到下背部。',
    cues: [
      '胸口朝前，目视前方 2–3 米的地面',
      '下蹲时让躯干与小腿大致平行',
      '下蹲前吸气、收紧腹部，起身后再呼气',
    ],
    drill: '高脚杯深蹲：双手在胸前抱一个水瓶或哑铃作配重，帮助保持躯干直立',
    easier: '把幅度减到还能保持躯干角度的位置，再逐渐加深',
  },
  squat_knee_valgus: {
    title: '别让膝盖内扣',
    why: '膝盖向内塌会增加膝关节内侧的压力，常与臀部外侧力量或控制不足有关。',
    cues: [
      '膝盖对准第二、三个脚趾的方向',
      '想象双脚把地面向两侧“撕开”',
      '起身阶段最容易内扣，起身时尤其注意',
    ],
    drill: '膝上套弹力带做深蹲或侧向走步 2 组 × 10 步；臀桥 2 组 × 12 次',
    easier: '放慢起落，减小下蹲幅度，先在膝盖不内扣的范围内练',
  },
  squat_trunk_shin: {
    title: '躯干与小腿保持平行',
    why: '躯干很直而小腿明显前倾，说明膝盖过度前移、髋部向后坐得不够，膝关节承担更多负荷。',
    cues: [
      '下蹲第一步先把臀部向后送',
      '让胸口和小腿保持大致相同的倾斜角度',
      '体重落在全脚掌偏后，不要压到前脚掌',
    ],
    drill: '靠墙深蹲练习：面对墙站立，脚尖离墙一拳，下蹲时膝盖不碰墙',
    easier: '箱式深蹲，臀部向后坐到椅子上',
  },
  squat_stance_wide: {
    title: '收窄站距',
    why: '站距过宽会让膝盖相对脚踝内收，影响发力，也容易被误判成膝内扣。',
    cues: ['双脚约与肩同宽，脚尖外展 15–30°', '下蹲时膝盖朝脚尖方向打开'],
    drill: '开始前在地面贴两条与肩同宽的标记线，每组都踩在线上',
    easier: null,
  },
  pushup_depth: {
    title: '俯卧撑做满幅度',
    why: '下降不足时胸、肩参与少，动作效果打折扣。',
    cues: [
      '身体整体下降到肘约 90°，或胸口距地面约一拳',
      '上臂与躯干约成 45°，不要完全外展',
      '下放 2 秒、推起 1 秒，控制节奏',
    ],
    drill: '离心俯卧撑：用 3 秒慢慢下放到底，然后跪姿推起',
    easier: '上斜俯卧撑：手撑在桌沿或台阶上，在完整幅度内完成次数',
  },
  pushup_hip_sag: {
    title: '俯卧撑别塌腰',
    why: '腰部下沉说明核心没有撑住，会让腰椎承受额外压力。',
    cues: [
      '夹紧臀部、收紧腹部，像要把肋骨往骨盆方向收',
      '头、肩、髋、踝保持一条直线',
      '一旦塌腰就结束这一组，不要硬撑',
    ],
    drill: '平板支撑 3 组 × 20–30 秒，作为俯卧撑前的激活',
    easier: '跪姿俯卧撑或上斜俯卧撑，先保证身体平直',
  },
  pushup_instability: {
    title: '让身体更稳',
    why: '身体晃动大说明支撑控制不足，容易代偿。',
    cues: [
      '双手略宽于肩，手指张开压实地面',
      '放慢节奏：下 2 秒、上 1 秒',
      '整个人作为一个整体起落',
    ],
    drill: '肩触平板：高位平板中交替用手轻触对侧肩膀，每侧 8 次，髋部尽量不晃',
    easier: '上斜俯卧撑降低难度，先把稳定性练出来',
  },
  plank_hip_sag: {
    title: '平板支撑别塌腰',
    why: '腰部下沉时核心失去支撑，压力转到下背部。',
    cues: [
      '肘在肩的正下方',
      '夹紧臀部，骨盆轻轻后卷（尾骨朝脚跟方向）',
      '从头到脚跟保持一条线，正常呼吸',
    ],
    drill: '分段保持：3 组 × 15–20 秒，组间休息 30 秒，每组都保证姿态',
    easier: '跪姿平板支撑',
  },
  plank_hips_high: {
    title: '平板支撑臀部放低',
    why: '臀部抬高会把负荷从腹部转到肩部，核心训练效果下降。',
    cues: [
      '把髋部放低到肩和脚踝的连线上',
      '感受腹部发力，而不是用肩撑',
      '可以请同伴从侧面看是否成一条线',
    ],
    drill: '对着侧面镜子或预览画面保持 3 组 × 20 秒，边看边调整',
    easier: null,
  },
  depth_consistency: {
    title: '每次深度保持一致',
    why: '每次深度差异较大，说明动作控制还不稳定。',
    cues: [
      '给自己一个固定的底部标志（例如臀部轻触椅面）',
      '每次都以同样的速度下放',
      '宁可每次都稍浅，也要一致',
    ],
    drill: '箱式深蹲或定点暂停：在底部停 1 秒再起',
    easier: null,
  },
  tempo_fast: {
    title: '放慢节奏',
    why: '动作太快时多靠惯性完成，肌肉控制和姿态都更难保证。',
    cues: ['下放约 2 秒，底部不弹震，起身约 1 秒', '可以在心里数“1、2 下，1 起”'],
    drill: '节奏训练：一组 5 次，严格按 2-0-1 节奏完成',
    easier: null,
  },
  fatigue: {
    title: '分组完成，避免后段动作走样',
    why: '这一组后段明显变慢或变浅，说明已接近目前的能力上限。',
    cues: ['动作开始变形时就结束这一组', '把总次数拆成 2–3 组，组间休息 60–90 秒'],
    drill: '下次按下方计划的组数与次数完成',
    easier: null,
  },
  partial: {
    title: '每次都做完整',
    why: '有几次没有达到计数幅度，只算作半程尝试。',
    cues: ['宁可少做几次，也让每一次都到位', '感觉做不动时先停下休息'],
    drill: '降低难度完成完整幅度（见上面的简化动作）',
    easier: null,
  },
  plank_fade: {
    title: '后段姿态在变化',
    why: '保持后段髋部位置漂移，说明核心耐力开始下降。',
    cues: ['在感觉变形前结束这一组', '下一组从更短的时间开始'],
    drill: '分段保持：用多组较短时间替代一次长时间',
    easier: null,
  },
};

function finishedReps(cycles) {
  return cycles.filter((c) => c.complete);
}
function periods(cycles) {
  const starts = finishedReps(cycles)
    .map((c) => c.start_time)
    .filter((v) => v != null);
  return starts
    .slice(1)
    .map((t, i) => t - starts[i])
    .filter((p) => p > 0 && p < 10);
}
function labelCounts(session) {
  const counts = {};
  (session.cycles || []).forEach((c) =>
    (c.labels || []).forEach((l) => {
      counts[l] = (counts[l] || 0) + 1;
    })
  );
  (session.feedback || []).forEach((f) => {
    if (f.kind === 'posture' && !counts[f.label]) counts[f.label] = 1;
  });
  return counts;
}

function squatAnalysis(session, out) {
  const cycles = session.cycles || [],
    full = finishedReps(cycles),
    N = NORMS.squat;
  if (session.view === 'side') {
    const depth = finite(full.map((c) => c.minimum_angle)),
      hip = finite(full.map((c) => c.minimum_hip_height));
    const trunk = finite(full.map((c) => (c.profile || {}).peak_trunk_tilt));
    if (depth.length) {
      const d = mean(depth),
        band = N.min_knee_angle.correct,
        r = rank(d, band);
      const tone = d <= band.p75 ? 'good' : d <= 90 ? 'warn' : 'bad';
      out.references.push({
        name: '底部膝角（越小越深）',
        you: fmt(d) + '°',
        ref: fmt(band.p25) + '–' + fmt(band.p75) + '°',
        tone,
        note: tone === 'good' ? '处在标准深蹲样本的常见范围' : '比' + pct(r) + '的标准深蹲样本浅',
        source: N.min_knee_angle.source,
      });
      out.findings.push(
        tone === 'good'
          ? {
              tone,
              title: '深度达标',
              text:
                '平均底部膝角 ' +
                fmt(d) +
                '°，处在 EC3D 标准深蹲的常见范围（' +
                fmt(band.p25) +
                '–' +
                fmt(band.p75) +
                '°）。',
            }
          : {
              tone,
              title: tone === 'bad' ? '深度明显不足' : '深度接近但还不够',
              text:
                '平均底部膝角 ' +
                fmt(d) +
                '°，标准深蹲样本的中位数是 ' +
                fmt(band.p50) +
                '°。下次先把目标定在 ' +
                fmt(Math.max(band.p75, d - 15)) +
                '° 以内。',
            }
      );
      if (tone !== 'good') out.issues.push(['squat_depth', tone === 'bad' ? 3 : 2]);
      const spread = sd(depth),
        personal = N.depth_sd_within_person.p50;
      if (spread != null && depth.length >= 4) {
        if (spread > 2 * personal) {
          out.findings.push({
            tone: 'warn',
            title: '深度忽深忽浅',
            text:
              '各次底部膝角相差约 ±' +
              fmt(spread) +
              '°；熟练者通常在 ±' +
              fmt(personal) +
              '° 左右。',
          });
          out.issues.push(['depth_consistency', 2]);
        } else
          out.findings.push({
            tone: 'good',
            title: '每次深度稳定',
            text:
              '各次底部膝角相差约 ±' +
              fmt(spread) +
              '°，接近熟练者水平（±' +
              fmt(personal) +
              '°）。',
          });
      }
      if (depth.length >= 6) {
        const drift = mean(depth.slice(-3)) - mean(depth.slice(0, 3));
        if (drift > 8) {
          out.findings.push({
            tone: 'warn',
            title: '后段越蹲越浅',
            text: '最后 3 次比前 3 次平均浅了 ' + fmt(drift) + '°。',
          });
          out.issues.push(['fatigue', 2]);
        }
      }
    }
    if (hip.length) {
      const h = mean(hip),
        band = N.min_hip_height.correct;
      out.references.push({
        name: '最低点髋高（负值=髋低于膝）',
        you: fmt(h, 2),
        ref: fmt(band.p25, 2) + '～' + fmt(band.p75, 2),
        tone: h <= band.p75 ? 'good' : h <= 0.3 ? 'warn' : 'bad',
        note: h <= 0 ? '髋部已低于膝盖' : '髋部仍比膝盖高约 ' + Math.round(h * 100) + '% 小腿长',
        source: N.min_hip_height.source,
      });
    }
    if (trunk.length) {
      const t = mean(trunk),
        band = N.peak_trunk_tilt.correct,
        tone = t <= band.p90 ? 'good' : t <= 45 ? 'warn' : 'bad';
      out.references.push({
        name: '最大躯干前倾',
        you: fmt(t) + '°',
        ref: fmt(band.p10) + '–' + fmt(band.p90) + '°',
        tone,
        note: tone === 'good' ? '在标准样本范围内' : '比标准样本前倾更多',
        source: N.peak_trunk_tilt.source,
      });
      if (tone !== 'good') {
        out.findings.push({
          tone,
          title: '躯干前倾偏大',
          text:
            '下蹲中躯干最大前倾平均 ' +
            fmt(t) +
            '°，标准样本多在 ' +
            fmt(band.p10) +
            '–' +
            fmt(band.p90) +
            '°。',
        });
        out.issues.push(['squat_trunk_lean', tone === 'bad' ? 3 : 1]);
      }
    }
  } else {
    const knee = finite(full.map((c) => (c.profile || {}).peak_knee_inward));
    if (knee.length) {
      const k = mean(knee),
        ok = N.peak_knee_inward.correct,
        bad = N.peak_knee_inward.knees_inward;
      const tone = k <= ok.p90 ? 'good' : k < 0.27 ? 'warn' : 'bad';
      out.references.push({
        name: '膝内移峰值（相对髋宽）',
        you: fmt(k, 2),
        ref: '标准 ≤' + fmt(ok.p90, 2) + ' · 内扣 ≥' + fmt(bad.p10, 2),
        tone,
        note: tone === 'good' ? '与标准深蹲样本一致' : '接近或进入膝内扣样本的范围',
        source: N.peak_knee_inward.source,
      });
      out.findings.push(
        tone === 'good'
          ? {
              tone,
              title: '膝盖轨迹良好',
              text:
                '膝内移峰值平均 ' +
                fmt(k, 2) +
                '，与 EC3D 标准深蹲一致（≤' +
                fmt(ok.p90, 2) +
                '）。',
            }
          : {
              tone,
              title: '膝盖有内扣倾向',
              text:
                '膝内移峰值平均 ' +
                fmt(k, 2) +
                '；EC3D 中膝内扣样本从 ' +
                fmt(bad.p10, 2) +
                ' 起。',
            }
      );
      if (tone !== 'good') out.issues.push(['squat_knee_valgus', tone === 'bad' ? 3 : 2]);
    }
    out.findings.push({
      tone: 'info',
      title: '深度请用侧面复测',
      text: '正面机位看不准下蹲深度和躯干角度，下次可换侧面机位做一组。',
    });
  }
  tempoAnalysis(cycles, N, out, 'squat');
}

function pushupAnalysis(session, out) {
  const cycles = session.cycles || [],
    full = finishedReps(cycles),
    N = NORMS.pushup;
  const depth = finite(full.map((c) => c.minimum_angle)),
    hip = finite(full.map((c) => (c.profile || {}).min_hip_offset));
  if (depth.length) {
    const d = mean(depth),
      band = N.min_elbow_angle.typical,
      tone = d <= 90 ? 'good' : d <= 100 ? 'warn' : 'bad';
    out.references.push({
      name: '底部肘角（越小越深）',
      you: fmt(d) + '°',
      ref: fmt(band.p25) + '–' + fmt(band.p75) + '°',
      tone,
      note: tone === 'good' ? '达到约 90° 的常用标准' : '未到约 90°',
      source: N.min_elbow_angle.source,
    });
    out.findings.push(
      tone === 'good'
        ? {
            tone,
            title: '下降幅度到位',
            text:
              '平均底部肘角 ' +
              fmt(d) +
              '°，达到常用的约 90° 标准；MM-Fit 中多数人在 ' +
              fmt(band.p25) +
              '–' +
              fmt(band.p75) +
              '°。',
          }
        : {
            tone,
            title: '下降幅度不够',
            text:
              '平均底部肘角 ' +
              fmt(d) +
              '°，常用标准约 90°（MM-Fit 中位数 ' +
              fmt(band.p50) +
              '°）。',
          }
    );
    if (tone !== 'good') out.issues.push(['pushup_depth', tone === 'bad' ? 3 : 2]);
    if (depth.length >= 6) {
      const drift = mean(depth.slice(-3)) - mean(depth.slice(0, 3));
      if (drift > 10) {
        out.findings.push({
          tone: 'warn',
          title: '后段越做越浅',
          text: '最后 3 次比前 3 次平均浅了 ' + fmt(drift) + '°。',
        });
        out.issues.push(['fatigue', 2]);
      }
    }
  }
  if (hip.length) {
    const h = mean(hip),
      band = N.min_hip_offset.typical,
      tone = h >= -0.04 ? 'good' : h >= -0.065 ? 'warn' : 'bad';
    out.references.push({
      name: '髋部最低偏移（负值=下沉）',
      you: fmt(h, 3),
      ref: fmt(band.p25, 3) + '～' + fmt(band.p75, 3),
      tone,
      note: tone === 'good' ? '身体基本保持一条线' : '髋部有下沉',
      source: N.min_hip_offset.source,
    });
    if (tone !== 'good') {
      out.findings.push({
        tone,
        title: '髋部有下沉',
        text: '动作中髋部最低时低于肩踝连线 ' + fmt(-h * 100) + '%（相对身体长度）。',
      });
      out.issues.push(['pushup_hip_sag', tone === 'bad' ? 3 : 1]);
    } else
      out.findings.push({ tone, title: '身体线条稳定', text: '动作中髋部基本保持在肩踝连线上。' });
  }
  tempoAnalysis(cycles, N, out, 'pushup');
}

function tempoAnalysis(cycles, N, out, exercise) {
  const p = periods(cycles);
  if (p.length >= 2) {
    const m = median(p),
      band = N.rep_period_seconds.typical;
    const tone = m < 1.3 ? 'warn' : 'good';
    out.references.push({
      name: '每次动作用时',
      you: fmt(m, 1) + ' 秒',
      ref: fmt(band.p25, 1) + '–' + fmt(band.p75, 1) + ' 秒',
      tone,
      note:
        tone === 'good'
          ? m > band.p90
            ? '比数据集更慢，控制更充分'
            : '与数据集中常见节奏一致'
          : '偏快，惯性成分较多',
      source: N.rep_period_seconds.source,
    });
    if (tone === 'warn') {
      out.findings.push({
        tone,
        title: '节奏偏快',
        text: '平均每次 ' + fmt(m, 1) + ' 秒；建议放慢到约 2–3 秒一次。',
      });
      out.issues.push(['tempo_fast', 1]);
    }
  }
  if (p.length >= 6) {
    const ratio = mean(p.slice(-3)) / mean(p.slice(0, 3)),
      band = N.fatigue_ratio.typical;
    if (ratio > band.p90) {
      out.findings.push({
        tone: 'warn',
        title: '后段明显变慢',
        text:
          '最后几次比开头慢了 ' +
          Math.round((ratio - 1) * 100) +
          '%；数据集中 90% 的组不超过 ' +
          Math.round((band.p90 - 1) * 100) +
          '%。',
      });
      out.issues.push(['fatigue', 2]);
    }
  }
  out.repsCaption = exercise === 'squat' ? '条越长代表蹲得越深' : '条越长代表下得越低';
}

function plankAnalysis(session, out) {
  const s = session.summary || {},
    held = s.hold_seconds || 0,
    target = s.target_seconds || 30,
    duration = s.duration_seconds || 0;
  const share = duration ? held / duration : 0;
  out.findings.push(
    held >= target
      ? {
          tone: 'good',
          title: '达成保持目标',
          text: '有效保持 ' + fmt(held) + ' 秒，目标 ' + target + ' 秒。',
        }
      : {
          tone: 'warn',
          title: '保持时间未达目标',
          text: '有效保持 ' + fmt(held) + ' 秒，目标 ' + target + ' 秒。',
        }
  );
  if (duration > 5)
    out.findings.push(
      share >= 0.8
        ? {
            tone: 'good',
            title: '姿态有效时间占比高',
            text: '本轮 ' + Math.round(share * 100) + '% 的时间姿态符合要求。',
          }
        : {
            tone: 'warn',
            title: '姿态有效时间偏少',
            text:
              '本轮只有 ' + Math.round(share * 100) + '% 的时间姿态符合要求，其余时间不计入保持。',
          }
    );
  const tl = (session.timeline || []).filter((w) => w.samples >= 3);
  if (tl.length >= 2) {
    out.timeline = tl.map((w) => {
      const v = w.hip_offset,
        tone = v < -0.065 ? 'bad' : v > 0.065 ? 'bad' : Math.abs(v) > 0.04 ? 'warn' : 'good';
      return {
        label: fmt(w.start) + '–' + fmt(w.end) + ' 秒',
        width: clamp(50 + (v / 0.15) * 50, 4, 96),
        text:
          v < -0.02
            ? '偏低 ' + fmt(-v * 100) + '%'
            : v > 0.02
              ? '偏高 ' + fmt(v * 100) + '%'
              : '对齐',
        tone,
      };
    });
    // Only drift away from the shoulder-ankle line is a fatigue sign; moving back toward it is a correction.
    const first = tl[0].hip_offset,
      last = tl[tl.length - 1].hip_offset;
    const drift = Math.abs(last) - Math.abs(first) > 0.04 ? last - first : 0;
    if (drift < -0.04) {
      out.findings.push({
        tone: 'warn',
        title: '后段腰部下沉',
        text:
          '从开始到结束，髋部位置下降了身体长度的 ' +
          fmt(-drift * 100) +
          '%，是核心疲劳的常见信号。',
      });
      out.issues.push(['plank_fade', 2]);
    } else if (drift > 0.04) {
      out.findings.push({
        tone: 'warn',
        title: '后段臀部抬高',
        text: '后段髋部抬高了身体长度的 ' + fmt(drift * 100) + '%，常是在用肩部代偿。',
      });
      out.issues.push(['plank_fade', 2]);
    } else
      out.findings.push({
        tone: 'good',
        title: '全程姿态稳定',
        text: '从开始到结束髋部位置基本没有漂移。',
      });
  }
}

function plan(session, out, counts, history) {
  const ex = session.exercise,
    s = session.summary || {},
    top = out.priorities[0];
  const drill = out.priorities.map((p) => p.drill).find(Boolean);
  if (ex === 'plank') {
    const held = s.hold_seconds || 0,
      target = s.target_seconds || 30,
      clean =
        !counts.plank_hip_sag &&
        !counts.plank_hips_high &&
        !out.issues.some((i) => i[0] === 'plank_fade');
    if (held >= target && clean) {
      const next = Math.min(target + 10, Math.round((target * 1.15) / 5) * 5 || target + 5);
      return {
        title: '下次加一点时间',
        items: [
          ['目标', next + ' 秒（本次 ' + target + ' 秒）'],
          ['组数', '2–3 组'],
          ['组间休息', '45–60 秒'],
        ],
        note: '目标达成且姿态稳定，每次增加约 10% 的保持时间。',
      };
    }
    const piece = Math.max(10, Math.round((Math.max(held, 10) * 0.8) / 5) * 5);
    return {
      title: '用分段保持练耐力',
      items: [
        ['每组', piece + ' 秒'],
        ['组数', '3 组'],
        ['组间休息', '30–45 秒'],
        ['重点', top ? top.title : '保持一条直线'],
      ],
      note: '每组都在姿态变形前结束；能连续两次轻松完成后，每组再加 5 秒。',
    };
  }
  const reps = s.reps || 0,
    target = s.target_reps || 5,
    quality = reps ? (s.acceptable_cycles || 0) / reps : 0;
  const tired = out.issues.some((i) => i[0] === 'fatigue');
  const items = [];
  let title, note;
  if (!reps) {
    title = '从简化动作开始';
    items.push(
      ['组数 × 次数', '3 × 3–5 次'],
      ['动作', LIBRARY[ex === 'squat' ? 'squat_depth' : 'pushup_depth'].easier || '降低难度的版本']
    );
    note = '先在简化动作上完成完整幅度，再回到标准动作。';
  } else if (quality < 0.6) {
    title = '质量优先';
    items.push(
      ['组数 × 次数', '3 × ' + Math.max(3, Math.min(reps, target)) + ' 次'],
      ['重点', top ? top.title : '动作质量']
    );
    note = '先不加次数。每组前做一遍纠正练习，等多数动作都没有提示后再加量。';
  } else if (tired) {
    title = '拆分成多组';
    items.push(['组数 × 次数', '3 × ' + Math.max(3, Math.ceil(reps * 0.6)) + ' 次']);
    note = '后段已经走样，把总量拆开，保证每次都标准。';
  } else {
    // NSCA "2-for-2": add volume only after two sessions in a row exceed the target by two reps.
    const prev = history[0],
      beat = (r) => r && r.summary && r.summary.reps >= (r.summary.target_reps || target) + 2;
    if (reps >= target + 2 && beat(prev)) {
      title = '可以加量了';
      items.push(['新目标', target + 2 + ' 次 / 组'], ['组数', '2–3 组']);
      note = '连续两次都比目标多完成 2 次以上（2-for-2 原则），提高目标。';
    } else if (s.target_achieved) {
      title = '巩固当前目标';
      items.push(['组数 × 次数', '2–3 × ' + target + ' 次']);
      note = '连续两次每组都能比目标多做 2 次后，再把目标提高 2 次。';
    } else {
      title = '分组完成目标';
      items.push(['组数 × 次数', '3 × ' + Math.max(3, Math.ceil(target / 2)) + ' 次']);
      note = '先用分组完成总量，单组能力会逐渐跟上。';
    }
  }
  items.push(['组间休息', '60–90 秒'], ['节奏', '下 2 秒 · 起 1 秒']);
  if (drill) items.push(['热身 / 纠正', drill]);
  return {
    title,
    items,
    note: note + ' 组数与次数参照 ACSM 对初学者 1–3 组、8–12 次的建议并按本次表现缩放。',
  };
}

function trend(session, history) {
  const key =
    session.exercise === 'plank'
      ? (s) => s.summary && s.summary.hold_seconds
      : (s) => s.summary && s.summary.reps;
  const past = history.filter((h) => h.view === session.view).slice(0, 4);
  if (!past.length) return null;
  const unit = session.exercise === 'plank' ? ' 秒' : ' 次';
  const values = past
    .map(key)
    .filter((v) => v != null)
    .reverse()
    .concat([key(session)]);
  let text =
    '最近 ' + values.length + ' 次：' + values.map((v) => fmt(v)).join(' → ') + unit + '。';
  const metric =
    session.exercise === 'squat' && session.view === 'side'
      ? 'min_knee_angle'
      : session.exercise === 'pushup'
        ? 'min_elbow_angle'
        : null;
  if (metric) {
    const before = past.map((h) => (h.metrics || {})[metric]).filter((v) => v != null),
      now = (session.metrics || {})[metric];
    if (before.length && now != null) {
      const delta = now - mean(before);
      text +=
        Math.abs(delta) < 3
          ? ' 底部角度与之前基本相同。'
          : delta < 0
            ? ' 底部角度比之前平均更深 ' + fmt(-delta) + '°。'
            : ' 底部角度比之前平均浅了 ' + fmt(delta) + '°。';
    }
  }
  return text;
}

function repRows(session) {
  const ex = session.exercise,
    front = session.view === 'front',
    cycles = session.cycles || [],
    counted = finishedReps(cycles);
  if (ex === 'plank' || !cycles.length) return [];
  const starts = counted.map((c) => c.start_time);
  return cycles.map((c, i) => {
    const p = c.profile || {},
      labels = c.labels || [];
    const depth = front
      ? null
      : ex === 'squat'
        ? clamp((175 - c.minimum_angle) / 130, 0.04, 1)
        : clamp((175 - c.minimum_angle) / 115, 0.04, 1);
    const k = counted.indexOf(c),
      period = k >= 0 && k + 1 < starts.length ? starts[k + 1] - starts[k] : null;
    const value = front
      ? '膝内移 ' + fmt(p.peak_knee_inward, 2)
      : (ex === 'squat' ? '膝角 ' : '肘角 ') + fmt(c.minimum_angle) + '°';
    return {
      index: i + 1,
      width: Math.round(
        (front ? clamp(1 - (p.peak_knee_inward || 0) / 0.6, 0.04, 1) : depth) * 100
      ),
      value,
      time: period ? fmt(period, 1) + ' 秒' : '',
      tone: !c.complete ? 'muted' : labels.length ? 'warn' : 'good',
      flags: (!c.complete ? ['半程'] : []).concat(
        labels.map(
          (l) =>
            ({
              squat_depth: '偏浅',
              squat_trunk_lean: '前倾',
              squat_knee_valgus: '内扣',
              squat_trunk_shin: '膝前移',
              squat_stance_wide: '站宽',
              pushup_depth: '偏浅',
              pushup_hip_sag: '塌腰',
              pushup_instability: '晃动',
            })[l] || l
        )
      ),
    };
  });
}

function build(session, history) {
  if (!session || !session.summary || !['squat', 'pushup', 'plank'].includes(session.exercise))
    return null;
  history = (history || [])
    .filter(
      (h) =>
        h.id !== session.id &&
        h.exercise === session.exercise &&
        h.summary &&
        h.source !== 'demo' &&
        (h.status === 'finished' || h.status === 'completed') &&
        (h.created_at || 0) <= (session.created_at || Infinity)
    )
    .sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  const s = session.summary,
    counts = labelCounts(session);
  const out = {
    findings: [],
    references: [],
    issues: [],
    priorities: [],
    reps: [],
    repsCaption: '',
    timeline: [],
    plan: null,
    trend: null,
  };
  if (typeof s.coverage === 'number' && s.coverage < 0.7) out.issues.push(['setup', 4]);
  if (session.exercise === 'squat') squatAnalysis(session, out);
  else if (session.exercise === 'pushup') pushupAnalysis(session, out);
  else plankAnalysis(session, out);
  Object.keys(counts).forEach((label) => {
    if (LIBRARY[label])
      out.issues.push([label, 2 + Math.min(2, (counts[label] / Math.max(1, s.reps || 1)) * 2)]);
  });
  if ((s.partial_reps || 0) >= 2) out.issues.push(['partial', 1.5]);
  const severity = {};
  out.issues.forEach(([key, score]) => {
    severity[key] = Math.max(severity[key] || 0, score);
  });
  out.priorities = Object.keys(severity)
    .sort((a, b) => severity[b] - severity[a])
    .slice(0, 3)
    .map((key, i) => Object.assign({ key, rank: i + 1, count: counts[key] || 0 }, LIBRARY[key]));
  out.reps = repRows(session);
  out.plan = plan(session, out, counts, history);
  out.plan.items = out.plan.items.map(([label, value]) => ({ label, value }));
  out.trend = trend(session, history);
  const bad = out.findings.filter((f) => f.tone === 'bad').length,
    warn = out.findings.filter((f) => f.tone === 'warn').length;
  out.verdict =
    s.coverage < 0.7
      ? { tone: 'warn', title: '本轮可评价画面偏少', text: '先调整机位，再看动作细节。' }
      : bad
        ? {
            tone: 'bad',
            title: '有需要优先改的地方',
            text: '先按下面第 1 项调整，这比增加次数更重要。',
          }
        : warn
          ? {
              tone: 'warn',
              title: '整体不错，还有提升空间',
              text: '保持现在的量，重点改进下面列出的细节。',
            }
          : {
              tone: 'good',
              title: '动作质量良好',
              text: '各项指标都在参考范围内，可以按计划逐步加量。',
            };
  out.sources =
    '参考范围：EC3D（Zhao et al. 2022）与 MM-Fit（Strömbäck et al. 2020）数据经本机同一引擎测得；深度与躯干标准参考 Myer et al. 2014。数据来自少量受试者和 OpenPose 骨架，与本机 MediaPipe 存在差异，仅作对照。建议为一般训练指导，不替代专业教练或医疗意见。';
  return out;
}

module.exports = { build, rank, LIBRARY };
