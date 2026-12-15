const cloud = require('../../utils/cloud'),
  api = require('../../utils/api'),
  F = require('../../utils/format');
Page({
  data: {
    cloud: {},
    displayName: '',
    metrics: [
      { id: 'sessions', name: '训练次数', unit: '组' },
      { id: 'reps', name: '完整动作', unit: '次' },
      { id: 'hold_seconds', name: '有效保持', unit: '秒' },
    ],
    metric: 'sessions',
    items: [],
    busy: false,
    error: '',
    loaded: false,
    lastRefresh: '',
    unit: '组',
  },
  onShow() {
    const c = cloud.state();
    this.setData({ cloud: c, displayName: c.display_name || c.nickname || '训练者' });
  },
  name(e) {
    this.setData({ displayName: e.detail.value });
  },
  select(e) {
    const metric = e.currentTarget.dataset.id;
    this.setData({
      metric,
      unit: this.data.metrics.find((m) => m.id === metric).unit,
      loaded: false,
      items: [],
    });
  },
  settings() {
    wx.switchTab({ url: '/pages/profile/profile' });
  },
  async refresh() {
    this.setData({ busy: true, error: '' });
    try {
      const result = await cloud.leaderboard(this.data.metric);
      const list = result.items || [];
      this.setData({
        items: list.map((item, index) =>
          Object.assign({}, item, {
            rowKey: item.public_id || String(index),
            rank: item.rank || index + 1,
            valueLabel: F.number(item.score, this.data.metric === 'hold_seconds' ? 1 : 0),
          })
        ),
        loaded: true,
        lastRefresh: F.date(Date.now()),
      });
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      this.setData({ busy: false });
    }
  },
  async join() {
    if (!this.data.displayName.trim()) {
      api.toast('请输入公开昵称');
      return;
    }
    if (
      !(await api.confirm(
        '自愿加入训练排行？',
        '公开你填写的昵称和已备份真实训练的聚合成绩。模拟样例不参与。排行反映记录数量，不代表医学效果或动作能力。可随时退出。'
      ))
    )
      return;
    this.setData({ busy: true, error: '' });
    try {
      await cloud.setLeaderboard(true, this.data.displayName);
      this.setData({ cloud: cloud.state() });
      await this.refresh();
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      this.setData({ busy: false });
    }
  },
  async leave() {
    this.setData({ busy: true, error: '' });
    try {
      await cloud.setLeaderboard(false, this.data.displayName);
      this.setData({ cloud: cloud.state() });
      await this.refresh();
      api.toast('已退出公开排行榜');
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      this.setData({ busy: false });
    }
  },
});
