#pragma once
#include <stdio.h>
#include "../../firmware-common/Session.h"
namespace protocol {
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
