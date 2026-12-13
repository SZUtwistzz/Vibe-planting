# 系统架构

```
 [传感器 SHT31/BH1750/土壤×2/DS3231]      [执行器 水泵/灯带 via MOS]
                \                        /
                 [ESP32-S3 + OV2640 侧视相机]
                   │  本地：执行 bot 下发的计划 + 固件硬上限 + 断网缓存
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
- **断网 0:00–6:00**：ESP32 继续按 bot 最近一次下发的计划执行，数据存 flash，6:00 后补传。计划由 bot 写，所以仍属于"bot 决策"。
- **固件硬上限**（不受 bot 控制，防止误操作淹苗）：单次水泵运行时长、每日总出水量，见 `firmware/smoke_test/config.h`。
- **相机**：OV2640 侧视图给 bot 看；Action 5 Pro 只拍延时（录延时时不能同时拍照片给 bot）。

## Relay 接口草案（ADR-0002 定稿前可改）
| 方向 | 接口 | 用途 |
|---|---|---|
| ESP32 → | `POST /api/telemetry` | 温湿度、光照、土壤×2、灯状态、今日出水量 |
| ESP32 → | `POST /api/photo` | JPEG 侧视图 |
| ESP32 ← | `GET /api/plan` | bot 的计划：补光时段、浇水规则、版本号 |
| ESP32 ← | `GET /api/command/next` | 即时指令，如 `{"action":"water","ml":20}` |
| bot ← | `GET /api/state` | 最新遥测 + 最新照片 URL + 今日动作 |
| bot → | `PUT /api/plan`、`POST /api/command`、`POST /api/log` | 写计划、下指令、写决策理由 |

## 已知缺口
- 没有水箱液位传感器：bot 不知道水箱是否见底。候选：浮球开关，或把一支电容传感器贴在瓶壁上。
- 只有一个 MOS 模块：水泵和灯带需要两路。
- 一个水泵接 T 三通供两盆：两盆不能分别浇水。
