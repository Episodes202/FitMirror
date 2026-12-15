"""Optional multi-user backup and ranking, with no pose inference dependencies.

Run `python -m fitmirror.cloud_app` or `./start-cloud.sh` from Server.
Legacy single-user analysis endpoints are deliberately absent from this app.
"""

import os
from pathlib import Path
import secrets
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from .config import ALLOWED_ORIGINS, API_TOKEN, DATA_DIR
from .cloud.router import CloudBodyLimitMiddleware, cloud_router


def create_cloud_app(data_dir=None):
    app = FastAPI(title="FitMirror Optional Cloud", version="1.0.0")
    router, repository = cloud_router(Path(data_dir) if data_dir else DATA_DIR)
    app.state.cloud_repository = repository
    app.include_router(router)
    app.add_middleware(CloudBodyLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-FitMirror-Cloud-Key"],
    )

    @app.middleware("http")
    async def boundary(request: Request, call_next):
        if request.url.path.startswith("/api/"):
            origin = request.headers.get("origin")
            if origin is not None and origin not in ALLOWED_ORIGINS:
                return JSONResponse(
                    {"detail": "不允许的网页来源，请使用受信任的客户端"}, status_code=403
                )
            if API_TOKEN and request.method != "OPTIONS" and request.url.path != "/api/health":
                received = request.headers.get("authorization", "").removeprefix("Bearer ")
                if not secrets.compare_digest(received.encode(), API_TOKEN.encode()):
                    return JSONResponse({"detail": "连接密钥不正确"}, status_code=401)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.get("/api/health")
    def health():
        return {
            "status": "ok",
            "version": "1.0.0",
            "mode": "cloud_only",
            "capabilities": {
                "backup": True,
                "restore": True,
                "leaderboard": True,
                "pose_inference": False,
            },
            "privacy": "仅在用户主动连接后接收数值备份；不接收原始视频、图片或连接凭证",
        }

    @app.get("/")
    def index():
        return {
            "service": "FitMirror Optional Cloud",
            "mode": "cloud_only",
            "docs": "/docs",
            "notice": "训练在小程序本地进行；本服务仅提供自选云备份与排行。",
        }

    return app


app = create_cloud_app()

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "fitmirror.cloud_app:app",
        host=os.environ.get("HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "8000")),
        workers=1,
        ws="none",
        limit_concurrency=64,
        timeout_keep_alive=5,
    )
