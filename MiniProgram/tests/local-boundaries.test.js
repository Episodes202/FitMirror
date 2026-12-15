/* Persistence/recovery/lifecycle boundaries with real local analysis, no HTTP. */
const assert = require('node:assert/strict');
const storePath = require.resolve('../utils/local-store'),
  apiPath = require.resolve('../utils/api');
const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
let checks = 0;
const check = (value, label) => {
  assert.ok(value, label);
  checks++;
};
let memory = new Map(),
  writeFailure = false,
  writes = 0,
  networkCalls = 0;
const wxBase = {
  getStorageSync: (key) => copy(memory.get(key)),
  setStorageSync: (key, value) => {
    if (writeFailure) throw Error('quota');
    writes++;
    memory.set(key, copy(value));
  },
  removeStorageSync: (key) => memory.delete(key),
  request: () => {
    networkCalls++;
    throw Error('HTTP forbidden');
  },
  uploadFile: () => {
    networkCalls++;
    throw Error('upload forbidden');
  },
  getDeviceInfo: () => ({ platform: 'devtools' }),
  getAppBaseInfo: () => ({ SDKVersion: '3.17.4' }),
};
function fresh(fs) {
  global.wx = {
    ...wxBase,
    ...(fs ? { env: { USER_DATA_PATH: 'http://usr' }, getFileSystemManager: () => fs } : {}),
  };
  delete require.cache[storePath];
  delete require.cache[apiPath];
  return require(storePath);
}
async function reject(p, test, label) {
  let error;
  try {
    await p;
  } catch (e) {
    error = e;
  }
  check(error && test(error), label);
}
(async () => {
  for (const missing of [
    'readFileSync:fail http://usr/fitmirror-local-v1.json not found',
    'ENOENT: no such file or directory',
  ]) {
    let saved = null;
    const fs = {
      readFileSync() {
        throw Error(missing);
      },
      writeFileSync(path, content) {
        saved = JSON.parse(content);
      },
      renameSync() {},
    };
    const local = fresh(fs);
    local.initialize();
    await local.route('/api/profile', 'PATCH', { nickname: '首次启动' });
    check(saved.profile.nickname === '首次启动', 'native missing file is a fresh install');
  }
  for (const malformed of ['{bad json', 'permission']) {
    let writesToBad = 0;
    const fs = {
      readFileSync() {
        if (malformed === 'permission') throw Error('EACCES: permission denied');
        return malformed;
      },
      writeFileSync() {
        writesToBad++;
      },
      renameSync() {},
    };
    const local = fresh(fs);
    let error;
    try {
      local.initialize();
    } catch (e) {
      error = e;
    }
    check(
      error && /保护历史/.test(error.message) && writesToBad === 0,
      'corrupt/unreadable existing file is never overwritten'
    );
  }
  memory = new Map();
  let local = fresh();
  local.initialize();
  const s = await local.route('/api/sessions', 'POST', {
    source: 'demo',
    exercise: 'squat',
    view: 'side',
  });
  const frames = (await local.route('/api/demo/squat')).frames;
  await local.route('/api/sessions/' + s.id + '/frames', 'POST', frames[0]);
  writeFailure = true;
  await reject(
    local.route('/api/sessions/' + s.id + '/finish', 'POST'),
    (e) => e.status === 507,
    'finish reports storage quota'
  );
  writeFailure = false;
  const retry = await local.route('/api/sessions/' + s.id + '/finish', 'POST');
  check(
    retry.status === 'finished' &&
      memory.get('fitmirror.local.data.v1.session.' + s.id).status === 'finished',
    'finished retry actually persists'
  );
  const span = await local.route('/api/sessions', 'POST', {
    source: 'demo',
    exercise: 'squat',
    view: 'side',
  });
  await local.route('/api/sessions/' + span.id + '/frames', 'POST', {
    ...frames[0],
    frame_id: 0,
    timestamp: 0,
  });
  await reject(
    local.route('/api/sessions/' + span.id + '/frames', 'POST', {
      ...frames[1],
      frame_id: 1,
      timestamp: 1200001,
    }),
    (e) => e.code === 'session_limit',
    '20 minute limit enforced before engine mutation'
  );
  const spanReport = await local.route('/api/sessions/' + span.id + '/finish', 'POST');
  check(
    spanReport.summary.duration_seconds <= 1200 && spanReport.summary.frames === 1,
    'limit preserves only accepted frames'
  );
  await local.route('/api/profile', 'PATCH', { consent: true });
  const posePath = require.resolve('../utils/local-pose');
  const originalPose = require(posePath);
  let resolvePose,
    closed = 0;
  require.cache[posePath].exports = {
    createEstimator: () => ({
      estimate: () => new Promise((r) => (resolvePose = r)),
      close: () => closed++,
    }),
    capability: () => ({ supported: true }),
  };
  const cam = await local.route('/api/sessions', 'POST', {
    source: 'camera',
    exercise: 'squat',
    view: 'side',
    pose_engine: 'visionkit',
  });
  const pending = local
    .route('/api/sessions/' + cam.id + '/frames', 'POST', {
      frame_id: 0,
      timestamp: 0,
      width: 320,
      height: 240,
      data: new ArrayBuffer(320 * 240 * 4),
    })
    .then(
      () => null,
      (e) => e
    );
  local.interrupt(cam.id, '页面退出');
  resolvePose(frames[0].landmarks);
  const late = await pending;
  const interrupted = await local.route('/api/sessions/' + cam.id);
  check(
    late &&
      late.status === 409 &&
      interrupted.status === 'interrupted' &&
      interrupted.summary === null &&
      closed === 1,
    'late native frame cannot revive an interrupted session'
  );
  local.restore(local.snapshot(), 'keep_local');
  check(true, 'interrupted runtime does not block restoration');
  require.cache[posePath].exports = originalPose;
  const seed = local.snapshot();
  seed.calibrations = [
    {
      id: 'cal-A',
      status: 'valid',
      version: 'A',
      exercise: 'squat',
      view: 'side',
      session_ids: [s.id],
      parameters: {},
    },
  ];
  seed.settings.active_calibration_id = 'cal-A';
  local.restore(seed, 'use_cloud');
  const incoming = copy(local.snapshot());
  incoming.sessions = [];
  incoming.calibrations[0].version = 'B';
  const newSession = {
    ...copy(retry),
    id: 'cloud-new',
    calibration_id: 'cal-A',
    baseline_session_id: s.id,
    comparison: { baseline_session_id: s.id },
  };
  incoming.sessions.push(newSession, { ...copy(retry), notes: 'cloud-baseline' });
  local.restore(incoming, 'keep_both');
  let after = local.snapshot();
  const imported = after.sessions.find((x) => x.id === 'cloud-new'),
    mappedCal = after.calibrations.find((x) => x.restored_from_id === 'cal-A'),
    mappedBaseline = after.sessions.find((x) => x.restored_from_id === s.id);
  check(
    imported.calibration_id === mappedCal.id && mappedCal.version === 'B',
    'new cloud record remaps conflicting calibration'
  );
  check(
    imported.baseline_session_id === mappedBaseline.id &&
      imported.comparison.baseline_session_id === mappedBaseline.id,
    'baseline and comparison map to imported variant'
  );
  check(
    mappedCal.session_ids[0] === mappedBaseline.id,
    'calibration evidence references remapped session'
  );
  const priorImported = copy(imported);
  const second = copy(incoming);
  second.sessions[0].notes = 'next-cloud-new';
  second.calibrations[0].version = 'C';
  local.restore(second, 'keep_both');
  after = local.snapshot();
  check(
    after.sessions.find((x) => x.id === priorImported.id).calibration_id ===
      priorImported.calibration_id,
    'subsequent restore leaves prior imported record links unchanged'
  );
  const reverseKeys = (value) =>
    Array.isArray(value)
      ? value.map(reverseKeys)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .reverse()
              .map((key) => [key, reverseKeys(value[key])])
          )
        : value;
  const reordered = local.previewRestore(reverseKeys(local.snapshot()));
  check(
    reordered.session_conflicts === 0 && reordered.calibration_conflicts === 0,
    'JSON key order never creates a record conflict'
  );
  const beforeInvalid = JSON.stringify(local.snapshot());
  for (const settings of [
    { mirror: 'false' },
    { target_reps: 0 },
    { target_seconds: 1201 },
    { reminder_seconds: 1 },
    { active_calibration_id: 4 },
  ]) {
    const bad = copy(seed);
    bad.settings = settings;
    await reject(
      Promise.resolve().then(() => local.restore(bad, 'use_cloud')),
      (e) => e.status === 422,
      'invalid backup setting rejected before mutation'
    );
  }
  check(JSON.stringify(local.snapshot()) === beforeInvalid, 'invalid preference restore is atomic');
  const clear = local.snapshot();
  clear.settings = {
    active_calibration_id: null,
    mirror: false,
    voice_enabled: true,
    target_reps: 7,
    target_seconds: 45,
    reminder_seconds: 15,
  };
  clear.profile.consent = false;
  local.restore(clear, 'use_cloud');
  const prefs = await local.route('/api/settings');
  check(
    prefs.active_calibration_id === null && !prefs.mirror && prefs.target_reps === 7,
    'whitelisted preferences and explicit clear restored'
  );
  check(
    (await local.route('/api/profile')).consent === true,
    'restoring does not change local consent'
  );
  const manifest = memory.get('fitmirror.local.data.v1'),
    missingId = manifest.session_ids[0];
  memory.delete('fitmirror.local.data.v1.session.' + missingId);
  local = fresh();
  let broken;
  try {
    local.initialize();
  } catch (e) {
    broken = e;
  }
  check(
    broken && /索引与内容/.test(broken.message),
    'missing partition does not silently discard history'
  );
  check(networkCalls === 0, 'all lifecycle and persistence paths offline');
  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        checks,
        networkCalls,
        covered: [
          'WeChat real missing-file message',
          'corrupt file protection',
          'quota retry',
          '20-minute boundary',
          'late native frame after unload',
          'restore reference remapping',
          'typed settings restore',
          'missing record protection',
        ],
      },
      null,
      2
    )
  );
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
