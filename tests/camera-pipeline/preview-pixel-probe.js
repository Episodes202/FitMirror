/* Paste this IIFE into the WeChat DevTools console while a fresh, inactive
 * pages/train/train page is open. It draws synthetic RGBA targets through the
 * production renderer; it does not invoke the camera/model or save a session.
 * All white joints must remain concentric with orange targets. The red stripe
 * and bent arm must flip together after calling the page's toggleMirror().
 * Repeat after scrolling to the bottom, leaving and reopening the train page.
 * Leave the page normally after testing to release the synthetic preview.
 */
(() => {
  const page = getCurrentPages().slice(-1)[0];
  if (!page || page.route !== 'pages/train/train' || page.data.active) {
    throw new Error('Open an inactive training page before running this probe');
  }
  const width = 480,
    height = 640;
  const rgba = new Uint8Array(width * height * 4);
  const points = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0 }));
  [
    [11, 0.43, 0.3],
    [12, 0.57, 0.3],
    [13, 0.3, 0.41],
    [15, 0.22, 0.35],
    [23, 0.43, 0.5],
    [24, 0.57, 0.5],
    [25, 0.38, 0.65],
    [26, 0.62, 0.65],
    [27, 0.35, 0.78],
    [28, 0.65, 0.78],
  ].forEach(([i, x, y]) => (points[i] = { x, y, visibility: 0.98 }));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const target = points.some(
        (p) => p.visibility && Math.hypot(x - p.x * width, y - p.y * height) <= 10
      );
      rgba[i] = target ? 255 : x < 30 ? 190 : 17;
      rgba[i + 1] = target ? 160 : x % 40 === 0 || y % 40 === 0 ? 75 : 51;
      rgba[i + 2] = target ? 80 : 42;
      rgba[i + 3] = 255;
    }
  page._lastPreview = { points, valid: true, width, height, data: rgba.buffer };
  page.setData({
    source: 'demo',
    sourceLabel: '合成像素对齐自检',
    qualityText: '橙色靶点与白色骨架点应同心',
    qualityValid: false,
    previewReady: true,
    mirror: false,
  });
  page.redrawPreview();
  return JSON.stringify({
    test: 'synthetic pixels and joints; camera/model not invoked',
    route: page.route,
    offscreen: !!page._poseCanvas.source,
    backing: [page._poseCanvas.node.width, page._poseCanvas.node.height],
    css: [page._poseCanvas.width, page._poseCanvas.height],
  });
})();
