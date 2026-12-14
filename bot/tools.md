# Grok bot 工具说明（relay API v0.1）

> 给 Grok bot 看的接口手册。系统提示词见 [system-prompt.md](system-prompt.md)。
> 标了 **【固件 v1】** 的字段/行为要等正式固件写好才生效；link_test 固件只回报网络和相机状态，命令只模拟执行。

## 1. 连接方式
- 地址和 token 由人在 T0 时配置到你的云电脑环境变量：`VP_BASE`、`VP_TOKEN`（bot token）。
- 推荐用仓库里的 `bot/vp.py`（只依赖 Python 标准库），也可以直接 curl：
  ```bash
  curl -s -H "Authorization: Bearer $VP_TOKEN" "$VP_BASE/api/state"
  ```
- relay 返回的所有 `ts` 都是 **UTC**。植物、断网、灯的时间都按 **北京时间（UTC+8）** 算，换算别出错。

## 2. 命令速查（vp.py）
| 目的 | 命令 |
|---|---|
| 看现在的一切 | `python3 vp.py state` |
| 看历史遥测 | `python3 vp.py telemetry 200` |
| 下载最新照片 | `python3 vp.py photo -o now.jpg` |
| 列出照片 | `python3 vp.py photos` |
| 读计划 | `python3 vp.py plan` |
| 写计划 | `python3 vp.py plan-set plan.json` |
| 立即浇水 | `python3 vp.py cmd water 1500`（水泵运行毫秒数） |
| 立即开/关灯 | `python3 vp.py cmd light on` / `off` |
| 立即拍照 | `python3 vp.py cmd photo` |
| 写日志 | `python3 vp.py log "理由…" --kind decision` |
| 读日志 | `python3 vp.py logs` |

## 3. 数据结构

### 3.1 `GET /api/state`
```json
{
  "server_ts": "UTC 时间",
  "telemetry": { "ts": "UTC，relay 收到的时间", "...": "设备上报字段，见 3.2" },
  "photo": { "ts": "...", "url": "/api/photos/<name>.jpg", "bytes": 15000 },
  "plan": { "version": 3, "ts": "...", "plan": { "...": "见 3.3" } },
  "recent_commands": [ { "id": 4, "command": {...}, "status": "pending|delivered|done|failed", "result": {...} } ]
}
```
判断设备是否在线：`server_ts - telemetry.ts`。正常情况下这个差不超过 2 个上报周期。

### 3.2 遥测字段
| 字段 | 含义 | 现状 |
|---|---|---|
| `fw` | 固件名 | 已有 |
| `uptime_s` | 开机秒数；变小说明设备重启过 | 已有 |
| `rssi` | WiFi 信号 dBm | 已有 |
| `cam_ok` | 相机是否正常 | 已有 |
| `plan_version` | 设备正在执行的计划版本 | 【固件 v1】 |
| `temp_c` / `rh` | 气温 °C / 相对湿度 %（SHT31） | 【固件 v1】 |
| `lux` | 光照 lx（BH1750） | 【固件 v1】 |
| `soil1_raw` / `soil2_raw` | 两盆土壤电容原始值（越**小**越湿） | 【固件 v1】，标定值见 `docs/verified-facts/facts.md` |
| `light_on` | 灯当前状态 | 【固件 v1】 |
| `pump_ms_today` | 今天（北京时间）累计水泵运行毫秒 | 【固件 v1】 |
| `offline_buffered` | 本次上报是否为断网期间补传 | 【固件 v1】 |

### 3.3 计划（`PUT /api/plan` 的请求体）
计划是设备**断网时唯一能执行的东西**，每天 0:00–6:00 断网，所以计划必须独立可用。
```json
{
  "light": { "windows": [["06:00", "22:00"]] },
  "water": {
    "schedule": [ { "at": "07:30", "pump_ms": 1500 }, { "at": "18:00", "pump_ms": 1500 } ],
    "max_pump_ms_per_run": 3000,
    "max_pump_ms_per_day": 20000
  },
  "report": { "telemetry_s": 300, "photo_s": 1800 },
  "note": "为什么这么定（一两句）"
}
```
- 时间是北京时间 `HH:MM`。`windows` 可以有多段。
- `max_pump_ms_*` 是你给自己定的日常上限。固件里还有一层**物理硬上限**（单次 3000 ms、每日 60000 ms，见 `firmware/smoke_test/config.h`），超过的部分固件会截掉，你改不了。
- 写入后版本号 +1。设备在下一次上报时发现版本变了，就会拉取新计划。
- 【固件 v1】之前，计划只会被存起来和打印，不会真的执行。

### 3.4 即时命令（`POST /api/command`）
| 命令 | 体 | 设备行为 |
|---|---|---|
| 浇水 | `{"action":"water","pump_ms":1500}` | 水泵运行这么久（受两层上限约束） |
| 开关灯 | `{"action":"light","on":true}` | 立即开/关；到下一个计划时间点后回到计划 |
| 拍照 | `{"action":"photo"}` | 立即拍一张上传 |

设备每 10 秒取一次命令，执行完回 ack：`status` 变成 `done` 或 `failed`，`result.detail` 写明结果。断网时命令会一直排队，6:00 联网后才执行——别在断网时段下即时命令指望它马上生效。

### 3.5 日志（`POST /api/log`）
```json
{ "kind": "decision", "text": "Day3 07:10 两盆 soil_raw 比昨天升了 15%，加一次 1500 ms" }
```
`kind`：`decision`（决定和理由）、`observation`（看到了什么）、`alert`（需要人知道的问题）、`human`（人说了什么，如加水登记、Demo 指令）。
日志就是 Demo 时展示的"bot 决策记录"，也是你跨唤醒的记忆（见系统提示词）。

## 4. 已知硬件事实与限制
- 一个水泵经 T 三通同时供两盆，**两盆不能分别浇**。
- **没有水箱液位传感器**。水箱 4–5 L，水用完水泵会空转。靠累计 `pump_ms` × 流量估算余量，并在照片里看。
- 水泵流量（ml/s）**未标定**之前，只能用毫秒说话。标定后写在 facts.md。
- 补光灯是 5V USB 灯带，由板载继电器控制。阳台朝南、有顶，架子在北侧墙角。
- 相机是 OV2640 侧视，640×480，看得到盆和苗。Action 5 Pro 是展示用的，你拿不到它的画面。
- 每天 0:00–6:00 宿舍断电断网，系统靠充电宝继续运行，但**网络断开**：你看不到实时数据，也下不了命令。6:00 后设备会补传。
