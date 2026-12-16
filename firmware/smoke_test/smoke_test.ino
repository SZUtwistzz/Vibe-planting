// 硬件冒烟测试（含 OV2640 摄像头 + 补光灯辅助对焦网页）。串口 115200，输入单个字母：
// i=I2C 扫描  r=读传感器  t=用编译时间给 DS3231 对时  p=水泵运行 3 s  l=切换灯  c=抓拍测试  w=WiFi/网页图传
#include <Wire.h>
#include <WiFi.h>
#include <WebServer.h>
#include <Adafruit_SHT31.h>
#include <BH1750.h>
#include <RTClib.h>
#include <Adafruit_ADS1X15.h>
#include "esp_camera.h"
#include "config.h"
#include "secrets.h"

Adafruit_SHT31 sht31;
BH1750 lightMeter;
RTC_DS3231 rtc;
Adafruit_ADS1115 ads;
WebServer server(80);

bool shtOk = false, bhOk = false, rtcOk = false, adsOk = false, camOk = false;
bool wifiOk = false, lightOn = false;
unsigned long pumpMsToday = 0;

const char INDEX_HTML[] PROGMEM = R"HTML(<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SmokeTest 相机+补光灯调试</title>
<style>
  body { font-family: sans-serif; margin: 16px; background: #111; color: #eee; text-align: center; }
  img { max-width: 100%; border: 1px solid #444; border-radius: 6px; background: #000; }
  .bar { margin: 10px 0; display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; }
  button { padding: 8px 12px; font-size: 14px; cursor: pointer; }
  #info { color: #9cf; font-size: 13px; }
</style>
</head>
<body>
  <h3>ESP32-S3 摄像头 + 补光灯联调</h3>
  <div class="bar">
    <button onclick="grab()">单拍一张</button>
    <button id="toggleBtn" onclick="toggleAuto()">暂停自动刷新</button>
    <button onclick="hit('/toggle_light')">开关补光灯</button>
    <button onclick="hit('/set_size?s=vga')">VGA 640x480</button>
    <button onclick="hit('/set_size?s=svga')">SVGA 800x600</button>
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
        if (auto) timer = setTimeout(grab, 1200);
      };
      img.src = '/jpg?t=' + Date.now();
    }
    function toggleAuto() {
      auto = !auto;
      clearTimeout(timer);
      document.getElementById('toggleBtn').textContent = auto ? '暂停自动刷新' : '开启自动刷新';
      if (auto) grab();
    }
    async function hit(url) {
      clearTimeout(timer);
      const res = await fetch(url);
      info.textContent = await res.text();
      grab();
    }
    grab();
  </script>
</body>
</html>)HTML";

bool initCamera() {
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
  cfg.xclk_freq_hz = CAM_XCLK_FREQ_HZ;
  cfg.pixel_format = PIXFORMAT_JPEG;
  cfg.jpeg_quality = CAM_JPEG_QUALITY;
  cfg.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  cfg.fb_count = 1;
  // JPEG 放内部 DRAM，彻底避开 WiFi 与 PSRAM 总线争抢导致的横条纹
  cfg.frame_size = CAM_FRAME_SIZE;
  cfg.fb_location = CAMERA_FB_IN_DRAM;

  esp_err_t err = esp_camera_init(&cfg);
  if (err != ESP_OK) {
    Serial.printf("Camera: FAILED (0x%x)\n", err);
    return false;
  }
  delay(200);
  sensor_t *s = esp_camera_sensor_get();
  if (s) {
    Serial.printf("Camera: OK (PID=0x%02X VER=0x%02X)\n", s->id.PID, s->id.VER);
  }
  return true;
}

void toggleLight() {
  lightOn = !lightOn;
  digitalWrite(PIN_LIGHT_MOS, lightOn);
  Serial.printf("Light %s\n", lightOn ? "ON" : "OFF");
}

void testCapture() {
  if (!camOk) { Serial.println("Camera: 未初始化"); return; }
  unsigned long t0 = millis();
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) { Serial.println("Camera: 抓拍失败"); return; }
  Serial.printf("Camera: %ux%u, %u bytes, %lu ms\n", fb->width, fb->height, fb->len, millis() - t0);
  esp_camera_fb_return(fb);
}

void i2cScan() {
  int n = 0;
  for (uint8_t a = 1; a < 127; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) { Serial.printf("  found 0x%02X\n", a); n++; }
  }
  Serial.printf("I2C: %d device(s). 期望 0x44 SHT31, 0x23 BH1750, 0x68 DS3231, 0x48 ADS1115\n", n);
}

