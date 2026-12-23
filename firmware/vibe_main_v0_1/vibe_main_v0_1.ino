// 2026-12-18 起板子上实际运行的版本（T0 期间）：v0.1 + 断网自动重启和诊断（v0.1.1），加按光线切换相机参数（v0.1.2）。
// v0.2 在 ../vibe_main，还没烧到板子上；换上 v0.2 之后这个目录可以删掉。
// 正式主固件：真实传感器 + 拍照 + 补光灯 + 水泵 <-> relay
// 接口契约见 bot/tools.md。引脚和安全上限来自 firmware/smoke_test/config.h（唯一真源），不在这里复制：
//   PlatformIO：build_flags 加 -I ../smoke_test
//   Arduino IDE：把 ../smoke_test/config.h 和 cam_tune.h 复制到本目录（别提交）
// 依赖：Adafruit SHT31 Library、BH1750（claws）、Adafruit ADS1X15、ArduinoJson 7
//
// v0.1 只执行即时命令（water / light / photo）。计划（GET /api/plan）还没执行，遥测里 plan_exec=false。
// v0.1.2：拍照前按光线选相机参数（day / lamp / dark），遥测带 cam_profile。
// v0.1.1：连续 10 分钟没有一次请求成功就自动重启；主循环卡住 3 分钟由看门狗重启；
//         软件重启后恢复灯的状态；遥测带上重启原因和 WiFi 断开原因，方便查热点断线。
// 每 30 s 上报遥测，每 10 s 取一条命令，每 5 min 拍照上传。串口 115200 只打日志，不接受命令。
#include <WiFi.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <Preferences.h>
#include <esp_timer.h>
#include <esp_task_wdt.h>
#include <esp_system.h>
#include <esp_camera.h>
#include <Adafruit_SHT31.h>
#include <BH1750.h>
#include <Adafruit_ADS1X15.h>
#include <ArduinoJson.h>
#include "config.h"
#include "cam_tune.h"
#include "secrets.h"

static const uint32_t TELEMETRY_MS = 30000;
static const uint32_t COMMAND_MS   = 10000;
static const int PHOTO_TRIES = 3;
static const uint32_t PHOTO_MS     = 300000;
static const uint32_t LIGHT_DEFAULT_MIN = 60;
static const uint32_t LIGHT_MAX_MIN     = 24 * 60;
static const uint32_t NET_RESTART_MS = 10UL * 60 * 1000;   // 这么久没有一次请求成功就重启
static const uint32_t LOOP_WDT_MS    = 180000;             // 主循环这么久没喂狗就重启（最长的拍照上传约 80 s）

static Adafruit_SHT31 sht31;
static BH1750 lightMeter;
static Adafruit_ADS1115 ads;
static Preferences prefs;
static esp_timer_handle_t pumpOffTimer;

static bool shtOk, bhOk, adsOk, camOk;
static bool lightOn = false;
static uint32_t lightSince = 0, lightForMs = 0;
static uint32_t pumpTodayMs = 0;   // 存 NVS，重启不清零
static uint32_t pumpDay = 0;       // yyyymmdd（北京时间），0 = 还没对过时
static uint32_t okCount = 0, failCount = 0;
static uint32_t lastTel = 0, lastCmd = 0, lastPhoto = 0;
static String lastPhotoUrl;
static int camQuality = CAM_PHOTO_QUALITY;
static const char* camProfile = "lamp";

