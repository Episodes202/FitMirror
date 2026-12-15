# FitMirror 微信小程序

默认本地使用：无需启动 Python 服务，也无需先连接云端。训练分析、模拟样例、报告、历史、校准、复测、知识库和偏好在设备上完成。只有用户在「我的」主动连接后，才能手动使用云备份、恢复和排行榜；云服务失败不会阻止本地训练。

## 导入与使用

在微信开发者工具中导入 `MiniProgram/`。仓库只包含游客 AppID，用于本地演示。真机预览、调试与发布时，请在开发者工具选择你有权限的 AppID，勿把个人配置提交回仓库。打开首页，先用「模拟骨架」验证深蹲、俯卧撑和平板支撑的完整流程。样例全部标记为合成数据，不计入真实训练统计或云排行榜，也不能生成可用的个人校准。

真实相机与相册视频需要支持相应微信原生能力的手机。训练页「识别模型」可选 **MediaPipe 高精度**（默认，Heavy 模型）、**MediaPipe 轻量**（Lite 模型）或 **微信 VisionKit**，选择保存在本机设置，每条记录写明所用模型（`pose_source`），不同模型的记录不作同指标复测比较。MediaPipe 需要 `wx.createInferenceSession`（基础库 2.30.0+）；VisionKit 检查 `wx.createVKSession` 人体能力，最低版本门槛为 2.28.0；版本通过不代表每部手机都可用。开发者工具无法运行手机端 VisionKit 人体模型，界面会说明不支持，不会把模拟骨架当作真实检测结果。

MediaPipe 路径（`utils/mediapipe-pose.js`）在本机运行 MediaPipe Pose 关键点模型的 ONNX 版本（默认 Heavy，可选 Lite），直接输出 33 点及可见度。不使用人体检测器：首帧以整幅画面正方形裁剪并在同帧细化一次，之后按上一帧的髋中心与身体尺度辅助点旋转裁剪跟踪；丢失人体时回到整幅画面重新捕获。画面中只能有一人，此路径无法识别多人。两个模型都以 fp16 权重保存（运行时本来就按 fp16 计算，精度不变）：Heavy 27.4 MB 拆成 14 个分包 `packageHeavy01–14`，Lite 2.6 MB 拆成 `packageLite01–02`，每个分包放一个 `model.wasm`，模型字节就是这个最小 WebAssembly 模块的数据段（代码包会丢弃 `.onnx`，真机上 `FileSystemManager` 也读不到分包里的文件，而 `WXWebAssembly` 可以实例化已加载分包里的 `.wasm`）。首次使用时 `require.async` 各分包里的 `index.js` 触发下载（`wx.loadSubpackage` 是小游戏接口，小程序不可用），`WXWebAssembly.instantiate` 后从导出内存复制出各段字节拼接，MD5 校验后写入本机用户目录，之后离线复用；同一时间只加载一个模型。Heavy 在某台手机上无法加载时，训练页自动改用 Lite 并提示。全部分包合计约 29.3 MiB，接近小程序 30 MiB 总上限，主包新增内容需留意体积。Heavy 来源为 MediaPipe 官方 `pose_landmark_heavy.tflite`（tf2onnx 转换），Lite 来源为 OpenCV Zoo 转换的 MediaPipe 模型（均为 Apache-2.0），由 `tools/mediapipe-onnx/build_model.py` 固定版本和 SHA-256、裁去分割与热图输出、转为 fp16 后生成；更换模型时重新运行该脚本，不要手改 `utils/mediapipe-model.js` 或分包文件。VisionKit 路径在本机获得 23 点，映射到分析使用的 33 个槽位；缺失点保持不可信。随后由 JavaScript 分析模块完成质量门控、滤波、阶段识别、计数、姿态反馈和证据记录。每次只处理一帧，原始画面不发往 Python 或外部接口。视频使用微信原生转码与解码、逐帧本机姿态识别，结束或取消时清理应用生成的临时副本，保留相册原视频。

相机预览与骨架使用同一份已分析的 RGBA 帧、同一缩放裁剪和镜像变换；预览按本机分析帧率更新，页面显示实际帧率。开始深蹲时先站直，识别下降后会显示计数进度；达到下蹲幅度再恢复站立才增加完整次数。未达到幅度的往返计为半程，缺失关键关节会显示具体原因。切换镜头或暂停后，需要重新确认起始姿态，已完成次数保留。

当前功能包括深蹲侧面/正面、俯卧撑侧面、平板侧面；完整周期与半程分别计数，姿态反馈与时长任务分别显示。报告支持同指标复测、方法/校准版本、周期和状态日志、JSON 导出。校准依次采集自然站立、低强度动作和标准姿势保持，以真实片段证据决定有效参数或回退通用参数。

## 本机数据与可选云端

完整记录优先保存在微信用户文件目录，写入临时文件后替换；没有可用文件接口的测试环境按记录拆分存入缓存。本机删除、云备份清空和云身份注销是独立操作。切回本地模式不会删除本机历史；云备份不包含原始影像、恢复密钥、实例连接密钥或相机授权。

如需云功能，在另一终端运行：

```sh
cd Server
./start-cloud.sh
```

然后在「我的」填写地址并显式连接。开发者工具与本机服务使用 `http://127.0.0.1:8000`。真机需要能访问的局域网地址；服务端显式使用 `HOST=0.0.0.0 ./start-cloud.sh` 时，建议同时设置实例连接密钥 `FITMIRROR_API_TOKEN`。使用云功能才需要配置网络地址与合法域名，本地分析无需此配置。正式部署需 HTTPS 和合法 request 域名；当前项目未发布公网云服务。

