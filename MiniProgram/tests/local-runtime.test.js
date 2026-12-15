'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const pose = require('../utils/local-pose'),
  video = require('../utils/local-video');
function anchor() {
  return {
    type: 5,
    score: 0.95,
    points: Array.from({ length: 23 }, (_, i) => ({ x: 0.2 + i * 0.01, y: 0.3 + i * 0.01 })),
    confidence: Array(23).fill(0.9),
  };
}
function runtime(handler) {
  const record = { destroyed: 0, stopped: 0, detections: [], requests: 0 };
  global.wx = {
    getAppBaseInfo: () => ({ SDKVersion: '3.16.0' }),
    getDeviceInfo: () => ({ platform: 'ios' }),
    request: () => {
      record.requests++;
      throw new Error('Network must not be used');
    },
    createVKSession: (config) => {
      record.config = config;
      const listeners = {};
      return {
        on: (name, callback) => {
          listeners[name] = callback;
        },
        off: (name) => {
          delete listeners[name];
        },
        start: (cb) => cb(null),
        detectBody: (frame) => {
          record.detections.push(frame);
          if (handler) handler(listeners, frame);
          else queueMicrotask(() => listeners.updateAnchors && listeners.updateAnchors([anchor()]));
        },
        stop: () => {
          record.stopped++;
        },
        destroy: () => {
          record.destroyed++;
        },
      };
    },
  };
  return record;
}
test('official body23 maps shoulder, elbow, wrist, hip, knee and ankle with real confidence', () => {
  const a = anchor(),
    out = pose.mapAnchor(a);
  assert.equal(out.length, 33);
  for (const [source, target] of [
    [5, 11],
    [7, 13],
    [9, 15],
    [11, 23],
    [13, 25],
    [15, 27],
    [6, 12],
    [14, 26],
    [16, 28],
  ]) {
    assert.equal(out[target].x, a.points[source].x);
    assert.equal(out[target].visibility, 0.9);
  }
  assert.equal(out[17].visibility, 0);
  assert.equal(out[23].z, 0);
});
test('missing confidence, unsupported topology and low detection score never become reliable points', () => {
  const a = anchor();
  delete a.confidence;
  assert.deepEqual(pose.mapAnchor(a), []);
  assert.deepEqual(pose.mapAnchor({ ...anchor(), points: anchor().points.slice(0, 17) }), []);
  assert.deepEqual(pose.mapAnchor({ ...anchor(), score: 0.1 }), []);
  const b = anchor();
  b.points[5].x = 1.2;
  b.confidence[7] = 0.1;
  const out = pose.mapAnchor(b);
  assert.equal(out[11].visibility, 0);
  assert.equal(out[13].visibility, 0.1);
});
test('RGBA validates dimensions, owns its input and retains aspect', () => {
  const raw = new Uint8Array(8 * 4 * 4).fill(40),
    out = pose.prepareRGBA({ data: raw, width: 8, height: 4 }, 4);
  assert.equal(out.width, 4);
  assert.equal(out.height, 2);
  assert.equal(out.data.byteLength, 32);
  raw.fill(0);
  assert.equal(new Uint8Array(out.data)[0], 40);
  assert.throws(() => pose.prepareRGBA({ data: new ArrayBuffer(2), width: 3, height: 3 }), /RGBA/);
});
test('device initialization and continuous RGBA detection use no network and release resources', async () => {
  const rec = runtime(),
    est = pose.createEstimator();
  const pts = await est.estimate({
    data: new ArrayBuffer(4 * 2 * 2),
    width: 2,
    height: 2,
    timestamp: 100,
  });
  assert.equal(pts.length, 33);
  assert.equal(rec.config.track.body.mode, 2);
  assert.equal(rec.detections[0].sourceType, 0);
  est.close();
  est.close();
  assert.equal(rec.destroyed, 1);
  assert.equal(rec.stopped, 1);
  assert.equal(rec.requests, 0);
});
test('multiple people and empty detections are unassessable', async () => {
  runtime((listeners) => queueMicrotask(() => listeners.updateAnchors([anchor(), anchor()])));
  let est = pose.createEstimator();
  assert.deepEqual(await est.estimate({ data: new ArrayBuffer(4), width: 1, height: 1 }), []);
  est.close();
  runtime((listeners) => queueMicrotask(() => listeners.updateAnchors([])));
  est = pose.createEstimator();
  assert.deepEqual(await est.estimate({ data: new ArrayBuffer(4), width: 1, height: 1 }), []);
  est.close();
});
test('timeout closes session so late results cannot be assigned to a later frame', async () => {
  const rec = runtime(() => {}),
    est = pose.createEstimator({ timeoutMs: 15 });
  await assert.rejects(est.estimate({ data: new ArrayBuffer(4), width: 1, height: 1 }), /超时/);
  await assert.rejects(est.estimate({ data: new ArrayBuffer(4), width: 1, height: 1 }), /关闭/);
  assert.equal(rec.destroyed, 1);
});
test('concurrent frame is rejected and close rejects pending inference', async () => {
  runtime(() => {});
  const est = pose.createEstimator();
  const pending = est.estimate({ data: new ArrayBuffer(4), width: 1, height: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(est.estimate({ data: new ArrayBuffer(4), width: 1, height: 1 }), /上一帧/);
  const check = assert.rejects(pending, /关闭/);
  est.close();
  await check;
});
test('old SDK, unavailable runtime and devtools are explicit capability failures', () => {
  global.wx = {};
  assert.equal(pose.supported(), false);
  runtime();
  wx.getAppBaseInfo = () => ({ SDKVersion: '2.27.0' });
  assert.equal(pose.supported(), false);
  wx.getAppBaseInfo = () => ({ SDKVersion: '3.16.0' });
  wx.getDeviceInfo = () => ({ platform: 'devtools' });
  assert.equal(pose.supported(), false);
});
function videoRuntime({ duration = 0.15, frameCount = 3 } = {}) {
  const rec = runtime();
  const listeners = {};
  let index = 0;
  wx.getVideoInfo = ({ src, success }) =>
    success({
      duration,
      width: 2,
      height: 1,
      fps: src === '/original.mp4' ? 30 : 20,
      orientation: 'up',
    });
  wx.compressVideo = (options) => {
    rec.compress = options;
    options.success({ tempFilePath: '/normalized.mp4' });
  };
  wx.createVideoDecoder = () => ({
    on: (name, cb) => {
      listeners[name] = cb;
    },
    start: async (o) => {
      rec.start = o;
    },
    getFrameData: () => {
      if (index === frameCount) {
        listeners.ended();
        return null;
      }
      index++;
      return {
        width: 2,
        height: 1,
        data: new Uint8Array(8).fill(index).buffer,
        pkPts: index * 100000,
      };
    },
    stop: async () => {
      rec.decoderStopped = true;
    },
    remove: async () => {
      rec.decoderRemoved = true;
    },
  });
  wx.getFileSystemManager = () => ({
    unlink: ({ filePath, success }) => {
      rec.deleted = filePath;
      if (success) success({});
    },
  });
  return rec;
}
test('local video uses native CFR decoding, sequential device inference and no uploads', async () => {
  const rec = videoRuntime(),
    frames = [],
    progress = [];
  const result = await video.analyzeVideo({
    filePath: '/original.mp4',
    onFrame: async (f) => frames.push(f),
    onProgress: (p) => progress.push(p),
  });
  assert.deepEqual(
    frames.map((f) => f.timestamp),
    [0, 50, 100]
  );
  assert.equal(
    frames.every((f) => f.synthetic === false && f.landmarks.length === 33),
    true
  );
  assert.equal(rec.compress.fps, 20);
  assert.equal(rec.start.source, '/normalized.mp4');
  assert.equal(rec.start.abortAudio, true);
  assert.equal(rec.decoderRemoved, true);
  assert.equal(rec.deleted, '/normalized.mp4');
  assert.equal(rec.requests, 0);
  assert.equal(result.uploaded, false);
  assert.equal(result.processed_frames, 3);
  assert.equal(progress.at(-1).progress, 100);
  assert.deepEqual(result.frame_count_check, {
    passed: true,
    expected_frames: 3,
    decoded_frames: 3,
    tolerance_frames: 5,
    difference_frames: 0,
  });
});
test('local video cancellation cleans decoder/model/temp copy and keeps original', async () => {
  const rec = videoRuntime();
  let cancel = false;
  await assert.rejects(
    video.analyzeVideo({
      filePath: '/original.mp4',
      onFrame: async () => {
        cancel = true;
      },
      isCancelled: () => cancel,
    }),
    /取消/
  );
  assert.equal(rec.decoderRemoved, true);
  assert.equal(rec.destroyed, 1);
  assert.equal(rec.deleted, '/normalized.mp4');
});
test('video rotation preserves RGBA values and correct dimensions', () => {
  const data = new Uint8Array([
    10, 0, 0, 255, 20, 0, 0, 255, 30, 0, 0, 255, 40, 0, 0, 255, 50, 0, 0, 255, 60, 0, 0, 255,
  ]);
  const out = video.orientRGBA({ data: data.buffer, width: 3, height: 2 }, 'right');
  assert.equal(out.width, 2);
  assert.equal(out.height, 3);
  assert.deepEqual(
    Array.from(new Uint8Array(out.data)).filter((_, i) => i % 4 === 0),
    [40, 10, 50, 20, 60, 30]
  );
});
test('official 23-point topology reaches all four local exercise/view pipelines', () => {
  const analysis = require('../utils/local-analysis');
  for (const [exercise, view] of [
    ['squat', 'side'],
    ['squat', 'front'],
    ['pushup', 'side'],
    ['plank', 'side'],
  ]) {
    const engine = new analysis.AnalysisEngine({ exercise, view });
    for (const frame of analysis.generateDemo(exercise, view, 'standard', 1)) {
      const body = {
        type: 5,
        score: 0.98,
        confidence: Array(23).fill(0),
        points: Array.from({ length: 23 }, () => ({ x: 0, y: 0 })),
      };
      for (const [vk, mp] of pose.BODY_MAP) {
        body.points[vk] = { x: frame.landmarks[mp].x, y: frame.landmarks[mp].y };
        body.confidence[vk] = frame.landmarks[mp].visibility;
      }
      engine.processFrame({ ...frame, landmarks: pose.mapAnchor(body), synthetic: true });
    }
    const summary = engine.finish().summary;
    assert.equal(summary.coverage, 1);
    if (exercise === 'plank') assert.equal(summary.hold_seconds, 14.65);
    else assert.equal(summary.reps, 5);
  }
});

// Short deadlines exercise the same native lifecycle without relying on a
// simulator's fast success callbacks. Node's outer timeout catches a regression
// where our own cancellation/deadline/cleanup promise never settles.
const videoWaits = {
  nativeTimeoutMs: 25,
  compressionTimeoutMs: 25,
  cleanupTimeoutMs: 10,
  cancelPollMs: 1,
};
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function pause(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test(
  'cancellation settles while native compression never calls back',
  { timeout: 1000 },
  async () => {
    const rec = videoRuntime(),
      started = deferred();
    let cancel = false;
    wx.compressVideo = (options) => started.resolve(options);
    const task = video.analyzeVideo({
      ...videoWaits,
      filePath: '/original.mp4',
      isCancelled: () => cancel,
      onFrame: () => {
        throw new Error('Unexpected frame');
      },
    });
    const rejected = assert.rejects(task, /取消/);
    await started.promise;
    cancel = true;
    await rejected;
    assert.equal(rec.destroyed, 1);
    assert.equal(rec.deleted, undefined);
    assert.equal(rec.requests, 0);
  }
);

for (const stage of ['original-info', 'normalized-info', 'compression', 'decoder-start']) {
  test(
    'unresponsive ' + stage + ' has its own deadline and releases acquired resources',
    { timeout: 1000 },
    async () => {
      const rec = videoRuntime(),
        info = wx.getVideoInfo,
        decoder = wx.createVideoDecoder;
      if (stage === 'original-info' || stage === 'normalized-info')
        wx.getVideoInfo = (options) => {
          if ((options.src === '/original.mp4') === (stage === 'original-info')) return;
          info(options);
        };
      if (stage === 'compression') wx.compressVideo = () => {};
      if (stage === 'decoder-start')
        wx.createVideoDecoder = () =>
          Object.assign(decoder(), { start: () => new Promise(() => {}) });
      await assert.rejects(
        video.analyzeVideo({
          ...videoWaits,
          filePath: '/original.mp4',
          onFrame: () => {
            throw new Error('Unexpected frame');
          },
        }),
        /超时/
      );
      assert.equal(rec.destroyed, 1);
      assert.equal(rec.requests, 0);
      assert.equal(
        rec.deleted,
        stage === 'normalized-info' || stage === 'decoder-start' ? '/normalized.mp4' : undefined
      );
      if (stage === 'decoder-start') {
        assert.equal(rec.decoderStopped, true);
        assert.equal(rec.decoderRemoved, true);
      }
    }
  );
}

for (const reason of ['cancellation', 'timeout']) {
  test(
    'late compression success after ' + reason + ' reclaims only its temporary copy',
    { timeout: 1000 },
    async () => {
      const rec = videoRuntime(),
        started = deferred(),
        deleted = deferred();
      let cancel = false;
      wx.compressVideo = (options) => started.resolve(options);
      wx.getFileSystemManager = () => ({
        unlink: ({ filePath, success }) => {
          rec.deleted = filePath;
          success({});
          deleted.resolve(filePath);
        },
      });
      const task = video.analyzeVideo({
        ...videoWaits,
        filePath: '/original.mp4',
        isCancelled: () => cancel,
        onFrame: () => {
          throw new Error('Unexpected frame');
        },
      });
      const rejected = assert.rejects(task, reason === 'cancellation' ? /取消/ : /超时/);
      const native = await started.promise;
      if (reason === 'cancellation') cancel = true;
      await rejected;
      assert.equal(rec.deleted, undefined);
      native.success({ tempFilePath: '/late-normalized.mp4' });
      assert.equal(await deleted.promise, '/late-normalized.mp4');
      await pause();
      assert.equal(rec.destroyed, 1);
      assert.equal(rec.start, undefined);
      assert.equal(rec.requests, 0);
    }
  );
}

test(
  'late compression that returns the original path never deletes the selected video',
  { timeout: 1000 },
  async () => {
    const rec = videoRuntime(),
      started = deferred();
    let cancel = false;
    wx.compressVideo = (options) => started.resolve(options);
    const task = video.analyzeVideo({
      ...videoWaits,
      filePath: '/original.mp4',
      isCancelled: () => cancel,
      onFrame: () => {},
    });
    const rejected = assert.rejects(task, /取消/),
      native = await started.promise;
    cancel = true;
    await rejected;
    native.success({ tempFilePath: '/original.mp4' });
    await pause();
    assert.equal(rec.deleted, undefined);
    assert.equal(rec.destroyed, 1);
  }
);

test(
  'late decoder start after cancellation is stopped and removed again',
  { timeout: 1000 },
  async () => {
    const rec = videoRuntime(),
      factory = wx.createVideoDecoder,
      started = deferred(),
      native = deferred(),
      reclaimed = deferred();
    let cancel = false,
      stops = 0,
      removes = 0;
    wx.createVideoDecoder = () =>
      Object.assign(factory(), {
        start: () => {
          started.resolve();
          return native.promise;
        },
        stop: async () => {
          stops++;
        },
        remove: async () => {
          if (++removes === 2) reclaimed.resolve();
        },
      });
    const task = video.analyzeVideo({
      ...videoWaits,
      filePath: '/original.mp4',
      isCancelled: () => cancel,
      onFrame: () => {
        throw new Error('Unexpected frame');
      },
    });
    const rejected = assert.rejects(task, /取消/);
    await started.promise;
    cancel = true;
    await rejected;
    assert.equal(stops, 1);
    assert.equal(removes, 1);
    assert.equal(rec.deleted, '/normalized.mp4');
    native.resolve();
    await reclaimed.promise;
    assert.equal(stops, 2);
    assert.equal(removes, 2);
    assert.equal(rec.destroyed, 1);
  }
);

test(
  'hung decoder stop and remove cannot block cancellation or temporary file cleanup',
  { timeout: 1000 },
  async () => {
    const rec = videoRuntime(),
      factory = wx.createVideoDecoder;
    let cancel = false,
      stops = 0,
      removes = 0;
    wx.createVideoDecoder = () =>
      Object.assign(factory(), {
        stop: () => {
          stops++;
          return new Promise(() => {});
        },
        remove: () => {
          removes++;
          return new Promise(() => {});
        },
      });
    await assert.rejects(
      video.analyzeVideo({
        ...videoWaits,
        filePath: '/original.mp4',
        isCancelled: () => cancel,
        onFrame: () => {
          cancel = true;
        },
      }),
      /取消/
    );
    assert.equal(stops, 1);
    assert.equal(removes, 1);
    assert.equal(rec.destroyed, 1);
    assert.equal(rec.deleted, '/normalized.mp4');
  }
);

test(
  'unresponsive temporary unlink is bounded and does not prevent decoder release',
  { timeout: 1000 },
  async () => {
    const rec = videoRuntime();
    wx.getFileSystemManager = () => ({
      unlink: ({ filePath }) => {
        rec.deleted = filePath;
      },
    });
    const result = await video.analyzeVideo({
      ...videoWaits,
      filePath: '/original.mp4',
      onFrame: () => {},
    });
    assert.equal(result.processed_frames, 3);
    assert.equal(rec.decoderRemoved, true);
    assert.equal(rec.destroyed, 1);
    assert.equal(rec.deleted, '/normalized.mp4');
  }
);

test(
  'cancellation interrupts a pending per-frame consumer and releases native resources',
  { timeout: 1000 },
  async () => {
    const rec = videoRuntime(),
      started = deferred();
    let cancel = false;
    const task = video.analyzeVideo({
      ...videoWaits,
      filePath: '/original.mp4',
      isCancelled: () => cancel,
      onFrame: () => {
        started.resolve();
        return new Promise(() => {});
      },
    });
    const rejected = assert.rejects(task, /取消/);
    await started.promise;
    cancel = true;
    await rejected;
    assert.equal(rec.decoderRemoved, true);
    assert.equal(rec.destroyed, 1);
    assert.equal(rec.deleted, '/normalized.mp4');
  }
);

for (const [name, duration, frameCount] of [
  ['missing', 1, 3],
  ['excess', 0.15, 12],
]) {
  test(
    name + ' decoded frames reject an inconsistent CFR timeline before reporting completion',
    { timeout: 1000 },
    async () => {
      const rec = videoRuntime({ duration, frameCount }),
        progress = [];
      await assert.rejects(
        video.analyzeVideo({
          ...videoWaits,
          filePath: '/original.mp4',
          onFrame: () => {},
          onProgress: (value) => progress.push(value),
        }),
        /帧数与时长不符/
      );
      assert.equal(
        progress.some((value) => value.progress === 100),
        false
      );
      assert.equal(rec.decoderRemoved, true);
      assert.equal(rec.destroyed, 1);
      assert.equal(rec.deleted, '/normalized.mp4');
      assert.equal(rec.requests, 0);
    }
  );
}

test(
  'CFR endpoint metadata rounding remains analyzable with auditable frame totals',
  { timeout: 1000 },
  async () => {
    videoRuntime({ duration: 0.17, frameCount: 3 });
    const result = await video.analyzeVideo({
      ...videoWaits,
      filePath: '/original.mp4',
      onFrame: () => {},
    });
    assert.equal(result.frame_count_check.passed, true);
    assert.equal(result.frame_count_check.decoded_frames, 3);
    assert.ok(Math.abs(result.frame_count_check.expected_frames - 3.4) < 1e-10);
    assert.ok(Math.abs(result.frame_count_check.difference_frames - 0.4) < 1e-10);
  }
);

test(
  'slow sequential consumption preserves all queued frames and their CFR timestamps',
  { timeout: 1000 },
  async () => {
    const rec = videoRuntime({ duration: 0.5, frameCount: 10 }),
      frames = [];
    let active = 0,
      peak = 0;
    const result = await video.analyzeVideo({
      ...videoWaits,
      filePath: '/original.mp4',
      onFrame: async (frame) => {
        active++;
        peak = Math.max(peak, active);
        await pause(2);
        frames.push(frame);
        active--;
      },
    });
    assert.equal(peak, 1);
    assert.equal(frames.length, 10);
    assert.deepEqual(
      frames.map((frame) => frame.timestamp),
      Array.from({ length: 10 }, (_, i) => i * 50)
    );
    assert.equal(result.frame_count_check.difference_frames, 0);
    assert.equal(rec.requests, 0);
  }
);

test('device squat keeps counting when the near hip is occluded at depth', () => {
  const analysis = require('../utils/local-analysis');
  const run = (options) => {
    const engine = new analysis.AnalysisEngine({ exercise: 'squat', view: 'side', ...options });
    for (const frame of analysis.generateDemo('squat', 'side', 'standard', 1)) {
      const landmarks = frame.landmarks.map((p) => ({ ...p }));
      // Hip folded behind the thigh: confidence falls as the knee bends.
      const knee = analysis.angle(...[23, 25, 27].map((i) => [landmarks[i].x, landmarks[i].y]));
      if (knee < 140) landmarks[23].visibility = landmarks[24].visibility = 0.4;
      engine.processFrame({ ...frame, landmarks, synthetic: true });
    }
    return engine.finish().summary;
  };
  assert.equal(run({}).reps, 0, 'reference .55 gate rejects the occluded bottom');
  assert.equal(run({ visibility_threshold: 0.45, tracking_visibility_threshold: 0.25 }).reps, 5);
});
test('device visibility threshold still requires the joints to be acquired first', () => {
  const analysis = require('../utils/local-analysis');
  const engine = new analysis.AnalysisEngine({
    exercise: 'squat',
    view: 'side',
    visibility_threshold: 0.45,
    tracking_visibility_threshold: 0.25,
  });
  const frame = analysis.generateDemo('squat', 'side', 'standard', 1)[0];
  const landmarks = frame.landmarks.map((p) => ({ ...p, visibility: 0.3 }));
  const result = engine.processFrame({ ...frame, landmarks, synthetic: true });
  assert.equal(result.quality.valid, false);
  assert.match(result.quality.reason, /低于45%/);
});
