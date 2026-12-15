"""Optional cloud: real TCP HTTP isolation, CAS, idempotence, privacy and opt-in tests."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient
from fitmirror.main import create_app
from fitmirror.cloud_app import create_cloud_app


def record(id="s1", **changes):
    result = {
        "id": id,
        "exercise": "squat",
        "view": "side",
        "status": "finished",
        "source": "camera",
        "synthetic": False,
        "purpose": "training",
        "created_at": 1700000000000,
        "summary": {
            "reps": 5,
            "partial_reps": 0,
            "hold_seconds": 0,
            "duration_seconds": 20,
            "frames": 400,
            "valid_frames": 390,
        },
        "feedback": [],
        "method_version": "fitmirror-local-1",
    }
    result.update(changes)
    return result


def snapshot(*sessions, **changes):
    result = {
        "schema_version": 1,
        "profile": {"nickname": "我的本地昵称"},
        "settings": {"mirror": True},
        "sessions": list(sessions),
        "calibrations": [],
    }
    result.update(changes)
    return result


def create(client, name="匿名训练者"):
    response = client.post("/api/cloud/identity", json={"nickname": name})
    assert response.status_code == 201, response.text
    user = response.json()
    return user, {"X-FitMirror-Cloud-Key": user["recovery_key"]}


def upload(client, headers, value, revision=0, request_id=None):
    return client.post(
        "/api/cloud/backup",
        headers=headers,
        json={
            "base_revision": revision,
            "request_id": request_id or uuid.uuid4().hex,
            "snapshot": value,
        },
    )


@pytest.fixture
def cloud_client(tmp_path):
    with TestClient(create_app(tmp_path)) as c:
        yield c


@pytest.fixture(params=["combined", "cloud_only"])
def real_http(tmp_path, request):
    app = (create_app if request.param == "combined" else create_cloud_app)(tmp_path)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    port = sock.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error", loop="asyncio")
    )
    thread = threading.Thread(target=lambda: server.run(sockets=[sock]), daemon=True)
    thread.start()
    deadline = time.monotonic() + 5
    while not server.started and thread.is_alive() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert server.started
    try:
        with httpx.Client(
            base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=10
        ) as client:
            yield client, tmp_path
    finally:
        server.should_exit = True
        thread.join(5)
        sock.close()
        assert not thread.is_alive()


def test_real_http_identity_restore_isolation_and_no_owner_override(real_http):
    c, path = real_http
    alice, ha = create(c, "用户甲")
    bob, hb = create(c, "用户乙")
    assert alice["recovery_key"] != bob["recovery_key"] and alice["user_id"] != bob["user_id"]
    assert c.get("/api/cloud/me").status_code == 401
    assert (
        c.get("/api/cloud/me", headers={"X-FitMirror-Cloud-Key": "fm_" + "x" * 43}).status_code
        == 401
    )
    assert upload(c, ha, snapshot(record("alice"))).status_code == 200
    assert upload(c, hb, snapshot(record("bob"))).status_code == 200
    assert c.get("/api/cloud/backup", headers=ha).json()["snapshot"]["sessions"][0]["id"] == "alice"
    assert c.get("/api/cloud/backup", headers=hb).json()["snapshot"]["sessions"][0]["id"] == "bob"
    response = c.post(
        "/api/cloud/backup",
        headers=ha,
        json={
            "owner": bob["user_id"],
            "base_revision": 1,
            "request_id": "attack",
            "snapshot": snapshot(),
        },
    )
    assert response.status_code == 422
    restored = c.post("/api/cloud/identity/restore", json={"recovery_key": alice["recovery_key"]})
    assert restored.json()["user_id"] == alice["user_id"]
    assert "recovery_key" not in restored.json()
    # A caller cannot use a public/opaque user identifier as a private credential.
    assert (
        c.get("/api/cloud/backup", headers={"X-FitMirror-Cloud-Key": bob["user_id"]}).status_code
        == 401
    )
    raw = (path / "cloud.sqlite3").read_bytes()
    assert alice["recovery_key"].encode() not in raw and bob["recovery_key"].encode() not in raw
    legacy = c.get("/api/sessions")
    assert legacy.status_code == 404 or legacy.json()["items"] == []


def test_real_http_revision_conflict_atomic_race_idempotence_and_sync_delete(real_http):
    c, _ = real_http
    user, headers = create(c)
    first = upload(c, headers, snapshot(record()), request_id="once")
    assert first.status_code == 200 and first.json()["revision"] == 1
    duplicate = upload(c, headers, snapshot(record()), request_id="once")
    assert duplicate.json() == first.json()
    assert c.get("/api/cloud/me", headers=headers).json()["totals"]["total_sessions"] == 1
    assert (
        upload(c, headers, snapshot(record("different")), request_id="once").json()["detail"][
            "code"
        ]
        == "request_id_reused"
    )
    stale = upload(c, headers, snapshot(), revision=0)
    assert stale.status_code == 409 and stale.json()["detail"]["revision"] == 1

    def concurrent(i):
        return upload(
            c, headers, snapshot(record(str(i))), revision=1, request_id=f"race{i}"
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        codes = list(pool.map(concurrent, [1, 2]))
    assert sorted(codes) == [200, 409]
    # Full snapshot replacement removes omitted sessions, without accumulating totals.
    assert upload(c, headers, snapshot(), revision=2).json()["revision"] == 3
    assert c.get("/api/cloud/backup", headers=headers).json()["snapshot"]["sessions"] == []
    assert c.get("/api/cloud/me", headers=headers).json()["totals"]["total_reps"] == 0
    assert upload(c, headers, snapshot(record("stale")), revision=2).status_code == 409


def test_real_http_leaderboard_opt_in_exclusions_and_public_privacy(real_http):
    c, _ = real_http
    alice, ha = create(c, "甲")
    bob, hb = create(c, "乙")
    plank = record(
        "plank",
        exercise="plank",
        summary={
            "reps": 0,
            "partial_reps": 0,
            "hold_seconds": 15,
            "duration_seconds": 20,
            "frames": 400,
            "valid_frames": 400,
        },
    )
    excluded = [
        record("demo", source="demo", synthetic=True),
        record("cal", purpose="calibration"),
        record("fail", status="failed"),
        record("active", status="active"),
        record("stage", calibration_stage="hold"),
        record(
            "empty",
            summary={
                "reps": 0,
                "partial_reps": 0,
                "hold_seconds": 0,
                "duration_seconds": 20,
                "frames": 400,
                "valid_frames": 0,
            },
        ),
    ]
    result = upload(c, ha, snapshot(record(), plank, *excluded))
    assert result.status_code == 200, result.text
    assert result.json()["totals"] == {
        "total_sessions": 2,
        "total_reps": 5,
        "total_hold_seconds": 15.0,
    }
    assert (
        upload(
            c,
            hb,
            snapshot(
                record(
                    "bob",
                    summary={
                        "reps": 8,
                        "partial_reps": 0,
                        "hold_seconds": 0,
                        "duration_seconds": 30,
                        "frames": 600,
                        "valid_frames": 600,
                    },
                )
            ),
        ).status_code
        == 200
    )
    assert c.get("/api/cloud/leaderboard").json()["items"] == []
    assert (
        c.patch(
            "/api/cloud/leaderboard/me", headers=ha, json={"opt_in": True, "display_name": "公开甲"}
        ).status_code
        == 200
    )
    assert (
        c.patch(
            "/api/cloud/leaderboard/me", headers=hb, json={"opt_in": True, "display_name": "公开乙"}
        ).status_code
        == 200
    )
    board = c.get("/api/cloud/leaderboard?metric=reps", headers=ha).json()
    assert [r["display_name"] for r in board["items"]] == ["公开乙", "公开甲"]
    assert board["items"][1]["is_me"] and board["verification"] == "self_reported"
    raw = json.dumps(board)
    for secret in (
        alice["user_id"],
        bob["user_id"],
        alice["recovery_key"],
        bob["recovery_key"],
        "snapshot",
        "我的本地昵称",
    ):
        assert secret not in raw
    assert (
        c.patch("/api/cloud/leaderboard/me", headers=ha, json={"opt_in": False}).status_code == 200
    )
    assert [r["display_name"] for r in c.get("/api/cloud/leaderboard").json()["items"]] == [
        "公开乙"
    ]
    assert c.get("/api/cloud/leaderboard?metric=arbitrary_sql").status_code == 422


def test_real_http_clear_isolated_monotonic_revision_and_identity_revocation(real_http):
    c, _ = real_http
    alice, ha = create(c)
    bob, hb = create(c)
    upload(c, ha, snapshot(record("a")))
    upload(c, hb, snapshot(record("b")))
    c.patch(
        "/api/cloud/leaderboard/me",
        headers=ha,
        json={"opt_in": True, "display_name": "删除前公开名"},
    )
    stale = c.request(
        "DELETE", "/api/cloud/data", headers=ha, json={"base_revision": 0, "request_id": "clear"}
    )
    assert stale.status_code == 409
    request = {"base_revision": 1, "request_id": "clear"}
    erased = c.request("DELETE", "/api/cloud/data", headers=ha, json=request)
    assert erased.status_code == 200 and erased.json()["revision"] == 2
    assert c.request("DELETE", "/api/cloud/data", headers=ha, json=request).json() == erased.json()
    assert c.get("/api/cloud/backup", headers=ha).json()["snapshot"] is None
    assert c.get("/api/cloud/backup", headers=hb).json()["snapshot"]["sessions"][0]["id"] == "b"
    assert c.get("/api/cloud/leaderboard").json()["items"] == []
    assert upload(c, ha, snapshot(record("resurrection")), revision=1).status_code == 409
    assert c.delete("/api/cloud/identity", headers=ha).json()["recovery_key_revoked"]
    assert c.get("/api/cloud/me", headers=ha).status_code == 401
    assert (
        c.post(
            "/api/cloud/identity/restore", json={"recovery_key": alice["recovery_key"]}
        ).status_code
        == 401
    )
    assert c.get("/api/cloud/me", headers=hb).status_code == 200


@pytest.mark.parametrize(
    "change",
    [
        {
            "summary": {
                "reps": -1,
                "partial_reps": 0,
                "hold_seconds": 0,
                "duration_seconds": 20,
                "frames": 4,
                "valid_frames": 4,
            }
        },
        {
            "summary": {
                "reps": 5,
                "partial_reps": 0,
                "hold_seconds": 0,
                "duration_seconds": 20,
                "frames": 4,
                "valid_frames": 5,
            }
        },
        {
            "summary": {
                "reps": 5.5,
                "partial_reps": 0,
                "hold_seconds": 0,
                "duration_seconds": 20,
                "frames": 4,
                "valid_frames": 4,
            }
        },
        {
            "summary": {
                "reps": 5000,
                "partial_reps": 0,
                "hold_seconds": 0,
                "duration_seconds": 20,
                "frames": 4,
                "valid_frames": 4,
            }
        },
        {
            "summary": {
                "reps": 5,
                "partial_reps": 0,
                "hold_seconds": False,
                "duration_seconds": 20,
                "frames": 4,
                "valid_frames": 4,
            }
        },
        {
            "summary": {
                "reps": 5,
                "partial_reps": 0,
                "hold_seconds": 0,
                "duration_seconds": "20",
                "frames": 4,
                "valid_frames": 4,
            }
        },
        {"source": "demo", "synthetic": False},
        {"synthetic": "false"},
        {"exercise": "pushup", "view": "front"},
        {"image_base64": "fake pixels"},
        {"summary": None},
    ],
)
def test_invalid_client_summaries_and_media_rejected(cloud_client, change):
    _, h = create(cloud_client)
    assert upload(cloud_client, h, snapshot(record(**change))).status_code == 422
    assert cloud_client.get("/api/cloud/me", headers=h).json()["revision"] == 0


def test_duplicate_sessions_secret_fields_and_record_limits(cloud_client):
    _, h = create(cloud_client)
    assert upload(cloud_client, h, snapshot(record(), record())).status_code == 422
    assert (
        upload(cloud_client, h, snapshot(settings={"recovery_key": "private"})).status_code == 422
    )
    assert (
        upload(cloud_client, h, snapshot(*[record(str(i)) for i in range(501)])).status_code == 422
    )
    assert (
        cloud_client.patch(
            "/api/cloud/leaderboard/me",
            headers=h,
            json={"opt_in": True, "display_name": "<script>"},
        ).status_code
        == 422
    )


def test_snapshot_preserves_explicit_nulls_without_injecting_report_fields(cloud_client):
    _, headers = create(cloud_client)
    interrupted = record("interrupted", status="interrupted", summary=None, calibration_id=None)
    omitted = record("omitted", status="interrupted")
    del omitted["summary"]
    complete = record("complete", calibration_id=None, baseline_session_id=None, comparison=None)
    value = snapshot(
        complete, interrupted, omitted, settings={"active_calibration_id": None, "mirror": True}
    )
    response = upload(cloud_client, headers, value, request_id="preserve-null")
    assert response.status_code == 200, response.text
    downloaded = cloud_client.get("/api/cloud/backup", headers=headers).json()["snapshot"]
    assert downloaded == value
    assert "created_at" not in downloaded
    assert "summary" not in downloaded["sessions"][2]
    assert (
        upload(cloud_client, headers, value, request_id="preserve-null").json() == response.json()
    )


def test_minimal_snapshot_defaults_remain_supported(cloud_client):
    _, headers = create(cloud_client)
    response = upload(cloud_client, headers, {})
    assert response.status_code == 200, response.text
    assert cloud_client.get("/api/cloud/backup", headers=headers).json()["snapshot"] == {
        "schema_version": 1,
        "profile": {},
        "settings": {},
        "sessions": [],
        "calibrations": [],
    }


def test_chunked_request_limit_and_origin_rejection(cloud_client):
    _, h = create(cloud_client)
    # Enforce size even when no Content-Length is supplied.
    response = cloud_client.post(
        "/api/cloud/backup",
        headers=h,
        content=iter([b"x" * (5 * 1024 * 1024), b"x" * (5 * 1024 * 1024)]),
    )
    assert response.status_code == 413
    assert (
        cloud_client.get(
            "/api/cloud/me", headers={**h, "Origin": "https://untrusted.example"}
        ).status_code
        == 403
    )
    preflight = cloud_client.options(
        "/api/cloud/backup",
        headers={
            "Origin": "http://localhost:8000",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type,X-FitMirror-Cloud-Key",
        },
    )
    assert preflight.status_code == 200


def test_instance_key_and_cloud_user_key_are_independent(tmp_path, monkeypatch):
    import fitmirror.main as main

    monkeypatch.setattr(main, "API_TOKEN", "instance-test-secret")
    with TestClient(create_app(tmp_path)) as c:
        assert c.post("/api/cloud/identity", json={"nickname": "甲"}).status_code == 401
        c.headers["Authorization"] = "Bearer instance-test-secret"
        user, h = create(c)
        assert c.get("/api/cloud/me").status_code == 401
        assert c.get("/api/cloud/me", headers=h).status_code == 200
        c.headers.pop("Authorization")
        assert c.get("/api/cloud/me", headers=h).status_code == 401


def test_persisted_cloud_survives_restart_and_legacy_delete(tmp_path):
    with TestClient(create_app(tmp_path)) as c:
        user, h = create(c)
        upload(c, h, snapshot(record()))
        assert c.delete("/api/data").status_code == 200
        assert c.get("/api/cloud/backup", headers=h).json()["revision"] == 1
    with TestClient(create_app(tmp_path)) as c:
        assert c.get("/api/cloud/me", headers=h).json()["user_id"] == user["user_id"]
        assert c.get("/api/cloud/backup", headers=h).json()["snapshot"]["sessions"][0]["id"] == "s1"


def test_cloud_only_routes_origin_body_limit_and_user_auth(tmp_path):
    with TestClient(create_cloud_app(tmp_path / "fresh")) as c:
        assert c.get("/api/health").json()["mode"] == "cloud_only"
        assert c.get("/").json()["mode"] == "cloud_only"
        for path in ("/api/profile", "/api/sessions", "/api/settings", "/api/config", "/api/data"):
            assert c.get(path).status_code == 404
        assert c.delete("/api/data").status_code == 404
        paths = c.get("/openapi.json").json()["paths"]
        assert all(path.startswith("/api/cloud/") or path in ("/", "/api/health") for path in paths)
        _, headers = create(c)
        upload(c, headers, snapshot(record()))
        # A cross-site native-looking request is rejected when it supplies any bad Origin.
        assert (
            c.delete(
                "/api/cloud/identity",
                headers={**headers, "Origin": "https://evil.example", "Host": "evil.example"},
            ).status_code
            == 403
        )
        assert (
            c.delete("/api/cloud/identity", headers={**headers, "Origin": "null"}).status_code
            == 403
        )
        assert c.get("/api/cloud/me", headers=headers).status_code == 200  # WeChat has no Origin.
        assert (
            c.get(
                "/api/cloud/me", headers={**headers, "Origin": "http://localhost:8000"}
            ).status_code
            == 200
        )
        preflight = c.options(
            "/api/cloud/backup",
            headers={
                "Origin": "http://localhost:8000",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Content-Type,X-FitMirror-Cloud-Key",
            },
        )
        assert preflight.status_code == 200
        assert (
            c.post(
                "/api/cloud/backup", headers=headers, content=iter([b"x" * (5 * 1024 * 1024)] * 2)
            ).status_code
            == 413
        )
        assert c.delete("/api/cloud/identity", headers=headers).status_code == 200


def test_cloud_only_optional_instance_token_is_separate(tmp_path, monkeypatch):
    import fitmirror.cloud_app as cloud_app

    monkeypatch.setattr(cloud_app, "API_TOKEN", "instance-secret")
    with TestClient(create_cloud_app(tmp_path)) as c:
        assert c.get("/api/health").status_code == 200
        assert c.post("/api/cloud/identity", json={}).status_code == 401
        c.headers["Authorization"] = "Bearer instance-secret"
        _, headers = create(c)
        assert c.get("/api/cloud/me").status_code == 401
        assert c.get("/api/cloud/me", headers=headers).status_code == 200
        c.headers.pop("Authorization")
        assert c.get("/api/cloud/me", headers=headers).status_code == 401


def test_cloud_only_import_never_loads_analysis_dependencies(tmp_path):
    code = """
import builtins, sys
original=builtins.__import__
blocked={'numpy','mediapipe','scipy','cv2'}
def safe_import(name,*args,**kwargs):
    assert name.split('.')[0] not in blocked, name
    return original(name,*args,**kwargs)
builtins.__import__=safe_import
from fitmirror.cloud_app import app
assert not blocked.intersection(sys.modules)
assert 'fitmirror.main' not in sys.modules
assert 'fitmirror.service' not in sys.modules
assert not any(name.startswith('fitmirror.analysis') for name in sys.modules)
print('cloud_only_without_inference_imports')
"""
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=Path(__file__).resolve().parents[1],
        env={**os.environ, "FITMIRROR_DATA_DIR": str(tmp_path)},
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert result.returncode == 0, result.stderr
    assert "cloud_only_without_inference_imports" in result.stdout
