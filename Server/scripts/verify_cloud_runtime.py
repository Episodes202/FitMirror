"""Run with .venv-cloud/bin/python: isolated real-HTTP smoke with stdlib only."""

import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener, ProxyHandler


def main():
    server_root = Path(__file__).resolve().parents[1]
    absent = {
        name: importlib.util.find_spec(name) is None
        for name in ("numpy", "mediapipe", "scipy", "cv2")
    }
    assert all(absent.values()), "Run this verifier in the separate .venv-cloud environment."
    with tempfile.TemporaryDirectory(prefix="fitmirror-cloud-verify-") as directory:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env = {
            **os.environ,
            "HOST": "127.0.0.1",
            "PORT": str(port),
            "FITMIRROR_DATA_DIR": directory,
            "FITMIRROR_API_TOKEN": "",
            "FITMIRROR_ALLOWED_ORIGINS": "",
        }
        process = subprocess.Popen(
            [sys.executable, "-m", "fitmirror.cloud_app"],
            cwd=server_root,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
        )
        opener = build_opener(ProxyHandler({}))
        base = f"http://127.0.0.1:{port}"

        def request(path, method="GET", body=None, headers=None):
            payload = json.dumps(body).encode() if body is not None else None
            req = Request(
                base + path,
                data=payload,
                method=method,
                headers={"Content-Type": "application/json", **(headers or {})},
            )
            try:
                with opener.open(req, timeout=2) as response:
                    return response.status, json.load(response)
            except HTTPError as error:
                return error.code, json.load(error)

        try:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(process.stderr.read())
                try:
                    status, health = request("/api/health")
                    if status == 200:
                        break
                except (URLError, TimeoutError):
                    time.sleep(0.05)
            else:
                raise RuntimeError("Cloud service failed to become ready")
            assert health["mode"] == "cloud_only" and not health["capabilities"]["pose_inference"]
            missing = {
                path: request(path)[0]
                for path in ("/api/profile", "/api/sessions", "/api/settings", "/api/config")
            }
            assert all(status == 404 for status in missing.values())
            status, user = request("/api/cloud/identity", "POST", {"nickname": "运行验证临时用户"})
            assert status == 201
            headers = {"X-FitMirror-Cloud-Key": user["recovery_key"]}
            assert request("/api/cloud/me", headers=headers)[0] == 200
            assert (
                request(
                    "/api/cloud/identity",
                    "DELETE",
                    headers={**headers, "Origin": "https://evil.example"},
                )[0]
                == 403
            )
            assert request("/api/cloud/identity", "DELETE", headers=headers)[0] == 200
            assert request("/api/cloud/me", headers=headers)[0] == 401
            print(
                json.dumps(
                    {
                        "python": sys.version.split()[0],
                        "isolated_temporary_database": True,
                        "inference_packages_absent": absent,
                        "health": health,
                        "legacy_endpoints": missing,
                        "real_http_register_auth_delete": True,
                        "foreign_origin_rejected": True,
                        "recovery_keys_printed": False,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    main()
