// 正式主固件：真实传感器 + 拍照 + 补光灯 + 水泵 <-> relay
// 接口契约见 bot/tools.md。引脚和安全上限来自 firmware/smoke_test/config.h（唯一真源），不在这里复制：
//   PlatformIO：build_flags 加 -I ../smoke_test
//   Arduino IDE：把 ../smoke_test/config.h 和 cam_tune.h 复制到本目录（别提交）
// 依赖：Adafruit SHT31 Library、BH1750（claws）、Adafruit ADS1X15、ArduinoJson 7
//
// v0.2（ADR-0005）：
//   - 执行 bot 的计划（GET /api/plan，schema 1）：按北京时间开关灯、定时浇水。计划存 NVS，重启和掉线都照常执行。
//     即时命令 light 临时覆盖计划，到期回到计划。浇水一律走 runPump，硬上限不变。
//   - 掉线缓存：遥测发不出去就存进 LittleFS（挂不上就存内存），恢复后 POST /api/telemetry/batch 补传。
//   - 事件上报：开机（含复位原因）、WiFi 连上/断开、对时、拿到新计划、计划浇水、上限触发、补传等，POST /api/events。
//   - 没对上 NTP 时用 relay 回的 server_ms 对时（DS3231 已不用）。
// 每 30 s 上报遥测，每 10 s 取一条命令，每 5 min 拍照上传。串口 115200 只打日志，不接受命令。
#include <WiFi.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <Preferences.h>
#include <LittleFS.h>
#include <sys/time.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <esp_task_wdt.h>
#include <esp_camera.h>
#include <Adafruit_SHT31.h>
#include <BH1750.h>
#include <Adafruit_ADS1X15.h>
#include <ArduinoJson.h>
#include <vector>
#include "config.h"
#include "cam_tune.h"
#include "secrets.h"

static const char* FW_VERSION = "vibe_main-0.2";
struct Plan;   // .ino 预处理会把函数原型插到文件前面，parsePlan(Plan&) 的原型需要先见到这个名字
static const uint32_t TELEMETRY_MS = 30000;
static const uint32_t COMMAND_MS   = 10000;
static const int PHOTO_TRIES = 3;
static const uint32_t PHOTO_MS     = 300000;
static const uint32_t WIFI_RETRY_MS = 30000;
static const uint32_t NET_RESTART_MS = 10UL * 60 * 1000;   // 这么久没有一次请求成功就重启（2026-12-18 热点断线后只能手动复位）
static const uint32_t LOOP_WDT_MS    = 180000;             // 主循环这么久没喂狗就由看门狗重启
static uint32_t lastOkMs = 0;
static const uint32_t LIGHT_DEFAULT_MIN = 60;
static const uint32_t LIGHT_MAX_MIN     = 24 * 60;
static const uint16_t WATER_GRACE_MIN = 15;     // 计划浇水时刻过了多久以内还补浇（比如刚好重启）
static const size_t   BUF_MAX_BYTES  = 1024 * 1024;  // 掉线缓存上限，约 3 天遥测
static const size_t   BUF_RAM_ROWS   = 1500;         // 没有 LittleFS 时内存里最多存这么多条
static const size_t   BACKFILL_ROWS  = 100;          // 每次补传多少条
static const size_t   EVENT_MAX      = 120;

static Adafruit_SHT31 sht31;
static BH1750 lightMeter;
static Adafruit_ADS1115 ads;
static Preferences prefs;
static esp_timer_handle_t pumpOffTimer;

static bool shtOk, bhOk, adsOk, camOk, fsOk;
static uint32_t bootCount = 0;
static uint32_t pumpTodayMs = 0;   // 存 NVS，重启不清零
static uint32_t pumpDay = 0;       // yyyymmdd（北京时间），0 = 还没对过时
static uint32_t okCount = 0, failCount = 0, httpFailStreak = 0;
static uint32_t lastTel = 0, lastCmd = 0, lastPhoto = 0, lastWifiTry = 0, lastBackfillTry = 0, backfillWaitMs = 2000;
static String lastPhotoUrl;
static int camQuality = CAM_PHOTO_QUALITY;
static bool timeSynced = false;

// ---------- 时间 ----------

static bool timeValid() { return time(nullptr) > 1700000000; }

static uint64_t epochMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (uint64_t)tv.tv_sec * 1000ULL + tv.tv_usec / 1000;
}

