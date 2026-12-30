#pragma once
#include "Worker.h"
#include <esp_camera.h>
namespace camera {
// AI Thinker ESP32-CAM / OV2640 only. GPIO0 is XCLK, never a portal button.
inline bool begin(int quality) {
  camera_config_t c{};
  c.pin_pwdn = 32;
  c.pin_reset = -1;
  c.pin_xclk = 0;
  c.pin_sccb_sda = 26;
  c.pin_sccb_scl = 27;
  c.pin_d7 = 35;
  c.pin_d6 = 34;
  c.pin_d5 = 39;
  c.pin_d4 = 36;
  c.pin_d3 = 21;
  c.pin_d2 = 19;
  c.pin_d1 = 18;
  c.pin_d0 = 5;
  c.pin_vsync = 25;
  c.pin_href = 23;
  c.pin_pclk = 22;
  c.xclk_freq_hz = 20000000;
  c.ledc_timer = LEDC_TIMER_0;
  c.ledc_channel = LEDC_CHANNEL_0;
  c.pixel_format = PIXFORMAT_JPEG;
  c.frame_size = FRAMESIZE_QVGA;
  c.jpeg_quality = quality;
  c.fb_count = 1;
  c.fb_location = CAMERA_FB_IN_PSRAM;
  c.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  return psramFound() && esp_camera_init(&c) == ESP_OK;
}
inline bool probe(wire::Snapshot &s) {
  auto *fb = esp_camera_fb_get();
  if (!fb)
    return false;
  bool ok = fb->format == PIXFORMAT_JPEG && fb->len >= 4 &&
            fb->buf[0] == 0xff && fb->buf[1] == 0xd8;
  if (ok && s.frames < INT32_MAX)
    ++s.frames;
  esp_camera_fb_return(fb);
  return ok;
}
inline void configure(worker::Job &j, wire::Snapshot &s) {
  auto *sensor = esp_camera_sensor_get();
  if (!s.ready || !sensor || sensor->set_quality(sensor, j.cmd.value) != 0) {
    j.result.error = "camera_config";
    return;
  }
  s.quality = sensor->status.quality;
  s.ready = probe(s);
  if (!s.ready || s.quality != j.cmd.value)
    j.result.error = "camera_verify";
}
} // namespace camera