// 拍照前按光线选一套参数。2026-12-18 白天实测：调锐度、反差差别很小（镜头是定焦的），
// 主要差在增益：白天光足用低增益少噪点，夜里关灯时提高增益，至少能看清苗盘轮廓。
static void applyCamProfile() {
  sensor_t* sen = esp_camera_sensor_get();
  if (!sen) return;
  float lux = bhOk ? lightMeter.readLightLevel() : -1;
  const char* p; gainceiling_t g;
  if (lightOn)                 { p = "lamp";  g = GAINCEILING_4X; }    // 2026-12-17 晚上开灯时选定的参数
  else if (lux >= 0 && lux < 20) { p = "dark";  g = GAINCEILING_16X; }
  else                         { p = "day";   g = GAINCEILING_2X; }
  if (strcmp(p, camProfile)) {
    sen->set_gainceiling(sen, g);
    camProfile = p;
    for (int i = 0; i < 4; i++) { camera_fb_t* fb = esp_camera_fb_get(); if (fb) esp_camera_fb_return(fb); }   // 等曝光稳下来
    Serial.printf("[cam] 参数切到 %s\n", p);
  }
}

// 软件重启 / 看门狗重启时 RTC 内存不清零，用来把灯的状态带过重启。断电后 magic 对不上，不恢复。
static const uint32_t RTC_MAGIC = 0x56494245;
RTC_NOINIT_ATTR static uint32_t rtcMagic, rtcLightOn, rtcLightLeftMs;
static const char* resetReason = "unknown";
static String restartCause;                 // 上次是固件自己要求重启时记下的原因
static uint32_t lastOkMs = 0;               // 最近一次请求返回 200 的时间
static uint32_t wifiDrops = 0, netDownSince = 0, lastOutageS = 0;
static volatile int lastWifiReason = 0;
static int lastScanRssi = 0;                // 最近一次连不上时扫到的热点信号，-127 = 没扫到
static bool wasConnected = false;

static const char* resetReasonName(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON:  return "poweron";
    case ESP_RST_EXT:      return "ext_pin";
    case ESP_RST_SW:       return "software";
    case ESP_RST_PANIC:    return "panic";
    case ESP_RST_INT_WDT:  return "int_wdt";
    case ESP_RST_TASK_WDT: return "task_wdt";
    case ESP_RST_WDT:      return "other_wdt";
    case ESP_RST_DEEPSLEEP:return "deepsleep";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_SDIO:     return "sdio";
    case ESP_RST_USB:      return "usb";
    case ESP_RST_JTAG:     return "jtag";
    default:               return "unknown";
  }
}

// ---------- 执行器 ----------

static void setLight(bool on) {
  lightOn = on;
  digitalWrite(PIN_LIGHT_MOS, on ? HIGH : LOW);
  Serial.printf("[light] %s\n", on ? "ON" : "OFF");
}

static void tickLight() {
  if (lightOn && millis() - lightSince >= lightForMs) {
    Serial.println("[light] 到时");
    setLight(false);
  }
  rtcLightOn = lightOn;
  rtcLightLeftMs = lightOn ? lightForMs - (millis() - lightSince) : 0;
  rtcMagic = RTC_MAGIC;
}

// 跨天才清零当日水泵累计。没对上时间就一直沿用旧累计（偏保守，不会多浇）。
static void rollPumpDay() {
  struct tm t;
  if (!getLocalTime(&t, 0)) return;
  uint32_t day = (t.tm_year + 1900) * 10000 + (t.tm_mon + 1) * 100 + t.tm_mday;
  if (day == pumpDay) return;
  if (pumpDay != 0) pumpTodayMs = 0;
  pumpDay = day;
  prefs.putUInt("day", pumpDay);
  prefs.putUInt("ms", pumpTodayMs);
  Serial.printf("[pump] 日期 %lu，今日累计 %lu ms\n", (unsigned long)pumpDay, (unsigned long)pumpTodayMs);
}

static void pumpOff(void*) { digitalWrite(PIN_PUMP_MOS, LOW); }

