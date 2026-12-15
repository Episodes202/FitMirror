'use strict';
// Replays onnxruntime runs of the pruned MediaPipe model (export_reference.py)
// through a fake wx.createInferenceSession. Proves the JS model packaging,
// crop/ROI chain and decoding match Python; not on-phone speed or accuracy.
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  zlib = require('node:zlib'),
  crypto = require('node:crypto');
const ROOT = path.join(__dirname, '../../MiniProgram');
const mp = require(path.join(ROOT, 'utils/mediapipe-pose'));
const { MODELS, LOADERS } = require(path.join(ROOT, 'utils/mediapipe-model'));
const engines = require(path.join(ROOT, 'utils/pose-engines'));
const fixture = JSON.parse(
  zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'onnx_reference.json.gz'))).toString()
);
// WXWebAssembly stand-in: Node instantiates the real packaged .wasm chunk files,
// so the tests prove each module is valid and its memory holds the model bytes.
const nodeWasm = {
  instantiate: async (file) =>
    WebAssembly.instantiate(fs.readFileSync(path.join(ROOT, file.replace(/^\//, ''))), {}),
};
const withWasm = async (run, wasm = nodeWasm) => {
  const saved = global.WXWebAssembly;
  global.WXWebAssembly = wasm;
  try {
    return await run();
  } finally {
    if (saved === undefined) delete global.WXWebAssembly;
    else global.WXWebAssembly = saved;
  }
};
// The replays use the small lite model.
const readersFor = (variant) =>
  MODELS[variant].chunks.map(
    (chunk) => () =>
      withWasm(() =>
        mp.readChunk(chunk, {
          readFileSync() {
            throw new Error('subpackage files are not readable');
          },
        })
      )
  );
const readers = readersFor('lite');
const liteOptions = (extra) =>
  Object.assign(
    {
      variant: 'lite',
      capability: { supported: true },
      fs: memoryFs(),
      dir: '/user',
      readers,
      smoothing: false,
    },
    extra
  );
function memoryFs(nativeDigest = false) {
  const files = new Map(),
    fsApi = {
      files,
      readFileSync(p) {
        if (!files.has(p)) throw new Error('ENOENT');
        return Buffer.from(files.get(p)).toString('utf8');
      },
      readdirSync(dir) {
        return [...files.keys()]
          .filter((p) => p.startsWith(dir + '/'))
          .map((p) => p.slice(dir.length + 1));
      },
      statSync(p) {
        if (!files.has(p)) throw new Error('ENOENT');
        return { size: files.get(p).byteLength };
      },
      unlinkSync(p) {
        files.delete(p);
      },
      writeFileSync(p, data) {
        files.set(
          p,
          typeof data === 'string' ? Buffer.from(data) : Buffer.from(new Uint8Array(data))
        );
      },
    };
  if (nativeDigest)
    fsApi.getFileInfo = ({ filePath, digestAlgorithm, success }) =>
      success({
        size: files.get(filePath).byteLength,
        digest: crypto
          .createHash(digestAlgorithm)
          .update(files.get(filePath))
          .digest('hex')
          .toUpperCase(),
      });
  return fsApi;
}
test.beforeEach(() => mp.releaseSession());
function fakeWx(runs, calls, { npuFails = false } = {}) {
  global.wx = {
    sessions: [],
    createInferenceSession(options) {
      const session = {
        options,
        destroyed: false,
        onLoad(cb) {
          if (!(npuFails && options.allowNPU)) setTimeout(cb, 0);
        },
        onError(cb) {
          if (npuFails && options.allowNPU) setTimeout(() => cb({ errMsg: 'npu unsupported' }), 0);
        },
        destroy() {
          this.destroyed = true;
        },
        async run(inputs) {
          const input = inputs[fixture.model_input],
            data = new Float32Array(input.data),
            expected = runs[calls.length];
          assert.deepEqual(input.shape, [1, 256, 256, 3]);
          assert.equal(input.type, 'float32');
          calls.push({ input: fixture.sample_indices.map((i) => data[i]), expected });
          return {
            Identity: { data: new Float32Array(expected.landmarks).buffer },
            Identity_1: { data: new Float32Array([expected.score]).buffer },
          };
        },
      };
      global.wx.session = session;
      global.wx.sessions.push(session);
      return session;
    },
  };
}
const frame = (f, timestamp) => ({
  data: Buffer.from(f.rgba, 'base64'),
  width: f.width,
  height: f.height,
  timestamp,
});

test('both models reassemble from WASM subpackages into the exact built model and are reused', async () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  for (const variant of ['heavy', 'lite']) {
    const manifest = MODELS[variant],
      files = memoryFs();
    let loads = 0;
    const counted = readersFor(variant).map((read) => async () => {
      loads++;
      return read();
    });
    const file = await mp.ensureModelFile({ variant, fs: files, dir: '/user', readers: counted });
    const bytes = files.files.get(file);
    assert.equal(bytes.byteLength, manifest.bytes);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), manifest.sha256);
    assert.equal(
      await mp.ensureModelFile({ variant, fs: files, dir: '/user', readers: counted }),
      file
    );
    assert.equal(
      loads,
      manifest.chunks.length,
      'verified file is reused without loading chunks again'
    );
    for (const chunk of manifest.chunks) {
      assert.ok(
        fs.statSync(path.join(ROOT, chunk.file)).size <= 2 * 1024 * 1024,
        'chunk fits a 2 MiB subpackage'
      );
      assert.ok(
        app.subpackages.some((sp) => sp.root === chunk.root && sp.name === chunk.name),
        'subpackage declared: ' + chunk.root
      );
    }
  }
  const total = Object.values(MODELS).reduce((sum, m) => sum + m.bytes, 0);
  assert.ok(
    total < 30 * 1024 * 1024 - 1000000,
    'models leave room for the main package under the 30 MiB limit'
  );
});
test('every chunk subpackage is downloaded through a static require.async entry', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'utils/mediapipe-model.js'), 'utf8');
  for (const chunk of Object.values(MODELS).flatMap((m) => m.chunks)) {
    assert.equal(typeof LOADERS[chunk.name], 'function', chunk.name);
    assert.ok(
      source.includes(`require.async('../${chunk.root}/index.js')`),
      'literal path lets the compiler keep ' + chunk.root
    );
    assert.ok(fs.existsSync(path.join(ROOT, chunk.root, 'index.js')));
  }
  let loaded = [];
  await mp.loadSubpackage('lite01', {
    lite01: async () => {
      loaded.push('lite01');
    },
  });
  assert.deepEqual(loaded, ['lite01']);
  await assert.rejects(
    mp.loadSubpackage('lite01', {
      lite01: async () => {
        throw { errMsg: 'network' };
      },
    }),
    /分包下载失败（network）/
  );
  await assert.rejects(mp.loadSubpackage('nope', {}), /缺少模型分包 nope 的加载入口/);
});
test('chunks fall back to a file read where WXWebAssembly is missing, and fail with both reasons', async () => {
  const chunk = MODELS.lite.chunks[1],
    viaWasm = await readersFor('lite')[1]();
  const viaFile = await withWasm(
    () =>
      mp.readChunk(chunk, {
        readFileSync: (p) => fs.readFileSync(path.join(ROOT, p.replace(/^\//, ''))),
      }),
    undefined
  );
  assert.equal(Buffer.compare(Buffer.from(viaWasm), Buffer.from(viaFile)), 0);
  assert.equal(viaFile.byteLength, chunk.bytes);
  const failing = {
    instantiate: async () => {
      throw new Error('not found');
    },
  };
  await assert.rejects(
    withWasm(
      () =>
        mp.readChunk(chunk, {
          readFileSync() {
            throw new Error('fail file info not exit');
          },
        }),
      failing
    ),
    (err) =>
      err.message.includes(chunk.root) &&
      err.message.includes('WXWebAssembly') &&
      err.message.includes('fail file info not exit')
  );
});
test('corrupted or truncated chunks are rejected before a model file is kept', async () => {
  const flipped = readers.slice();
  flipped[1] = async () => {
    const b = Buffer.from(await readers[1]());
    b[1000] ^= 255;
    return b;
  };
  const files = memoryFs();
  await assert.rejects(
    mp.ensureModelFile({ variant: 'lite', fs: files, dir: '/user', readers: flipped }),
    /校验失败/
  );
  assert.equal(files.files.size, 0);
  const short = readers.slice();
  short[0] = async () => (await readers[0]()).subarray(1);
  await assert.rejects(
    mp.ensureModelFile({ variant: 'lite', fs: memoryFs(), dir: '/user', readers: short }),
    /内容无效/
  );
});
test('model files from earlier versions are removed when a model is assembled', async () => {
  const files = memoryFs();
  files.files.set(
    '/user/fitmirror-pose-mediapipe-pose-landmark-lite-2023mar-pruned-1.onnx',
    Buffer.alloc(10)
  );
  files.files.set(
    '/user/fitmirror-pose-mediapipe-pose-landmark-lite-2023mar-pruned-1.onnx.json',
    Buffer.from('{}')
  );
  files.files.set('/user/fitmirror-capture-keep.json', Buffer.from('{}'));
  await mp.ensureModelFile({ variant: 'lite', fs: files, dir: '/user', readers });
  assert.deepEqual([...files.files.keys()].sort(), [
    '/user/fitmirror-capture-keep.json',
    '/user/fitmirror-pose-' + MODELS.lite.version + '.onnx',
    '/user/fitmirror-pose-' + MODELS.lite.version + '.onnx.json',
  ]);
});
test('engine registry: MediaPipe means heavy, lite is its fallback', () => {
  assert.equal(engines.DEFAULT_ENGINE, 'mediapipe');
  assert.equal(engines.get('mediapipe').POSE_SOURCE, 'mediapipe-pose-heavy-onnx');
  assert.equal(engines.get('mediapipe_lite').POSE_SOURCE, 'mediapipe-pose-lite-onnx');
  assert.equal(engines.fallback('mediapipe'), 'mediapipe_lite');
  assert.equal(engines.fallback('mediapipe_lite'), null);
  assert.deepEqual(
    engines.options().map((o) => o.id),
    ['mediapipe', 'mediapipe_lite', 'visionkit']
  );
});
test('only one model stays loaded: preparing lite releases heavy', async () => {
  const calls = [];
  fakeWx(fixture.runs, calls);
  const heavy = await mp.prepare({
    variant: 'heavy',
    fs: memoryFs(),
    dir: '/user',
    readers: readersFor('heavy'),
  });
  const lite = await mp.prepare({ variant: 'lite', fs: memoryFs(), dir: '/user', readers });
  await new Promise((r) => setTimeout(r, 0));
  assert.notEqual(heavy, lite);
  assert.equal(heavy.destroyed, true);
  assert.equal(lite.destroyed, false);
});
test('crop, bootstrap refinement, tracking and decoding reproduce onnxruntime', async () => {
  const calls = [];
  fakeWx(fixture.runs, calls);
  const estimator = mp.createEstimator(liteOptions());
  const results = [];
  for (const [index, f] of fixture.frames.entries())
    results.push(await estimator.estimate(frame(f, index * 50)));
  assert.equal(
    calls.length,
    fixture.runs.length,
    'bootstrap + refine on frame 1, one tracked run on frame 2'
  );
  for (const call of calls) {
    const diff = Math.max(...call.input.map((v, i) => Math.abs(v - call.expected.samples[i])));
    assert.ok(diff < 1e-4, 'model input matches Python crop, max diff ' + diff);
  }
  results.forEach((points, i) => {
    assert.equal(points.length, 33);
    fixture.frames[i].expected.forEach((e, j) => {
      assert.ok(
        Math.abs(points[j].x - e.x) < 1e-5 && Math.abs(points[j].y - e.y) < 1e-5,
        'landmark ' + j
      );
      assert.ok(Math.abs(points[j].visibility - e.visibility) < 1e-5);
    });
  });
  // Same image as the MediaPipe Tasks reference (normalized coordinates).
  const f = fixture.frames[0],
    diag = Math.hypot(f.width, f.height),
    body = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
  const error = body.map((i) =>
    Math.hypot(
      (results[0][i].x - fixture.mediapipe_reference[i].x) * f.width,
      (results[0][i].y - fixture.mediapipe_reference[i].y) * f.height
    )
  );
  assert.ok(
    error.reduce((a, b) => a + b) / error.length < 0.015 * diag,
    'within 1.5% of the image diagonal of MediaPipe Tasks'
  );
  assert.equal(global.wx.session.options.allowNPU, true);
  assert.equal(global.wx.session.options.precisionLevel, 1);
  assert.ok(estimator.lastTiming.runs === 1 && estimator.lastTiming.native_crop === false);
  estimator.close();
  assert.equal(global.wx.session.destroyed, false, 'loaded session survives a finished training');
  const next = mp.createEstimator(liteOptions());
  await next.ready();
  assert.equal(global.wx.sessions.length, 1, 'next training reuses the loaded session');
  mp.releaseSession();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(global.wx.session.destroyed, true);
});
test('lost person returns no landmarks and restarts from a full-frame crop', async () => {
  const low = { ...fixture.runs[0], score: 0.1 },
    calls = [];
  fakeWx([fixture.runs[0], fixture.runs[1], low, fixture.runs[0], fixture.runs[1]], calls);
  const estimator = mp.createEstimator(liteOptions());
  const f = fixture.frames[0];
  assert.equal((await estimator.estimate(frame(f, 0))).length, 33);
  assert.deepEqual(await estimator.estimate(frame(f, 50)), []);
  assert.equal(estimator.lastReason, '未检测到人体');
  assert.equal(estimator.roi, null);
  assert.equal((await estimator.estimate(frame(f, 100))).length, 33);
  assert.ok(
    Math.max(...calls[3].input.map((v, i) => Math.abs(v - fixture.runs[0].samples[i]))) < 1e-4,
    're-bootstrapped full frame'
  );
  estimator.close();
});
test('unsupported runtime fails clearly without touching the model', async () => {
  global.wx = {};
  assert.equal(mp.supported(), false);
  await assert.rejects(
    mp.createEstimator({ fs: memoryFs(), dir: '/user', readers }).ready(),
    /VisionKit/
  );
});
test('store defaults to MediaPipe, records its source and routes camera frames to it', async () => {
  const memory = new Map(),
    enginePath = require.resolve(path.join(ROOT, 'utils/mediapipe-pose')),
    storePath = require.resolve(path.join(ROOT, 'utils/local-store'));
  const original = require(enginePath);
  let estimates = 0;
  global.wx = {
    getStorageSync: (k) => memory.get(k),
    setStorageSync: (k, v) => memory.set(k, JSON.parse(JSON.stringify(v))),
    removeStorageSync: (k) => memory.delete(k),
  };
  require.cache[enginePath].exports = {
    ...original,
    engine: (variant) => ({
      ...original.engine(variant),
      capability: () => ({ supported: true, reason: 'ok' }),
      createEstimator: () => ({
        estimate: async () => {
          estimates++;
          return [];
        },
        close() {},
      }),
    }),
  };
  try {
    delete require.cache[storePath];
    const store = require(storePath);
    await store.route('/api/profile', 'PATCH', { consent: true });
    assert.equal((await store.route('/api/health')).pose_engine, 'mediapipe');
    await assert.rejects(
      store.route('/api/settings', 'PATCH', { pose_engine: 'unknown' }),
      /未知的识别模型/
    );
    const s = await store.route('/api/sessions', 'POST', {
      source: 'camera',
      exercise: 'squat',
      view: 'side',
    });
    assert.equal(s.pose_engine, 'mediapipe');
    assert.equal(s.pose_source, mp.POSE_SOURCE);
    const result = await store.route('/api/sessions/' + s.id + '/frames', 'POST', {
      frame_id: 1,
      timestamp: 1,
      width: 4,
      height: 4,
      data: new ArrayBuffer(64),
    });
    assert.equal(estimates, 1);
    assert.equal(result.quality.valid, false);
    await store.route('/api/settings', 'PATCH', { pose_engine: 'mediapipe_lite' });
    assert.equal(
      (
        await store.route('/api/sessions', 'POST', {
          source: 'camera',
          exercise: 'squat',
          view: 'side',
        })
      ).pose_source,
      'mediapipe-pose-lite-onnx'
    );
    await store.route('/api/settings', 'PATCH', { pose_engine: 'visionkit' });
    const vk = await store.route('/api/sessions', 'POST', {
      source: 'camera',
      exercise: 'squat',
      view: 'side',
    });
    assert.equal(vk.pose_source, 'wechat-vk-body23');
  } finally {
    require.cache[enginePath].exports = original;
    delete require.cache[storePath];
  }
});
test('native MD5 verifies the assembled model and a mismatch removes it', async () => {
  const files = memoryFs(true);
  const file = await mp.ensureModelFile({ variant: 'lite', fs: files, dir: '/user', readers });
  assert.equal(
    crypto.createHash('sha256').update(files.files.get(file)).digest('hex'),
    MODELS.lite.sha256
  );
  const other = memoryFs(true);
  await assert.rejects(
    mp.ensureModelFile({
      variant: 'lite',
      fs: other,
      dir: '/user',
      readers,
      manifest: { ...MODELS.lite, md5: '0'.repeat(32) },
    }),
    /校验失败/
  );
  assert.equal(other.files.size, 0, 'mismatched file is removed and no marker is written');
});
test('NPU load failure falls back to a CPU session', async () => {
  const calls = [];
  fakeWx(fixture.runs, calls, { npuFails: true });
  const estimator = mp.createEstimator(liteOptions());
  assert.equal((await estimator.estimate(frame(fixture.frames[0], 0))).length, 33);
  assert.deepEqual(
    global.wx.sessions.map((s) => s.options.allowNPU),
    [true, false]
  );
  assert.equal(global.wx.sessions[0].destroyed, true);
});
// Software 2D canvas: true bilinear drawImage under an affine transform, so the
// test checks CanvasCropper's transform rather than any platform resampler.
function fakeCanvasWx(base) {
  const canvas = (width, height) => {
    const node = { width, height, pixels: new Uint8ClampedArray(width * height * 4) };
    let m = [1, 0, 0, 1, 0, 0];
    node.getContext = () => ({
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData(image) {
        node.pixels.set(image.data);
      },
      setTransform(...v) {
        m = v;
      },
      fillRect() {
        node.pixels.fill(0);
      },
      drawImage(src) {
        const [a, b, c, d, e, f] = m,
          det = a * d - b * c;
        for (let v = 0; v < node.height; v++)
          for (let u = 0; u < node.width; u++) {
            const X = u + 0.5 - e,
              Y = v + 0.5 - f,
              x = (d * X - c * Y) / det - 0.5,
              y = (-b * X + a * Y) / det - 0.5;
            const x0 = Math.floor(x),
              y0 = Math.floor(y),
              fx = x - x0,
              fy = y - y0,
              o = (v * node.width + u) * 4;
            for (let ch = 0; ch < 3; ch++) {
              let sum = 0;
              for (let j = 0; j < 4; j++) {
                const xx = x0 + (j & 1),
                  yy = y0 + (j >> 1);
                if (xx < 0 || yy < 0 || xx >= src.width || yy >= src.height) continue;
                sum +=
                  src.pixels[(yy * src.width + xx) * 4 + ch] *
                  (j & 1 ? fx : 1 - fx) *
                  (j >> 1 ? fy : 1 - fy);
              }
              node.pixels[o + ch] = sum;
            }
            node.pixels[o + 3] = 255;
          }
      },
      getImageData: () => ({ data: node.pixels }),
    });
    return node;
  };
  return { ...base, createOffscreenCanvas: ({ width, height }) => canvas(width, height) };
}
test('native canvas crop reproduces the Python crop to within uint8 rounding', async () => {
  const calls = [];
  fakeWx(fixture.runs, calls);
  global.wx = fakeCanvasWx(global.wx);
  const estimator = mp.createEstimator(liteOptions());
  const results = [];
  for (const [index, f] of fixture.frames.entries())
    results.push(await estimator.estimate(frame(f, index * 50)));
  assert.equal(estimator.lastTiming.native_crop, true);
  for (const call of calls) {
    const diff = Math.max(...call.input.map((v, i) => Math.abs(v - call.expected.samples[i])));
    assert.ok(diff <= 0.5 / 255 + 1e-6, 'canvas crop matches Python crop, max diff ' + diff);
  }
  fixture.frames.forEach((f, i) =>
    f.expected.forEach((e, j) => assert.ok(Math.abs(results[i][j].x - e.x) < 1e-5, 'landmark ' + j))
  );
});
test('MediaPipe landmark smoothing damps jitter at rest and keeps up with fast motion', () => {
  // A 300 px body; one joint carries 3 px noise, then moves at 600 px/s (15 FPS).
  let seed = 11;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647 - 0.5) * 6;
  };
  const smoother = new mp.LandmarkSmoother(33, 0.05, 10),
    frame = (t, x) =>
      Array.from({ length: 33 }, (_, i) => ({
        px: i === 15 ? x + noise() : 100 + i * 9,
        py: 100 + i * 9,
        z: 0,
        visibility: 0.9,
        presence: 0.9,
      }));
  const still = [];
  for (let i = 0; i < 45; i++) still.push(smoother.apply(frame(i / 15, 200), i / 15, 500)[15].px);
  const spread = (values) => Math.max(...values) - Math.min(...values);
  const raw = [];
  seed = 11;
  for (let i = 0; i < 45; i++) raw.push(200 + noise());
  assert.ok(
    spread(still.slice(15)) < spread(raw.slice(15)) * 0.35,
    'jitter range reduced by more than 65%'
  );
  let last;
  for (let i = 45; i < 75; i++) {
    const target = 200 + (i - 44) * 40;
    last = { target, value: smoother.apply(frame(i / 15, target), i / 15, 500)[15].px };
  }
  assert.ok(
    Math.abs(last.target - last.value) < 20,
    'lag under half a frame of motion: ' + (last.target - last.value).toFixed(1)
  );
});
test('estimator smooths tracked frames and restarts filters on re-acquisition', async () => {
  const calls = [];
  fakeWx(fixture.runs, calls);
  const estimator = mp.createEstimator(liteOptions({ smoothing: undefined }));
  const first = await estimator.estimate(frame(fixture.frames[0], 0)),
    second = await estimator.estimate(frame(fixture.frames[1], 66));
  fixture.frames[0].expected.forEach((e, j) =>
    assert.ok(Math.abs(first[j].x - e.x) < 1e-5, 'first frame passes through unfiltered')
  );
  const moved = fixture.frames[1].expected;
  let between = 0;
  moved.forEach((e, j) => {
    const a = first[j].x,
      b = e.x,
      v = second[j].x;
    if (v >= Math.min(a, b) - 1e-9 && v <= Math.max(a, b) + 1e-9) between++;
  });
  assert.ok(
    between >= 30,
    'tracked output lies between previous and raw values for most joints (' + between + '/33)'
  );
  assert.ok(estimator.smoothers);
  estimator.reset();
  assert.equal(estimator.smoothers, null);
  estimator.close();
});
