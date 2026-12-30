#pragma once
#include "../../firmware-common/DeviceConfig.h"
#include "Audio.h"
#include "Wav.h"
#include "WebRoots.h"
#include <esp_http_client.h>

namespace media {
using namespace worker;
struct Buffer {
  uint8_t *data = nullptr;
  int size = 0;
  Buffer() = default;
  Buffer(const Buffer &) = delete;
  Buffer &operator=(const Buffer &) = delete;
  bool allocate(int n) {
    if (data || n <= 0 || n > wav::Max)
      return false;
    data = static_cast<uint8_t *>(ps_malloc(n));
    if (data)
      size = n;
    return data;
  }
  void clear() {
    if (!data)
      return;
    volatile uint8_t *p = data;
    for (int i = 0; i < size; i++)
      p[i] = 0;
    free(data);
    data = nullptr;
    size = 0;
  }
  ~Buffer() { clear(); }
};
Buffer slot;
uint32_t slotEpoch = 0, storedAt = 0;
inline bool expireFile(Snapshot &s) {
  if (!slot.data ||
      (connected && generation == slotEpoch && millis() - storedAt < 900000))
    return false;
  slot.clear();
  s.fileBytes = 0;
  return true;
}
struct Client {
  esp_http_client_handle_t h;
  ~Client() {
    if (h)
      esp_http_client_cleanup(h);
  }
};
// A command cannot change the origin, endpoint, CA or HTTP method.
// Stream in bounded pieces and never play an incomplete download.
inline const char *exchange(const Job &j, Buffer &b, bool put) {
  if (!live(j))
    return "interrupted";
  esp_http_client_config_t cfg{};
  cfg.host = device::Host;
  cfg.port = 443;
  cfg.transport_type = HTTP_TRANSPORT_OVER_SSL;
  cfg.path = "/api/media/transfer";
  cfg.cert_pem = Roots;
  cfg.timeout_ms = 6000;
  cfg.disable_auto_redirect = true;
  cfg.method = put ? HTTP_METHOD_PUT : HTTP_METHOD_GET;
  cfg.buffer_size = 2048;
  Client client{esp_http_client_init(&cfg)};
  auto h = client.h;
  char auth[48];
  snprintf(auth, sizeof auth, "Bearer %s", j.cmd.ticket);
  if (!h || esp_http_client_set_header(h, "Authorization", auth) != ESP_OK ||
      esp_http_client_set_header(h, "Accept-Encoding", "identity") != ESP_OK ||
      (put && esp_http_client_set_header(h, "Content-Type",
                                         "application/octet-stream") != ESP_OK))
    return "https_init";
  if (esp_http_client_open(h, put ? b.size : 0) != ESP_OK)
    return "https_connect";
  auto headers = [&]() -> const char * {
    auto n = esp_http_client_fetch_headers(h);
    int status = esp_http_client_get_status_code(h);
    if (status == 507)
      return "media_full";
    if (status == 403)
      return "transfer_expired";
    if (status != (put ? 201 : 200))
      return "https_response";
    if (!put) {
      if (n < 1 || n > wav::Max || esp_http_client_is_chunked_response(h))
        return "invalid_size";
      if (!b.allocate(int(n)))
        return "no_buffer";
    }
    return nullptr;
  };
  if (!put)
    if (auto err = headers())
      return err;
  for (int off = 0; off < b.size;) {
    if (!live(j))
      return "interrupted";
    int n = b.size - off;
    if (n > 2048)
      n = 2048;
    char *p = reinterpret_cast<char *>(b.data + off);
    int done =
        put ? esp_http_client_write(h, p, n) : esp_http_client_read(h, p, n);
    if (done <= 0 || done > n)
      return "incomplete";
    off += done;
  }
  if (put)
    if (auto err = headers())
      return err;
  return live(j) ? nullptr : "interrupted";
}

inline bool consent(const Job &j) {
  Serial.println(
      "WEB MIC 5s: tap and release BOOT within 15s to approve upload");
  const uint32_t start = millis();
  bool armed = false, down = false;
  uint32_t pressed = 0;
  while (millis() - start < 15000 && live(j)) {
    bool low = digitalRead(connection::SetupButton) == LOW;
    if (!low) {
      if (down && millis() - pressed >= 60 && millis() - pressed < 1500)
        return true;
      armed = true;
      down = false;
    } else if (armed && !down) {
      down = true;
      pressed = millis();
    }
    delay(15);
  }
  return false;
}
inline bool step(Job &j, int tone = -1, const int16_t *samples = nullptr) {
  if (!live(j))
    j.result.error = "interrupted";
  else if (!audio::transfer(tone, samples) || audio::health.dma)
    j.result.error = "i2s_transfer";
  return !j.result.error;
}
inline void capture(Job &j, Buffer &b, Snapshot &s) {
  Buffer other;
  if (!b.allocate(wav::CaptureSize) ||
      !other.allocate(wav::CaptureSize - wav::Header)) {
    j.result.error = "no_buffer";
    return;
  }
  wav::header(b.data, b.size);
  if (!consent(j)) {
    j.result.error = live(j) ? "consent_timeout" : "interrupted";
    return;
  }
  Serial.println("MIC REC 5s -> Owner");
  for (int w = 0; w < 4; w++)
    if (!step(j, 1))
      return;
  for (int w = 0; w < 7; w++)
    if (!step(j))
      return;
  audio::health = audio::Health{};
  float rms[2] = {};
  int peak[2] = {}, flat[2] = {};
  uint8_t *channels[] = {b.data + wav::Header, other.data};
  for (int i = 0; i < 5 * Rate; i += Window) {
    if (!step(j))
      return;
    for (int c = 0; c < 2; c++) {
      auto v = measure(audio::input[c]);
      rms[c] = fmaxf(rms[c], v.rms);
      if (v.peak > peak[c])
        peak[c] = v.peak;
      if (v.flat)
        flat[c]++;
      memcpy(channels[c] + 2 * i, audio::input[c], 2 * Window);
    }
  }
  int chosen = audio::choose(rms[0], rms[1]);
  s.peak = peak[chosen];
  s.gaps = flat[chosen] + audio::health.overflow + audio::health.slow;
  if (s.gaps > 1000)
    s.gaps = 1000;
  if (chosen)
    memcpy(channels[0], channels[1], other.size);
  Serial.printf("MIC END peak=%d gaps=%d\n", s.peak, s.gaps);
  if (rms[chosen] < 3)
    j.result.error = "weak_signal";
  else if (audio::health.overflow)
    j.result.error = "i2s_gap";
  for (int w = 0; w < 3 && !j.result.error; w++)
    step(j, 0);
  for (int w = 0; w < 4 && !j.result.error; w++)
    step(j);
}
inline void play(Job &j, Buffer &b) {
  if (!wav::valid(b.data, b.size)) {
    j.result.error = "invalid_wav";
    return;
  }
  // Scale once per clip to the driver's headroom. Per-sample clipping
  // distorts loud browser audio and quiet INMP441 clips need some gain.
  const auto *p = b.data + wav::Header;
  int peak = 750;
  for (int i = 0; i < b.size - wav::Header; i += 2) {
    int16_t v;
    memcpy(&v, p + i, 2);
    if (abs(int(v)) > peak)
      peak = abs(int(v));
  }
  for (int i = 0; i < b.size - wav::Header; i += 2 * Window) {
    int n = b.size - wav::Header - i;
    if (n > 2 * Window)
      n = 2 * Window;
    memset(audio::clip, 0, 2 * Window);
    memcpy(audio::clip, p + i, n);
    for (int k = 0; k < n / 2; k++)
      audio::clip[k] = int32_t(audio::clip[k]) * 6000 / peak;
    if (!step(j, -1, audio::clip))
      return;
  }
  for (int i = 0; i < 4 && step(j); i++) {
  }
}
inline void run(Job &j, Snapshot &s) {
  auto kind = j.cmd.op->kind;
  auto &r = j.result;
  Buffer b;
  expireFile(s);
  if (kind == SendFile) {
    r.error = slot.data ? exchange(j, slot, true) : "file_missing";
    r.bytes = slot.size;
    return;
  }
  if (kind == ReceiveFile) {
    r.error = exchange(j, b, false);
    if (!r.error) {
      slot.clear();
      slot.data = b.data;
      b.data = nullptr;
      r.bytes = s.fileBytes = slot.size = b.size;
      slotEpoch = j.epoch;
      storedAt = millis();
    }
    return;
  }
  if (!s.ready) {
    r.error = "not_ready";
    return;
  }
  if (!s.volume) {
    r.error = "muted";
    return;
  }
  if (kind == Play && (r.error = exchange(j, b, false)))
    return;
  audio::pollEvents();
  audio::health = audio::Health{};
  if (kind == Play) {
    int previous = audio::gain;
    audio::gain = 1;
    play(j, b);
    audio::gain = previous;
  } else {
    capture(j, b, s);
  }
  if (i2s_zero_dma_buffer(audio::Port) != ESP_OK || audio::health.dma)
    r.error = "i2s_failure";
  audio::clearSamples();
  if (r.error) {
    if (!strcmp(r.error, "i2s_transfer") || !strcmp(r.error, "i2s_failure"))
      s.ready = false;
    return;
  }
  if (kind == Capture) {
    r.error = exchange(j, b, true);
    r.bytes = b.size;
  }
}
} // namespace media
