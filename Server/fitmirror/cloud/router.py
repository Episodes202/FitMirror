"""Optional cloud API. Recovery keys authenticate users, never client owner fields."""

from collections import defaultdict, deque
import threading
import time
from typing import Literal
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from starlette.responses import JSONResponse
from .schemas import (
    BackupWrite,
    IdentityCreate,
    IdentityRestore,
    RankingPatch,
    RevisionMutation,
    ranking_totals,
)
from .storage import CloudRepository

MAX_REQUEST_BYTES = 9 * 1024 * 1024


class CloudBodyLimitMiddleware:
    """Bound cloud request bodies, including chunked requests without Content-Length."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] != "http"
            or not scope.get("path", "").startswith("/api/cloud/")
            or scope.get("method") not in ("POST", "PATCH", "DELETE")
        ):
            await self.app(scope, receive, send)
            return
        chunks = []
        size = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            size += len(chunk)
            if size > MAX_REQUEST_BYTES:
                response = JSONResponse(
                    {
                        "detail": {
                            "code": "cloud_body_too_large",
                            "message": "云请求不能超过9MB，快照内容最多8MB",
                        }
                    },
                    status_code=413,
                )
                await response(scope, receive, send)
                return
            chunks.append(chunk)
            if not message.get("more_body", False):
                break
        body = b"".join(chunks)
        sent = False

        async def replay():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            return await receive()

        await self.app(scope, replay, send)


def cloud_router(directory):
    repository = CloudRepository(directory)
    router = APIRouter(prefix="/api/cloud", tags=["Optional cloud backup"])
    create_attempts = defaultdict(deque)
    registration_lock = threading.Lock()

    def current_user(x_fitmirror_cloud_key: str | None = Header(None)):
        return repository.authenticate(x_fitmirror_cloud_key)

    @router.post("/identity", status_code=201)
    def identity(body: IdentityCreate, request: Request):
        ip = request.client.host if request.client else "local"
        with registration_lock:
            current = time.monotonic()
            attempts = create_attempts[ip]
            while attempts and current - attempts[0] > 60:
                attempts.popleft()
            if len(attempts) >= 30:
                raise HTTPException(
                    429,
                    {"code": "registration_rate_limit", "message": "创建身份过于频繁，请稍后重试"},
                )
            attempts.append(current)
        return repository.create(body.nickname)

    @router.post("/identity/restore")
    def restore(body: IdentityRestore):
        return repository.me(repository.authenticate(body.recovery_key))

    @router.get("/me")
    def me(uid: str = Depends(current_user)):
        return repository.me(uid)

    @router.get("/backup")
    def download(uid: str = Depends(current_user)):
        return repository.backup(uid)

    @router.post("/backup")
    def upload(body: BackupWrite, uid: str = Depends(current_user)):
        # An explicit null clears a setting/reference and must survive a round trip.
        # Exclude only fields the client omitted; injected defaults would create
        # spurious client-side conflicts when reports are compared by record ID.
        payload = body.model_dump(exclude_unset=True)
        # These are protocol defaults for a minimal/empty snapshot, not report fields.
        for name, value in (
            ("schema_version", 1),
            ("profile", {}),
            ("settings", {}),
            ("sessions", []),
            ("calibrations", []),
        ):
            payload["snapshot"].setdefault(name, value)
        return repository.mutate(uid, payload, "backup", ranking_totals(body.snapshot))

    @router.patch("/leaderboard/me")
    def opt_in(body: RankingPatch, uid: str = Depends(current_user)):
        return repository.opt_in(uid, body.opt_in, body.display_name)

    @router.get("/leaderboard")
    def leaderboard(
        metric: Literal["sessions", "reps", "hold_seconds"] = "sessions",
        limit: int = Query(50, ge=1, le=100),
        x_fitmirror_cloud_key: str | None = Header(None),
    ):
        uid = (
            repository.authenticate(x_fitmirror_cloud_key)
            if x_fitmirror_cloud_key is not None
            else None
        )
        return repository.leaderboard(metric, limit, uid)

    @router.delete("/data")
    def clear(body: RevisionMutation, uid: str = Depends(current_user)):
        return repository.mutate(uid, body.model_dump(), "clear")

    @router.delete("/identity")
    def delete(uid: str = Depends(current_user)):
        return repository.delete_identity(uid)

    return router, repository
