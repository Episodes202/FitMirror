"""CPU-only MediaPipe Tasks inference. No pixels leave the host; no network calls."""

from threading import Lock
from .config import MODEL_PATH


class PoseEstimator:
    def __init__(self, model_path=None):
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions
        from mediapipe.tasks.python.vision import PoseLandmarker, PoseLandmarkerOptions, RunningMode

        self.mp = mp
        self.last_timestamp = -1
        self.multiple_people = False
        self.lock = Lock()
        self.model = PoseLandmarker.create_from_options(
            PoseLandmarkerOptions(
                base_options=BaseOptions(
                    model_asset_path=str(model_path or MODEL_PATH),
                    delegate=BaseOptions.Delegate.CPU,
                ),
                running_mode=RunningMode.VIDEO,
                num_poses=2,
                min_pose_detection_confidence=0.5,
                min_pose_presence_confidence=0.5,
                min_tracking_confidence=0.5,
                output_segmentation_masks=False,
            )
        )

    def estimate(self, image_bgr, timestamp_ms):
        import cv2
        import numpy as np

        with self.lock:
            timestamp_ms = max(self.last_timestamp + 1, int(timestamp_ms))
            self.last_timestamp = timestamp_ms
            rgb = np.ascontiguousarray(cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB))
            result = self.model.detect_for_video(
                self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=rgb), timestamp_ms
            )
            self.multiple_people = len(result.pose_landmarks) > 1
            if len(result.pose_landmarks) != 1:
                return []
            return [
                {
                    "x": float(p.x),
                    "y": float(p.y),
                    "z": float(p.z),
                    "visibility": float(p.visibility or 0),
                    "presence": float(p.presence or 0),
                }
                for p in result.pose_landmarks[0]
            ]

    def close(self):
        self.model.close()


def model_status():
    import importlib.util

    installed = importlib.util.find_spec("mediapipe") is not None
    exists = MODEL_PATH.is_file() and MODEL_PATH.stat().st_size > 1_000_000
    return {
        "available": installed and exists,
        "installed": installed,
        "downloaded": exists,
        "name": "MediaPipe Pose Landmarker Lite",
        "landmarks": 33,
        "execution": "local CPU",
        "path": str(MODEL_PATH),
        "message": "本地模型已就绪"
        if installed and exists
        else "请运行 scripts/download_model.py 并安装 requirements.txt",
    }