// 返回实际运行的毫秒数；0 = 没运行
static uint32_t runPump(uint32_t ms) {
  rollPumpDay();
  uint32_t left = pumpTodayMs >= PUMP_DAILY_MAX_MS ? 0 : PUMP_DAILY_MAX_MS - pumpTodayMs;
  ms = min(ms, (uint32_t)PUMP_MAX_RUN_MS);
  ms = min(ms, left);
  if (ms == 0) return 0;
  // 先记账再开泵：中途重启也算进当日累计
  if (prefs.putUInt("ms", pumpTodayMs + ms) == 0) { Serial.println("[pump] NVS 写失败，不开泵"); return 0; }
  // 独立定时器负责关泵，主循环卡住也会停
  if (esp_timer_start_once(pumpOffTimer, (uint64_t)ms * 1000) != ESP_OK) return 0;
  pumpTodayMs += ms;
  digitalWrite(PIN_PUMP_MOS, HIGH);
  Serial.printf("[pump] ON %lu ms\n", (unsigned long)ms);
  esp_task_wdt_reset();
  delay(ms);
  digitalWrite(PIN_PUMP_MOS, LOW);
  esp_timer_stop(pumpOffTimer);
  Serial.printf("[pump] OFF, 今日累计 %lu ms\n", (unsigned long)pumpTodayMs);
  return ms;
}

// ---------- 摄像头 ----------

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
  c.frame_size = CAM_PHOTO_SIZE;
  c.jpeg_quality = CAM_PHOTO_QUALITY;
  c.fb_count = 1;
  c.fb_location = CAMERA_FB_IN_PSRAM;  // 1600x1200 内部 DRAM 放不下。单缓冲：拍完即停，不会一直占 PSRAM 总线
  c.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  esp_err_t err = esp_camera_init(&c);
  if (err != ESP_OK) { Serial.printf("[cam] init FAILED 0x%x\n", err); return false; }
  return true;
}

// ---------- relay ----------

static int request(const char* method, const String& path, const uint8_t* body, size_t len,
                   const char* ctype, String* out) {
  HTTPClient http;
  http.setConnectTimeout(8000);
  http.setTimeout(15000);
  http.begin(String(RELAY_BASE) + path);
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  if (ctype) http.addHeader("Content-Type", ctype);
  uint32_t t0 = millis();
  int code = http.sendRequest(method, (uint8_t*)body, len);
  if (out) *out = code > 0 ? http.getString() : "";
  http.end();
  if (code == 200) {
    okCount++;
    if (millis() - lastOkMs > 60000) lastOutageS = (millis() - lastOkMs) / 1000;   // 刚从一段断网里恢复
    lastOkMs = millis();
  } else failCount++;
  esp_task_wdt_reset();
  Serial.printf("[http] %s %s -> %d %lu ms\n", method, path.c_str(), code, (unsigned long)(millis() - t0));
  return code;
}

static int postJson(const String& path, JsonDocument& doc) {
  String body;
  serializeJson(doc, body);
  return request("POST", path, (const uint8_t*)body.c_str(), body.length(), "application/json", nullptr);
}

static void sendTelemetry() {
  rollPumpDay();
  JsonDocument d;
  d["fw"] = "vibe_main-0.1.2";
  d["cam_profile"] = camProfile;
  d["reset_reason"] = resetReason;
  if (restartCause.length()) d["restart_cause"] = restartCause;
  d["wifi_drops"] = wifiDrops;
  d["wifi_reason"] = lastWifiReason;
  d["last_outage_s"] = lastOutageS;
  if (lastScanRssi) d["last_scan_rssi"] = lastScanRssi;
  d["uptime_s"] = millis() / 1000;
  d["rssi"] = WiFi.RSSI();
  d["heap"] = ESP.getFreeHeap();
  d["cam_ok"] = camOk;
  // 读不到的字段直接不发，bot 会按"缺 X"处理
  if (adsOk) {
    d["soil1_raw"] = ads.readADC_SingleEnded(SOIL_1_ADS_CH);
    d["soil2_raw"] = ads.readADC_SingleEnded(SOIL_2_ADS_CH);
  }
  if (shtOk) {
    float t = sht31.readTemperature(), h = sht31.readHumidity();
    if (!isnan(t)) d["temp_c"] = roundf(t * 100) / 100;
    if (!isnan(h)) d["rh_pct"] = roundf(h * 10) / 10;
  }
  if (bhOk) {
    float lux = lightMeter.readLightLevel();
    if (lux >= 0) d["lux"] = roundf(lux * 10) / 10;
  }
  d["light_on"] = lightOn;
  d["pump_today_ms"] = pumpTodayMs;
  d["plan_exec"] = false;
  d["ok"] = okCount;
  d["fail"] = failCount;
  postJson("/api/telemetry", d);
}

