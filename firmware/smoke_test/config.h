// 引脚与安全上限的唯一真源。改这里必须发 PR；改上限必须附 ADR。
// 已对照《普中 ESP32-S3-WROOM-1-N16R8 原理图》核对（2026-12-14）：
//   以下引脚均避开摄像头（4-13, 15-18）、启动脚（0/3/45/46）、USB（19/20）、Flash（26-32）、八线 PSRAM（35-37）。
//   物理插接位置与面包板分线详见 docs/playbook/02-wiring-and-breadboard.md 与 03-full-rebuild-and-control-guide.md。
//   ADR-0003：GPIO 1 在普中板上复用 TF 卡 SD_CS（带 10K 上拉到 3.3V），会把 HW-390 电容土壤探头拉死在 4095（facts #11），
//   正式双路土壤采集改走 I2C ADS1115（0x48，A0/A1）；下方 PIN_SOIL_1/2 仅作未接 ADS1115 时的调试回退保留。
#pragma once

#define PIN_I2C_SDA   47   // P1 内排（丝印 47，14 与 45 之间）
#define PIN_I2C_SCL   21   // P1 外排（正对内排丝印 14）
#define PIN_SOIL_1     1   // 回退用；注意板载 10K 上拉，正式土壤请接 ADS1115 A0
#define PIN_SOIL_2     2   // 回退用；P1 内排（丝印 45 往右第 1 列内排），正式土壤请接 ADS1115 A1
#define PIN_PUMP_MOS  41   // P1 内排（丝印 45 往右第 2 列内排）
#define PIN_LIGHT_MOS 42   // P1 外排（丝印 45 往右第 1 列外排）

// I2C 外设扩展（ADR-0003）
#define ADS1115_ADDR    0x48
#define SOIL_1_ADS_CH   0
#define SOIL_2_ADS_CH   1

// OV2640 摄像头引脚（实测普中板 PCB 为 ESP32S3-EYE 顺序：D1=9, D3=10, D4=12）
#define CAM_PIN_PWDN   -1
#define CAM_PIN_RESET  -1
#define CAM_PIN_XCLK   15
#define CAM_PIN_SIOD    4
#define CAM_PIN_SIOC    5
#define CAM_PIN_D0     11
#define CAM_PIN_D1      9
#define CAM_PIN_D2      8
#define CAM_PIN_D3     10
#define CAM_PIN_D4     12
#define CAM_PIN_D5     18
#define CAM_PIN_D6     17
#define CAM_PIN_D7     16
#define CAM_PIN_VSYNC   6
#define CAM_PIN_HREF    7
#define CAM_PIN_PCLK   13

#define CAM_XCLK_FREQ_HZ  8000000
#define CAM_FRAME_SIZE    FRAMESIZE_SVGA  // 800x600放内部DRAM，兼顾清晰度且无PSRAM总线横条纹
#define CAM_JPEG_QUALITY  10              // 0-63，越小画质越高
// 正式照片（vibe_main、cam_stream）：1600x1200 放 PSRAM，画质调校见 cam_tune.h
#define CAM_PHOTO_SIZE    FRAMESIZE_UXGA
#define CAM_PHOTO_QUALITY 8

// 安全硬上限（bot 无法越过）
#define PUMP_MAX_RUN_MS       30000UL  // 单次最长运行（ADR-0007）
#define PUMP_DAILY_MAX_MS     60000UL  // 每日累计上限，按实测流量换算成 ml 后再调

// 【假设，未实测】ml 换算成运行时间用；按 docs/playbook/05-water-path.md 量出真实 ml/s 后改这里。
// 它只影响换算，不影响上面两个硬上限。
#define PUMP_ML_PER_S_ASSUMED  5.0f
