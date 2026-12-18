// 水泵扬程 / 流量台架测试（仅 T0 前、有人在旁边时用，见 ADR-0004）。测完必须刷回 firmware/vibe_main。
// 不连 WiFi、不接受远程命令。引脚来自 ../smoke_test/config.h（-I ../smoke_test）。
//   按一下板上 BOOT 键：开泵；再按一下：停。按 RST 键或断电也会停。
//   串口 115200：1 = 跑 10 s（量流量用），g = 连续跑，其他任意字符 = 停
// 每次最长 BENCH_MAX_RUN_MS，到时由独立定时器强制关泵。
#include <esp_timer.h>
#include "config.h"

static const int PIN_BOOT_KEY = 0;
static const uint32_t BENCH_MAX_RUN_MS = 120000;
static const uint32_t BENCH_FLOW_RUN_MS = 10000;

static esp_timer_handle_t offTimer;
static volatile bool running = false;
static uint32_t startedAt = 0, lastPrint = 0;

static void forceOff(void*) { digitalWrite(PIN_PUMP_MOS, LOW); running = false; }

static void stopPump(const char* why) {
  digitalWrite(PIN_PUMP_MOS, LOW);
  esp_timer_stop(offTimer);
  running = false;
  Serial.printf("[pump] OFF (%s), 跑了 %.1f s\n", why, (millis() - startedAt) / 1000.0);
}

static void startPump(uint32_t ms) {
  if (running) return;
  esp_timer_stop(offTimer);
  if (esp_timer_start_once(offTimer, (uint64_t)ms * 1000) != ESP_OK) { Serial.println("[pump] 定时器失败，不开泵"); return; }
  running = true;
  startedAt = lastPrint = millis();
  digitalWrite(PIN_PUMP_MOS, HIGH);
  Serial.printf("[pump] ON, 最长 %lu s\n", (unsigned long)(ms / 1000));
}

static bool keyPressed() {
  static bool last = HIGH;
  static uint32_t changedAt = 0;
  bool now = digitalRead(PIN_BOOT_KEY);
  if (now == last || millis() - changedAt < 50) return false;
  last = now;
  changedAt = millis();
  return now == LOW;
}

void setup() {
  pinMode(PIN_PUMP_MOS, OUTPUT);  digitalWrite(PIN_PUMP_MOS, LOW);
  pinMode(PIN_LIGHT_MOS, OUTPUT); digitalWrite(PIN_LIGHT_MOS, HIGH);  // 测试时灯常亮，方便看水
  pinMode(PIN_BOOT_KEY, INPUT_PULLUP);
  Serial.begin(115200);
  delay(500);
  esp_timer_create_args_t a = {};
  a.callback = forceOff;
  a.name = "pump_off";
  ESP_ERROR_CHECK(esp_timer_create(&a, &offTimer));
  Serial.println("\n=== pump_bench ===  BOOT 键 = 开/停；串口 1 = 10 s，g = 连续，其他 = 停");
}

void loop() {
  static bool wasRunning = false;
  if (keyPressed()) { if (running) stopPump("BOOT 键"); else startPump(BENCH_MAX_RUN_MS); }
  if (Serial.available()) {
    char c = Serial.read();
    if (c == '1') startPump(BENCH_FLOW_RUN_MS);
    else if (c == 'g') startPump(BENCH_MAX_RUN_MS);
    else if (running) stopPump("串口");
  }
  if (wasRunning && !running) Serial.println("[pump] 已停");
  wasRunning = running;
  if (running && millis() - lastPrint >= 5000) { lastPrint = millis(); Serial.printf("[pump] %lu s\n", (unsigned long)((millis() - startedAt) / 1000)); }
  delay(5);
}
