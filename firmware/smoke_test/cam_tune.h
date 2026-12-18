// 定机位后的摄像头画质参数和横条纹检查，vibe_main 与 cam_stream 共用（都用 -I ../smoke_test）。
// 2026-12-17 晚上、补光灯开、相机固定在后横梁时对着苗盘实测选定。白天窗户逆光还没实测。
#pragma once
#include <math.h>
#include <string.h>
#include <esp_camera.h>

// OV2640 传感器寄存器组在 set_reg 里写成 0x100 + 地址
static void applyCamTuning() {
  sensor_t* s = esp_camera_sensor_get();
  if (!s) return;
  s->set_contrast(s, -1);                          // 压低反差，椰糠暗部更清楚，白盘不容易发白
  s->set_gainceiling(s, GAINCEILING_4X);           // 限制增益，少一点噪点
  // 测光只看画面下半部（苗盘）。上半部是窗户和人，白天逆光或有人走动都不该影响苗盘的曝光
  s->set_reg(s, 0x15D, 0xFF, 0x00);                // 16 区测光权重，从上到下每行一个寄存器
  s->set_reg(s, 0x15E, 0xFF, 0x00);
  s->set_reg(s, 0x15F, 0xFF, 0xFF);
  s->set_reg(s, 0x160, 0xFF, 0xFF);
  s->set_reg(s, 0x124, 0xFF, 0x40);                // 目标亮度上限
  s->set_reg(s, 0x125, 0xFF, 0x38);                // 目标亮度下限
  s->set_reg(s, 0x126, 0xFF, 0x52);                // 离目标较远时快速调整，开关灯后几秒内稳定
  s->set_reg(s, 0x92, 0xFF, 0x01);                 // DSP 锐度：先写地址
  s->set_reg(s, 0x93, 0xFF, 0xC6);                 // 再写锐度值
}

// 实测：传感器每次初始化后，画面随机带或不带横条纹，整段时间不变（约一半几率），换 XCLK 频率也一样。
// 判断：横条纹让"行均值"逐行跳变，列均值不跳。真实景物两个方向差不多。需要 PSRAM。
static bool camHasStripes() {
  static float rows[1200], cols[1600];
  camera_fb_t* fb = nullptr;
  for (int i = 0; i < 4; i++) {   // 前几帧曝光还没稳
    if (fb) esp_camera_fb_return(fb);
    fb = esp_camera_fb_get();
    if (!fb) return false;
  }
  int w = fb->width, h = fb->height;
  uint8_t* rgb = (w <= 1600 && h <= 1200) ? (uint8_t*)ps_malloc((size_t)w * h * 3) : nullptr;
  bool ok = rgb && fmt2rgb888(fb->buf, fb->len, PIXFORMAT_JPEG, rgb);
  esp_camera_fb_return(fb);
  float row2 = 0, col2 = 0;
  if (ok) {
    memset(rows, 0, sizeof(rows)); memset(cols, 0, sizeof(cols));
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) { uint8_t g = rgb[((size_t)y * w + x) * 3 + 1]; rows[y] += g; cols[x] += g; }
    for (int y = 1; y < h - 1; y++) row2 += fabsf(2 * rows[y] - rows[y - 1] - rows[y + 1]) / w;
    for (int x = 1; x < w - 1; x++) col2 += fabsf(2 * cols[x] - cols[x - 1] - cols[x + 1]) / h;
    row2 /= h - 2; col2 /= w - 2;
  }
  free(rgb);
  return ok && row2 > 1.0f && row2 > 3 * col2;
}

// init() 初始化摄像头，成功返回 true。带横条纹就重新初始化，最多 8 次。
static bool startCameraClean(bool (*init)()) {
  for (int i = 0; i < 8; i++) {
    if (i) esp_camera_deinit();
    if (!init()) return false;
    applyCamTuning();
    if (!camHasStripes()) break;
  }
  return true;
}
