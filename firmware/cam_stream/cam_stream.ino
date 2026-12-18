// 选机位用的实时预览固件：OV2640 原始 JPEG 经原生 USB 口直出到电脑，不用 WiFi。
// 电脑端：python3 scripts/cam_preview.py，然后打开 http://localhost:8088
//
// 只用于有人在场时选机位和调焦，用完必须换回 vibe_main。
// 水泵脚全程拉低，没有任何命令能开水泵。补光灯上电就常亮，方便看清画面，可以在页面上关。
//
// 引脚和摄像头参数来自 firmware/smoke_test/config.h（唯一真源），不在这里复制：
//   PlatformIO：build_flags 加 -I ../smoke_test
//   Arduino IDE：把 ../smoke_test/config.h 和 cam_tune.h 复制到本目录（别提交）
// Arduino IDE 设置：ESP32S3 Dev Module / PSRAM: OPI PSRAM / USB CDC On Boot: Enabled / USB Mode: Hardware CDC and JTAG
//
// 帧格式（小端）：8 字节 "VIBEFRM1" | u32 JPEG 长度 | u32 JPEG 的 CRC32 | u16 宽 | u16 高 | u8 画质 | u8 灯 | u16 保留 | JPEG
// 命令（一行一条）：ping | size svga/xga/uxga | reinit | q 4..40 | set <名字> <值> | reg <地址> <掩码> <值> | light 0/1
#include <esp_camera.h>
#include <esp_log.h>
#include <esp_rom_crc.h>
#include "config.h"
#include "cam_tune.h"

#if !ARDUINO_USB_CDC_ON_BOOT
#error "请打开 USB CDC On Boot，画面走原生 USB 口"
#endif

static const uint32_t HOST_TIMEOUT_MS = 10000;

struct __attribute__((packed)) FrameHeader {
  char magic[8];
  uint32_t len, crc;
  uint16_t w, h;
  uint8_t quality, light;
  uint16_t reserved;
};

static framesize_t frameSize = CAM_PHOTO_SIZE;
static int quality = CAM_PHOTO_QUALITY;
static bool camOk = false, lightOn = false;
static uint32_t lastHost = 0;

static bool initCamera() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0;  c.ledc_timer = LEDC_TIMER_0;
  c.pin_d0 = CAM_PIN_D0; c.pin_d1 = CAM_PIN_D1; c.pin_d2 = CAM_PIN_D2; c.pin_d3 = CAM_PIN_D3;
  c.pin_d4 = CAM_PIN_D4; c.pin_d5 = CAM_PIN_D5; c.pin_d6 = CAM_PIN_D6; c.pin_d7 = CAM_PIN_D7;
  c.pin_xclk = CAM_PIN_XCLK; c.pin_pclk = CAM_PIN_PCLK; c.pin_vsync = CAM_PIN_VSYNC; c.pin_href = CAM_PIN_HREF;
  c.pin_sccb_sda = CAM_PIN_SIOD; c.pin_sccb_scl = CAM_PIN_SIOC;
  c.pin_pwdn = CAM_PIN_PWDN; c.pin_reset = CAM_PIN_RESET;
  c.xclk_freq_hz = CAM_XCLK_FREQ_HZ;
  c.pixel_format = PIXFORMAT_JPEG;
  c.frame_size = frameSize;
  c.jpeg_quality = quality;
  // 默认尺寸、画质、调校与 vibe_main 一致，看到的就是正式照片；800x600 以上内部 DRAM 放不下，改放 PSRAM
  bool big = frameSize > CAM_FRAME_SIZE;
  c.fb_count = big ? 2 : 1;
  c.fb_location = big ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  c.grab_mode = big ? CAMERA_GRAB_LATEST : CAMERA_GRAB_WHEN_EMPTY;
  return esp_camera_init(&c) == ESP_OK;
}

// 带条纹就重新初始化摄像头，不重启板子，所以补光灯不会闪
static void startCamera() {
  if (camOk) esp_camera_deinit();
  camOk = startCameraClean(initCamera);
}

static void setLight(bool on) {
  lightOn = on;
  digitalWrite(PIN_LIGHT_MOS, on ? HIGH : LOW);
}

static bool writeAll(const uint8_t* p, size_t n) {
  uint32_t last = millis();
  while (n) {
    size_t k = Serial.write(p, min(n, (size_t)2048));
    if (k) { p += k; n -= k; last = millis(); }
    else if (millis() - last > 500) return false;   // 电脑端没在读
    else delay(1);
  }
  return true;
}

