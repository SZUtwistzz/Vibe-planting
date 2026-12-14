// E2 连通性测试：扫描 WiFi → 连接 → 每 10 秒 GET relay 的 /health，串口打印结果。
// 失败时打印断开原因码，方便判断是密码、加密方式还是信号问题。
#include <WiFi.h>
#include <HTTPClient.h>
#include "secrets.h"

static uint32_t okCount = 0, failCount = 0;

static const char *authName(wifi_auth_mode_t m) {
  switch (m) {
    case WIFI_AUTH_OPEN: return "OPEN";
    case WIFI_AUTH_WPA_PSK: return "WPA";
    case WIFI_AUTH_WPA2_PSK: return "WPA2";
    case WIFI_AUTH_WPA_WPA2_PSK: return "WPA/WPA2";
    case WIFI_AUTH_WPA3_PSK: return "WPA3";
    case WIFI_AUTH_WPA2_WPA3_PSK: return "WPA2/WPA3";
    default: return "OTHER";
  }
}

static void onWifiEvent(WiFiEvent_t event, WiFiEventInfo_t info) {
  if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
    uint8_t r = info.wifi_sta_disconnected.reason;
    const char *hint = "";
    if (r == 201) hint = "找不到热点（名字不对 / 5GHz / 太远）";
    else if (r == 15 || r == 204 || r == 202 || r == 2) hint = "握手失败：多半是密码错，或热点是 WPA3-only，改成 WPA2";
    else if (r == 210 || r == 211) hint = "加密方式不兼容：热点安全性改成 WPA2-Personal";
    Serial.printf("[wifi] disconnected reason=%u %s\n", r, hint);
  }
}

static void scan() {
  Serial.println("[scan] scanning ...");
  int n = WiFi.scanNetworks();
  bool found = false;
  for (int i = 0; i < n; i++) {
    bool me = WiFi.SSID(i) == WIFI_SSID;
    found |= me;
    Serial.printf("[scan] %s%-24s ch=%2d rssi=%4d %s\n", me ? ">> " : "   ", WiFi.SSID(i).c_str(),
                  WiFi.channel(i), WiFi.RSSI(i), authName(WiFi.encryptionType(i)));
  }
  Serial.printf("[scan] %d networks, target \"%s\" %s\n", n, WIFI_SSID, found ? "FOUND" : "NOT FOUND");
  WiFi.scanDelete();
}

static void connectWifi() {
  WiFi.disconnect(true);
  delay(200);
  Serial.printf("[wifi] connecting to \"%s\" ...\n", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) delay(250);
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[wifi] OK in %lu ms  ip=%s  rssi=%d dBm  ch=%d\n", millis() - t0,
                  WiFi.localIP().toString().c_str(), WiFi.RSSI(), WiFi.channel());
  } else {
    Serial.printf("[wifi] FAILED status=%d\n", WiFi.status());
  }
}

void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("\n=== Vibe planting E2 wifi_test v2 ===");
  WiFi.mode(WIFI_STA);
  WiFi.onEvent(onWifiEvent);
  scan();
  connectWifi();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    scan();
    connectWifi();
  } else {
    HTTPClient http;
    http.setTimeout(8000);
    uint32_t t0 = millis();
    http.begin(RELAY_HEALTH_URL);
    int code = http.GET();
    uint32_t dt = millis() - t0;
    if (code == 200) {
      okCount++;
      Serial.printf("[http] 200 in %lu ms  rssi=%d  ok=%lu fail=%lu\n", dt, WiFi.RSSI(), okCount, failCount);
    } else {
      failCount++;
      Serial.printf("[http] FAIL code=%d (%s) in %lu ms  ok=%lu fail=%lu\n", code,
                    http.errorToString(code).c_str(), dt, okCount, failCount);
    }
    http.end();
  }
  delay(10000);
}
