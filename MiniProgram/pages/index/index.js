const api = require('../../utils/api');
const F = require('../../utils/format');
Page({
  data: {
    exercises: F.EXERCISES,
    loading: true,
    error: '',
    online: false,
    total: 0,
    reps: 0,
    hold: 0,
    recent: [],
  },
  onShow() {
    this.load();
  },
  onPullDownRefresh() {
    this.load().finally(() => wx.stopPullDownRefresh());
  },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const [health, d] = await Promise.all([
        api.request('/api/health'),
        api.request('/api/dashboard'),
      ]);
      this.setData({
        online: health.status === 'ok' || health.status === 'healthy',
        poseAvailable: health.pose_available,
        total: d.total_sessions || 0,
        reps: d.total_reps || 0,
        hold: F.number(d.total_hold_seconds || 0),
        recent: (d.recent_sessions || []).slice(0, 2).map(F.record),
      });
    } catch (e) {
      this.setData({ online: false, error: e.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  train(e) {
    wx.navigateTo({ url: '/pages/train/train?exercise=' + e.currentTarget.dataset.id });
  },
  calibrate() {
    wx.navigateTo({ url: '/pages/calibration/calibration' });
  },
  knowledge() {
    wx.navigateTo({ url: '/pages/knowledge/knowledge' });
  },
  history() {
    wx.switchTab({ url: '/pages/history/history' });
  },
  settings() {
    wx.switchTab({ url: '/pages/profile/profile' });
  },
  report(e) {
    wx.navigateTo({ url: '/pages/report/report?id=' + e.currentTarget.dataset.id });
  },
});