static bool localNow(struct tm* t) {
  if (!timeValid()) return false;
  return getLocalTime(t, 0);
}

// ---------- 事件队列 ----------
// 先进内存，联网时批量 POST /api/events。每条带采样时刻（对过时 = epoch ms，否则 = millis，发送时换算成 age_s）。

struct PendingEvent { String json; uint64_t tsMs; uint32_t upMs; };
static std::vector<PendingEvent> events;
static uint32_t eventsDropped = 0;

static void emit(const char* type, const char* level, const String& summary, JsonDocument* detail = nullptr) {
  JsonDocument d;
  d["type"] = type;
  d["level"] = level;
  d["summary"] = summary;
  if (detail) d["detail"] = detail->as<JsonObject>();
  PendingEvent e;
  serializeJson(d, e.json);
  e.tsMs = timeValid() ? epochMs() : 0;
  e.upMs = millis();
  if (events.size() >= EVENT_MAX) { events.erase(events.begin()); eventsDropped++; }
  events.push_back(e);
  Serial.printf("[event] %s %s\n", type, summary.c_str());
}

// ---------- 掉线缓存 ----------
// LittleFS：/buf.jsonl 只追加，/buf.off 记已补传到的字节偏移，读完一起删掉，不用反复重写大文件。
// 每行 {"ts":epoch_ms 或 0, "up":millis, "boot":bootCount, "d":{遥测}}。ts=0 的行只在同一次开机内有效。

static std::vector<String> ramBuf;
static size_t bufRows = 0;
static uint32_t bufDropped = 0;

static size_t fsBufBytes() {
  if (!LittleFS.exists("/buf.jsonl")) return 0;
  File f = LittleFS.open("/buf.jsonl", "r");
  size_t n = f ? f.size() : 0;
  f.close();
  return n;
}

static uint32_t fsReadOffset() {
  File f = LittleFS.open("/buf.off", "r");
  if (!f) return 0;
  uint32_t off = f.parseInt();
  f.close();
  return off;
}

static void fsWriteOffset(uint32_t off) {
  File f = LittleFS.open("/buf.off", "w");
  if (f) { f.print(off); f.close(); }
}

static void bufferRow(JsonDocument& tel) {
  JsonDocument row;
  row["ts"] = timeValid() ? epochMs() : 0;
  row["up"] = millis();
  row["boot"] = bootCount;
  row["d"] = tel.as<JsonObject>();
  String line;
  serializeJson(row, line);
  if (fsOk) {
    if (fsBufBytes() + line.length() + 1 > BUF_MAX_BYTES) { bufDropped++; return; }
    File f = LittleFS.open("/buf.jsonl", "a");
    if (f) { f.println(line); f.close(); bufRows++; return; }
  }
  if (ramBuf.size() >= BUF_RAM_ROWS) { ramBuf.erase(ramBuf.begin()); bufDropped++; }
  ramBuf.push_back(line);
  bufRows = ramBuf.size();
}

static int request(const char* method, const String& path, const uint8_t* body, size_t len,
                   const char* ctype, String* out);

// 把一行缓存转成 batch 接口要的格式；返回 false = 这一行没法确定时间，丢掉。
static bool rowForBatch(const String& line, JsonArray rows) {
  JsonDocument r;
  if (deserializeJson(r, line)) return false;
  uint64_t ts = r["ts"] | (uint64_t)0;
  uint32_t boot = r["boot"] | 0u;
  JsonObject o = rows.add<JsonObject>();
  for (JsonPair kv : r["d"].as<JsonObject>()) o[kv.key()] = kv.value();
  if (ts > 0) {
    o["ts_ms"] = ts;
  } else if (boot == bootCount) {
    o["age_s"] = (millis() - (uint32_t)(r["up"] | 0u)) / 1000;
  } else {
    rows.remove(rows.size() - 1);
    return false;
  }
  return true;
}

