# Grok bot 工具说明（v0.1）

bot 只通过一个工具和系统打交道：`bot/vibe.py`。它是对 relay 接口（`docs/architecture.md`）的薄封装，
另外加了格式校验和重复命令拦截。工具只拦**格式错误**和**重复下发**，浇多少水由 bot 决定（参考值超了只提醒）。只用 Python 3 标准库。

> 本文件同时是**固件的接口契约**：下面"计划格式"和"命令格式"一节，正式固件必须按它实现。
> 正式固件是 `firmware/vibe_main`。v0.2 起**执行计划**（存在设备 flash 里，掉线也照常执行），遥测掉线时缓存到 flash、恢复后补传。`firmware/link_test` 只模拟执行 water / light。

## 安装（在 Grok 的云电脑上，一次性）
```bash
mkdir -p ~/vibe && cd ~/vibe
curl -fsSLO https://raw.githubusercontent.com/SZUtwistzz/Vibe-planting/main/bot/vibe.py
cat > ~/.vibe-relay.env <<'EOF'
RELAY_BASE=http://<服务器>:8000
RELAY_BOT_TOKEN=<young 给的 bot token>
EOF
chmod 600 ~/.vibe-relay.env
python3 ~/vibe/vibe.py state    # 能打印 JSON 就装好了
```
token 只放在 `~/.vibe-relay.env`，不要写进日志、聊天回复或代码。

## 通用约定
- 调用：`python3 ~/vibe/vibe.py <子命令> [参数]`
- 输出：stdout 一段 JSON。退出码 `0` 成功；`1` 网络或 relay 出错；`2` 参数没通过校验（什么都没写入）；`3` 已有同类命令在排队（什么都没写入）。失败原因以 JSON 形式打在 stderr。
- 时间：工具输出里的 `*_cst` 和计划里的时刻都是**北京时间**（UTC+8）。relay 原始 `ts` 是 UTC。
- 网络错误工具会自己重试 3 次。还失败就停下，下次醒来再看，**不要**手动循环重发命令。
- 每个会改变系统状态的子命令（`plan-set`、`water`、`light`、`snap`）都必须写 `reason`，它会进入 Demo 用的决策记录。

## 子命令

### 读
| 子命令 | 用途 | 关键输出 |
|---|---|---|
| `state` | 每次醒来第一步，一次看全 | `now_cst`、`telemetry_age_min`、`warnings[]`、`telemetry`、`latest_photo`、`plan`、`recent_commands`（最近 10 条，含 `status` 和 `result`） |
| `history [--limit 48] [--fields a,b]` | 看趋势（土壤湿度变化、温度） | `rows[]`，旧→新 |
| `photo [--name X] [--out PATH]` | 把照片下到本地文件，然后**用读图能力打开** | `saved`、`bytes`、`taken_cst` |
| `photos [--limit 10]` | 列最近照片的文件名，用来做前后对比 | `name`、`cst`、`bytes` |
| `plan-get` | 读当前计划 | `{version, ts, plan}` |
| `command ID [--wait 0]` | 查某条命令的结果（掉线后补执行的命令用它查，别重发）。`snap` 的结果里有 `photo_name` | `status`、`result`、`ack_cst`、`photo_name` |
| `logs [--limit 20]` | 读自己以前写的决策日志（新→旧） | — |

`state.warnings` 里可能出现：
- `设备离线：遥测已 N 分钟没更新`：设备不在线。必须写 `alert` 日志并告诉 young（见系统提示词）。
- `N 条命令还没执行完`：先等结果，别再下发同类命令。

### 写
| 子命令 | 用途 |
|---|---|
| `plan-set --json '<计划>' [--dry-run]` 或 `--file plan.json` | 写入新计划（版本号自动 +1）。先校验；`--dry-run` 只校验不写入。设备在下一次上报遥测时拉到新计划 |
| `water --seconds N --reason "..."` | 立即开泵 N 秒，N 由你决定（最长 30）。**两盆共用一个水泵 + T 三通，会同时浇**。也可以用 `--ml N`，但流量未标定，不推荐 |
| `light on\|off [--minutes 60] --reason "..."` | 临时开/关灯，`minutes` 到期后回到计划 |
| `snap [--reason "..."]` | 让设备现在拍一张照片（下发后再用 `photo` 下载） |
| `log --kind check\|decision\|alert\|note --summary "..." [--observation ..] [--decision ..] [--reason ..]` | 写决策日志 |

`water` / `light` / `snap` 下发后默认等最多 90 秒的 ack（`--wait` 可改）：
- `status: done` + `result`：设备已执行，`result.detail` 里有实际情况（比如被固件上限截断）。
- `status: failed`：设备执行失败，看 `result.detail`。
- 超时没等到 ack：命令还在排队（设备掉线时常见，恢复后会自动补执行）。之后用 `command <id>` 查结果，**不要重发**。
- `snap` 成功时输出 `photo_name`，用 `photo --name <photo_name>` 下载**这一张**；不要用 latest，定时拍照可能同时上传了别的照片。
- 设备掉线时命令会排队，恢复联网后才执行。

