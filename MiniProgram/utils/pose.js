/* The preview pixels and landmarks use one affine transform. Never align a raw
 * onCameraFrame image to the camera component's undocumented native crop. */
const EDGES = [
  [11, 12],
  [11, 13],
  [13, 15],
  [15, 17],
  [15, 19],
  [15, 21],
  [12, 14],
  [14, 16],
  [16, 18],
  [16, 20],
  [16, 22],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [27, 29],
  [29, 31],
  [27, 31],
  [24, 26],
  [26, 28],
  [28, 30],
  [30, 32],
  [28, 32],
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 7],
  [0, 4],
  [4, 5],
  [5, 6],
  [6, 8],
  [9, 10],
];
function createTransform(width, height, frameWidth, frameHeight, options = {}) {
  if (
    ![width, height, frameWidth, frameHeight].every((value) => Number.isFinite(value) && value > 0)
  )
    throw new Error('预览或图像尺寸无效');
  const rotation = (((Number(options.rotation) || 0) % 360) + 360) % 360;
  if (![0, 90, 180, 270].includes(rotation)) throw new Error('预览方向必须为 90 度的整数倍');
  // Rotation is explicit metadata only. Width > height does not imply rotation.
  const rotatedWidth = rotation % 180 ? frameHeight : frameWidth,
    rotatedHeight = rotation % 180 ? frameWidth : frameHeight;
  const scale = (options.fit === 'cover' ? Math.max : Math.min)(
    width / rotatedWidth,
    height / rotatedHeight
  );
  const offsetX = (width - rotatedWidth * scale) / 2,
    offsetY = (height - rotatedHeight * scale) / 2;
  let matrix =
    rotation === 90
      ? [0, 1, -1, 0, frameHeight, 0]
      : rotation === 180
        ? [-1, 0, 0, -1, frameWidth, frameHeight]
        : rotation === 270
          ? [0, -1, 1, 0, 0, frameWidth]
          : [1, 0, 0, 1, 0, 0];
  if (options.mirror)
    matrix = [-matrix[0], matrix[1], -matrix[2], matrix[3], rotatedWidth - matrix[4], matrix[5]];
  matrix = [
    matrix[0] * scale,
    matrix[1] * scale,
    matrix[2] * scale,
    matrix[3] * scale,
    matrix[4] * scale + offsetX,
    matrix[5] * scale + offsetY,
  ];
  const point = (p) => ({
    x: matrix[0] * p.x * frameWidth + matrix[2] * p.y * frameHeight + matrix[4],
    y: matrix[1] * p.x * frameWidth + matrix[3] * p.y * frameHeight + matrix[5],
  });
  return {
    matrix,
    point,
    scale,
    offsetX,
    offsetY,
    rotation,
    mirror: !!options.mirror,
    width,
    height,
    frameWidth,
    frameHeight,
  };
}
function copyRGBAFrame(frame) {
  const width = Number(frame.width),
    height = Number(frame.height);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 16777216
  )
    throw new Error('相机帧尺寸不受支持');
  const source = ArrayBuffer.isView(frame.data)
    ? new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength)
    : new Uint8Array(frame.data);
  if (source.byteLength !== width * height * 4) throw new Error('相机像素与帧尺寸不一致');
  return { width, height, data: source.slice().buffer };
}
function attach(page, node, width, height, pixelRatio = 1) {
  if (!node || typeof node.getContext !== 'function')
    throw new Error('当前设备无法创建分析预览画布，请更新微信后重试');
  const ratio = Math.max(1, Math.min(4, Number(pixelRatio) || 1));
  node.width = Math.round(width * ratio);
  node.height = Math.round(height * ratio);
  const context = node.getContext('2d');
  if (!context || typeof context.drawImage !== 'function' || typeof context.scale !== 'function')
    throw new Error('当前设备不支持本机分析预览');
  context.scale(ratio, ratio);
  page._poseCanvas = {
    node,
    context,
    width,
    height,
    pixelRatio: ratio,
    source: null,
    imageData: null,
  };
  page._canvasWidth = width;
  page._canvasHeight = height;
  return page._poseCanvas;
}
function clear(page) {
  const renderer = page._poseCanvas;
  if (renderer) renderer.context.clearRect(0, 0, renderer.width, renderer.height);
}
function release(page) {
  clear(page);
  if (page._poseCanvas) {
    page._poseCanvas.source = null;
    page._poseCanvas.imageData = null;
  }
  page._poseCanvas = null;
}
function visible(p) {
  return (
    p &&
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    Number.isFinite(p.visibility) &&
    p.visibility >= 0.35
  );
}
function paintSkeleton(c, points, valid, transform, legacy = false) {
  const stroke = valid ? '#7DE3BC' : '#AEBBB8',
    fill = valid ? '#E7FFF6' : '#ADB8B5';
  if (legacy) {
    c.setStrokeStyle(stroke);
    c.setFillStyle(fill);
    c.setLineWidth(3);
  } else {
    c.strokeStyle = stroke;
    c.fillStyle = fill;
    c.lineWidth = 3;
  }
  EDGES.forEach(([a, b]) => {
    if (!visible(points[a]) || !visible(points[b])) return;
    const p = transform.point(points[a]),
      q = transform.point(points[b]);
    c.beginPath();
    c.moveTo(p.x, p.y);
    c.lineTo(q.x, q.y);
    c.stroke();
  });
  points.forEach((p) => {
    if (!visible(p)) return;
    const q = transform.point(p);
    c.beginPath();
    c.arc(q.x, q.y, 3, 0, Math.PI * 2);
    c.fill();
  });
}
// Coaching overlay: shadow = standard-movement skeleton (semi-transparent),
// guides = dashed reference lines, highlight = joints to mark red.
function paintOverlay(c, overlay, transform, stage) {
  if (!overlay) return;
  if (stage === 'under' && overlay.shadow) {
    c.save();
    c.globalAlpha = 0.55;
    c.strokeStyle = '#FFFFFF';
    c.fillStyle = '#FFFFFF';
    c.lineWidth = 6;
    c.lineCap = 'round';
    EDGES.forEach(([a, b]) => {
      const p = overlay.shadow[a],
        q = overlay.shadow[b];
      if (!p || !q) return;
      const u = transform.point(p),
        v = transform.point(q);
      c.beginPath();
      c.moveTo(u.x, u.y);
      c.lineTo(v.x, v.y);
      c.stroke();
    });
    if (overlay.shadow[0] && overlay.shadow[11]) {
      const n = transform.point(overlay.shadow[0]);
      c.beginPath();
      c.arc(n.x, n.y, 7, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();
  }
  if (stage === 'under' && overlay.guides && overlay.guides.length) {
    c.save();
    c.strokeStyle = '#FFD166';
    c.lineWidth = 2.5;
    if (c.setLineDash) c.setLineDash([8, 6]);
    overlay.guides.forEach(([a, b]) => {
      const u = transform.point({ x: a[0], y: a[1] }),
        v = transform.point({ x: b[0], y: b[1] });
      c.beginPath();
      c.moveTo(u.x, u.y);
      c.lineTo(v.x, v.y);
      c.stroke();
    });
    c.restore();
  }
  if (stage === 'over' && overlay.highlight && overlay.highlight.length && overlay.points) {
    c.save();
    c.strokeStyle = '#FF5A4F';
    c.fillStyle = 'rgba(255,90,79,.35)';
    c.lineWidth = 3;
    overlay.highlight.forEach((i) => {
      const p = overlay.points[i];
      if (!visible(p)) return;
      const q = transform.point(p);
      c.beginPath();
      c.arc(q.x, q.y, 11, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    });
    c.restore();
  }
}
function draw(
  page,
  points,
  valid,
  mirror,
  width,
  height,
  frameWidth = 640,
  frameHeight = 480,
  options = {}
) {
  const renderer = page._poseCanvas;
  const transform = createTransform(
    renderer ? renderer.width : width,
    renderer ? renderer.height : height,
    frameWidth,
    frameHeight,
    { fit: options.fit || 'contain', mirror, rotation: options.rotation || 0 }
  );
  if (!renderer) {
    // Legacy adapter is retained only for isolated sample/test drawing. Real
    // camera preview requires Canvas 2D so pixels and joints cannot diverge.
    if (options.data) throw new Error('分析预览尚未就绪，请重新开始相机');
    const c = wx.createCanvasContext('skeleton', page);
    c.clearRect(0, 0, width, height);
    paintSkeleton(c, points || [], valid, transform, true);
    c.draw();
    return transform;
  }
  const c = renderer.context;
  c.clearRect(0, 0, renderer.width, renderer.height);
  if (options.data) {
    const bytes = ArrayBuffer.isView(options.data)
      ? new Uint8Array(options.data.buffer, options.data.byteOffset, options.data.byteLength)
      : new Uint8Array(options.data);
    if (bytes.byteLength !== frameWidth * frameHeight * 4)
      throw new Error('预览图像长度与原始帧尺寸不一致');
    if (
      !renderer.source ||
      renderer.source.width !== frameWidth ||
      renderer.source.height !== frameHeight
    ) {
      if (typeof wx.createOffscreenCanvas !== 'function')
        throw new Error('当前微信不支持同帧分析预览，请更新微信后重试');
      const source = wx.createOffscreenCanvas({
        type: '2d',
        width: frameWidth,
        height: frameHeight,
      });
      if (!source || typeof source.getContext !== 'function')
        throw new Error('当前微信无法创建同帧分析预览');
      source.width = frameWidth;
      source.height = frameHeight;
      const sourceContext = source.getContext('2d');
      if (
        !sourceContext ||
        typeof sourceContext.createImageData !== 'function' ||
        typeof sourceContext.putImageData !== 'function'
      )
        throw new Error('当前微信不支持 RGBA 画面预览，请更新微信后重试');
      const imageData = sourceContext.createImageData(frameWidth, frameHeight);
      if (!imageData || !imageData.data || typeof imageData.data.set !== 'function')
        throw new Error('当前设备无法创建相机预览图像');
      renderer.source = source;
      renderer.imageData = imageData;
    }
    renderer.imageData.data.set(bytes);
    renderer.source.getContext('2d').putImageData(renderer.imageData, 0, 0);
    c.fillStyle = '#17332a';
    c.fillRect(0, 0, renderer.width, renderer.height);
    c.save();
    try {
      c.transform(...transform.matrix);
      c.drawImage(renderer.source, 0, 0, frameWidth, frameHeight);
    } finally {
      c.restore();
    }
  }
  const overlay = options.overlay ? Object.assign({ points: points || [] }, options.overlay) : null;
  paintOverlay(c, overlay, transform, 'under');
  paintSkeleton(c, points || [], valid, transform);
  paintOverlay(c, overlay, transform, 'over');
  return transform;
}
module.exports = {
  draw,
  attach,
  clear,
  release,
  createTransform,
  copyRGBAFrame,
  EDGES,
  paintSkeleton,
  paintOverlay,
  visible,
};