// 补传一批。返回 true = 发出去了（或者没东西可发）。
static bool backfillOnce() {
  JsonDocument doc;
  JsonArray rows = doc["rows"].to<JsonArray>();
  size_t taken = 0;
  uint32_t newOff = 0;
  if (fsOk && LittleFS.exists("/buf.jsonl")) {
    File f = LittleFS.open("/buf.jsonl", "r");
    if (!f) return false;
    uint32_t off = fsReadOffset();
    f.seek(off);
    while (f.available() && taken < BACKFILL_ROWS) {
      String line = f.readStringUntil('\n');
      line.trim();
      if (line.length()) { rowForBatch(line, rows); taken++; }
    }
    newOff = f.position();
    bool eof = !f.available();
    f.close();
    if (taken == 0) { LittleFS.remove("/buf.jsonl"); LittleFS.remove("/buf.off"); bufRows = 0; return true; }
    String body;
    serializeJson(doc, body);
    int code = request("POST", "/api/telemetry/batch", (const uint8_t*)body.c_str(), body.length(), "application/json", nullptr);
    if (code != 200) return false;
    if (eof) { LittleFS.remove("/buf.jsonl"); LittleFS.remove("/buf.off"); bufRows = 0; }
    else { fsWriteOffset(newOff); bufRows = bufRows > taken ? bufRows - taken : 0; }
    return true;
  }
  if (ramBuf.empty()) return true;
  for (; taken < ramBuf.size() && taken < BACKFILL_ROWS; taken++) rowForBatch(ramBuf[taken], rows);
  String body;
  serializeJson(doc, body);
  int code = request("POST", "/api/telemetry/batch", (const uint8_t*)body.c_str(), body.length(), "application/json", nullptr);
  if (code != 200) return false;
  ramBuf.erase(ramBuf.begin(), ramBuf.begin() + taken);
  bufRows = ramBuf.size();
  return true;
}

// ---------- 计划 ----------

static uint32_t mlToMs(float ml) { return (uint32_t)min(ml / PUMP_ML_PER_S_ASSUMED * 1000.0f, 3600000.0f); }
// water 命令 / 计划条目的运行时长：优先 seconds，其次 ml；都没有返回 0
static uint32_t cmdWaterMs(JsonVariantConst v) {
  float sec = v["seconds"] | 0.0f;
  if (sec > 0) return (uint32_t)min(sec * 1000.0f, 3600000.0f);
  float ml = v["ml"] | 0.0f;
  return ml > 0 ? mlToMs(ml) : 0;
}

struct Plan {
  uint32_t version = 0;
  bool valid = false;
  uint8_t nLight = 0, nWater = 0;
  uint16_t lightStart[8], lightEnd[8];   // 一天中的分钟数（北京时间）
  uint16_t waterAt[12];
  uint32_t waterMs[12];                 // 每条计划浇水的泵运行时长（seconds 或 ml 换算后）
};
static Plan plan;
static uint32_t rejectedPlanVersion = 0;
static uint32_t waterFiredDay = 0;    // yyyymmdd
static uint16_t waterFiredMask = 0;   // 当天已执行的计划浇水条目

static int parseHHMM(const char* s) {
  if (!s || strlen(s) != 5 || s[2] != ':') return -1;
  int h = atoi(s), m = atoi(s + 3);
  if (h < 0 || h > 23 || m < 0 || m > 59 || !isdigit(s[0]) || !isdigit(s[3])) return -1;
  return h * 60 + m;
}

// 校验并解析 schema 1；出错时 err 写原因，plan 不变。
static bool parsePlan(JsonVariantConst p, uint32_t version, Plan& out, String& err) {
  Plan np;
  np.version = version;
  if (p.isNull()) { err = "plan is null"; return false; }
  if ((p["schema"] | 0) != 1) { err = "schema must be 1"; return false; }
  for (JsonArrayConst w : p["light"].as<JsonArrayConst>()) {
    if (np.nLight >= 8) { err = "too many light windows"; return false; }
    int a = parseHHMM(w[0] | ""), b = parseHHMM(w[1] | "");
    if (a < 0 || b < 0 || a >= b) { err = "bad light window"; return false; }
    np.lightStart[np.nLight] = a; np.lightEnd[np.nLight] = b; np.nLight++;
  }
  for (JsonObjectConst w : p["water"].as<JsonArrayConst>()) {
    if (np.nWater >= 12) { err = "too many water entries"; return false; }
    int at = parseHHMM(w["at"] | "");
    float sec = w["seconds"] | 0.0f, ml = w["ml"] | 0.0f;
    if (at < 0 || sec < 0 || sec > 600 || ml < 0 || ml > 2000 || !(sec > 0 || ml > 0)) { err = "bad water entry"; return false; }
    np.waterAt[np.nWater] = at;
    np.waterMs[np.nWater] = sec > 0 ? (uint32_t)(sec * 1000.0f) : mlToMs(ml);   // 超过硬上限的部分 runPump 会截断
    np.nWater++;
  }
  np.valid = true;
  out = np;
  return true;
}

