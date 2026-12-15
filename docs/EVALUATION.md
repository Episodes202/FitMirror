# 数据、标注与实验复现

参见[书面报告](../report/main.pdf)第 5–7 节及[答辩](../defense/FitMirror.pdf)第 8–13 页。以下为可执行工具和计划采用的口径。[独立验证空表](validation/)用于采集前准备，尚未开展本轮参与者实验或专业审核。

## 当前实现与规则状态

规则版本 `rules-1.2-provisional`，方法版本 `fitmirror-1.0.0-provisional`。`Server/fitmirror/analysis/knowledge.py` 保存十个姿态标签和独立时长任务。正式评价沿用八类，新增 squat_trunk_shin 和 squat_stance_wide 独立分析。提交给旧八类校验器的真值不应含这两项，原始标注另行保留，`engine.py` 保存观察量、持续条件及质量门槛，`temporal.py` 保存合成工程参考模板。

侧面使用像素尺度角度和肩踝连线的有向髋偏移，正面使用髋宽归一化的膝内移。身体不稳定使用去线性趋势后的髋偏移 RMS。校准仅调整明示参数的上下界；塌腰、内扣等严重边界不被历史覆盖。

参数现为工程初始值。将教师/教练姓名或匿名审核编号、逐条规则意见、审核日期、模板来源、版本冻结点补录后，才能将版本状态改为正式审核。不能仅修改界面文字声称已审核。

## 数据准备

正式数据计划按 12/4/4 人分为 development/validation/test。同一匿名参与者的所有评价、校准和复测片段归入同一组。工具会拒绝跨组的参与者 ID、重复视频 ID、机位不适用的标签和非法时间区间。

原视频、身份对应表由采集负责人在加密存储中另行管理，禁止提交到代码目录；原型服务不会长期留存上传的视频。参与者应先知情同意，公开视频展示另行同意。只收集可安全执行的普通动作，未完成专业审核前不诱导危险偏差。退出时按匿名编号移除可关联的原始材料、导出关键点和预测，保留删除记录。匿名统计不能逆向假定仍可定位个人。实际保存期限及权限需按课程要求和正式同意书执行。

清单是一个 JSON 数组。每项包括：

```json
{
  "id": "P01_SQ_SIDE_01",
  "participant_id": "P01",
  "split": "development",
  "exercise": "squat",
  "view": "side",
  "synthetic": false,
  "video_path": "videos/P01_SQ_SIDE_01.mp4",
  "duration_seconds": 15.0,
  "reps": 5,
  "units": [
    {"start": 1.1, "end": 3.2, "complete": true,
     "labels": ["squat_depth"],
     "phase_boundaries": {"descent": 1.1, "bottom": 2.0, "ascent": 2.5}}
  ]
}
```

这是字段示例，数值不是实际标注。请用采集事实替换。可提供 `frames_path` 指向已有 JSON/JSONL 33 关键点输入，替代 `video_path`；路径相对于清单。有效校准可通过 `calibration_path` 指向服务端导出的校准对象；研究使用时在校准对象补录并核对相同匿名 `participant_id`，工具拒绝跨参与者使用。已标记合成的关键点不能通过省略清单标记洗成真人数据。单次评价禁止混合数据分组或混合合成/真人来源；命令可显式筛选 `--split` 与 `--source`，筛选前先校验全集参与者泄漏。平板预测窗口采用至少90%帧有效的初始门槛，并把门槛写入运行元数据；实际研究须在测试前冻结。缺少帧数证据时质量覆盖率返回null。平板支撑还提供 `hold_seconds`、`target_seconds`，以不重叠 1 秒窗标注，片尾不足 1 秒并入前窗；全片不足 1 秒单列不可评价。

八类姿态标签：

| 动作与机位 | 标签 |
|---|---|
| 深蹲侧面 | `squat_depth`, `squat_trunk_lean` |
| 深蹲正面 | `squat_knee_valgus` |
| 俯卧撑侧面 | `pushup_depth`, `pushup_hip_sag`, `pushup_instability` |
| 平板侧面 | `plank_hips_high`, `plank_hip_sag` |