// 实测：关灯很暗时传来过只有上面一小截的照片，文件末尾没有 JPEG 结束标记 FF D9
static bool jpegComplete(const camera_fb_t* fb) {
  for (size_t i = fb->len; i >= 2 && fb->len - i < 64; i--)
    if (fb->buf[i - 2] == 0xFF && fb->buf[i - 1] == 0xD9) return true;
  return false;
}

// 画面噪点多时 JPEG 会超过帧缓冲（cam_hal: FB-OVF），一直拿不到图。失败就降一档画质重试。
static camera_fb_t* captureFresh() {
  static const int steps[] = {CAM_PHOTO_QUALITY, 16, 25, 40};
  sensor_t* sen = esp_camera_sensor_get();
  for (int q : steps) {
    camQuality = q;
    if (sen) sen->set_quality(sen, q);
    // 单缓冲里可能是上次抓拍后留下的旧帧，先丢掉再拍
    camera_fb_t* fb = esp_camera_fb_get();
    if (fb) esp_camera_fb_return(fb);
    for (int i = 0; i < 3; i++) {
      fb = esp_camera_fb_get();
      if (!fb) break;
      if (jpegComplete(fb)) return fb;
      Serial.printf("[cam] q=%d 图不完整（%u bytes），重拍\n", q, fb->len);
      esp_camera_fb_return(fb);
    }
    Serial.printf("[cam] q=%d 没拿到图\n", q);
  }
  return nullptr;
}

static bool sendPhoto() {
  lastPhotoUrl = "";
  if (!camOk) return false;
  applyCamProfile();
  camera_fb_t* fb = captureFresh();
  if (!fb) { Serial.println("[cam] capture FAILED"); return false; }
  Serial.printf("[cam] %ux%u %u bytes q=%d\n", fb->width, fb->height, fb->len, camQuality);
  String resp;
  int code = 0;
  for (int i = 0; i < PHOTO_TRIES && code != 200; i++) {   // 热点上行不稳，照片大，常传到一半断掉
    if (i) delay(1500);
    code = request("POST", "/api/photo", fb->buf, fb->len, "image/jpeg", &resp);
  }
  esp_camera_fb_return(fb);
  if (code != 200) return false;
  JsonDocument d;
  if (!deserializeJson(d, resp)) lastPhotoUrl = d["url"] | "";
  return true;
}