static uint32_t todayYmd(struct tm& t) { return (t.tm_year + 1900) * 10000 + (t.tm_mon + 1) * 100 + t.tm_mday; }

// 新计划生效时：今天已经过了时刻的浇水条目当作"已执行"，避免一换计划就补浇一遍（保守）。
static void markPastWaterFired() {
  struct tm t;
  if (!localNow(&t)) return;
  uint32_t day = todayYmd(t);
  int nowMin = t.tm_hour * 60 + t.tm_min;
  waterFiredDay = day;
  waterFiredMask = 0;
  for (uint8_t i = 0; i < plan.nWater; i++) if (plan.waterAt[i] <= nowMin) waterFiredMask |= (1 << i);
  prefs.putUInt("wfd", waterFiredDay);
  prefs.putUShort("wfm", waterFiredMask);
}

static void loadStoredPlan() {
  String raw = prefs.getString("plan", "");
  uint32_t v = prefs.getUInt("plan_v", 0);
  if (!raw.length()) return;
  JsonDocument d;
  String err;
  if (deserializeJson(d, raw) || !parsePlan(d.as<JsonVariantConst>(), v, plan, err)) {
    Serial.printf("[plan] NVS 里的计划无效：%s\n", err.c_str());
    return;
  }
  waterFiredDay = prefs.getUInt("wfd", 0);
  waterFiredMask = prefs.getUShort("wfm", 0);
  Serial.printf("[plan] 用 NVS 里的计划 v%lu（灯 %u 段，浇水 %u 次）\n", (unsigned long)v, plan.nLight, plan.nWater);
}

static void fetchPlan() {
  String resp;
  if (request("GET", "/api/plan", nullptr, 0, nullptr, &resp) != 200) return;
  JsonDocument d;
  if (deserializeJson(d, resp)) { emit("plan.fetch_fail", "warn", "计划 JSON 解析失败"); return; }
  uint32_t v = d["version"] | 0u;
  if (v == 0 || v == plan.version) return;
  Plan np;
  String err;
  if (!parsePlan(d["plan"].as<JsonVariantConst>(), v, np, err)) {
    rejectedPlanVersion = v;
    JsonDocument det; det["version"] = v; det["error"] = err; det["keeping"] = plan.version;
    emit("plan.invalid", "error", String("计划 v") + v + " 无效（" + err + "），继续执行 v" + plan.version, &det);
    return;
  }
  plan = np;
  String raw;
  serializeJson(d["plan"], raw);
  prefs.putString("plan", raw);
  prefs.putUInt("plan_v", v);
  markPastWaterFired();
  JsonDocument det;
  det["version"] = v; det["light_windows"] = plan.nLight; det["water_entries"] = plan.nWater;
  emit("plan.applied", "info", String("设备开始执行计划 v") + v + "（灯 " + plan.nLight + " 段，浇水 " + plan.nWater + " 次/天）", &det);
}

// ---------- 执行器 ----------

static bool lightOn = false;
static bool overrideActive = false, overrideOn = false;
static uint32_t overrideSince = 0, overrideForMs = 0;

static void setLight(bool on, const char* trigger) {
  if (on == lightOn) return;
  lightOn = on;
  digitalWrite(PIN_LIGHT_MOS, on ? HIGH : LOW);
  JsonDocument det; det["on"] = on; det["trigger"] = trigger; det["plan_version"] = plan.version;
  emit("light.change", "info", String(on ? "开灯" : "关灯") + "（" + trigger + "）", &det);
}

static bool planWantsLight(bool& known) {
  struct tm t;
  known = plan.valid && localNow(&t);
  if (!known) return false;
  int m = t.tm_hour * 60 + t.tm_min;
  for (uint8_t i = 0; i < plan.nLight; i++) if (m >= plan.lightStart[i] && m < plan.lightEnd[i]) return true;
  return false;
}

static void tickLight() {
  if (overrideActive && millis() - overrideSince >= overrideForMs) {
    overrideActive = false;
    emit("light.override_end", "info", "临时开关灯到期，回到计划");
  }
  if (overrideActive) { setLight(overrideOn, "command"); return; }
  bool known;
  bool want = planWantsLight(known);
  setLight(known ? want : false, known ? "plan" : "no-plan");   // 没计划或没对时：保持关灯（省充电宝）
}

