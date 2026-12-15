"""Evidence-based, bounded personal calibration with explicit fallbacks."""

from datetime import datetime, timezone
import hashlib
import json
import statistics

from .engine import KNEE_INWARD, METHOD_VERSION, bounds_for, defaults_for


def calibrate(exercise, view, sessions):
    if (
        exercise not in ("squat", "pushup", "plank")
        or view not in ("side", "front")
        or (exercise != "squat" and view != "side")
    ):
        raise ValueError("unsupported_exercise_or_view")
    generic, bounds = defaults_for(exercise), bounds_for(exercise)
    evidence = [dict(s.get("calibration_data") or {}) for s in sessions]
    fingerprint = hashlib.sha256(
        json.dumps(
            {"exercise": exercise, "view": view, "evidence": evidence}, sort_keys=True
        ).encode()
    ).hexdigest()[:12]
    version = "cal-1.0-" + fingerprint
    result = {
        "exercise": exercise,
        "view": view,
        "status": "fallback",
        "parameters": dict(generic),
        "generic_parameters": generic,
        "adjustments": {},
        "bounds": {k: list(v) for k, v in bounds.items()},
        "reason": "缺少可靠的校准证据，继续使用通用参数",
        "version": version,
        "review_status": "provisional",
        "method_version": METHOD_VERSION,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "source_session_ids": [s.get("id") for s in sessions],
        "fixed_boundaries": {
            "hip_sag": -0.065,
            "hips_high": 0.065,
            "knee_inward": KNEE_INWARD,
            "trunk_tilt": 45.0,
        },
        "evidence": {"standing_seconds": 0.0, "stable_hold_seconds": 0.0, "complete_cycles": 0},
        "alpha": 0.25,
    }
    result["parameters"]["version"] = "generic-1.0"
    if not sessions:
        return result
    if any(
        e.get("synthetic") or s.get("source") == "demo" or s.get("summary", {}).get("synthetic")
        for s, e in zip(sessions, evidence)
    ):
        result["reason"] = "合成演示数据仅验证流程，不能作为真实个人校准；已回退通用参数"
        result["synthetic"] = True
        return result
    if any(e.get("evidence_source") != "server_landmark_analysis" for e in evidence):
        result["reason"] = "缺少服务端关键点证据，填写秒数不能替代实际采集"
        return result
    if any(e.get("coverage", 0) < 0.90 for e in evidence):
        result["reason"] = "校准片段可评价覆盖率不足90%，请重新采集"
        return result
    if any(e.get("posture_labels") for e in evidence):
        result["reason"] = "校准片段存在姿态偏差，不能用错误历史放宽规范边界"
        return result
    standing, motion, hold = [], [], []
    for session, data in zip(sessions, evidence):
        stage = session.get("calibration_stage")
        if stage == "standing":
            standing.append(data)
        elif stage in ("motion", "cycles"):
            motion.append(data)
        elif stage == "hold":
            hold.append(data)
        else:
            # Imported server reports may precede stage metadata; require actual evidence.
            if data.get("standing_seconds", 0) >= 3:
                standing.append(data)
            if data.get("cycle_min_angles"):
                motion.append(data)
            if data.get("stable_hold_seconds", 0) >= 10:
                hold.append(data)
    if any(d.get("exercise") != exercise or d.get("view") != view for d in motion + hold):
        result["reason"] = "动作或机位与校准目标不一致，已回退通用参数"
        return result
    standing_duration = max([d.get("standing_seconds", 0) for d in standing] or [0])
    hold_duration = max([d.get("stable_hold_seconds", 0) for d in hold] or [0])
    angles = [a for d in motion for a in d.get("cycle_min_angles", [])]
    result["evidence"] = {
        "standing_seconds": standing_duration,
        "stable_hold_seconds": hold_duration,
        "complete_cycles": len(angles),
    }
    missing = []
    if standing_duration < 3:
        missing.append("连续自然站立至少3秒")
    if exercise != "plank" and len(angles) < 3:
        missing.append("同机位至少3次完整校准动作")
    if hold_duration < 10:
        missing.append("连续标准起始姿态保持至少10秒")
    if missing:
        result["reason"] = "缺少实际证据：" + "、".join(missing)
        return result
    if len(angles) >= 3 and statistics.pstdev(angles) > 10.0:
        result["reason"] = "三次动作活动范围不一致（标准差超过10度），已回退通用参数"
        return result
    ready = [
        d["ready_angle_median"] for d in motion + hold if d.get("ready_angle_median") is not None
    ]
    stability = [d["stability_median"] for d in hold if d.get("stability_median") is not None]
    proposed = {
        "ready_angle": generic["ready_angle"]
        + 0.25 * ((statistics.median(ready) if ready else 175.0) - 175.0),
        "descent_angle": generic["descent_angle"]
        + 0.25 * ((statistics.median(ready) if ready else 175.0) - 175.0),
        "bottom_angle": generic["bottom_angle"]
        + 0.25 * ((statistics.median(angles) if angles else 85.0) - 85.0),
        "stability_tolerance": generic["stability_tolerance"]
        + 0.25 * ((statistics.median(stability) if stability else 0.004) - 0.004),
    }
    for name, value in proposed.items():
        low, high = bounds[name]
        result["parameters"][name] = round(max(low, min(high, value)), 5)
        result["adjustments"][name] = round(result["parameters"][name] - generic[name], 5)
    result["parameters"]["version"] = version
    result.update(
        status="valid", reason="已根据实际姿态证据完成有边界参数校准；严重姿态边界保持固定"
    )
    return result
