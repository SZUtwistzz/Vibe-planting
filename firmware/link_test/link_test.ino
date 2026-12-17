// 最小数据链路测试：ESP32 <-> relay <-> Grok bot
// v1.1：photo 命令的 ack 带 "photo":"/api/photos/<name>"
// 每 30 s 上报遥测（运行时间/RSSI/内存，无真实传感器），每 5 min 拍一张 JPEG 上传，
// 每 10 s 轮询一次 bot 的命令并回 ack；遥测返回的计划版本变了就拉一次计划。
// 命令只做"模拟执行"：photo 会真的拍照上传，light / water 只打印不动硬件。
//
// 摄像头引脚来自 firmware/cam_test/config.h（唯一真源），不在这里复制：
//   PlatformIO：build_flags 加 -I ../cam_test
//   Arduino IDE：把 ../cam_test/config.h 复制到本目录（别提交）
// 需要开 OPI PSRAM。串口 115200。
#include <WiFi.h>
#include <HTTPClient.h>
#include "esp_camera.h"
#include "config.h"
#include "secrets.h"

static const uint32_t TELEMETRY_MS = 30000;
static const uint32_t COMMAND_MS   = 10000;
static const uint32_t PHOTO_MS     = 300000;

static bool camOk = false;
static bool simLight = false;
static long planVersion = -1;
static uint32_t okCount = 0, failCount = 0;
static uint32_t lastTel = 0, lastCmd = 0, lastPhoto = 0;

static void connectWifi() {
  WiFi.disconnect(true);
  delay(200);
  Serial.printf("[wifi] connecting to \"%s\" ...\n", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) delay(250);
  if (WiFi.status() == WL_CONNECTED)
    Serial.printf("[wifi] OK in %lu ms rssi=%d\n", millis() - t0, WiFi.RSSI());
  else
    Serial.printf("[wifi] FAILED status=%d\n", WiFi.status());
}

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
  c.frame_size = CAM_FRAME_SIZE;
  c.jpeg_quality = CAM_JPEG_QUALITY;
  c.fb_count = 1;
  c.fb_location = psramFound() ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  c.grab_mode = CAMERA_GRAB_LATEST;
  esp_err_t err = esp_camera_init(&c);
  if (err != ESP_OK) { Serial.printf("[cam] init FAILED 0x%x\n", err); return false; }
  Serial.printf("[cam] OK psram=%d\n", psramFound());
  return true;
}

// 发请求并打印耗时；返回 HTTP 状态码，响应体写进 out
static int request(const char* method, const char* path, const uint8_t* body, size_t len,
                   const char* ctype, String* out) {
  HTTPClient http;
  http.setTimeout(15000);
  String url = String(RELAY_BASE) + path;
  http.begin(url);
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  if (ctype) http.addHeader("Content-Type", ctype);
  uint32_t t0 = millis();
  int code = http.sendRequest(method, (uint8_t*)body, len);
  uint32_t dt = millis() - t0;
  if (out) *out = code > 0 ? http.getString() : "";
  http.end();
  if (code == 200) okCount++; else failCount++;
  Serial.printf("[http] %s %s -> %d (%s) %lu ms  ok=%lu fail=%lu\n", method, path, code,
                code > 0 ? "" : http.errorToString(code).c_str(), dt, okCount, failCount);
  return code;
}

static long jsonLong(const String& s, const char* key) {
  int i = s.indexOf(String("\"") + key + "\"");
  if (i < 0) return -1;
  i = s.indexOf(':', i);
  return i < 0 ? -1 : s.substring(i + 1).toInt();
}

static String lastPhotoUrl;

static bool sendPhoto() {
  if (!camOk) { Serial.println("[cam] not ready"); return false; }
  camera_fb_t* fb = esp_camera_fb_get();
  if (!fb) { Serial.println("[cam] capture FAILED"); return false; }
  Serial.printf("[cam] %ux%u %u bytes\n", fb->width, fb->height, fb->len);
  String resp;
  int code = request("POST", "/api/photo", fb->buf, fb->len, "image/jpeg", &resp);
  esp_camera_fb_return(fb);
  lastPhotoUrl = "";
  int i = resp.indexOf("\"url\"");
  if (code == 200 && i >= 0) {
    int a = resp.indexOf('"', resp.indexOf(':', i) + 1), b = resp.indexOf('"', a + 1);
    if (a >= 0 && b > a) lastPhotoUrl = resp.substring(a + 1, b);
  }
  return code == 200;
}

static void sendTelemetry() {
  char buf[256];
  snprintf(buf, sizeof buf,
           "{\"fw\":\"link_test\",\"uptime_s\":%lu,\"rssi\":%d,\"heap\":%u,\"psram_free\":%u,"
           "\"cam_ok\":%s,\"sim_light\":%s,\"ok\":%lu,\"fail\":%lu}",
           millis() / 1000, WiFi.RSSI(), ESP.getFreeHeap(), ESP.getFreePsram(),
           camOk ? "true" : "false", simLight ? "true" : "false", okCount, failCount);
  String resp;
  if (request("POST", "/api/telemetry", (const uint8_t*)buf, strlen(buf), "application/json", &resp) != 200) return;
  long v = jsonLong(resp, "plan_version");
  if (v != planVersion) {
    String plan;
    if (request("GET", "/api/plan", nullptr, 0, nullptr, &plan) == 200) {
      planVersion = v;
      Serial.printf("[plan] v%ld %s\n", v, plan.c_str());
    }
  }
}

static void pollCommand() {
  String resp;
  if (request("GET", "/api/command/next", nullptr, 0, nullptr, &resp) != 200) return;
  long id = jsonLong(resp, "id");
  if (id < 0) return;  // 没有命令
  Serial.printf("[cmd] #%ld %s\n", id, resp.c_str());
  bool ok = true;
  const char* detail = "simulated";
  if (resp.indexOf("\"photo\"") >= 0) {
    ok = sendPhoto();
    detail = ok ? "photo uploaded" : "photo failed";
  } else if (resp.indexOf("\"light\"") >= 0) {
    simLight = resp.indexOf("true") >= 0;
    detail = simLight ? "simulated light on" : "simulated light off";
  } else if (resp.indexOf("\"water\"") >= 0) {
    detail = "simulated water (pump not driven in link_test)";
  }
  bool isPhoto = resp.indexOf("\"photo\"") >= 0;
  char ack[256];
  snprintf(ack, sizeof ack, "{\"ok\":%s,\"detail\":\"%s\",\"uptime_s\":%lu%s%s%s}", ok ? "true" : "false", detail,
           millis() / 1000, (isPhoto && ok) ? ",\"photo\":\"" : "", (isPhoto && ok) ? lastPhotoUrl.c_str() : "",
           (isPhoto && ok) ? "\"" : "");
  String path = String("/api/command/") + id + "/ack";
  request("POST", path.c_str(), (const uint8_t*)ack, strlen(ack), "application/json", nullptr);
}

void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("\n=== Vibe planting link_test v1 ===");
  camOk = initCamera();
  WiFi.mode(WIFI_STA);
  connectWifi();
  if (WiFi.status() == WL_CONNECTED) {
    sendTelemetry();
    sendPhoto();
    lastTel = lastPhoto = lastCmd = millis();
  }
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) { connectWifi(); return; }
  uint32_t now = millis();
  if (now - lastCmd >= COMMAND_MS) { lastCmd = now; pollCommand(); }
  if (now - lastTel >= TELEMETRY_MS) { lastTel = now; sendTelemetry(); }
  if (now - lastPhoto >= PHOTO_MS) { lastPhoto = now; sendPhoto(); }
  delay(50);
}
