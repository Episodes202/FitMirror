# 代码审查路线

## 用一个混合深蹲样例追踪结果

1. 运行 `node demos/export.cjs`，找到 squat 的 405 帧及完整 5 次、半程 2 次。查看 [fixtures.js](../MiniProgram/utils/local-analysis/fixtures.js) 中 generateDemo 的 mixed 分支，确认最后两次起落的幅度与前五次不同。
2. 沿 [engine.js](../MiniProgram/utils/local-analysis/engine.js) 的 processFrame 查看质量判断、特征平滑、阶段变换和周期结算。追踪 [temporal.js](../MiniProgram/utils/local-analysis/temporal.js) 的 phaseDtw 和 [knowledge.js](../MiniProgram/utils/local-analysis/knowledge.js) 的提示标签。
3. 在 [local-store.js](../MiniProgram/utils/local-store.js) 检查 createSession、processFrame、finishSession、comparison 和 snapshot。对照[报告页](../MiniProgram/pages/report/report.js)与[离线集成测试](../MiniProgram/tests/offline.integration.js)。快照排除采集编号与本机文件路径，恢复后的相机授权仍需本机确认。
4. 在 [Python 参考实现](../Server/fitmirror/analysis/engine.py) 对比 B0 与 B1。检索 [原始结果](evidence/synthetic.csv) 内的 interruption，查看阈值法提前计次的三个具体场景。
5. 核查 [云服务入口](../Server/fitmirror/cloud_app.py) 和 [数据存储](../Server/fitmirror/cloud/storage.py) 的隔离、事务、版本冲突与重复请求处理。云排行属于用户自报统计。

## 对照与维护

| 复查项 | 本版处理 | 证据 |
| --- | --- | --- |
| 采集文件 | 单次删除和清空时清理应用目录，备份排除采集元数据，服务端拒收此类字段 | [客户端用例](../MiniProgram/tests/capture-mode.test.js) |
| 临时库占用 | 事务提交或回滚后马上关闭连接 | [资源释放测试](../Server/tests/test_review.py) |
| 对照样本隐私 | 公开插画输入，重新计算 ONNX 和 MediaPipe 输出 | [生成脚本](../tests/pose-onnx/export_reference.py) |
| 多标签判定 | 同时命中多个标签记录为 multiple，不再读取采集者标签做选择。训练目标差值与参考次数误差分别报告 | [标定诊断](../tools/threshold-calibration/evaluate_captures.py) |
| 可读性 | 业务 JS 采用 Prettier 3.5.3，Python 使用 Ruff 0.11.12、100 列、Python 3.12。生成文件单独管理 | [格式配置](../.prettierrc.json) |

## 范围与限制

- JS 版本为 fitmirror-local-js-1.1.0-provisional，Python 为 fitmirror-1.0.0-provisional，规则版本为 rules-1.2-provisional。固定输入的逐帧差异范围在 [parity.test.js](../tests/local-analysis/parity.test.js) 中显式检查。
- 标定脚本接受 MediaPipe 采集文件。正式评测需逐片参考清单和对象格式输入，详见[评测协议](EVALUATION.md)。原始个人样本不要放入 Git。
- 单人固定机位是工作前提。体态提示未经专业审核。参数试算的适用范围见[实验说明](evidence/replay/)。
