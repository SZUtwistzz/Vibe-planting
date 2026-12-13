// 引脚与安全上限的唯一真源。改这里必须发 PR；改上限必须附 ADR。
// TODO(硬件)：对照普中 ESP32-S3 N16R8 原理图核对，避开摄像头引脚、
// GPIO 0/3/45/46（启动配置）、19/20（USB）、26-32（flash）、35-37（八线 PSRAM）。
#pragma once

#define PIN_I2C_SDA   47
#define PIN_I2C_SCL   21
#define PIN_SOIL_1     1   // ADC1_CH0
#define PIN_SOIL_2     2   // ADC1_CH1
#define PIN_PUMP_MOS  41
#define PIN_LIGHT_MOS 42

// 安全硬上限（bot 无法越过）
#define PUMP_MAX_RUN_MS        3000UL  // 单次最长运行
#define PUMP_DAILY_MAX_MS     60000UL  // 每日累计上限，按实测流量换算成 ml 后再调
