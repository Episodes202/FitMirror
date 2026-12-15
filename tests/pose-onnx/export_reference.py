"""Export onnxruntime reference runs of the pruned MediaPipe pose model for JS tests.

Records, for each session.run the JS estimator is expected to make, the ROI,
sampled input-tensor values and the raw model outputs. The Node test replays
these outputs through a fake wx.createInferenceSession and checks that the JS
crop, decoding and tracking chain reproduce the same inputs and landmarks.

The only input is the repository's illustrated banner. Requires the Server
environment plus onnxruntime. Run python tests/pose-onnx/export_reference.py.
"""

import base64
import gzip
import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parents[2]
S, ROI_SCALE, MIN_SCORE = 256, 1.25, 0.5


def crop(rgba, roi):
    h, w = rgba.shape[:2]
    k = roi["size"] / S
    c, s = math.cos(roi["rotation"]), math.sin(roi["rotation"])
    u, v = np.meshgrid(np.arange(S) + 0.5 - S / 2, np.arange(S) + 0.5 - S / 2)
    x = roi["cx"] + (c * u - s * v) * k - 0.5
    y = roi["cy"] + (s * u + c * v) * k - 0.5
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = (x - x0)[..., None], (y - y0)[..., None]
    img = rgba[..., :3].astype(np.float64)

    def px(yy, xx):
        ok = ((xx >= 0) & (xx < w) & (yy >= 0) & (yy < h))[..., None]
        return img[np.clip(yy, 0, h - 1), np.clip(xx, 0, w - 1)] * ok

    out = (
        px(y0, x0) * (1 - fx) * (1 - fy)
        + px(y0, x0 + 1) * fx * (1 - fy)
        + px(y0 + 1, x0) * (1 - fx) * fy
        + px(y0 + 1, x0 + 1) * fx * fy
    )
    return (out / 255).astype(np.float32)


def decode(raw, roi):
    k = roi["size"] / S
    c, s = math.cos(roi["rotation"]), math.sin(roi["rotation"])
    lm = raw.reshape(39, 5).astype(np.float64)
    u, v = lm[:, 0] - S / 2, lm[:, 1] - S / 2
    return np.stack([roi["cx"] + (c * u - s * v) * k, roi["cy"] + (s * u + c * v) * k], 1), 1 / (
        1 + np.exp(-lm[:, 3])
    )


def roi_from(points):
    (hx, hy), (bx, by) = points[33], points[34]
    rot = math.pi / 2 - math.atan2(-(by - hy), bx - hx)
    rot = (rot + math.pi) % (2 * math.pi) - math.pi
    return {
        "cx": hx,
        "cy": hy,
        "size": 2 * math.hypot(bx - hx, by - hy) * ROI_SCALE,
        "rotation": rot,
    }


def main():
    import hashlib

    sys.path.insert(0, str(ROOT / "Server"))
    from fitmirror.pose import PoseEstimator

    # Each generated Lite subpackage stores one data segment from offset 32.
    parts = sorted((ROOT / "MiniProgram").glob("packageLite*/model.wasm"))
    model = b"".join(part.read_bytes()[32:] for part in parts)
    digest = hashlib.sha256(model).hexdigest()
    if digest != "f52c8f2a4aeaec816713b0fbe4683b0092707a298da2fb3b4c37af19eaecbf23":
        raise ValueError("Unexpected Lite weights. Check mediapipe-model.js.")
    session = ort.InferenceSession(model, providers=["CPUExecutionProvider"])
    banner = cv2.imread(str(ROOT / "docs/assets/fitmirror-banner.png"))
    # Select the illustrated foreground, preserving scale, with space to move.
    bgr = cv2.resize(banner[:, 857:2057], (500, 302), interpolation=cv2.INTER_AREA)
    estimator = PoseEstimator()
    try:
        reference = estimator.estimate(bgr, 0)
        if len(reference) != 33:
            raise ValueError("Expected a single illustration with 33 landmarks")
    finally:
        estimator.close()
    base = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGBA)
    moved = cv2.warpAffine(base, np.float32([[1, 0, 18], [0, 1, 6]]), (500, 302))
    rng = np.random.default_rng(7)
    samples = np.sort(rng.choice(S * S * 3, 4000, replace=False))
    runs, frames, roi = [], [], None
    for image in (base, moved):
        h, w = image.shape[:2]
        tracking = roi is not None
        plan = [roi or {"cx": w / 2, "cy": h / 2, "size": max(w, h), "rotation": 0.0}]
        result = None
        for step in range(2):
            current = plan[-1]
            tensor = crop(image, current)
            landmarks, score = session.run(["Identity", "Identity_1"], {"input_1": tensor[None]})
            points, vis = decode(landmarks, current)
            runs.append(
                {
                    "roi": current,
                    "samples": tensor.ravel()[samples].tolist(),
                    "landmarks": landmarks.ravel().tolist(),
                    "score": float(score.ravel()[0]),
                }
            )
            result = (points, vis, float(score.ravel()[0]))
            if tracking or result[2] < MIN_SCORE or step:
                break
            plan.append(roi_from(points))
        points, vis, score = result
        roi = roi_from(points) if score >= MIN_SCORE else None
        frames.append(
            {
                "width": w,
                "height": h,
                "rgba": base64.b64encode(image.tobytes()).decode(),
                "expected": [
                    {"x": p[0] / w, "y": p[1] / h, "visibility": float(v)}
                    for p, v in zip(points[:33], vis[:33])
                ],
            }
        )
    fixture = {
        "model_input": "input_1",
        "sample_indices": samples.tolist(),
        "runs": runs,
        "frames": frames,
    }
    fixture["mediapipe_reference"] = reference
    fixture["source"] = "FitMirror banner illustration, no camera data"
    out = ROOT / "tests/pose-onnx/onnx_reference.json.gz"
    with gzip.open(out, "wt", encoding="utf-8") as f:
        json.dump(fixture, f)
    print(out, len(runs), "runs")


if __name__ == "__main__":
    main()
