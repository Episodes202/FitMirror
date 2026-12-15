const api = require('../../utils/api'),
  F = require('../../utils/format'),
  coach = require('../../utils/coach'),
  replay = require('../../utils/replay');
Page({
  data: {
    loading: true,
    error: '',
    report: null,
    coach: null,
    replayReps: [],
    replayIndex: -1,
    replayPlaying: false,
    replayCaption: '',
    record: {},
    feedback: [],
    taskFeedback: [],
    metrics: [],
    comparison: [],
    showDetails: false,
    cycles: [],
    logs: [],
    exportPath: '',
    summary: {},
    coverage: '—',
    duration: '—',
    avg: '—',
    p95: '—',
    fps: '—',
    displayAvg: '—',
  },
  onLoad(q) {
    this.id = q.id;
    this.load();
  },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const s = await api.request('/api/sessions/' + this.id),
        m = s.summary || {};
      this.setData({
        report: s,
        record: F.record(s),
        summary: m,
        feedback: (s.feedback || []).filter((x) => x.kind !== 'task').map(F.feedback),
        taskFeedback: (s.feedback || []).filter((x) => x.kind === 'task').map(F.feedback),
        metrics: F.rows(s.metrics),
        comparison:
          s.comparison && s.comparison.metrics ? s.comparison.metrics.map(F.comparison) : [],
        cycles: (s.cycles || []).map((x, i) => ({ index: i + 1, text: JSON.stringify(x) })),
        logs: (s.state_log || []).map((x, i) => ({ index: i + 1, text: JSON.stringify(x) })),
        coverage: typeof m.coverage === 'number' ? Math.round(m.coverage * 100) + '%' : '—',
        duration: F.number(m.duration_seconds),
        avg: F.number(m.average_latency_ms),
        p95: F.number(m.p95_latency_ms),
        fps: F.number(m.fps),
        displayAvg: F.number(m.average_display_latency_ms),
      });
      this.loadCoach(s);
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  async loadCoach(s) {
    let history = [];
    try {
      history = (await api.request('/api/sessions?limit=50&exercise=' + s.exercise)).items || [];
    } catch (e) {}
    try {
      this.setData({ coach: coach.build(s, history) });
      this.setupReplay(s);
    } catch (e) {
      this.setData({ coach: null });
    }
  },
  setupReplay(s) {
    const reps = (s.cycles || [])
      .map((c, i) => ({
        index: i,
        label: String(i + 1),
        bad: !c.complete || (c.labels || []).length > 0,
        has: !!(c.replay && c.replay.data),
      }))
      .filter((r) => r.has);
    if (!reps.length) return;
    const first = reps.find((r) => r.bad) || reps[0];
    this.setData({ replayReps: reps }, () =>
      this.selectReplay({ currentTarget: { dataset: { index: first.index } } })
    );
  },
  onUnload() {
    clearTimeout(this._replayTimer);
  },
  async replayCanvas() {
    if (this._replay) return this._replay;
    if (typeof wx.createSelectorQuery !== 'function') return null;
    return new Promise((resolve) =>
      wx
        .createSelectorQuery()
        .in(this)
        .select('#replay')
        .fields({ node: true, size: true })
        .exec((res) => {
          const r = res && res[0];
          if (!r || !r.node) {
            resolve(null);
            return;
          }
          const ratio =
            (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio || 2;
          r.node.width = r.width * ratio;
          r.node.height = r.height * ratio;
          const c = r.node.getContext('2d');
          c.scale(ratio, ratio);
          this._replay = { c, width: r.width, height: r.height };
          resolve(this._replay);
        })
    );
  },
  async selectReplay(e) {
    const index = Number(e.currentTarget.dataset.index),
      s = this.data.report,
      cycle = s.cycles[index];
    const canvas = await this.replayCanvas();
    if (!canvas) return;
    const plan = replay.layout(cycle, canvas.width, canvas.height);
    if (!plan) return;
    clearTimeout(this._replayTimer);
    const tags = (cycle.labels || []).map((l) => F.LABELS[l] || l);
    this._plan = {
      plan,
      cycle,
      frame: plan.deepest,
      labels: replay.annotation(s.exercise, s.view, cycle, plan),
      bad: !cycle.complete || (cycle.labels || []).length > 0,
    };
    this.setData({
      replayIndex: index,
      replayPlaying: false,
      replayCaption:
        '第 ' +
        (index + 1) +
        ' 次 · ' +
        (cycle.complete ? '完整' : '半程') +
        (tags.length ? ' · ' + tags.join('、') : ' · 无提示'),
    });
    this.paintReplay();
  },
  paintReplay() {
    const p = this._plan;
    if (!p || !this._replay) return;
    replay.paint(this._replay.c, p.plan, p.frame, {
      width: this._replay.width,
      height: this._replay.height,
      bad: p.bad,
      labels: p.labels,
    });
  },
  toggleReplay() {
    const p = this._plan;
    if (!p) return;
    if (this.data.replayPlaying) {
      clearTimeout(this._replayTimer);
      this.setData({ replayPlaying: false });
      return;
    }
    this.setData({ replayPlaying: true });
    p.frame = 0;
    const step = () => {
      if (!this._plan || !this.data.replayPlaying) return;
      this.paintReplay();
      const t = p.plan.times;
      if (p.frame >= t.length - 1) {
        this._replayTimer = setTimeout(() => {
          p.frame = p.plan.deepest;
          this.paintReplay();
          this.setData({ replayPlaying: false });
        }, 700);
        return;
      }
      const wait = Math.max(
        30,
        (t[p.frame + 1] - t[p.frame]) * 1000 * (p.frame === p.plan.deepest ? 3 : 1)
      );
      p.frame++;
      this._replayTimer = setTimeout(step, wait);
    };
    step();
  },
  retest() {
    const s = this.data.report;
    wx.navigateTo({
      url:
        '/pages/train/train?exercise=' +
        s.exercise +
        '&view=' +
        s.view +
        '&baseline=' +
        s.id +
        '&target=' +
        (s.exercise === 'plank'
          ? s.target_seconds || this.data.summary.target_seconds || 30
          : s.target_reps || this.data.summary.target_reps || 5),
    });
  },
  toggle() {
    this.setData({ showDetails: !this.data.showDetails });
  },
  knowledge() {
    wx.navigateTo({
      url:
        '/pages/knowledge/knowledge?exercise=' +
        this.data.report.exercise +
        '&view=' +
        this.data.report.view,
    });
  },
  async export() {
    try {
      const data = await api.request('/api/sessions/' + this.id + '/export'),
        path = wx.env.USER_DATA_PATH + '/FitMirror-' + this.id + '.json';
      wx.getFileSystemManager().writeFileSync(path, JSON.stringify(data, null, 2), 'utf8');
      this.setData({ exportPath: path });
      if (wx.shareFileMessage) {
        wx.shareFileMessage({
          filePath: path,
          fileName: 'FitMirror-' + this.id + '.json',
          fail: () => api.toast('JSON 已保存，可点击下方复制报告内容。'),
        });
      } else api.toast('JSON 已保存，可复制报告内容。');
    } catch (e) {
      api.toast(e);
    }
  },
  shareCapture() {
    const c = this.data.report && this.data.report.capture;
    if (!c || !c.file) {
      api.toast('本次没有采集文件');
      return;
    }
    if (wx.shareFileMessage)
      wx.shareFileMessage({
        filePath: c.file,
        fileName:
          'FitMirror-capture-' +
          this.data.report.exercise +
          '-' +
          c.label +
          '-' +
          c.subject +
          '.jsonl',
        fail: () => api.toast('分享未完成，文件仍保存在本机'),
      });
    else api.toast('当前微信不支持分享文件');
  },
  async copy() {
    try {
      const data = await api.request('/api/sessions/' + this.id + '/export');
      wx.setClipboardData({ data: JSON.stringify(data, null, 2) });
    } catch (e) {
      api.toast(e);
    }
  },
  async remove() {
    if (
      !(await api.confirm(
        '删除这次训练？',
        '这次本机训练的指标和证据将删除，无法恢复。云备份不会自动变化。'
      ))
    )
      return;
    try {
      await api.request('/api/sessions/' + this.id, 'DELETE');
      wx.switchTab({ url: '/pages/history/history' });
    } catch (e) {
      api.toast(e);
    }
  },
});
