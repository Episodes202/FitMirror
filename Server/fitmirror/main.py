"""FitMirror HTTP/WebSocket API. Run with uvicorn fitmirror.main:app."""

from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import asyncio
import json
import os
from pathlib import Path
import secrets
import tempfile
import time
import uuid
from fastapi import (
    FastAPI,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from .config import (
    ALLOWED_ORIGINS,
    API_TOKEN,
    DATA_DIR,
    EXERCISES,
    MAX_DURATION_SECONDS,
    MAX_UPLOAD_BYTES,
    METHOD_VERSION,
    ROOT,
)
from .pose import model_status
from .schemas import (
    CalibrationInput,
    DemoInput,
    FrameInput,
    ProfilePatch,
    SessionCreate,
    SettingsPatch,
    TelemetryInput,
)
from .service import SessionService
from .storage import Repository, now_ms
from .cloud.router import CloudBodyLimitMiddleware, cloud_router


def create_app(data_dir=None):
    repository = Repository(Path(data_dir) if data_dir else None)
    service = SessionService(repository)

    @asynccontextmanager
    async def lifespan(app):
        service.recover()
        yield
        for runtime in list(service.runtimes.values()):
            if runtime.lock.acquire(False):
                try:
                    runtime.record.update(
                        status="interrupted",
                        finished_at=now_ms(),
                        interruption_reason="服务关闭，请开始新会话",
                    )
                    repository.save("session", runtime.record)
                    runtime.close()
                finally:
                    runtime.lock.release()

    app = FastAPI(title="FitMirror Local Coach", version="1.0.0", lifespan=lifespan)
    app.state.repository = repository
    app.state.service = service
    cloud_api, cloud_repository = cloud_router(repository.directory)
    app.state.cloud_repository = cloud_repository
    app.include_router(cloud_api)
    app.add_middleware(CloudBodyLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-FitMirror-Cloud-Key"],
        expose_headers=["Content-Disposition"],
    )

    @app.middleware("http")
    async def boundary(request: Request, call_next):
        origin = request.headers.get("origin")
        if (
            request.url.path.startswith("/api/")
            and origin is not None
            and origin not in ALLOWED_ORIGINS
        ):
            return JSONResponse(
                {"detail": "不允许的网页来源，请从本地服务页面打开"}, status_code=403
            )
        length = request.headers.get("content-length")
        if length and (not length.isdigit() or int(length) > MAX_UPLOAD_BYTES + 1024 * 1024):
            return JSONResponse({"detail": "请求体过大，视频上限120MB"}, status_code=413)
        if (
            API_TOKEN
            and request.method != "OPTIONS"
            and request.url.path.startswith("/api/")
            and request.url.path not in ("/api/health",)
        ):
            received = request.headers.get("authorization", "").removeprefix("Bearer ")
            if not secrets.compare_digest(received, API_TOKEN):
                return JSONResponse({"detail": "连接密钥不正确"}, status_code=401)
        response = await call_next(request)
        response.headers["Cache-Control"] = (
            "no-store" if request.url.path.startswith("/api/") else "no-cache"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.get("/api/health")
    def health():
        status = model_status()
        return {
            "status": "ok",
            "version": "1.0.0",
            "pose_available": status["available"],
            "model_status": status,
            "active_sessions": len(service.runtimes),
            "privacy": "图像仅在内存分析；上传视频分析结束即删除；不向外部服务发送媒体",
        }

    @app.get("/api/config")
    def config():
        return {
            "exercises": EXERCISES,
            "method_version": METHOD_VERSION,
            "max_duration_seconds": MAX_DURATION_SECONDS,
            "max_upload_mb": 120,
            "landmarks_debug_only": True,
            "quality_threshold": 0.65,
            "calibration_steps": [
                {"id": "standing", "seconds": 3, "name": "自然站立"},
                {"id": "motion", "reps": 3, "name": "三次轻量动作"},
                {"id": "hold", "seconds": 10, "name": "稳定姿势保持"},
            ],
            "review_status": "provisional_pending_professional_review",
            "capabilities": {
                "camera": True,
                "video": True,
                "websocket": True,
                "demo": True,
                "raw_retention": False,
            },
            "performance_targets": {
                "count_exact_accuracy": 0.95,
                "macro_f1": 0.8,
                "fps": 15,
                "mean_end_to_end_latency_ms": 300,
                "status": "targets_not_validated_on_human_dataset",
            },
        }

    @app.get("/api/profile")
    def profile():
        return repository.profile()

    @app.patch("/api/profile")
    def update_profile(body: ProfilePatch):
        if body.retain_video:
            raise HTTPException(422, "当前版本不保存原视频，仅保存匿名分析结果")
        record = repository.profile()
        record.update(body.model_dump(exclude_none=True))
        record["retain_video"] = False
        return repository.save("profile", record)

    @app.get("/api/settings")
    def settings():
        return repository.settings()

    @app.patch("/api/settings")
    def update_settings(body: SettingsPatch):
        record = repository.settings()
        updates = body.model_dump(exclude_unset=True)
        if "active_calibration_id" in updates and updates["active_calibration_id"]:
            calibration = repository.get("calibration", updates["active_calibration_id"])
            if not calibration or calibration.get("status") != "valid":
                raise HTTPException(422, "校准不存在或不可用")
        record.update(updates)
        return repository.save("settings", record)

    @app.get("/api/dashboard")
    def dashboard():
        records = repository.list("session")
        finished = [
            r
            for r in records
            if r["status"] == "finished"
            and not r.get("synthetic")
            and r.get("purpose") != "calibration"
        ]
        now = datetime.now(timezone.utc)
        weekly = []
        for offset in range(6, -1, -1):
            day = (now - timedelta(days=offset)).date()
            day_records = [
                r
                for r in finished
                if datetime.fromtimestamp(r["created_at"] / 1000, timezone.utc).date() == day
            ]
            weekly.append(
                {
                    "date": str(day),
                    "sessions": len(day_records),
                    "reps": sum(r["summary"].get("reps", 0) for r in day_records),
                    "hold_seconds": round(
                        sum(r["summary"].get("hold_seconds", 0) for r in day_records), 2
                    ),
                }
            )
        return {
            "total_sessions": len(finished),
            "total_reps": sum(r["summary"].get("reps", 0) for r in finished),
            "total_hold_seconds": round(
                sum(r["summary"].get("hold_seconds", 0) for r in finished), 2
            ),
            "recent_sessions": records[:5],
            "weekly": weekly,
            "synthetic_sessions": sum(r.get("synthetic", False) for r in records),
            "statistics_note": "真实训练统计不包含合成演示和校准片段",
        }

    @app.post("/api/sessions", status_code=201)
    def create_session(body: SessionCreate):
        return service.create(body)

    @app.get("/api/sessions")
    def sessions(exercise: str | None = None, limit: int = Query(50, ge=1, le=200)):
        records = repository.list("session")
        if exercise:
            records = [r for r in records if r["exercise"] == exercise]
        return {"items": records[:limit]}

    @app.get("/api/sessions/{id}")
    def session(id: str):
        return service.get(id)

    @app.post("/api/sessions/{id}/frames")
    def frame(id: str, body: FrameInput):
        with service.access(id) as runtime:
            return service.process(runtime, body.model_dump(exclude_none=True))

    @app.post("/api/sessions/{id}/telemetry")
    def telemetry(id: str, body: TelemetryInput):
        with service.access(id) as runtime:
            if body.frame_id not in runtime.frame_ids:
                raise HTTPException(422, "只能上报已处理帧的显示延迟")
            if body.frame_id not in runtime.display_telemetry:
                runtime.display_telemetry[body.frame_id] = body.model_dump(exclude_none=True)
            return {"recorded": True, "display_samples": len(runtime.display_telemetry)}

    @app.post("/api/sessions/{id}/finish")
    def finish(id: str):
        record = service.get(id)
        if record["status"] == "finished":
            return record
        with service.access(id) as runtime:
            return service.finish(runtime)

    @app.delete("/api/sessions/{id}")
    def delete_session(id: str):
        return service.delete(id)

    @app.get("/api/sessions/{id}/export")
    def export(id: str):
        record = service.get(id)
        return Response(
            json.dumps(record, ensure_ascii=False, indent=2, allow_nan=False),
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="FitMirror-{id}.json"'},
        )

    @app.get("/api/demo/{exercise}")
    def demo_frames(
        exercise: str,
        scenario: str = "standard",
        view: str = "side",
        speed: float = Query(1, ge=0.25, le=3),
    ):
        try:
            SessionCreate(exercise=exercise, view=view, source="demo")
        except ValidationError:
            raise HTTPException(422, "动作或机位不支持")
        from .analysis.fixtures import generate_demo, SCENARIOS

        if scenario not in SCENARIOS:
            raise HTTPException(422, "未知演示场景")
        return {
            "frames": generate_demo(exercise, view=view, scenario=scenario, speed=speed),
            "synthetic": True,
            "notice": "合成骨架用于功能演示，不代表真实模型识别精度",
        }

    @app.post("/api/sessions/{id}/demo")
    def run_demo(id: str, body: DemoInput):
        from .analysis.fixtures import generate_demo

        with service.access(id) as runtime:
            if runtime.record["source"] != "demo":
                raise HTTPException(422, "请创建source=demo的独立合成演示会话")
            if runtime.processed_frames:
                raise HTTPException(409, "该演示已经有输入，请创建新会话")
            for frame in generate_demo(
                runtime.record["exercise"],
                view=runtime.record["view"],
                scenario=body.scenario,
                speed=body.speed,
            ):
                service.process(runtime, frame)
            return service.finish(runtime)

    def process_video(runtime, path):
        import cv2

        capture = cv2.VideoCapture(str(path))
        try:
            if not capture.isOpened():
                raise HTTPException(422, "视频无法读取，请使用MP4、MOV或WebM视频")
            fps = capture.get(cv2.CAP_PROP_FPS)
            if not 1 <= fps <= 240:
                raise HTTPException(422, "视频帧率无效")
            frames = capture.get(cv2.CAP_PROP_FRAME_COUNT)
            if frames > fps * MAX_DURATION_SECONDS:
                raise HTTPException(422, "单段视频最长20分钟")
            stride = max(1, round(fps / 20))
            index, processed = 0, 0
            start = time.perf_counter()
            while True:
                valid, image = capture.read()
                if not valid:
                    break
                if index / fps > MAX_DURATION_SECONDS:
                    raise HTTPException(422, "视频超过20分钟限制")
                if index % stride == 0:
                    service.process(
                        runtime,
                        {
                            "frame_id": index,
                            "timestamp": index / fps * 1000,
                            "width": image.shape[1],
                            "height": image.shape[0],
                        },
                        image=image,
                        trusted=True,
                    )
                    processed += 1
                index += 1
            if not processed:
                raise HTTPException(422, "视频没有可读取的帧")
            runtime.record["video_metadata"] = {
                "input_fps": fps,
                "decoded_frames": index,
                "processed_frames": processed,
                "frame_stride": stride,
                "duration_seconds": round(index / fps, 3),
                "pipeline_seconds": round(time.perf_counter() - start, 3),
                "retained": False,
            }
            return service.finish(runtime)
        finally:
            capture.release()

    @app.post("/api/sessions/{id}/video")
    async def video(id: str, file: UploadFile):
        with service.access(id) as runtime:
            if runtime.record["source"] != "video" or runtime.processed_frames:
                raise HTTPException(409, "请创建新的source=video会话上传视频")
            suffix = Path(file.filename or "").suffix.lower()
            if suffix not in (".mp4", ".mov", ".avi", ".webm", ".mkv", ".m4v"):
                raise HTTPException(422, "支持MP4、MOV、AVI、WebM、MKV视频")
            temporary_dir = repository.directory / "temporary"
            temporary_dir.mkdir(exist_ok=True, mode=0o700)
            path = None
            try:
                with tempfile.NamedTemporaryFile(
                    dir=temporary_dir, suffix=suffix, delete=False
                ) as target:
                    path = Path(target.name)
                    size = 0
                    while chunk := await file.read(1024 * 1024):
                        size += len(chunk)
                        if size > MAX_UPLOAD_BYTES:
                            raise HTTPException(413, "视频大小不能超过120MB")
                        target.write(chunk)
                runtime.record["status"] = "processing"
                repository.save("session", runtime.record)
                return await run_in_threadpool(process_video, runtime, path)
            except Exception:
                runtime.record.update(
                    status="failed",
                    finished_at=now_ms(),
                    failure_reason="视频处理未完成，请检查格式与模型后新建会话",
                )
                runtime.close()
                service.runtimes.pop(id, None)
                repository.save("session", runtime.record)
                raise
            finally:
                await file.close()
                if path:
                    path.unlink(missing_ok=True)

    @app.get("/api/calibrations")
    def calibrations(exercise: str | None = None, view: str | None = None):
        return {
            "items": [
                r
                for r in repository.list("calibration")
                if (not exercise or r["exercise"] == exercise) and (not view or r["view"] == view)
            ]
        }

    @app.post("/api/calibrations", status_code=201)
    def calibration(body: CalibrationInput):
        from .analysis.calibration import calibrate

        if body.view == "front" and body.exercise != "squat":
            raise HTTPException(422, "该动作只支持侧面机位")
        if len(set(body.session_ids)) != len(body.session_ids):
            raise HTTPException(422, "校准片段不能重复引用")
        evidence = [service.get(id) for id in body.session_ids]
        if any(r["status"] != "finished" for r in evidence):
            raise HTTPException(422, "请先完成全部校准片段")
        result = calibrate(body.exercise, body.view, evidence)
        if any(
            r.get("method_version") != METHOD_VERSION
            or (r.get("calibration_data") or {}).get("method_version") != METHOD_VERSION
            for r in evidence
        ):
            result.update(
                status="fallback",
                parameters=result.get("generic_parameters", {}),
                reason="校准片段的方法版本与当前版本不一致，请重新采集",
            )
        result.update(
            id=uuid.uuid4().hex,
            exercise=body.exercise,
            view=body.view,
            created_at=now_ms(),
            session_ids=body.session_ids,
        )
        # Synthetic fixtures never modify personal parameters, even if they look perfect.
        if any(r.get("synthetic") for r in evidence):
            result.update(
                status="fallback",
                parameters={},
                reason="合成演示不能用于个人校准，请使用真实摄像头或视频完成校准",
            )
        result.setdefault("version", "cal-" + result["id"][:8])
        return repository.save("calibration", result)

    @app.post("/api/calibrations/{id}/activate")
    def activate_calibration(id: str):
        record = repository.get("calibration", id)
        if not record:
            raise HTTPException(404, "校准记录不存在")
        if record.get("status") != "valid" or record.get("method_version") != METHOD_VERSION:
            raise HTTPException(422, "校准未通过检查或方法版本已失效，请使用通用参数")
        settings = repository.settings()
        settings["active_calibration_id"] = id
        repository.save("settings", settings)
        return record

    @app.delete("/api/calibrations/{id}")
    def delete_calibration(id: str):
        if not repository.delete("calibration", id):
            raise HTTPException(404, "校准记录不存在")
        settings = repository.settings()
        if settings.get("active_calibration_id") == id:
            settings["active_calibration_id"] = None
            repository.save("settings", settings)
        return {"deleted": True}

    @app.get("/api/knowledge")
    def knowledge(exercise: str | None = None, view: str | None = None):
        from .analysis.knowledge import KNOWLEDGE

        return {
            "items": [
                r
                for r in KNOWLEDGE
                if (not exercise or r["exercise"] == exercise)
                and (not view or r.get("view") == view)
            ]
        }

    @app.delete("/api/data")
    def delete_data():
        # Lock all active sessions before mutating anything, so deletion is atomic w.r.t. work.
        locked = []
        with service.guard:
            try:
                for runtime in service.runtimes.values():
                    if not runtime.lock.acquire(False):
                        raise HTTPException(409, "仍有训练正在处理，请结束后再清除数据")
                    locked.append(runtime)
                for runtime in locked:
                    runtime.record["status"] = "deleted"
                    runtime.close()
                service.runtimes.clear()
                repository.delete_owner()
            finally:
                for runtime in locked:
                    runtime.lock.release()
        return {"deleted": True, "profile": repository.profile()}

    @app.websocket("/ws/sessions/{id}")
    async def websocket(ws: WebSocket, id: str):
        origin = ws.headers.get("origin")
        if origin is not None and origin not in ALLOWED_ORIGINS:
            await ws.close(code=1008, reason="不允许的网页来源")
            return
        supplied = ws.headers.get("authorization", "").removeprefix(
            "Bearer "
        ) or ws.query_params.get("token", "")
        if API_TOKEN and not secrets.compare_digest(supplied, API_TOKEN):
            await ws.close(code=1008, reason="连接密钥不正确")
            return
        try:
            service.runtime(id)
        except HTTPException:
            await ws.close(code=1008, reason="会话不存在或已结束")
            return
        await ws.accept()
        try:
            while True:
                body = await ws.receive_json()
                try:
                    if not isinstance(body, dict):
                        raise HTTPException(422, "消息必须是JSON对象")
                    kind = body.pop("type", None)
                    if kind == "ping":
                        await ws.send_json({"type": "pong"})
                    elif kind == "frame":
                        frame_body = FrameInput.model_validate(body)
                        result = await run_in_threadpool(frame, id, frame_body)
                        await ws.send_json({"type": "result", **result})
                    elif kind == "finish":
                        result = await run_in_threadpool(finish, id)
                        await ws.send_json({"type": "summary", **result})
                        await ws.close()
                        break
                    else:
                        raise HTTPException(422, "未知消息类型")
                except HTTPException as error:
                    await ws.send_json(
                        {"type": "error", "status": error.status_code, "detail": error.detail}
                    )
                except (ValidationError, ValueError):
                    await ws.send_json(
                        {"type": "error", "status": 422, "detail": "帧输入格式不正确"}
                    )
        except (WebSocketDisconnect, RuntimeError):
            pass

    web = ROOT / "web"
    if web.is_dir() and (web / "index.html").is_file():
        app.mount("/", StaticFiles(directory=web, html=True), name="web")
    else:

        @app.get("/")
        def root():
            return {
                "name": "FitMirror",
                "docs": "/docs",
                "health": "/api/health",
                "message": "服务端已运行；本地Web界面位于Server/web",
            }

    return app


app = create_app()
