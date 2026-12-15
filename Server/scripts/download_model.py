#!/usr/bin/env python3
"""Download the pinned, version-1 official MediaPipe pose model (once)."""

import hashlib
from pathlib import Path
import sys
import urllib.request

URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task"
DEST = Path(__file__).resolve().parents[1] / "models" / "pose_landmarker_lite.task"
# Official model URL is immutable version 1. A digest is pinned after verification.
SHA256 = "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a"


def main():
    DEST.parent.mkdir(parents=True, exist_ok=True)
    if not DEST.exists():
        temporary = DEST.with_suffix(".download")
        try:
            with urllib.request.urlopen(URL, timeout=60) as response, temporary.open("wb") as out:
                while block := response.read(1024 * 1024):
                    out.write(block)
            if temporary.stat().st_size < 1_000_000:
                raise RuntimeError("模型下载不完整")
            temporary.replace(DEST)
        finally:
            temporary.unlink(missing_ok=True)
    digest = hashlib.sha256(DEST.read_bytes()).hexdigest()
    if SHA256 != "TO_BE_PINNED" and digest != SHA256:
        raise RuntimeError("模型 SHA256 校验失败；请删除后重新下载")
    print(f"Model ready: {DEST}\nSHA256: {digest}")


if __name__ == "__main__":
    main()
