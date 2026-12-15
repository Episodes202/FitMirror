const local = require('./local-store');
function base() {
  return require('./cloud').state().url || 'http://127.0.0.1:8000';
}
function request(path, method = 'GET', data) {
  return Promise.resolve().then(() => local.route(path, method, data));
}
const canceledUploads = Object.create(null);
function interruptSession(id) {
  return Promise.resolve().then(() =>
    local.interrupt(id, '已离开训练页，采集已停止，已有片段保留。')
  );
}
function pauseCapture(id) {
  local.suspend(id);
}
function cancelUpload(id) {
  if (id) canceledUploads[id] = true;
}
async function upload(id, filePath, onProgress) {
  const video = require('./local-video');
  if (typeof video.analyzeVideo !== 'function')
    throw new Error('当前设备尚不支持本地视频解析，请使用实时相机。视频不会上传。');
  canceledUploads[id] = false;
  try {
    const metadata = await video.analyzeVideo({
      filePath,
      engine: local.poseEngineFor(id),
      onFrame: (frame) => local.processVideoFrame(id, frame),
      onProgress: (progress) => {
        if (onProgress) onProgress(typeof progress === 'number' ? { progress } : progress);
      },
      isCancelled: () => !!canceledUploads[id],
    });
    local.attachVideoMetadata(id, metadata);
    return request('/api/sessions/' + id + '/finish', 'POST');
  } catch (error) {
    try {
      await request('/api/sessions/' + id + '/finish', 'POST');
    } catch (saveError) {
      /* The record remains on-device for explicit retry. */
    }
    throw error;
  } finally {
    delete canceledUploads[id];
  }
}
function confirm(title, content) {
  return new Promise((resolve) =>
    wx.showModal({
      title,
      content,
      confirmText: '确认',
      cancelText: '取消',
      success: (r) => resolve(r.confirm),
      fail: () => resolve(false),
    })
  );
}
async function consent() {
  const p = await request('/api/profile');
  if (p.consent) return true;
  const ok = await confirm(
    '本机训练数据使用说明',
    '仅面向成年人、单人固定机位。相机与视频画面只在当前设备分析，不上传、不保留原视频；匿名指标和训练记录保存在本机，可随时删除。只有你主动连接并备份时才上传分析记录，排行另行自愿加入。辅助反馈不用于医学诊断。是否同意继续？'
  );
  if (ok) await request('/api/profile', 'PATCH', { consent: true, retain_video: false });
  return ok;
}
function toast(error) {
  wx.showToast({ title: error.message || String(error), icon: 'none', duration: 3500 });
}
module.exports = {
  base,
  request,
  upload,
  cancelUpload,
  pauseCapture,
  interruptSession,
  confirm,
  consent,
  toast,
};
