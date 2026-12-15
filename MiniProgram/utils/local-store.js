/* Device-owned records. Training routes never call wx.request or wx.uploadFile. */
// Per-rep replay keypoints (~1.5 KB/rep) are kept for the most recent sessions only.
const REPLAY_SESSIONS = 30;
const DATA_KEY = 'fitmirror.local.data.v1';
let memory = null;
const runtimes = Object.create(null);
const clone = (value) => JSON.parse(JSON.stringify(value));
const id = (prefix) =>
  prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 11);
function analysis() {
  return require('./local-analysis/index');
}
function failure(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}
function defaults() {
  const now = Date.now();
  return {
    schema_version: 1,
    updated_at: now,
    profile: {
      id: id('device'),
      nickname: '训练者',
      consent: false,
      retain_video: false,
      created_at: now,
    },
    settings: {
      pose_engine: 'mediapipe',
      mirror: true,
      voice_enabled: false,
      reminder_seconds: 30,
      target_reps: 5,
      target_seconds: 30,
      active_calibration_id: null,
    },
    sessions: [],
    calibrations: [],
  };
}
function filesystem() {
  try {
    const fs = wx.getFileSystemManager();
    if (fs.readFileSync && fs.writeFileSync && fs.renameSync && wx.env && wx.env.USER_DATA_PATH)
      return { fs, path: wx.env.USER_DATA_PATH + '/fitmirror-local-v1.json' };
  } catch (e) {}
  return null;
}
function read() {
  if (memory) return memory;
  const disk = filesystem();
  let stored = null;
  if (disk) {
    try {
      stored = JSON.parse(disk.fs.readFileSync(disk.path, 'utf8'));
    } catch (error) {
      const message = String((error && error.errMsg) || (error && error.message) || error);
      const missing =
        (error && error.code === 'ENOENT') ||
        /no such file|not exist|not found|ENOENT|未找到|不存在/i.test(message);
      if (!missing)
        throw failure(
          '本机记录文件无法读取，已停止写入以保护历史。请保留原文件并恢复备份；不会自动创建空档覆盖。',
          500
        );
    }
  }
  if (!stored) {
    try {
      stored = wx.getStorageSync(DATA_KEY);
    } catch (error) {
      throw failure('本机记录索引无法读取，已停止写入以保护历史。', 500);
    }
    if (stored && stored.partitioned) {
      const loadRecord = (kind, key) => {
        let item;
        try {
          item = wx.getStorageSync(DATA_KEY + '.' + kind + '.' + key);
        } catch (error) {
          throw failure('本机记录读取失败，未覆盖现有数据。', 500);
        }
        if (!item || item.id !== key)
          throw failure('本机记录索引与内容不一致，未删除或覆盖历史。', 500);
        return item;
      };
      stored.sessions = (stored.session_ids || []).map((key) => loadRecord('session', key));
      stored.calibrations = (stored.calibration_ids || []).map((key) =>
        loadRecord('calibration', key)
      );
    }
  }
  if (
    stored &&
    (stored.schema_version !== 1 ||
      !Array.isArray(stored.sessions) ||
      !Array.isArray(stored.calibrations) ||
      !stored.profile ||
      !stored.settings)
  )
    throw failure('本机记录格式无法识别，已停止写入以保护历史。', 500);
  memory = stored || defaults();
  return memory;
}
function persist() {
  const data = read();
  data.updated_at = Date.now();
  const disk = filesystem();
  try {
    if (disk) {
      const temp = disk.path + '.tmp';
      disk.fs.writeFileSync(temp, JSON.stringify(data), 'utf8');
      disk.fs.renameSync(temp, disk.path);
    } else {
      const previous = wx.getStorageSync(DATA_KEY) || {};
      data.sessions.forEach((record) => {
        const encoded = JSON.stringify(record);
        if (encoded.length > 280000) throw new Error('single_record_storage_limit');
        wx.setStorageSync(DATA_KEY + '.session.' + record.id, clone(record));
      });
      data.calibrations.forEach((record) =>
        wx.setStorageSync(DATA_KEY + '.calibration.' + record.id, clone(record))
      );
      wx.setStorageSync(DATA_KEY, {
        schema_version: 1,
        partitioned: true,
        updated_at: data.updated_at,
        profile: clone(data.profile),
        settings: clone(data.settings),
        session_ids: data.sessions.map((s) => s.id),
        calibration_ids: data.calibrations.map((c) => c.id),
        sessions: [],
        calibrations: [],
      });
      if (wx.removeStorageSync) {
        (previous.session_ids || [])
          .filter((key) => !data.sessions.some((s) => s.id === key))
          .forEach((key) => wx.removeStorageSync(DATA_KEY + '.session.' + key));
        (previous.calibration_ids || [])
          .filter((key) => !data.calibrations.some((c) => c.id === key))
          .forEach((key) => wx.removeStorageSync(DATA_KEY + '.calibration.' + key));
      }
    }
  } catch (e) {
    throw failure('设备存储空间不足，训练结果仍在本次运行中。请导出后腾出空间再保存。', 507);
  }
}
function initialize() {
  const data = read();
  let changed = false;
  data.sessions.forEach((s) => {
    if (s.status === 'active' && !runtimes[s.id]) {
      s.status = 'interrupted';
      s.observed_summary = s.summary;
      s.summary = null;
      s.interruption_reason = '小程序已重启，请开始新一轮训练；此前已保存的数据仍保留。';
      s.updated_at = Date.now();
      changed = true;
    }
  });
  if (changed) persist();
  return publicInfo();
}
function publicInfo() {
  const data = read();
  return {
    storage: 'device',
    session_count: data.sessions.length,
    calibration_count: data.calibrations.length,
    updated_at: data.updated_at,
  };
}
function getSession(sessionId) {
  const session = read().sessions.find((s) => s.id === sessionId);
  if (!session) throw failure('本机没有这条训练记录', 404);
  return session;
}
function ensureExercise(exercise, view) {
  if (
    !['squat', 'pushup', 'plank'].includes(exercise) ||
    !['side', 'front'].includes(view) ||
    (exercise !== 'squat' && view === 'front')
  )
    throw failure('该动作与机位组合不受支持', 422);
}
function poseSupport(engine) {
  try {
    const module = require('./pose-engines').get(engine);
    const support = module.capability ? module.capability() : module.supported();
    return typeof support === 'boolean'
      ? {
          available: support,
          reason: support
            ? '本机姿态能力可用'
            : '当前设备不支持本机人体姿态识别，请在支持 VisionKit 的微信真机使用。',
        }
      : {
          available: !!(support.available || support.supported),
          reason: support.reason || support.message || '请使用支持人体姿态识别的微信真机。',
        };
  } catch (e) {
    return { available: false, reason: '本机姿态模块未就绪，请更新后在支持的微信真机使用。' };
  }
}
function health() {
  const engine = require('./pose-engines').normalize(read().settings.pose_engine),
    support = poseSupport(engine);
  return {
    status: 'ok',
    version: analysis().METHOD_VERSION,
    mode: 'local',
    pose_available: support.available,
    pose_engine: engine,
    model_status: { message: support.reason, execution: '本机分析，不发送原始画面' },
    storage: publicInfo(),
    privacy: '画面仅在本机处理；原视频不上传；云端功能需显式连接和操作。',
  };
}
function createSession(input) {
  const data = read();
  const exercise = input.exercise || 'squat',
    view = input.view || 'side';
  ensureExercise(exercise, view);
  const source = input.source || 'camera';
  if (!['demo', 'camera', 'video'].includes(source)) throw failure('未知输入来源', 422);
  if (source !== 'demo' && !data.profile.consent) throw failure('请先同意在本机处理训练画面', 403);
  const targetReps = Number(input.target_reps || 5),
    targetSeconds = Number(input.target_seconds || 30);
  if (
    !Number.isInteger(targetReps) ||
    targetReps < 1 ||
    targetReps > 100 ||
    !Number.isInteger(targetSeconds) ||
    targetSeconds < 5 ||
    targetSeconds > 1200
  )
    throw failure('目标数值超出范围', 422);
  let calibration = null;
  if (input.calibration_id) {
    calibration = data.calibrations.find((c) => c.id === input.calibration_id);
    if (
      !calibration ||
      calibration.status !== 'valid' ||
      calibration.exercise !== exercise ||
      calibration.view !== view
    )
      throw failure('当前校准与动作机位不匹配，请使用通用参数', 422);
  }
  const engines = require('./pose-engines'),
    poseEngine =
      source === 'demo' ? null : engines.normalize(input.pose_engine || data.settings.pose_engine);
  const engine = new (analysis().AnalysisEngine)({
    exercise,
    view,
    target_seconds: targetSeconds,
    target_reps: targetReps,
    max_frame_gap_seconds: source === 'camera' ? 1.0 : undefined,
    ...(source === 'demo' ? {} : engines.thresholds(poseEngine)),
    parameters: calibration
      ? Object.assign({}, calibration.parameters, { version: calibration.version })
      : undefined,
  });
  const now = Date.now();
  const record = {
    id: id('session'),
    owner: data.profile.id,
    created_at: now,
    updated_at: now,
    status: 'active',
    exercise,
    view,
    source,
    synthetic: source === 'demo',
    analysis_location: 'device',
    pose_source: source === 'demo' ? 'synthetic' : engines.get(poseEngine).POSE_SOURCE,
    pose_engine: poseEngine,
    purpose: input.purpose || 'training',
    calibration_stage: input.calibration_stage || null,
    calibration_id: calibration ? calibration.id : null,
    baseline_session_id: input.baseline_session_id || null,
    method_version: analysis().METHOD_VERSION,
    calibration_version: calibration ? calibration.version : 'generic-1.0',
    capture:
      source !== 'demo' && input.capture && input.capture.label
        ? {
            label: String(input.capture.label).slice(0, 40),
            subject: String(input.capture.subject || 'S1').slice(0, 40),
            frames: 0,
            file: null,
          }
        : null,
    target_reps: targetReps,
    target_seconds: targetSeconds,
    summary: null,
    feedback: [],
    cycles: [],
    state_log: [],
    metrics: {},
    comparison: null,
  };
  data.sessions.unshift(record);
  runtimes[record.id] = {
    capture: record.capture ? [] : null,
    engine,
    pose: null,
    lastFrame: -1,
    lastTimestamp: -1,
    firstTimestamp: null,
    latencies: [],
    telemetry: [],
    frames: 0,
    busy: false,
    lastSave: 0,
  };
  persist();
  return clone(record);
}
// Collection mode: every frame's MediaPipe landmarks plus the user's label,
// written as JSON lines for tools/threshold-calibration/evaluate_captures.py.
function writeCapture(record, runtime) {
  const meta = Object.assign({}, record.capture, { frames: runtime.capture.length });
  try {
    const fs = wx.getFileSystemManager(),
      dir = wx.env.USER_DATA_PATH + '/fitmirror-captures';
    try {
      fs.mkdirSync(dir, true);
    } catch (e) {}
    const path = dir + '/' + record.id + '.jsonl',
      header = {
        type: 'capture',
        session_id: record.id,
        exercise: record.exercise,
        view: record.view,
        label: meta.label,
        subject: meta.subject,
        target_reps: record.target_reps,
        target_seconds: record.target_seconds,
        pose_engine: record.pose_engine,
        pose_source: record.pose_source,
        method_version: record.method_version,
        width: runtime.captureSize && runtime.captureSize[0],
        height: runtime.captureSize && runtime.captureSize[1],
        summary: { reps: record.summary.reps, hold_seconds: record.summary.hold_seconds },
      };
    fs.writeFileSync(
      path,
      JSON.stringify(header) +
        '\n' +
        runtime.capture.map((f) => JSON.stringify(f)).join('\n') +
        '\n',
      'utf8'
    );
    meta.file = path;
  } catch (e) {
    meta.error = e.message || String(e);
  }
  return meta;
}
async function processFrame(sessionId, input, trustedVideo = false) {
  const record = getSession(sessionId),
    runtime = runtimes[sessionId];
  if (!runtime || record.status !== 'active')
    throw failure('本轮训练已结束或已中断，请重新开始', 409);
  if (runtime.busy) throw failure('上一帧尚未完成，请等待后再试', 409);
  if (
    !Number.isFinite(input.timestamp) ||
    !Number.isFinite(input.frame_id) ||
    input.timestamp <= runtime.lastTimestamp ||
    input.frame_id <= runtime.lastFrame
  )
    throw failure('帧编号和时间戳必须递增', 422);
  if (!input.width || !input.height) throw failure('缺少帧尺寸', 422);
  if (
    runtime.frames >= 72000 ||
    (runtime.firstTimestamp !== null && input.timestamp - runtime.firstTimestamp > 1200000)
  ) {
    const error = failure(
      '本轮已达到 20 分钟或 72000 帧上限，请结束并保存已有训练，再开始新一轮。',
      409
    );
    error.code = 'session_limit';
    throw error;
  }
  runtime.busy = true;
  const captureGeneration = runtime.captureGeneration || 0;
  const began = Date.now();
  try {
    let landmarks;
    if (record.synthetic) {
      if (!Array.isArray(input.landmarks)) throw failure('模拟场景必须明确提供骨架', 422);
      landmarks = input.landmarks;
    } else if (
      trustedVideo &&
      record.source === 'video' &&
      input.pose_source === record.pose_source &&
      input.synthetic !== true &&
      Array.isArray(input.landmarks)
    ) {
      landmarks = input.landmarks;
    } else {
      if (input.landmarks)
        throw failure('真实训练必须来自本机摄像头或视频图像，不能使用模拟骨架', 422);
      if (!input.data) throw failure('缺少本机 RGBA 帧数据', 422);
      if (!runtime.pose)
        runtime.pose = require('./pose-engines')
          .get(record.pose_engine || 'visionkit')
          .createEstimator();
      landmarks = await runtime.pose.estimate({
        data: input.data,
        width: input.width,
        height: input.height,
        timestamp: input.timestamp,
      });
      if (!Array.isArray(landmarks)) throw failure('本机姿态模块未返回有效关键点', 422);
    }
    if (runtime.interrupted) throw failure('本轮采集已停止，已有记录保留', 409);
    if (captureGeneration !== (runtime.captureGeneration || 0))
      throw failure('采集机位已切换或暂停，请重新确认起始姿态', 409);
    const frame = {
      frame_id: input.frame_id,
      timestamp: input.timestamp,
      width: input.width,
      height: input.height,
      landmarks,
      synthetic: record.synthetic,
    };
    if (runtime.capture && !runtime.captureSize) runtime.captureSize = [input.width, input.height];
    const result = runtime.engine.processFrame(frame);
    if (runtime.capture && runtime.capture.length < 36000)
      runtime.capture.push([
        input.timestamp,
        landmarks.map((p) => [
          Math.round(p.x * 1e4) / 1e4,
          Math.round(p.y * 1e4) / 1e4,
          Math.round((p.visibility == null ? 0 : p.visibility) * 100) / 100,
        ]),
      ]);
    const elapsed = Date.now() - began;
    runtime.latencies.push(elapsed);
    runtime.frames++;
    runtime.lastFrame = input.frame_id;
    runtime.lastTimestamp = input.timestamp;
    if (runtime.firstTimestamp === null) runtime.firstTimestamp = input.timestamp;
    record.updated_at = Date.now();
    record.summary = {
      reps: result.reps || 0,
      partial_reps: result.partial_reps || 0,
      hold_seconds: result.hold_seconds || 0,
      frames: runtime.frames,
      target_reps: record.target_reps,
      target_seconds: record.target_seconds,
      partial: true,
    };
    if (Date.now() - runtime.lastSave > 2000) {
      persist();
      runtime.lastSave = Date.now();
    }
    return Object.assign({}, result, {
      session_id: sessionId,
      frame_id: input.frame_id,
      timestamp: input.timestamp,
      exercise: record.exercise,
      view: record.view,
      landmarks,
      processing_ms: elapsed,
      pose_timing:
        runtime.pose && runtime.pose.lastTiming ? Object.assign({}, runtime.pose.lastTiming) : null,
      synthetic: record.synthetic,
      method_version: record.method_version,
      calibration_version: record.calibration_version,
      analysis_location: 'device',
    });
  } finally {
    runtime.busy = false;
  }
}
function closeRuntime(sessionId) {
  const runtime = runtimes[sessionId];
  if (runtime && runtime.pose) {
    try {
      runtime.pose.close();
    } catch (e) {}
  }
  delete runtimes[sessionId];
}
function average(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}
function comparison(record) {
  if (!record.baseline_session_id) return null;
  const baseline = read().sessions.find((s) => s.id === record.baseline_session_id);
  const result = analysis().compareReports(baseline, record);
  if (baseline && baseline.pose_source !== record.pose_source) {
    result.comparable = false;
    result.reason = '姿态感知版本不同，不能直接比较';
    result.metrics = [];
  }
  return result;
}
function finishSession(sessionId) {
  const record = getSession(sessionId),
    runtime = runtimes[sessionId];
  if (record.status === 'finished') {
    persist();
    return clone(record);
  }
  if (!runtime) throw failure('会话已中断，已有记录仍保留，请开始新一轮', 409);
  if (runtime.busy) throw failure('本机仍在处理上一帧，请稍后结束', 409);
  const result = runtime.engine.finish();
  Object.assign(record, result);
  record.calibration_data =
    result.calibration_data ||
    (runtime.engine.calibrationData ? runtime.engine.calibrationData() : null);
  record.status = 'finished';
  record.updated_at = Date.now();
  record.analysis_location = 'device';
  record.synthetic = record.source === 'demo';
  if (record.calibration_data) record.calibration_data.synthetic = record.synthetic;
  const latencies = runtime.latencies.slice().sort((a, b) => a - b),
    display = runtime.telemetry.map((t) => t.capture_to_display_ms).sort((a, b) => a - b);
  Object.assign(record.summary, {
    target_reps: record.target_reps,
    target_seconds: record.target_seconds,
    average_latency_ms: average(latencies),
    p95_latency_ms: latencies.length ? latencies[Math.ceil(latencies.length * 0.95) - 1] : null,
    average_display_latency_ms: average(display),
    p95_display_latency_ms: display.length ? display[Math.ceil(display.length * 0.95) - 1] : null,
    display_samples: display.length,
    latency_scope: 'device_pose_and_analysis',
    synthetic: record.synthetic,
  });
  record.comparison = comparison(record);
  if (record.capture && runtime.capture && runtime.capture.length)
    record.capture = writeCapture(record, runtime);
  read()
    .sessions.slice(REPLAY_SESSIONS)
    .forEach((item) =>
      (item.cycles || []).forEach((c) => {
        delete c.replay;
      })
    );
  closeRuntime(sessionId);
  persist();
  return clone(record);
}
// Resolve a path only inside our local capture folder. Never trust paths in restored records.
function clearCaptures(sessionId) {
  if (!wx.env || !wx.env.USER_DATA_PATH || !wx.getFileSystemManager) return;
  const dir = wx.env.USER_DATA_PATH + '/fitmirror-captures';
  const fs = wx.getFileSystemManager();
  const missing = (e) =>
    /ENOENT|no such file|not found|not exist|不存在/i.test(String(e.errMsg || e.message || e));
  let files;
  try {
    if (sessionId) files = [sessionId + '.jsonl'];
    else if (fs.readdirSync) files = fs.readdirSync(dir);
    else
      files = read()
        .sessions.filter((r) => r.capture && r.capture.file)
        .map((r) => r.id + '.jsonl');
    for (const name of files) {
      if (!/^session-[a-z0-9]+-[a-z0-9]+\.jsonl$/.test(name)) continue;
      try {
        fs.unlinkSync(dir + '/' + name);
      } catch (e) {
        if (!missing(e)) throw e;
      }
    }
  } catch (e) {
    if (!missing(e)) throw failure('采集文件未能清理，请检查存储权限并重试。', 500);
  }
}
function removeSession(sessionId) {
  const session = getSession(sessionId);
  if (session.capture && session.capture.file) clearCaptures(sessionId);
  closeRuntime(sessionId);
  read().sessions = read().sessions.filter((s) => s.id !== sessionId);
  persist();
  return { deleted: true };
}
function dashboard() {
  const records = read().sessions.filter(
    (s) => s.status === 'finished' && !s.synthetic && s.purpose !== 'calibration'
  );
  const dateKey = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
  const weekly = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date();
    d.setDate(d.getDate() - offset);
    const items = records.filter((s) => dateKey(new Date(s.created_at)) === dateKey(d));
    weekly.push({
      date: dateKey(d),
      sessions: items.length,
      reps: items.reduce((n, s) => n + (s.summary.reps || 0), 0),
      hold_seconds: items.reduce((n, s) => n + (s.summary.hold_seconds || 0), 0),
    });
  }
  return {
    total_sessions: records.length,
    total_reps: records.reduce((n, s) => n + (s.summary.reps || 0), 0),
    total_hold_seconds: records.reduce((n, s) => n + (s.summary.hold_seconds || 0), 0),
    recent_sessions: clone(
      read()
        .sessions.filter((s) => s.purpose !== 'calibration')
        .slice(0, 5)
    ),
    weekly,
  };
}
function createCalibration(input) {
  const sessions = input.session_ids.map(getSession);
  const result = analysis().calibrate(input.exercise, input.view, sessions);
  const calibration = Object.assign({}, result, {
    id: id('calibration'),
    created_at: Date.now(),
    updated_at: Date.now(),
    exercise: input.exercise,
    view: input.view,
    session_ids: input.session_ids,
  });
  if (sessions.some((s) => s.synthetic)) {
    calibration.status = 'fallback';
    calibration.parameters = {};
    calibration.reason = '模拟片段不能用于个人校准，请在本机采集真实相机或视频片段。';
  }
  if (!calibration.version) calibration.version = 'local-' + calibration.id;
  read().calibrations.unshift(calibration);
  persist();
  return clone(calibration);
}
function portableRecord(s) {
  return s.capture ? Object.assign({}, s, { capture: null }) : s;
}
function snapshot() {
  const data = read();
  return {
    schema_version: 1,
    updated_at: data.updated_at,
    profile: {
      id: data.profile.id,
      nickname: data.profile.nickname,
      created_at: data.profile.created_at,
    },
    settings: clone(data.settings),
    sessions: clone(data.sessions.filter((s) => s.status !== 'active').map(portableRecord)),
    calibrations: clone(data.calibrations),
  };
}
function validateSnapshot(value) {
  if (
    !value ||
    value.schema_version !== 1 ||
    !Array.isArray(value.sessions) ||
    !Array.isArray(value.calibrations)
  )
    throw failure('备份格式不受支持', 422);
  if (value.sessions.length > 500 || value.calibrations.length > 100)
    throw failure('备份超过支持的记录数量', 422);
  const clean = clone(value);
  const settings = clean.settings || {};
  ['mirror', 'voice_enabled'].forEach((key) => {
    if (settings[key] !== undefined && typeof settings[key] !== 'boolean')
      throw failure('备份偏好类型无效：' + key, 422);
  });
  [
    ['reminder_seconds', 5, 300],
    ['target_reps', 1, 100],
    ['target_seconds', 5, 1200],
  ].forEach(([key, min, max]) => {
    if (
      settings[key] !== undefined &&
      (!Number.isInteger(settings[key]) || settings[key] < min || settings[key] > max)
    )
      throw failure('备份偏好超出允许范围：' + key, 422);
  });
  if (
    settings.active_calibration_id !== undefined &&
    settings.active_calibration_id !== null &&
    typeof settings.active_calibration_id !== 'string'
  )
    throw failure('备份校准版本引用无效', 422);
  ['sessions', 'calibrations'].forEach((kind) => {
    if (new Set(clean[kind].map((item) => item.id)).size !== clean[kind].length)
      throw failure('备份包含重复记录 ID', 422);
  });
  clean.sessions.forEach((s) => {
    if (s.capture) s.capture = null;
    if (!s.id || typeof s.id !== 'string' || !['squat', 'pushup', 'plank'].includes(s.exercise))
      throw failure('备份包含无效训练记录', 422);
  });
  clean.calibrations.forEach((c) => {
    if (!c.id || typeof c.id !== 'string') throw failure('备份包含无效校准记录', 422);
  });
  const forbidden = new Set([
    'token',
    'recovery_key',
    'cloud_key',
    'authorization',
    'api_token',
    'image_base64',
    'video_base64',
    'image_data',
    'raw_video',
    'raw_frames',
    'video_path',
    'file_path',
    'filepath',
    '__proto__',
    'constructor',
    'prototype',
  ]);
  function validate(node, depth = 0) {
    if (depth > 20) throw failure('备份嵌套过深', 422);
    if (node && typeof node === 'object') {
      Object.keys(node).forEach((key) => {
        if (forbidden.has(key.toLowerCase()))
          throw failure('备份包含原始影像或凭证，不能恢复', 422);
        validate(node[key], depth + 1);
      });
    }
  }
  validate(clean);
  return clean;
}
function same(a, b) {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  if (Array.isArray(a))
    return a.length === b.length && a.every((item, index) => same(item, b[index]));
  const left = Object.keys(a).sort(),
    right = Object.keys(b).sort();
  return (
    left.length === right.length &&
    left.every((key, index) => key === right[index] && same(a[key], b[key]))
  );
}
function previewRestore(value) {
  const incoming = validateSnapshot(value),
    data = read();
  const stats = {
    new_sessions: 0,
    session_conflicts: 0,
    new_calibrations: 0,
    calibration_conflicts: 0,
  };
  ['sessions', 'calibrations'].forEach((kind) =>
    incoming[kind].forEach((item) => {
      const existing = data[kind].find((s) => s.id === item.id);
      if (!existing) stats[kind === 'sessions' ? 'new_sessions' : 'new_calibrations']++;
      else if (!same(clone(portableRecord(existing)), item))
        stats[kind === 'sessions' ? 'session_conflicts' : 'calibration_conflicts']++;
    })
  );
  return stats;
}
function restore(value, strategy = 'keep_local') {
  if (!['keep_local', 'use_cloud', 'keep_both'].includes(strategy))
    throw failure('请选择有效的冲突处理方式', 422);
  if (Object.keys(runtimes).length) throw failure('请结束当前训练后再恢复备份', 409);
  const incoming = validateSnapshot(value),
    data = read(),
    wasEmpty = data.sessions.length === 0 && data.calibrations.length === 0,
    summary = previewRestore(incoming);
  const maps = { sessions: {}, calibrations: {} },
    imported = { sessions: [], calibrations: [] };
  ['calibrations', 'sessions'].forEach((kind) =>
    incoming[kind].forEach((item) => {
      const originalId = item.id,
        existing = data[kind].find((record) => record.id === originalId);
      maps[kind][originalId] = originalId;
      if (!existing) {
        data[kind].push(item);
        imported[kind].push(item);
      } else if (!same(clone(portableRecord(existing)), item) && strategy === 'use_cloud') {
        data[kind][data[kind].indexOf(existing)] = item;
        imported[kind].push(item);
      } else if (!same(clone(portableRecord(existing)), item) && strategy === 'keep_both') {
        item.id = id(kind === 'sessions' ? 'restored-session' : 'restored-calibration');
        item.restored_from_id = originalId;
        maps[kind][originalId] = item.id;
        data[kind].push(item);
        imported[kind].push(item);
      }
    })
  );
  imported.sessions.forEach((item) => {
    if (maps.sessions[item.baseline_session_id])
      item.baseline_session_id = maps.sessions[item.baseline_session_id];
    if (maps.calibrations[item.calibration_id])
      item.calibration_id = maps.calibrations[item.calibration_id];
    if (item.comparison && maps.sessions[item.comparison.baseline_session_id])
      item.comparison.baseline_session_id = maps.sessions[item.comparison.baseline_session_id];
  });
  imported.calibrations.forEach((item) => {
    if (Array.isArray(item.session_ids))
      item.session_ids = item.session_ids.map((ref) => maps.sessions[ref] || ref);
  });
  data.sessions.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  if (wasEmpty && incoming.profile) {
    if (typeof incoming.profile.id === 'string') data.profile.id = incoming.profile.id;
    if (incoming.profile.nickname)
      data.profile.nickname = String(incoming.profile.nickname).slice(0, 40);
  }
  if (strategy === 'use_cloud' && incoming.profile && incoming.profile.nickname)
    data.profile.nickname = String(incoming.profile.nickname).slice(0, 40);
  if (strategy === 'use_cloud' || wasEmpty) {
    const settings = incoming.settings || {};
    ['mirror', 'voice_enabled', 'reminder_seconds', 'target_reps', 'target_seconds'].forEach(
      (key) => {
        if (settings[key] !== undefined) data.settings[key] = settings[key];
      }
    );
    if (settings.active_calibration_id === null) data.settings.active_calibration_id = null;
    else {
      const selected =
        maps.calibrations[settings.active_calibration_id] || settings.active_calibration_id;
      if (
        selected &&
        data.calibrations.some((item) => item.id === selected && item.status === 'valid')
      )
        data.settings.active_calibration_id = selected;
    }
  }
  persist();
  return Object.assign(summary, {
    strategy,
    session_count: data.sessions.length,
    calibration_count: data.calibrations.length,
  });
}
async function route(path, method = 'GET', body) {
  const parts = path.split('?'),
    url = parts[0],
    query = {};
  (parts[1] || '').split('&').forEach((pair) => {
    const [k, v] = pair.split('=');
    if (k) query[k] = decodeURIComponent(v || '');
  });
  const data = read();
  if (url === '/api/health') return health();
  if (url === '/api/profile') {
    if (method === 'PATCH') {
      if (body.nickname !== undefined) {
        const nickname = String(body.nickname).trim();
        if (!nickname) throw failure('昵称不能为空', 422);
        data.profile.nickname = nickname.slice(0, 40);
      }
      if (body.consent !== undefined) data.profile.consent = !!body.consent;
      data.profile.retain_video = false;
      persist();
    }
    return clone(data.profile);
  }
  if (url === '/api/settings') {
    if (method === 'PATCH') {
      if (
        body.pose_engine !== undefined &&
        require('./pose-engines').normalize(body.pose_engine) !== body.pose_engine
      )
        throw failure('未知的识别模型', 422);
      [
        'pose_engine',
        'mirror',
        'voice_enabled',
        'reminder_seconds',
        'target_reps',
        'target_seconds',
        'active_calibration_id',
      ].forEach((key) => {
        if (body[key] !== undefined || body[key] === null) data.settings[key] = body[key];
      });
      persist();
    }
    return clone(data.settings);
  }
  if (url === '/api/dashboard') return dashboard();
  if (url === '/api/sessions') {
    if (method === 'POST') return createSession(body || {});
    return {
      items: clone(
        data.sessions
          .filter((s) => !query.exercise || s.exercise === query.exercise)
          .slice(0, Number(query.limit) || 200)
      ),
    };
  }
  if (url.startsWith('/api/sessions/')) {
    const [, , , sessionId, action] = url.split('/');
    if (!action)
      return method === 'DELETE' ? removeSession(sessionId) : clone(getSession(sessionId));
    if (action === 'frames') return processFrame(sessionId, body);
    if (action === 'finish') return finishSession(sessionId);
    if (action === 'export') return clone(getSession(sessionId));
    if (action === 'telemetry') {
      const runtime = runtimes[sessionId];
      if (runtime && !runtime.telemetry.some((t) => t.frame_id === body.frame_id))
        runtime.telemetry.push(clone(body));
      return { recorded: !!runtime };
    }
    if (action === 'demo') {
      const record = getSession(sessionId);
      if (!record.synthetic) throw failure('真实训练不能转换成模拟场景', 422);
      const frames = analysis().generateDemo(
        record.exercise,
        record.view,
        body.scenario || 'standard',
        body.speed || 1
      );
      for (const frame of frames) await processFrame(sessionId, frame);
      return finishSession(sessionId);
    }
  }
  if (url.startsWith('/api/demo/'))
    return {
      frames: analysis().generateDemo(
        url.split('/').pop(),
        query.view || 'side',
        query.scenario || 'standard',
        Number(query.speed) || 1
      ),
      synthetic: true,
    };
  if (url === '/api/knowledge')
    return {
      items: clone(
        analysis().KNOWLEDGE.filter(
          (item) =>
            (!query.exercise || item.exercise === query.exercise) &&
            (!query.view || item.view === query.view)
        )
      ),
    };
  if (url === '/api/calibrations') {
    if (method === 'POST') return createCalibration(body);
    return {
      items: clone(
        data.calibrations.filter(
          (c) =>
            (!query.exercise || c.exercise === query.exercise) &&
            (!query.view || c.view === query.view)
        )
      ),
    };
  }
  if (url.startsWith('/api/calibrations/')) {
    const cId = url.split('/')[3],
      calibration = data.calibrations.find((c) => c.id === cId);
    if (!calibration) throw failure('本机没有该校准版本', 404);
    if (url.endsWith('/activate')) {
      if (calibration.status !== 'valid') throw failure('校准证据未通过，请使用通用参数', 422);
      data.settings.active_calibration_id = cId;
      persist();
      return clone(calibration);
    }
    if (method === 'DELETE') {
      data.calibrations = data.calibrations.filter((c) => c.id !== cId);
      if (data.settings.active_calibration_id === cId) data.settings.active_calibration_id = null;
      persist();
      return { deleted: true };
    }
  }
  if (url === '/api/data' && method === 'DELETE') {
    clearCaptures();
    Object.keys(runtimes).forEach(closeRuntime);
    memory = defaults();
    persist();
    return { deleted: true };
  }
  throw failure('本机不支持该操作：' + url, 404);
}
function interrupt(sessionId, reason) {
  const record = getSession(sessionId);
  if (record.status !== 'active') return clone(record);
  const runtime = runtimes[sessionId];
  if (runtime) runtime.interrupted = true;
  record.status = 'interrupted';
  record.observed_summary = record.summary;
  record.summary = null;
  record.interruption_reason = reason || '已离开训练页，本轮未正常结束';
  record.updated_at = Date.now();
  closeRuntime(sessionId);
  persist();
  return clone(record);
}
function suspend(sessionId) {
  const runtime = runtimes[sessionId];
  if (!runtime) return;
  runtime.captureGeneration = (runtime.captureGeneration || 0) + 1;
  runtime.engine.resetTracking('capture_restarted');
  if (runtime.pose) {
    try {
      runtime.pose.close();
    } catch (error) {}
    runtime.pose = null;
  }
}
function processVideoFrame(sessionId, frame) {
  return processFrame(sessionId, frame, true);
}
function poseEngineFor(sessionId) {
  return require('./pose-engines').get(getSession(sessionId).pose_engine || 'visionkit');
}
function attachVideoMetadata(sessionId, metadata) {
  getSession(sessionId).video_metadata = metadata;
  persist();
}
module.exports = {
  route,
  interrupt,
  suspend,
  processVideoFrame,
  poseEngineFor,
  attachVideoMetadata,
  initialize,
  snapshot,
  previewRestore,
  restore,
  publicInfo,
  persist,
  id,
};
