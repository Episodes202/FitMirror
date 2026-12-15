"""HTTP/WebSocket integration tests using isolated SQLite and the real analysis engine."""

import base64
import json
from pathlib import Path
import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from fitmirror.main import create_app
from fitmirror.analysis.fixtures import generate_demo


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        yield client


def new_session(client, exercise="squat", source="demo", **kwargs):
    response = client.post("/api/sessions", json={"exercise": exercise, "source": source, **kwargs})
    assert response.status_code == 201, response.text
    return response.json()


def demo(client, exercise="squat", scenario="standard", **kwargs):
    record = new_session(client, exercise, **kwargs)
    response = client.post("/api/sessions/" + record["id"] + "/demo", json={"scenario": scenario})
    assert response.status_code == 200, response.text
    return response.json()


def test_health_config_knowledge_and_privacy(client):
    assert client.get("/api/health").json()["status"] == "ok"
    assert len(client.get("/api/config").json()["exercises"]) == 3
    assert len(client.get("/api/knowledge").json()["items"]) == 11
    assert (
        client.get("/api/knowledge?exercise=squat&view=front").json()["items"][0]["label"]
        == "squat_knee_valgus"
    )
    assert client.get("/api/profile").json()["consent"] is False
    assert client.patch("/api/profile", json={"retain_video": True}).status_code == 422
    assert (
        client.post("/api/sessions", json={"exercise": "squat", "source": "camera"}).status_code
        == 403
    )
    assert (
        client.patch("/api/profile", json={"consent": True, "nickname": "测试者"}).status_code
        == 200
    )
    assert new_session(client, source="camera")["synthetic"] is False


@pytest.mark.parametrize(
    "exercise,view", [("squat", "side"), ("squat", "front"), ("pushup", "side"), ("plank", "side")]
)
def test_all_exercises_complete(client, exercise, view):
    report = demo(client, exercise, view=view)
    summary = report["summary"]
    assert report["status"] == "finished"
    assert report["synthetic"] and summary["synthetic"]
    assert summary["valid_frames"] > 0 and summary["coverage"] > 0.8
    assert summary["reps"] == 5 if exercise != "plank" else summary["hold_seconds"] > 10
    assert summary["average_latency_ms"] > 0 and summary["p95_latency_ms"] > 0
    assert summary["average_display_latency_ms"] is None
    assert report["calibration_data"]["synthetic"] is True
    fetched = client.get("/api/sessions/" + report["id"]).json()
    assert fetched["summary"] == summary
    exported = client.get("/api/sessions/" + report["id"] + "/export")
    assert exported.status_code == 200 and "attachment" in exported.headers["content-disposition"]
    assert exported.json()["id"] == report["id"]
    assert client.post("/api/sessions/" + report["id"] + "/finish").json() == fetched
    assert (
        client.post(
            "/api/sessions/" + report["id"] + "/frames", json=generate_demo(exercise, view=view)[0]
        ).status_code
        == 409
    )


def test_frames_isolation_order_telemetry(client):
    first = new_session(client)
    second = new_session(client)
    frames = generate_demo("squat")
    for frame in frames[:20]:
        assert (
            client.post("/api/sessions/" + first["id"] + "/frames", json=frame).status_code == 200
        )
    assert (
        client.post("/api/sessions/" + first["id"] + "/frames", json=frames[0]).status_code == 422
    )
    assert (
        client.post(
            "/api/sessions/" + first["id"] + "/telemetry",
            json={"frame_id": 999, "capture_to_display_ms": 12},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/sessions/" + first["id"] + "/telemetry",
            json={"frame_id": 19, "capture_to_display_ms": 42},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/sessions/" + first["id"] + "/telemetry",
            json={"frame_id": 19, "capture_to_display_ms": 999},
        ).json()["display_samples"]
        == 1
    )
    first_report = client.post("/api/sessions/" + first["id"] + "/finish").json()
    second_report = client.post("/api/sessions/" + second["id"] + "/finish").json()
    assert first_report["summary"]["frames"] == 20
    assert second_report["summary"]["frames"] == 0
    assert first_report["summary"]["average_display_latency_ms"] == 42
    assert first_report["summary"]["p95_display_latency_ms"] == 42


