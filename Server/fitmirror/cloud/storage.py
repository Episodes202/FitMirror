"""Transactional, isolated multi-user storage; only hashes of recovery keys persist."""

import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
from contextlib import contextmanager, closing
import time
import uuid
from fastapi import HTTPException

NOTICE = "本地设备上报的训练记录，未经竞技认证；不作为防作弊或健康水平证明。"
ZERO = {"total_sessions": 0, "total_reps": 0, "total_hold_seconds": 0.0}


def now():
    return int(time.time() * 1000)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def encode(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    )


class CloudRepository:
    def __init__(self, directory):
        Path(directory).mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = Path(directory) / "cloud.sqlite3"
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("""CREATE TABLE IF NOT EXISTS cloud_users (
                id TEXT PRIMARY KEY,key_hash TEXT NOT NULL UNIQUE,public_id TEXT NOT NULL UNIQUE,
                nickname TEXT NOT NULL,display_name TEXT NOT NULL,opted_in INTEGER NOT NULL DEFAULT 0,
                revision INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
                snapshot TEXT,sessions INTEGER NOT NULL DEFAULT 0,reps INTEGER NOT NULL DEFAULT 0,
                hold_seconds REAL NOT NULL DEFAULT 0)""")
            db.execute("""CREATE TABLE IF NOT EXISTS cloud_requests (
                user_id TEXT NOT NULL,request_id TEXT NOT NULL,body_hash TEXT NOT NULL,response TEXT NOT NULL,
                created_at INTEGER NOT NULL,PRIMARY KEY(user_id,request_id),
                FOREIGN KEY(user_id) REFERENCES cloud_users(id) ON DELETE CASCADE)""")
        os.chmod(self.path, 0o600)

    @contextmanager
    def connect(self):
        """Commit or roll back, then release the SQLite handle immediately."""
        with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("PRAGMA secure_delete=ON")
            yield db

    def create(self, nickname):
        key = "fm_" + secrets.token_urlsafe(32)
        uid = uuid.uuid4().hex
        timestamp = now()
        with self.connect() as db:
            db.execute(
                "INSERT INTO cloud_users (id,key_hash,public_id,nickname,display_name,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
                (uid, digest(key), uuid.uuid4().hex, nickname, nickname, timestamp, timestamp),
            )
        return {
            **self.me(uid),
            "recovery_key": key,
            "key_notice": "请将恢复密钥保存在安全位置；服务端只存摘要，密钥丢失无法找回。",
        }

    def authenticate(self, key):
        if not key or len(key) < 40 or len(key) > 100:
            raise HTTPException(
                401, {"code": "cloud_auth_required", "message": "请连接云身份或输入正确的恢复密钥"}
            )
        with self.connect() as db:
            row = db.execute(
                "SELECT id FROM cloud_users WHERE key_hash=?", (digest(key),)
            ).fetchone()
        if not row:
            raise HTTPException(
                401, {"code": "cloud_auth_invalid", "message": "恢复密钥无效或云身份已删除"}
            )
        return row["id"]

    def user(self, db, uid):
        row = db.execute(
            "SELECT id,public_id,nickname,display_name,opted_in,revision,created_at,updated_at,sessions,reps,hold_seconds FROM cloud_users WHERE id=?",
            (uid,),
        ).fetchone()
        if not row:
            raise HTTPException(401, {"code": "cloud_auth_invalid", "message": "云身份已删除"})
        return row

    def me(self, uid):
        with self.connect() as db:
            row = self.user(db, uid)
        return {
            "user_id": row["id"],
            "nickname": row["nickname"],
            "display_name": row["display_name"],
            "revision": row["revision"],
            "leaderboard_opt_in": bool(row["opted_in"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "totals": {
                "total_sessions": row["sessions"],
                "total_reps": row["reps"],
                "total_hold_seconds": row["hold_seconds"],
            },
            "verification": "self_reported",
            "notice": NOTICE,
        }

    def backup(self, uid):
        with self.connect() as db:
            # One SELECT is a consistent SQLite snapshot even during a concurrent upload.
            row = db.execute(
                "SELECT revision,updated_at,snapshot FROM cloud_users WHERE id=?", (uid,)
            ).fetchone()
            if not row:
                raise HTTPException(401, {"code": "cloud_auth_invalid", "message": "云身份已删除"})
            snapshot = row["snapshot"]
        return {
            "revision": row["revision"],
            "snapshot": json.loads(snapshot) if snapshot is not None else None,
            "updated_at": row["updated_at"],
            "protocol": "full_snapshot_replace",
        }

    def mutate(self, uid, body, operation, totals=None):
        body_hash = digest(encode({"operation": operation, **body}))
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            user = self.user(db, uid)
            old = db.execute(
                "SELECT body_hash,response FROM cloud_requests WHERE user_id=? AND request_id=?",
                (uid, body["request_id"]),
            ).fetchone()
            if old:
                if not secrets.compare_digest(old["body_hash"], body_hash):
                    raise HTTPException(
                        409, {"code": "request_id_reused", "message": "request_id已用于不同内容"}
                    )
                return json.loads(old["response"])
            if user["revision"] != body["base_revision"]:
                raise HTTPException(
                    409,
                    {
                        "code": "revision_conflict",
                        "revision": user["revision"],
                        "message": "云端已有更新，请先下载并合并后重试",
                    },
                )
            revision = user["revision"] + 1
            timestamp = now()
            if operation == "backup":
                snapshot = body["snapshot"]
                count = len(snapshot["sessions"])
                db.execute(
                    "UPDATE cloud_users SET snapshot=?,revision=?,updated_at=?,sessions=?,reps=?,hold_seconds=? WHERE id=?",
                    (
                        encode(snapshot),
                        revision,
                        timestamp,
                        totals["total_sessions"],
                        totals["total_reps"],
                        totals["total_hold_seconds"],
                        uid,
                    ),
                )
                response = {
                    "revision": revision,
                    "updated_at": timestamp,
                    "session_count": count,
                    "calibration_count": len(snapshot["calibrations"]),
                    "totals": totals,
                    "protocol": "full_snapshot_replace",
                    "verification": "self_reported",
                }
            else:
                db.execute(
                    "UPDATE cloud_users SET snapshot=NULL,revision=?,updated_at=?,sessions=0,reps=0,hold_seconds=0,opted_in=0,nickname=?,display_name=? WHERE id=?",
                    (revision, timestamp, "训练者", "训练者", uid),
                )
                db.execute("DELETE FROM cloud_requests WHERE user_id=?", (uid,))
                response = {
                    "deleted": True,
                    "revision": revision,
                    "updated_at": timestamp,
                    "leaderboard_opt_in": False,
                    "identity_retained": True,
                    "message": "云备份及公开排行资料已删除；仅保留恢复身份和删除版本，防止旧设备覆盖。",
                }
            db.execute(
                "INSERT INTO cloud_requests VALUES (?,?,?,?,?)",
                (uid, body["request_id"], body_hash, encode(response), timestamp),
            )
            # Bound dedup state. Older retries will fail CAS rather than create duplicate totals.
            db.execute(
                "DELETE FROM cloud_requests WHERE user_id=? AND request_id NOT IN (SELECT request_id FROM cloud_requests WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 256)",
                (uid, uid),
            )
        if operation == "clear":
            self.checkpoint()
        return response

    def opt_in(self, uid, opt_in, display_name):
        with self.connect() as db:
            user = self.user(db, uid)
            name = display_name or user["display_name"]
            # Withdrawing erases the public display name instead of retaining it in a hidden row.
            if not opt_in:
                name = user["nickname"]
            db.execute(
                "UPDATE cloud_users SET opted_in=?,display_name=?,updated_at=? WHERE id=?",
                (int(opt_in), name, now(), uid),
            )
        return self.me(uid)

    def leaderboard(self, metric, limit, uid=None):
        field = {"sessions": "sessions", "reps": "reps", "hold_seconds": "hold_seconds"}[metric]
        with self.connect() as db:
            rows = db.execute(
                f"SELECT id,public_id,display_name,sessions,reps,hold_seconds,updated_at FROM cloud_users WHERE opted_in=1 ORDER BY {field} DESC,public_id ASC LIMIT ?",
                (limit,),
            ).fetchall()
        items = [
            {
                "rank": i + 1,
                "public_id": r["public_id"],
                "display_name": r["display_name"],
                "score": r[field],
                "total_sessions": r["sessions"],
                "total_reps": r["reps"],
                "total_hold_seconds": r["hold_seconds"],
                "updated_at": r["updated_at"],
                "is_me": r["id"] == uid,
            }
            for i, r in enumerate(rows)
        ]
        return {
            "metric": metric,
            "items": items,
            "verification": "self_reported",
            "scope": "current_backup_completed_training",
            "notice": NOTICE,
        }

    def delete_identity(self, uid):
        with self.connect() as db:
            self.user(db, uid)
            db.execute("DELETE FROM cloud_users WHERE id=?", (uid,))
        self.checkpoint()
        return {"deleted": True, "identity_deleted": True, "recovery_key_revoked": True}

    def checkpoint(self):
        with self.connect() as db:
            db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