static void sendFrame() {
  camera_fb_t* fb = esp_camera_fb_get();
  if (!fb) {   // 噪点多时 JPEG 会超过帧缓冲，降一档画质再试
    if (quality < 40) { quality = min(quality + 4, 40); esp_camera_sensor_get()->set_quality(esp_camera_sensor_get(), quality); }
    return;
  }
  FrameHeader h = {};
  memcpy(h.magic, "VIBEFRM1", 8);
  h.len = fb->len;
  h.crc = esp_rom_crc32_le(0, fb->buf, fb->len);
  h.w = fb->width; h.h = fb->height;
  h.quality = quality; h.light = lightOn;
  if (writeAll((const uint8_t*)&h, sizeof(h))) writeAll(fb->buf, fb->len);
  esp_camera_fb_return(fb);
}

// 调画质用：set <名字> <值>；reg <地址> <掩码> <值>（十六进制，地址 0x100 以上是 OV2640 的传感器寄存器组）
static void setParam(const String& name, int v) {
  sensor_t* z = esp_camera_sensor_get();
  if (!z) return;
  if (name == "ae_level") z->set_ae_level(z, v);
  else if (name == "aec") z->set_exposure_ctrl(z, v);
  else if (name == "aec_value") z->set_aec_value(z, v);
  else if (name == "aec2") z->set_aec2(z, v);
  else if (name == "agc") z->set_gain_ctrl(z, v);
  else if (name == "agc_gain") z->set_agc_gain(z, v);
  else if (name == "gainceiling") z->set_gainceiling(z, (gainceiling_t)v);
  else if (name == "awb") z->set_whitebal(z, v);
  else if (name == "awb_gain") z->set_awb_gain(z, v);
  else if (name == "wb_mode") z->set_wb_mode(z, v);
  else if (name == "brightness") z->set_brightness(z, v);
  else if (name == "contrast") z->set_contrast(z, v);
  else if (name == "saturation") z->set_saturation(z, v);
  else if (name == "bpc") z->set_bpc(z, v);
  else if (name == "wpc") z->set_wpc(z, v);
  else if (name == "raw_gma") z->set_raw_gma(z, v);
  else if (name == "lenc") z->set_lenc(z, v);
  else if (name == "vflip") z->set_vflip(z, v);
  else if (name == "hmirror") z->set_hmirror(z, v);
}

static void handle(const String& s) {
  lastHost = millis();
  if (s == "light 1") setLight(true);
  else if (s == "light 0") setLight(false);
  else if (s.startsWith("set ")) {
    int sp = s.indexOf(' ', 4);
    if (sp > 0 && camOk) setParam(s.substring(4, sp), s.substring(sp + 1).toInt());
  } else if (s.startsWith("reg ")) {
    unsigned reg, mask, val;
    sensor_t* z = esp_camera_sensor_get();
    if (camOk && z && sscanf(s.c_str(), "reg %x %x %x", &reg, &mask, &val) == 3) z->set_reg(z, reg, mask, val);
  }
  else if (s == "reinit") startCamera();
  else if (s.startsWith("q ")) {
    quality = constrain(s.substring(2).toInt(), 4L, 40L);
    if (camOk) esp_camera_sensor_get()->set_quality(esp_camera_sensor_get(), quality);
  } else if (s.startsWith("size ")) {
    String v = s.substring(5);
    framesize_t f = v == "uxga" ? FRAMESIZE_UXGA : v == "xga" ? FRAMESIZE_XGA : CAM_FRAME_SIZE;
    if (f == frameSize && camOk) return;
    frameSize = f;
    quality = CAM_PHOTO_QUALITY;
    startCamera();
  }
}

void setup() {
  pinMode(PIN_PUMP_MOS, OUTPUT);  digitalWrite(PIN_PUMP_MOS, LOW);
  pinMode(PIN_LIGHT_MOS, OUTPUT); digitalWrite(PIN_LIGHT_MOS, LOW);
  Serial.setTxBufferSize(8192);
  Serial.setTxTimeoutMs(100);
  Serial.begin(115200);
  esp_log_level_set("*", ESP_LOG_NONE);   // 日志会混进画面数据
  setLight(true);
  startCamera();
}

void loop() {
  static String line;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') { line.trim(); handle(line); line = ""; }
    else if (line.length() < 32) line += c;
  }
  bool host = lastHost && millis() - lastHost < HOST_TIMEOUT_MS;
  if (!camOk) { delay(1000); startCamera(); return; }
  if (host) sendFrame(); else delay(20);
}
