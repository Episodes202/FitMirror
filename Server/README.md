# FitMirror 服务端

默认小程序独立完成本地训练，服务器只在用户选择时提供云备份、恢复和排行。推荐执行 `./start-cloud.sh`，只需轻量依赖，不需要模型；完整接口和安装方法见 [CLOUD_API.md](CLOUD_API.md)。云数据按每用户恢复密钥隔离，云专用入口不提供旧的单用户分析接口。

以下为保留的 **可选服务端分析 / Web 演示入口** `./start.sh`：FastAPI + SQLite + MediaPipe Pose Landmarker。所有像素、视频和推理留在运行这个旧入口的电脑，首次安装依赖和下载模型后可断网使用。与云入口同时运行时请执行 `PORT=8001 ./start.sh`，避免占用默认云服务的 8000 端口。

## 可选分析入口启动

已有本地虚拟环境和模型时可直接启动；新环境先执行下方安装步骤。

```bash
cd Server
./start.sh
```

浏览器打开 `http://127.0.0.1:8000`，交互 API 文档为 `/docs`，健康检查为 `/api/health`。默认仅监听 `127.0.0.1:8000`。需要真机局域网联调时使用 `HOST=0.0.0.0 ./start.sh`，建议同时设置 `FITMIRROR_API_TOKEN`，小程序将服务地址设为电脑的 `http://局域网IP:8000` 并填写连接密钥。开发者工具测试时关闭「校验合法域名、web-view、TLS 版本以及 HTTPS 证书」；发布小程序时配置可信 HTTPS 域名及对应合法 request/uploadFile/socket 域名。

新机器推荐 Python **3.12**（MediaPipe 0.10.21 不适用系统 Python 3.14）：

```bash
cd Server
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.lock
.venv/bin/python scripts/download_model.py
./start.sh
```

`requirements.txt` 锁定直接依赖，`requirements.lock` 锁定此次验证的全部依赖。启动脚本支持 `HOST`/`PORT` 环境变量；`.env.example` 可复制为 `.env`。`FITMIRROR_API_TOKEN` 可开启共享连接密钥，此时 HTTP 使用 `Authorization: Bearer 密钥`，WebSocket 可用同一 Header 或 `?token=密钥`。这是单机匿名训练原型，一个服务实例对应一个训练者数据空间，不使用微信 OpenID，也不声称拥有生产多租户认证。

浏览器请求只允许明确的本地来源（`http://127.0.0.1:8000`、`http://localhost:8000` 和 IPv6 回环）。本机端口跟随 `PORT`。需要在局域网浏览器打开时，将确切来源加入 `.env` 的 `FITMIRROR_ALLOWED_ORIGINS`，例如 `http://192.0.2.10:8000`，多个来源用逗号分隔。不支持通配符或 `null` 来源。外部网页不能跨源读取或修改训练数据；微信原生请求和 CLI 没有 `Origin` 时可以正常连接，仍需通过已配置的连接密钥。WebSocket 同样校验来源。

不要开启多个 Uvicorn workers：每轮训练的因果滤波、状态机和模型跟踪状态保存在当前进程内。SQLite 保存完成报告、配置和校准；重启后未完成会话标记为 `interrupted`，必须开始新训练，避免拼接重启前后动作。

## 输入与实际分析

1. `PATCH /api/profile {"consent":true}` 确认本地媒体分析授权。
2. `POST /api/sessions` 选择 `exercise`、`view`、`source` 和目标，得到会话 ID。
3. `POST /api/sessions/{id}/frames` 上传 JPEG/PNG Base64，或微信 CameraFrame 的 `image_format:"rgba"` + 原始 RGBA Base64 + `width,height`。帧编号和毫秒时间戳必须严格递增；模型返回真实的 33 个关键点后，服务端统一生成结论。
4. 客户端画面显示后，`POST /api/sessions/{id}/telemetry` 上报 `frame_id,capture_to_display_ms`，可附 `transport_ms,dropped_frames`。每帧只记一条，记录客户端同钟测量，不影响动作结论。
5. `POST /api/sessions/{id}/finish` 完成本轮，得到反馈、周期、状态日志、连续指标、校准证据和同指标复测。

实时通信也支持 `/ws/sessions/{id}`：`type=frame/ping/finish`；服务端返回 `type=result/pong/summary/error`。客户端应等待上一帧回复后再发送下一帧。HTTP 同一会话并发帧会返回 429；最多 8 个活动会话，每轮 20 分钟/36,000 帧，30 分钟无输入的旧会话在下一次建会话时回收。启动参数把 WebSocket 缓冲限制为一条。

