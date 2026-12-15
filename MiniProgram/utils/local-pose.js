/* Device-only body inference. No HTTP, model download or server fallback.
 * Official 23-point order and confidence contract:
 * https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/visionkit/body.html
 * https://developers.weixin.qq.com/miniprogram/dev/api/ai/visionkit/VKBodyAnchor.html
 */
'use strict';
const POSE_SOURCE = 'wechat-vk-body23';
const MIN_SDK = '2.28.0';
// VK -> MediaPipe-compatible indices; unobserved points remain invisible.
const BODY_MAP = [
  [0, 0],
  [1, 2],
  [2, 5],
  [3, 7],
  [4, 8],
  [5, 11],
  [6, 12],
  [7, 13],
  [8, 14],
  [9, 15],
  [10, 16],
  [11, 23],
  [12, 24],
  [13, 25],
  [14, 26],
  [15, 27],
  [16, 28],
  [19, 31],
  [20, 32],
  [21, 29],
  [22, 30],
];
const ERROR_UNSUPPORTED =
  '当前微信或设备不支持端侧人体检测。请在支持 VisionKit 的手机微信中使用相机；本地样例、记录和报告仍可离线使用。';
function versionAtLeast(actual, minimum) {
  const a = String(actual).split('.').map(Number),
    b = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}
