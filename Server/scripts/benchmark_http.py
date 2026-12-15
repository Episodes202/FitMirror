#!/usr/bin/env python3
"""Repeat an explicitly supplied image through HTTP API in an isolated temporary app.

This is a short request/response plumbing benchmark, not exercise accuracy,
physical camera frame capture, network transport, browser display, or a 5-minute
sustained evaluation. It never writes to the user's production SQLite database.
"""

import argparse
import base64
import hashlib
import json
import math
from pathlib import Path
import platform
import statistics
import subprocess
import sys
import tempfile
import time
import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
from fitmirror.main import create_app
from fitmirror.config import MODEL_PATH, METHOD_VERSION


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", required=True, type=Path)
    parser.add_argument("--frames", type=int, default=150)
    parser.add_argument("--warmup", type=int, default=15)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not 100 <= args.frames <= 5000 or not 1 <= args.warmup <= 600:
        parser.error("frames must be 100..5000 and warmup 1..600")
    image = args.image.read_bytes()
    decoded = cv2.imdecode(np.frombuffer(image, np.uint8), cv2.IMREAD_COLOR)
    if decoded is None:
        parser.error("image must be a decodable JPEG/PNG file")
    height, width = decoded.shape[:2]
    data = base64.b64encode(image).decode()
    elapsed = []
    processing = []
    counts = []
    valid = 0
    with tempfile.TemporaryDirectory(prefix="fitmirror-http-benchmark-") as directory:
        with TestClient(create_app(directory)) as client:
            client.patch("/api/profile", json={"consent": True}).raise_for_status()
            session = client.post(
                "/api/sessions", json={"exercise": "squat", "view": "front", "source": "camera"}
            ).json()
            for i in range(args.warmup + args.frames):
                body = {
                    "frame_id": i,
                    "timestamp": i * 50,
                    "width": width,
                    "height": height,
                    "image_format": "jpeg",
                    "image_base64": data,
                }
                start = time.perf_counter()
                response = client.post(f"/api/sessions/{session['id']}/frames", json=body)
                duration = (time.perf_counter() - start) * 1000
                response.raise_for_status()
                result = response.json()
                if i >= args.warmup:
                    elapsed.append(duration)
                    processing.append(result["processing_ms"])
                    counts.append(len(result["landmarks"]))
                    valid += bool(result["quality"]["valid"])
            report = client.post(f"/api/sessions/{session['id']}/finish").json()
            assert report["summary"]["average_display_latency_ms"] is None
            assert all(c == 33 for c in counts), counts

    def stats(values):
        ordered = sorted(values)
        return {
            "mean_ms": round(statistics.mean(values), 3),
            "p95_ms": round(ordered[math.ceil(len(ordered) * 0.95) - 1], 3),
            "min_ms": round(min(values), 3),
            "max_ms": round(max(values), 3),
            "calculated_fps": round(1000 / statistics.mean(values), 3),
        }

    chip = platform.processor()
    if sys.platform == "darwin":
        chip = subprocess.check_output(
            ["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True
        ).strip()
    results = {
        "schema_version": 1,
        "recorded_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "method_version": METHOD_VERSION,
        "platform": platform.platform(),
        "cpu": chip,
        "python": platform.python_version(),
        "model": "MediaPipe Pose Landmarker Lite float16/1 CPU",
        "model_sha256": hashlib.sha256(MODEL_PATH.read_bytes()).hexdigest(),
        "input": {
            "path": str(args.image.resolve()),
            "sha256": hashlib.sha256(image).hexdigest(),
            "source": "https://storage.googleapis.com/mediapipe-assets/pose.jpg",
            "description": "Repeated official static pose sample; not a human exercise evaluation dataset",
            "native_resolution": [width, height],
            "inference_max_edge": 960,
        },
        "benchmark": {
            "measured_frames": args.frames,
            "warmup_frames": args.warmup,
            "all_frames_have_33_landmarks": all(c == 33 for c in counts),
            "assessable_frames": valid,
            "testclient_request_response": stats(elapsed),
            "server_decode_pose_analysis": stats(processing),
            "display_latency_samples": 0,
            "display_latency": None,
            "transport": "FastAPI TestClient in-process HTTP; excludes real TCP/LAN and browser display",
            "scope": "short repeated-image pipeline smoke benchmark; not 30-second warmup + 5-minute x3 sustained test",
        },
        "isolation": {
            "temporary_sqlite": True,
            "production_sessions_written": 0,
            "media_retained": False,
        },
        "functional_tests": {
            "command": "cd Server && .venv/bin/python -m pytest",
            "status": "See final test runner output; no accuracy percentages inferred from tests",
        },
        "acceptance_limits": [
            "Real labelled participants, coach-reviewed rules and independent test videos are not supplied.",
            "95% exact count and 0.80 Macro-F1 remain unverified research targets.",
            "True camera capture-to-display latency requires client telemetry and is not measured here.",
        ],
    }
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
