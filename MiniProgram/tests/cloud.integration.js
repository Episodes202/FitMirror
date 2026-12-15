/* Optional cloud integration against an isolated real FastAPI instance. No keys are logged. */
const assert = require('node:assert/strict');
const base = process.env.FITMIRROR_TEST_URL || 'http://127.0.0.1:8002';
const token = process.env.FITMIRROR_TEST_TOKEN || 'fitmirror-cloud-test-only';
const memory = new Map(),
  calls = [];
const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
let holdResponse = null,
  held = null,
  failNetwork = false;
global.wx = {
  getStorageSync: (key) => copy(memory.get(key)),
  setStorageSync: (key, value) => memory.set(key, copy(value)),
  removeStorageSync: (key) => memory.delete(key),
  request: async (options) => {
    calls.push({
      path: options.url,
      method: options.method,
      hasCloudKey: !!options.header['X-FitMirror-Cloud-Key'],
    });
    if (failNetwork) {
      options.fail({ errMsg: 'simulated disconnected' });
      return;
    }
    try {
      const response = await fetch(options.url, {
        method: options.method,
        headers: options.header,
        body: options.data === undefined ? undefined : JSON.stringify(options.data),
      });
      const result = { statusCode: response.status, data: await response.json() };
      if (holdResponse && options.url.endsWith(holdResponse)) {
        held = () => options.success(result);
        return;
      }
      options.success(result);
    } catch (error) {
      options.fail({ errMsg: error.message });
    }
  },
};
const local = require('../utils/local-store'),
  api = require('../utils/api'),
  cloud = require('../utils/cloud');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function direct(path, method, key, body) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      'X-FitMirror-Cloud-Key': key,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}
