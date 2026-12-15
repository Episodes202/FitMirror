from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class SessionCreate(StrictModel):
    exercise: Literal["squat", "pushup", "plank"]
    view: Literal["side", "front"] = "side"
    target_reps: int = Field(5, ge=1, le=100)
    target_seconds: int = Field(30, ge=5, le=1200)
    source: Literal["camera", "demo", "video"] = "camera"
    calibration_id: str | None = None
    baseline_session_id: str | None = None
    purpose: Literal["training", "calibration"] = "training"
    calibration_stage: Literal["standing", "motion", "hold"] | None = None

    @model_validator(mode="after")
    def supported_view(self):
        if self.view == "front" and self.exercise != "squat":
            raise ValueError("俯卧撑和平板支撑只支持侧面机位")
        return self


class Landmark(StrictModel):
    x: float = Field(ge=-5, le=5)
    y: float = Field(ge=-5, le=5)
    z: float = Field(0, ge=-10, le=10)
    visibility: float = Field(1, ge=0, le=1)
    presence: float | None = Field(None, ge=0, le=1)


class FrameInput(StrictModel):
    frame_id: int = Field(ge=0)
    timestamp: float = Field(ge=0, le=1e16)
    width: int = Field(640, ge=1, le=4096)
    height: int = Field(480, ge=1, le=4096)
    landmarks: list[Landmark] | None = Field(None, max_length=33)
    image_base64: str | None = Field(None, max_length=16777216)
    image_format: Literal["jpeg", "png", "rgba"] = "jpeg"
    synthetic: bool | None = None
    scenario: str | None = Field(None, max_length=40)

    @model_validator(mode="after")
    def input_source(self):
        if (self.landmarks is None) == (self.image_base64 is None):
            raise ValueError("请提供 image_base64 或 landmarks 中的一项")
        if self.landmarks and len(self.landmarks) != 33:
            raise ValueError("MediaPipe输入必须包含33个关键点或空数组")
        if self.width * self.height > 8_388_608:
            raise ValueError("图像分辨率过高")
        return self


class DemoInput(StrictModel):
    scenario: Literal[
        "standard",
        "errors",
        "interruption",
        "half",
        "mixed",
        "bottom_jitter",
        "pause",
        "calibration_standing",
        "calibration_cycles",
        "calibration_hold",
        "plank_high",
        "plank_sag",
    ] = "standard"
    speed: float = Field(1.0, ge=0.25, le=3)


class CalibrationInput(StrictModel):
    exercise: Literal["squat", "pushup", "plank"]
    view: Literal["side", "front"] = "side"
    session_ids: list[str] = Field(default_factory=list, max_length=12)
    standing_seconds: float = Field(3, ge=0, le=1200)
    hold_seconds: float = Field(10, ge=0, le=1200)


class ProfilePatch(StrictModel):
    nickname: str | None = Field(None, min_length=1, max_length=40)
    consent: bool | None = None
    retain_video: bool | None = None


class SettingsPatch(StrictModel):
    voice_enabled: bool | None = None
    mirror: bool | None = None
    reminder_seconds: int | None = Field(None, ge=5, le=300)
    target_reps: int | None = Field(None, ge=1, le=100)
    target_seconds: int | None = Field(None, ge=5, le=1200)
    active_calibration_id: str | None = None


class TelemetryInput(StrictModel):
    frame_id: int = Field(ge=0)
    capture_to_display_ms: float = Field(ge=0, le=600000)
    transport_ms: float | None = Field(None, ge=0, le=600000)
    dropped_frames: int | None = Field(None, ge=0, le=1000000)
