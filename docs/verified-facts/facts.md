# Verified facts（只收实测过的）

规则：一行一个事实。必须写日期、测量人、方法、证据。推翻旧事实时不删除，在旧行写"已被 #N 取代"。

| # | 日期 | 事实 | 测量人 | 方法 / 证据 |
|---|---|---|---|---|
| 1 | 2026-12-11 | 阳台可用面积约 0.7 × 0.7 m，朝南，置物架放北侧墙角 | young | 目测（待卷尺复测） |
| 2 | 2026-12-11 | 宿舍每天 0:00–6:00 断电断网（对系统的影响见 #9） | young | 学校规定 |
| 3 | 2026-12-13 | Grok bot 云电脑支持定时任务（最短 5 min）和 Webhook 唤醒；持久 Linux 环境，有 Python 3.13、Node 24、curl；能读图；适合出站，不适合开放入站端口 | Grok bot 自测，young 转述 | Grok bot 在其云电脑上执行并汇报 |
| 4 | 2026-12-13 | Grok bot 云电脑、young 的 Mac 都能访问腾讯云轻量服务器 `:8000/health`（HTTP 200）；Mac 往返 32–38 ms | young / Claude（远程会话） | curl |
| 5 | 2026-12-13 | ESP32-S3 经 iPhone 个人热点访问腾讯云 `:8000/health`：20/21 次 HTTP 200，57–281 ms，RSSI −44 至 −50 dBm（首次失败发生在热点刚就绪时） | young | `firmware/wifi_test`，[串口日志](evidence/2026-12-13-e2-esp32-relay-health.log) |
| 6 | 2026-12-14 | ESP32-S3 经常驻宿舍的 Android 手机热点（2.4 GHz、WPA2）连上 2.5 s，访问腾讯云 `:8000/health` 3/3 次 HTTP 200，52–148 ms，RSSI −35 dBm；ESP32 正式联网用这台手机热点 | young | `firmware/wifi_test` v2，[串口日志](evidence/2026-12-14-e2-esp32-android-hotspot.log) |
| 7 | 2026-12-14 | 普中 ESP32-S3-WROOM-1-N16R8 + OV2640（120° 异面 FPC）：Arduino IDE 需开 OPI PSRAM（实测 8192 KB）；异面 FPC 插主板下接座需金手指朝下；PCB 实际数据线为 ESP32S3-EYE 顺序（D1=9、D3=10、D4=12，原理图 PDF 误标为 12/9/10）；与 smoke_test 引脚无冲突（IO1 板载 SD_CS 10K 上拉） | 队友 | 实测串口日志（PID=0x26 VER=0x42、RGB565 38ms 出图）与网页预览（RGB565-BMP / VGA JPEG），配置见 `firmware/cam_test/config.h` |
| 8 | 2026-12-14 | 最小数据链路跑通：relay v0.1 部署在腾讯云（systemd 开机自启），自己的普中 ESP32-S3 经 Android 热点上报遥测 130–200 ms、传 640×480 JPEG（约 15 KB）300–515 ms（开机首张 2.8 s）；bot 下发的 photo / light 命令 12–22 s 内被执行并 ack；90 s 内 13 次请求 0 失败。烧录 921600 波特率失败，460800 可用 | young / Claude（远程会话） | `relay/e2e_check.py` 11/11 ×2，`firmware/link_test`，[日志](evidence/2026-12-14-link-test-relay-roundtrip.log) |
| 9 | 2026-12-14 | 宿舍 0:00–6:00 仍断市电，但系统由充电宝持续供电、经手机流量热点联网，所以系统 24 小时不断电不断网（待跨夜实测） | young | young 告知 |
| 10 | 2026-12-14 | `BH1750（GY-302，0x23）` 与 `SHT31 红板（0x44）` 经 170 孔迷你面包板并联到 `PIN_I2C_SDA / PIN_I2C_SCL`（3.3 V 供电）实测通过：`smoke_test` 识别 `SHT31=1 BH1750=1`，室内读数 `26.30–26.40 °C, 45.7–46.1 %RH`；SHT31 红板背面 `2.4V-2.5V` 为丝印误印，3.3 V 正常 | 队友 | `firmware/smoke_test` 串口输出，接法见 `docs/playbook/02-wiring-and-breadboard.md` |
| 11 | 2026-12-14 | 电容土壤传感器 `HW-390 V2.0.0` 接普中板 `PIN_SOIL_2`（无板载上下拉）浸水 ADC 原始值稳定为 `1483–1495`；接 `PIN_SOIL_1`（板上复用 TF 卡 `SD_CS`，带 `RP1` 10K 上拉到 3.3 V）时因探头峰值检波高阻输出被恒定拉死在满量程 `4095`，不能直连第 1 路探头 | 队友 | `firmware/smoke_test` 对比实测（`#1=4095 #2=1483~1495`）+ 普中原理图核对 |
| 12 | 2026-12-14 | 首颗到货的 `ZX-517` MOS 模块控制孔（`TRIG/PWM`、`GND`）出厂未焊排针；改用普中板载 5 V 继电器（`PIN_LIGHT_MOS` 连 `J5` 的 `REL`，绿端子 `P2` 的 `COM/NO` 串入外部 5 V 正极）实测首次可点亮 5 V USB 植物灯带，后续关断再开未亮（待复测排查充电宝空载休眠或压线接触） | 队友 | `firmware/smoke_test` 命令 `l` 实物测试 |
| 13 | 2026-12-14 | Grok bot 在自己的云电脑上装好 `bot/vibe.py` 并跑通 state / snap / photo / log；它能下载并描述 OV2640 照片。试运行中 ESP32 WiFi 掉线约 14 min 后自动恢复（`uptime_s` 连续，未重启），掉线期间排队的拍照命令 #7 在恢复后自动执行 | Grok bot / young | Grok 试运行回报，relay 日志 id 3 |
| 14 | 2026-12-17 | USB 潜水泵最大扬程约 120 cm（水管垂直提起，水最多升到这个高度；高于上架所需的约 40 cm）。从空管开泵到水位稳定在约 120 cm 约需 9 s。40 cm 处的流量还没测 | young | `firmware/pump_bench` 连续运行，目测水管内水位，young 口头报告 |
| 15 | 2026-12-17 | relay v0.1 的 SQLite 连接用完不关，连续运行 3 天后占满 1024 个文件句柄（其中 1014 个是 `relay.db`），带 token 的接口全部被断开，`/health` 仍为 200。v0.2 修复后 150 次请求句柄数保持 4 个 | young / Claude（远程会话） | 服务器 `/proc/<pid>/fd` 与 `journalctl`（`unable to open database file`） |
| 16 | 2026-12-17 | `vibe_main` 经 relay 端到端可用：真实传感器遥测、拍照、开关灯（BH1750 0 → 40–44 lux，到时自动关）、水泵 3 s 命令 ack；Grok bot 按 young 的 prompt 完成同样操作（命令 #18–#21）。定时 / 事件自主唤醒还没证明，水泵出水量未测 | young / Claude / Grok bot | relay 命令与遥测记录 |
| 17 | 2026-12-17 | OV2640 每次初始化后，画面随机带或不带横条纹，直到下次初始化都不变；8 / 10 / 16 / 20 MHz XCLK 都会出现。检测到条纹就重新初始化可以避开（连续 8 次重新初始化或换分辨率后都无条纹） | Claude（远程会话） | `firmware/cam_stream` 经 USB 取图，比较行均值的逐行跳变 |
| 18 | 2026-12-17 | 相机固定在后横梁后，两盘都在画面里，焦点清楚。晚上补光灯开时，`cam_tune.h` 的参数让白色苗盘不再大片发白；经 relay 连拍 11 张 1600×1200 照片（约 130 KB）都完整、无条纹。灯关时苗盘几乎全黑，照片不能用来判断长势。白天窗户逆光还没测 | young（固定）/ Claude | 证据图上为调参前、下为调参后：`evidence/2026-12-17-camera-tuning.jpg`；relay 照片 12-17 18:44–18:50 |
| 19 | 2026-12-17 | 水路装好后（单向阀箭头朝苗盘），连续抽水 60 s，盒底积水目测约 1–2 cm；按标称底面积 14.3 × 18.2 cm（约 260 cm²）估算为 260–520 ml，即约 4–9 ml/s。没有量杯，底盘实际尺寸未量，不算标定。每次抽 3 s 共 4 次时，只有滴灌侧出水 | young 现场目测 |

## 待测（测完移到上表）
- 水泵流量 ml/s（冒烟测试第 3 项）
- 水路装好后：空管开泵到滴头出水要几秒；停泵 30 min 后再开要几秒（单向阀是否保住管内水）。决定单次 3 s 上限够不够用
- 土壤传感器 ADC 标定：空气 / 干 / 湿 / 水
- 每天耗水量（两盆）
- 0:00 断市电 / 6:00 来电时充电宝切换，ESP32 会不会重启
- 两个 20000 mAh 充电宝在灯开、灯关两种情况下各能撑多久
- 阳台 WiFi RSSI（#6 为桌边测得，需在阳台架子位置复测）
- 白天（窗户逆光）照片的曝光和颜色，灯开、灯关各一张
- 相机粘牢 24 h 后，画面和 12-17 的照片相比有没有位移
