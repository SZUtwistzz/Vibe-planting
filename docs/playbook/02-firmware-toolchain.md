# 02 固件编译与烧录环境

适用板子：普中"ESP32S3 AI 机器视觉"开发板（ESP32-S3 **N16R8**）。为什么这样选，见 [ADR-0003](../decisions/0003-firmware-toolchain.md)。

## 一句话
用 **VS Code + PlatformIO** 编译，框架还是 Arduino。每个固件目录（如 `firmware/smoke_test/`）里的 `platformio.ini` 已经写好了板型、Flash、PSRAM、分区、库版本，不用自己在菜单里选。

## 板上两个 Type-C 口插哪个
- 烧录和看串口日志：插印 **UART** 的口（板载 CH340 串口芯片，连 ESP32 的 UART0）。
- 印 **USB** 的口是 ESP32-S3 原生 USB（GPIO19/20），目前不用。

## Mac 安装（一次性）
1. 装 [VS Code](https://code.visualstudio.com/)，在扩展里搜索并安装 **PlatformIO IDE**，装完重启 VS Code。
2. 用数据线（要能传数据，不是只能充电的线）把板子的 **UART** 口接到 Mac。
3. 终端执行 `ls /dev/cu.*`，应该出现 `/dev/cu.usbserial-xxxx` 或 `/dev/cu.wchusbserial-xxxx`。
   - 没有出现：先换一根线、换一个口。还不行再装 WCH 官方的 CH34x macOS 驱动，并在"系统设置 → 隐私与安全性"里允许。
4. VS Code → 文件 → 打开文件夹，选 `firmware/smoke_test/`（要打开有 `platformio.ini` 的那一层，不是仓库根目录）。
5. 第一次打开会自动下载工具链，约 1GB，耐心等状态栏转完。

Windows 步骤一样，第 3 步改为在"设备管理器 → 端口"里看到 `USB-SERIAL CH340 (COMx)`。

## 日常操作
在 VS Code 底部状态栏点按钮，或在该目录的终端里执行：

| 做什么 | 命令 |
|---|---|
| 编译 | `pio run` |
| 编译并烧录 | `pio run -t upload` |
| 打开串口监视器（115200） | `pio device monitor` |
| 清理重编 | `pio run -t clean` |

第一次编译前：复制 `secrets.h.example` 为 `secrets.h`，填入 WiFi。`secrets.h` 已被 `.gitignore` 忽略，不会提交。

## 烧录失败时
- 报 `Failed to connect` / `No serial data received`：按住板上 **BOOT** 键，按一下 **RST**，松开 BOOT，再重新上传。
- 端口被占用：先关掉串口监视器再上传。
- 上传速度是 921600。线太长或接触不好时，可以在 `platformio.ini` 里临时改成 `upload_speed = 460800`，别提交这个改动。

## 怎么判断 PSRAM 和 Flash 正确
在固件 `setup()` 里临时加一行：
```cpp
Serial.printf("Flash %u MB, PSRAM %u KB\n", ESP.getFlashChipSize() >> 20, ESP.getPsramSize() >> 10);
```
预期是 `Flash 16 MB, PSRAM 8192 KB` 左右。实测结果写进 `../verified-facts/facts.md`。

## 新增一个固件
复制 `firmware/smoke_test/platformio.ini` 到新目录，改 `lib_deps`，然后把目录名加进 `.github/workflows/firmware-build.yml` 的 `matrix.project`。引脚仍然只写在该目录的 `config.h`。

## 自动编译（CI）
每个改动 `firmware/` 的 PR，GitHub Actions 都会用同一份 `platformio.ini` 编译一遍（`firmware-build`）。CI 红了就不要合并。

## 备用：Arduino IDE
只在 PlatformIO 出问题时用。开发板管理器装 **esp32 by Espressif 3.3.x**，然后在"工具"菜单里选：

| 菜单项 | 选择 |
|---|---|
| 开发板 | ESP32S3 Dev Module |
| USB CDC On Boot | Disabled |
| Flash Mode | QIO 80MHz |
| Flash Size | 16MB (128Mb) |
| Partition Scheme | 16M Flash (3MB APP/9.9MB FATFS) |
| PSRAM | OPI PSRAM |
| Upload Mode | UART0 / Hardware CDC |
| Upload Speed | 921600 |
| 端口 | UART 口对应的 `cu.usbserial-…` / `cu.wchusbserial-…` |

库用"库管理器"安装，版本要和 `platformio.ini` 的 `lib_deps` 里的 tag 一致。注意：Arduino IDE 的分区（3MB App）和 PlatformIO 的（6.25MB App）不一样，以后做 OTA 时以 PlatformIO 为准。
