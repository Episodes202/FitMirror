# 本地预训练模型

`pose_landmarker_lite.task` 为 Google 官方 MediaPipe Pose Landmarker Lite，输出 33 个身体关键点。

- 下载：[固定版本 float16/1](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task)
- 使用说明：[Google MediaPipe Python Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker/python)
- SHA256：`59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`
- `../scripts/download_model.py` 可重建下载并校验；已下载的模型用于离线本地 CPU 推理。

此模型仅承担人体关键点检测，不提供本项目动作规则的专业审核，也不代表项目已达到计数或错误识别验收目标。
