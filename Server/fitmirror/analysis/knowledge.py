"""Versioned engineering feedback rules. No coach approval is implied."""

RULE_VERSION = "rules-1.2-provisional"


def _rule(label, title, exercise, view, phase, part, metric, advice, unit="ratio", kind="posture"):
    return dict(
        label=label,
        title=title,
        exercise=exercise,
        view=view,
        phase=phase,
        body_part=part,
        evidence=metric,
        advice=advice,
        retest_metric=metric,
        unit=unit,
        kind=kind,
        review_status="provisional",
        rule_version=RULE_VERSION,
        review_note="工程初始规则与提示，尚未由体育教师或合格教练审核",
    )


KNOWLEDGE = [
    _rule(
        "squat_depth",
        "深蹲深度不足",
        "squat",
        "side",
        "bottom",
        "髋 / 膝",
        "min_knee_angle",
        "在舒适范围内控制下降幅度；复测时观察底部膝角和髋膝高度。",
        "degree",
    ),
    _rule(
        "squat_knee_valgus",
        "深蹲膝盖内扣",
        "squat",
        "front",
        "descent/ascent",
        "左右膝",
        "knee_inward",
        "放慢起落，观察膝盖是否与脚尖方向一致；用正面机位再次对照。",
    ),
    _rule(
        "squat_trunk_lean",
        "深蹲躯干前倾过大",
        "squat",
        "side",
        "descent/bottom",
        "躯干",
        "trunk_tilt",
        "减小当前幅度并保持可控制的躯干姿态；复测同阶段的躯干倾角。",
        "degree",
    ),
    _rule(
        "squat_trunk_shin",
        "躯干与小腿不平行",
        "squat",
        "side",
        "descent/bottom",
        "膝 / 躯干",
        "trunk_shin",
        "下蹲时让臀部多向后坐，使躯干与小腿大致平行，避免膝盖过度前移。",
        "degree",
    ),
    _rule(
        "squat_stance_wide",
        "深蹲站距过宽",
        "squat",
        "front",
        "cycle",
        "双脚",
        "stance_ratio",
        "双脚约与肩同宽、脚尖略外展；站距过宽时膝盖会显得内收。",
    ),
    _rule(
        "pushup_depth",
        "俯卧撑下降幅度不足",
        "pushup",
        "side",
        "bottom",
        "肩 / 肘",
        "min_elbow_angle",
        "在舒适范围内慢速下降，观察肩部位移与底部肘角；可调整支撑难度。",
        "degree",
    ),
    _rule(
        "pushup_hip_sag",
        "俯卧撑塌腰",
        "pushup",
        "side",
        "cycle",
        "腰 / 髋",
        "hip_offset",
        "保持肩、髋、踝之间的连线稳定；若无法维持，结束本组并降低难度。",
    ),
    _rule(
        "pushup_instability",
        "俯卧撑身体不稳定",
        "pushup",
        "side",
        "descent/ascent",
        "肩 / 髋",
        "stability",
        "放慢动作并稳定支撑，复测时对比去除整体起落趋势后的身体波动。",
    ),
    _rule(
        "plank_hips_high",
        "平板支撑臀部过高",
        "plank",
        "side",
        "hold",
        "髋",
        "hip_offset",
        "在舒适范围内调整髋部高度，使肩、髋、踝连线更稳定。",
    ),
    _rule(
        "plank_hip_sag",
        "平板支撑腰部下沉",
        "plank",
        "side",
        "hold",
        "腰 / 髋",
        "hip_offset",
        "调整髋部保持躯干稳定；若无法维持姿态，先休息再尝试。",
    ),
    _rule(
        "plank_duration",
        "平板支撑保持时间不足",
        "plank",
        "side",
        "finish",
        "任务完成",
        "hold_seconds",
        "本次有效保持时间未达预设目标，可休息后按相同目标复测。",
        "second",
        "task",
    ),
]

BY_LABEL = {r["label"]: r for r in KNOWLEDGE}


def feedback(label, value, threshold, timestamp, phase=None, severity="notice", **extra):
    """Return an independent snapshot; evidence is never fabricated for invalid frames."""
    rule = BY_LABEL[label]
    result = dict(rule)
    result.update(
        phase=phase or rule["phase"],
        severity=severity,
        evidence=dict(
            metric=rule["retest_metric"],
            value=round(float(value), 5),
            threshold=threshold,
            unit=rule["unit"],
            time=timestamp,
            rule_version=RULE_VERSION,
            **extra,
        ),
    )
    return result
