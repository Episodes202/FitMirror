App({
  globalData: { calibrationDraft: null },
  onLaunch() {
    try {
      require('./utils/local-store').initialize();
    } catch (error) {
      this.globalData.storageError = error.message;
    }
    // Warm the selected pose model in the background (subpackage download, model
    // file and inference session) so training does not wait for it.
    setTimeout(() => {
      require('./utils/local-store')
        .route('/api/settings')
        .then((settings) => {
          const engine = require('./utils/pose-engines').get(settings.pose_engine);
          if (typeof engine.prepare === 'function' && engine.supported()) return engine.prepare();
        })
        .catch(() => {});
    }, 1500);
  },
});
