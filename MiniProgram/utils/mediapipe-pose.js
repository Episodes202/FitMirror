/* Device-only MediaPipe Pose landmark models (ONNX) via wx.createInferenceSession.
 * No HTTP, no server fallback. Two variants ship as raw .bin chunks in
 * subpackages (see tools/mediapipe-onnx/build_model.py): 'heavy' (default, most
 * accurate) and 'lite' (faster, fallback). Each model is assembled once into
 * USER_DATA_PATH and checked by MD5.
 * No person detector: the first frame is a full-frame square crop refined once,
 * later frames crop around the previous pose's auxiliary hip-centre (33) and
 * body-scale (34) points, the same way MediaPipe tracks between frames.
 * https://developers.weixin.qq.com/miniprogram/dev/api/ai/inference/wx.createInferenceSession.html
 */
'use strict';
const { MODELS, LOADERS } = require('./mediapipe-model');
const DEFAULT_VARIANT = 'heavy';
const POSE_SOURCES = { heavy: 'mediapipe-pose-heavy-onnx', lite: 'mediapipe-pose-lite-onnx' };
const POSE_SOURCE = POSE_SOURCES[DEFAULT_VARIANT];
const MIN_SDK = '2.30.0';
const SIZE = 256,
  ROI_SCALE = 1.25,
  MIN_SCORE = 0.5,
  MIN_ROI = 48;
const ERROR_UNSUPPORTED =
  '当前微信或设备不支持端侧模型推理（需要基础库 2.30.0 及以上）。可在训练页切换为“微信 VisionKit”识别，本地样例、记录和报告仍可离线使用。';
function variantOf(options) {
  const v = options && options.variant;
  return Object.prototype.hasOwnProperty.call(MODELS, v) ? v : DEFAULT_VARIANT;
}
function versionAtLeast(actual, minimum) {
  const a = String(actual).split('.').map(Number),
    b = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}
