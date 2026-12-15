"""Run isolated client, server, cloud and synthetic regression checks."""

import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
SERVER = PROJECT / "Server"
NODE = shutil.which("node")
PYTHON = sys.executable


def run(args, cwd, env, timeout=180):
    proc = subprocess.run(
        args,
        cwd=cwd,
        env=env,
        timeout=timeout,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode:
        print(proc.stdout[-4000:], proc.stderr[-2000:], file=sys.stderr)
        raise SystemExit(f"Failed ({proc.returncode}): {args[0]} {args[1]}")
    return proc.stdout


def check_cloud(folder, env):
    # Use a new database and random token. Do not connect to an existing app instance.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    base = "http://127.0.0.1:" + port
    token = secrets.token_urlsafe(32)
    options = dict(
        env, PORT=port, FITMIRROR_API_TOKEN=token, FITMIRROR_DATA_DIR=str(folder / "cloud")
    )
    args = [
        PYTHON,
        "-m",
        "uvicorn",
        "fitmirror.cloud_app:app",
        "--host",
        "127.0.0.1",
        "--port",
        port,
        "--ws",
        "none",
        "--log-level",
        "error",
    ]
    with subprocess.Popen(args, cwd=SERVER, env=options) as service:
        try:
            client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            for _ in range(120):
                if service.poll() is not None:
                    raise RuntimeError("Temporary cloud service stopped")
                try:
                    with client.open(base + "/api/health", timeout=1) as resp:
                        if json.load(resp).get("mode") == "cloud_only":
                            break
                except OSError:
                    time.sleep(0.1)
            else:
                raise TimeoutError("Local cloud startup timed out")
            test_env = dict(env, FITMIRROR_TEST_TOKEN=token, FITMIRROR_TEST_URL=base)
            summary = json.loads(
                run([NODE, "MiniProgram/tests/cloud.integration.js"], PROJECT, test_env, timeout=60)
            )
            print("Loopback HTTP", summary["status"], summary["checks"], "checks")
        finally:
            if service.poll() is None:
                service.terminate()
                service.wait(timeout=10)


def main():
    if not NODE:
        raise SystemExit("Node.js is required on PATH")
    suites = [
        str(p.relative_to(PROJECT))
        for d in ("MiniProgram/tests", "tests/local-analysis", "tests/pose-onnx")
        for p in sorted((PROJECT / d).glob("*.test.js"))
    ]
    if not suites:
        raise SystemExit("No client tests found")
    env = {k: v for k, v in os.environ.items() if not k.startswith("FITMIRROR_")}
    env.update(PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1", NO_PROXY="127.0.0.1,localhost")
    with tempfile.TemporaryDirectory(prefix="fitmirror-recheck-") as tmp:
        folder = Path(tmp)
        env["FITMIRROR_DATA_DIR"] = str(folder / "pytest-data")
        print(
            "Node",
            run([NODE, "--version"], PROJECT, env).strip(),
            "Python",
            sys.version.split()[0],
            flush=True,
        )
        tap = run([NODE, "--test", "--test-reporter=tap", *suites], PROJECT, env)
        print(*tap.strip().splitlines()[-8:], sep="\n")
        print(run([NODE, "MiniProgram/tests/offline.integration.js"], PROJECT, env), flush=True)
        result = run(
            [
                PYTHON,
                "-m",
                "pytest",
                "-p",
                "no:cacheprovider",
                "-o",
                "addopts=",
                "-q",
                "tests",
                "evaluation/test_metrics.py",
            ],
            SERVER,
            env,
        )
        print(result.strip().splitlines()[-1], flush=True)
        check_cloud(folder, env)
        summary = json.loads(
            run(
                [PYTHON, "-m", "evaluation.benchmark", "--output", str(folder / "bench.json")],
                SERVER,
                env,
            )
        )
        print(
            "Synthetic benchmark",
            summary["cases"],
            "scenarios",
            {
                k: (v["exact_count_cases"], v["synthetic_dynamic_cases"])
                for k, v in summary["summary"].items()
            },
        )
        if summary["cases"] != 24 or len(summary["summary"]) != 8:
            raise RuntimeError("Unexpected experiment matrix")
        print("Demo outputs", run([NODE, "demos/export.cjs"], PROJECT, env))


if __name__ == "__main__":
    main()
