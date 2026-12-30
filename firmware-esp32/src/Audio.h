#pragma once
#include "../../firmware-common/AudioDriver.h"
#include "Worker.h"

namespace audio {
using namespace worker;
inline void clearSamples() {
  // Clip never leaves RAM, even if Wi-Fi disappears during capture.
  memset(clip, 0, Samples * sizeof(int16_t));
  memset(input, 0, sizeof input);
  memset(rx, 0, sizeof rx);
  memset(tx, 0, sizeof tx);
}
inline void run(Job &job, Snapshot &s) {
  auto &r = job.result;
  auto kind = job.cmd.op->kind;
  if (!s.ready) {
    r.error = "audio_unavailable";
    return;
  }
  if (kind == Volume) {
    s.volume = volume = job.cmd.value;
    return;
  }
  if (!volume && kind != Measure) {
    r.error = "muted";
    return;
  }
  bool record = kind == Loopback;
  int16_t *other =
      record ? (int16_t *)ps_malloc(Samples * sizeof(int16_t)) : nullptr;
  if (record && !other) {
    r.error = "no_buffer";
    return;
  }
  pollEvents();
  auto step = [&](int k = -1, const int16_t *data = nullptr) {
    if (!live(job)) {
      r.error = "interrupted";
      return false;
    }
    if (!transfer(k, data)) {
      r.error = "i2s_transfer";
      return false;
    }
    return true;
  };
  for (int i = 0; i < 6 && step(); ++i) {
  }
  health = Health{};
  if (!r.error && kind == Tone) {
    for (int tone = 0; tone < 2 && !r.error; tone++) {
      for (int i = 0; i < 20 && step(tone); i++) {
      }
      for (int i = 0; i < 6 && !r.error && step(); i++) {
      }
    }
  } else if (!r.error) {
    float strongest[2] = {};
    int peak[2] = {}, flat[2] = {};
    int samples = job.cmd.value * (Rate / 1000);
    for (int i = 0; i < samples && step(); i += Window) {
      int count = samples - i < Window ? samples - i : Window;
      for (int c = 0; c < 2; c++) {
        auto v = measure(input[c]);
        strongest[c] = fmaxf(strongest[c], v.rms);
        if (v.peak > peak[c])
          peak[c] = v.peak;
        if (v.flat)
          flat[c]++;
        if (record)
          memcpy((c ? other : clip) + i, input[c], count * sizeof(int16_t));
      }
    }
    int c = choose(strongest[0], strongest[1]);
    r.peak = peak[c];
    r.gaps = flat[c] + health.overflow + health.slow + health.dma;
    if (r.gaps > 1000)
      r.gaps = 1000;
    if (!r.error) {
      s.peak = r.peak;
      s.gaps = r.gaps;
      Serial.printf("MIC slot%d peak=%d gaps=%d rmsMax=%.1f\n", c, r.peak,
                    r.gaps, strongest[c]);
      if (record) {
        if (strongest[c] < 3)
          r.error = "weak_signal";
        else {
          if (c)
            memcpy(clip, other, samples * sizeof(int16_t));
          memset(clip + samples, 0, (Samples - samples) * sizeof(int16_t));
          for (int i = 0; i < samples && step(-1, clip + i); i += Window) {
          }
        }
      }
    }
  }
  for (int i = 0; i < 3 && !r.error && step(); i++) {
  }
  if (i2s_zero_dma_buffer(Port) != ESP_OK || health.dma)
    r.error = "i2s_failure";
  if (other) {
    volatile int16_t *wipe = other;
    for (int i = 0; i < Samples; i++)
      wipe[i] = 0;
    free(other);
  }
  clearSamples();
  if (r.error && !strncmp(r.error, "i2s_", 4))
    s.ready = false;
}
} // namespace audio
