const api = require('../../utils/api'),
  cloud = require('../../utils/cloud'),
  local = require('../../utils/local-store'),
  F = require('../../utils/format');
Page({
  data: {
    server: '',
    token: '',
    recoveryInput: '',
    nickname: '训练者',
    health: null,
    profile: null,
    settings: {},
    cloud: {},
    busy: false,
    cloudBusy: false,
    error: '',
    cloudError: '',
    restorePreview: null,
    conflict: false,
    localInfo: {},
  },
  onShow() {
    const draft = cloud.connectionDraft();
    this.setData({ server: draft.url, token: draft.token });
    this.load();
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
  },
  refreshCloud() {
    const value = cloud.state();
    this.setData({
      cloud: Object.assign({}, value, {
        lastSyncLabel: value.last_sync_at ? F.date(value.last_sync_at) : '从未备份',
      }),
      localInfo: local.publicInfo(),
    });
  },
  async load() {
    this.setData({ busy: true, error: '' });
    try {
      const [h, p, s] = await Promise.all([
        api.request('/api/health'),
        api.request('/api/profile'),
        api.request('/api/settings'),
      ]);
      this.setData({ health: h, profile: p, nickname: p.nickname, settings: s });
      this.refreshCloud();
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      this.setData({ busy: false });
    }
  },
  async saveServer() {
    this._download = null;
    this.setData({ cloudBusy: true, cloudError: '', conflict: false, restorePreview: null });
    try {
      await cloud.connect({
        url: this.data.server,
        token: this.data.token,
        recovery_key: this.data.recoveryInput,
      });
      this.setData({ recoveryInput: '' });
      this.refreshCloud();
      api.toast('已连接。训练始终在本机完成。');
    } catch (e) {
      this.setData({ cloudError: e.message });
      this.refreshCloud();
    } finally {
      this.setData({ cloudBusy: false });
    }
  },
  localMode() {
    cloud.disconnect();
    this.setData({ cloudError: '', conflict: false, restorePreview: null });
    this._download = null;
    this.refreshCloud();
  },
  async backup() {
    this.setData({ cloudBusy: true, cloudError: '', conflict: false });
    try {
      await cloud.backup();
      this.refreshCloud();
      api.toast('本机分析记录已备份');
    } catch (e) {
      this.setData({ cloudError: e.message, conflict: e.code === 'revision_conflict' });
      this.refreshCloud();
    } finally {
      this.setData({ cloudBusy: false });
    }
  },
  async previewRestore() {
    this.setData({ cloudBusy: true, cloudError: '' });
    try {
      const remote = await cloud.download();
      if (!remote.snapshot) {
        api.toast('云端还没有备份');
        return;
      }
      this._download = remote;
      this.setData({ restorePreview: cloud.previewRestore(remote.snapshot), conflict: false });
      this.refreshCloud();
    } catch (e) {
      this.setData({ cloudError: e.message });
    } finally {
      this.setData({ cloudBusy: false });
    }
  },
  async restore(e) {
    if (!this._download) return;
    const strategy = e.currentTarget.dataset.strategy;
    const text = {
      keep_local: '合并新增记录；同 ID 冲突保留本机版本。',
      use_cloud: '合并新增记录；同 ID 冲突使用云端版本，本机独有记录保留。',
      keep_both: '合并新增记录；同 ID 冲突另存副本，两份都保留。',
    }[strategy];
    if (!(await api.confirm('确认恢复方式', text + ' 相机同意和连接密钥不会从备份恢复。'))) return;
    try {
      cloud.applyRestore(this._download.snapshot, strategy, this._download.revision);
      this._download = null;
      this.setData({ restorePreview: null });
      await this.load();
      api.toast('已恢复到本机，可随时离线训练');
    } catch (err) {
      this.setData({ cloudError: err.message });
    }
  },
  async overwriteCloud() {
    if (
      !(await api.confirm(
        '用本机记录覆盖云备份？',
        '将先读取云端最新版本，再把本机完整快照写入云端。仅在云端存在的记录将从云备份移除，本机数据保留。'
      ))
    )
      return;
    this.setData({ cloudBusy: true, cloudError: '' });
    try {
      await cloud.backup({ overwrite: true });
      this.setData({ conflict: false });
      this.refreshCloud();
      api.toast('已按选择覆盖云备份');
    } catch (e) {
      this.setData({ cloudError: e.message, conflict: e.code === 'revision_conflict' });
    } finally {
      this.setData({ cloudBusy: false });
    }
  },
  showRecovery() {
    try {
      const key = cloud.recoveryKey();
      wx.showModal({
        title: '云身份恢复密钥',
        content: key + '\n\n请私下保存。任何持有者都可恢复你的云身份；密钥不写入报告或日志。',
        confirmText: '复制密钥',
        cancelText: '关闭',
        success: (r) => {
          if (r.confirm) wx.setClipboardData({ data: key });
        },
      });
    } catch (e) {
      api.toast(e);
    }
  },
  leaderboard() {
    wx.navigateTo({ url: '/pages/leaderboard/leaderboard' });
  },
  async clearCloud() {
    if (
      !(await api.confirm(
        '删除云备份并退出排行？',
        '云端训练备份和公开排行资料将删除，本机记录及恢复身份保留。删除后无法恢复云备份。'
      ))
    )
      return;
    this.setData({ cloudBusy: true, cloudError: '' });
    try {
      await cloud.clearCloud();
      this.refreshCloud();
    } catch (e) {
      this.setData({ cloudError: e.message, conflict: e.code === 'revision_conflict' });
    } finally {
      this.setData({ cloudBusy: false });
    }
  },
  async deleteIdentity() {
    if (
      !(await api.confirm(
        '注销云身份？',
        '将删除云备份和公开排行资料，恢复密钥立即失效。本机训练与历史记录保留。'
      ))
    )
      return;
    this.setData({ cloudBusy: true, cloudError: '' });
    try {
      await cloud.deleteIdentity();
      this.refreshCloud();
    } catch (e) {
      this.setData({ cloudError: e.message });
    } finally {
      this.setData({ cloudBusy: false });
    }
  },
  async saveName() {
    if (!this.data.nickname.trim()) {
      api.toast('昵称不能为空');
      return;
    }
    try {
      await api.request('/api/profile', 'PATCH', { nickname: this.data.nickname.trim() });
      api.toast('本机昵称已保存');
    } catch (e) {
      api.toast(e);
    }
  },
  async setting(e) {
    try {
      const s = await api.request('/api/settings', 'PATCH', {
        [e.currentTarget.dataset.key]: e.detail.value,
      });
      this.setData({ settings: s });
    } catch (err) {
      api.toast(err);
      this.load();
    }
  },
  async consent(e) {
    if (e.detail.value) {
      await api.consent();
    } else {
      if (
        !(await api.confirm(
          '撤回本机画面处理同意？',
          '停止新的真实相机和视频分析，已有本机记录保留，可另行删除。'
        ))
      ) {
        this.load();
        return;
      }
      await api.request('/api/profile', 'PATCH', { consent: false });
    }
    this.load();
  },
  calibration() {
    wx.navigateTo({ url: '/pages/calibration/calibration' });
  },
  knowledge() {
    wx.navigateTo({ url: '/pages/knowledge/knowledge' });
  },
  async clear() {
    if (
      !(await api.confirm(
        '删除本机全部训练数据？',
        '将永久删除当前设备的训练、校准和个人偏好，并撤回相机同意。云端备份不受此操作影响；需要清云请使用上方云数据管理。'
      ))
    )
      return;
    try {
      await api.request('/api/data', 'DELETE');
      getApp().globalData.calibrationDraft = null;
      await this.load();
      api.toast('本机数据已删除');
    } catch (e) {
      api.toast(e);
    }
  },
});