def test_websocket_flow_and_errors(client):
    record = new_session(client)
    with client.websocket_connect("/ws/sessions/" + record["id"]) as socket:
        socket.send_json({"type": "ping"})
        assert socket.receive_json()["type"] == "pong"
        socket.send_json({"type": "frame", **generate_demo("squat")[0]})
        result = socket.receive_json()
        assert result["type"] == "result" and result["frame_id"] == 0
        socket.send_json({"type": "frame", "timestamp": 0})
        assert socket.receive_json()["type"] == "error"
        socket.send_json({"type": "finish"})
        assert socket.receive_json()["status"] == "finished"


def test_retest_labels_improve_and_demo_excluded_from_totals(client):
    before = demo(client, scenario="errors")
    after = demo(client, baseline_session_id=before["id"])
    assert after["comparison"]["comparable"] is True
    target = next(
        item for item in after["comparison"]["metrics"] if item.get("label") == "squat_depth"
    )
    assert target["after"] < target["before"]
    assert target["improved"] is True
    assert target["target_label_present_after"] is False
    dashboard = client.get("/api/dashboard").json()
    assert dashboard["total_sessions"] == 0 and dashboard["synthetic_sessions"] == 2
    assert (
        client.post(
            "/api/sessions",
            json={"exercise": "pushup", "source": "demo", "baseline_session_id": before["id"]},
        ).status_code
        == 422
    )


def test_calibration_fallback_activation_settings_and_delete(client):
    report = demo(client)
    response = client.post(
        "/api/calibrations",
        json={
            "exercise": "squat",
            "session_ids": [report["id"]],
            "standing_seconds": 120,
            "hold_seconds": 120,
        },
    )
    assert response.status_code == 201, response.text
    calibration = response.json()
    assert calibration["status"] == "fallback"
    assert client.post("/api/calibrations/" + calibration["id"] + "/activate").status_code == 422
    assert client.patch("/api/settings", json={"quality_threshold": 0}).status_code == 422
    assert (
        client.patch("/api/settings", json={"voice_enabled": False, "mirror": False}).json()[
            "voice_enabled"
        ]
        is False
    )
    assert len(client.get("/api/calibrations?exercise=squat").json()["items"]) == 1
    assert client.delete("/api/calibrations/" + calibration["id"]).json()["deleted"]
    assert client.delete("/api/sessions/" + report["id"]).json()["deleted"]
    assert client.get("/api/sessions/" + report["id"]).status_code == 404
    client.patch("/api/profile", json={"consent": True})
    assert client.delete("/api/data").json()["profile"]["consent"] is False
    assert client.get("/api/sessions").json()["items"] == []


def test_input_validation_and_no_forged_conclusions(client):
    for body in (
        {"exercise": "unknown"},
        {"exercise": "pushup", "view": "front"},
        {"exercise": "squat", "reps": 100},
    ):
        assert client.post("/api/sessions", json=body).status_code == 422
    assert client.get("/api/demo/unknown").status_code == 422
    assert client.get("/api/demo/squat?scenario=unknown").status_code == 422
    client.patch("/api/profile", json={"consent": True})
    record = new_session(client, source="camera")
    assert (
        client.post(
            "/api/sessions/" + record["id"] + "/frames", json=generate_demo("squat")[0]
        ).status_code
        == 422
    )
    invalid = {
        "frame_id": 0,
        "timestamp": 0,
        "width": 640,
        "height": 480,
        "image_base64": "bad base64",
    }
    assert client.post("/api/sessions/" + record["id"] + "/frames", json=invalid).status_code == 422
    invalid["image_base64"] = base64.b64encode(b"abc").decode()
    invalid["image_format"] = "rgba"
    assert client.post("/api/sessions/" + record["id"] + "/frames", json=invalid).status_code == 422


def test_bounded_processing_and_activity(client):
    sessions = [new_session(client) for _ in range(8)]
    assert (
        client.post("/api/sessions", json={"exercise": "squat", "source": "demo"}).status_code
        == 429
    )
    runtime = client.app.state.service.runtimes[sessions[0]["id"]]
    runtime.lock.acquire()
    try:
        assert (
            client.post(
                "/api/sessions/" + sessions[0]["id"] + "/frames", json=generate_demo("squat")[0]
            ).status_code
            == 429
        )
        assert client.delete("/api/data").status_code == 409
        assert len(client.get("/api/sessions").json()["items"]) == 8
    finally:
        runtime.lock.release()
    client.delete("/api/sessions/" + sessions[0]["id"])
    assert new_session(client)


