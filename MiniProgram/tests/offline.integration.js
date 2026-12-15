/* Real page logic + real local engine. Any accidental HTTP/upload fails immediately. */
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const memory = new Map();
let definition,
  appDefinition,
  nav = '',
  networkCalls = 0,
  confirm = true;
const app = { globalData: { calibrationDraft: {} } };
const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
global.wx = {
  getStorageSync: (key) => copy(memory.get(key)),
  setStorageSync: (key, value) => memory.set(key, copy(value)),
  removeStorageSync: (key) => memory.delete(key),
  request: () => {
    networkCalls++;
    throw Error('HTTP forbidden in local mode');
  },
  uploadFile: () => {
    networkCalls++;
    throw Error('upload forbidden in local mode');
  },
  showModal: (options) => options.success({ confirm }),
  showToast: () => {},
  createCanvasContext: () => new Proxy({}, { get: () => () => {} }),
  navigateTo: (options) => (nav = options.url),
  redirectTo: (options) => (nav = options.url),
  navigateBack: () => (nav = 'back'),
  switchTab: (options) => (nav = options.url),
  setClipboardData: (options) => memory.set('clipboard', options.data),
  stopPullDownRefresh: () => {},
  env: { USER_DATA_PATH: '/tmp' },
  getFileSystemManager: () => ({ writeFileSync: fs.writeFileSync }),
  getDeviceInfo: () => ({ platform: 'devtools' }),
  getAppBaseInfo: () => ({ SDKVersion: '3.17.4' }),
  authorize: (o) => o.success(),
};
global.App = (x) => (appDefinition = x);
global.Page = (x) => (definition = x);
global.getApp = () => app;
require('../app');
appDefinition.onLaunch();
const api = require('../utils/api'),
  local = require('../utils/local-store'),
  cloud = require('../utils/cloud');
