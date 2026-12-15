'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) =>
  String(s == null ? '' : s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const names = { squat: '深蹲', pushup: '俯卧撑', plank: '平板支撑' };
const phases = {
  prepare: '确认起点',
  descent: '下降',
  ascent: '上升',
  recovery: '恢复起点',
  hold: '有效保持',
  invalid_hold: '调整姿态',
  cycle: '完整周期',
  finish: '本轮结束',
  'descent/ascent': '下降 / 上升',
  'descent/bottom': '下降 / 最低点',
  ready: '准备姿态',
  standing: '站立准备',
  descending: '下降',
  bottom: '最低点确认',
  ascending: '上升',
  returning: '恢复起点',
  holding: '有效保持',
  unassessable: '无法评价',
  paused: '暂停',
  waiting: '等待就位',
};
const icons = { squat: '⌁', pushup: '↗', plank: '↔' };
const state = {
  page: 'train',
  session: null,
  stream: null,
  timer: null,
  paused: false,
  busy: false,
  frameId: 0,
  baseline: null,
  calibration: localStorage.getItem('fm-calibration') || null,
  settings: { mirror: true, voice_enabled: false },
  history: [],
  demoFrames: [],
  demoIndex: 0,
  lastSpeech: 0,
  stopping: false,
};
const links = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
  [27, 29],
  [29, 31],
  [28, 30],
  [30, 32],
];
const metricNames = {
  min_knee_angle: '底部膝角',
  min_elbow_angle: '底部肘角',
  trunk_tilt: '躯干倾角',
  hip_offset: '髋部偏移',
  knee_inward: '膝盖内移',
  stability: '身体波动',
  hold_seconds: '有效保持时长',
};
const unitName = (u) => ({ degree: '°', ratio: '（比例）', second: '秒' })[u] || u || '';
let toastTimer;
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 4500);
}
function notice(message) {
  $('#notice').textContent = message || '';
  $('#notice').hidden = !message;
}
async function api(path, options = {}) {
  const opts = {
    ...options,
    headers: {
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(localStorage.getItem('fm-token')
        ? { Authorization: 'Bearer ' + localStorage.getItem('fm-token') }
        : {}),
      ...options.headers,
    },
  };
  if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string')
    opts.body = JSON.stringify(opts.body);
  const response = await fetch(path, opts);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('服务返回了无法读取的数据');
  }
  if (!response.ok) {
    const error = new Error(
      typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail || data)
    );
    error.status = response.status;
    throw error;
  }
  return data;
}
function action(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (error) {
      notice(error.message);
      toast(error.message);
      console.error(error);
    }
  };
}
function date(value) {
  return value
    ? new Date(typeof value === 'number' && value < 1e11 ? value * 1000 : value).toLocaleString(
        'zh-CN',
        { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }
      )
    : '—';
}
function num(v, digits = 1) {
  return Number.isFinite(Number(v)) && v !== null && v !== undefined
    ? Number(v).toFixed(digits)
    : '—';
}
function evidenceText(e) {
  if (!e) return '当前记录未提供数值证据';
  if (typeof e === 'string') return e;
  const unit = unitName(e.unit);
  return `${metricNames[e.metric] || e.metric || e.name || '观测值'}：${num(e.value, 2)} ${unit}${e.threshold !== undefined ? ' · 参考边界 ' + (typeof e.threshold === 'object' ? JSON.stringify(e.threshold) : e.threshold) + unit : ''}${e.time !== undefined ? ' · 时间 ' + num(e.time) + ' s' : ''}`;
}
function setPage(page) {
  if (state.session && page !== 'train') {
    toast('请先结束当前训练，再查看其他页面。');
    return;
  }
  state.page = page;
  $$('.page').forEach((el) => (el.hidden = el.id !== 'page-' + page));
  $$('nav button').forEach((el) => el.classList.toggle('active', el.dataset.page === page));
  $('#page-title').textContent = {
    train: '开始训练',
    history: '训练记录',
    report: '本轮训练报告',
    calibration: '个体校准',
    knowledge: '动作指南',
    settings: '我的设置',
  }[page];
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (page === 'history') action(loadHistory)();
  if (page === 'knowledge') action(loadKnowledge)();
  if (page === 'calibration') action(loadCalibrations)();
}
$$('nav button').forEach((btn) => (btn.onclick = () => setPage(btn.dataset.page)));
$('.brand').onclick = (e) => {
  e.preventDefault();
  setPage('train');
};
function renderExerciseCards() {
  const descriptions = {
    squat: '练习下肢控制与动作幅度',
    pushup: '关注起落幅度与躯干稳定',
    plank: '感受稳定，记录有效保持',
  };
  $('#exercise-cards').innerHTML = Object.keys(names)
    .map(
      (id, i) =>
        `<button class="exercise-card ${$('#exercise').value === id ? 'selected' : ''}" data-exercise="${id}"><span class="number">0${i + 1} / ${id.toUpperCase()}</span><span class="exercise-icon">${icons[id]}</span><h3>${names[id]}</h3><p>${descriptions[id]}</p><span class="tag">${id === 'plank' ? '有效保持计时' : '完整周期计数'} ↗</span></button>`
    )
    .join('');
  $$('[data-exercise]').forEach(
    (btn) =>
      (btn.onclick = () => {
        if (state.session) return toast('当前训练结束后可以切换动作。');
        $('#exercise').value = btn.dataset.exercise;
        updateExercise();
      })
  );
}
function updateExercise() {
  const exercise = $('#exercise').value;
  $('#view').options[1].disabled = exercise !== 'squat';
  if (exercise !== 'squat') $('#view').value = 'side';
  $('#target').value = exercise === 'plank' ? 30 : 5;
  $('#target').max = exercise === 'plank' ? 1200 : 100;
  $('#target').min = exercise === 'plank' ? 5 : 1;
  $('#target-label').firstChild.textContent =
    exercise === 'plank' ? '目标有效时长（秒）' : '目标次数';
  $('#counter-label').textContent = exercise === 'plank' ? '有效保持（秒）' : '完整次数';
  updateGuide();
  renderExerciseCards();
}
function updateGuide() {
  const exercise = $('#exercise').value,
    view = $('#view').value;
  $('#camera-guide').textContent =
    view === 'front'
      ? '正面机位：双脚、膝盖和髋部完整入镜。此机位只评价膝盖轨迹，不判断侧面动作深度。'
      : exercise === 'squat'
        ? '侧面机位：摄像头固定在髋部附近高度，全身完整入镜。观察动作幅度和躯干倾斜。'
        : '侧面机位：肩、肘、髋与脚踝完整入镜，身体横向展开，避免镜头明显俯拍。';
}
$('#exercise').onchange = updateExercise;
$('#view').onchange = updateGuide;
$('#purpose').onchange = () => {
  updateGuide();
  if ($('#purpose').value === 'standing')
    $('#camera-guide').textContent =
      '校准第一阶段统一使用侧面自然站立：全身入镜，稳定保持至少3秒。系统会以深蹲侧面姿态提取站立证据。';
  if ($('#purpose').value === 'hold')
    $('#camera-guide').textContent += ' 保持本动作标准起始姿态10–15秒。';
};
async function dashboard() {
  const d = await api('/api/dashboard');
  $('#dashboard').innerHTML =
    `<div><span>累计训练</span><strong>${num(d.total_sessions, 0)}<small>组</small></strong></div><div><span>完整动作</span><strong>${num(d.total_reps, 0)}<small>次</small></strong></div><div><span>有效保持</span><strong>${num(d.total_hold_seconds, 0)}<small>秒</small></strong></div><div><span>训练原则</span><strong class="stat-word">质量优先<small>从容完成每一次</small></strong></div>`;
}
function lockControls(active) {
  [
    'exercise',
    'view',
    'purpose',
    'target',
    'scenario',
    'start-camera',
    'start-demo',
    'video-upload',
  ].forEach((id) => ($('#' + id).disabled = active));
  $('#pause').disabled = !active;
  $('#finish').disabled = !active;
}
async function createSession(source) {
  if (state.session) throw new Error('请先结束当前训练');
  if (source === 'camera' || source === 'video')
    await api('/api/profile', { method: 'PATCH', body: { consent: true } });
  const target = Number($('#target').value);
  if (
    !Number.isInteger(target) ||
    target < Number($('#target').min) ||
    target > Number($('#target').max)
  )
    throw new Error('请填写范围内的整数训练目标');
  const stage = $('#purpose').value,
    exercise = stage === 'standing' ? 'squat' : $('#exercise').value,
    view = stage === 'standing' ? 'side' : $('#view').value;
  let calibration = null;
  if (state.calibration && stage === 'training') {
    const all = await api('/api/calibrations');
    const match = (all.items || []).find(
      (c) =>
        c.id === state.calibration &&
        c.status === 'valid' &&
        c.exercise === exercise &&
        c.view === view
    );
    if (match) calibration = match.id;
    else toast('所选校准不适用于当前动作，使用通用参数');
  }
  const body = {
    exercise,
    view,
    target_reps: exercise === 'plank' ? 5 : target,
    target_seconds: exercise === 'plank' ? target : 30,
    source,
    calibration_id: calibration,
    baseline_session_id: stage === 'training' ? state.baseline : null,
    purpose: stage === 'training' ? 'training' : 'calibration',
    calibration_stage: stage === 'training' ? null : stage,
  };
  state.session = await api('/api/sessions', { method: 'POST', body });
  $('#counter-label').textContent = exercise === 'plank' ? '有效保持（秒）' : '完整次数';
  state.frameId = 0;
  state.paused = false;
  state.stopping = false;
  $('#pause').textContent = '暂停';
  $('#session-label').textContent =
    `${names[body.exercise]} · ${body.view === 'side' ? '侧面' : '正面'} · ${stage === 'training' ? '训练中' : '校准采集中'}`;
  $('#source-label').textContent =
    source === 'demo'
      ? '合成骨架样例 · 加速回放'
      : source === 'video'
        ? '本地视频分析'
        : '实时摄像头';
  $('#stage-empty').hidden = true;
  notice('');
  lockControls(true);
}
function drawSkeleton(landmarks, quality) {
  const canvas = $('#skeleton'),
    ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!Array.isArray(landmarks)) return;
  ctx.save();
  if (state.stream && state.settings.mirror) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.lineWidth = 4;
  ctx.strokeStyle = quality?.valid === false ? '#e6b383' : '#d7f66a';
  ctx.fillStyle = '#fcfff1';
  const valid = (p) =>
    p &&
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    (p.visibility === undefined || p.visibility > 0.35);
  links.forEach(([a, b]) => {
    const p = landmarks[a],
      q = landmarks[b];
    if (!valid(p) || !valid(q)) return;
    ctx.beginPath();
    ctx.moveTo(p.x * canvas.width, p.y * canvas.height);
    ctx.lineTo(q.x * canvas.width, q.y * canvas.height);
    ctx.stroke();
  });
  landmarks.forEach((p, i) => {
    if (i < 11 || !valid(p)) return;
    ctx.beginPath();
    ctx.arc(p.x * canvas.width, p.y * canvas.height, 4.5, 0, 2 * Math.PI);
    ctx.fill();
  });
  if (valid(landmarks[0])) {
    ctx.beginPath();
    ctx.arc(landmarks[0].x * canvas.width, landmarks[0].y * canvas.height, 11, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();
}
function displayFrame(result) {
  $('#counter').textContent =
    state.session.exercise === 'plank' ? num(result.hold_seconds) : num(result.reps, 0);
  $('#partial').textContent = num(result.partial_reps, 0);
  $('#phase').textContent = result.phase_name || phases[result.phase] || result.phase || '准备';
  const q = result.quality || {};
  $('#quality-state').textContent = q.valid
    ? `正在评价 · 关键点质量 ${num((q.score || 0) * 100, 0)}%`
    : `无法评价 · ${q.reason || '请调整机位并完整入镜'}`;
  $('#frame-latency').textContent = `${num(result.processing_ms)} ms 处理`;
  drawSkeleton(result.landmarks, q);
  const feedback = result.feedback || [];
  $('#live-feedback').innerHTML = feedback.length
    ? feedback
        .slice(0, 2)
        .map(
          (f) =>
            `<strong>${esc(f.title || f.label)}</strong> · ${esc(phases[f.phase] || f.phase || '')}<br>${esc(evidenceText(f.evidence))}<br>${esc(f.advice || '')}`
        )
        .join('<hr>')
    : q.valid
      ? '保持节奏。每次完整起落结束后，系统会汇总该周期的证据。'
      : esc(q.reason || '关键点不足时暂停评价，恢复后请重新确认起始姿态。');
  if (
    feedback.length &&
    state.settings.voice_enabled &&
    Date.now() - state.lastSpeech > 9000 &&
    window.speechSynthesis
  ) {
    const utterance = new SpeechSynthesisUtterance(feedback[0].advice || feedback[0].title);
    utterance.lang = 'zh-CN';
    speechSynthesis.speak(utterance);
    state.lastSpeech = Date.now();
  }
}
const captureCanvas = document.createElement('canvas');
captureCanvas.width = 640;
captureCanvas.height = 480;
async function pump() {
  if (!state.session || state.stopping || state.paused) return;
  if (state.busy) {
    state.timer = setTimeout(pump, 40);
    return;
  }
  state.busy = true;
  let frame,
    started = Date.now(),
    done = false;
  try {
    if (state.demoFrames.length) {
      frame = state.demoFrames[state.demoIndex++];
      if (!frame) {
        done = true;
        return;
      }
      frame = {
        frame_id: frame.frame_id,
        timestamp: frame.timestamp,
        width: frame.width,
        height: frame.height,
        landmarks: frame.landmarks,
      };
    } else if (state.stream) {
      const video = $('#camera');
      if (video.readyState < 2) return;
      const ratio = video.videoHeight / video.videoWidth;
      captureCanvas.height = Math.round(640 * ratio);
      const ctx = captureCanvas.getContext('2d');
      ctx.drawImage(video, 0, 0, 640, captureCanvas.height);
      $('#skeleton').width = 640;
      $('#skeleton').height = captureCanvas.height;
      frame = {
        frame_id: state.frameId++,
        timestamp: started,
        width: 640,
        height: captureCanvas.height,
        image_base64: captureCanvas.toDataURL('image/jpeg', 0.65).split(',')[1],
        image_format: 'jpeg',
      };
    } else return;
    const sessionId = state.session.id;
    const result = await api(`/api/sessions/${sessionId}/frames`, { method: 'POST', body: frame });
    if (!state.session || state.stopping) return;
    if (state.paused) {
      $('#quality-state').textContent = '已暂停 · 暂停期间不计数或计时';
      return;
    }
    displayFrame(result);
    if (state.stream && frame.frame_id % 10 === 0) {
      requestAnimationFrame(() => {
        api(`/api/sessions/${sessionId}/telemetry`, {
          method: 'POST',
          body: { frame_id: frame.frame_id, capture_to_display_ms: Date.now() - started },
        }).catch(() => {});
      });
    }
  } catch (error) {
    state.paused = true;
    $('#pause').textContent = '重试连接';
    notice(error.message + '。训练已暂停，可重试或结束保存。');
  } finally {
    state.busy = false;
    if (done) action(finishSession)();
    else if (state.session && !state.paused && !state.stopping)
      state.timer = setTimeout(
        pump,
        Math.max(0, (state.demoFrames.length ? 32 : 65) - (Date.now() - started))
      );
  }
}
$('#start-camera').onclick = action(async () => {
  if (!$('#consent').checked) throw new Error('请先勾选本地影像处理说明');
  if (!navigator.mediaDevices?.getUserMedia)
    throw new Error('摄像头需要 localhost 或 HTTPS 安全连接，请使用本机地址打开');
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
    audio: false,
  });
  try {
    await createSession('camera');
    state.stream = stream;
    state.demoFrames = [];
    $('#camera').srcObject = stream;
    $('#camera').classList.toggle('mirror', state.settings.mirror);
    await $('#camera').play();
    pump();
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
});
$('#start-demo').onclick = action(async () => {
  const stage = $('#purpose').value;
  const exercise = stage === 'standing' ? 'squat' : $('#exercise').value,
    view = stage === 'standing' ? 'side' : $('#view').value,
    scenario =
      stage === 'training'
        ? $('#scenario').value
        : {
            standing: 'calibration_standing',
            motion: 'calibration_cycles',
            hold: 'calibration_hold',
          }[stage];
  const demo = await api(`/api/demo/${exercise}?view=${view}&scenario=${scenario}`);
  if (!demo.frames?.length) throw new Error('该样例暂不可用');
  await createSession('demo');
  state.demoFrames = demo.frames;
  state.demoIndex = 0;
  $('#skeleton').width = demo.frames[0].width || 640;
  $('#skeleton').height = demo.frames[0].height || 480;
  pump();
});
$('#pause').onclick = () => {
  if (!state.session) return;
  clearTimeout(state.timer);
  state.paused = !state.paused;
  $('#pause').textContent = state.paused ? '继续训练' : '暂停';
  $('#quality-state').textContent = state.paused
    ? '已暂停 · 暂停期间不计数或计时'
    : '重新确认起始姿态';
  if (!state.paused) {
    notice('');
    if (!state.busy) pump();
  }
};
function stopResources() {
  clearTimeout(state.timer);
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  $('#camera').srcObject = null;
  state.demoFrames = [];
  state.demoIndex = 0;
  window.speechSynthesis?.cancel();
}
async function finishSession() {
  if (!state.session || state.stopping) return;
  state.stopping = true;
  clearTimeout(state.timer);
  $('#finish').disabled = true;
  $('#finish').textContent = '正在保存…';
  while (state.busy) await new Promise((r) => setTimeout(r, 30));
  const id = state.session.id;
  try {
    const report = await api(`/api/sessions/${id}/finish`, { method: 'POST' });
    stopResources();
    state.session = null;
    lockControls(false);
    $('#session-label').textContent = '本轮已完成';
    $('#quality-state').textContent = '本轮已结束';
    $('#phase').textContent = '已完成';
    state.baseline = null;
    $('#baseline-banner').hidden = true;
    await dashboard();
    showReport(report);
  } catch (e) {
    if (e.status === 409 || e.status === 404) {
      stopResources();
      state.session = null;
      lockControls(false);
      $('#quality-state').textContent = '训练已中断，请重新开始';
      notice('该会话已中断，可从记录页查看已有信息或开始新一轮。');
    } else {
      state.paused = true;
      $('#pause').textContent = '继续训练';
      notice('保存失败，记录仍在本地服务端：' + e.message);
      throw e;
    }
  } finally {
    state.stopping = false;
    $('#finish').textContent = '结束并查看报告';
    $('#finish').disabled = !state.session;
  }
}
$('#finish').onclick = action(finishSession);
$('#video-upload').onchange = action(async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (!$('#consent').checked) {
    e.target.value = '';
    throw new Error('请先勾选本地影像处理说明');
  }
  await createSession('video');
  $('#quality-state').textContent = '正在逐帧分析本地视频…';
  $('#pause').disabled = true;
  $('#finish').disabled = true;
  try {
    const form = new FormData();
    form.append('file', file);
    const report = await api(`/api/sessions/${state.session.id}/video`, {
      method: 'POST',
      body: form,
    });
    state.session = null;
    state.baseline = null;
    $('#baseline-banner').hidden = true;
    lockControls(false);
    showReport(report);
    await dashboard();
  } catch (error) {
    await api(`/api/sessions/${state.session.id}/finish`, { method: 'POST' }).catch(() => {});
    state.session = null;
    lockControls(false);
    throw error;
  } finally {
    e.target.value = '';
  }
});
async function loadHistory() {
  const data = await api(
    '/api/sessions?limit=100' +
      ($('#history-filter').value ? '&exercise=' + $('#history-filter').value : '')
  );
  state.history = data.items || [];
  $('#history-list').innerHTML = state.history.length
    ? state.history
        .map((s) => {
          const summary = s.summary || {};
          return `<article class="session-row"><div class="session-icon">${icons[s.exercise] || '◉'}</div><div class="session-text"><h3>${esc(names[s.exercise] || s.exercise)} <span class="chip">${s.source === 'demo' ? '合成样例' : s.source === 'video' ? '本地视频' : '摄像头'} · ${{ active: '进行中', finished: '已结束', interrupted: '已中断', failed: '分析失败' }[s.status] || s.status}</span></h3><p>${esc(date(s.created_at))} · ${s.view === 'front' ? '正面' : '侧面'} · ${esc(s.method_version || '')}</p></div><div class="session-count">${num(s.exercise === 'plank' ? summary.hold_seconds : summary.reps, s.exercise === 'plank' ? 1 : 0)}<small>${s.exercise === 'plank' ? ' 秒' : ' 次'}</small></div><button class="button secondary" data-report="${esc(s.id)}">查看报告 ↗</button></article>`;
        })
        .join('')
    : '<div class="empty-state">还没有训练记录<br>从一个舒适的动作开始，留下你的第一组证据。</div>';
  $$('[data-report]').forEach(
    (btn) =>
      (btn.onclick = action(async () =>
        showReport(await api('/api/sessions/' + btn.dataset.report))
      ))
  );
}
$('#history-filter').onchange = action(loadHistory);
$('#refresh-history').onclick = action(loadHistory);
function showReport(report) {
  setPage('report');
  const finished = report.status === 'finished';
  const s = report.summary || {},
    allFeedback = report.feedback || [],
    feedback = allFeedback.filter((f) => f.kind !== 'task'),
    taskFeedback = allFeedback.filter((f) => f.kind === 'task'),
    comparison = report.comparison;
  const reps = report.exercise === 'plank' ? num(s.hold_seconds) : num(s.reps, 0),
    unit = report.exercise === 'plank' ? '秒' : '次';
  $('#report').innerHTML =
    `<div class="report-head"><div><span class="chip">${finished ? '本轮汇总' : '训练未完成'} · ${report.source === 'demo' ? '合成样例' : report.source === 'video' ? '本地视频' : '摄像头'}</span><h2>${esc(names[report.exercise])}训练报告</h2><p>${esc(date(report.created_at))} · ${report.view === 'front' ? '正面机位' : '侧面机位'} · ${esc(report.method_version || '')}</p></div><div class="report-actions"><button id="retest" class="button primary" ${finished ? '' : 'disabled'}>按同一指标再次练习 ↗</button><button id="export-report" class="button secondary">导出证据</button><button id="delete-report" class="button secondary">删除记录</button></div></div><div class="stat-row"><div><span>${report.exercise === 'plank' ? '有效保持' : '完整动作'}</span><strong>${reps}<small>${unit}</small></strong></div><div><span>半程尝试</span><strong>${num(s.partial_reps, 0)}<small>次</small></strong></div><div><span>可评价覆盖率</span><strong>${s.coverage === undefined ? '—' : num(s.coverage * 100, 0)}<small>%</small></strong></div><div><span>目标完成</span><strong class="stat-word">${!finished ? '未完成' : s.target_achieved ? '已达成' : '尚未达成'}<small>${report.exercise === 'plank' ? num(s.target_seconds || report.target_seconds, 0) + ' 秒' : num(s.target_reps || report.target_reps, 0) + ' 次'}</small></strong></div></div><div class="card"><h3>本轮观察</h3><p>${finished ? '' : '本轮未正常结束：' + esc(report.interruption_reason || report.error || '训练尚未完成') + '。'}完整周期与动作质量分别记录。${report.source === 'demo' ? '本轮为合成骨架样例，用于软件功能验收，不能推断实际人体识别效果。' : ''}${report.exercise === 'plank' ? '保持时长不足属于任务完成情况，与瞬时姿态问题分开呈现。' : ''}</p><p>处理帧数 ${num(s.frames, 0)} · 有效帧 ${num(s.valid_frames, 0)} · 服务端平均处理 ${num(s.average_latency_ms)} ms · 采集到显示 ${num(s.average_display_latency_ms)} ms · 校准 ${esc(report.calibration_version || '通用参数')}</p></div>${taskFeedback.length ? `<div class="feedback-card"><h3>时长任务完成情况</h3>${taskFeedback.map((f) => `<p>${esc(f.title)}：${esc(evidenceText(f.evidence))}</p><p>${esc(f.advice)}</p>`).join('')}</div>` : ''}<div class="section-heading"><h2>动作证据与建议</h2><span>初始提示 / 待专业审核</span></div>${feedback.length ? feedback.map((f) => `<article class="feedback-card"><h3>${esc(f.title || f.label)}</h3><div class="meta">${esc(phases[f.phase] || f.phase || '')} · ${esc(f.body_part || '')} · ${esc(f.severity === 'notice' ? '观察提示' : f.severity || '观察提示')}</div><p class="evidence">${esc(evidenceText(f.evidence))}</p><p>${esc(f.advice || '')}</p><div class="meta">复测指标：${esc(metricNames[f.retest_metric] || f.retest_metric || f.label)}</div></article>`).join('') : '<div class="feedback-empty">本轮未记录到可输出的姿态偏差。请同时查看可评价覆盖率；没有输出不等于动作正确。</div>'}${comparison ? `<div class="section-heading"><h2>复测前后变化</h2><span>同一动作 · 同一机位 · 同一指标</span></div><div class="card">${comparison.comparable === false ? `<p>${esc(comparison.reason)}</p>` : `<table class="comparison-table"><thead><tr><th>指标</th><th>首次</th><th>本次</th><th>变化</th></tr></thead><tbody>${(comparison.metrics || []).map((m) => `<tr><td>${esc(m.name || m.key)}</td><td>${num(m.before, 2)} ${esc(unitName(m.unit))}</td><td>${num(m.after, 2)} ${esc(unitName(m.unit))}</td><td class="${m.improved ? 'good' : ''}">${num(m.delta, 2)} ${m.improved ? '· 改善' : m.improved === false ? '· 未改善' : ''}</td></tr>`).join('')}</tbody></table><p class="hint">前后差值只描述本次记录，未排除练习效应。</p>`}</div>` : ''}<details class="report-detail"><summary>查看周期、阶段转换和方法版本</summary><pre>${esc(JSON.stringify({ cycles: report.cycles, state_log: report.state_log, metrics: report.metrics, calibration_data: report.calibration_data }, null, 2))}</pre></details>`;
  $('#retest').onclick = () => {
    state.baseline = report.id;
    $('#purpose').value = 'training';
    $('#exercise').value = report.exercise;
    updateExercise();
    $('#view').value = report.view;
    $('#target').value =
      report.exercise === 'plank'
        ? report.target_seconds || s.target_seconds || 30
        : report.target_reps || s.target_reps || 5;
    state.calibration = report.calibration_id || null;
    updateGuide();
    $('#baseline-banner').textContent =
      '复测已关联 ' + date(report.created_at) + ' 的训练，请保持相同机位和目标。';
    $('#baseline-banner').hidden = false;
    setPage('train');
    $('#workspace').scrollIntoView({ behavior: 'smooth' });
  };
  $('#export-report').onclick = action(async () => {
    const data = await api('/api/sessions/' + report.id + '/export');
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'FitMirror-' + report.id + '.json';
    a.click();
    URL.revokeObjectURL(url);
  });
  $('#delete-report').onclick = action(async () => {
    if (!confirm('删除本轮训练及其证据？此操作无法撤销。')) return;
    await api('/api/sessions/' + report.id, { method: 'DELETE' });
    toast('本轮记录已删除');
    setPage('history');
    await dashboard();
  });
}
async function loadKnowledge() {
  const data = await api('/api/knowledge');
  $('#knowledge-list').innerHTML = (data.items || [])
    .map(
      (k) =>
        `<article class="knowledge-card"><span class="chip">${esc(names[k.exercise] || k.exercise)} · ${k.view === 'front' ? '正面' : '侧面'}</span><h3>${esc(k.title || k.label)}</h3><p>${esc(phases[k.phase] || k.phase || '')} / ${esc(k.body_part || '')}</p><div class="evidence">${esc(typeof k.evidence === 'object' ? JSON.stringify(k.evidence) : k.evidence || k.description || '根据对应部位的几何与持续时间证据')}</div><p>${esc(k.advice || '')}</p><span class="hint">复测：${esc(metricNames[k.retest_metric] || k.retest_metric || '')} · 待专业审核</span></article>`
    )
    .join('');
}
async function loadCalibrations() {
  const [list, sessions] = await Promise.all([
    api('/api/calibrations'),
    api('/api/sessions?limit=100'),
  ]);
  const records = (sessions.items || []).filter((s) => s.status === 'finished');
  const opts =
    '<option value="">选择已完成的记录</option>' +
    records
      .map(
        (s) =>
          `<option value="${esc(s.id)}">${esc(date(s.created_at))} ${esc(names[s.exercise])} ${s.view === 'front' ? '正面' : '侧面'} ${s.source === 'demo' ? '合成' : ''}</option>`
      )
      .join('');
  $('#calibration-selectors').innerHTML = [
    '自然站立（深蹲侧面记录）',
    '三次完整动作 / 平板标准保持',
    '10–15 秒静态保持',
  ]
    .map((label, i) => `<label>${label}<select id="cal-session-${i}">${opts}</select></label>`)
    .join('');
  $('#calibration-list').innerHTML =
    (list.items || [])
      .map(
        (c) =>
          `<div class="session-row"><div class="session-icon">⌖</div><div class="session-text"><h3>${esc(names[c.exercise])} · ${c.view === 'front' ? '正面' : '侧面'} · ${c.status === 'valid' ? '有效校准' : '通用参数回退'}</h3><p>${esc(c.version || c.id)} · ${esc(c.reason || '')}</p></div><button class="button secondary" data-cal="${esc(c.id)}" ${c.status === 'valid' ? '' : 'disabled'}>${state.calibration === c.id ? '已选用' : '选用版本'}</button></div>`
      )
      .join('') || '<div class="empty-state">尚无校准版本。使用通用参数也可以训练。</div>';
  $$('[data-cal]').forEach(
    (btn) =>
      (btn.onclick = action(async () => {
        await api(`/api/calibrations/${btn.dataset.cal}/activate`, { method: 'POST' });
        state.calibration = btn.dataset.cal;
        localStorage.setItem('fm-calibration', state.calibration);
        toast('已选用校准版本');
        await loadCalibrations();
      }))
  );
}
$('#create-calibration').onclick = action(async () => {
  const ids = [0, 1, 2].map((i) => $('#cal-session-' + i).value);
  if (ids.some((id) => !id)) throw new Error('请选择三段对应记录');
  if (new Set(ids).size !== 3) throw new Error('三个阶段需要独立的采集记录');
  const motion = await api('/api/sessions/' + ids[1]);
  const result = await api('/api/calibrations', {
    method: 'POST',
    body: { exercise: motion.exercise, view: motion.view, session_ids: ids },
  });
  $('#calibration-result').textContent =
    (result.status === 'valid' ? '校准完成' : '已回退通用参数') +
    '：' +
    (result.reason || result.version);
  await loadCalibrations();
});
$('#default-calibration').onclick = action(async () => {
  await api('/api/settings', { method: 'PATCH', body: { active_calibration_id: null } });
  state.calibration = null;
  localStorage.removeItem('fm-calibration');
  toast('后续训练将使用通用参数');
  await loadCalibrations();
});
$('#save-settings').onclick = action(async () => {
  if (!$('#nickname').value.trim()) throw new Error('请输入昵称');
  const [profile, settings] = await Promise.all([
    api('/api/profile', { method: 'PATCH', body: { nickname: $('#nickname').value } }),
    api('/api/settings', {
      method: 'PATCH',
      body: { voice_enabled: $('#voice-enabled').checked, mirror: $('#mirror-enabled').checked },
    }),
  ]);
  state.settings = settings;
  toast('设置已保存');
});
$('#delete-data').onclick = action(async () => {
  if (!confirm('删除全部本地训练、校准版本与个人资料？此操作无法撤销。')) return;
  await api('/api/data', { method: 'DELETE' });
  state.calibration = null;
  state.baseline = null;
  localStorage.removeItem('fm-calibration');
  await init();
  toast('本地个人数据已删除');
});
window.addEventListener('beforeunload', (event) => {
  if (state.session) {
    event.preventDefault();
    event.returnValue = '';
  }
});
window.addEventListener('pagehide', stopResources);
$('#save-connection').onclick = action(async () => {
  localStorage.setItem('fm-token', $('#connection-token').value.trim());
  await init();
  toast('连接密钥已更新');
});
async function init() {
  $('#connection-token').value = localStorage.getItem('fm-token') || '';
  renderExerciseCards();
  updateGuide();
  try {
    const health = await api('/api/health');
    $('#connection').textContent = health.pose_available ? '● 本地模型已就绪' : '● 服务在线';
    $('#system-info').textContent = JSON.stringify(health, null, 2);
    if (!health.pose_available)
      notice('姿态模型尚未就绪。骨架样例可用，摄像头与视频分析请先按部署说明安装本地模型。');
    const [profile, settings] = await Promise.all([api('/api/profile'), api('/api/settings')]);
    state.settings = settings;
    state.calibration = settings.active_calibration_id || null;
    if (state.calibration) localStorage.setItem('fm-calibration', state.calibration);
    else localStorage.removeItem('fm-calibration');
    $('#nickname').value = profile.nickname || '';
    $('#voice-enabled').checked = !!settings.voice_enabled;
    $('#mirror-enabled').checked = settings.mirror !== false;
    await dashboard();
  } catch (error) {
    $('#connection').textContent = '● 服务未连接';
    notice('无法连接本地服务：' + error.message);
  }
}
init();