def test_video_cleanup_and_real_model_blank_image(client, tmp_path):
    client.patch("/api/profile", json={"consent": True})
    record = new_session(client, source="camera")
    image = np.zeros((240, 320, 3), dtype=np.uint8)
    ok, jpeg = cv2.imencode(".jpg", image)
    frame = {
        "frame_id": 0,
        "timestamp": 0,
        "width": 320,
        "height": 240,
        "image_base64": base64.b64encode(jpeg).decode(),
    }
    result = client.post("/api/sessions/" + record["id"] + "/frames", json=frame)
    assert result.status_code == 200, result.text
    assert result.json()["quality"]["valid"] is False
    assert result.json()["landmarks"] == []
    rgba = cv2.cvtColor(image, cv2.COLOR_BGR2RGBA)
    frame.update(
        frame_id=1, timestamp=50, image_format="rgba", image_base64=base64.b64encode(rgba).decode()
    )
    assert client.post("/api/sessions/" + record["id"] + "/frames", json=frame).status_code == 200
    client.post("/api/sessions/" + record["id"] + "/finish")
    path = tmp_path / "blank.mp4"
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 20, (320, 240))
    for _ in range(12):
        writer.write(image)
    writer.release()
    video = new_session(client, source="video")
    response = client.post(
        "/api/sessions/" + video["id"] + "/video",
        files={"file": ("blank.mp4", path.read_bytes(), "video/mp4")},
    )
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["video_metadata"]["retained"] is False
    assert report["summary"]["valid_frames"] == 0 and report["summary"]["reps"] == 0
    assert list((tmp_path / "temporary").iterdir()) == []
    bad = new_session(client, source="video")
    response = client.post(
        "/api/sessions/" + bad["id"] + "/video",
        files={"file": ("broken.mp4", b"not a video", "video/mp4")},
    )
    assert response.status_code == 422
    assert list((tmp_path / "temporary").iterdir()) == []
    assert client.get("/api/sessions/" + bad["id"]).json()["status"] == "failed"


def test_restart_preserves_reports_and_marks_active_interrupted(tmp_path):
    app = create_app(tmp_path)
    with TestClient(app) as client:
        completed = demo(client)
        unfinished = new_session(client)
    with TestClient(create_app(tmp_path)) as client:
        assert client.get("/api/sessions/" + completed["id"]).json()["status"] == "finished"
        assert client.get("/api/sessions/" + unfinished["id"]).json()["status"] == "interrupted"


def test_retest_incomparable_targets_and_insufficient_motion(client):
    baseline = demo(client)
    changed = demo(client, target_reps=10, baseline_session_id=baseline["id"])
    assert changed["comparison"]["comparable"] is False
    assert "目标次数" in changed["comparison"]["reason"]
    half = demo(client, scenario="half", baseline_session_id=baseline["id"])
    assert half["comparison"]["comparable"] is False
    assert "完整动作周期" in half["comparison"]["reason"]


def test_old_calibration_version_cannot_be_activated_or_used(client):
    repository = client.app.state.repository
    record = {
        "id": "old",
        "status": "valid",
        "exercise": "squat",
        "view": "side",
        "version": "old",
        "parameters": {},
        "method_version": "obsolete",
    }
    repository.save("calibration", record)
    assert client.post("/api/calibrations/old/activate").status_code == 422
    assert (
        client.post(
            "/api/sessions", json={"exercise": "squat", "source": "demo", "calibration_id": "old"}
        ).status_code
        == 422
    )


def test_startup_deletes_crashed_temporary_media(tmp_path):
    temporary = tmp_path / "temporary"
    temporary.mkdir()
    stale = temporary / "tmp-crashed.mp4"
    stale.write_bytes(b"private stale upload")
    with TestClient(create_app(tmp_path)) as client:
        assert not stale.exists()
        assert client.get("/api/health").status_code == 200


