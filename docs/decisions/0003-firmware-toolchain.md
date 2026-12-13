# ADR-0003 固件工具链：PlatformIO + Arduino 框架（pioarduino）

- 状态：已接受
- 日期：2026-12-13
- 提出人：young（与 Claude 对齐）

## 背景
板子是普中"ESP32S3 AI 机器视觉"开发板，芯片 ESP32-S3 N16R8（16MB Flash + 8MB 八线 PSRAM），自带 OV2640 摄像头座。
young 之前课程用 Arduino。仓库由两个人和多个 agent（Codex、Claude、Grok）一起改，需要"拉下来就能编出一样的结果"，最好能在 GitHub 上自动编译。

## 决定
- 工具：VS Code + PlatformIO，框架用 Arduino（写法和课上一样）。
- 平台：社区维护的 pioarduino `platform-espressif32`，对应 arduino-esp32 **3.3.x**。版本在每个 `platformio.ini` 里写死成 release 地址。
- 板型：基于 `esp32-s3-devkitc-1`，覆盖为 16MB QIO Flash + OPI PSRAM（`memory_type = qio_opi`），定义 `BOARD_HAS_PSRAM`。
- 分区：`default_16MB.csv`（2 × 6.25MB App 用于以后 WiFi OTA，约 3.4MB 文件系统，用 LittleFS）。
- 串口：烧录和日志走板上印 **UART** 的 Type-C 口（CH340 → UART0），`ARDUINO_USB_CDC_ON_BOOT=0`。印 **USB** 的口（原生 USB，GPIO19/20）暂不用。
- 第三方库用 GitHub 地址加 tag 锁版本，不走 PlatformIO 注册中心。
- CI：`.github/workflows/firmware-build.yml` 在 PR 上编译所有固件。
- Arduino IDE 只作为备用，设置见 `docs/playbook/02-firmware-toolchain.md`。

## 备选方案及为什么不选
- **只用 Arduino IDE**：板型、分区、库版本都在每个人的菜单里，没法进仓库，agent 和 CI 也难用。
- **官方 PlatformIO `espressif32` 平台**：仍停在 arduino-esp32 2.x，S3 摄像头和新 API 支持较旧。
- **ESP-IDF**：能力最强，但学习成本高，两周项目不划算。

## 后果
- 首次编译要下载约 1GB 工具链，之后有缓存。
- pioarduino 是社区项目，升级平台版本时要改 `platformio.ini` 里的地址并在 PR 里说明。
- Arduino IDE 的分区菜单里没有完全相同的选项，备用时用"16M Flash (3MB APP/9.9MB FATFS)"，与 PlatformIO 的分区不一致，OTA 时要以 PlatformIO 为准。