视频使用新建的 `source:"video"` 会话，向 `/api/sessions/{id}/video` multipart 上传 `file`，最大 120 MB、20 分钟；支持 OpenCV 能解码的 MP4/MOV/AVI/WebM/MKV/M4V，按约 20 FPS 抽帧并保留真实视频时间轴。整个文件处理成功后返回报告；失败时会话标记为 `failed`，需重新开始。

`source:"demo"` 明确为合成演示，允许 `landmarks` 输入或 `/demo` 一键生成。真实训练不接受客户端提供的关键点或次数、错误标签等结论。演示可用于验证计数、错误提示和复测，不计入真实训练仪表盘，也不能生成可用个人校准。`/api/demo/{exercise}` 返回的骨架标有 `synthetic:true`，参考 DTW 模板同样明确标为工程合成模板。

## 功能接口

- `/api/config` 动作、机位、版本、限制；`/api/knowledge` 按动作/机位过滤解释提示。
- `/api/profile` 匿名昵称与授权；`/api/settings` 语音、镜像、目标、提醒、激活校准。
- `/api/dashboard` 真实训练总次数/时长及周统计；合成演示独立计数。
- `/api/sessions` 新建/列表；`/{id}` 完整详情/删除；`/{id}/export` JSON 下载。
- 新建会话携带 `baseline_session_id` 启动复测；比较校验同动作、机位、方法、校准版本与真实/合成来源。关键连续指标从报告重新读取，错误消失后仍能比较数值。
- `/api/calibrations` 新建/列表，`/{id}/activate` 激活，`/{id}` 删除。`session_ids` 必须引用已完成的真实校准报告；用户传入的秒数不会代替服务端证据。三阶段使用 `purpose:"calibration"` 与 `calibration_stage:"standing"|"motion"|"hold"`，自然站立阶段统一用侧面深蹲采集。俯卧撑/深蹲需要三次完整动作和持续稳定姿势，平板支撑只要求站立与有效保持证据。失败保存回退原因，不修改通用规范边界。
- `DELETE /api/data` 清除当前实例所有记录、校准、设置与同意状态。正在处理时返回 409，防止删除与写入竞态。

## 隐私与范围

原始摄像头帧只在内存存在；视频写入权限受限的 `data/temporary`，处理成功或失败后都立即删除。服务启动也会清理崩溃遗留上传。当前版本 **不支持保留原视频**，`retain_video` 固定为 false；SQLite 只保存匿名数值、骨架分析摘要、反馈证据和版本，不保存图像。删除使用 SQLite secure_delete、WAL 截断和数据库整理。

旧分析入口适用于独立训练或单机课程演示，同一连接密钥共享同一匿名数据空间。多人备份与排行使用 `start-cloud.sh`：它具有独立用户密钥与数据隔离，并且不暴露旧分析接口。

规则与建议的 `review_status` 为 **provisional**：缺少体育教师或合格教练审核、真实参与者标注和冻结测试集。实现功能不等于已经验证 95% 计数一致率或 0.80 Macro-F1。反馈仅作动作辅助观察，不生成医学诊断或伤病风险预测。

`average_latency_ms/p95_latency_ms` 包括服务端解码、模型推理和分析时间，`fps` 为其计算吞吐率；`average_display_latency_ms/p95_display_latency_ms` 才来自客户端采集到显示的测量，无客户端样本时为 null。视频的 `video_metadata.pipeline_seconds` 另计整个解码与分析流水线。合成骨架的耗时不能代表摄像头模型性能。

## 验证

```bash
cd Server
.venv/bin/python -m pytest
```

`tests/test_api.py` 覆盖真实模型空白帧、JPEG/RGBA、视频清理、HTTP/WS、历史/导出、会话隔离、伪造输入拒绝、有界处理、复测、校准回退、持久化和删除。分析算法专项测试在 `tests/test_analysis_engine.py`。测试使用独立临时 SQLite，不修改正常训练记录。

模型来源：[Google MediaPipe Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker/python)。版本固定为 `pose_landmarker_lite/float16/1`，下载脚本校验 SHA256 `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`。

可复现短样本 HTTP 流水线测量（需要提供已获得使用权的人体 JPEG 样图）：

```bash
.venv/bin/python scripts/benchmark_http.py --image /绝对路径/pose.jpg --frames 150 --warmup 15 --output ../docs/backend_verification.json
```

此脚本使用临时数据库，不改训练历史，测量 FastAPI TestClient 请求到响应及服务端解码/推理/分析耗时，不含 TCP/LAN、摄像头或浏览器绘制，不替代正式 5 分钟 × 3 轮性能实验。
