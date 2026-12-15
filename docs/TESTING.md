# 复现与测试

## 一次运行全部本地检查

在根目录按 [README](../README.md) 创建 Python 3.12 虚拟环境，安装 `Server/requirements.txt`，确保 Node.js 22+ 位于 PATH。执行以下命令，无需微信登录或正式服务器。

```bash
python tools/review/check.py
python tools/review/export_evidence.py
```

第一条命令运行 Node 测试、断网流程、服务端测试、临时回环 HTTP 实例、合成基准和 Demo。它使用随机端口、临时密钥和临时数据，不连接现有备份。第二条把不含计时和机器路径的结果写入 [evidence](evidence/)，可用 `git diff -- docs/evidence` 核查变化。请在无个人 .env 的干净检出中运行。

## 2026 年 12 月 15 日本机结果

Windows，Node.js 24.24.0，Python 3.12.6，pytest 8.3.5。使用完整依赖环境。[运行摘要](evidence/checks.txt)

| 项目 | 结果 | 能核查什么 |
| --- | --- | --- |
| `npm test` | 125 通过 | 微信适配层、摄像头帧处理、模型还原、报告和跨端回放 |
| `node tests/local-analysis/parity.test.js` | 242 项检查，74,080 帧 | 已包含在上项。正面底部起步的特定场景允许 2 帧与 1 次状态转换提前最多 0.16 秒，详见脚本 |
| `npm run test:offline` | 39 项，0 网络调用 | 实际页面逻辑与模拟微信 API，涵盖中断、重启与历史 |
| Server 目录执行 `python -m pytest -o addopts= -q tests evaluation/test_metrics.py` | 129 通过，5 条依赖弃用警告 | 动作分析、模型空白输入、HTTP、WebSocket、存储与指标 |
| [云联调](../MiniProgram/tests/cloud.integration.js) | 34 项通过 | 临时实例验证冲突、恢复、排行、断线、删除与隔离 |
| [合成基准](evidence/summary.json) | 24 场景 × 8 方法 | 逐场景结果见 [CSV](evidence/synthetic.csv)，不含模型推理 |

用 [插画](assets/fitmirror-banner.png)生成 ONNX 测试输入。以项目现有的 Lite 分片和 Python Lite 模型为参考，使用完整 Python 环境额外安装 onnxruntime 后执行 `python tests/pose-onnx/export_reference.py`。常规测试直接使用已存的固定输出。

本地微信开发者工具的 wcc.exe 编译了 9 个 WXML 文件，wcsc.exe 编译了 10 个 WXSS 文件，两者退出码均为 0。桌面 Chrome 断网打开演示页，5 个视频均能切换和播放，未发起 HTTP 请求。

微信工具内另需完整编译和真机验收。目标硬件、摄像头、相册、耗电、帧率和端到端延迟都不能从合成基准中推断。