## 计划格式（schema 1）
```json
{
  "schema": 1,
  "light": [["06:00", "22:00"]],
  "water": [{"at": "07:30", "seconds": 15}, {"at": "17:30", "seconds": 10}],
  "reason": "出苗第 2 天，土壤偏干，上午多浇一点；光照 16 h"
}
```
- `light`：开灯时段列表，北京时间 `HH:MM`，开始早于结束，不跨零点。设备在时段内开灯，其余时间关灯。
- `water`：每天定时浇水。每条写 `seconds`（开泵秒数，推荐，ADR-0007）或 `ml`（按未标定流量换算），两盆同时浇。固件 v0.2 起执行。实测参考：每抽 10 秒底盘积水约涨 2–3 mm（facts #19）。
- `reason`：必填，一句话。
- 计划每天重复执行，直到被新计划替换。**设备掉线时照常按最近一次计划执行**，所以计划必须在没人看着的时候也安全。
- 工具提醒（不拦截）：单条 `seconds` 超过 30、全天合计超过 60 秒时提醒你固件会截断；`ml` 条目单次 60 ml、每天 400 ml 参考值【假设】。
- **固件硬上限**（`firmware/smoke_test/config.h`：单次运行 30 s，每日累计 60 s）bot 无法越过。超出部分固件直接不执行，并在 ack / 遥测里说明。

## 命令格式（`POST /api/command`，由工具生成）
| action | 字段 | 设备行为（正式固件需实现） |
|---|---|---|
| `water` | `seconds` 或 `ml`、`reason` | `seconds` 直接作为泵运行时间；`ml` 按实测流量换算，受硬上限截断；ack 带 `requested_ms`、`ran_ms`、`est_ml`、`pump_today_ms`。流量实测前按 `config.h` 的 `PUMP_ML_PER_S_ASSUMED` 换算，`flow_calibrated: false` |
| `light` | `on`、`minutes`、`reason` | 临时覆盖计划 `minutes` 分钟，到期回到计划 |
| `photo` | `reason` | 立即拍照并上传；ack 的 `result.photo` 写上传后的路径 `/api/photos/<name>` |

## 遥测字段
`link_test` 只报：`fw, uptime_s, rssi, heap, psram_free, cam_ok, sim_light, ok, fail`。

正式固件 `vibe_main` 的字段如下（传感器读不到时该字段不出现；`soil*_pct` **【待实现】**，要等标定）：

| 字段 | 含义 |
|---|---|
| `soil1_raw`, `soil2_raw` | 两盆的电容式土壤传感器 ADC 原始值（**越大越干**），标定前只看相对变化 |
| `soil1_pct`, `soil2_pct` | 标定后的湿度 %（标定完成后才有） |
| `temp_c`, `rh_pct` | SHT31 气温、空气湿度 |
| `lux` | BH1750 光照 |
| `light_on` | 灯当前是否开着 |
| `pump_today_ms` | 今天水泵已累计运行的毫秒数（对照每日硬上限） |
| `plan_version` | 设备正在执行的计划版本（和 `plan-get` 的版本不同 = 设备还没拉到新计划） |
| `plan_exec` | v0.2 起为 `true`：设备按计划开关灯、定时浇水 |
| `light_mode` | `plan` 按计划；`override` 正在执行临时 `light` 命令，到期回到计划 |
| `time_ok` | 设备时钟是否已对准（没对准时不执行定时浇水，灯保持关） |
| `cap_run_ms`, `cap_day_ms`, `flow_ml_s`, `flow_calibrated` | 固件硬上限（单次、每日）和换算流量；`flow_calibrated: false` 表示流量是假设值 |
| `buf_rows` | 设备 flash 里还没补传的遥测条数（掉线后才会大于 0） |
| `boot_count` | 累计开机次数 |
| `rssi`, `uptime_s` | WiFi 信号、开机秒数（`uptime_s` 变小 = 设备重启过） |

掉线期间补传上来的遥测带 `buffered: true`，时间以设备采样时刻为准。

字段缺失时 bot 不要猜，在日志里写明"缺 X，基于 Y 判断"。

## 网页控制台（v0.3 relay）
`http://<服务器>:8000/dash/` 是公开只读的任务控制台：孪生、数据、照片、日志（含你写的每条 `log`）。人类在控制台解锁后下发的命令在 `state.recent_commands` 里 `command.source` 为 `human`，`reason` 以"人类干预（控制台）"开头，你可以照常把它当作已发生的事实来考虑。
