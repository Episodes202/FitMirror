import base64
import binascii
from contextlib import contextmanager
import math
from pathlib import Path
import statistics
import threading
import time
import uuid
from fastapi import HTTPException
from .config import (
    MAX_ACTIVE_SESSIONS,
    MAX_DURATION_SECONDS,
    MAX_FRAMES,
    MAX_IMAGE_BYTES,
    METHOD_VERSION,
    SESSION_IDLE_SECONDS,
)
from .pose import PoseEstimator, model_status
from .storage import now_ms


class Runtime:
    def __init__(self, record, parameters=None):
        from .analysis.engine import AnalysisEngine

        self.record = record
        self.engine = AnalysisEngine(
            exercise=record["exercise"],
            view=record["view"],
            target_seconds=record["target_seconds"],
            target_reps=record["target_reps"],
            parameters=parameters,
        )
        self.lock = threading.Lock()
        self.pose = None
        self.last_seen = time.monotonic()
        self.last_frame = -1
        self.last_timestamp = -1
        self.first_timestamp = None
        self.latencies = []
        self.started_processing = None
        self.processed_frames = 0
        self.dropped_frames = 0
        self.last_result = None
        self.display_telemetry = {}
        self.frame_ids = set()

    def close(self):
        if self.pose is not None:
            self.pose.close()
            self.pose = None


