/* Selectable on-device pose engines. All expose capability/createEstimator/
 * prepareRGBA/POSE_SOURCE and return 33-slot MediaPipe-indexed landmarks.
 * 'mediapipe' is the heavy (most accurate) model; existing users' saved
 * setting therefore moves to it. 'mediapipe_lite' is the faster fallback. */
'use strict';
// MediaPipe visibility keeps the Python reference entry gate; a little
// hysteresis tolerates the hip folding behind the thigh at squat depth.
const MEDIAPIPE_THRESHOLDS = { visibility_threshold: 0.55, tracking_visibility_threshold: 0.35 };
const ENGINES = {
  mediapipe: {
    label: 'MediaPipe 高精度',
    load: () => require('./mediapipe-pose').engine('heavy'),
    thresholds: MEDIAPIPE_THRESHOLDS,
    fallback: 'mediapipe_lite',
  },
  mediapipe_lite: {
    label: 'MediaPipe 轻量',
    load: () => require('./mediapipe-pose').engine('lite'),
    thresholds: MEDIAPIPE_THRESHOLDS,
  },
  visionkit: {
    label: '微信 VisionKit',
    load: () => require('./local-pose'),
    thresholds: { visibility_threshold: 0.45, tracking_visibility_threshold: 0.25 },
  },
};
const DEFAULT_ENGINE = 'mediapipe';
function normalize(id) {
  return Object.prototype.hasOwnProperty.call(ENGINES, id) ? id : DEFAULT_ENGINE;
}
function get(id) {
  return ENGINES[normalize(id)].load();
}
function thresholds(id) {
  return Object.assign({}, ENGINES[normalize(id)].thresholds);
}
// Engine to switch to when this one cannot load on the device (null: none).
function fallback(id) {
  return ENGINES[normalize(id)].fallback || null;
}
function label(id) {
  return ENGINES[normalize(id)].label;
}
function options() {
  return Object.keys(ENGINES).map((id) => ({ id, label: ENGINES[id].label }));
}
module.exports = { DEFAULT_ENGINE, normalize, get, thresholds, fallback, label, options };
