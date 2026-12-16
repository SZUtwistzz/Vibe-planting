// OV2640 摄像头测试固件（串口抓拍测试 + 局域网网页预览）
// Arduino IDE 设置：
//   开发板: ESP32S3 Dev Module
//   PSRAM : OPI PSRAM（必须开启，N16R8 为 8MB 八线 PSRAM）
//   Flash : 16MB (128Mb)
// 串口 115200，输入命令：
//   c = 抓拍一帧并打印大小/耗时   d = 硬件信号与格式诊断
//   m = 切换 RGB565(BMP) / JPEG 模式   s = 打印状态   w = 重连 WiFi
//
// 使用前请先：
//   1. 复制 secrets.h.example 为 secrets.h（可直接拷贝 ../smoke_test/secrets.h）并填入 WiFi
//   2. 对照普中原理图在 config.h 填入摄像头 GPIO，并将 CAM_PINS_VERIFIED 改为 1
#include <WiFi.h>
#include <WebServer.h>
#include "esp_camera.h"
#include "esp_log.h"
#include "driver/gpio.h"
#include "config.h"
#include "secrets.h"

#if !CAM_PINS_VERIFIED
#error "请先对照普中 ESP32-S3 原理图填写 config.h 中的摄像头引脚，并将 CAM_PINS_VERIFIED 改为 1"
#endif

WebServer server(80);
bool camReady = false;
bool wifiReady = false;
bool rgbMode = false;  // 默认使用 JPEG 模式；按 m 或网页按钮可切 RGB565-BMP 模式
bool colorBar = false; // 传感器内置彩条测试

