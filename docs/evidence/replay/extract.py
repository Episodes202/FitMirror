"""Read all frames with the frozen FitMirror Lite model. Annotations are not read here."""

import concurrent.futures as cf
import hashlib
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = Path(os.environ.get("FITMIRROR_REPO", ROOT.parent / "FitMirror-Final")).resolve()
sys.path.insert(0, str(REPO / "Server"))
os.environ["FITMIRROR_MODEL_PATH"] = str(REPO / "Server/models/pose_landmarker_lite.task")
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OPENCV_FFMPEG_THREADS"] = "1"
INPUT = ROOT / "private"
OUT = ROOT / "derived"


def extract(path):
    import cv2
    from evaluation.predict import read_frames

    cv2.setNumThreads(1)
    key = hashlib.sha256(path.read_bytes()).hexdigest()[:12]
    save = OUT / (key + ".json")
    if save.exists():
        return key
    t = time.perf_counter()
    cap = cv2.VideoCapture(str(path))
    assert cap.isOpened()
    fps = cap.get(cv2.CAP_PROP_FPS)
    expected = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    frames = list(read_frames({"video_path": path.name, "id": key}, INPUT))
    assert len(frames) == expected and expected > 0, (key, len(frames), expected)
    data = {"fps": fps, "key": key, "frames": frames}
    save.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False), encoding="utf8")
    print(key, expected, fps, round(time.perf_counter() - t, 1), flush=True)
    return key


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    inputs = sorted(INPUT.glob("squat_*.mp4"))
    assert len(inputs) == 22
    start = time.perf_counter()
    with cf.ProcessPoolExecutor(max_workers=5) as pool:
        keys = list(pool.map(extract, inputs))
    assert len(set(keys)) == len(inputs)
    print("Completed all clips in", round(time.perf_counter() - start, 1), "seconds")