function capability(variant = DEFAULT_VARIANT) {
  if (typeof wx === 'undefined' || typeof wx.createInferenceSession !== 'function')
    return { supported: false, reason: ERROR_UNSUPPORTED };
  try {
    const app = wx.getAppBaseInfo
      ? wx.getAppBaseInfo()
      : wx.getSystemInfoSync
        ? wx.getSystemInfoSync()
        : {};
    if (app.SDKVersion && !versionAtLeast(app.SDKVersion, MIN_SDK))
      return { supported: false, reason: ERROR_UNSUPPORTED };
  } catch (_) {
    /* Session creation is the authoritative check. */
  }
  return {
    supported: true,
    reason: 'MediaPipe 端侧姿态模型，画面不离开手机',
    pose_source: POSE_SOURCES[variant],
  };
}
function supported(variant) {
  return capability(variant).supported;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function nativeDigest(fs, path) {
  if (typeof fs.getFileInfo !== 'function') return Promise.resolve(null);
  return new Promise((resolve) =>
    fs.getFileInfo({
      filePath: path,
      digestAlgorithm: 'md5',
      success: (r) => resolve(r.digest ? String(r.digest).toLowerCase() : null),
      fail: () => resolve(null),
    })
  );
}
// A mini program downloads a subpackage when one of its JS files is
// require.async'ed; each chunk subpackage has an index.js for that.
async function loadSubpackage(name, loaders = LOADERS) {
  const load = loaders && loaders[name];
  if (typeof load !== 'function')
    throw new Error('缺少模型分包 ' + name + ' 的加载入口，请重新构建小程序');
  try {
    await load();
  } catch (error) {
    throw new Error(
      '模型分包下载失败（' +
        String((error && (error.errMsg || error.message)) || error) +
        '），请检查网络后重试'
    );
  }
}
// Each chunk is the data segment of a tiny WebAssembly module: phones cannot
// read subpackage files through FileSystemManager, but WXWebAssembly can
// instantiate a .wasm from a loaded subpackage; its exported memory holds the bytes.
async function readChunk(chunk, fs) {
  const errors = [];
  const wasm = typeof WXWebAssembly !== 'undefined' ? WXWebAssembly : null;
  if (wasm && typeof wasm.instantiate === 'function') {
    for (const path of ['/' + chunk.file, chunk.file]) {
      try {
        const result = await wasm.instantiate(path, {});
        const memory = (result.instance || result).exports.m;
        return new Uint8Array(memory.buffer.slice(0, chunk.bytes));
      } catch (error) {
        errors.push(
          'WXWebAssembly ' +
            path +
            ': ' +
            String((error && (error.errMsg || error.message)) || error)
        );
      }
    }
  } else errors.push('WXWebAssembly 不可用');
  // Simulator / platforms where code-package files are readable: the data is the file's tail.
  for (const path of [chunk.file, '/' + chunk.file]) {
    try {
      const bytes = new Uint8Array(fs.readFileSync(path));
      return bytes.slice(chunk.offset || 0, (chunk.offset || 0) + chunk.bytes);
    } catch (error) {
      errors.push(
        'readFileSync ' + path + ': ' + String((error && (error.errMsg || error.message)) || error)
      );
    }
  }
  throw new Error('无法读取模型分包 ' + chunk.root + '（' + errors.join('；') + '）');
}
function chunkReaders(manifest, fs) {
  return manifest.chunks.map(
    (chunk) => () => loadSubpackage(chunk.name).then(() => readChunk(chunk, fs))
  );
}
function modelPath(dir, manifest) {
  return dir + '/fitmirror-pose-' + manifest.version + '.onnx';
}
// Remove model files left by earlier app versions (each is several MB of the 200 MB user quota).
function removeStale(fs, dir) {
  if (typeof fs.readdirSync !== 'function') return;
  const keep = new Set(Object.keys(MODELS).map((v) => modelPath('', MODELS[v]).slice(1)));
  try {
    fs.readdirSync(dir).forEach((name) => {
      const base = name.replace(/\.json$/, '');
      if (name.startsWith('fitmirror-pose-') && !keep.has(base)) {
        try {
          fs.unlinkSync(dir + '/' + name);
        } catch (_) {}
      }
    });
  } catch (_) {}
}
// Reassemble the subpackage chunks once; later sessions reuse the verified file.
async function ensureModelFile(options = {}) {
  const fs = options.fs || wx.getFileSystemManager(),
    dir = options.dir || wx.env.USER_DATA_PATH;
  const manifest = options.manifest || MODELS[variantOf(options)],
    readers = options.readers || chunkReaders(manifest, fs);
  const path = modelPath(dir, manifest),
    marker = path + '.json';
  try {
    const saved = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (
      saved.md5 === manifest.md5 &&
      saved.bytes === manifest.bytes &&
      fs.statSync(path).size === manifest.bytes
    )
      return path;
  } catch (_) {
    /* Missing or stale: rebuild below. */
  }
  removeStale(fs, dir);
  // Fetch all chunk subpackages concurrently.
  const parts = await Promise.all(readers.map((read) => read()));
  const bytes = new Uint8Array(manifest.bytes);
  let offset = 0;
  parts.forEach((part, i) => {
    const view = part instanceof Uint8Array ? part : new Uint8Array(part || []);
    const expected =
      manifest.chunks && manifest.chunks[i] ? manifest.chunks[i].bytes : view.byteLength;
    if (view.byteLength !== expected || offset + view.byteLength > manifest.bytes)
      throw new Error('MediaPipe 模型分包内容无效，请重新打开小程序');
    bytes.set(view, offset);
    offset += view.byteLength;
  });
  if (offset !== manifest.bytes) throw new Error('MediaPipe 模型校验失败，请重新打开小程序');
  fs.writeFileSync(path, bytes.buffer);
  const digest = await nativeDigest(fs, path);
  if (digest ? digest !== manifest.md5 : crc32(bytes) !== manifest.crc32) {
    try {
      fs.unlinkSync(path);
    } catch (_) {}
    throw new Error('MediaPipe 模型校验失败，请重新打开小程序');
  }
  fs.writeFileSync(
    marker,
    JSON.stringify({ md5: manifest.md5, bytes: manifest.bytes, version: manifest.version }),
    'utf8'
  );
  return path;
}

// One inference session per model per app run: WeChat converts the model on
// every load, so pauses, camera switches and new trainings reuse it. Only one
// model stays loaded; preparing the other releases it to save memory.
const sessions = {},
  preparing = {};
function loadSession(variant, path, timeoutMs) {
  if (sessions[variant]) return sessions[variant];
  const attempt = (allowNPU) =>
    new Promise((resolve, reject) => {
      let session = null;
      const timer = setTimeout(() => {
        try {
          session && session.destroy();
        } catch (_) {}
        reject(new Error('MediaPipe 模型加载超时，请重新开始'));
      }, timeoutMs);
      try {
        // precisionLevel 1: fp16 storage and compute, approximate math. The NPU
        // (iOS only) is tried first and falls back to CPU if it cannot load.
        session = wx.createInferenceSession({
          model: path,
          precisionLevel: 1,
          allowNPU,
          allowQuantize: false,
        });
        session.onLoad(() => {
          clearTimeout(timer);
          resolve(session);
        });
        session.onError((error) => {
          clearTimeout(timer);
          try {
            session.destroy();
          } catch (_) {}
          reject(
            new Error(
              'MediaPipe 模型不可用（' +
                String((error && (error.errMsg || error.errCode)) || error) +
                '）'
            )
          );
        });
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  const pending = attempt(true).catch(() => attempt(false));
  sessions[variant] = pending;
  pending.catch(() => {
    if (sessions[variant] === pending) delete sessions[variant];
  });
  return pending;
}
function releaseSession(variant) {
  (variant ? [variant] : Object.keys(sessions)).forEach((v) => {
    const pending = sessions[v];
    delete sessions[v];
    delete preparing[v];
    if (pending)
      pending.then(
        (session) => {
          try {
            session.destroy();
          } catch (_) {}
        },
        () => {}
      );
  });
}
// Model file + loaded session; memoized so early warm-up and training share it.
function prepare(options = {}) {
  const variant = variantOf(options);
  Object.keys(sessions)
    .filter((v) => v !== variant)
    .forEach(releaseSession);
  if (!preparing[variant]) {
    const pending = ensureModelFile(Object.assign({}, options, { variant })).then((path) =>
      loadSession(variant, path, options.loadTimeoutMs || 45000)
    );
    preparing[variant] = pending;
    pending.catch(() => {
      if (preparing[variant] === pending) delete preparing[variant];
    });
  }
  return preparing[variant];
}

function rgbaBytes(data) {
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data && typeof data.byteLength === 'number') return new Uint8Array(data);
  throw new Error('相机未提供 RGBA 像素数据');
}
// Rotated square crop -> NHWC float32 [0,1], bilinear, zero outside the frame.
// Crop pixel (u,v) maps to centre + R(rotation) * ((u,v) + .5 - SIZE/2) * size/SIZE.
function cropTensor(rgba, width, height, roi, out = new Float32Array(SIZE * SIZE * 3)) {
  const k = roi.size / SIZE,
    c = Math.cos(roi.rotation) * k,
    s = Math.sin(roi.rotation) * k,
    h = SIZE / 2 - 0.5;
  let o = 0;
  for (let v = 0; v < SIZE; v++) {
    const dv = v - h;
    let x = roi.cx - s * dv - c * h - 0.5,
      y = roi.cy + c * dv - s * h - 0.5;
    for (let u = 0; u < SIZE; u++, x += c, y += s, o += 3) {
      const x0 = Math.floor(x),
        y0 = Math.floor(y),
        fx = x - x0,
        fy = y - y0;
      let r = 0,
        g = 0,
        b = 0;
      for (let j = 0; j < 4; j++) {
        const xx = x0 + (j & 1),
          yy = y0 + (j >> 1);
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const w = (j & 1 ? fx : 1 - fx) * (j >> 1 ? fy : 1 - fy),
          i = (yy * width + xx) * 4;
        r += rgba[i] * w;
        g += rgba[i + 1] * w;
        b += rgba[i + 2] * w;
      }
      out[o] = r / 255;
      out[o + 1] = g / 255;
      out[o + 2] = b / 255;
    }
  }
  return out;
}
// Native crop: the same rotated square via OffscreenCanvas drawImage, which
// replaces ~800k JS operations per frame. Canvas setTransform maps source ->
// crop: crop = R(-rotation) * (source - centre) * SIZE/size + SIZE/2.
class CanvasCropper {
  constructor() {
    this.target = wx.createOffscreenCanvas({ type: '2d', width: SIZE, height: SIZE });
    this.target.width = SIZE;
    this.target.height = SIZE;
    this.context = this.target.getContext('2d');
    this.source = null;
    this.sourceContext = null;
    this.imageData = null;
    if (
      !this.context ||
      typeof this.context.getImageData !== 'function' ||
      typeof this.context.setTransform !== 'function'
    )
      throw new Error('canvas_crop_unsupported');
  }
  crop(rgba, width, height, roi) {
    if (!this.source || this.source.width !== width || this.source.height !== height) {
      this.source = wx.createOffscreenCanvas({ type: '2d', width, height });
      this.source.width = width;
      this.source.height = height;
      this.sourceContext = this.source.getContext('2d');
      this.imageData = this.sourceContext.createImageData(width, height);
    }
    this.imageData.data.set(rgba);
    this.sourceContext.putImageData(this.imageData, 0, 0);
    const c = this.context,
      k = SIZE / roi.size,
      cos = Math.cos(roi.rotation) * k,
      sin = Math.sin(roi.rotation) * k;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#000';
    c.fillRect(0, 0, SIZE, SIZE);
    c.setTransform(
      cos,
      -sin,
      sin,
      cos,
      SIZE / 2 - cos * roi.cx - sin * roi.cy,
      SIZE / 2 + sin * roi.cx - cos * roi.cy
    );
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.drawImage(this.source, 0, 0);
    return c.getImageData(0, 0, SIZE, SIZE).data;
  }
}
function createCropper() {
  if (typeof wx === 'undefined' || typeof wx.createOffscreenCanvas !== 'function') return null;
  try {
    return new CanvasCropper();
  } catch (_) {
    return null;
  }
}
const INV255 = 1 / 255;
function rgbaToTensor(rgba, out) {
  for (let i = 0, o = 0, n = SIZE * SIZE * 4; i < n; i += 4, o += 3) {
    out[o] = rgba[i] * INV255;
    out[o + 1] = rgba[i + 1] * INV255;
    out[o + 2] = rgba[i + 2] * INV255;
  }
  return out;
}
function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}
// Model output [1,195] = 39 x (x,y,z,visibility,presence) in crop pixels/logits.
function decodeLandmarks(raw, width, height, roi) {
  const k = roi.size / SIZE,
    c = Math.cos(roi.rotation),
    s = Math.sin(roi.rotation),
    points = [];
  for (let i = 0; i < 39; i++) {
    const u = raw[i * 5] - SIZE / 2,
      v = raw[i * 5 + 1] - SIZE / 2;
    points.push({
      px: roi.cx + (c * u - s * v) * k,
      py: roi.cy + (s * u + c * v) * k,
      z: (raw[i * 5 + 2] * k) / width,
      visibility: sigmoid(raw[i * 5 + 3]),
      presence: sigmoid(raw[i * 5 + 4]),
    });
  }
  return points;
}
function roiFromPoints(points) {
  const hip = points[33],
    body = points[34];
  let rotation = Math.PI / 2 - Math.atan2(-(body.py - hip.py), body.px - hip.px);
  rotation = ((((rotation + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  return {
    cx: hip.px,
    cy: hip.py,
    size: 2 * Math.hypot(body.px - hip.px, body.py - hip.py) * ROI_SCALE,
    rotation,
  };
}
// Port of MediaPipe's pose_landmark_filtering: One Euro filters on pixel
// coordinates with velocity scaled by object size (LandmarksSmoothingCalculator)
// and a low-pass on visibility. Without it the lite model's per-frame noise is
// drawn directly and feeds back into the next crop.
// https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/modules/pose_landmark/pose_landmark_filtering.pbtxt
class LowPass {
  constructor() {
    this.has = false;
    this.raw = 0;
    this.stored = 0;
  }
  apply(value, alpha) {
    this.stored = this.has ? alpha * value + (1 - alpha) * this.stored : value;
    this.raw = value;
    this.has = true;
    return this.stored;
  }
}
class OneEuro {
  constructor(minCutoff, beta, derivateCutoff) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.derivateCutoff = derivateCutoff;
    this.frequency = 30;
    this.last = null;
    this.x = new LowPass();
    this.dx = new LowPass();
  }
  alpha(cutoff) {
    const te = 1 / this.frequency,
      tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / te);
  }
  apply(time, scale, value) {
    if (this.last !== null) {
      if (time <= this.last) return value;
      this.frequency = 1 / (time - this.last);
    }
    this.last = time;
    const derivative = this.x.has ? (value - this.x.raw) * scale * this.frequency : 0;
    const smoothed = this.dx.apply(derivative, this.alpha(this.derivateCutoff));
    return this.x.apply(value, this.alpha(this.minCutoff + this.beta * Math.abs(smoothed)));
  }
}
class LandmarkSmoother {
  constructor(count, minCutoff, beta, derivateCutoff = 1, visibilityAlpha = 0.1) {
    this.filters = Array.from({ length: count }, () =>
      [0, 1, 2].map(() => new OneEuro(minCutoff, beta, derivateCutoff))
    );
    this.visibility = Array.from({ length: count }, () => [new LowPass(), new LowPass()]);
    this.visibilityAlpha = visibilityAlpha;
  }
  // points: {px,py,z (normalized by width),visibility,presence}; time in seconds.
  apply(points, time, width) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    points.forEach((p) => {
      minX = Math.min(minX, p.px);
      maxX = Math.max(maxX, p.px);
      minY = Math.min(minY, p.py);
      maxY = Math.max(maxY, p.py);
    });
    const objectScale = (maxX - minX + (maxY - minY)) / 2;
    if (!(objectScale > 1e-6)) return points;
    const scale = 1 / objectScale;
    return points.map((p, i) => {
      const [fx, fy, fz] = this.filters[i],
        [vis, pres] = this.visibility[i];
      return {
        px: fx.apply(time, scale, p.px),
        py: fy.apply(time, scale, p.py),
        z: fz.apply(time, scale, p.z * width) / width,
        visibility: vis.apply(p.visibility, this.visibilityAlpha),
        presence: pres.apply(p.presence, this.visibilityAlpha),
      };
    });
  }
}
// Landmarks use beta 10 instead of MediaPipe's 80: that value targets 30 FPS
// and the full models; at 10-15 FPS the lite model's ~1% wrist jitter reads as
// motion and is barely damped (jitter x0.6-0.75). Beta 10 damps it to x0.25-0.3
// with ~5 px lag at 300 px/s (tests/pose-onnx). Aux (crop) points keep MediaPipe's.
function createSmoothers() {
  return { landmarks: new LandmarkSmoother(33, 0.05, 10), aux: new LandmarkSmoother(2, 0.01, 10) };
}
function bootstrapRoi(width, height) {
  return { cx: width / 2, cy: height / 2, size: Math.max(width, height), rotation: 0 };
}
function outputArray(outputs, name, length) {
  let tensor = outputs && outputs[name];
  if (!tensor)
    tensor = Object.keys(outputs || {})
      .map((key) => outputs[key])
      .find((t) => t && t.data && t.data.byteLength === length * 4);
  if (!tensor || !tensor.data) throw new Error('MediaPipe 模型输出缺失');
  return new Float32Array(tensor.data.slice ? tensor.data.slice(0) : tensor.data);
}

class MediaPipePoseEstimator {
  constructor(options = {}) {
    this.closed = false;
    this.pending = false;
    this.session = null;
    this.lastReason = '';
    this.roi = null;
    this.lastTiming = null;
    this.smoothers = null;
    this.lastTime = null;
    this.timeoutMs = options.timeoutMs || 15000;
    this.options = options;
    this._ready = null;
    this.variant = variantOf(options);
    this.manifest = options.manifest || MODELS[this.variant];
    this.input = new Float32Array(SIZE * SIZE * 3);
    this.cropper = undefined;
  }
  ready() {
    if (this.closed) return Promise.reject(new Error('端侧人体检测已关闭'));
    if (this._ready) return this._ready;
    const cap = this.options.capability || capability(this.variant);
    if (!cap.supported) return Promise.reject(new Error(cap.reason));
    this._ready = prepare(Object.assign({}, this.options, { variant: this.variant })).then(
      (session) => {
        if (this.closed) throw new Error('端侧人体检测已关闭');
        this.session = session;
      }
    );
    this._ready.catch(() => {
      this._ready = null;
    });
    return this._ready;
  }
  crop(rgba, width, height, roi) {
    if (this.cropper === undefined)
      this.cropper = this.options.cropper !== undefined ? this.options.cropper : createCropper();
    if (this.cropper) {
      try {
        return rgbaToTensor(this.cropper.crop(rgba, width, height, roi), this.input);
      } catch (_) {
        this.cropper = null; /* Fall back to the JS crop for this session. */
      }
    }
    return cropTensor(rgba, width, height, roi, this.input);
  }
  async infer(rgba, width, height, roi, timing) {
    let began = Date.now();
    this.crop(rgba, width, height, roi);
    timing.crop_ms += Date.now() - began;
    began = Date.now();
    const outputs = await this.session.run({
      [this.manifest.input]: {
        type: 'float32',
        shape: [1, SIZE, SIZE, 3],
        data: this.input.buffer,
      },
    });
    timing.inference_ms += Date.now() - began;
    timing.runs++;
    if (this.closed) throw new Error('端侧人体检测已关闭');
    return {
      score: outputArray(outputs, this.manifest.outputs[1], 1)[0],
      points: decodeLandmarks(
        outputArray(outputs, this.manifest.outputs[0], 195),
        width,
        height,
        roi
      ),
    };
  }
  async estimate(frame) {
    await this.ready();
    if (this.closed) throw new Error('端侧人体检测已关闭');
    if (this.pending) throw new Error('上一帧仍在分析');
    const width = Number(frame.width),
      height = Number(frame.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
      throw new Error('图像尺寸不受支持');
    const rgba = rgbaBytes(frame.data);
    if (rgba.byteLength !== width * height * 4) throw new Error('图像数据长度与 RGBA 尺寸不一致');
    this.pending = true;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('端侧人体检测超时，请重新开始训练'));
        this.close();
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([
        deadline,
        (async () => {
          const tracking = !!this.roi,
            timing = { crop_ms: 0, inference_ms: 0, runs: 0, native_crop: false };
          let result = await this.infer(
            rgba,
            width,
            height,
            this.roi || bootstrapRoi(width, height),
            timing
          );
          // A full-frame bootstrap is coarse; refine on the same frame once.
          if (!tracking && result.score >= MIN_SCORE)
            result = await this.infer(rgba, width, height, roiFromPoints(result.points), timing);
          timing.native_crop = !!this.cropper;
          this.lastTiming = timing;
          if (result.score < MIN_SCORE) {
            this.roi = null;
            this.smoothers = null;
            this.lastReason = '未检测到人体';
            return [];
          }
          let body = result.points.slice(0, 33),
            aux = result.points.slice(33, 35);
          if (this.options.smoothing !== false) {
            const time = (Number.isFinite(frame.timestamp) ? frame.timestamp : Date.now()) / 1000;
            // Restart filters on re-acquisition or a long gap, never across them.
            if (!this.smoothers || !tracking || !(time > this.lastTime) || time - this.lastTime > 1)
              this.smoothers = createSmoothers();
            this.lastTime = time;
            body = this.smoothers.landmarks.apply(body, time, width);
            aux = this.smoothers.aux.apply(aux, time, width);
          }
          const next = roiFromPoints({ 33: aux[0], 34: aux[1] });
          this.roi =
            next.size >= MIN_ROI && Number.isFinite(next.cx + next.cy + next.size + next.rotation)
              ? next
              : null;
          this.lastReason = '';
          return body.map((p) => ({
            x: p.px / width,
            y: p.py / height,
            z: p.z,
            visibility: p.visibility,
            presence: p.presence,
          }));
        })(),
      ]);
    } finally {
      clearTimeout(timer);
      this.pending = false;
    }
  }
  reset() {
    this.roi = null;
    this.smoothers = null;
  }
  // The shared session outlives the estimator; see releaseSession().
  close() {
    if (this.closed) return;
    this.closed = true;
    this.roi = null;
    this.session = null;
    this.cropper = null;
  }
}
function createEstimator(options) {
  return new MediaPipePoseEstimator(options);
}
// Frame preparation is shared with the VisionKit path (downscale to 640 max side).
const { prepareRGBA } = require('./local-pose');
// Engine interface for one model variant (see utils/pose-engines.js).
function engine(variant) {
  variant = variantOf({ variant });
  return {
    variant,
    POSE_SOURCE: POSE_SOURCES[variant],
    capability: () => capability(variant),
    supported: () => supported(variant),
    prepareRGBA,
    prepare: (options = {}) => prepare(Object.assign({}, options, { variant })),
    releaseSession: () => releaseSession(variant),
    createEstimator: (options = {}) => createEstimator(Object.assign({}, options, { variant })),
  };
}
module.exports = {
  supported,
  capability,
  createEstimator,
  prepare,
  releaseSession,
  prepareRGBA,
  ensureModelFile,
  readChunk,
  loadSubpackage,
  cropTensor,
  rgbaToTensor,
  CanvasCropper,
  decodeLandmarks,
  roiFromPoints,
  bootstrapRoi,
  OneEuro,
  LandmarkSmoother,
  crc32,
  engine,
  MODELS,
  POSE_SOURCE,
  POSE_SOURCES,
  DEFAULT_VARIANT,
  MIN_SDK,
  SIZE,
};