(async () => {
  let checks = 0;
  const check = (value, label) => {
    assert.ok(value, label);
    checks++;
  };
  local.initialize();
  check(calls.length === 0 && !cloud.state().enabled, 'default no network');
  const session = await api.request('/api/sessions', 'POST', {
    source: 'demo',
    exercise: 'squat',
    view: 'side',
  });
  const report = await api.request('/api/sessions/' + session.id + '/demo', 'POST', {
    scenario: 'mixed',
  });
  check(report.summary.reps === 5 && calls.length === 0, 'training has zero HTTP');
  await api.request('/api/settings', 'PATCH', { mirror: false, target_reps: 7 });
  await api.request('/api/calibrations', 'POST', {
    exercise: 'squat',
    view: 'side',
    session_ids: [session.id],
  });
  await cloud.connect({ url: base, token });
  check(cloud.state().enabled, 'explicit cloud connect');
  const key = cloud.recoveryKey();
  check(key.length >= 40, 'private identity recovery key');
  const backed = await cloud.backup();
  check(backed.revision === 1, 'actual local report backup');
  const remote = await cloud.download();
  check(remote.snapshot.sessions[0].summary.reps === 5, 'actual download');
  const roundtrip = local.previewRestore(remote.snapshot);
  check(
    roundtrip.session_conflicts === 0 && roundtrip.calibration_conflicts === 0,
    'identical real HTTP roundtrip has no false conflicts'
  );
  check(
    remote.snapshot.settings.active_calibration_id === null,
    'explicit clear survives backup roundtrip'
  );
  check(
    !JSON.stringify(remote.snapshot).includes(key) &&
      !JSON.stringify(remote.snapshot).includes(token),
    'snapshot no credentials'
  );
  const other = copy(remote.snapshot);
  other.sessions[0].notes = 'remote-side edit';
  other.updated_at += 1;
  await direct('/api/cloud/backup', 'POST', key, {
    base_revision: 1,
    request_id: 'second-device-write',
    snapshot: other,
  });
  const preview = await cloud.download();
  check(
    cloud.state().revision === 1 && preview.revision === 2,
    'read remote does not advance write base'
  );
  await cloud.refreshIdentity();
  check(cloud.state().revision === 1, 'refresh identity does not advance base');
  await cloud.connect({ url: base, token });
  check(cloud.state().revision === 1, 'reconnect does not advance base');
  await cloud.connect({ url: base, token, recovery_key: key });
  check(cloud.state().revision === 1, 'same recovery key does not advance accepted base');
  let stalePreview = false;
  try {
    cloud.applyRestore(preview.snapshot, 'keep_both', preview.revision);
  } catch (error) {
    stalePreview = error.code === 'stale_operation';
  }
  check(stalePreview, 'old restore preview rejected after reconnect');
  let conflict = false;
  try {
    await cloud.backup();
  } catch (error) {
    conflict = error.code === 'revision_conflict';
  }
  check(conflict, 'actual CAS conflict surfaced');
  check(local.snapshot().sessions.length === 1, 'cloud conflict preserves local');
  const reviewed = await cloud.download();
  cloud.applyRestore(reviewed.snapshot, 'keep_both', reviewed.revision);
  check(local.snapshot().sessions.length === 2, 'explicit conflict keep both');
  await cloud.backup();
  check(cloud.state().revision === 3, 'merged complete snapshot saved');
  await cloud.setLeaderboard(true, '离线功能验收');
  const board = await cloud.leaderboard('reps');
  const mine = board.items.find((row) => row.is_me);
  check(!!mine && mine.score === 0, 'synthetic excluded from opt-in leaderboard');
  check(
    !JSON.stringify(board).includes(key) && !JSON.stringify(board).includes(cloud.state().user_id),
    'public board has no private identity'
  );
  await cloud.setLeaderboard(false, '离线功能验收');
  check(!(await cloud.leaderboard('reps')).items.some((row) => row.is_me), 'explicit opt out');
  const interrupted = await api.request('/api/sessions', 'POST', {
    source: 'demo',
    exercise: 'squat',
    view: 'side',
  });
  const one = (await api.request('/api/demo/squat')).frames[0];
  await api.request('/api/sessions/' + interrupted.id + '/frames', 'POST', one);
  await api.interruptSession(interrupted.id);
  check(
    local.snapshot().sessions.find((s) => s.id === interrupted.id).summary === null,
    'interrupted summary never claims completion'
  );
  const before = local.snapshot().sessions.length;
  cloud.disconnect();
  check(
    local.snapshot().sessions.length === before && !cloud.state().enabled,
    'disconnect keeps records'
  );
  let disconnected = false;
  try {
    await cloud.backup();
  } catch (error) {
    disconnected = true;
  }
  check(disconnected, 'disconnected backup blocked');
  memory.delete('fitmirror.cloud.v1');
  await cloud.connect({ url: base, token, recovery_key: key });
  check(
    cloud.state().requires_restore && cloud.state().revision === 0,
    'new-device identity cannot overwrite existing backup'
  );
  let review = false;
  try {
    await cloud.backup();
  } catch (error) {
    review = error.code === 'revision_conflict';
  }
  check(review, 'restore or explicit overwrite required');
  const toRestore = await cloud.download();
  cloud.applyRestore(toRestore.snapshot, 'keep_local', toRestore.revision);
  check(!cloud.state().requires_restore, 'explicit restore advances accepted base');
  holdResponse = '/api/cloud/me';
  const inFlight = cloud.refreshIdentity().then(
    () => null,
    (error) => error
  );
  while (!held) await wait(10);
  cloud.disconnect();
  held();
  const stale = await inFlight;
  check(
    stale && stale.code === 'stale_operation' && !cloud.state().enabled,
    'late response cannot reconnect'
  );
  holdResponse = null;
  held = null;
  await cloud.connect({ url: base, token });
  failNetwork = true;
  let cloudFailure = false;
  try {
    await cloud.backup();
  } catch (error) {
    cloudFailure = true;
  }
  const offlineSession = await api.request('/api/sessions', 'POST', {
    source: 'demo',
    exercise: 'plank',
    view: 'side',
    target_seconds: 10,
  });
  const offlineReport = await api.request('/api/sessions/' + offlineSession.id + '/demo', 'POST', {
    scenario: 'standard',
  });
  check(
    cloudFailure && offlineReport.status === 'finished',
    'cloud outage does not block local analysis'
  );
  failNetwork = false;
  await cloud.backup({ overwrite: true });
  check(cloud.state().revision === 4, 'explicit overwrite fetches latest revision');
  const finalSnapshot = await cloud.download();
  check(
    finalSnapshot.snapshot.sessions.some(
      (s) => s.id === interrupted.id && s.status === 'interrupted' && s.summary === null
    ),
    'real backend accepts interrupted record'
  );
  const currentCount = local.snapshot().sessions.length;
  await cloud.clearCloud();
  check((await cloud.download()).snapshot === null, 'explicit clear cloud');
  check(local.snapshot().sessions.length === currentCount, 'cloud delete preserves local');
  await cloud.deleteIdentity();
  check(
    !cloud.state().has_identity && local.snapshot().sessions.length === currentCount,
    'cloud account deletion leaves local'
  );
  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        checks,
        transport: 'real HTTP',
        cloudRequests: calls.length,
        defaultLocalNetworkCalls: 0,
        recordsPreserved: currentCount,
        covered: [
          'identity and recovery',
          'backup restore',
          'CAS conflict',
          'no silent revision advance',
          'explicit overwrite',
          'new-device guard',
          'late response guard',
          'synthetic excluded ranking',
          'opt-in opt-out',
          'cloud outage local training',
          'separate cloud deletion',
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
