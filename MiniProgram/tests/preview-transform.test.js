/* Shared raw-frame/landmark geometry. Native Canvas APIs are deterministic mocks. */
const test = require('node:test'),
  assert = require('node:assert/strict');
const pose = require('../utils/pose');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
function context() {
  return {
    calls: [],
    save() {
      this.calls.push(['save']);
    },
    restore() {
      this.calls.push(['restore']);
    },
    scale(...a) {
      this.calls.push(['scale', ...a]);
    },
    clearRect(...a) {
      this.calls.push(['clear', ...a]);
    },
    fillRect() {},
    transform(...a) {
      this.matrix = a;
      this.calls.push(['transform', ...a]);
    },
    drawImage(source) {
      this.calls.push(['image', source]);
      if (this.throwImage) throw Error('native draw failed');
    },
    beginPath() {},
    moveTo(...a) {
      this.calls.push(['move', ...a]);
    },
    lineTo(...a) {
      this.calls.push(['line', ...a]);
    },
    stroke() {},
    arc(...a) {
      this.calls.push(['arc', ...a]);
    },
    fill() {},
  };
}
function setup() {
  const c = context(),
    node = { getContext: () => c },
    page = {};
  pose.attach(page, node, 320, 280, 3);
  let source;
  global.wx = {
    createOffscreenCanvas: (options) => {
      const ctx = {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (image) => {
          ctx.pixels = new Uint8ClampedArray(image.data);
        },
      };
      source = { ...options, getContext: () => ctx };
      return source;
    },
  };
  return {
    c,
    node,
    page,
    get source() {
      return source;
    },
  };
}
test('cover shares the native crop size; contain remains available for standalone samples', () => {
  const cover = pose.createTransform(320, 280, 480, 640, { fit: 'cover' }),
    contain = pose.createTransform(320, 280, 480, 640, { fit: 'contain' });
  near(cover.scale, 2 / 3);
  near(cover.point({ x: 0, y: 0 }).x, 0);
  near(cover.point({ x: 0, y: 0 }).y, -220 / 3);
  near(contain.scale, 280 / 640);
  near(cover.point({ x: 0.5, y: 0.5 }).x, 160);
  near(cover.point({ x: 0.5, y: 0.5 }).y, 140);
  assert.ok(cover.scale > contain.scale);
});
test('landscape raw input is not implicitly rotated or width-height swapped', () => {
  const t = pose.createTransform(320, 280, 640, 480, { fit: 'cover' });
  assert.equal(t.rotation, 0);
  assert.equal(t.frameWidth, 640);
  near(t.point({ x: 0, y: 0 }).x, -80 / 3);
  near(t.point({ x: 1, y: 1 }).y, 280);
});
test('all rotations/mirrors use exactly the same pixel matrix and normalized-point transform', () => {
  for (const rotation of [0, 90, 180, 270])
    for (const mirror of [false, true]) {
      const t = pose.createTransform(357, 294, 640, 480, { fit: 'cover', rotation, mirror });
      for (const p of [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
        { x: 1, y: 1 },
        { x: 0.23, y: 0.76 },
      ]) {
        let x = p.x,
          y = p.y;
        if (rotation === 90) [x, y] = [1 - y, x];
        if (rotation === 180) [x, y] = [1 - x, 1 - y];
        if (rotation === 270) [x, y] = [y, 1 - x];
        if (mirror) x = 1 - x;
        const rw = rotation % 180 ? 480 : 640,
          rh = rotation % 180 ? 640 : 480,
          actual = t.point(p);
        near(actual.x, t.offsetX + x * rw * t.scale);
        near(actual.y, t.offsetY + y * rh * t.scale);
        near(actual.x, t.matrix[0] * (p.x * 640) + t.matrix[2] * (p.y * 480) + t.matrix[4]);
        near(actual.y, t.matrix[1] * (p.x * 640) + t.matrix[3] * (p.y * 480) + t.matrix[5]);
      }
    }
});
test('invalid dimensions and unannounced arbitrary rotation are rejected', () => {
  assert.throws(() => pose.createTransform(0, 100, 320, 240));
  assert.throws(() => pose.createTransform(100, 100, 320, 240, { rotation: 45 }));
});
test('DPR affects backing resolution once, never CSS landmark coordinates', () => {
  const { page, node, c } = setup();
  assert.equal(node.width, 960);
  assert.equal(node.height, 840);
  assert.deepEqual(c.calls[0], ['scale', 3, 3]);
  const t = pose.draw(page, [], false, false, 320, 280, 480, 640);
  near(t.point({ x: 0.5, y: 0.5 }).x, 160);
  near(t.point({ x: 0.5, y: 0.5 }).y, 140);
});
test('camera callback makes owned RGBA bytes including views with an offset', () => {
  const sdk = new Uint8Array(20);
  sdk.fill(7);
  const owned = pose.copyRGBAFrame({ width: 2, height: 2, data: sdk.subarray(4, 20) });
  sdk.fill(99);
  assert.equal(owned.data.byteLength, 16);
  assert.deepEqual([...new Uint8Array(owned.data)], Array(16).fill(7));
  assert.throws(() => pose.copyRGBAFrame({ width: 2, height: 3, data: sdk }));
});
test('empty or invalid pose still paints the exact analyzed frame', () => {
  const env = setup(),
    raw = new Uint8Array(4 * 2 * 4);
  raw[0] = 123;
  pose.draw(env.page, [], false, false, 320, 280, 4, 2, { data: raw, fit: 'cover' });
  assert.equal(env.source.getContext('2d').pixels[0], 123);
  assert.equal(env.c.calls.filter((call) => call[0] === 'image').length, 1);
  assert.equal(env.c.calls.filter((call) => call[0] === 'arc').length, 0);
  raw[0] = 42;
  pose.draw(env.page, [], false, true, 320, 280, 4, 2, { data: raw, fit: 'cover' });
  assert.equal(env.source.getContext('2d').pixels[0], 42);
  assert.equal(env.c.calls.filter((call) => call[0] === 'image').length, 2);
});
test('mirrored background pixels and visible joints use the same transform', () => {
  const env = setup(),
    points = [{ x: 0.2, y: 0.7, visibility: 0.9 }];
  const t = pose.draw(env.page, points, true, true, 320, 280, 4, 2, {
    data: new Uint8Array(32),
    fit: 'cover',
  });
  const arc = env.c.calls.find((call) => call[0] === 'arc'),
    p = t.point(points[0]);
  near(arc[1], p.x);
  near(arc[2], p.y);
  assert.deepEqual(env.c.matrix, t.matrix);
});
test('offscreen initialization failure does not publish a half-initialized renderer', () => {
  const env = setup();
  wx.createOffscreenCanvas = () => ({ getContext: () => null });
  assert.throws(
    () => pose.draw(env.page, [], false, false, 320, 280, 2, 2, { data: new Uint8Array(16) }),
    /RGBA/
  );
  assert.equal(env.page._poseCanvas.source, null);
  assert.equal(env.page._poseCanvas.imageData, null);
});
test('native draw failure always restores the canvas transform stack', () => {
  const env = setup();
  env.c.throwImage = true;
  assert.throws(
    () => pose.draw(env.page, [], false, false, 320, 280, 2, 2, { data: new Uint8Array(16) }),
    /native draw/
  );
  assert.deepEqual(env.c.calls.at(-1), ['restore']);
  pose.release(env.page);
  assert.equal(env.page._poseCanvas, null);
});
test('real capture cannot fall back to a bone-only overlay over undocumented native crop', () => {
  global.wx = {
    createCanvasContext: () => {
      throw Error('must not use legacy path');
    },
  };
  assert.throws(
    () => pose.draw({}, [], false, false, 320, 280, 2, 2, { data: new Uint8Array(16) }),
    /预览尚未就绪/
  );
});
test('train camera pipeline preserves original dimensions and owns the frame; mirror redraw is joint', async () => {
  const api = require('../utils/api'),
    saved = { request: api.request, pauseCapture: api.pauseCapture };
  let definition, requested, resolver;
  global.Page = (x) => (definition = x);
  global.getApp = () => ({ globalData: {} });
  delete require.cache[require.resolve('../pages/train/train')];
  require('../pages/train/train');
  const p = { ...definition, data: JSON.parse(JSON.stringify(definition.data)) };
  p.setData = function (value, callback) {
    Object.assign(this.data, value);
    if (callback) callback();
  };
  api.request = async (path, method, body) => {
    if (path.endsWith('/frames')) {
      requested = body;
      return new Promise((resolve) => (resolver = resolve));
    }
    if (path === '/api/health') return { pose_available: true };
    if (path === '/api/calibrations?exercise=squat&view=side') return { items: [] };
    return {};
  };
  api.pauseCapture = () => {};
  p.onLoad({ exercise: 'squat' });
  const env = setup();
  p._poseCanvas = env.page._poseCanvas;
  p._canvasWidth = 320;
  p._canvasHeight = 280;
  p.setData({ source: 'camera', active: true, sessionId: 'test', cameraOn: true });
  p._processed = 0;
  p._lastCapture = 0;
  const raw = new Uint8Array(480 * 640 * 4);
  raw[0] = 83;
  p.onCameraFrame({ width: 480, height: 640, data: raw.buffer });
  raw[0] = 0;
  assert.equal(requested.width, 480);
  assert.equal(requested.height, 640);
  assert.equal(new Uint8Array(requested.data)[0], 83);
  resolver({ quality: { valid: false, reason: '无人' }, landmarks: [], phase: 'READY' });
  while (p._inflight) await new Promise((r) => setTimeout(r, 1));
  assert.equal(env.source.getContext('2d').pixels[0], 83);
  assert.equal(p.data.previewReady, true);
  assert.equal(p.data.mirror, false);
  p.toggleMirror();
  assert.equal(p.data.mirror, true);
  assert.ok(env.c.matrix[0] < 0);
  p.cleanup();
  api.request = saved.request;
  api.pauseCapture = saved.pauseCapture;
});
test('switching cameras closes capture and ignores a late old-camera result', async () => {
  const api = require('../utils/api'),
    saved = { request: api.request, pauseCapture: api.pauseCapture };
  let definition,
    resolver,
    pauses = 0;
  global.Page = (x) => (definition = x);
  delete require.cache[require.resolve('../pages/train/train')];
  require('../pages/train/train');
  const p = { ...definition, data: JSON.parse(JSON.stringify(definition.data)) };
  p.setData = function (value, callback) {
    Object.assign(this.data, value);
    if (callback) callback();
  };
  api.request = async (path) =>
    path.endsWith('/frames')
      ? new Promise((resolve) => (resolver = resolve))
      : path.includes('/calibrations')
        ? { items: [] }
        : { pose_available: true };
  api.pauseCapture = () => pauses++;
  p.onLoad({ exercise: 'squat' });
  const env = setup();
  p._poseCanvas = env.page._poseCanvas;
  p.setData({ source: 'camera', active: true, sessionId: 'test', cameraOn: true });
  p._processed = 0;
  p._lastCapture = 0;
  p.onCameraFrame({ width: 2, height: 2, data: new Uint8Array(16) });
  const flip = p.flip();
  resolver({ quality: { valid: true }, landmarks: [], phase: 'OLD_CAMERA' });
  await flip;
  assert.equal(pauses, 1);
  assert.equal(p.data.device, 'front');
  assert.equal(p.data.previewReady, false);
  assert.equal(p.data.cameraOn, true);
  assert.equal(p._processed, 0);
  assert.equal(env.c.calls.filter((call) => call[0] === 'image').length, 0);
  p.cleanup();
  api.request = saved.request;
  api.pauseCapture = saved.pauseCapture;
});
test('camera resume waits for old frame settlement and cancellation cannot reopen a hidden page', async () => {
  let definition;
  global.Page = (x) => (definition = x);
  delete require.cache[require.resolve('../pages/train/train')];
  require('../pages/train/train');
  const p = {
    ...definition,
    data: { ...definition.data, source: 'camera', active: true, paused: true, cameraOn: false },
  };
  p.setData = function (value, callback) {
    Object.assign(this.data, value);
    if (callback) callback();
  };
  p._cameraEpoch = 3;
  p._closed = false;
  p._inflight = true;
  const resume = p.resume();
  assert.equal(p.data.cameraOn, false);
  p._cameraEpoch++;
  p.data.paused = true;
  p._inflight = false;
  await resume;
  assert.equal(p.data.cameraOn, false);
  p.data.paused = true;
  await p.resume();
  assert.equal(p.data.cameraOn, true);
});
test('camera quality panel explains count eligibility and weakest required joint', async () => {
  let definition;
  const api = require('../utils/api'),
    saved = api.request;
  global.Page = (x) => (definition = x);
  delete require.cache[require.resolve('../pages/train/train')];
  require('../pages/train/train');
  const p = {
    ...definition,
    data: { ...definition.data, source: 'camera', active: true, sessionId: 'test' },
  };
  p.setData = function (value, callback) {
    Object.assign(this.data, value);
    if (callback) callback();
  };
  p._cameraEpoch = 1;
  p._processed = 0;
  const env = setup();
  p._poseCanvas = env.page._poseCanvas;
  p._canvasWidth = 320;
  p._canvasHeight = 280;
  api.request = async () => ({
    quality: { valid: true, minimum_score: 0.56, score: 0.92 },
    landmarks: [],
    phase: 'BOTTOM',
    counting: {
      message: '已达到计数幅度，请完整起身',
      angle: 125.4,
      thresholds: { ready: 162, bottom: 128 },
    },
  });
  await p.sendFrame(
    { frame_id: 1, timestamp: 1, width: 2, height: 2, data: new Uint8Array(16) },
    1
  );
  assert.equal(p.data.confidence, '56%');
  assert.equal(p.data.confidenceLabel, '最弱关键点可见度');
  assert.equal(p.data.countReason, '已达到计数幅度，请完整起身');
  assert.equal(p.data.countAngle, 125);
  assert.equal(p.data.countReady, 162);
  p.cleanup();
  api.request = saved;
});

