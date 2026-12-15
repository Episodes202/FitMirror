"""Small SQLite repository. Each request uses its own connection; writes are atomic."""

import json
import sqlite3
from contextlib import contextmanager, closing
import time
import uuid
from .config import DATA_DIR, DEFAULT_SETTINGS


def now_ms():
    return int(time.time() * 1000)


class Repository:
    def __init__(self, directory=None):
        self.directory = directory or DATA_DIR
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / "fitmirror.sqlite3"
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute(
                "CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, created_at INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind,id))"
            )
            db.execute(
                "CREATE INDEX IF NOT EXISTS records_owner ON records(kind,owner,created_at DESC)"
            )

    @contextmanager
    def connect(self):
        """Commit or roll back, then release the SQLite handle immediately."""
        with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
            db.execute("PRAGMA secure_delete=ON")
            db.row_factory = sqlite3.Row
            yield db

    def save(self, kind, record, owner="local"):
        with self.connect() as db:
            db.execute(
                "INSERT INTO records VALUES (?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body",
                (
                    kind,
                    record["id"],
                    owner,
                    record.get("created_at", now_ms()),
                    json.dumps(record, ensure_ascii=False, allow_nan=False),
                ),
            )
        return record

    def get(self, kind, id, owner="local"):
        with self.connect() as db:
            row = db.execute(
                "SELECT body FROM records WHERE kind=? AND id=? AND owner=?", (kind, id, owner)
            ).fetchone()
        return json.loads(row["body"]) if row else None

    def list(self, kind, owner="local", limit=10000):
        with self.connect() as db:
            rows = db.execute(
                "SELECT body FROM records WHERE kind=? AND owner=? ORDER BY created_at DESC LIMIT ?",
                (kind, owner, limit),
            ).fetchall()
        return [json.loads(row["body"]) for row in rows]

    def delete(self, kind, id, owner="local"):
        with self.connect() as db:
            return (
                db.execute(
                    "DELETE FROM records WHERE kind=? AND id=? AND owner=?", (kind, id, owner)
                ).rowcount
                > 0
            )

    def delete_owner(self, owner="local"):
        with self.connect() as db:
            db.execute("DELETE FROM records WHERE owner=?", (owner,))
        with self.connect() as db:
            db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            db.execute("VACUUM")

    def profile(self, owner="local"):
        p = self.get("profile", owner, owner)
        if not p:
            p = self.save(
                "profile",
                {
                    "id": owner,
                    "nickname": "训练者",
                    "consent": False,
                    "retain_video": False,
                    "created_at": now_ms(),
                },
                owner,
            )
        return p

    def settings(self, owner="local"):
        return {**DEFAULT_SETTINGS, **(self.get("settings", owner, owner) or {}), "id": owner}