`plank_duration` 属于时长任务，不纳入八标签 Macro-F1。

## 标注与核验

两位标注者独立记录周期、阶段、实际错误与严重度，首次标注不看预测和另一人的答案。不把拍摄指令当作真值。使用 `evaluation.metrics.agreement(a,b)` 计算 Cohen’s κ、原始一致率、类别频次与分歧位置；无类别差异导致 κ 不可计算时返回 null。阶段边界按秒数误差另报。

分歧交专业人员复核，保留原标注及复核原因。质量不足的样本不标“正确”，也不删除以提高指标。窗口、模板与参数在正式测试之前冻结；测试结果用于调参后，该批数据不再属于独立测试。

## 相同输入的基线与消融

```bash
cd Server
.venv/bin/python -m evaluation.predict \
  --manifest /absolute/path/manifest.json \
  --output /absolute/path/predictions

.venv/bin/python -m evaluation.run \
  --manifest /absolute/path/manifest.json \
  --predictions /absolute/path/predictions/ours-predictions.json \
  --output /absolute/path/metrics.json --split test --source real
```

`predict` 对每段视频只提取一次关键点，再向所有方法送入相同的关键点与时间戳；不把人工标签传入引擎。输出匿名关键点 JSONL、各方法逐段完整报告及评价预测。报告含方法/校准版本、状态日志、DTW 模板与残差；原始视频保留在用户提供的路径。输出目录的派生数据仍需按参与者退出规则删除。

方法为 B0、B1、B2、ours，及移除平滑、DTW、校准、分项特征的四项消融。B2 和 ours 保持相同多维特征，仅校准不同。当前合成验证不创建真人校准，B2、ours、no_calibration 结果相同是正常情况。

```bash
.venv/bin/python -m evaluation.benchmark
```

该命令复跑 24 情景 × 8 方法，结果位于 `evaluation/results/synthetic_benchmark.json`，包括 5 完整 + 2 半程、底部抖动、停顿、中断等。合成结果仅验证程序行为，不能替代真人 Macro-F1 或跨用户验证。

## 指标口径

- 完全一致计数率：全部预先纳入的动态视频中次数完全一致比例。无输出记失败。
- 次数 MAE：明确展示有数值输出的分母和无输出清单，不能把拒绝评价偷偷当零误差。
- 周期按 IoU ≥0.50 一对一匹配，优先最大匹配数，再最大总 IoU。未匹配真值中的错误计 FN；多检错误计 FP。重复/额外预测的 FP 纳入 Precision/F1，但无真实负单元时不得据此制造 FPR 分母。
- 固定八标签等权 Macro-F1。如果某一类无正例且无预测，该类及总体平均返回 null，并列出未定义标签，不悄悄减少宏平均分母。
- 非适用机位不当负样本；无输出的负单元不当 TN。同时报告实际帧质量覆盖率（`scorable_frame_coverage`）、单独的周期匹配率（`unit_match_rate`）、逐参与者误报与召回、阶段边界误差、有效保持 MAE。
- 同指标前后变化按参与者汇总，调用 `paired_changes` 报个体值、均值/中位数、Wilcoxon、rank-biserial效应量、零差和并列数。拒绝把同一人的帧当独立参与者。无变化和恶化照常保留。

## 性能复现

模型短样图/请求处理基准：

```bash
.venv/bin/python scripts/benchmark_http.py --help
```

该基准排除物理网络和显示。小程序及 Web 通过同一客户端时钟记录采集到绘制的耗时，小程序在本机保存，兼容 Web 端发送给遥测入口；无上报则显示空值。模拟回放不作为摄像头端到端速度。

正式性能验收须固定目标硬件、CPU/内存/系统、模型版本、640×480 输入与采样方式，预热 30 秒，持续 5 分钟，重复 3 次；保存采集、推理、分析、传输、实际显示、丢帧与覆盖率。必须区分输入帧率、处理吞吐和界面显示延迟。本次开发没有把短样本推理速度写成该正式结果。