function page(name) {
  const file = path.resolve(__dirname, '../pages/' + name + '/' + name + '.js');
  delete require.cache[file];
  require(file);
  const result = { ...definition, data: copy(definition.data) };
  result.setData = function (data, callback) {
    Object.assign(this.data, data);
    if (callback) callback();
  };
  return result;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > 30000) throw Error('timeout');
    await sleep(10);
  }
}
(async () => {
  let checks = 0;
  const check = (condition, message) => {
    assert.ok(condition, message);
    checks++;
  };
  check(cloud.state().mode === 'local', 'default local');
  const home = page('index');
  await home.load();
  check(home.data.online, 'homepage local ready');
  check(!home.data.poseAvailable, 'simulator does not claim physical pose support');
  const all = [];
  for (const [exercise, view, scenario] of [
    ['squat', 'side', 'standard'],
    ['squat', 'front', 'errors'],
    ['squat', 'side', 'half'],
    ['squat', 'side', 'interruption'],
    ['pushup', 'side', 'standard'],
    ['plank', 'side', 'errors'],
  ]) {
    const session = await api.request('/api/sessions', 'POST', { exercise, view, source: 'demo' });
    const report = await api.request('/api/sessions/' + session.id + '/demo', 'POST', { scenario });
    all.push(report);
    check(
      report.status === 'finished' && report.synthetic && report.analysis_location === 'device',
      exercise + ' locally finished'
    );
  }
  check(all[0].summary.reps === 5, 'squat standard 5');
  check(all[2].summary.reps === 0 && all[2].summary.partial_reps === 2, 'half separate');
  check(all[4].summary.reps === 5, 'pushup 5');
  check(
    all[5].feedback.some((f) => f.kind === 'task'),
    'plank task'
  );
  const train = page('train');
  train.onLoad({ exercise: 'squat' });
  await sleep(10);
  train.setSource({ currentTarget: { dataset: { source: 'demo' } } });
  train.setScenario({ currentTarget: { dataset: { id: 'mixed' } } });
  await train.start();
  await waitFor(() => nav.startsWith('/pages/report/'));
  const mixed = await api.request('/api/sessions/' + train.data.sessionId);
  check(mixed.summary.reps === 5 && mixed.summary.partial_reps === 2, 'actual train page mixed5/2');
  train.onUnload();
  const reportPage = page('report');
  reportPage.id = all[5].id;
  await reportPage.load();
  check(
    reportPage.data.taskFeedback.length === 1 &&
      reportPage.data.feedback.every((f) => f.kind !== 'task'),
    'task independent posture'
  );
  reportPage.id = all[0].id;
  await reportPage.load();
  await reportPage.export();
  check(fs.existsSync(reportPage.data.exportPath), 'offline JSON export');
  await reportPage.copy();
  check(JSON.parse(memory.get('clipboard')).analysis_location === 'device', 'offline clipboard');
  reportPage.retest();
  check(nav.includes('baseline=' + all[0].id), 'retest route');
  const repeated = await api.request('/api/sessions', 'POST', {
    exercise: 'squat',
    view: 'side',
    source: 'demo',
    baseline_session_id: all[0].id,
  });
  const again = await api.request('/api/sessions/' + repeated.id + '/demo', 'POST', {
    scenario: 'standard',
  });
  check(again.comparison.comparable, 'local comparison');
  const history = page('history');
  await history.load();
  check(history.data.items.length >= 8, 'offline history');
  history.source({ detail: { value: '1' } });
  check(history.data.items.length === 0, 'synthetic excluded real filter');
  const knowledge = page('knowledge');
  await knowledge.load();
  check(knowledge.data.items.length > 0, 'bundled knowledge');
  knowledge.view({ currentTarget: { dataset: { id: 'front' } } });
  await sleep(5);
  check(
    knowledge.data.items.every((f) => f.view === 'front'),
    'view labels filtered'
  );
  const calibration = page('calibration');
  calibration.onLoad({ exercise: 'squat' });
  for (const [stage, scenario] of [
    ['standing', 'calibration_standing'],
    ['motion', 'calibration_cycles'],
    ['hold', 'calibration_hold'],
  ]) {
    const s = await api.request('/api/sessions', 'POST', {
      source: 'demo',
      exercise: 'squat',
      view: 'side',
      purpose: 'calibration',
      calibration_stage: stage,
    });
    app.globalData.calibrationDraft[stage] = await api.request(
      '/api/sessions/' + s.id + '/demo',
      'POST',
      { scenario }
    );
  }
  calibration.syncDraft();
  await calibration.submit();
  check(calibration.data.result.status === 'fallback', 'synthetic cannot calibrate');
  const profile = page('profile');
  await profile.load();
  profile.setData({ nickname: '离线训练者' });
  await profile.saveName();
  await profile.setting({
    currentTarget: { dataset: { key: 'mirror' } },
    detail: { value: false },
  });
  check((await api.request('/api/profile')).nickname === '离线训练者', 'local nickname');
  check(!(await api.request('/api/settings')).mirror, 'local preferences');
  const snapshot = local.snapshot();
  check(
    !JSON.stringify(snapshot).includes('recovery_key') && !snapshot.profile.consent,
    'backup excludes secrets and consent'
  );
  const count = snapshot.sessions.length;
  cloud.disconnect();
  check(local.snapshot().sessions.length === count, 'mode switch preserves data');
  const first = copy(snapshot.sessions[0]);
  const conflict = copy(snapshot);
  conflict.sessions[0].updated_at += 100;
  conflict.sessions[0].notes = 'cloud variant';
  const preview = local.previewRestore(conflict);
  check(preview.session_conflicts === 1, 'restore conflict preview');
  local.restore(conflict, 'keep_local');
  check(!local.snapshot().sessions.find((s) => s.id === first.id).notes, 'keep local conflict');
  local.restore(conflict, 'keep_both');
  check(local.snapshot().sessions.length === count + 1, 'preserve both conflict');
  const beforeDenied = (await api.request('/api/sessions')).items.length;
  await api.request('/api/profile', 'PATCH', { consent: false });
  confirm = false;
  const denied = page('train');
  denied.onLoad({ exercise: 'squat' });
  await denied.start();
  check(
    !denied.data.active && (await api.request('/api/sessions')).items.length === beforeDenied,
    'consent deny no capture'
  );
  confirm = true;
  await api.request('/api/profile', 'PATCH', { consent: true });
  const unsupported = page('train');
  unsupported.onLoad({ exercise: 'squat' });
  await unsupported.start();
  check(
    !unsupported.data.active && unsupported.data.error.includes('设备'),
    'unsupported hardware explicit'
  );
  const unfinished = await api.request('/api/sessions', 'POST', {
    source: 'demo',
    exercise: 'squat',
    view: 'side',
  });
  const frames = (await api.request('/api/demo/squat')).frames;
  await api.request('/api/sessions/' + unfinished.id + '/frames', 'POST', frames[0]);
  delete require.cache[require.resolve('../utils/local-store')];
  const fresh = require('../utils/local-store');
  fresh.initialize();
  const recovered = await fresh.route('/api/sessions/' + unfinished.id);
  check(
    recovered.status === 'interrupted' &&
      recovered.summary === null &&
      !!recovered.observed_summary,
    'restart interrupted persists honestly'
  );
  check((await fresh.route('/api/sessions')).items.length > count, 'full records survive restart');
  check((await fresh.route('/api/settings')).mirror === false, 'preferences survive restart');
  check(memory.get('fitmirror.local.data.v1').partitioned, 'fallback uses per-record keys');
  check(
    memory.get('fitmirror.local.data.v1').sessions.length === 0,
    'manifest does not contain whole history'
  );
  check(networkCalls === 0, 'zero HTTP calls throughout');
  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        checks,
        networkCalls,
        localSessions: local.snapshot().sessions.length,
        mixed: { reps: mixed.summary.reps, partial_reps: mixed.summary.partial_reps },
        restart: 'persisted',
        simulatorPose: 'explicitly unsupported',
      },
      null,
      2
    )
  );
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