void readSensors() {
  if (shtOk) Serial.printf("SHT31: %.2f C, %.1f %%RH\n", sht31.readTemperature(), sht31.readHumidity());
  else Serial.println("SHT31: 未初始化");
  if (bhOk) Serial.printf("BH1750: %.1f lux\n", lightMeter.readLightLevel());
  else Serial.println("BH1750: 未初始化");
  if (adsOk) {
    int16_t a0 = ads.readADC_SingleEnded(SOIL_1_ADS_CH);
    int16_t a1 = ads.readADC_SingleEnded(SOIL_2_ADS_CH);
    Serial.printf("ADS1115 Soil: A0=%d (%.3f V)  A1=%d (%.3f V)\n",
                  a0, ads.computeVolts(a0), a1, ads.computeVolts(a1));
  } else {
    Serial.printf("Soil raw (GPIO): #1=%d  #2=%d\n", analogRead(PIN_SOIL_1), analogRead(PIN_SOIL_2));
  }
  if (rtcOk) {
    DateTime now = rtc.now();
    Serial.printf("DS3231: %04d-%02d-%02d %02d:%02d:%02d, %.2f C, lostPower=%d\n",
      now.year(), now.month(), now.day(), now.hour(), now.minute(), now.second(),
      rtc.getTemperature(), rtc.lostPower());
  } else Serial.println("DS3231: 未初始化");
}

void runPump(unsigned long ms) {
  if (ms > PUMP_MAX_RUN_MS) ms = PUMP_MAX_RUN_MS;
  if (pumpMsToday + ms > PUMP_DAILY_MAX_MS) { Serial.println("Pump: 已达每日上限，拒绝"); return; }
  Serial.printf("Pump: ON %lu ms\n", ms);
  digitalWrite(PIN_PUMP_MOS, HIGH);
  delay(ms);
  digitalWrite(PIN_PUMP_MOS, LOW);
  pumpMsToday += ms;
  Serial.printf("Pump: OFF, today total %lu ms\n", pumpMsToday);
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
  auto handleJpg = []() {
    if (!camOk) { server.send(503, "text/plain", "Camera not ready"); return; }
    camera_fb_t *fb = esp_camera_fb_get();
    if (!fb) { server.send(500, "text/plain", "Capture failed"); return; }
    server.sendHeader("Cache-Control", "no-store");
    server.send_P(200, "image/jpeg", reinterpret_cast<const char *>(fb->buf), fb->len);
    esp_camera_fb_return(fb);
  };
  server.on("/jpg",   HTTP_GET, handleJpg);
  server.on("/frame", HTTP_GET, handleJpg);
  server.on("/toggle_light", HTTP_GET, []() {
    toggleLight();
    server.send(200, "text/plain; charset=utf-8", lightOn ? "补光灯: 已开启" : "补光灯: 已关闭");
  });
  server.on("/set_size", HTTP_GET, []() {
    if (!camOk) { server.send(503, "text/plain", "Camera not ready"); return; }
    String arg = server.arg("s");
    framesize_t target = (arg == "vga") ? FRAMESIZE_VGA : FRAMESIZE_SVGA;
    const char *label = (arg == "vga") ? "VGA (640x480)" : "SVGA (800x600)";
    sensor_t *s = esp_camera_sensor_get();
    if (s) s->set_framesize(s, target);
    server.send(200, "text/plain; charset=utf-8", String("分辨率已切为 ") + label);
  });
  server.begin();
}

void wifiTest() {
  if (String(WIFI_SSID) == "your-ssid") {
    Serial.println("WiFi: secrets.h 未填写，跳过（仍可用串口命令）");
    return;
  }
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("WiFi connecting");
  for (int i = 0; i < 30 && WiFi.status() != WL_CONNECTED; i++) { delay(500); Serial.print("."); }
  if (WiFi.status() == WL_CONNECTED) {
    wifiOk = true;
    setupWebServer();
    Serial.printf("\nWiFi OK rssi=%d dBm | 浏览器打开: http://%s/\n",
                  WiFi.RSSI(), WiFi.localIP().toString().c_str());
  } else {
    wifiOk = false;
    Serial.println("\nWiFi FAILED");
  }
}

void setup() {
  pinMode(PIN_PUMP_MOS, OUTPUT);  digitalWrite(PIN_PUMP_MOS, LOW);   // 上电先关断执行器
  pinMode(PIN_LIGHT_MOS, OUTPUT); digitalWrite(PIN_LIGHT_MOS, LOW);
  Serial.begin(115200);
  delay(1500);
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  analogReadResolution(12);
  shtOk = sht31.begin(0x44);
  bhOk = lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE);
  rtcOk = rtc.begin();
  ads.setGain(GAIN_ONE);  // ±4.096 V 量程，适配 3.3 V 土壤探头
  adsOk = ads.begin(ADS1115_ADDR);
  camOk = initCamera();
  Serial.printf("Init: SHT31=%d BH1750=%d DS3231=%d ADS1115=%d CAM=%d\n",
                shtOk, bhOk, rtcOk, adsOk, camOk);
  wifiTest();
  Serial.println("命令: i=I2C  r=传感器  t=对时  p=水泵3s  l=开关灯  c=抓拍  w=重连WiFi");
}

void loop() {
  if (wifiOk) server.handleClient();
  if (!Serial.available()) return;
  char c = Serial.read();
  switch (c) {
    case 'i': i2cScan(); break;
    case 'r': readSensors(); break;
    case 't': if (rtcOk) { rtc.adjust(DateTime(F(__DATE__), F(__TIME__))); Serial.println("RTC set"); } break;
    case 'p': runPump(PUMP_MAX_RUN_MS); break;
    case 'l': toggleLight(); break;
    case 'c': testCapture(); break;
    case 'w': wifiTest(); break;
    default: break;
  }
}
