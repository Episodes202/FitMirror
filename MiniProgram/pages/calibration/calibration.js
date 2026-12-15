const api = require('../../utils/api'),
  F = require('../../utils/format');
Page({
  data: {
    exercises: F.EXERCISES,
    exerciseIndex: 0,
    exercise: 'squat',
    views: ['侧面', '正面'],
    viewIndex: 0,
    view: 'side',
    steps: [
      {
        id: 'standing',
        number: '01',
        name: '自然站立',
        description: '侧面自然站立至少 3 秒，记录身体比例与起始姿态。',
        done: false,
      },
      {
        id: 'motion',
        number: '02',
        name: '3 次低强度动作',
        description: '按当前动作和机位完成 3 个完整周期；平板支撑按引导稳定保持。',
        done: false,
      },
      {
        id: 'hold',
        number: '03',
        name: '标准姿势保持',
        description: '保持当前动作的起始标准姿势 10–15 秒，测量基础波动。',
        done: false,
      },
    ],
    records: [],
    result: null,
    resultParams: [],
    resultBounds: [],
    busy: false,
    error: '',
    activeId: null,
  },
  onLoad(q) {
    const index = Math.max(
      0,
      F.EXERCISES.findIndex((x) => x.id === q.exercise)
    );
    this.changeExercise(index);
    if (q.view === 'front' && index === 0) this.setData({ view: 'front', viewIndex: 1 });
  },
  onShow() {
    this.syncDraft();
    this.load();
  },
  changeExercise(index) {
    getApp().globalData.calibrationDraft = {};
    this.setData({
      exerciseIndex: index,
      exercise: F.EXERCISES[index].id,
      views: F.EXERCISES[index].views,
      view: 'side',
      viewIndex: 0,
      result: null,
    });
    this.syncDraft();
  },
  selectExercise(e) {
    this.changeExercise(Number(e.detail.value));
    this.load();
  },
  selectView(e) {
    getApp().globalData.calibrationDraft = {};
    this.setData({
      viewIndex: Number(e.detail.value),
      view: Number(e.detail.value) === 1 ? 'front' : 'side',
      result: null,
    });
    this.syncDraft();
    this.load();
  },
  syncDraft() {
    const draft = getApp().globalData.calibrationDraft || {};
    this.setData({
      steps: this.data.steps.map((s) =>
        Object.assign({}, s, {
          done: !!draft[s.id],
          detail: draft[s.id]
            ? '已采集 · 覆盖率 ' +
              Math.round((draft[s.id].summary.coverage || 0) * 100) +
              '% · ' +
              F.number(draft[s.id].summary.duration_seconds) +
              ' 秒'
            : '',
        })
      ),
      allDone: ['standing', 'motion', 'hold'].every((k) => !!draft[k]),
    });
  },
  async load() {
    try {
      const [d, s] = await Promise.all([
        api.request('/api/calibrations?exercise=' + this.data.exercise + '&view=' + this.data.view),
        api.request('/api/settings'),
      ]);
      this.setData({
        records: (d.items || []).map((x) =>
          Object.assign({}, x, { dateLabel: F.date(x.created_at) })
        ),
        activeId: s.active_calibration_id,
      });
    } catch (e) {
      this.setData({ error: e.message });
    }
  },
  capture(e) {
    const step = e.currentTarget.dataset.id;
    const exercise = step === 'standing' ? 'squat' : this.data.exercise,
      view = step === 'standing' ? 'side' : this.data.view;
    wx.navigateTo({
      url:
        '/pages/train/train?exercise=' +
        exercise +
        '&view=' +
        view +
        '&stage=' +
        step +
        '&target=' +
        (exercise === 'plank' ? 12 : 3),
    });
  },
  async submit() {
    this.setData({ busy: true, error: '' });
    try {
      const draft = getApp().globalData.calibrationDraft || {};
      const ids = ['standing', 'motion', 'hold']
        .map((k) => draft[k] && draft[k].id)
        .filter(Boolean);
      if (ids.length !== 3) throw new Error('请先采集全部三个阶段，本机会核验采集证据。');
      const r = await api.request('/api/calibrations', 'POST', {
        exercise: this.data.exercise,
        view: this.data.view,
        session_ids: ids,
        standing_seconds: 3,
        hold_seconds: 10,
      });
      this.setData({
        result: r,
        resultParams: F.rows(r.parameters),
        resultBounds: F.rows(r.bounds),
      });
      if (r.status === 'valid') {
        await api.request('/api/calibrations/' + r.id + '/activate', 'POST');
        api.toast('校准已通过并启用');
      }
      this.load();
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      this.setData({ busy: false });
    }
  },
  async activate(e) {
    try {
      await api.request('/api/calibrations/' + e.currentTarget.dataset.id + '/activate', 'POST');
      this.load();
      api.toast('已切换校准版本');
    } catch (err) {
      api.toast(err);
    }
  },
  async reset() {
    try {
      await api.request('/api/settings', 'PATCH', { active_calibration_id: null });
      this.setData({ activeId: null });
      api.toast('已恢复通用参数');
    } catch (e) {
      api.toast(e);
    }
  },
  async remove(e) {
    if (
      !(await api.confirm(
        '删除该校准版本？',
        '若它正在使用，将自动回退通用参数；已生成的历史报告仍保留版本信息。'
      ))
    )
      return;
    try {
      await api.request('/api/calibrations/' + e.currentTarget.dataset.id, 'DELETE');
      this.load();
    } catch (err) {
      api.toast(err);
    }
  },
});
