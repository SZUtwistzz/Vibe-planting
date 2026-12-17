# 系统架构

```
 [传感器 SHT31/BH1750/土壤×2/DS3231]      [执行器 水泵/灯带 via MOS]
                \                        /
                 [ESP32-S3 + OV2640 侧视相机]
                   │  本地：执行 bot 下发的计划 + 固件硬上限 + 掉线缓存
                   │  HTTPS（每 1–5 min 上报 / 轮询指令）
                   ▼
            [云端中转服务 relay]  ← 遥测、照片、指令队列、计划表、日志
                   ▲
                   │  HTTPS（bot 定时读状态、写计划/指令）
            [Grok bot（always-on agent，自带云端电脑）]

 [Action 5 Pro] 独立插电拍延时，只做展示视频，不进控制回路
```

## 关键设计
- **bot 是唯一决策者**：浇多少、什么时候开灯，都是 bot 写进计划或即时指令。
- **掉线兜底**：宿舍 0:00–6:00 断市电时由充电宝供电、手机流量热点联网，系统 24 h 在线（facts #9）。万一掉线，ESP32 继续按 bot 最近一次下发的计划执行，数据存 flash，恢复后补传。计划由 bot 写，所以仍属于"bot 决策"。
- **固件硬上限**（不受 bot 控制，防止误操作淹苗）：单次水泵运行时长、每日总出水量，见 `firmware/smoke_test/config.h`。
- **相机**：OV2640 侧视图给 bot 看；Action 5 Pro 只拍延时（录延时时不能同时拍照片给 bot）。

## Relay 接口（v0.1，代码在 `relay/relay.py`）
鉴权：`Authorization: Bearer <token>`，ESP32 和 bot 各用一个 token（`relay/.env`，不入库）。

| 谁调用 | 接口 | 用途 |
|---|---|---|
| 任何人 | `GET /health` | 存活检查（不需要 token） |
| ESP32 | `POST /api/telemetry` | 上报遥测 JSON；响应里带当前 `plan_version` |
| ESP32 | `POST /api/photo` | JPEG 原始字节（≤2 MB） |
| ESP32 / bot | `GET /api/plan` | 最新计划 `{version, ts, plan}` |
| ESP32 | `GET /api/command/next` | 取一条待执行命令，取出即标记 delivered；没有则 `{"command": null}` |
| ESP32 | `POST /api/command/<id>/ack` | 回报执行结果 `{ok, detail}` |
| bot | `GET /api/state` | 最新遥测 + 最新照片 URL + 计划 + 最近 10 条命令及结果 |
| bot | `GET /api/telemetry?limit=N`、`GET /api/photos`、`GET /api/photos/<name>\|latest`、`GET /api/log` | 历史数据 |
| bot | `PUT /api/plan` | 写新计划，版本号自动 +1 |
| bot | `POST /api/command` | 下发即时指令，如 `{"action":"water","ml":20}`，必须有 `action` |
| bot | `POST /api/log` | 写决策理由 |

链路自检：`python3 relay/e2e_check.py http://<host>:8000 <device_token> <bot_token>`。
正式主固件：`firmware/vibe_main/`（v0.1 执行即时命令、上报真实传感器；计划执行和掉线缓存还没实现）。
ESP32 侧最小链路固件：`firmware/link_test/`（命令只模拟执行，不驱动水泵和灯）。

## 已知缺口
- 没有水箱液位传感器：bot 不知道水箱是否见底。候选：浮球开关，或把一支电容传感器贴在瓶壁上。
- 只有一个 MOS 模块：水泵和灯带需要两路。
- 一个水泵接 T 三通供两盆：两盆不能分别浇水。