static void execute(JsonObject cmd, JsonDocument& ack) {
  const char* action = cmd["action"] | "";
  ack["ok"] = false;
  if (!strcmp(action, "photo")) {
    bool ok = sendPhoto();
    ack["ok"] = ok;
    ack["detail"] = ok ? "photo uploaded" : "photo failed";
    if (ok) ack["photo"] = lastPhotoUrl;
  } else if (!strcmp(action, "light")) {
    if (!cmd["on"].is<bool>()) { ack["detail"] = "light: 'on' must be true/false"; return; }
    bool on = cmd["on"];
    long m = cmd["minutes"] | (long)LIGHT_DEFAULT_MIN;
    m = constrain(m, 1L, (long)LIGHT_MAX_MIN);
    lightSince = millis();
    lightForMs = (uint32_t)m * 60000UL;
    setLight(on);
    ack["ok"] = true;
    ack["detail"] = on ? String("light on for ") + m + " min" : String("light off");
  } else if (!strcmp(action, "water")) {
    // seconds：bot 直接指定抽几秒；ml：按流量换算。两个都给时用 seconds
    float sec = cmd["seconds"] | 0.0f;
    if (!(sec > 0)) sec = (cmd["ml"] | 0.0f) / PUMP_ML_PER_S_ASSUMED;
    if (!(sec > 0)) { ack["detail"] = "water: 'seconds' or 'ml' must be > 0"; return; }
    uint32_t want = (uint32_t)min(sec * 1000.0f, 3600000.0f);
    uint32_t ran = runPump(want);
    ack["ok"] = ran > 0;
    ack["requested_ms"] = want;
    ack["ran_ms"] = ran;
    ack["est_ml"] = roundf(ran / 100.0f * PUMP_ML_PER_S_ASSUMED) / 10;
    ack["flow_calibrated"] = false;
    ack["pump_today_ms"] = pumpTodayMs;
    ack["detail"] = ran == 0 ? "pump not run (daily cap or storage error)"
                  : ran < want ? "pump ran, truncated by firmware cap" : "pump ran";
  } else {
    ack["detail"] = "unknown action";
  }
}

static void pollCommand() {
  String resp;
  if (request("GET", "/api/command/next", nullptr, 0, nullptr, &resp) != 200) return;
  JsonDocument d;
  if (deserializeJson(d, resp) || !d["id"].is<long>()) return;   // 没有命令
  long id = d["id"];
  Serial.printf("[cmd] #%ld %s\n", id, resp.c_str());
  JsonDocument ack;
  execute(d["command"].as<JsonObject>(), ack);
  ack["uptime_s"] = millis() / 1000;
  String path = String("/api/command/") + id + "/ack";
  for (int i = 0; i < 3 && postJson(path, ack) != 200; i++) delay(1000);
  sendTelemetry();   // 让控制端马上看到新状态
  lastTel = millis();
}

// ---------- 主流程 ----------

static bool connectWifi() {
  Serial.printf("[wifi] connecting to \"%s\"\n", WIFI_SSID);
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  for (uint32_t t0 = millis(); WiFi.status() != WL_CONNECTED && millis() - t0 < 20000; delay(250)) { tickLight(); esp_task_wdt_reset(); }
  bool ok = WiFi.status() == WL_CONNECTED;
  if (ok) { Serial.printf("[wifi] OK rssi=%d\n", WiFi.RSSI()); return true; }
  Serial.printf("[wifi] FAILED status=%d\n", WiFi.status());
  // 扫一遍，分清是热点没开 / 不在范围（找不到）还是密码不对（找得到但连不上）
  WiFi.disconnect();
  int n = WiFi.scanNetworks(), best = -127;
  for (int i = 0; i < n; i++) if (WiFi.SSID(i) == WIFI_SSID) best = max(best, (int)WiFi.RSSI(i));
  lastScanRssi = best;
  if (best > -127) Serial.printf("[wifi] 扫到 %d 个网络，目标热点在，rssi=%d\n", n, best);
  else Serial.printf("[wifi] 扫到 %d 个网络，没有目标热点（2.4 GHz）\n", n);
  WiFi.scanDelete();
  return false;
}

// 断开原因码见 esp_wifi_types.h：201 找不到热点，15 四次握手超时，2/4 认证或关联超时，8 是自己断开（不记）
static void onWifiDisconnected(arduino_event_id_t, arduino_event_info_t info) {
  int r = info.wifi_sta_disconnected.reason;
  if (r != WIFI_REASON_ASSOC_LEAVE) lastWifiReason = r;
}

static void restartFor(const char* why) {
  String cause = String(why) + " wifi=" + (WiFi.status() == WL_CONNECTED) + " reason=" + lastWifiReason + " scan=" + lastScanRssi;
  Serial.printf("[restart] %s\n", cause.c_str());
  prefs.putString("why", cause);
  delay(200);
  ESP.restart();
}

