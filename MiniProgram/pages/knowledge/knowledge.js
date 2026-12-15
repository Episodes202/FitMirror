const api = require('../../utils/api'),
  F = require('../../utils/format');
Page({
  data: {
    exercises: F.EXERCISES,
    index: 0,
    exercise: 'squat',
    view: 'side',
    items: [],
    loading: true,
    error: '',
  },
  onLoad(q) {
    const index = Math.max(
      0,
      F.EXERCISES.findIndex((x) => x.id === q.exercise)
    );
    this.setData({
      index,
      exercise: F.EXERCISES[index].id,
      view: q.view === 'front' && index === 0 ? 'front' : 'side',
    });
    this.load();
  },
  select(e) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ index, exercise: F.EXERCISES[index].id, view: 'side' });
    this.load();
  },
  view(e) {
    this.setData({ view: e.currentTarget.dataset.id });
    this.load();
  },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const d = await api.request(
        '/api/knowledge?exercise=' + this.data.exercise + '&view=' + this.data.view
      );
      this.setData({ items: (d.items || []).map(F.feedback) });
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  train() {
    wx.navigateTo({
      url: '/pages/train/train?exercise=' + this.data.exercise + '&view=' + this.data.view,
    });
  },
});
