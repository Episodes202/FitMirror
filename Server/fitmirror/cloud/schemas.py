"""Bounded backup envelopes; training conclusions remain explicitly client-reported."""

import json
import math
import re
from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
SAFE_ID = r"^[A-Za-z0-9_.:-]{1,100}$"
SENSITIVE_KEYS = {
    "token",
    "recovery_key",
    "cloud_key",
    "authorization",
    "api_token",
    "image_base64",
    "video_base64",
    "image_data",
    "raw_video",
    "raw_frames",
    "video_path",
    "file_path",
    "filepath",
}


class Envelope(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


def display_name(value):
    value = value.strip()
    if not value or len(value) > 24 or any(ord(c) < 32 or c in "<>\u202e\u202d" for c in value):
        raise ValueError("昵称须为1–24个可显示字符")
    return value


class IdentityCreate(Envelope):
    nickname: str = "训练者"
    _name = field_validator("nickname")(display_name)


class IdentityRestore(Envelope):
    recovery_key: str = Field(min_length=40, max_length=100)


class RankingPatch(Envelope):
    opt_in: bool = Field(strict=True)
    display_name: str | None = None

    @field_validator("display_name")
    @classmethod
    def name(cls, value):
        return display_name(value) if value is not None else value


class Summary(BaseModel):
    model_config = ConfigDict(extra="allow", allow_inf_nan=False)
    reps: int = Field(ge=0, le=2000, strict=True)
    partial_reps: int = Field(ge=0, le=2000, strict=True)
    hold_seconds: float = Field(ge=0, le=1200, strict=True)
    duration_seconds: float = Field(ge=0, le=1200, strict=True)
    frames: int = Field(ge=0, le=72000, strict=True)
    valid_frames: int = Field(ge=0, le=72000, strict=True)

    @model_validator(mode="after")
    def coherent(self):
        if self.valid_frames > self.frames:
            raise ValueError("有效帧数不能超过总帧数")
        if self.hold_seconds > self.duration_seconds + 0.25:
            raise ValueError("有效保持不能超过片段时长")
        if self.reps > self.duration_seconds * 4 + 1:
            raise ValueError("次数超过单段时长允许的上传上限")
        if not self.valid_frames and (self.reps or self.hold_seconds):
            raise ValueError("无有效帧不能上报完成次数或有效保持")
        return self


class SessionRecord(BaseModel):
    model_config = ConfigDict(extra="allow", allow_inf_nan=False)
    id: str = Field(pattern=SAFE_ID)
    exercise: Literal["squat", "pushup", "plank"]
    view: Literal["side", "front"]
    status: Literal["active", "finished", "interrupted", "failed"]
    source: Literal["camera", "video", "demo", "local"]
    synthetic: bool = Field(strict=True)
    purpose: Literal["training", "calibration"]
    created_at: float = Field(ge=0, le=1e16, strict=True)
    summary: Summary | None = None

    @model_validator(mode="after")
    def coherent(self):
        if self.view == "front" and self.exercise != "squat":
            raise ValueError("机位与动作不匹配")
        if self.source == "demo" and not self.synthetic:
            raise ValueError("演示记录必须标记synthetic=true")
        if self.status == "finished" and self.summary is None:
            raise ValueError("已完成记录必须提供完整数值摘要")
        if self.summary:
            if self.exercise == "plank" and self.summary.reps:
                raise ValueError("平板支撑只按有效保持计时")
            if self.exercise != "plank" and self.summary.hold_seconds:
                raise ValueError("动态动作不能上报平板保持时长")
        return self


class CalibrationRecord(BaseModel):
    model_config = ConfigDict(extra="allow", allow_inf_nan=False)
    id: str = Field(pattern=SAFE_ID)
    status: Literal["valid", "fallback"]
    exercise: Literal["squat", "pushup", "plank"]
    view: Literal["side", "front"]


class Snapshot(Envelope):
    schema_version: Literal[1] = 1
    profile: dict[str, Any] = Field(default_factory=dict)
    settings: dict[str, Any] = Field(default_factory=dict)
    sessions: list[SessionRecord] = Field(default_factory=list, max_length=500)
    calibrations: list[CalibrationRecord] = Field(default_factory=list, max_length=100)
    created_at: float | None = Field(None, ge=0, le=1e16)
    updated_at: float | None = Field(None, ge=0, le=1e16)

    @model_validator(mode="after")
    def safe_snapshot(self):
        for records in (self.sessions, self.calibrations):
            if len({r.id for r in records}) != len(records):
                raise ValueError("快照内记录ID重复，请先去重")
        for record in self.sessions:
            if getattr(record, "capture", None) is not None:
                raise ValueError("采集文件与编号仅保存在本机")
        data = self.model_dump()
        count = 0

        def visit(value, depth=0):
            nonlocal count
            count += 1
            if count > 500000 or depth > 20:
                raise ValueError("快照嵌套或条目数量过多")
            if isinstance(value, dict):
                for key, item in value.items():
                    if str(key).lower() in SENSITIVE_KEYS:
                        raise ValueError("云备份不能包含恢复密钥、连接凭证或原始影像")
                    visit(item, depth + 1)
            elif isinstance(value, list):
                for item in value:
                    visit(item, depth + 1)
            elif isinstance(value, str):
                if len(value) > 50000:
                    raise ValueError("单个文本字段过长")
            elif isinstance(value, (int, float)) and not isinstance(value, bool):
                if not math.isfinite(value) or abs(value) > 1e16:
                    raise ValueError("快照数值必须有限且在范围内")
            elif value is not None and not isinstance(value, bool):
                raise ValueError("快照仅支持JSON类型")

        visit(data)
        if len(json.dumps(data, ensure_ascii=False, allow_nan=False).encode()) > MAX_SNAPSHOT_BYTES:
            raise ValueError("云快照不能超过8MB")
        return self


class RevisionMutation(Envelope):
    base_revision: int = Field(ge=0, le=1_000_000_000, strict=True)
    request_id: str = Field(pattern=SAFE_ID)


class BackupWrite(RevisionMutation):
    snapshot: Snapshot


def ranking_totals(snapshot):
    """Derived from the current snapshot, never incremented by repeated uploads."""
    totals = {"total_sessions": 0, "total_reps": 0, "total_hold_seconds": 0.0}
    for record in snapshot.sessions:
        summary = record.summary
        if (
            record.status != "finished"
            or record.synthetic
            or record.source == "demo"
            or record.purpose != "training"
            or not summary
            or summary.valid_frames == 0
            or summary.duration_seconds < 1
        ):
            continue
        # Stage metadata independently excludes a calibration mislabeled as training.
        if getattr(record, "calibration_stage", None):
            continue
        totals["total_sessions"] += 1
        if record.exercise == "plank":
            totals["total_hold_seconds"] += summary.hold_seconds
        else:
            totals["total_reps"] += summary.reps
    totals["total_hold_seconds"] = round(totals["total_hold_seconds"], 3)
    return totals
