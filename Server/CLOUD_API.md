# 可选云备份与排行榜

小程序在本地完成训练、分析和记录。只有用户主动连接云服务后，才可以手动备份、恢复或参加排行。云服务无需摄像头、MediaPipe、NumPy、SciPy 或模型文件；不处理原始图像和视频。未连接云服务不影响训练。

## 推荐启动方式

已有独立 `.venv-cloud` 时可直接执行：

```bash
cd Server
./start-cloud.sh
```

新机器可使用 Python 3.12：

```bash
cd Server
python3.12 -m venv .venv-cloud
.venv-cloud/bin/python -m pip install -r requirements-cloud.lock
./start-cloud.sh
```

`requirements-cloud.txt` 固定直接依赖，`requirements-cloud.lock` 固定此次验证的全部依赖。默认监听 `127.0.0.1:8000`；`GET /api/health` 返回 `mode: "cloud_only"`。`/docs` 和 `/openapi.json` 提供接口文档。此入口只提供 `/api/cloud/*`、健康检查和入口介绍；旧 `/api/profile`、`/api/sessions`、`/api/data` 与 Web 分析页均不存在。

如需旧 Web/服务端推理演示，可在另一终端运行 `PORT=8001 ./start.sh`。这个旧入口依赖完整 `.venv` 和模型，具有单用户共享数据空间；它也兼容云 API，但不应作为多人云服务的公开部署入口。

没有部署公开云服务器。微信真机联调可显式执行 `HOST=0.0.0.0 ./start-cloud.sh` 并填写电脑局域网地址，建议同时设置 `FITMIRROR_API_TOKEN`。对外部署需要由部署者配置可信 HTTPS、合法小程序 request 域名及私有数据目录；不要在明文公网传输恢复密钥。

## 身份与请求边界

每次注册生成 256 位随机恢复密钥和独立用户 ID，数据库只保存密钥的 SHA-256 摘要。服务端根据密钥确定所有者，客户端不能指定 owner 或读取其他用户的快照。注册响应只返回一次密钥；之后查询和恢复响应均不回传。密钥丢失无法找回，任何持有密钥的人都能恢复该身份。

- 用户身份：`X-FitMirror-Cloud-Key: fm_…`，只在主动连接云功能后使用。
- 可选实例连接密钥：配置 `FITMIRROR_API_TOKEN` 时，额外发送 `Authorization: Bearer …`。它不能代替用户恢复密钥，且适用于注册和公开排行。
- 默认允许的浏览器来源是本机 `127.0.0.1`、`localhost`、IPv6 回环，端口跟随 `PORT`；更多来源需明确加入 `FITMIRROR_ALLOWED_ORIGINS`，不支持 `*` 和 `null`。来源不从请求 Host 推导。
- 微信原生请求没有 Origin 时允许连接，但仍需通过对应身份和已配置的实例密钥。
- 云请求最多 9 MiB，含未提供 Content-Length 的分块请求；单个快照最多 8 MiB。一个应用进程每个客户端 IP 每分钟最多注册 30 个身份。云入口最多 64 个同时连接处理；持久化使用 SQLite 事务。

## 接口

| 方法与路径 | 请求 | 响应/作用 |
| --- | --- | --- |
| `POST /api/cloud/identity` | `{ "nickname": "训练者" }` | 创建身份，返回 `user_id,recovery_key,revision:0` 等信息 |
| `POST /api/cloud/identity/restore` | `{ "recovery_key": "fm_…" }` | 校验恢复密钥，返回身份和当前 revision；不轮换密钥 |
| `GET /api/cloud/me` | 用户 Header | 查询身份、revision、排行开关和统计 |
| `POST /api/cloud/backup` | `{ "base_revision": 0, "request_id": "唯一操作ID", "snapshot": {…} }` | 以版本比较方式全量替换本人备份 |
| `GET /api/cloud/backup` | 用户 Header | 返回 `revision,snapshot,updated_at`；尚未备份或已清空时 snapshot 为 null |
| `PATCH /api/cloud/leaderboard/me` | `{ "opt_in": true, "display_name": "公开昵称" }` | 显式加入排行；`opt_in:false` 立即退出并清除自定义公开名 |
| `GET /api/cloud/leaderboard` | `metric=sessions\|reps\|hold_seconds&limit=50` | 读取自愿参加者公开统计；用户 Header 可选，用于 is_me |
| `DELETE /api/cloud/data` | `{ "base_revision": 1, "request_id": "唯一操作ID" }` | 清除本人备份和公开资料，保留恢复身份与递增版本 |
| `DELETE /api/cloud/identity` | 用户 Header | 删除本人身份、备份、公开资料与幂等记录，立即撤销恢复密钥 |

