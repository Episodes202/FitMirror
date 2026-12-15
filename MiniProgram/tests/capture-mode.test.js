'use strict';
// Collection mode writes every frame's landmarks with the user's label.
const assert = require('node:assert/strict');
const test = require('node:test');
const posePath = require.resolve('../utils/local-pose');
const storePath = require.resolve('../utils/local-store');
const L = require('../utils/local-analysis');

test('collection mode saves labelled per-frame landmarks to a JSON-lines file', async () => {
  const memory = new Map(),
    files = {};
  global.wx = {
    env: { USER_DATA_PATH: '/user' },
    getStorageSync: (key) => memory.get(key),
    setStorageSync: (key, value) => memory.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: (key) => memory.delete(key),
    getFileSystemManager: () => ({
      mkdirSync() {},
      unlinkSync(path) {
        delete files[path];
      },
      readdirSync(dir) {
        return Object.keys(files)
          .filter((s) => s.startsWith(dir + '/'))
          .map((s) => s.split('/').pop());
      },
      writeFileSync(path, data) {
        files[path] = data;
      },
    }),
    request: () => {
      throw new Error('offline');
    },
    uploadFile: () => {
      throw new Error('offline');
    },
  };
  const frames = L.generateDemo('squat', 'side', 'standard');
  let index = 0;
  const original = require(posePath);
  require.cache[posePath].exports = {
    capability: () => ({ supported: true }),
    createEstimator: () => ({ estimate: async () => frames[index].landmarks, close() {} }),
  };
  try {
    delete require.cache[storePath];
    const store = require(storePath);
    await store.route('/api/profile', 'PATCH', { consent: true });
    const s = await store.route('/api/sessions', 'POST', {
      source: 'camera',
      exercise: 'squat',
      view: 'side',
      pose_engine: 'visionkit',
      target_reps: 5,
      capture: { label: 'standard', subject: 'S7' },
    });
    for (index = 0; index < frames.length; index++) {
      await store.route('/api/sessions/' + s.id + '/frames', 'POST', {
        frame_id: index + 1,
        timestamp: frames[index].timestamp + 1,
        width: 720,
        height: 900,
        data: new ArrayBuffer(720 * 900 * 4),
      });
    }
    const report = await store.route('/api/sessions/' + s.id + '/finish', 'POST');
    assert.equal(report.capture.label, 'standard');
    assert.equal(report.capture.frames, frames.length);
    const lines = files[report.capture.file].trim().split('\n').map(JSON.parse);
    assert.deepEqual(
      [
        lines[0].type,
        lines[0].exercise,
        lines[0].label,
        lines[0].subject,
        lines[0].width,
        lines[0].height,
        lines[0].target_reps,
      ],
      ['capture', 'squat', 'standard', 'S7', 720, 900, 5]
    );
    assert.equal(lines.length, frames.length + 1);
    assert.equal(lines[1][1].length, 33);
    assert.equal(lines[1][1][25].length, 3);
    const portable = store.snapshot();
    assert.equal(portable.sessions[0].capture, null);
    assert.equal(store.previewRestore(portable).session_conflicts, 0);
    const orphan = '/user/fitmirror-captures/session-dummy-orphan.jsonl';
    files[orphan] = 'synthetic';
    await store.route('/api/sessions/' + s.id, 'DELETE');
    assert.equal(files[report.capture.file], undefined);
    assert.equal(files[orphan], 'synthetic');
    await store.route('/api/data', 'DELETE');
    assert.equal(files[orphan], undefined);
    // Demo sessions never capture.
    const demo = await store.route('/api/sessions', 'POST', {
      source: 'demo',
      exercise: 'squat',
      view: 'side',
      capture: { label: 'standard' },
    });
    assert.equal(demo.capture, null);
  } finally {
    require.cache[posePath].exports = original;
  }
});
