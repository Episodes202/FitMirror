'use strict';
// Device pipeline regression tests. Native detections are controlled test data,
// not evidence of VisionKit accuracy on a person or a physical camera.
const assert = require('node:assert/strict');
const test = require('node:test');
const posePath = require.resolve('../utils/local-pose');
const nativePose = require(posePath);
const storePath = require.resolve('../utils/local-store');

function landmarks(angle) {
  const points = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.98 }));
  const bend = ((180 - angle) * Math.PI) / 180;
  const hip = [180 - 90 * Math.sin(bend), 350 - 90 * Math.cos(bend)];
  for (const side of [0, 1]) {
    const set = (i, x, y) => {
      points[i + side] = { x: (x + side * 6) / 320, y: y / 480, z: 0, visibility: 0.98 };
    };
    set(11, hip[0] - 5, hip[1] - 105);
    set(23, ...hip);
    set(25, 180, 350);
    set(27, 180, 440);
  }
  return points;
}

async function setup(stepMs = 100) {
  const memory = new Map();
  let detected = landmarks(175),
    pending = null,
    closes = 0,
    estimates = 0;
  global.wx = {
    getStorageSync: (key) => memory.get(key),
    setStorageSync: (key, value) => memory.set(key, JSON.parse(JSON.stringify(value))),
    removeStorageSync: (key) => memory.delete(key),
    request: () => {
      throw new Error('Camera training must stay offline');
    },
    uploadFile: () => {
      throw new Error('Camera frames must stay offline');
    },
  };
  require.cache[posePath].exports = {
    capability: () => ({ supported: true }),
    createEstimator: () => ({
      estimate: async () => {
        estimates++;
        return pending ? pending.promise : detected;
      },
      close: () => {
        closes++;
      }, // Deliberately allows a late native completion.
    }),
  };
  delete require.cache[storePath];
  const store = require(storePath);
  await store.route('/api/profile', 'PATCH', { consent: true });
  const session = await store.route('/api/sessions', 'POST', {
    source: 'camera',
    exercise: 'squat',
    view: 'side',
    pose_engine: 'visionkit',
  });
  let index = 0;
  const frame = () => ({
    frame_id: ++index,
    timestamp: index * stepMs,
    width: 160,
    height: 240,
    data: new ArrayBuffer(160 * 240 * 4),
  });
  const feed = async (angle) => {
    detected = landmarks(angle);
    return store.route('/api/sessions/' + session.id + '/frames', 'POST', frame());
  };
  const hold = async (angle, n = 5) => {
    let result;
    for (let i = 0; i < n; i++) result = await feed(angle);
    return result;
  };
  const cycle = async () => {
    await hold(175);
    for (let angle = 165; angle >= 85; angle -= 10) await feed(angle);
    await hold(85);
    for (let angle = 95; angle <= 175; angle += 10) await feed(angle);
    return hold(175);
  };
  return {
    store,
    session,
    feed,
    hold,
    cycle,
    get closes() {
      return closes;
    },
    get estimates() {
      return estimates;
    },
    defer() {
      let resolve;
      const promise = new Promise((done) => {
        resolve = done;
      });
      pending = { promise, resolve };
      return pending;
    },
    release() {
      pending = null;
    },
  };
}

test.afterEach(() => {
  require.cache[posePath].exports = nativePose;
});

test('switching capture discards a late inference before it can change the count or saved frame total', async () => {
  const runtime = await setup(),
    pending = runtime.defer();
  const task = runtime.feed(175);
  const rejected = assert.rejects(task, /切换或暂停/);
  runtime.store.suspend(runtime.session.id);
  pending.resolve(landmarks(175));
  await rejected;
  assert.equal(runtime.closes, 1);
  assert.equal((await runtime.store.route('/api/sessions/' + runtime.session.id)).summary, null);
  runtime.release();
  const recovered = await runtime.hold(175);
  assert.equal(recovered.phase, 'ready');
  assert.equal(recovered.reps, 0);
  assert.equal(recovered.quality.valid, true);
});

test('short pause preserves completed reps but cannot join a pre-pause descent to a post-pause ascent', async () => {
  const runtime = await setup();
  assert.equal((await runtime.cycle()).reps, 1);
  for (let angle = 165; angle >= 85; angle -= 10) await runtime.feed(angle);
  assert.equal((await runtime.hold(85)).phase, 'bottom');
  runtime.store.suspend(runtime.session.id);
  assert.equal((await runtime.hold(85)).phase, 'prepare');
  for (let angle = 95; angle <= 175; angle += 10) await runtime.feed(angle);
  assert.equal((await runtime.hold(175)).reps, 1);
  assert.equal((await runtime.cycle()).reps, 2);
  const report = await runtime.store.route(
    '/api/sessions/' + runtime.session.id + '/finish',
    'POST'
  );
  assert.equal(report.summary.interrupted_cycles, 1);
  assert.equal(report.summary.reps, 2);
  assert.equal(report.analysis_location, 'device');
  assert.equal(report.synthetic, false);
  assert.ok(report.state_log.some((item) => item.reason === 'capture_restarted'));
});

test('a camera with a steady 700 ms inference interval can count an observed complete squat', async () => {
  const runtime = await setup(700);
  const result = await runtime.cycle();
  assert.equal(result.reps, 1);
  assert.equal(result.partial_reps, 0);
  const report = await runtime.store.route(
    '/api/sessions/' + runtime.session.id + '/finish',
    'POST'
  );
  assert.equal(report.summary.coverage, 1);
  assert.equal(report.summary.interrupted_cycles, 0);
});
