const api = require('../../utils/api'),
  F = require('../../utils/format'),
  progress = require('../../utils/progress');
Page({
  data: {
    filters: [
      { id: '', name: '全部' },
      { id: 'squat', name: '深蹲' },
      { id: 'pushup', name: '俯卧撑' },
      { id: 'plank', name: '平板支撑' },
    ],
    selected: '',
    sources: ['全部来源', '真实训练 / 视频', '模拟样例'],
    source: 0,
    days: ['全部时间', '近 7 天', '近 30 天'],
    day: 0,
    items: [],
    loading: false,
    error: '',
    total: 0,
    chartMetrics: [],
    chartMetric: '',
    chartNote: '',
    chartSummary: '',
    chartPoints: 0,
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
      const d = await api.request('/api/sessions?limit=200&exercise=' + this.data.selected);
      this._all = (d.items || []).map(F.record);
      this.filter();
      this.chart();
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  select(e) {
    this.setData({ selected: e.currentTarget.dataset.id });
    this.load();
  },
  source(e) {
    this.setData({ source: Number(e.detail.value) });
    this.filter();
  },
  day(e) {
    this.setData({ day: Number(e.detail.value) });
    this.filter();
  },
  filter() {
    const items = (this._all || []).filter((s) => {
      if (this.data.source === 1 && s.source === 'demo') return false;
      if (this.data.source === 2 && s.source !== 'demo') return false;
      const n = this.data.day === 1 ? 7 : this.data.day === 2 ? 30 : 0;
      if (n && new Date(s.created_at || s.started_at).getTime() < Date.now() - n * 86400000)
        return false;
      return true;
    });
    this.setData({ items, total: items.length });
  },
  chart(e) {
    const ex = this.data.selected;
    if (!ex) {
      this.setData({ chartMetrics: [], chartPoints: 0 });
      return;
    }
    const metrics = progress.METRICS[ex];
    let id = e && e.currentTarget ? e.currentTarget.dataset.id : this.data.chartMetric;
    if (!metrics.some((m) => m.id === id)) id = metrics[0].id;
    const metric = metrics.find((m) => m.id === id),
      points = progress.series(this._all || [], ex, id, 20);
    this.setData(
      {
        chartMetrics: metrics,
        chartMetric: id,
        chartNote: metric.note || '',
        chartSummary: progress.summary(points, metric),
        chartPoints: points.length,
      },
      () => {
        if (points.length)
          wx.createSelectorQuery()
            .in(this)
            .select('#progress')
            .fields({ node: true, size: true })
            .exec((res) => {
              const r = res && res[0];
              if (!r || !r.node) return;
              const ratio =
                (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio || 2;
              r.node.width = r.width * ratio;
              r.node.height = r.height * ratio;
              const c = r.node.getContext('2d');
              c.scale(ratio, ratio);
              progress.draw(c, points, metric, r.width, r.height);
            });
      }
    );
  },
  open(e) {
    wx.navigateTo({ url: '/pages/report/report?id=' + e.currentTarget.dataset.id });
  },
  home() {
    wx.switchTab({ url: '/pages/index/index' });
  },
  async remove(e) {
    if (
      !(await api.confirm(
        '删除训练记录？',
        '删除后无法恢复。只删除本机这条记录，云备份不会自动变化。'
      ))
    )
      return;
    try {
      await api.request('/api/sessions/' + e.currentTarget.dataset.id, 'DELETE');
      this.load();
    } catch (err) {
      api.toast(err);
    }
  },
});
