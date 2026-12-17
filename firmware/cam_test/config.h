// 摄像头测试引脚与参数配置（firmware/cam_test 唯一真源）
// 引脚已按《普中 ESP32-S3-WROOM-1-N16R8 原理图》+ 实物实测核对完成：
//   注意：原理图 PDF 中 OV_D1/D3/D4 标注为 12/9/10，但 2026-12-14 实测 PCB 实际走线为
//   ESP32S3-EYE 顺序：D1=9, D3=10, D4=12（切到此顺序后画面色彩完全正常）。
//   摄像头占用: GPIO 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18
//   与 firmware/smoke_test/config.h (1, 2, 21, 41, 42, 47) 无冲突
//   避开 S3 禁用引脚: 19/20(USB), 26-32(Flash), 35-37(八线 PSRAM)
#pragma once

#define CAM_PINS_VERIFIED 1

#define CAM_PIN_PWDN   -1   // 原理图 R2(10K) 下拉到 GND，常开
#define CAM_PIN_RESET  -1   // 原理图 R1(10K) 上拉到 VCC3.3
#define CAM_PIN_XCLK   15   // OV_XCLK -> IO15
#define CAM_PIN_SIOD    4   // OV_SDA  -> IO4  (SIO_D)
#define CAM_PIN_SIOC    5   // OV_SCL  -> IO5  (SIO_C)

#define CAM_PIN_D0     11   // Y2 -> IO11
#define CAM_PIN_D1      9   // Y3 -> IO9  （实测修正：原理图误标为 12）
#define CAM_PIN_D2      8   // Y4 -> IO8
#define CAM_PIN_D3     10   // Y5 -> IO10 （实测修正：原理图误标为 9）
#define CAM_PIN_D4     12   // Y6 -> IO12 （实测修正：原理图误标为 10）
#define CAM_PIN_D5     18   // Y7 -> IO18
#define CAM_PIN_D6     17   // Y8 -> IO17
#define CAM_PIN_D7     16   // Y9 -> IO16

#define CAM_PIN_VSYNC   6   // OV_VSYNC -> IO6
#define CAM_PIN_HREF    7   // OV_HREF  -> IO7
#define CAM_PIN_PCLK   13   // OV_PCLK  -> IO13

// 采集参数（8MHz 抗干扰最稳；定机位推荐 XGA 1024x768 + 画质 8，最高支持 UXGA 1600x1200）
#define CAM_XCLK_FREQ_HZ  8000000
#define CAM_FRAME_SIZE    FRAMESIZE_XGA   // 1024x768；兼顾看清 5cm 刻度尺、发芽数与秒传速度
#define CAM_JPEG_QUALITY  8               // 0-63，越小画质越高（8-10 细节最清晰）
