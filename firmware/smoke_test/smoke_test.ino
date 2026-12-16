// 硬件冒烟测试。串口 115200，输入单个字母：
// i=I2C 扫描  r=读传感器  t=用编译时间给 DS3231 对时  p=水泵运行 3 s  l=切换灯  w=WiFi 测试
#include <Wire.h>
#include <WiFi.h>
#include <Adafruit_SHT31.h>
#include <BH1750.h>
#include <RTClib.h>
#include <Adafruit_ADS1X15.h>
#include "config.h"
#include "secrets.h"

Adafruit_SHT31 sht31;
BH1750 lightMeter;
RTC_DS3231 rtc;
Adafruit_ADS1115 ads;
bool shtOk = false, bhOk = false, rtcOk = false, adsOk = false, lightOn = false;
unsigned long pumpMsToday = 0;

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

void wifiTest() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("WiFi connecting");
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) { delay(500); Serial.print("."); }
  if (WiFi.status() == WL_CONNECTED)
    Serial.printf("\nWiFi OK ip=%s rssi=%d dBm\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  else Serial.println("\nWiFi FAILED");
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
  Serial.printf("Init: SHT31=%d BH1750=%d DS3231=%d ADS1115=%d\n", shtOk, bhOk, rtcOk, adsOk);
  Serial.println("命令: i r t p l w");
}

void loop() {
  if (!Serial.available()) return;
  char c = Serial.read();
  switch (c) {
    case 'i': i2cScan(); break;
    case 'r': readSensors(); break;
    case 't': if (rtcOk) { rtc.adjust(DateTime(F(__DATE__), F(__TIME__))); Serial.println("RTC set"); } break;
    case 'p': runPump(PUMP_MAX_RUN_MS); break;
    case 'l': lightOn = !lightOn; digitalWrite(PIN_LIGHT_MOS, lightOn); Serial.printf("Light %s\n", lightOn ? "ON" : "OFF"); break;
    case 'w': wifiTest(); break;
    default: break;
  }
}
