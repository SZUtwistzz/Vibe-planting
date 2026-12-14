// 引脚与安全上限的唯一真源。改这里必须发 PR；改上限必须附 ADR。
// 已对照《普中 ESP32-S3-WROOM-1-N16R8 原理图》核对（2026-12-14）：
//   以下引脚均避开摄像头（4-13, 15-18）、启动脚（0/3/45/46）、USB（19/20）、Flash（26-32）、八线 PSRAM（35-37）。
//   物理插接位置与面包板分线详见 docs/playbook/02-wiring-and-breadboard.md。
//   TODO(ADR)：GPIO 1 在普中板上复用 TF 卡 SD_CS（带 10K 上拉到 3.3V），会把 HW-390 电容土壤探头拉死在 4095（facts #11），
//   正式接入第 2 支土壤探头前需发 ADR 改脚（如 GPIO 14 / ADC2）或改走 I2C ADS1115。
#pragma once

#define PIN_I2C_SDA   47   // P1 内排（丝印 47，14 与 45 之间）
#define PIN_I2C_SCL   21   // P1 外排（正对内排丝印 14）
#define PIN_SOIL_1     1   // ADC1_CH0，P1 外排（正对内排丝印 45；注意板载 10K 上拉）
#define PIN_SOIL_2     2   // ADC1_CH1，P1 内排（丝印 45 往右第 1 列内排，无上下拉）
#define PIN_PUMP_MOS  41   // P1 内排（丝印 45 往右第 2 列内排）
#define PIN_LIGHT_MOS 42   // P1 外排（丝印 45 往右第 1 列外排）

// 安全硬上限（bot 无法越过）
#define PUMP_MAX_RUN_MS        3000UL  // 单次最长运行
#define PUMP_DAILY_MAX_MS     60000UL  // 每日累计上限，按实测流量换算成 ml 后再调
