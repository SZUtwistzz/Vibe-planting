# 01 硬件冒烟测试

目的：在搭架子之前，逐个确认每个电子件是好的、引脚是对的。每一项通过后，把结果写进 `../verified-facts/facts.md`。

固件：`firmware/smoke_test/`（Arduino IDE 或 PlatformIO 都行）。串口 115200，输入单个字母执行一项测试。
物理针脚在普中板 `P1/J5/P2` 上的具体位置、170 孔面包板分线方法与模块避坑见 **[02-wiring-and-breadboard.md](02-wiring-and-breadboard.md)**。

## 0. 准备
- [ ] 对照**普中 ESP32-S3 N16R8 原理图**核对 `config.h` 的引脚，避开：摄像头占用的脚、GPIO 0/3/45/46（启动配置脚）、19/20（USB）、26–32（flash）、35–37（八线 PSRAM）
- [ ] Arduino IDE 装好 esp32 开发板包，开发板选 `ESP32S3 Dev Module`，PSRAM 选 `OPI PSRAM`
- [ ] 安装库：`Adafruit SHT31`、`BH1750`（作者 claws）、`RTClib`（Adafruit）
- [ ] 复制 `secrets.h.example` 为 `secrets.h`，填入 WiFi

## 1. I2C 扫描（命令 `i`）
接线：SHT31、BH1750、DS3231 并联到同一组 SDA/SCL，模块用 3.3 V 供电。
- 通过标准：扫描到 `0x44`（SHT31）、`0x23`（BH1750）、`0x68`（DS3231）。DS3231 小板上常带 `0x57` EEPROM，出现也正常

## 2. 传感器读数（命令 `r`）
- [ ] 温湿度合理（室内大约 15–30 °C）
- [ ] 用手遮住 BH1750，lux 明显下降
- [ ] 土壤传感器：在空气、干椰糠、湿椰糠、一杯水里各记一次 ADC 原始值，作为标定数据写进 facts
- [ ] DS3231 时间正确（命令 `t` 用编译时间对时）

## 3. 水泵（命令 `p`，固件限制最多运行 3 s）
接线：USB 水泵剪开 USB 线，5 V 经 MOS 模块输出端接水泵；水泵两端反向并联 1N5819（防反峰）。
- [ ] 水泵放进装水的杯子，输出接硅胶管和量杯
- [ ] 输入 `p`，水泵运行 3 s 后自动停
- [ ] **记录 3 s 出水量 ml**，算出 ml/s，写进 facts（软件按这个数换算浇水量）

## 4. 补光灯（命令 `l` 切换）
只有一个 MOS 模块，所以先把水泵换下来，接灯带测试。
- [ ] 灯带能开关

## 5. WiFi（命令 `w`）
- [ ] 在宿舍阳台的位置连上 WiFi，记录 RSSI（低于 -75 dBm 要考虑挪路由或换天线）

## 6. 摄像头（已验证引脚）
冒烟测试先不含 OV2640。普中板实测摄像头引脚见 `firmware/cam_test/config.h`（已修正原理图 D1/D3/D4 丝印偏差），单独测试使用 `firmware/cam_test/cam_test.ino`。

## 通过后
- 拍一张接线照片，存为 `docs/verified-facts/evidence/2026-12-13-smoke-wiring.jpg`
- 在 facts.md 填写结果，然后发 PR