首次连接会创建独立云身份，恢复密钥只在创建时返回，需私下保管。已有身份可输入密钥恢复；它与可选的实例连接密钥不同。连接不会自动上传记录。备份是带版本校验的完整快照；发生冲突时先读取云端，预览后选择保留本机、采用云端冲突版本或两份保留。明确覆盖云端的操作会单独说明可能删除的云端独有记录。

排行榜必须自愿加入，可随时退出。排行统计当前备份里的已完成正式训练，排除合成样例、校准、失败与未完成片段；重复上传不会加分。它是设备上报的统计，不是经过竞技防作弊认证的成绩。详细接口、500 条会话/100 个校准/8 MiB 快照上限与部署说明见 [Server/CLOUD_API.md](../Server/CLOUD_API.md)。

## 开发测试

以下命令均从项目根目录执行，需要 Node.js（支持 `node:test` 和全局 `fetch`，建议 Node 20 或更新版本）。测试使用适配的微信 API，不会调用生产数据库。

```sh
# 原生人体/视频适配器测试
node --test MiniProgram/tests/local-runtime.test.js

# 执行真实页面逻辑和本地分析，任何 HTTP/上传调用都会直接失败
node MiniProgram/tests/offline.integration.js

# 文件损坏保护、存储重试、训练中断和恢复引用等边界测试
node MiniProgram/tests/local-boundaries.test.js

# 相机同帧绘制、缓冲所有权与切镜/暂停隔离
node --test MiniProgram/tests/preview-transform.test.js MiniProgram/tests/camera-store.test.js

# 深蹲低帧率、正面站距与动作阶段边界
node --test tests/local-analysis/camera-count.test.js

# 与历史 Python 固定输入的结果兼容性对照（1.1 阶段确认已修正）
node tests/local-analysis/parity.test.js

# MediaPipe ONNX：分包模型还原、裁剪/跟踪/解码与 onnxruntime 参考一致
node --test tests/pose-onnx/mediapipe-pose.test.js
```

云客户端真实 HTTP 联调须使用独立临时目录，不能连接存放真实备份的实例。先在终端一启动隔离云服务：

```sh
FITMIRROR_QA_DATA=$(mktemp -d "${TMPDIR:-/tmp}/fitmirror-cloud-qa.XXXXXX")
FITMIRROR_DATA_DIR="$FITMIRROR_QA_DATA" FITMIRROR_API_TOKEN=fitmirror-cloud-test-only PORT=8002 \
  Server/.venv-cloud/bin/python -m uvicorn fitmirror.cloud_app:app \
  --app-dir Server --host 127.0.0.1 --port 8002
```

在终端二执行：

```sh
FITMIRROR_TEST_URL=http://127.0.0.1:8002 FITMIRROR_TEST_TOKEN=fitmirror-cloud-test-only \
  node MiniProgram/tests/cloud.integration.js
```

云联调覆盖身份与恢复、版本冲突、重试、明确覆盖、排行加入/退出、断网仍可本地训练，以及云删除与本机记录隔离。测试不会输出恢复密钥。结束后停止隔离实例，临时数据目录可自行清理。`tests/client.integration.js` 保留为 `offline.integration.js` 的兼容测试入口，同样禁止训练期间的 HTTP 请求。

相机错位与深蹲漏计数修复、回归证据及验证范围见 [相机流程与验证说明](../docs/TESTING.md)。

打包配置排除 `tests/` 和本说明文件；根目录 `tests/local-analysis/` 也不属于小程序代码根目录。自动化检查入口见[验证说明](../docs/TESTING.md)。脚本检查不能替代微信开发者工具编译、真机测试、上传审核或人体模型准确率实验。

## 真机验收边界

当前已实现本地相机/视频流程，并进行了官方 API 协议核对、原生适配器模拟测试和离线业务测试；本环境没有可操作的物理手机，下列项目仍需在实际微信设备验收：

- MediaPipe：`wx.createInferenceSession` 能否在目标手机加载此 ONNX 模型（已裁剪为 Conv/Clip/Add/MaxPool/Pad/Transpose/Reshape/Sigmoid 八种算子）、首次模型准备耗时、单帧推理耗时与实际帧率；整画面起始捕获在人体较小或横向支撑时的成功率。桌面测试仅回放 onnxruntime 输出，证明前后处理一致，不证明微信推理引擎兼容或性能。
- VisionKit 人体检测首次初始化、模型可用性，以及断网冷启动和后续离线运行。
- 相机授权/撤回、前后镜头、画面方向、镜像与骨架叠加，以及多人体、遮挡和弱光时的质量反馈。
- 相册授权、不同视频格式与旋转方向、原生转码/解码、取消与后台切换后的资源释放。
- 本机文件持续存储、手机空间不足时的导出与重试、JSON 分享和剪贴板能力。
- 选择云功能后的手机网络、HTTPS 合法域名、断线重试与换设备恢复；不选择云功能时不得发出训练 HTTP 请求。
- 真实设备的持续帧率、耗电、温升以及采集到显示的平均/P95延迟。报告中的显示延迟来自客户端同一时钟实测，缺少样本时为空；算法耗时和样例吞吐不能代替该指标。

规则和参考模板仍标记 `provisional`，缺少真实参与者标注、独立测试集及体育专业审核。跨语言一致性和功能测试通过，不代表已经证明计数准确率 ≥95%、Macro-F1 ≥0.80、15 FPS 或显示延迟 ≤300 ms。