class SessionService:
    def __init__(self, repo):
        self.repo = repo
        self.runtimes = {}
        self.guard = threading.RLock()

    def recover(self):
        # Recovery happens in ASGI startup, never merely from importing the app
        # in an isolated test/benchmark process.
        repo = self.repo
        # A crashed video job may leave an upload behind. This directory is exclusively
        # used for our NamedTemporaryFile uploads; delete them before accepting requests.
        temporary = repo.directory / "temporary"
        if temporary.is_dir():
            for candidate in temporary.glob("tmp*"):
                if candidate.is_file() or candidate.is_symlink():
                    candidate.unlink(missing_ok=True)
        # Unfinished sessions cannot recover filter/FSM state after a restart.
        for record in repo.list("session"):
            if record["status"] in ("active", "processing"):
                record.update(
                    status="interrupted",
                    interruption_reason="服务重新启动，请开始新一轮训练",
                    finished_at=now_ms(),
                )
                repo.save("session", record)

    def get(self, id, owner="local"):
        record = self.repo.get("session", id, owner)
        if record is None:
            raise HTTPException(404, "训练记录不存在")
        return record

    def runtime(self, id, owner="local"):
        self.get(id, owner)
        runtime = self.runtimes.get(id)
        if not runtime or runtime.record["status"] not in ("active", "processing"):
            raise HTTPException(409, "本轮训练已结束或已中断，请创建新会话")
        return runtime

    @contextmanager
    def access(self, id, owner="local"):
        runtime = self.runtime(id, owner)
        if not runtime.lock.acquire(blocking=False):
            runtime.dropped_frames += 1
            raise HTTPException(429, "上一帧仍在处理，请等待结果后发送下一帧")
        try:
            if runtime.record["status"] not in ("active", "processing"):
                raise HTTPException(409, "本轮训练已结束")
            runtime.last_seen = time.monotonic()
            yield runtime
        finally:
            runtime.lock.release()

    def create(self, request, owner="local"):
        profile = self.repo.profile(owner)
        if request.source != "demo" and not profile["consent"]:
            raise HTTPException(403, "请先确认本地摄像头和视频分析授权")
        parameters = None
        calibration = None
        if request.calibration_id:
            calibration = self.repo.get("calibration", request.calibration_id, owner)
            if not calibration or calibration.get("status") != "valid":
                raise HTTPException(422, "校准不存在或未通过质量检查")
            if calibration.get("method_version") != METHOD_VERSION:
                raise HTTPException(422, "校准方法版本已失效，请重新校准或使用通用参数")
            if (calibration["exercise"], calibration["view"]) != (request.exercise, request.view):
                raise HTTPException(422, "校准动作和机位不匹配")
            parameters = {**calibration["parameters"], "version": calibration["version"]}
        if request.baseline_session_id:
            baseline = self.get(request.baseline_session_id, owner)
            if baseline["status"] != "finished":
                raise HTTPException(422, "复测基线必须是已完成的训练")
            if (baseline["exercise"], baseline["view"]) != (request.exercise, request.view):
                raise HTTPException(422, "复测需保持相同动作和机位")
        with self.guard:
            self.expire()
            if len(self.runtimes) >= MAX_ACTIVE_SESSIONS:
                raise HTTPException(429, "活动会话数量已满，请结束已有训练")
            record = {
                **request.model_dump(),
                "id": uuid.uuid4().hex,
                "owner": owner,
                "created_at": now_ms(),
                "status": "active",
                "method_version": METHOD_VERSION,
                "calibration_version": calibration.get("version") if calibration else "generic-1.0",
                "synthetic": request.source == "demo",
                "summary": None,
                "feedback": [],
                "cycles": [],
                "state_log": [],
                "metrics": {},
                "comparison": None,
                "calibration_data": None,
            }
            runtime = Runtime(record, parameters)
            self.runtimes[record["id"]] = runtime
            return self.repo.save("session", record, owner)

    def expire(self):
        for id, runtime in list(self.runtimes.items()):
            if time.monotonic() - runtime.last_seen > SESSION_IDLE_SECONDS and runtime.lock.acquire(
                False
            ):
                try:
                    runtime.record.update(
                        status="interrupted",
                        finished_at=now_ms(),
                        interruption_reason="长时间无输入，训练已中断",
                    )
                    self.repo.save("session", runtime.record, runtime.record["owner"])
                    runtime.close()
                    self.runtimes.pop(id, None)
                finally:
                    runtime.lock.release()

    def decode(self, frame):
        import cv2
        import numpy as np

        encoded = frame["image_base64"]
        if encoded.startswith("data:"):
            encoded = encoded.split(",", 1)[-1]
        try:
            raw = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise HTTPException(422, "图像Base64格式无效")
        if len(raw) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "单帧图像过大，请缩小至640×480")
        if frame.get("image_format") == "rgba":
            expected = frame["width"] * frame["height"] * 4
            if len(raw) != expected:
                raise HTTPException(422, "RGBA数据长度与图像宽高不一致")
            image = cv2.cvtColor(
                np.frombuffer(raw, np.uint8).reshape(frame["height"], frame["width"], 4),
                cv2.COLOR_RGBA2BGR,
            )
        else:
            image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        if image is None or image.size == 0:
            raise HTTPException(422, "无法解码图像，请使用JPEG/PNG/RGBA")
        if image.shape[0] * image.shape[1] > 8_388_608:
            raise HTTPException(413, "图像分辨率过高")
        # Downsample while preserving aspect; features use actual post-decode dimensions.
        if max(image.shape[:2]) > 960:
            scale = 960 / max(image.shape[:2])
            image = cv2.resize(
                image,
                (max(1, round(image.shape[1] * scale)), max(1, round(image.shape[0] * scale))),
            )
        return image

    def process(self, runtime, frame, image=None, trusted=False):
        start = time.perf_counter()
        if runtime.processed_frames >= MAX_FRAMES:
            raise HTTPException(422, "已达到本轮帧数上限，请结束训练")
        if frame["frame_id"] <= runtime.last_frame or frame["timestamp"] <= runtime.last_timestamp:
            raise HTTPException(422, "帧编号和时间戳必须严格递增")
        if (
            runtime.first_timestamp is not None
            and frame["timestamp"] - runtime.first_timestamp > MAX_DURATION_SECONDS * 1000
        ):
            raise HTTPException(422, "单轮训练最多20分钟，请结束训练")
        if image is None and frame.get("image_base64") is not None:
            image = self.decode(frame)
        multi = False
        if image is not None:
            if image.shape[0] * image.shape[1] > 8_388_608:
                raise HTTPException(413, "视频画面分辨率过高")
            if max(image.shape[:2]) > 960:
                import cv2

                scale = 960 / max(image.shape[:2])
                image = cv2.resize(
                    image,
                    (max(1, round(image.shape[1] * scale)), max(1, round(image.shape[0] * scale))),
                )
            if runtime.record["synthetic"]:
                raise HTTPException(422, "合成演示会话不能混入真实视频")
            if runtime.pose is None:
                if not model_status()["available"]:
                    raise HTTPException(503, "姿态模型未安装，请先运行 scripts/download_model.py")
                try:
                    runtime.pose = PoseEstimator()
                except Exception as error:
                    raise HTTPException(
                        503, f"本地姿态模型初始化失败：{type(error).__name__}"
                    ) from error
            points = runtime.pose.estimate(image, frame["timestamp"])
            multi = runtime.pose.multiple_people
            frame = {
                **frame,
                "landmarks": points,
                "width": image.shape[1],
                "height": image.shape[0],
            }
        elif not runtime.record["synthetic"] and not trusted:
            raise HTTPException(422, "真实训练必须上传摄像头图像；关键点输入仅用于显式合成演示")
        frame.pop("image_base64", None)
        frame.pop("image_format", None)
        if runtime.started_processing is None:
            runtime.started_processing = time.perf_counter()
        runtime.first_timestamp = (
            runtime.first_timestamp if runtime.first_timestamp is not None else frame["timestamp"]
        )
        frame["synthetic"] = runtime.record["synthetic"]
        result = runtime.engine.process_frame(frame)
        if multi:
            result["quality"] = {
                "valid": False,
                "score": 0,
                "reason": "检测到多人，请保持单人训练并完整入镜",
            }
            result["status"] = "unassessable"
        elapsed = (time.perf_counter() - start) * 1000
        runtime.latencies.append(elapsed)
        runtime.last_frame = frame["frame_id"]
        runtime.last_timestamp = frame["timestamp"]
        runtime.processed_frames += 1
        runtime.frame_ids.add(frame["frame_id"])
        runtime.last_seen = time.monotonic()
        result.update(
            session_id=runtime.record["id"],
            frame_id=frame["frame_id"],
            timestamp=frame["timestamp"],
            exercise=runtime.record["exercise"],
            view=runtime.record["view"],
            landmarks=frame.get("landmarks", []),
            method_version=runtime.record["method_version"],
            calibration_version=runtime.record["calibration_version"],
            processing_ms=round(elapsed, 3),
            synthetic=runtime.record["synthetic"],
        )
        runtime.last_result = result
        return result

    def finish(self, runtime):
        analysis = runtime.engine.finish()
        runtime.record.update(analysis)
        summary = runtime.record.setdefault("summary", {})
        latencies = sorted(runtime.latencies)
        mean = statistics.mean(latencies) if latencies else 0
        summary["input_sample_fps"] = (
            round(runtime.processed_frames / max(summary.get("duration_seconds", 0), 0.001), 2)
            if runtime.processed_frames
            else 0
        )
        summary.update(
            target_reps=runtime.record["target_reps"],
            target_seconds=runtime.record["target_seconds"],
            average_latency_ms=round(mean, 3),
            p95_latency_ms=round(latencies[max(0, math.ceil(len(latencies) * 0.95) - 1)], 3)
            if latencies
            else 0,
            fps=round(1000 / mean, 2) if mean else 0,
            processing_seconds=round(sum(latencies) / 1000, 4),
            processed_frames=runtime.processed_frames,
            dropped_frames=runtime.dropped_frames,
            latency_scope="server_processing_including_pose_inference; excludes network/display",
            synthetic=runtime.record["synthetic"],
        )
        display = sorted(v["capture_to_display_ms"] for v in runtime.display_telemetry.values())
        summary.update(
            average_display_latency_ms=round(statistics.mean(display), 3) if display else None,
            p95_display_latency_ms=round(display[max(0, math.ceil(len(display) * 0.95) - 1)], 3)
            if display
            else None,
            display_samples=len(display),
            display_latency_source="client_measured_capture_to_render",
            client_dropped_frames=max(
                (v.get("dropped_frames") or 0 for v in runtime.display_telemetry.values()),
                default=0,
            ),
        )
        if runtime.record["exercise"] != "plank":
            summary["target_achieved"] = summary.get("reps", 0) >= runtime.record["target_reps"]
        else:
            summary["target_achieved"] = (
                summary.get("hold_seconds", 0) >= runtime.record["target_seconds"]
            )
        if hasattr(runtime.engine, "calibration_data"):
            runtime.record["calibration_data"] = runtime.engine.calibration_data()
            if isinstance(runtime.record["calibration_data"], dict):
                runtime.record["calibration_data"]["synthetic"] = runtime.record["synthetic"]
        runtime.record.update(status="finished", finished_at=now_ms())
        runtime.record["comparison"] = self.compare(runtime.record)
        runtime.close()
        self.repo.save("session", runtime.record, runtime.record["owner"])
        with self.guard:
            self.runtimes.pop(runtime.record["id"], None)
        return runtime.record

    def compare(self, report):
        baseline_id = report.get("baseline_session_id")
        if not baseline_id:
            return None
        baseline = self.repo.get("session", baseline_id, report["owner"])
        comparison = {
            "baseline_session_id": baseline_id,
            "comparable": False,
            "reason": "",
            "metrics": [],
        }
        if not baseline:
            comparison["reason"] = "基线记录已删除"
            return comparison
        checks = [
            ("exercise", "动作"),
            ("view", "机位"),
            ("method_version", "方法版本"),
            ("calibration_version", "校准版本"),
            ("synthetic", "真实/合成来源"),
        ]
        mismatch = [name for key, name in checks if baseline.get(key) != report.get(key)]
        if report["exercise"] == "plank" and baseline["target_seconds"] != report["target_seconds"]:
            mismatch.append("目标时长")
        if report["exercise"] != "plank" and baseline["target_reps"] != report["target_reps"]:
            mismatch.append("目标次数")
        if mismatch:
            comparison["reason"] = "无法直接比较：" + "、".join(mismatch) + "不一致"
            return comparison
        if not baseline.get("summary", {}).get("valid_frames") or not report.get("summary", {}).get(
            "valid_frames"
        ):
            comparison["reason"] = "有效姿态数据不足，不能判断改善"
            return comparison
        if report["exercise"] != "plank" and (
            baseline["summary"].get("reps", 0) < 1 or report["summary"].get("reps", 0) < 1
        ):
            comparison["reason"] = "至少一轮没有完整动作周期，不能推断目标偏差是否改善"
            return comparison
        if report["exercise"] == "plank" and (
            baseline["summary"].get("duration_seconds", 0) < 1
            or report["summary"].get("duration_seconds", 0) < 1
        ):
            comparison["reason"] = "保持片段不足1秒，没有可比较的时间窗"
            return comparison
        comparison.update(
            comparable=True,
            reason="同一匿名用户、动作、机位与版本的描述性比较；变化不等于反馈的因果效果",
        )
        for key, name, unit, lower in [
            ("reps", "完整次数", "次", False),
            ("partial_reps", "半程尝试", "次", True),
            ("hold_seconds", "有效保持", "秒", False),
            ("coverage", "可评价覆盖率", "比例", False),
        ]:
            before = baseline["summary"].get(key)
            after = report["summary"].get(key)
            if isinstance(before, (int, float)) and isinstance(after, (int, float)):
                delta = round(after - before, 4)
                comparison["metrics"].append(
                    {
                        "key": key,
                        "name": name,
                        "before": before,
                        "after": after,
                        "delta": delta,
                        "improved": delta < 0 if lower else delta > 0,
                        "unit": unit,
                    }
                )
        # Fixed continuous metrics remain comparable when an error label disappears.
        from .analysis.knowledge import BY_LABEL

        seen = set()
        for issue in baseline.get("feedback", []):
            label = issue.get("label")
            if label in seen or label not in BY_LABEL:
                continue
            seen.add(label)
            rule = BY_LABEL[label]
            key = rule["retest_metric"]

            def value(record):
                metric = record.get("metrics", {}).get(key)
                if isinstance(metric, dict):
                    # Signed sag is negative. Other tracked severities increase upwards.
                    return metric.get("min" if "sag" in label else "max")
                return metric

            before, after = value(baseline), value(report)
            if not isinstance(before, (int, float)) or not isinstance(after, (int, float)):
                continue
            if label == "plank_duration":
                improved = after > before
            elif "sag" in label:
                improved = after > before
            else:
                improved = after < before
            comparison["metrics"].append(
                {
                    "key": key,
                    "label": label,
                    "name": rule["title"],
                    "before": round(before, 5),
                    "after": round(after, 5),
                    "delta": round(after - before, 5),
                    "improved": improved,
                    "unit": rule.get("unit", ""),
                    "target_label_present_after": label
                    in report.get("summary", {}).get("posture_labels", []),
                }
            )
        return comparison

    def delete(self, id, owner="local"):
        self.get(id, owner)
        runtime = self.runtimes.get(id)
        if runtime:
            if not runtime.lock.acquire(False):
                raise HTTPException(409, "训练正在处理，请稍后删除")
            try:
                runtime.record["status"] = "deleted"
                runtime.close()
                self.runtimes.pop(id, None)
            finally:
                runtime.lock.release()
        self.repo.delete("session", id, owner)
        return {"deleted": True}
