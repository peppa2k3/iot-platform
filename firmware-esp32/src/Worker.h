#pragma once
#include "ProtocolV3.h"
#include <Arduino.h>
#include <atomic>
#include <sys/time.h>

namespace worker {
using namespace wire;
inline uint64_t now() {
  timeval tv{};
  gettimeofday(&tv, nullptr);
  return uint64_t(tv.tv_sec) * 1000 + tv.tv_usec / 1000;
}
struct Job {
  Command cmd;
  uint32_t epoch;
  Result result;
};
extern QueueHandle_t jobs, done, reports;
extern std::atomic<uint32_t> generation;
extern std::atomic<bool> connected;
extern std::atomic<bool> occupied;
inline bool live(const Job &j) {
  return !j.epoch || (connected && generation == j.epoch &&
                      !iot::windowError(j.cmd.issued, j.cmd.expires, now()));
}
} // namespace worker