const char INDEX_HTML[] PROGMEM = R"HTML(<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>OV2640 测试预览</title>
<style>
  body { font-family: sans-serif; margin: 16px; background: #111; color: #eee; text-align: center; }
  img { max-width: 100%; border: 1px solid #444; border-radius: 6px; background: #000; }
  .bar { margin: 12px 0; display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; }
  button { padding: 8px 14px; font-size: 14px; cursor: pointer; }
  #info { color: #9cf; font-size: 13px; }
</style>
</head>
<body>
  <h3>ESP32-S3 + OV2640 摄像头测试</h3>
  <div class="bar">
    <button onclick="grab()">单拍一张</button>
    <button id="toggleBtn" onclick="toggleAuto()">暂停自动刷新</button>
    <button onclick="hit('/set_size?s=vga')">VGA 640x480</button>
    <button onclick="hit('/set_size?s=xga')">XGA 1024x768</button>
    <button onclick="hit('/set_size?s=uxga')">UXGA 1600x1200</button>
    <button onclick="hit('/toggle_mode')">切换 JPEG/BMP</button>
    <button onclick="hit('/toggle_bar')">开关彩条</button>
  </div>
  <p id="info">加载中...</p>
  <img id="preview" alt="camera preview">
  <script>
    let auto = true, timer = null;
    const img = document.getElementById('preview');
    const info = document.getElementById('info');
    function grab() {
      const t0 = performance.now();
      img.onload = () => {
        info.textContent = `已刷新 ${img.naturalWidth}x${img.naturalHeight} (${Math.round(performance.now() - t0)} ms)`;
        if (auto) timer = setTimeout(grab, 800);
      };
      img.onerror = () => {
        info.textContent = '拉取图像失败，请检查串口日志';
        if (auto) timer = setTimeout(grab, 1000);
      };
      img.src = '/frame?t=' + Date.now();
    }
    function toggleAuto() {
      auto = !auto;
      clearTimeout(timer);
      document.getElementById('toggleBtn').textContent = auto ? '暂停自动刷新' : '开启自动刷新';
      if (auto) grab();
    }
    async function hit(url) {
      clearTimeout(timer);
      info.textContent = '正在切换...';
      const res = await fetch(url);
      info.textContent = await res.text();
      grab();
    }
    grab();
  </script>
</body>
</html>)HTML";

bool initCameraEx(pixformat_t fmt, framesize_t fs, int xclkHz, bool usePsram) {
  camera_config_t cfg = {};
  cfg.ledc_channel = LEDC_CHANNEL_0;
  cfg.ledc_timer = LEDC_TIMER_0;
  cfg.pin_d0 = CAM_PIN_D0;
  cfg.pin_d1 = CAM_PIN_D1;
  cfg.pin_d2 = CAM_PIN_D2;
  cfg.pin_d3 = CAM_PIN_D3;
  cfg.pin_d4 = CAM_PIN_D4;
  cfg.pin_d5 = CAM_PIN_D5;
  cfg.pin_d6 = CAM_PIN_D6;
  cfg.pin_d7 = CAM_PIN_D7;
  cfg.pin_xclk = CAM_PIN_XCLK;
  cfg.pin_pclk = CAM_PIN_PCLK;
  cfg.pin_vsync = CAM_PIN_VSYNC;
  cfg.pin_href = CAM_PIN_HREF;
  cfg.pin_sccb_sda = CAM_PIN_SIOD;
  cfg.pin_sccb_scl = CAM_PIN_SIOC;
  cfg.pin_pwdn = CAM_PIN_PWDN;
  cfg.pin_reset = CAM_PIN_RESET;
  cfg.xclk_freq_hz = xclkHz;
  cfg.pixel_format = fmt;
  cfg.grab_mode = CAMERA_GRAB_WHEN_EMPTY;

  if (usePsram && psramFound()) {
    // JPEG 按最高 UXGA 预留 PSRAM 缓冲，方便网页在线无损切 VGA / XGA / UXGA
    cfg.frame_size = (fmt == PIXFORMAT_JPEG) ? FRAMESIZE_UXGA : fs;
    cfg.jpeg_quality = CAM_JPEG_QUALITY;
    cfg.fb_count = (fmt == PIXFORMAT_JPEG) ? 1 : 2;
    cfg.fb_location = CAMERA_FB_IN_PSRAM;
  } else {
    if (usePsram && !psramFound()) {
      Serial.println("[WARN] 未检测到 PSRAM！请在 Arduino IDE 开启 Tools -> PSRAM: OPI PSRAM");
    }
    // JPEG 单缓冲放内部 DRAM 可避开 WiFi/PSRAM 总线抢占导致的横条纹与丢帧
    cfg.frame_size = (fmt == PIXFORMAT_JPEG && fs <= FRAMESIZE_VGA) ? fs : FRAMESIZE_QVGA;
    cfg.jpeg_quality = CAM_JPEG_QUALITY;
    cfg.fb_count = 1;
    cfg.fb_location = CAMERA_FB_IN_DRAM;
  }

  esp_err_t err = esp_camera_init(&cfg);
  if (err != ESP_OK) {
    Serial.printf("[ERR] esp_camera_init 失败: 0x%x\n", err);
    return false;
  }

  delay(200);
  return true;
}

bool initCamera() {
  pixformat_t fmt = rgbMode ? PIXFORMAT_RGB565 : PIXFORMAT_JPEG;
  framesize_t fs  = rgbMode ? FRAMESIZE_QVGA   : CAM_FRAME_SIZE;
  bool usePsram   = rgbMode || (fs > FRAMESIZE_VGA);
  if (!initCameraEx(fmt, fs, CAM_XCLK_FREQ_HZ, usePsram)) {
    Serial.println("排查建议: 1) 核对 config.h 摄像头引脚; 2) 检查 FPC 排线金手指方向与卡扣; 3) 确认开启 OPI PSRAM");
    return false;
  }
  sensor_t *s = esp_camera_sensor_get();
  if (s) {
    if (!rgbMode) s->set_framesize(s, fs);
    if (colorBar) s->set_colorbar(s, 1);
    Serial.printf("[OK] 摄像头已就绪 (%s): PID=0x%02X, VER=0x%02X\n",
                  rgbMode ? "RGB565-BMP" : "JPEG", s->id.PID, s->id.VER);
  }
  return true;
}

void setCameraMode(bool useRgb) {
  rgbMode = useRgb;
  esp_camera_deinit();
  camReady = initCamera();
}

void printStatus() {
  Serial.printf("PSRAM: found=%d, size=%u KB, free=%u KB\n",
                psramFound(), ESP.getPsramSize() / 1024, ESP.getFreePsram() / 1024);
  Serial.printf("Camera: %s\n", camReady ? "READY" : "FAILED");
  if (wifiReady) {
    Serial.printf("WiFi: http://%s/  (RSSI=%d dBm)\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  } else {
    Serial.println("WiFi: 未连接");
  }
}

void testCaptureSerial() {
  if (!camReady) {
    Serial.println("[ERR] 摄像头未初始化");
    return;
  }
  unsigned long t0 = millis();
  camera_fb_t *fb = esp_camera_fb_get();
  unsigned long elapsed = millis() - t0;
  if (!fb) {
    Serial.printf("[ERR] 抓拍失败 (fb == nullptr, 耗时 %lu ms)\n", elapsed);
    return;
  }
  Serial.printf("[OK] 抓拍成功: %ux%u, %u bytes, 耗时 %lu ms\n",
                fb->width, fb->height, fb->len, elapsed);
  esp_camera_fb_return(fb);
}

void probePinActivity(const char *name, int pin, uint32_t windowMs) {
  int prev = gpio_get_level(static_cast<gpio_num_t>(pin));
  uint32_t edges = 0;
  unsigned long endMs = millis() + windowMs;
  while (millis() < endMs) {
    int cur = gpio_get_level(static_cast<gpio_num_t>(pin));
    if (cur != prev) {
      edges++;
      prev = cur;
    }
  }
  Serial.printf("  %-5s (GPIO %2d): %lu ms 内跳变 %lu 次 (当前电平=%d)\n",
                name, pin, static_cast<unsigned long>(windowMs),
                static_cast<unsigned long>(edges), prev);
}

void inspectRgbBits(const camera_fb_t *fb) {
  uint8_t seen1 = 0, seen0 = 0;
  for (size_t i = 0; i < fb->len; i++) {
    seen1 |= fb->buf[i];
    seen0 |= static_cast<uint8_t>(~fb->buf[i]);
  }
  uint8_t active = seen1 & seen0;
  Serial.printf("  D0..D7 数据线跳变检查 (1=正常跳变, 0=卡死): 0x%02X [", active);
  for (int b = 7; b >= 0; b--) Serial.print((active >> b) & 1);
  Serial.print("]\n  前 12 字节:");
  for (size_t i = 0; i < 12 && i < fb->len; i++) Serial.printf(" %02X", fb->buf[i]);
  Serial.println();
}

void tryCaptureMode(const char *label, pixformat_t fmt, framesize_t fs, int xclkHz, bool usePsram) {
  Serial.printf("--- %s ---\n", label);
  esp_camera_deinit();
  if (!initCameraEx(fmt, fs, xclkHz, usePsram)) return;
  unsigned long t0 = millis();
  camera_fb_t *fb = esp_camera_fb_get();
  unsigned long elapsed = millis() - t0;
  if (fb) {
    Serial.printf("[OK] 成功: %ux%u, %u bytes, 耗时 %lu ms\n",
                  fb->width, fb->height, fb->len, elapsed);
    if (fmt == PIXFORMAT_RGB565) inspectRgbBits(fb);
    esp_camera_fb_return(fb);
  } else {
    Serial.printf("[ERR] 失败 (耗时 %lu ms)\n", elapsed);
  }
}

void diagnoseCamera() {
  if (!camReady) {
    Serial.println("[ERR] 摄像头未初始化，无法诊断");
    return;
  }
  Serial.println("--- 1. 采样同步/时钟引脚信号 ---");
  probePinActivity("VSYNC", CAM_PIN_VSYNC, 400);
  probePinActivity("HREF",  CAM_PIN_HREF,  100);
  probePinActivity("PCLK",  CAM_PIN_PCLK,   50);

  tryCaptureMode("2. QQVGA RGB565 (10MHz)", PIXFORMAT_RGB565, FRAMESIZE_QQVGA, 10000000, true);
  tryCaptureMode("3. VGA JPEG (10MHz)",     PIXFORMAT_JPEG,   FRAMESIZE_VGA,   10000000, true);
  tryCaptureMode("4. VGA JPEG (20MHz)",     PIXFORMAT_JPEG,   FRAMESIZE_VGA,   20000000, true);

  esp_camera_deinit();
  camReady = initCamera();
}

void connectWifi() {
  if (String(WIFI_SSID) == "your-ssid") {
    Serial.println("[INFO] secrets.h 尚未填写 WiFi，跳过联网（仍可用串口命令 c 测抓拍）");
    wifiReady = false;
    return;
  }
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("WiFi connecting");
  for (int i = 0; i < 30 && WiFi.status() != WL_CONNECTED; i++) {
    delay(500);
    Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    wifiReady = true;
    Serial.printf("\n[OK] 浏览器打开: http://%s/\n", WiFi.localIP().toString().c_str());
  } else {
    wifiReady = false;
    Serial.println("\n[WARN] WiFi 连接超时，仍可用串口命令 c 测试抓拍");
  }
}

void writeAll(WiFiClient &client, const uint8_t *data, size_t len) {
  size_t sent = 0;
  while (sent < len && client.connected()) {
    size_t n = client.write(data + sent, len - sent);
    if (n == 0) { delay(1); continue; }
    sent += n;
  }
}

void sendBmpResponse(const camera_fb_t *fb) {
  const uint32_t w = fb->width;
  const uint32_t h = fb->height;
  if (w > 320 || fb->format != PIXFORMAT_RGB565) {
    server.send(500, "text/plain", "Unsupported BMP frame");
    return;
  }
  const uint32_t rowBytes = w * 3;
  const uint32_t pad = (4 - (rowBytes % 4)) % 4;
  const uint32_t stride = rowBytes + pad;
  const uint32_t imgSize = stride * h;
  const uint32_t fileSize = 54 + imgSize;

  uint8_t hdr[54] = {
    'B', 'M',
    static_cast<uint8_t>(fileSize), static_cast<uint8_t>(fileSize >> 8),
    static_cast<uint8_t>(fileSize >> 16), static_cast<uint8_t>(fileSize >> 24),
    0, 0, 0, 0,
    54, 0, 0, 0,
    40, 0, 0, 0,
    static_cast<uint8_t>(w), static_cast<uint8_t>(w >> 8),
    static_cast<uint8_t>(w >> 16), static_cast<uint8_t>(w >> 24),
    static_cast<uint8_t>(h), static_cast<uint8_t>(h >> 8),
    static_cast<uint8_t>(h >> 16), static_cast<uint8_t>(h >> 24),
    1, 0,
    24, 0,
    0, 0, 0, 0,
    static_cast<uint8_t>(imgSize), static_cast<uint8_t>(imgSize >> 8),
    static_cast<uint8_t>(imgSize >> 16), static_cast<uint8_t>(imgSize >> 24),
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  };

  server.sendHeader("Cache-Control", "no-store");
  server.setContentLength(fileSize);
  server.send(200, "image/bmp", "");
  WiFiClient client = server.client();
  writeAll(client, hdr, sizeof(hdr));

  uint8_t rowBuf[320 * 3 + 4];
  for (int y = static_cast<int>(h) - 1; y >= 0; y--) {
    const uint8_t *src = fb->buf + y * w * 2;
    for (uint32_t x = 0; x < w; x++) {
      uint16_t px = (static_cast<uint16_t>(src[2 * x]) << 8) | src[2 * x + 1];
      rowBuf[3 * x + 0] = static_cast<uint8_t>((px & 0x1F) * 255 / 31);
      rowBuf[3 * x + 1] = static_cast<uint8_t>(((px >> 5) & 0x3F) * 255 / 63);
      rowBuf[3 * x + 2] = static_cast<uint8_t>(((px >> 11) & 0x1F) * 255 / 31);
    }
    for (uint32_t p = 0; p < pad; p++) rowBuf[rowBytes + p] = 0;
    writeAll(client, rowBuf, stride);
  }
}

void setupWebServer() {
  static bool serverStarted = false;
  if (serverStarted) return;
  serverStarted = true;

  server.on("/", HTTP_GET, []() {
    server.send_P(200, "text/html; charset=utf-8", INDEX_HTML);
  });
  server.on("/favicon.ico", HTTP_GET, []() {
    server.send(204);
  });
  server.on("/toggle_mode", HTTP_GET, []() {
    setCameraMode(!rgbMode);
    server.send(200, "text/plain; charset=utf-8",
                rgbMode ? "已切换到 RGB565-BMP 模式" : "已切换到 JPEG 模式");
  });
  server.on("/toggle_bar", HTTP_GET, []() {
    colorBar = !colorBar;
    sensor_t *s = esp_camera_sensor_get();
    if (s) s->set_colorbar(s, colorBar ? 1 : 0);
    server.send(200, "text/plain; charset=utf-8",
                colorBar ? "彩条测试: 开" : "彩条测试: 关");
  });
  server.on("/set_size", HTTP_GET, []() {
    if (rgbMode) {
      server.send(400, "text/plain; charset=utf-8", "请先切回 JPEG 模式再调高清分辨率");
      return;
    }
    String arg = server.arg("s");
    framesize_t target = FRAMESIZE_XGA;
    const char *label = "XGA (1024x768)";
    if (arg == "vga")       { target = FRAMESIZE_VGA;  label = "VGA (640x480)"; }
    else if (arg == "uxga") { target = FRAMESIZE_UXGA; label = "UXGA (1600x1200)"; }
    sensor_t *s = esp_camera_sensor_get();
    if (s) s->set_framesize(s, target);
    server.send(200, "text/plain; charset=utf-8", String("分辨率已切为 ") + label);
  });
  auto handleFrame = []() {
    if (!camReady) {
      server.send(503, "text/plain", "Camera not ready");
      return;
    }
    camera_fb_t *fb = esp_camera_fb_get();
    if (!fb) {
      server.send(500, "text/plain", "Capture failed");
      return;
    }
    if (fb->format == PIXFORMAT_RGB565) {
      sendBmpResponse(fb);
    } else {
      server.sendHeader("Cache-Control", "no-store");
      server.send_P(200, "image/jpeg", reinterpret_cast<const char *>(fb->buf), fb->len);
    }
    esp_camera_fb_return(fb);
  };
  server.on("/frame", HTTP_GET, handleFrame);
  server.on("/jpg",   HTTP_GET, handleFrame);
  server.on("/bmp",   HTTP_GET, handleFrame);
  server.begin();
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  esp_log_level_set("*", ESP_LOG_INFO);
  Serial.println("\n=== OV2640 摄像头测试 ===");
  camReady = initCamera();
  connectWifi();
  if (wifiReady) setupWebServer();
  printStatus();
  Serial.println("命令: c=抓拍测试  d=信号与格式诊断  m=切换RGB/JPEG  s=状态  w=重连WiFi");
}

void loop() {
  if (wifiReady) server.handleClient();
  if (!Serial.available()) return;
  char cmd = Serial.read();
  switch (cmd) {
    case 'c': testCaptureSerial(); break;
    case 'd': diagnoseCamera(); break;
    case 'm': setCameraMode(!rgbMode); break;
    case 's': printStatus(); break;
    case 'w': connectWifi(); if (wifiReady) setupWebServer(); break;
    default: break;
  }
}
