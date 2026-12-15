# 第三方组件与素材

| 组件 | 来源和位置 |
| :-- | :-- |
| MediaPipe ONNX Heavy / Lite | 客户端模型分片是二进制数据，文件后缀为 `.wasm` 以配合小程序打包，并非业务代码。固定来源、校验值和转换步骤见[构建脚本](tools/mediapipe-onnx/build_model.py)。 |
| MediaPipe Pose Landmarker Lite | 可选兼容分析入口的 `.task` 模型，见[固定来源和校验值](Server/models/README.md)。 |
| 微信小程序 API / VisionKit | 微信提供的平台能力，不属于此仓库代码。使用要求见[客户端说明](MiniProgram/README.md)。 |
| FastAPI、MediaPipe 等依赖 | Python 依赖版本清单见 [Server](Server/)；各组件适用各自许可证。 |
| README 横幅 | 本次为 FitMirror 单独生成的插图，不是真实训练截图或性能证据。 |

- 端侧模型沿用 MediaPipe / OpenCV Zoo 上游来源。项目对权重做了图裁剪、半精度转换与分片，来源和散列见构建脚本。随附 [Apache 2.0 文本](docs/APACHE-2.0.txt)，其适用范围限相应第三方组件。
- 动作图标和项目插画沿用本项目提供的素材。语音提示由 [生成脚本](tools/voice/build_voice.js) 产生。公开模型测试固定输入使用仓库插画。历史 EC3D 和 MM-Fit 记录仅含聚合统计，未包含数据集影像、骨架原件或身份表。
- 项目尚未指定整体开源许可证。再次分发前请核对各组件和素材的适用条件。
