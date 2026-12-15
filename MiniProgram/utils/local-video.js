/* Local album video -> WeChat decoder -> device pose -> local analysis.
 * The original file is never uploaded, modified or deleted.
 * VideoDecoder does not expose the raw PTS time base. Normalize to a constant
 * 20 FPS with the native transcoder, then use decoded frame index / FPS.
 */
'use strict';
const defaultPose = require('./local-pose');
function supported(pose = defaultPose) {
  return (
    pose.supported() &&
    typeof wx.createVideoDecoder === 'function' &&
    typeof wx.getVideoInfo === 'function' &&
    typeof wx.compressVideo === 'function'
  );
}
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function positiveTimeout(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
// Native APIs may never call back on a device/background transition. Cancellation
// and deadlines belong to our own wait, even where the SDK has no abort method.
// A late native success is explicitly handled instead of reviving an old task.
function bounded(
  start,
  { label, timeoutMs, isCancelled = () => false, pollMs = 25, onLateResolve }
) {
  return new Promise((resolve, reject) => {
    let settled = false,
      timer = null,
      poll = null;
    const finish = (error, value) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      if (error) reject(error);
      else resolve(value);
      return true;
    };
    const check = () => {
      try {
        if (isCancelled()) return finish(new Error('本地视频分析已取消'));
      } catch (error) {
        return finish(error);
      }
      return false;
    };
    if (check()) return;
    timer = setTimeout(() => finish(new Error(label + '超时，请重新开始')), timeoutMs);
    poll = setInterval(check, pollMs);
    let operation;
    try {
      operation = start();
    } catch (error) {
      finish(error);
      return;
    }
    Promise.resolve(operation).then(
      (value) => {
        if (!finish(null, value) && onLateResolve) {
          try {
            Promise.resolve(onLateResolve(value)).catch(() => {});
          } catch (_) {}
        }
      },
      (error) => finish(error instanceof Error ? error : new Error(String(error)))
    );
  });
}
function invoke(name, args, waitOptions) {
  return bounded(
    () =>
      new Promise((resolve, reject) => {
        wx[name](
          Object.assign({}, args, {
            success: resolve,
            fail: (e) => reject(new Error((e && e.errMsg) || name + '失败')),
          })
        );
      }),
    waitOptions
  );
}
function orientRGBA(frame, orientation) {
  const kind = String(orientation || 'up').replace('-mirrored', '');
  if (!['up', 'down', 'left', 'right'].includes(kind)) throw new Error('无法识别视频方向');
  const source = new Uint8Array(frame.data),
    w = frame.width,
    h = frame.height;
  if (source.length !== w * h * 4) throw new Error('视频解码未返回 RGBA 数据');
  const swap = kind === 'left' || kind === 'right',
    width = swap ? h : w,
    height = swap ? w : h;
  if (kind === 'up' && orientation !== 'up-mirrored') return frame;
  const out = new Uint8Array(source.length),
    mirror = String(orientation).endsWith('-mirrored');
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let ox = x,
        oy = y;
      if (kind === 'right') {
        ox = h - 1 - y;
        oy = x;
      }
      if (kind === 'left') {
        ox = y;
        oy = w - 1 - x;
      }
      if (kind === 'down') {
        ox = w - 1 - x;
        oy = h - 1 - y;
      }
      if (mirror) {
        if (swap) oy = height - 1 - oy;
        else ox = width - 1 - ox;
      }
      const a = (y * w + x) * 4,
        b = (oy * width + ox) * 4;
      out[b] = source[a];
      out[b + 1] = source[a + 1];
      out[b + 2] = source[a + 2];
      out[b + 3] = 255;
    }
  return { data: out.buffer, width, height };
}
async function analyzeVideo(options) {
  const { filePath, onFrame, onProgress = () => {}, isCancelled = () => false } = options;
  const pose = options.engine || defaultPose;
  if (!supported(pose))
    throw new Error(
      '此设备暂不支持本地视频解码与人体检测，请在手机微信更新后重试；本地样例和已有报告仍可使用。'
    );
  if (typeof filePath !== 'string' || !filePath || /^https?:/i.test(filePath))
    throw new Error('仅接受相册选择的本地视频文件');
  if (typeof onFrame !== 'function') throw new Error('缺少本地逐帧处理器');
  const check = () => {
    if (isCancelled()) throw new Error('本地视频分析已取消');
  };
  const nativeTimeout = positiveTimeout(options.nativeTimeoutMs, 10000);
  const compressionTimeout = positiveTimeout(options.compressionTimeoutMs, 180000);
  const cleanupTimeout = positiveTimeout(options.cleanupTimeoutMs, 1000);
  const pollMs = positiveTimeout(options.cancelPollMs, 25);
  const waiting = (label) => ({ label, timeoutMs: nativeTimeout, isCancelled, pollMs });
  const estimator = pose.createEstimator();
  let decoder = null,
    tempFile = null,
    ended = false,
    stopped = false;
  async function removeTemporary(path) {
    // Only the native-produced derivative can be removed; never the chosen file.
    if (typeof path !== 'string' || !path || path === filePath) return;
    try {
      await bounded(
        () =>
          new Promise((resolve, reject) => {
            wx.getFileSystemManager().unlink({ filePath: path, success: resolve, fail: reject });
          }),
        { label: '清理视频临时副本', timeoutMs: cleanupTimeout, pollMs }
      );
    } catch (_) {}
  }
  async function cleanupDecoder(instance) {
    if (!instance) return;
    // Each cleanup action has its own deadline: a hung stop must not prevent
    // remove, and neither may prevent reclaiming the normalized temporary file.
    try {
      await bounded(() => instance.stop(), {
        label: '停止本地视频解码',
        timeoutMs: cleanupTimeout,
        pollMs,
      });
    } catch (_) {}
    try {
      await bounded(() => instance.remove(), {
        label: '释放本地视频解码',
        timeoutMs: cleanupTimeout,
        pollMs,
      });
    } catch (_) {}
  }
  const start = Date.now();
  let processed = 0,
    decoded = 0,
    lastFrameAt = Date.now(),
    info;
  try {
    await bounded(() => estimator.ready(), waiting('初始化端侧人体模型'));
    check();
    const original = await invoke('getVideoInfo', { src: filePath }, waiting('读取视频信息'));
    check();
    if (!Number.isFinite(original.duration) || original.duration <= 0 || original.duration > 1200)
      throw new Error('视频长度须大于0且不超过20分钟');
    onProgress({ progress: 0, processed: 0, stage: '正在本机准备视频' });
    const scale = Math.min(1, 640 / Math.max(original.width, original.height));
    const normalized = await invoke(
      'compressVideo',
      { src: filePath, fps: 20, bitrate: 800, resolution: scale },
      {
        ...waiting('本机视频准备'),
        timeoutMs: compressionTimeout,
        onLateResolve: (value) => removeTemporary(value && value.tempFilePath),
      }
    );
    tempFile = normalized.tempFilePath;
    if (!tempFile) throw new Error('本地视频准备失败');
    check();
    info = await invoke('getVideoInfo', { src: tempFile }, waiting('读取准备后的视频信息'));
    check();
    if (
      !Number.isFinite(info.fps) ||
      info.fps < 1 ||
      info.fps > 60 ||
      !Number.isFinite(info.duration) ||
      info.duration <= 0 ||
      info.duration > 1200
    )
      throw new Error('本地视频帧率或时长无效');
    decoder = wx.createVideoDecoder();
    const end = () => {
        ended = true;
      },
      stop = () => {
        stopped = true;
      };
    decoder.on('ended', end);
    decoder.on('stop', stop);
    await bounded(() => decoder.start({ source: tempFile, mode: 1, abortAudio: true }), {
      ...waiting('启动本地视频解码'),
      onLateResolve: () => cleanupDecoder(decoder),
    });
    check();
    lastFrameAt = Date.now();
    while (true) {
      check();
      const raw = decoder.getFrameData();
      if (!raw) {
        if (ended) break;
        if (stopped) throw new Error('本地视频解码被中断');
        if (Date.now() - lastFrameAt > 10000) throw new Error('本地视频解码超时，请重新选择视频');
        await delay(16);
        continue;
      }
      lastFrameAt = Date.now();
      const timestamp = (decoded / info.fps) * 1000;
      if (timestamp > 1200000 || decoded >= 36000) throw new Error('视频分析超出单轮限制');
      const frameId = decoded++;
      // Native normalization requests 20 FPS; avoid excess work if a platform
      // returns a higher fixed rate, while retaining original sample times.
      if (frameId % Math.max(1, Math.round(info.fps / 20))) continue;
      const oriented = orientRGBA(raw, info.orientation || 'up');
      const frame = pose.prepareRGBA(oriented, 640);
      const landmarks = await bounded(
        () => estimator.estimate({ ...frame, timestamp }),
        waiting('端侧人体检测')
      );
      check();
      await bounded(
        () =>
          onFrame({
            frame_id: frameId,
            timestamp,
            width: frame.width,
            height: frame.height,
            landmarks,
            synthetic: false,
            pose_source: pose.POSE_SOURCE,
          }),
        waiting('本地动作分析')
      );
      processed++;
      onProgress({
        progress: Math.min(99, Math.floor((timestamp / (info.duration * 1000)) * 100)),
        processed,
        stage: '正在本机分析视频',
      });
      // Yield to the page so cancel/pause and progress drawing are responsive.
      if (processed % 5 === 0) await delay(0);
    }
    if (!processed) throw new Error('所选视频没有可分析的帧');
    // mode:1 may decode faster than inference. Do not assume an undocumented
    // buffer preserves every frame: missing/duplicated frames invalidate an
    // index/FPS timeline. Allow bounded endpoint/metadata rounding, never a
    // large duration-dependent fraction that would conceal seconds of loss.
    const expectedFrames = info.duration * info.fps;
    const toleranceFrames = Math.max(
      3,
      Math.ceil(info.fps * Math.max(0.25, Math.min(1, info.duration * 0.005)))
    );
    const differenceFrames = Math.abs(decoded - expectedFrames);
    if (differenceFrames > toleranceFrames)
      throw new Error(
        '视频解码帧数与时长不符，可能发生丢帧或重复帧，无法确认动作时间轴；请重新选择视频'
      );
    onProgress({ progress: 100, processed, stage: '本地分析完成' });
    return {
      input_fps: original.fps,
      normalized_fps: info.fps,
      decoded_frames: decoded,
      processed_frames: processed,
      duration_seconds: decoded / info.fps,
      pipeline_seconds: (Date.now() - start) / 1000,
      retained: false,
      uploaded: false,
      pose_source: pose.POSE_SOURCE,
      time_basis: 'native_cfr_normalization_then_frame_index_over_fps',
      normalization_target_fps: 20,
      frame_count_check: {
        passed: true,
        expected_frames: expectedFrames,
        decoded_frames: decoded,
        tolerance_frames: toleranceFrames,
        difference_frames: differenceFrames,
      },
    };
  } finally {
    estimator.close();
    // Temporary cleanup is independent of decoder cleanup and starts promptly.
    await Promise.all([cleanupDecoder(decoder), removeTemporary(tempFile)]);
  }
}
module.exports = { analyzeVideo, supported, orientRGBA };
