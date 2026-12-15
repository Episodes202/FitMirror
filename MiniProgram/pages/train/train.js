const api = require('../../utils/api'),
  F = require('../../utils/format'),
  pose = require('../../utils/pose'),
  poseEngines = require('../../utils/pose-engines'),
  liveCoach = require('../../utils/live-coach'),
  voice = require('../../utils/voice'),
  shadow = require('../../utils/shadow'),
  coach = require('../../utils/coach');
const CAPTURE_LABELS = {
  squat: [
    ['standard', '标准动作'],
    ['squat_depth', '深度不够'],
    ['squat_trunk_lean', '躯干前倾'],
    ['squat_trunk_shin', '膝过度前移'],
    ['squat_knee_valgus', '膝内扣'],
    ['squat_stance_wide', '站距过宽'],
  ],
  pushup: [
    ['standard', '标准动作'],
    ['pushup_depth', '幅度不够'],
    ['pushup_hip_sag', '塌腰'],
    ['pushup_instability', '身体不稳'],
  ],
  plank: [
    ['standard', '标准动作'],
    ['plank_hip_sag', '腰部下沉'],
    ['plank_hips_high', '臀部过高'],
  ],
};
const SCENARIOS = [
  { id: 'standard', name: '标准动作' },
  { id: 'errors', name: '典型偏差' },
  { id: 'half', name: '半程尝试' },
  { id: 'interruption', name: '跟踪中断' },
  { id: 'mixed', name: '5 完整 + 2 半程' },
  { id: 'bottom_jitter', name: '最低点抖动' },
  { id: 'pause', name: '长时间停顿' },
];
Page({
  data: {
    exercise: 'squat',
    exerciseName: '深蹲',
    view: 'side',
    viewIndex: 0,
    views: ['侧面', '正面'],
    target: '5',
    source: 'camera',
    scenario: 'standard',
    scenarios: SCENARIOS,
    active: false,
    paused: false,
    busy: false,
    error: '',
    cameraOn: false,
    previewMounted: false,
    previewCanvasId: '',
    previewReady: false,
    previewFps: '—',
    cameraSwitching: false,
    poseTiming: '',
    prepareText: '',
    device: 'back',
    poseEngine: poseEngines.DEFAULT_ENGINE,
    poseEngines: poseEngines.options(),
    mirror: false,
    sessionId: '',
    phase: '等待开始',
    qualityText: '尚未评价',
    qualityValid: false,
    reps: 0,
    hold: '0.0',
    partial: 0,
    confidence: '—',
    confidenceLabel: '关键点可用度',
    countReason: '',
    countAngle: null,
    countReady: null,
    countBottom: null,
    latency: '—',
    feedback: [],
    progress: 0,
    calibrationStage: '',
    calibrationStageName: '',
    baseline: '',
    calibrationId: null,
    calibrationLabel: '通用参数',
    processed: 0,
    modelAvailable: null,
    sourceLabel: '实时相机',
    features: [],
    countdown: 0,
    voiceOn: true,
    shadowOn: true,
    liveTip: '',
    focus: null,
    captureOn: false,
    captureLabels: [],
    captureIndex: 0,
    captureSubject: 'S1',
  },
  onLoad(q) {
    const exercise = F.EXERCISES.find((x) => x.id === q.exercise) || F.EXERCISES[0];
    this.setData({
      exercise: exercise.id,
      exerciseName: exercise.name,
      views: exercise.views,
      target: String(q.target || exercise.target),
      baseline: q.baseline || '',
      view: q.view === 'front' ? 'front' : 'side',
      viewIndex: q.view === 'front' ? 1 : 0,
      calibrationStage: q.stage || '',
      calibrationStageName:
        { standing: '自然站立', motion: '3 次低强度动作', hold: '标准姿势保持' }[q.stage] || '',
    });
    this._frameId = 0;
    this._closed = false;
    this._timer = null;
    this._cameraEpoch = 0;
    this._previewEpoch = 0;
    this._ready = false;
    this._visible = true;
    this._pageScrollTop = 0;
    this._previewSamples = [];
    this._immersive = false;
    this.layoutInsets();
    this.loadSettings().then(() => this.warmPoseEngine());
    this.loadFocus();
    this.setData({ captureLabels: CAPTURE_LABELS[exercise.id].map((x) => x[1]) });
  },
  toggleCapture() {
    this.setData({ captureOn: !this.data.captureOn });
  },
  setCaptureLabel(e) {
    this.setData({ captureIndex: Number(e.detail.value) });
  },
  setCaptureSubject(e) {
    this.setData({
      captureSubject:
        String(e.detail.value || '')
          .trim()
          .slice(0, 20) || 'S1',
    });
  },
  async loadFocus() {
    if (this.data.calibrationStage) return;
    try {
      const items = (
        (await api.request('/api/sessions?limit=20&exercise=' + this.data.exercise)).items || []
      ).filter(
        (s) =>
          s.view === this.data.view && s.source !== 'demo' && s.status === 'finished' && s.summary
      );
      if (!items.length) return;
      const c = coach.build(items[0], items.slice(1)),
        top = c && c.priorities[0];
      if (top && !this._closed)
        this.setData({
          focus: { title: top.title, cue: (top.cues || [])[0] || '', drill: top.drill || '' },
        });
    } catch (e) {}
  },
  toggleVoice() {
    const on = !this.data.voiceOn;
    this.setData({ voiceOn: on });
    if (this._voice) this._voice.setEnabled(on);
  },
  toggleShadow() {
    this.setData({ shadowOn: !this.data.shadowOn });
    this.redrawPreview();
  },
  coachOverlay(result, points, frame) {
    if (!this._live) return null;
    const out = this._live.update(result, points, frame.width / frame.height);
    if (this._voice && out.speech.length) this._voice.say(out.speech);
    if (out.tip !== this.data.liveTip) this.setData({ liveTip: out.tip });
    let shade = null;
    if (this.data.shadowOn && result.quality && result.quality.valid) {
      try {
        shade = shadow.shadowPose(
          this.data.exercise,
          this.data.view,
          points,
          frame.width,
          frame.height,
          result.features,
          this._shadowState
        );
      } catch (e) {
        shade = null;
      }
    }
    return { shadow: shade, guides: out.overlay.guides, highlight: out.overlay.highlight };
  },
  warmPoseEngine() {
    if (this._closed || this.data.source === 'demo') return;
    try {
      const engine = poseEngines.get(this.data.poseEngine);
      if (typeof engine.prepare === 'function' && engine.supported())
        engine.prepare().catch(() => {});
    } catch (_) {}
  },
  // Safe-area insets for the custom navigation bar and the full-screen training overlay.
  layoutInsets() {
    let info = {},
      menu = null;
    try {
      info = wx.getWindowInfo
        ? wx.getWindowInfo()
        : wx.getSystemInfoSync
          ? wx.getSystemInfoSync()
          : {};
    } catch (e) {}
    try {
      menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
    } catch (e) {}
    const statusBar = info.statusBarHeight || 20,
      screen = info.screenHeight || info.windowHeight || 667;
    const navBar =
      menu && menu.height && menu.top > statusBar ? (menu.top - statusBar) * 2 + menu.height : 44;
    const hudTop = menu && menu.bottom ? menu.bottom + 8 : statusBar + navBar + 8;
    const hudBottom =
      (info.safeArea && info.safeArea.bottom ? Math.max(0, screen - info.safeArea.bottom) : 0) + 14;
    this.setData({ statusBar, navBar, hudTop, hudBottom });
  },
  goBack() {
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    if (pages.length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/index/index' });
  },
  // Entering / leaving training resizes the preview canvas; re-measure so the
  // frame, skeleton, shadow and guides keep using one transform for the new size.
  syncImmersive() {
    const on = !!this.data.active;
    if (on === this._immersive || this._closed) return;
    this._immersive = on;
    try {
      if (wx.setNavigationBarColor)
        wx.setNavigationBarColor({
          frontColor: on ? '#ffffff' : '#000000',
          backgroundColor: on ? '#000000' : '#F5F7F8',
          fail() {},
        });
    } catch (e) {}
    try {
      if (wx.setKeepScreenOn) wx.setKeepScreenOn({ keepScreenOn: on, fail() {} });
    } catch (e) {}
    if (on && wx.pageScrollTo)
      try {
        wx.pageScrollTo({ scrollTop: 0, duration: 0, fail() {} });
      } catch (e) {}
    if (this.data.previewMounted)
      setTimeout(() => {
        if (!this._closed)
          this.measurePreview()
            .then(() => this.redrawPreview())
            .catch((e) => this.setData({ error: e.message }));
      }, 60);
  },
  onReady() {
    this._ready = true;
    this.mountPreview().catch((e) => {
      if (!this._closed) this.setData({ error: e.message });
    });
  },
  onShow() {
    this._visible = true;
    if (this._ready && !this._closed)
      this.mountPreview().catch((e) => this.setData({ error: e.message }));
  },
  onPageScroll(event) {
    this._pageScrollTop = Math.max(0, Number(event.scrollTop) || 0);
  },
  onResize() {
    if (this.data.previewMounted)
      this.measurePreview()
        .then(() => this.redrawPreview())
        .catch((e) => this.setData({ error: e.message }));
  },
  mountPreview() {
    if (this._closed || this._visible === false) return Promise.resolve(false);
    if (this._previewMounting) return this._previewMounting;
    if (this.data.previewMounted && this._poseCanvas) return Promise.resolve(true);
    const epoch = (this._previewEpoch || 0) + 1;
    this._previewEpoch = epoch;
    const id =
      'fitmirror-preview-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
    const work = new Promise((resolve, reject) => {
      this.setData({ previewMounted: true, previewCanvasId: id, previewReady: false }, () => {
        const attach = () => {
          if (this._closed || this._visible === false || epoch !== this._previewEpoch) {
            resolve(false);
            return;
          }
          this.measurePreview()
            .then(async (ready) => {
              if (ready) await this.refreshPreviewLayout(epoch, id);
              return (
                ready && !this._closed && this._visible !== false && epoch === this._previewEpoch
              );
            })
            .then(resolve, reject);
        };
        if (typeof wx.nextTick === 'function') wx.nextTick(attach);
        else Promise.resolve().then(attach);
      });
    });
    const pending = work.finally(() => {
      if (this._previewMounting === pending) this._previewMounting = null;
    });
    this._previewMounting = pending;
    return pending;
  },
  unmountPreview() {
    this._previewEpoch = (this._previewEpoch || 0) + 1;
    this._previewMounting = null;
    this._lastPreview = null;
    pose.release(this);
    if (!this._closed) this.setData({ previewMounted: false, previewReady: false });
  },
  async refreshPreviewLayout(epoch, id) {
    // DevTools can retain a previous page's native Canvas scroll offset even when
    // the new DOM rect and pixel buffer are correct. A one-pixel round trip makes
    // that compositor update its layout. Never execute this compatibility path on
    // a physical device or after this page/Canvas instance has become inactive.
    let info = {};
    try {
      info = wx.getDeviceInfo
        ? wx.getDeviceInfo()
        : wx.getSystemInfoSync
          ? wx.getSystemInfoSync()
          : {};
    } catch (error) {
      return false;
    }
    if (info.platform !== 'devtools' || typeof wx.pageScrollTo !== 'function') return false;
    const current = () => {
      if (
        this._closed ||
        this._visible === false ||
        !this.data.previewMounted ||
        epoch !== this._previewEpoch ||
        id !== this.data.previewCanvasId
      )
        return false;
      if (typeof getCurrentPages === 'function') {
        const pages = getCurrentPages();
        if (pages.length && pages[pages.length - 1] !== this) return false;
      }
      return true;
    };
    if (!current()) return false;
    let original = Math.max(0, Number(this._pageScrollTop) || 0);
    if (typeof wx.createSelectorQuery === 'function')
      original = await new Promise((resolve) => {
        let done = false;
        const finish = (value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => finish(original), 300);
        try {
          const query = wx.createSelectorQuery();
          if (typeof query.selectViewport !== 'function') {
            finish(original);
            return;
          }
          query
            .selectViewport()
            .scrollOffset()
            .exec((results) => {
              const top = results && results[0] && results[0].scrollTop;
              finish(Number.isFinite(top) ? Math.max(0, top) : original);
            });
        } catch (error) {
          finish(original);
        }
      });
    if (!current()) return false;
    const scroll = (top) =>
      new Promise((resolve) => {
        if (!current()) {
          resolve(false);
          return;
        }
        let done = false;
        const finish = (value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => finish(false), 500);
        try {
          wx.pageScrollTo({
            scrollTop: top,
            duration: 0,
            success: () => finish(true),
            fail: () => finish(false),
            complete: (result) => {
              if (!done) finish(!!(result && /:ok$/.test(result.errMsg || '')));
            },
          });
        } catch (error) {
          finish(false);
        }
      });
    if (!(await scroll(original > 0 ? original - 1 : 1)) || !current()) return false;
    if (!(await scroll(original)) || !current()) return false;
    this._pageScrollTop = original;
    this._devtoolsPreviewRefresh = { canvasId: id, scrollTop: original };
    this.redrawPreview();
    return true;
  },
  measurePreview() {
    if (
      typeof wx.createSelectorQuery !== 'function' ||
      !this.data.previewMounted ||
      !this.data.previewCanvasId
    )
      return Promise.resolve(false);
    const epoch = this._previewEpoch,
      id = this.data.previewCanvasId;
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve(false);
        }
      }, 1500);
      wx.createSelectorQuery()
        .in(this)
        .select('#' + id)
        .fields({ node: true, size: true })
        .exec((results) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (
            this._closed ||
            this._visible === false ||
            epoch !== this._previewEpoch ||
            id !== this.data.previewCanvasId ||
            !this.data.previewMounted
          ) {
            resolve(false);
            return;
          }
          const result = results && results[0];
          if (!result || !result.node || !result.width || !result.height) {
            resolve(false);
            return;
          }
          try {
            if (
              !this._poseCanvas ||
              this._poseCanvas.node !== result.node ||
              this._poseCanvas.width !== result.width ||
              this._poseCanvas.height !== result.height
            ) {
              const info = wx.getWindowInfo
                ? wx.getWindowInfo()
                : wx.getSystemInfoSync
                  ? wx.getSystemInfoSync()
                  : {};
              pose.attach(this, result.node, result.width, result.height, info.pixelRatio || 1);
            }
            resolve(true);
          } catch (error) {
            reject(error);
          }
        });
    });
  },
  redrawPreview() {
    const item = this._lastPreview;
    if (!item || !this._poseCanvas || this._closed) return;
    pose.draw(
      this,
      item.points,
      item.valid && !this.data.paused,
      this.data.mirror,
      this._canvasWidth,
      this._canvasHeight,
      item.width,
      item.height,
      {
        data: item.data,
        fit: item.data ? 'cover' : 'contain',
        rotation: 0,
        overlay:
          item.overlay && !this.data.shadowOn
            ? Object.assign({}, item.overlay, { shadow: null })
            : item.overlay,
      }
    );
  },
  waitForFrame() {
    return new Promise((resolve) => {
      const check = () => (this._inflight ? setTimeout(check, 20) : resolve());
      check();
    });
  },
  stopListener() {
    if (this._listener) {
      try {
        this._listener.stop();
      } catch (error) {}
      this._listener = null;
    }
  },
  async loadSettings() {
    try {
      const [health, settings, cals] = await Promise.all([
        api.request('/api/health'),
        api.request('/api/settings'),
        api.request('/api/calibrations?exercise=' + this.data.exercise + '&view=' + this.data.view),
      ]);
      const active = (cals.items || []).find(
        (x) => x.id === settings.active_calibration_id && x.status === 'valid'
      );
      this.setData({
        modelAvailable: health.pose_available,
        poseEngine: poseEngines.normalize(settings.pose_engine),
        calibrationId: active ? active.id : null,
        calibrationLabel: active ? '个体校准 ' + (active.version || '') : '通用参数',
      });
    } catch (e) {
      this.setData({ error: e.message });
    }
  },
  onHide() {
    this._visible = false;
    if (this.data.active && this.data.source === 'video') this.cancelVideo();
    else if (this.data.active && !this.data.paused) this.pause();
    this.unmountPreview();
  },
  onUnload() {
    this._closed = true;
    if (this._immersive && wx.setKeepScreenOn)
      try {
        wx.setKeepScreenOn({ keepScreenOn: false, fail() {} });
      } catch (e) {}
    this.cleanup();
    if (this._voice) {
      this._voice.destroy();
      this._voice = null;
    }
    if (this.data.sessionId && this.data.active)
      api.interruptSession(this.data.sessionId).catch(() => {});
  },
  cleanup() {
    clearTimeout(this._timer);
    if (this._voice) this._voice.setEnabled(false);
    this._live = null;
    api.cancelUpload(this.data.sessionId);
    this._cameraEpoch++;
    this.stopListener();
    this._frames = null;
    this._lastPreview = null;
    this._previewSamples = [];
    this.unmountPreview();
    if (!this._closed) this.setData({ previewReady: false, previewFps: '—' });
  },
  setSource(e) {
    if (this.data.active) return;
    this.setData({
      source: e.currentTarget.dataset.source,
      error: '',
      sourceLabel: { camera: '实时相机', demo: '模拟骨架 · 加速回放', video: '本地视频' }[
        e.currentTarget.dataset.source
      ],
    });
  },
  setScenario(e) {
    this.setData({ scenario: e.currentTarget.dataset.id });
  },
  setView(e) {
    this.setData({
      viewIndex: Number(e.detail.value),
      view: Number(e.detail.value) === 1 ? 'front' : 'side',
    });
    this.loadSettings();
  },
  setTarget(e) {
    this.setData({ target: e.detail.value });
  },
  async flip() {
    if (this._switchingCamera || !this.data.active) return;
    this._switchingCamera = true;
    this._cameraEpoch++;
    this.stopListener();
    api.pauseCapture(this.data.sessionId);
    this._lastPreview = null;
    this._previewSamples = [];
    pose.clear(this);
    this.setData({
      cameraOn: false,
      previewReady: false,
      previewFps: '—',
      cameraSwitching: true,
      qualityValid: false,
      phase: '等待起始姿态',
      countReason: '',
      countAngle: null,
      confidence: '—',
      qualityText: '正在切换镜头，等待新画面',
      feedback: [],
    });
    try {
      await this.waitForFrame();
      if (this._closed || !this.data.active) return;
      const device = this.data.device === 'back' ? 'front' : 'back';
      await new Promise((resolve) => this.setData({ device, mirror: device === 'front' }, resolve));
      if (!this.data.paused) this.setData({ cameraOn: true });
    } finally {
      this._switchingCamera = false;
      if (!this._closed) this.setData({ cameraSwitching: false });
    }
  },
  setDevice(e) {
    if (this.data.active) return;
    const device = e.currentTarget.dataset.device === 'front' ? 'front' : 'back';
    this.setData({ device, mirror: device === 'front' });
  },
  async prepareEngine() {
    let id = this.data.poseEngine,
      switched = '';
    for (;;) {
      const engine = poseEngines.get(id);
      if (typeof engine.prepare !== 'function') return switched;
      try {
        await engine.prepare();
        return switched;
      } catch (error) {
        const next = poseEngines.fallback(id);
        if (!next) throw error;
        await api.request('/api/settings', 'PATCH', { pose_engine: next });
        switched = poseEngines.label(id) + '模型在本机无法加载，已改用' + poseEngines.label(next);
        this.setData({ poseEngine: next });
        id = next;
      }
    }
  },
  async setPoseEngine(e) {
    const engine = poseEngines.normalize(e.currentTarget.dataset.engine);
    if (this.data.active || this.data.busy || engine === this.data.poseEngine) return;
    try {
      await api.request('/api/settings', 'PATCH', { pose_engine: engine });
      this.setData({ poseEngine: engine, error: '' });
      this.warmPoseEngine();
    } catch (error) {
      this.setData({ error: error.message });
    }
  },
  toggleMirror() {
    this.setData({ mirror: !this.data.mirror });
    this.redrawPreview();
  },
  settings() {
    wx.switchTab({ url: '/pages/profile/profile' });
  },
  calibrate() {
    wx.navigateTo({
      url:
        '/pages/calibration/calibration?exercise=' + this.data.exercise + '&view=' + this.data.view,
    });
  },
  async start() {
    if (this.data.busy || this.data.active) return;
    const target = Number(this.data.target);
    if (
      !Number.isInteger(target) ||
      (this.data.exercise === 'plank' ? target < 5 || target > 600 : target < 1 || target > 100)
    ) {
      api.toast(
        this.data.exercise === 'plank' ? '时长请输入 5–600 秒的整数' : '次数请输入 1–100 的整数'
      );
      return;
    }
    this.setData({ busy: true, error: '' });
    try {
      if (!(await api.consent())) return;
      if (this.data.source === 'camera') {
        const health = await api.request('/api/health');
        if (!health.pose_available)
          throw new Error(
            health.model_status.message ||
              '当前设备不支持所选的本机人体识别模型，可切换识别模型后重试。离线样例仍可运行。'
          );
        await new Promise((resolve, reject) =>
          wx.authorize({
            scope: 'scope.camera',
            success: resolve,
            fail: () =>
              reject(
                new Error('未获得相机权限。请在微信设置中允许使用相机，或选择视频 / 模拟样例。')
              ),
          })
        );
      }
      if (this.data.source !== 'demo') {
        const began = Date.now();
        if (wx.showLoading) wx.showLoading({ title: '准备识别模型', mask: true });
        let switched = '';
        try {
          switched = await this.prepareEngine();
        } finally {
          if (wx.hideLoading) wx.hideLoading();
        }
        const waited = (Date.now() - began) / 1000;
        this.setData({
          prepareText:
            (switched ? switched + ' · ' : '') +
            (waited >= 0.1 ? '模型准备 ' + waited.toFixed(1) + ' 秒' : ''),
        });
        if (switched) api.toast(switched);
      }
      let file = null;
      if (this.data.source === 'video') {
        file = await this.chooseVideo();
        if (!file) return;
      }
      const s = await api.request('/api/sessions', 'POST', {
        pose_engine: this.data.poseEngine,
        exercise: this.data.exercise,
        view: this.data.view,
        target_reps: this.data.exercise === 'plank' ? 5 : target,
        target_seconds: this.data.exercise === 'plank' ? target : 30,
        source: this.data.source,
        calibration_id: this.data.calibrationStage ? null : this.data.calibrationId,
        baseline_session_id: this.data.baseline || null,
        purpose: this.data.calibrationStage ? 'calibration' : 'training',
        capture:
          this.data.captureOn && this.data.source !== 'demo' && !this.data.calibrationStage
            ? {
                label: CAPTURE_LABELS[this.data.exercise][this.data.captureIndex][0],
                subject: this.data.captureSubject,
              }
            : null,
        calibration_stage: this.data.calibrationStage || null,
      });
      this._cameraEpoch++;
      this._previewSamples = [];
      this._lastPreview = null;
      this._frameId = 0;
      this._processed = 0;
      this._dropped = 0;
      this._lastCapture = 0;
      this._inflight = false;
      this._session = s;
      this._live = liveCoach.create({
        exercise: this.data.exercise,
        target: this.data.exercise === 'plank' ? target : null,
      });
      this._shadowState = {};
      if (!this._voice) this._voice = voice.create();
      this._voice.setEnabled(this.data.voiceOn && this.data.source !== 'video');
      if (this.data.source === 'camera') this._voice.say(['start']);
      this.setData(
        {
          liveTip: '',
          sessionId: s.id,
          active: true,
          paused: false,
          previewReady: false,
          previewFps: '—',
          qualityValid: false,
          countReason: '',
          countAngle: null,
          countReady: null,
          countBottom: null,
          confidence: '—',
          reps: 0,
          hold: '0.0',
          partial: 0,
          feedback: [],
          processed: 0,
          phase: '等待有效姿态',
          qualityText: '正在检查人体入镜和关键点',
          cameraOn: this.data.source === 'camera',
        },
        () => this.syncImmersive()
      );
      if (this.data.source === 'demo') await this.playDemo();
      if (this.data.source === 'video') {
        this._cancelingVideo = false;
        this._videoTask = api.upload(s.id, file.tempFilePath, (e) => {
          if (!this._closed)
            this.setData({
              progress: e.progress,
              phase: e.stage || (e.progress === 100 ? '本地视频分析完成' : '正在本机分析视频'),
            });
        });
        const report = await this._videoTask;
        this._videoTask = null;
        this.goReport(report);
      }
    } catch (e) {
      if (this._closed || this._cancelingVideo) return;
      this.setData({ error: e.message });
      if (!this.data.sessionId)
        this.setData({ active: false, cameraOn: false }, () => this.syncImmersive());
    } finally {
      if (!this._closed) this.setData({ busy: false });
    }
  },
  chooseVideo() {
    return new Promise((resolve, reject) =>
      wx.chooseVideo({
        sourceType: ['album'],
        compressed: true,
        maxDuration: 180,
        success: (r) => {
          if (r.size > 100 * 1024 * 1024) reject(new Error('请选择小于 100 MB 的视频'));
          else resolve(r);
        },
        fail: (e) =>
          e.errMsg.indexOf('cancel') >= 0 ? resolve(null) : reject(new Error('无法读取所选视频')),
      })
    );
  },
  async cameraReady() {
    if (!this.data.active || this.data.source !== 'camera' || this.data.paused) return;
    const epoch = this._cameraEpoch;
    try {
      const ready = await this.mountPreview();
      if (this._closed || epoch !== this._cameraEpoch || !this.data.active || this.data.paused)
        return;
      if (!ready || typeof wx.createOffscreenCanvas !== 'function')
        throw new Error('当前微信不支持同帧分析预览，请更新微信后重试');
      this.stopListener();
      const context = wx.createCameraContext();
      this._listener = context.onCameraFrame((frame) => {
        if (epoch === this._cameraEpoch) this.onCameraFrame(frame);
      });
      this._listener.start({
        fail: () => {
          if (epoch === this._cameraEpoch)
            this.cameraError({
              detail: { errMsg: '当前设备不支持实时相机帧，请使用真机或视频分析' },
            });
        },
      });
    } catch (e) {
      if (epoch === this._cameraEpoch) this.cameraError({ detail: { errMsg: e.message } });
    }
  },
  cameraError(e) {
    this._cameraEpoch++;
    this.stopListener();
    if (this.data.sessionId) api.pauseCapture(this.data.sessionId);
    this._lastPreview = null;
    pose.clear(this);
    this.setData({
      error:
        '相机不可用：' + (e.detail.errMsg || '请在真机打开并授权相机。开发者工具可使用模拟样例。'),
      qualityText: '无法评价',
      qualityValid: false,
      phase: '相机未就绪',
      cameraOn: false,
      previewReady: false,
      paused: true,
    });
  },
  onCameraFrame(frame) {
    const now = Date.now(),
      epoch = this._cameraEpoch;
    if (!this.data.active || this.data.paused || this._closed || this._switchingCamera) return;
    if (this._inflight || now - this._lastCapture < 66) {
      this._dropped = (this._dropped || 0) + 1;
      return;
    }
    this._lastCapture = now;
    try {
      const owned = pose.copyRGBAFrame(frame);
      this.sendFrame(
        {
          frame_id: ++this._frameId,
          timestamp: now,
          width: owned.width,
          height: owned.height,
          image_format: 'rgba',
          data: owned.data,
        },
        epoch
      ).catch((e) => {
        if (epoch === this._cameraEpoch) this.failFrame(e);
      });
    } catch (error) {
      if (epoch === this._cameraEpoch) this.failFrame(error);
    }
  },
  async sendFrame(frame, epoch = this._cameraEpoch) {
    frame = {
      frame_id: frame.frame_id,
      timestamp: frame.timestamp,
      width: frame.width,
      height: frame.height,
      ...(frame.landmarks
        ? { landmarks: frame.landmarks }
        : { data: frame.data, image_format: frame.image_format }),
    };
    this._inflight = true;
    const began = Date.now();
    try {
      const result = await api.request(
        '/api/sessions/' + this.data.sessionId + '/frames',
        'POST',
        frame,
        30000
      );
      if (this._closed || this._visible === false || epoch !== this._cameraEpoch) return result;
      const q = result.quality || {},
        counting = result.counting || {},
        score = typeof q.minimum_score === 'number' ? q.minimum_score : q.score;
      this._processed++;
      this.setData({
        phase: result.phase_name || result.phase || '等待姿态',
        qualityValid: !!q.valid && !this.data.paused,
        qualityText: this.data.paused
          ? '已暂停 · 不计入有效训练'
          : q.valid
            ? '正在评价'
            : q.reason || '关键点不足，无法评价',
        reps: result.reps || 0,
        hold: Number(result.hold_seconds || 0).toFixed(1),
        partial: result.partial_reps || 0,
        confidence: typeof score === 'number' ? Math.round(score * 100) + '%' : '—',
        confidenceLabel: typeof q.minimum_score === 'number' ? '最弱关键点可见度' : '关键点可用度',
        countReason: counting.message || '',
        countAngle: Number.isFinite(counting.angle) ? Math.round(counting.angle) : null,
        countReady:
          counting.thresholds && Number.isFinite(counting.thresholds.ready)
            ? Math.round(counting.thresholds.ready)
            : null,
        countBottom:
          counting.thresholds && Number.isFinite(counting.thresholds.bottom)
            ? Math.round(counting.thresholds.bottom)
            : null,
        latency: String(Date.now() - began),
        poseTiming: result.pose_timing
          ? '裁剪 ' +
            result.pose_timing.crop_ms +
            ' ms' +
            (result.pose_timing.native_crop ? '' : '（JS）') +
            ' · 推理 ' +
            result.pose_timing.inference_ms +
            ' ms' +
            (result.pose_timing.runs > 1 ? '（' + result.pose_timing.runs + ' 次）' : '')
          : '',
        feedback: q.valid && !this.data.paused ? (result.feedback || []).map(F.feedback) : [],
        features: q.valid ? F.rows(result.features || {}).slice(0, 4) : [],
        processed: this._processed,
        error: '',
        progress: this._frames ? Math.round((this._demoIndex / this._frames.length) * 100) : 0,
      });
      if (!this._poseCanvas && typeof wx.createSelectorQuery === 'function') {
        if (!(await this.mountPreview())) throw new Error('分析预览尚未就绪，请重新开始');
        if (this._closed || this._visible === false || epoch !== this._cameraEpoch) return result;
      }
      const previewPoints = result.landmarks || frame.landmarks || [];
      this._lastPreview = {
        points: previewPoints,
        valid: !!q.valid,
        width: frame.width,
        height: frame.height,
        data: this.data.source === 'camera' ? frame.data : undefined,
        overlay: this.data.paused ? null : this.coachOverlay(result, previewPoints, frame),
      };
      pose.draw(
        this,
        this._lastPreview.points,
        !!q.valid && !this.data.paused,
        this.data.mirror,
        this._canvasWidth || 320,
        this._canvasHeight || 280,
        frame.width,
        frame.height,
        {
          data: this._lastPreview.data,
          fit: this.data.source === 'camera' ? 'cover' : 'contain',
          rotation: 0,
          overlay: this._lastPreview.overlay,
        }
      );
      if (this.data.source === 'camera') {
        const displayed = Date.now();
        this._previewSamples = (this._previewSamples || []).concat(displayed).slice(-12);
        const span = displayed - this._previewSamples[0];
        this.setData({
          previewReady: true,
          previewFps:
            span > 0 ? (((this._previewSamples.length - 1) * 1000) / span).toFixed(1) : '—',
        });
      }
      if (this.data.source === 'camera' && this._processed % 10 === 0) {
        await new Promise((resolve) => this.setData({}, resolve));
        await api
          .request('/api/sessions/' + this.data.sessionId + '/telemetry', 'POST', {
            frame_id: frame.frame_id,
            capture_to_display_ms: Math.max(0, Date.now() - frame.timestamp),
            transport_ms: Date.now() - began,
            dropped_frames: this._dropped || 0,
          })
          .catch(() => {});
      }
      return result;
    } finally {
      this._inflight = false;
    }
  },
  failFrame(e) {
    if (this._closed) return;
    if (this.data.source === 'camera') this.pause();
    this.setData({
      error: e.message,
      paused: true,
      qualityValid: false,
      qualityText: '本机分析已暂停，请查看提示',
      feedback: [],
    });
  },
  async playDemo() {
    const d = await api.request(
      '/api/demo/' +
        this.data.exercise +
        '?scenario=' +
        encodeURIComponent(
          this.data.calibrationStage
            ? {
                standing: 'calibration_standing',
                motion: 'calibration_cycles',
                hold: 'calibration_hold',
              }[this.data.calibrationStage]
            : this.data.scenario
        ) +
        '&view=' +
        this.data.view
    );
    this._frames = d.frames || [];
    this._demoIndex = 0;
    if (!this._frames.length) throw new Error('本地样例未返回可回放帧');
    this.tickDemo();
  },
  async tickDemo() {
    if (this._closed || !this.data.active || this.data.paused || !this._frames) return;
    if (this._demoIndex >= this._frames.length) {
      await this.finish();
      return;
    }
    try {
      await this.sendFrame(this._frames[this._demoIndex++]);
      if (!this._closed) this._timer = setTimeout(() => this.tickDemo(), 5);
    } catch (e) {
      this.failFrame(e);
    }
  },
  async cancelVideo() {
    if (this.data.canceling) return;
    this._cancelingVideo = true;
    this.setData({ canceling: true, phase: '正在停止本机视频分析' });
    api.cancelUpload(this.data.sessionId);
    try {
      if (this._videoTask) await this._videoTask.catch(() => {});
      if (this.data.active && !this._closed) await this.finish();
    } finally {
      if (!this._closed) this.setData({ canceling: false });
    }
  },
  togglePause() {
    if (this.data.paused) this.resume();
    else this.pause();
  },
  pause() {
    if (!this.data.active) return;
    clearTimeout(this._timer);
    if (this.data.source === 'camera') {
      this._cameraEpoch++;
      this.stopListener();
      api.pauseCapture(this.data.sessionId);
      this._lastPreview = null;
      this._previewSamples = [];
      pose.clear(this);
      this.setData({ cameraOn: false, previewReady: false, previewFps: '—' });
    }
    this.setData({
      paused: true,
      qualityValid: false,
      qualityText: '已暂停 · 不计入有效训练',
      feedback: [],
    });
  },
  async resume() {
    if (!this.data.active) return;
    const epoch = this._cameraEpoch;
    this.setData({ error: '', paused: false, qualityText: '恢复后重新确认起始姿态' });
    if (this.data.source === 'demo') this.tickDemo();
    if (this.data.source === 'camera') {
      await this.waitForFrame();
      if (!this._closed && epoch === this._cameraEpoch && this.data.active && !this.data.paused)
        this.setData({ cameraOn: true });
    }
  },
  async finish() {
    if (!this.data.sessionId || this._finishing) return;
    this._finishing = true;
    clearTimeout(this._timer);
    this.setData({ busy: true, paused: true });
    try {
      if (this._inflight) {
        await new Promise((resolve) => {
          const check = () => (this._inflight ? setTimeout(check, 50) : resolve());
          check();
        });
      }
      const s = await api.request('/api/sessions/' + this.data.sessionId + '/finish', 'POST');
      this.goReport(s);
    } catch (e) {
      if (e.status === 404 || e.status === 409) {
        this.cleanup();
        this.setData(
          {
            active: false,
            cameraOn: false,
            paused: false,
            sessionId: '',
            busy: false,
            feedback: [],
            qualityValid: false,
            qualityText: '会话已中断，请重新开始',
            phase: '等待开始',
            error: e.message + '。可开始新一轮训练；已有记录可在历史中查看。',
          },
          () => this.syncImmersive()
        );
      } else this.setData({ error: e.message, busy: false });
    } finally {
      this._finishing = false;
    }
  },
  goReport(s) {
    this.cleanup();
    this.setData({ active: false, cameraOn: false, busy: false }, () => this.syncImmersive());
    if (this.data.calibrationStage) {
      const app = getApp();
      if (!app.globalData.calibrationDraft) app.globalData.calibrationDraft = {};
      app.globalData.calibrationDraft[this.data.calibrationStage] = s;
      wx.navigateBack();
      return;
    }
    wx.redirectTo({ url: '/pages/report/report?id=' + s.id });
  },
});