function capability() {
  if (typeof wx === 'undefined' || typeof wx.createVKSession !== 'function')
    return { supported: false, reason: ERROR_UNSUPPORTED };
  try {
    const app = wx.getAppBaseInfo
      ? wx.getAppBaseInfo()
      : wx.getSystemInfoSync
        ? wx.getSystemInfoSync()
        : {};
    const device = wx.getDeviceInfo ? wx.getDeviceInfo() : app;
    if (device.platform === 'devtools')
      return {
        supported: false,
        reason: '开发者工具不运行手机端人体模型，可离线回放样例；真实相机训练请在手机微信打开。',
      };
    if (app.SDKVersion && !versionAtLeast(app.SDKVersion, MIN_SDK))
      return { supported: false, reason: ERROR_UNSUPPORTED };
  } catch (_) {
    /* Actual VK initialization provides the authoritative check. */
  }
  return { supported: true, reason: '设备端人体检测，画面不离开手机', pose_source: POSE_SOURCE };
}
function supported() {
  return capability().supported;
}
function clamp(value) {
  return Math.max(0, Math.min(1, value));
}
function mapAnchor(anchor) {
  if (
    !anchor ||
    !Array.isArray(anchor.points) ||
    anchor.points.length !== 23 ||
    !anchor.confidence ||
    anchor.confidence.length !== 23
  )
    return [];
  const score = Number(anchor.score);
  if (!Number.isFinite(score) || score < 0.5) return [];
  const out = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0, presence: 0 }));
  BODY_MAP.forEach(([source, target]) => {
    const p = anchor.points[source],
      confidence = Number(anchor.confidence[source]);
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(confidence))
      return;
    const inFrame = p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
    // Per-joint confidence only: the body score is already gated above and
    // capping by it would mark every joint unreliable together.
    const visible = inFrame ? clamp(confidence) : 0;
    out[target] = { x: p.x, y: p.y, z: 0, visibility: visible, presence: visible };
  });
  return out;
}
function rgbaBytes(data) {
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data && typeof data.byteLength === 'number') return new Uint8Array(data);
  throw new Error('相机未提供 RGBA 像素数据');
}
function prepareRGBA(frame, maxSide = 640) {
  const width = Number(frame.width),
    height = Number(frame.height);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 16777216
  )
    throw new Error('图像尺寸不受支持');
  const src = rgbaBytes(frame.data);
  if (src.byteLength !== width * height * 4) throw new Error('图像数据长度与 RGBA 尺寸不一致');
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)),
    h = Math.max(1, Math.round(height * scale));
  const dst = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const si =
        (Math.min(height - 1, Math.floor((y * height) / h)) * width +
          Math.min(width - 1, Math.floor((x * width) / w))) *
        4;
      const di = (y * w + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = 255;
    }
  return { data: dst.buffer, width: w, height: h, timestamp: frame.timestamp };
}
class LocalPoseEstimator {
  constructor(options = {}) {
    this.closed = false;
    this.pending = null;
    this.session = null;
    this.lastReason = '';
    this.timeoutMs = options.timeoutMs || 8000;
    this._ready = null;
    this._startTimer = null;
    this._startReject = null;
  }
  ready() {
    if (this.closed) return Promise.reject(new Error('端侧人体检测已关闭'));
    if (this._ready) return this._ready;
    const cap = capability();
    if (!cap.supported) return Promise.reject(new Error(cap.reason));
    this._ready = new Promise((resolve, reject) => {
      this._startReject = reject;
      try {
        const session = (this.session = wx.createVKSession({
          track: { body: { mode: 2 } },
          version: 'v1',
        }));
        if (!session || typeof session.detectBody !== 'function')
          throw new Error(ERROR_UNSUPPORTED);
        this._anchors = (anchors) => {
          if (this.closed || !this.pending) return;
          const bodies = (anchors || []).filter((a) => a && (!a.type || a.type === 5));
          this.lastReason =
            bodies.length > 1 ? '请确保只有一人完整入镜' : bodies.length ? '' : '未检测到人体';
          const landmarks = bodies.length === 1 ? mapAnchor(bodies[0]) : [];
          const pending = this.pending;
          this.pending = null;
          clearTimeout(pending.timer);
          pending.resolve(landmarks);
        };
        // Static mode emits exactly one updateAnchors event for each detectBody call.
        session.on('updateAnchors', this._anchors);
        this._startTimer = setTimeout(() => {
          this._startReject = null;
          reject(new Error('端侧人体模型初始化超时，请重新开始'));
          this.close();
        }, this.timeoutMs);
        session.start((error) => {
          clearTimeout(this._startTimer);
          this._startReject = null;
          if (this.closed) return;
          if (error) {
            reject(
              new Error(
                '端侧人体模型不可用（' +
                  String(error.errCode || error.errno || error) +
                  '），请检查微信版本与设备支持'
              )
            );
            this.close();
          } else resolve();
        });
      } catch (error) {
        clearTimeout(this._startTimer);
        this._startReject = null;
        reject(error);
        this.close();
      }
    });
    return this._ready;
  }
  async estimate(frame) {
    await this.ready();
    if (this.closed) throw new Error('端侧人体检测已关闭');
    if (this.pending) throw new Error('上一帧仍在分析');
    const prepared = prepareRGBA(frame);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending) return;
        this.pending = null;
        reject(new Error('端侧人体检测超时，请重新开始训练'));
        this.close();
      }, this.timeoutMs);
      this.pending = { resolve, reject, timer };
      try {
        this.session.detectBody({
          frameBuffer: prepared.data,
          width: prepared.width,
          height: prepared.height,
          scoreThreshold: 0.5,
          sourceType: 0,
        });
      } catch (error) {
        clearTimeout(timer);
        this.pending = null;
        reject(new Error('端侧人体检测失败：' + (error.message || error)));
        this.close();
      }
    });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this._startTimer);
    if (this._startReject) {
      this._startReject(new Error('端侧人体检测已关闭'));
      this._startReject = null;
    }
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error('端侧人体检测已关闭'));
      this.pending = null;
    }
    if (this.session) {
      try {
        if (this._anchors && this.session.off) this.session.off('updateAnchors', this._anchors);
      } catch (_) {}
      try {
        this.session.stop();
      } catch (_) {}
      try {
        this.session.destroy();
      } catch (_) {}
      this.session = null;
    }
  }
}
function createEstimator(options) {
  return new LocalPoseEstimator(options);
}
module.exports = {
  supported,
  capability,
  createEstimator,
  mapAnchor,
  prepareRGBA,
  BODY_MAP,
  POSE_SOURCE,
  MIN_SDK,
};