// 跨天才清零当日水泵累计。没对上时间就一直沿用旧累计（偏保守，不会多浇）。
static void rollPumpDay() {
  struct tm t;
  if (!localNow(&t)) return;
  uint32_t day = todayYmd(t);
  if (day == pumpDay) return;
  if (pumpDay != 0) pumpTodayMs = 0;
  pumpDay = day;
  prefs.putUInt("day", pumpDay);
  prefs.putUInt("ms", pumpTodayMs);
  Serial.printf("[pump] 日期 %lu，今日累计 %lu ms\n", (unsigned long)pumpDay, (unsigned long)pumpTodayMs);
}

static void pumpOff(void*) { digitalWrite(PIN_PUMP_MOS, LOW); }

// 返回实际运行的毫秒数；0 = 没运行。硬上限：单次 PUMP_MAX_RUN_MS，每日 PUMP_DAILY_MAX_MS（config.h）。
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

static float msToMl(uint32_t ms) { return roundf(ms / 100.0f * PUMP_ML_PER_S_ASSUMED) / 10; }

static void tickPlanWater() {
  if (!plan.valid || plan.nWater == 0) return;
  struct tm t;
  if (!localNow(&t)) return;   // 没对时就不按钟点浇水（宁干勿涝）
  uint32_t day = todayYmd(t);
  if (day != waterFiredDay) { waterFiredDay = day; waterFiredMask = 0; prefs.putUInt("wfd", day); prefs.putUShort("wfm", 0); }
  int nowMin = t.tm_hour * 60 + t.tm_min;
  for (uint8_t i = 0; i < plan.nWater; i++) {
    if (waterFiredMask & (1 << i)) continue;
    if (nowMin < plan.waterAt[i] || nowMin >= plan.waterAt[i] + WATER_GRACE_MIN) continue;
    waterFiredMask |= (1 << i);
    prefs.putUShort("wfm", waterFiredMask);   // 先记再浇：中途重启不会重复浇
    uint32_t want = plan.waterMs[i];
    uint32_t ran = runPump(want);
    char at[6];
    snprintf(at, sizeof at, "%02u:%02u", plan.waterAt[i] / 60, plan.waterAt[i] % 60);
    JsonDocument det;
    det["trigger"] = "plan"; det["plan_version"] = plan.version; det["at"] = at;
    det["requested_ms"] = want; det["ran_ms"] = ran; det["est_ml"] = msToMl(ran);
    det["flow_calibrated"] = false; det["pump_today_ms"] = pumpTodayMs;
    if (ran > 0) emit("water.run", "info", String("计划浇水 ") + at + "：水泵运行 " + ran + " ms（估算 " + msToMl(ran) + " ml）", &det);
    if (ran < want) {
      emit("esp.pump_cap", "warn", String("计划浇水 ") + at + " 被固件上限截断：请求 " + want + " ms，实际 " + ran + " ms", &det);
    }
  }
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
  esp_task_wdt_reset();
  if (code == 200) { okCount++; httpFailStreak = 0; lastOkMs = millis(); }
  else { failCount++; httpFailStreak++; }
  Serial.printf("[http] %s %s -> %d %lu ms\n", method, path.c_str(), code, (unsigned long)(millis() - t0));
  return code;
}

static int postJson(const String& path, JsonDocument& doc, String* out = nullptr) {
  String body;
  serializeJson(doc, body);
  return request("POST", path, (const uint8_t*)body.c_str(), body.length(), "application/json", out);
}

static void flushEvents() {
  while (!events.empty() && WiFi.status() == WL_CONNECTED) {
    JsonDocument doc;
    JsonArray arr = doc["events"].to<JsonArray>();
    size_t n = min(events.size(), (size_t)20);
    for (size_t i = 0; i < n; i++) {
      JsonDocument e;
      deserializeJson(e, events[i].json);
      if (events[i].tsMs) e["ts_ms"] = events[i].tsMs;
      else e["age_s"] = (millis() - events[i].upMs) / 1000;
      arr.add(e);
    }
    int code = postJson("/api/events", doc);
    if (code == 200 || code == 404 || code == 400) {   // 404 = 旧 relay 没有这个接口，丢掉别越积越多
      events.erase(events.begin(), events.begin() + n);
    } else {
      return;
    }
  }
}

static float lastLux = -1;

