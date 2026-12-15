# 开发指南

## 工作区职责

- `MiniProgram/pages/`：训练、历史、报告和设置界面；`components/` 是公共组件。
- `MiniProgram/utils/local-pose.js`、`mediapipe-pose.js`、`local-video.js`：设备输入与姿态后端。
- `MiniProgram/utils/local-analysis/`：动作分析逻辑；`local-store.js` 管理本机记录。
- `Server/fitmirror/cloud_app.py`：云备份、恢复与排行入口；`fitmirror/main.py`：保留的兼容分析入口。
- `tests/`：跨端对照，`MiniProgram/tests/`：客户端实现，`Server/tests/`：服务端，`tools/`：模型与标定。

平台目录和内部引用保持现有路径，微信分包、模型查找规则和测试样本不因整理改变。优先用 [本地与云架构](LOCAL_CLOUD.md) 确定改动归属。

## 配置与运行

安装/导入步骤见[根目录 README](../README.md)。提交自己的配置前先确认不含凭据。游客 AppID 可做开发工具内演示；有效 AppID、功能权限和支持相应 API 的设备是独立的真机条件。仅在受信任的本机联调中按需使用开发者工具的域名检查例外；不要把例外当成生产配置。

对外环境只运行 `Server/start-cloud.sh` 云专用入口；兼容分析入口和本地 Web 演示说明见[服务端 README](../Server/README.md)。
