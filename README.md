![FitMirror 端侧运动分析插画](docs/assets/fitmirror-banner.png)

# FitMirror · 手机端健身动作计数与姿态反馈

用微信小程序记录深蹲、俯卧撑和平板支撑。一个完整的训练周期，可能同时出现多条姿态提示。FitMirror 将**做了几次、哪些时间有效、哪一段值得回看**分别呈现在训练报告中。

[播放或下载 65 秒算法演示](https://raw.githubusercontent.com/Episodes202/FitMirror/main/demos/FitMirror.mp4)　[查看 Web 系统实录](demos/04-web.mp4)　[代码审查路线](docs/REVIEW.md)　[复现与测试](docs/TESTING.md)　[文档索引](docs/README.md)

**结题答辩**　[演示文稿 PDF](defense/FitMirror.pdf)　[下载 PPTX](https://raw.githubusercontent.com/Episodes202/FitMirror/main/defense/FitMirror.pptx)　[讲稿与常见问题](defense/README.md)　[结题报告 PDF](report/main.pdf)　[LaTeX 源码](report/)　[复测表格](docs/validation/)

现场可[下载完整仓库](https://github.com/Episodes202/FitMirror/archive/refs/heads/main.zip)并解压，双击 `demos/index.html` 离线播放。按 0 播放合集，1–3 播放分段，4 切换到系统操作，F 进入全屏。

## 看三个例子

[![深蹲示例，前五个完整周期后出现两次半程](demos/preview.gif)](demos/FitMirror.mp4)

| 演示 | 可以观察到什么 | 输入 |
| --- | --- | --- |
| [深蹲，25 秒](demos/01-squat.mp4) | 回到起始位置才累计完整次数。7 次往返分成 5 次完整和 2 次半程 | JS 引擎，405 帧 |
| [俯卧撑，20 秒](demos/02-pushup.mp4) | 计数为 5 次，同时记录幅度、塌腰与稳定性提示 | JS 引擎，295 帧 |
| [平板支撑，20 秒](demos/03-plank.mp4) | 输入跨度 14.95 秒，有效保持 6.60 秒。调整姿态期间暂停累计 | JS 引擎，300 帧 |
| [系统操作，25 秒](demos/04-web.mp4) | 选择混合样例、运行训练、打开报告、查看历史与指南 | 本机 Web 和 Python 兼容入口实录 |

上面四段都用**合成关键点**。前三段把小程序实际分析输出绘成教学视频，第四段录制真实运行的本地网页。它们不测真人准确率、摄像头识别或手机推理速度。无需账号、训练影像或 API 密钥即可[重新计算示例](demos/README.md)。

## 三种运行方式

**先看分析结果**　Node.js 22+，无第三方 JS 依赖。在项目根目录运行下列命令。

```bash
node demos/export.cjs
node MiniProgram/tests/offline.integration.js
npm test
```

**运行微信小程序**　在微信开发者工具中导入 [MiniProgram](MiniProgram/) 目录。使用游客配置打开模拟骨架，选择深蹲侧面和混合示例，训练结束后核对报告及历史。摄像头和相册需要有权限的 AppID 及兼容真机，个人配置留在本地。默认 MediaPipe Heavy，准备失败时支持回退 Lite，还可以切换至微信 VisionKit。模型首次准备需要加载分包。[端侧运行说明](MiniProgram/README.md)

**在电脑演示**　以下示例使用 Python 3.12，先在仓库根目录创建并激活虚拟环境。Windows PowerShell 可用 `py -3.12 -m venv .venv` 和 `.\.venv\Scripts\Activate.ps1`。

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r Server/requirements.txt
python -m uvicorn fitmirror.main:app --app-dir Server --host 127.0.0.1 --port 8000
```

打开 [本地页面](http://127.0.0.1:8000)，在“样例类型”选择“5 完整 + 2 半程”，点击“播放骨架样例”。此兼容入口只适合本机使用。用户主动连接的云备份与排行由[独立云服务](Server/CLOUD_API.md)提供。

## 谁负责哪一步

```mermaid
flowchart LR
  A[相机或相册] --> B[端侧姿态估计]
  B --> C[关键点与可见度]
  S[显式合成样例] --> C
  C --> D[质量判断和时序滤波]
  D --> E[阶段计数或有效计时]
  D --> F[姿态规则和阶段对齐]
  E --> G[本机报告与复测]
  F --> G
  G -. 用户手动备份 .-> H[独立云服务]
```

预训练模型提供身体位置。项目实现了微信分包加载、裁剪跟踪、特征计算、时序状态机、阶段 DTW、受限校准、错误证据与复测逻辑。小程序默认在本机分析。合成练习有来源标记，不能建立有效的个人校准或贡献排行成绩。

| 路径 | 责任与阅读入口 |
| --- | --- |
| [MiniProgram/pages](MiniProgram/pages/) | 训练、报告、历史、校准、知识库、个人设置和排行榜。页面入口见 [app.json](MiniProgram/app.json) |
| [MiniProgram/utils](MiniProgram/utils/) | [模型选择](MiniProgram/utils/pose-engines.js)、[端侧推理](MiniProgram/utils/mediapipe-pose.js)、[本机记录](MiniProgram/utils/local-store.js) |
| [local-analysis](MiniProgram/utils/local-analysis/) | [动作引擎](MiniProgram/utils/local-analysis/engine.js)、[时序对齐](MiniProgram/utils/local-analysis/temporal.js)、[反馈规则](MiniProgram/utils/local-analysis/knowledge.js) |
| [Server/fitmirror](Server/fitmirror/) | Python 参考实现、单用户兼容 API、可选云身份与备份。网页代码在 [Server/web](Server/web/) |
| [Server/evaluation](Server/evaluation/) | 固定场景基准、消融、评测清单校验与指标 |
| [tests](tests/) · [客户端测试](MiniProgram/tests/) · [服务端测试](Server/tests/) | 模型分包、对照输入、离线流程、存储、接口与评测边界 |
| [report](report/) · [defense](defense/) | LaTeX 源文件与图表脚本、结题报告、演示文稿和逐页讲稿 |
| [tools](tools/) · [demos](demos/) · [docs](docs/) | 模型构建、标定、语音生成、演示、测试结果与项目文档 |

## 结果与局限

在 [24 个合成场景与 8 种方法](docs/evidence/synthetic.csv)中，固定阈值法命中 15/18 个动态场景，阶段法命中 18/18。差异全部出现在跟踪中断时。合成场景没有证实校准或 DTW 带来额外计数增益。

历史 MM-Fit 骨架回放中，深蹲整组计数一致为 62/64。俯卧撑 65 组中 43 组符合入画条件，调整后其中 18 组一致。结果用于迭代诊断。详见[实验口径](docs/EVALUATION.md)与[历史记录](docs/evidence/threshold-calibration-eval.txt)。

[三类动作的公开视频回放](docs/evidence/replay/)使用同一版本的分析引擎。深蹲对照 CFRep 裁判记录，15 段支持机位视频的尝试次数平均绝对误差为 4.80 次。另用 AI 复核抽帧画面，20 段俯卧撑中有 11 段完整计数一致。7 个平板支撑区间共可见 53.53 秒，系统计入 39.63 秒。各项统计分别描述计数与计时。[实验附录](docs/evidence/replay/analysis-output/supplement.pdf)列出样本范围和同批参数试算。

姿态规则为工程试行版本，反馈供训练回顾使用。公开仓库不包含参与者影像、个人编号、设备备份、私有 AppID 或恢复密钥。查阅[隐私说明](docs/PRIVACY.md)、[第三方说明](THIRD_PARTY.md)与[贡献指南](CONTRIBUTING.md)。项目整体许可尚未指定。