void setup() {
  pinMode(PIN_PUMP_MOS, OUTPUT);  digitalWrite(PIN_PUMP_MOS, LOW);   // 上电先关断执行器
  pinMode(PIN_LIGHT_MOS, OUTPUT); digitalWrite(PIN_LIGHT_MOS, LOW);
  Serial.begin(115200);
  delay(1000);
  esp_reset_reason_t rr = esp_reset_reason();
  resetReason = resetReasonName(rr);
  Serial.printf("\n=== vibe_main v0.1.2 === reset=%s\n", resetReason);

  // 软件重启或看门狗重启：把重启前的灯恢复回来，剩余时长照旧。断电重启不恢复（RTC 内存已乱）
  if (rr != ESP_RST_POWERON && rtcMagic == RTC_MAGIC && rtcLightOn && rtcLightLeftMs > 0 &&
      rtcLightLeftMs <= LIGHT_MAX_MIN * 60000UL) {
    lightSince = millis();
    lightForMs = rtcLightLeftMs;
    setLight(true);
    Serial.printf("[light] 恢复重启前的灯，剩 %lu min\n", (unsigned long)(lightForMs / 60000));
  }
  rtcMagic = 0;

  esp_task_wdt_config_t wdt = {};
  wdt.timeout_ms = LOOP_WDT_MS;
  wdt.idle_core_mask = 0;
  wdt.trigger_panic = true;
  if (esp_task_wdt_reconfigure(&wdt) != ESP_OK) esp_task_wdt_init(&wdt);
  esp_task_wdt_add(NULL);

  esp_timer_create_args_t a = {};
  a.callback = pumpOff;
  a.name = "pump_off";
  ESP_ERROR_CHECK(esp_timer_create(&a, &pumpOffTimer));

  prefs.begin("vibe", false);
  pumpDay = prefs.getUInt("day", 0);
  pumpTodayMs = prefs.getUInt("ms", 0);
  restartCause = prefs.getString("why", "");
  if (restartCause.length()) { prefs.remove("why"); Serial.printf("[init] 上次重启原因：%s\n", restartCause.c_str()); }

  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  shtOk = sht31.begin(0x44);
  bhOk = lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE);
  ads.setGain(GAIN_ONE);
  adsOk = ads.begin(ADS1115_ADDR);
  camOk = startCameraClean(initCamera);
  Serial.printf("[init] SHT31=%d BH1750=%d ADS1115=%d CAM=%d pump_today=%lu ms\n",
                shtOk, bhOk, adsOk, camOk, (unsigned long)pumpTodayMs);

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);   // 手机热点上，省电模式容易被踢掉
  WiFi.onEvent(onWifiDisconnected, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  configTime(8 * 3600, 0, "ntp.aliyun.com", "ntp.tencent.com");
  if (connectWifi()) { sendTelemetry(); sendPhoto(); }
  lastTel = lastPhoto = lastCmd = millis();
  if (!lastOkMs) lastOkMs = millis();   // 从开机算起，10 分钟连不上再重启
}

void loop() {
  tickLight();
  esp_task_wdt_reset();
  if (millis() - lastOkMs > NET_RESTART_MS) restartFor("no_ok_10min");
  bool connected = WiFi.status() == WL_CONNECTED;
  if (wasConnected && !connected) wifiDrops++;
  wasConnected = connected;
  if (!connected && !connectWifi()) return;
  uint32_t now = millis();
  if (now - lastCmd >= COMMAND_MS) { lastCmd = now; pollCommand(); }
  now = millis();
  if (now - lastTel >= TELEMETRY_MS) { lastTel = now; sendTelemetry(); }
  now = millis();
  if (now - lastPhoto >= PHOTO_MS) { lastPhoto = now; sendPhoto(); }
  delay(50);
}