def test_optional_connection_secret_http_and_websocket(tmp_path, monkeypatch):
    import fitmirror.main as main
    from starlette.websockets import WebSocketDisconnect

    monkeypatch.setattr(main, "API_TOKEN", "fitmirror-test-only-secret")
    with TestClient(create_app(tmp_path)) as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/profile").status_code == 401
        assert (
            client.get("/api/profile", headers={"Authorization": "Bearer incorrect"}).status_code
            == 401
        )
        client.headers["Authorization"] = "Bearer fitmirror-test-only-secret"
        assert client.get("/api/profile").status_code == 200
        record = new_session(client)
        with client.websocket_connect("/ws/sessions/" + record["id"]) as socket:
            socket.send_json({"type": "ping"})
            assert socket.receive_json()["type"] == "pong"
        client.headers.pop("Authorization")
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/ws/sessions/" + record["id"]):
                pass
        with client.websocket_connect(
            "/ws/sessions/" + record["id"] + "?token=fitmirror-test-only-secret"
        ) as socket:
            socket.send_json({"type": "ping"})
            assert socket.receive_json()["type"] == "pong"


def test_constructing_unused_app_does_not_interrupt_running_session(tmp_path):
    app = create_app(tmp_path)
    with TestClient(app) as client:
        active = new_session(client)
        # Test scripts import/create apps without starting them; this must not mutate
        # another process's active sessions or delete its in-flight video uploads.
        temporary = tmp_path / "temporary"
        temporary.mkdir()
        media = temporary / "tmp-in-flight.mp4"
        media.write_bytes(b"processing")
        unused = create_app(tmp_path)
        assert client.get("/api/sessions/" + active["id"]).json()["status"] == "active"
        assert media.exists()


def test_foreign_web_origin_cannot_read_modify_or_delete_local_data(client):
    record = new_session(client)
    url = "/api/sessions/" + record["id"]
    for origin in ("https://untrusted.example", "null", "http://127.0.0.1:9001"):
        headers = {"Origin": origin}
        assert client.get("/api/sessions", headers=headers).status_code == 403
        assert client.post(url + "/finish", headers=headers).status_code == 403
        assert client.delete("/api/data", headers=headers).status_code == 403
        preflight = client.options(
            "/api/data", headers={**headers, "Access-Control-Request-Method": "DELETE"}
        )
        assert preflight.status_code == 403
        assert preflight.headers.get("access-control-allow-origin") is None
    assert client.get(url).json()["status"] == "active"


def test_local_web_and_native_wechat_no_origin_remain_supported(client):
    record = new_session(client)
    for origin in ("http://127.0.0.1:8000", "http://localhost:8000"):
        result = client.get("/api/profile", headers={"Origin": origin})
        assert result.status_code == 200
        assert result.headers["access-control-allow-origin"] == origin
    # Native WeChat/CLI use no browser Origin. Keep them compatible.
    assert client.get("/api/profile").status_code == 200
    assert client.delete("/api/sessions/" + record["id"]).json()["deleted"]


def test_websocket_origin_is_checked_before_accept(client):
    from starlette.websockets import WebSocketDisconnect

    record = new_session(client)
    url = "/ws/sessions/" + record["id"]
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(url, headers={"Origin": "https://untrusted.example"}):
            pass
    with client.websocket_connect(url, headers={"Origin": "http://localhost:8000"}) as socket:
        socket.send_json({"type": "ping"})
        assert socket.receive_json()["type"] == "pong"
    with client.websocket_connect(url) as socket:
        socket.send_json({"type": "ping"})
        assert socket.receive_json()["type"] == "pong"


def test_explicit_lan_origin_and_token_preflight(tmp_path, monkeypatch):
    import fitmirror.main as main

    monkeypatch.setattr(
        main, "ALLOWED_ORIGINS", ["http://127.0.0.1:8000", "http://192.168.1.10:8000"]
    )
    monkeypatch.setattr(main, "API_TOKEN", "test-secret")
    with TestClient(create_app(tmp_path)) as client:
        origin = "http://192.168.1.10:8000"
        preflight = client.options(
            "/api/profile",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "PATCH",
                "Access-Control-Request-Headers": "Authorization,Content-Type",
            },
        )
        assert preflight.status_code == 200
        assert preflight.headers["access-control-allow-origin"] == origin
        assert client.get("/api/profile", headers={"Origin": origin}).status_code == 401
        assert (
            client.get(
                "/api/profile", headers={"Origin": origin, "Authorization": "Bearer test-secret"}
            ).status_code
            == 200
        )
