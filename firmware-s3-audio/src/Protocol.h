#pragma once
#include <stdint.h>
#include <stdio.h>

namespace protocol {
inline void session(char (&id)[37], uint8_t (&bytes)[16]) {
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  constexpr char hex[] = "0123456789abcdef";
  int p = 0;
  for (int i = 0; i < 16; i++) {
    if (i == 4 || i == 6 || i == 8 || i == 10)
      id[p++] = '-';
    id[p++] = hex[bytes[i] >> 4];
    id[p++] = hex[bytes[i] & 15];
  }
  id[p] = 0;
}
// v1.4 backend/src/protocol.js uses strict schemas. Audio commands are not
// defined there. Never masquerade as a relay, speaker-as-buzzer or PC agent.
struct Packets {
  char status[64], telemetry[64], online[160], will[128], report[160];
  void init(const char *deviceId, const char *sessionId) {
    snprintf(status, sizeof status, "iot/%s/status", deviceId);
    snprintf(telemetry, sizeof telemetry, "iot/%s/telemetry", deviceId);
    snprintf(online, sizeof online,
             R"({"protocolVersion":2,"bootId":"%s","online":true,"sensorState":"unknown"})",
             sessionId);
    snprintf(will, sizeof will, R"({"protocolVersion":2,"bootId":"%s","online":false})", sessionId);
  }
  void update(const char *sessionId, int rssi) {
    char value[24] = {};
    if (rssi >= -150 && rssi <= 0)
      snprintf(value, sizeof value, ",\"rssi\":%d", rssi);
    snprintf(report, sizeof report,
             R"({"protocolVersion":2,"bootId":"%s","sensorState":"unknown"%s})", sessionId, value);
  }
};
} // namespace protocol