static void buildTelemetry(JsonDocument& d) {
  rollPumpDay();
  d["fw"] = FW_VERSION;
  d["uptime_s"] = millis() / 1000;
  d["rssi"] = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0;
  d["heap"] = ESP.getFreeHeap();
  d["psram_free"] = ESP.getFreePsram();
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
    if (lux >= 0) { d["lux"] = roundf(lux * 10) / 10; lastLux = lux; }
  }
  d["light_on"] = lightOn;
  d["light_mode"] = overrideActive ? "override" : (plan.valid ? "plan" : "off");
  d["pump_today_ms"] = pumpTodayMs;
  d["plan_version"] = plan.version;
  d["plan_exec"] = plan.valid;
  d["time_ok"] = timeValid();
  d["cap_run_ms"] = PUMP_MAX_RUN_MS;
  d["cap_day_ms"] = PUMP_DAILY_MAX_MS;
  d["flow_ml_s"] = PUMP_ML_PER_S_ASSUMED;
  d["flow_calibrated"] = false;
  d["buf_rows"] = bufRows;
  d["boot_count"] = bootCount;
  d["ok"] = okCount;
  d["fail"] = failCount;
}

static void sendTelemetry() {
  JsonDocument d;
  buildTelemetry(d);
  if (WiFi.status() != WL_CONNECTED) { bufferRow(d); return; }
  String resp;
  int code = postJson("/api/telemetry", d, &resp);
  if (code != 200) { bufferRow(d); return; }
  JsonDocument r;
  if (deserializeJson(r, resp)) return;
  // 没对上 NTP 时用 relay 的时间（误差 = 一次往返，足够按分钟执行计划）
  uint64_t serverMs = r["server_ms"] | (uint64_t)0;
  if (!timeValid() && serverMs > 1700000000000ULL) {
    struct timeval tv = {(time_t)(serverMs / 1000), (suseconds_t)((serverMs % 1000) * 1000)};
    settimeofday(&tv, nullptr);
    timeSynced = true;
    markPastWaterFired();   // 刚对上时间时不补浇今天已过的计划
    JsonDocument det; det["source"] = "relay";
    emit("esp.time_synced", "info", "用 relay 时间对时（NTP 未就绪）", &det);
  }
  uint32_t pv = r["plan_version"] | 0u;
  if (pv && pv != plan.version && pv != rejectedPlanVersion) fetchPlan();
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
  camera_fb_t* fb = captureFresh();
  if (!fb) { Serial.println("[cam] capture FAILED"); emit("esp.photo_fail", "warn", "拍照失败：降到最低画质仍拿不到图"); return false; }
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
    overrideActive = true;
    overrideOn = on;
    overrideSince = millis();
    overrideForMs = (uint32_t)m * 60000UL;
    setLight(on, "command");
    ack["ok"] = true;
    ack["detail"] = String(on ? "light on" : "light off") + " for " + m + " min, then back to plan";
  } else if (!strcmp(action, "water")) {
    // seconds：bot 直接指定抽几秒（ADR-0007）；ml：按假设流量换算。两个都给时用 seconds
    uint32_t want = cmdWaterMs(cmd);
    if (!want) { ack["detail"] = "water: 'seconds' or 'ml' must be > 0"; return; }
    uint32_t ran = runPump(want);
    ack["ok"] = ran > 0;
    ack["requested_ms"] = want;
    ack["ran_ms"] = ran;
    ack["est_ml"] = msToMl(ran);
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
  uint32_t t0 = millis();
  execute(d["command"].as<JsonObject>(), ack);
  ack["exec_ms"] = millis() - t0;
  ack["uptime_s"] = millis() / 1000;
  String path = String("/api/command/") + id + "/ack";
  for (int i = 0; i < 3 && postJson(path, ack) != 200; i++) delay(1000);
  sendTelemetry();   // 让控制端马上看到新状态
  lastTel = millis();
}

// ---------- WiFi ----------
// 事件回调跑在 WiFi 任务里，只记标志，事件在主循环里生成。

static volatile bool wifiGotIp = false, wifiLost = false;
static volatile uint8_t wifiLostReason = 0;
static uint32_t wifiConnectStart = 0, wifiAttempts = 0, wifiDownSince = 0;

static void onWifiEvent(WiFiEvent_t ev, WiFiEventInfo_t info) {
  if (ev == ARDUINO_EVENT_WIFI_STA_GOT_IP) wifiGotIp = true;
  if (ev == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) { wifiLost = true; wifiLostReason = info.wifi_sta_disconnected.reason; }
}