请求与响应 JSON 使用 UTF-8。昵称为 1–24 字符。排行最多返回 100 人，不返回备份、私有昵称、内部用户 ID 或恢复密钥。公开 ID 与内部用户 ID 独立。

## 快照和冲突

快照结构：

```json
{
  "schema_version": 1,
  "profile": {"nickname": "本地昵称"},
  "settings": {"mirror": true, "voice_enabled": true},
  "sessions": [],
  "calibrations": []
}
```

可附 `created_at,updated_at` 毫秒时间戳。最多 500 个会话、100 个校准，相同类别 ID 不可重复。额外会话和校准分析字段会保留；快照根字段必须匹配协议。所有数值须有限，嵌套深度和文本大小均有限制。恢复密钥、实例密钥及原始图片视频不允许写进快照。

快照中的显式 `null` 原样保留，例如 `settings.active_calibration_id:null` 表示清空默认校准引用。服务端不会向客户端未提供的报告字段补入默认值，避免备份下载后出现无实际变更的冲突。

会话必须提供 `id,exercise,view,status,source,synthetic,purpose,created_at`。`status` 为 `active/finished/interrupted/failed`；`source` 为 `camera/video/demo/local`；`purpose` 为 `training/calibration`。已完成会话须提供完整摘要：

```json
{
  "reps": 5, "partial_reps": 0,
  "hold_seconds": 0, "duration_seconds": 20,
  "frames": 400, "valid_frames": 390
}
```

次数是 0–2000 的整数，时长 0–1200 秒，帧数 0–72000 的整数；有效帧不能超过总帧，保持时长不能超过片段时长，无有效帧不能上报完成次数或保持时长。平板只累计保持，动态动作只累计次数。演示必须明确 `synthetic:true`；客户端传入的字符串或布尔值不能冒充数值。校准记录须有 `id,status(valid/fallback),exercise,view`。

`base_revision` 必须等于当前云版本。每次成功备份/清空都将版本加一；版本过旧返回 **409**：

```json
{"detail":{"code":"revision_conflict","revision":2,"message":"云端已有更新，请先下载并合并后重试"}}
```

客户端保留本地数据，先获取最新版，展示并按记录 ID 合并后再上传。冲突不能通过无条件覆盖或自动清空本地解决。请求成功但响应丢失时，以相同 `request_id` 和完全相同正文重试，会得到原响应。每用户保留最近 256 个操作的幂等结果；旧操作超出此范围后仍受版本校验，不能重复累计排行。相同 request_id 用于不同内容返回 `request_id_reused`。

这是**全量快照替换**协议：新快照中省略的记录会从云备份删除，统计据此重新计算。不上传设备端的逐帧缓存。离线本地删除不会自动发起网络请求，需要用户后续明确备份才同步；清空云数据后旧版本上传会冲突，防止未更新的设备直接恢复已删除内容。用户随后明确合并或再次上传本地保留记录，属于新的备份操作。

## 排行统计与删除范围

排行按当前备份中不同 ID 的、已完成的正式训练计算训练轮数、动态总次数或平板有效保持秒数，不是不可变的终身积分。删除或裁剪当前快照会相应减少排行统计；重复上传不会加分。

合成演示、校准目的或带校准阶段的片段、失败/中断/未结束片段、无有效帧及不足 1 秒的片段全部排除。未显式 opt-in 的用户不会出现。排行固定标明：**本地设备上报，未经竞技认证**。这些规则校验格式与基本一致性，不能证明客户端报告未被修改，也不用于健康水平或竞技防作弊认证。

`DELETE /data` 保留最少身份摘要和删除版本，允许以后使用同一密钥恢复；`DELETE /identity` 才彻底撤销身份。二者只影响当前用户，均不会删除小程序本地记录，也不会影响其他云用户或旧分析服务的本地历史。SQLite 文件位于 `FITMIRROR_DATA_DIR/cloud.sqlite3`，启用 secure_delete 与删除后 WAL 截断；未提供端到端加密，运行服务的管理员能访问数据库，应保护数据目录与外部备份。

## 自动验证

完整开发环境下运行：

```bash
cd Server
.venv/bin/python -m pytest tests/test_cloud.py
```

测试通过真实 TCP HTTP 分别连接云专用和兼容应用，使用隔离临时数据库，覆盖多用户隔离、恢复、并发版本冲突、重复上传、同步删除、样例排除、排行、退出和身份撤销；另验证不导入推理库、旧单用户接口不存在、来源检查和分块体积限制。