test('frontal squat displacement proxy is never presented as a knee angle in degrees', () => {
  const template = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../pages/train/train.wxml'),
    'utf8'
  );
  const match = template.match(/<view wx:if="\{\{([^}]+)\}\}" class="count-angle">/);
  assert.ok(match, 'angle row has explicit applicability guard');
  const visible = Function(
    'qualityValid',
    'view',
    'exercise',
    'countAngle',
    'return (' + match[1] + ')'
  );
  assert.equal(visible(true, 'front', 'squat', 125), false);
  assert.equal(visible(true, 'side', 'squat', 125), true);
  assert.equal(visible(true, 'side', 'pushup', 125), true);
  assert.equal(visible(true, 'side', 'plank', 125), false);
});
test('Canvas 2D uses a layout wrapper and never covers the status/caption DOM', () => {
  const fs = require('node:fs'),
    path = require('node:path'),
    template = fs.readFileSync(path.join(__dirname, '../pages/train/train.wxml'), 'utf8'),
    css = fs.readFileSync(path.join(__dirname, '../pages/train/train.wxss'), 'utf8');
  const canvas = template.match(/<canvas\b[^>]*>/)[0];
  assert.ok(!canvas.includes('canvas-id='), '2D node has no legacy native canvas identifier');
  assert.ok(
    !canvas.includes('opacity'),
    'empty pixels are transparent without moving native visibility layers'
  );
  const stack = [];
  let outsideStatus = 0,
    wrappedCanvas = 0;
  for (const match of template.matchAll(/<\/?(?:view|canvas)\b[^>]*>/g)) {
    const tag = match[0];
    if (tag.startsWith('</')) {
      stack.pop();
      continue;
    }
    const classes = (tag.match(/class="([^"]*)"/) || [])[1] || '';
    if (classes === 'capture-status' || classes === 'capture-caption') {
      assert.ok(!stack.includes('capture'));
      outsideStatus++;
    }
    if (tag.startsWith('<canvas')) {
      assert.ok(stack.includes('skeleton-layer'));
      wrappedCanvas++;
    }
    if (!tag.endsWith('/>')) stack.push(classes);
  }
  assert.equal(outsideStatus, 2);
  assert.equal(wrappedCanvas, 1);
  const block = css.match(/\.skeleton\{([^}]+)\}/)[1];
  assert.ok(block.includes('display:block'));
  assert.ok(!block.includes('position:absolute'));
});
test('each page visibility cycle mounts a fresh Canvas 2D identifier and releases the old node', async () => {
  let definition;
  global.Page = (value) => (definition = value);
  delete require.cache[require.resolve('../pages/train/train')];
  require('../pages/train/train');
  const make = () => {
    const p = {
      ...definition,
      data: JSON.parse(JSON.stringify(definition.data)),
      _closed: false,
      _visible: true,
      _previewEpoch: 0,
    };
    p.setData = function (value, cb) {
      Object.assign(this.data, value);
      if (cb) cb();
    };
    return p;
  };
  const selectors = [],
    nodes = [];
  global.wx = {
    nextTick: (callback) => queueMicrotask(callback),
    getWindowInfo: () => ({ pixelRatio: 2 }),
    createSelectorQuery: () => {
      let selected;
      return {
        in() {
          return this;
        },
        select(id) {
          selected = id;
          selectors.push(id);
          return this;
        },
        fields() {
          return this;
        },
        exec(callback) {
          const node = { getContext: () => context() };
          nodes.push(node);
          callback([{ node, width: 356, height: 312 }]);
        },
      };
    },
  };
  const page = make();
  assert.equal(page.data.previewMounted, false);
  await page.mountPreview();
  const first = page.data.previewCanvasId;
  assert.equal(page._poseCanvas.node, nodes[0]);
  page.onHide();
  assert.equal(page.data.previewMounted, false);
  assert.equal(page._poseCanvas, null);
  page._visible = true;
  await page.mountPreview();
  assert.notEqual(page.data.previewCanvasId, first);
  assert.equal(page._poseCanvas.node, nodes[1]);
  assert.deepEqual(selectors, ['#' + first, '#' + page.data.previewCanvasId]);
  const second = make();
  await second.mountPreview();
  assert.notEqual(second.data.previewCanvasId, page.data.previewCanvasId);
  page.cleanup();
  second.cleanup();
});
test('a late selector callback from a hidden page cannot attach or resurrect its native canvas', async () => {
  let definition, deliver;
  global.Page = (value) => (definition = value);
  delete require.cache[require.resolve('../pages/train/train')];
  require('../pages/train/train');
  const page = {
    ...definition,
    data: JSON.parse(JSON.stringify(definition.data)),
    _closed: false,
    _visible: true,
    _previewEpoch: 0,
  };
  page.setData = function (value, cb) {
    Object.assign(this.data, value);
    if (cb) cb();
  };
  global.wx = {
    nextTick: (callback) => queueMicrotask(callback),
    createSelectorQuery: () => ({
      in() {
        return this;
      },
      select() {
        return this;
      },
      fields() {
        return this;
      },
      exec(callback) {
        deliver = callback;
      },
    }),
  };
  const mounting = page.mountPreview();
  await Promise.resolve();
  assert.ok(deliver);
  page.onHide();
  deliver([{ node: { getContext: () => context() }, width: 356, height: 312 }]);
  assert.equal(await mounting, false);
  assert.equal(page.data.previewMounted, false);
  assert.equal(page._poseCanvas, null);
  assert.equal(await page.mountPreview(), false);
});
function compatibilityPage() {
  let definition;
  global.Page = (value) => (definition = value);
  delete require.cache[require.resolve('../pages/train/train')];
  require('../pages/train/train');
  return {
    ...definition,
    data: { ...definition.data, previewMounted: true, previewCanvasId: 'instance-1' },
    _visible: true,
    _closed: false,
    _previewEpoch: 1,
    _pageScrollTop: 70,
    redrawPreview() {
      this.redrawn = true;
    },
  };
}
test('DevTools compositor refresh nudges one pixel and restores actual viewport position', async () => {
  const page = compatibilityPage(),
    calls = [];
  global.wx = {
    getDeviceInfo: () => ({ platform: 'devtools' }),
    createSelectorQuery: () => ({
      selectViewport() {
        return this;
      },
      scrollOffset() {
        return this;
      },
      exec: (callback) => callback([{ scrollTop: 237 }]),
    }),
    pageScrollTo: (options) => {
      calls.push({ top: options.scrollTop, duration: options.duration });
      options.success();
    },
  };
  assert.equal(await page.refreshPreviewLayout(1, 'instance-1'), true);
  assert.deepEqual(calls, [
    { top: 236, duration: 0 },
    { top: 237, duration: 0 },
  ]);
  assert.equal(page._pageScrollTop, 237);
  assert.equal(page.redrawn, true);
});
test('DevTools top-of-page refresh restores zero; physical iOS and Android never scroll', async () => {
  for (const platform of ['devtools', 'ios', 'android']) {
    const page = compatibilityPage(),
      calls = [];
    page._pageScrollTop = 0;
    global.wx = {
      getDeviceInfo: () => ({ platform }),
      pageScrollTo: (options) => {
        calls.push(options.scrollTop);
        options.success();
      },
    };
    await page.refreshPreviewLayout(1, 'instance-1');
    assert.deepEqual(calls, platform === 'devtools' ? [1, 0] : []);
  }
});
test('a hidden or unloaded page does not perform the delayed restore scroll', async () => {
  for (const flag of ['_visible', '_closed']) {
    const page = compatibilityPage(),
      calls = [];
    let finish;
    global.wx = {
      getDeviceInfo: () => ({ platform: 'devtools' }),
      pageScrollTo: (options) => {
        calls.push(options.scrollTop);
        finish = options.success;
      },
    };
    const pending = page.refreshPreviewLayout(1, 'instance-1');
    assert.deepEqual(calls, [69]);
    page[flag] = flag === '_closed';
    finish();
    assert.equal(await pending, false);
    assert.deepEqual(calls, [69]);
  }
});
test('stale Canvas identity and another foreground page prevent compatibility scroll', async () => {
  const page = compatibilityPage(),
    calls = [];
  global.wx = {
    getDeviceInfo: () => ({ platform: 'devtools' }),
    pageScrollTo: (options) => calls.push(options.scrollTop),
  };
  assert.equal(await page.refreshPreviewLayout(0, 'instance-1'), false);
  assert.equal(await page.refreshPreviewLayout(1, 'old-instance'), false);
  global.getCurrentPages = () => [{}];
  assert.equal(await page.refreshPreviewLayout(1, 'instance-1'), false);
  delete global.getCurrentPages;
  assert.deepEqual(calls, []);
});
test('DevTools refresh settles on failure and on complete-only callbacks', async () => {
  for (const outcome of ['fail', 'complete']) {
    const page = compatibilityPage(),
      calls = [];
    global.wx = {
      getDeviceInfo: () => ({ platform: 'devtools' }),
      pageScrollTo: (options) => {
        calls.push(options.scrollTop);
        if (outcome === 'fail') options.fail();
        else options.complete({ errMsg: 'pageScrollTo:ok' });
      },
    };
    assert.equal(await page.refreshPreviewLayout(1, 'instance-1'), outcome === 'complete');
    assert.equal(calls.length, outcome === 'fail' ? 1 : 2);
  }
});