static void beginWifi() {
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  wifiConnectStart = lastWifiTry = millis();
  wifiAttempts++;
  Serial.printf("[wifi] connecting (attempt %lu)\n", (unsigned long)wifiAttempts);
}

// 连了几次都失败就扫一遍，分清是热点没开 / 不在范围（找不到）还是密码不对（找得到但连不上）
static void wifiDiagnose() {
  int n = WiFi.scanNetworks(), best = -127;
  for (int i = 0; i < n; i++) if (WiFi.SSID(i) == WIFI_SSID) best = max(best, (int)WiFi.RSSI(i));
  WiFi.scanDelete();
  JsonDocument det;
  det["attempts"] = wifiAttempts; det["networks"] = n; det["target_visible"] = best > -127;
  if (best > -127) det["target_rssi"] = best;
  emit("esp.wifi_connect_failed", "warn",
       best > -127 ? String("WiFi 连不上，目标热点在（rssi ") + best + "）" : String("WiFi 连不上，扫不到目标热点"), &det);
}

static void handleWifi() {
  if (wifiLost) {
    wifiLost = false;
    if (!wifiDownSince) wifiDownSince = millis();
    JsonDocument det; det["reason"] = wifiLostReason;
    emit("esp.wifi_disconnected", "warn", String("WiFi 断开（原因码 ") + wifiLostReason + "）", &det);
  }
  if (wifiGotIp) {
    wifiGotIp = false;
    JsonDocument det;
    det["rssi"] = WiFi.RSSI(); det["channel"] = WiFi.channel(); det["attempts"] = wifiAttempts;
    det["connect_ms"] = millis() - wifiConnectStart;
    if (wifiDownSince) det["down_s"] = (millis() - wifiDownSince) / 1000;
    emit("esp.wifi_connected", "info", String("WiFi 已连接，rssi ") + WiFi.RSSI() +
         (wifiDownSince ? String("，断了 ") + (millis() - wifiDownSince) / 1000 + " s" : String("")), &det);
    wifiDownSince = 0;
    wifiAttempts = 0;
  }
  if (WiFi.status() != WL_CONNECTED && millis() - lastWifiTry >= WIFI_RETRY_MS) {
    if (wifiAttempts > 0 && wifiAttempts % 5 == 0) wifiDiagnose();
    beginWifi();
  }
}

static const char* resetReasonStr(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON: return "POWERON";
    case ESP_RST_EXT: return "EXT";
    case ESP_RST_SW: return "SW";
    case ESP_RST_PANIC: return "PANIC";
    case ESP_RST_INT_WDT: return "INT_WDT";
    case ESP_RST_TASK_WDT: return "TASK_WDT";
    case ESP_RST_WDT: return "WDT";
    case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
    case ESP_RST_BROWNOUT: return "BROWNOUT";
    case ESP_RST_SDIO: return "SDIO";
    default: return "UNKNOWN";
  }
}

// 计划里的灯按时间重新算，所以重启不丢灯；即时命令开的灯会丢，由 relay 叫醒 bot 补开
static void restartFor(const char* why) {
  String cause = String(why) + " wifi=" + (WiFi.status() == WL_CONNECTED) + " reason=" + wifiLostReason;
  Serial.printf("[restart] %s\n", cause.c_str());
  prefs.putString("why", cause);
  delay(200);
  ESP.restart();
}

// ---------- 主流程 ----------

void setup() {
  pinMode(PIN_PUMP_MOS, OUTPUT);  digitalWrite(PIN_PUMP_MOS, LOW);   // 上电先关断执行器
  pinMode(PIN_LIGHT_MOS, OUTPUT); digitalWrite(PIN_LIGHT_MOS, LOW);
  Serial.begin(115200);
  delay(1000);
  Serial.printf("\n=== %s ===\n", FW_VERSION);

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
  bootCount = prefs.getUInt("boots", 0) + 1;
  prefs.putUInt("boots", bootCount);
  loadStoredPlan();

  fsOk = LittleFS.begin(true);
  if (fsOk && LittleFS.exists("/buf.jsonl")) bufRows = 1;   // 精确行数在补传时才知道，先标"有"
  Serial.printf("[fs] LittleFS %s\n", fsOk ? "OK" : "不可用，掉线缓存只存内存");

  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  shtOk = sht31.begin(0x44);
  bhOk = lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE);
  ads.setGain(GAIN_ONE);
  adsOk = ads.begin(ADS1115_ADDR);
  camOk = startCameraClean(initCamera);
  Serial.printf("[init] SHT31=%d BH1750=%d ADS1115=%d CAM=%d pump_today=%lu ms\n",
                shtOk, bhOk, adsOk, camOk, (unsigned long)pumpTodayMs);

  esp_reset_reason_t rr = esp_reset_reason();
  JsonDocument det;
  det["fw"] = FW_VERSION; det["reset_reason"] = resetReasonStr(rr); det["boot_count"] = bootCount;
  String why = prefs.getString("why", "");
  if (why.length()) { det["restart_cause"] = why; prefs.remove("why"); }
  det["sht31"] = shtOk; det["bh1750"] = bhOk; det["ads1115"] = adsOk; det["camera"] = camOk; det["littlefs"] = fsOk;
  det["pump_today_ms"] = pumpTodayMs; det["plan_version"] = plan.version;
  det["cap_run_ms"] = PUMP_MAX_RUN_MS; det["cap_day_ms"] = PUMP_DAILY_MAX_MS;
  bool bad = rr == ESP_RST_PANIC || rr == ESP_RST_INT_WDT || rr == ESP_RST_TASK_WDT || rr == ESP_RST_WDT || rr == ESP_RST_BROWNOUT;
  emit("esp.boot", bad ? "warn" : "info", String("开机 ") + FW_VERSION + "，复位原因 " + resetReasonStr(rr) +
       (shtOk && bhOk && adsOk && camOk ? "" : "，有传感器没起来"), &det);

  WiFi.mode(WIFI_STA);
  WiFi.onEvent(onWifiEvent);
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(false);   // 手机热点上，省电模式容易被踢掉
  configTime(8 * 3600, 0, "ntp.aliyun.com", "ntp.tencent.com");
  beginWifi();
  for (uint32_t t0 = millis(); WiFi.status() != WL_CONNECTED && millis() - t0 < 20000; delay(250)) esp_task_wdt_reset();
  handleWifi();
  if (WiFi.status() == WL_CONNECTED) {
    for (uint32_t t0 = millis(); !timeValid() && millis() - t0 < 5000; delay(200)) {}
    sendTelemetry();
    flushEvents();
    sendPhoto();
  }
  lastTel = lastPhoto = lastCmd = millis();
  if (!lastOkMs) lastOkMs = millis();
}

void loop() {
  if (!timeSynced && timeValid()) {
    timeSynced = true;
    JsonDocument det; det["source"] = "ntp";
    emit("esp.time_synced", "info", "NTP 对时完成", &det);
    markPastWaterFired();   // 刚对上时间时不补浇今天已过的计划
  }
  tickLight();
  tickPlanWater();
  esp_task_wdt_reset();
  if (millis() - lastOkMs > NET_RESTART_MS) restartFor("no_ok_10min");
  handleWifi();
  uint32_t now = millis();
  bool online = WiFi.status() == WL_CONNECTED;

  if (now - lastTel >= TELEMETRY_MS) { lastTel = now; sendTelemetry(); }
  if (!online) { delay(50); return; }   // 掉线时计划照常执行，遥测进缓存

  now = millis();
  if (now - lastCmd >= COMMAND_MS) { lastCmd = now; pollCommand(); }
  now = millis();
  if (now - lastPhoto >= PHOTO_MS) { lastPhoto = now; sendPhoto(); }
  flushEvents();
  // 有缓存就补传，失败（比如 relay 还是旧版）就 5 分钟后再试
  if (bufRows > 0 && httpFailStreak == 0 && millis() - lastBackfillTry >= backfillWaitMs) {
    lastBackfillTry = millis();
    size_t before = bufRows;
    bool sent = backfillOnce();
    backfillWaitMs = sent ? 2000 : 300000;
    if (!sent) {}
    else if (bufRows == 0 && before > 0) {
      JsonDocument det; det["dropped"] = bufDropped;
      emit("esp.backfill_done", "info", String("掉线缓存补传完毕") + (bufDropped ? String("，缓存满丢了 ") + bufDropped + " 条" : String("")), &det);
      bufDropped = 0;
    }
  }
  if (eventsDropped) {
    JsonDocument det; det["dropped"] = eventsDropped;
    emit("esp.events_dropped", "warn", String("事件队列满，丢了 ") + eventsDropped + " 条", &det);
    eventsDropped = 0;
  }
  delay(50);
}
