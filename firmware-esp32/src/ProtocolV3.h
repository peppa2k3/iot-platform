#pragma once
#include "../../firmware-common/Session.h"
#include "../../firmware/include/command_protocol.h"
#include "Target.h"
#include <cJSON.h>
#include <cstdio>
#include <memory>

namespace wire {
using namespace target;
constexpr int MaxCommand = 512;
struct Command {
  char id[37], ticket[37];
  const Operation *op;
  int value;
  uint64_t issued, expires;
};
struct Result {
  const char *error;
  int peak, gaps, bytes;
};
inline const cJSON *item(const cJSON *o, const char *key) {
  return cJSON_GetObjectItemCaseSensitive(o, key);
}
inline const char *str(const cJSON *o, const char *key) {
  auto p = item(o, key);
  return cJSON_IsString(p) ? p->valuestring : "";
}
// Only the flat, unescaped ASCII envelope produced by commands.js is valid.
// Reject embedded NUL, escapes and deep nesting before recursive JSON parsing.
inline bool parse(const char *raw, size_t size, const char *session,
                  Command &out) {
  if (!size || size > MaxCommand || raw[size] != 0)
    return false;
  int depth = 0;
  bool quoted = false;
  for (size_t i = 0; i < size; i++) {
    char c = raw[i];
    if (c < ' ' || c > '~' || c == '\\' || c == '[' || c == ']')
      return false;
    if (c == '"')
      quoted = !quoted;
    if (quoted)
      continue;
    if (c == '{' && ++depth > 2)
      return false;
    if (c == '}' && --depth < 0)
      return false;
  }
  if (depth || quoted)
    return false;
  std::unique_ptr<cJSON, decltype(&cJSON_Delete)> doc(
      cJSON_ParseWithOpts(raw, nullptr, 1), cJSON_Delete);
  auto o = doc.get();
  if (!cJSON_IsObject(o) || cJSON_GetArraySize(o) != 7)
    return false;
  auto version = item(o, "protocolVersion"), params = item(o, "params");
  auto id = str(o, "id");
  if (!cJSON_IsNumber(version) || version->valuedouble != 3 ||
      !cJSON_IsObject(params) || !iot::uuid(id) ||
      strcmp(session, str(o, "bootId")) ||
      !iot::parseIso(str(o, "issuedAt"), out.issued) ||
      !iot::parseIso(str(o, "expiresAt"), out.expires) ||
      out.expires <= out.issued)
    return false;
  for (const auto &op : Actions) {
    if (!op.name || strcmp(op.name, str(o, "action")))
      continue;
    if (out.expires - out.issued > (mediaOp(op.kind) ? 60000 : 15000) ||
        cJSON_GetArraySize(params) != (op.field ? 1 : 0))
      return false;
    out.value = 0;
    if (op.field) {
      auto v = item(params, op.field);
      if (mediaOp(op.kind)) {
        const char *ticket = str(params, "ticket");
        if (!iot::uuid(ticket))
          return false;
        memcpy(out.ticket, ticket, 37);
      } else if (op.kind == SetRelay) {
        if (!cJSON_IsBool(v))
          return false;
        out.value = cJSON_IsTrue(v);
      } else {
        if (!cJSON_IsNumber(v) || v->valuedouble != v->valueint ||
            v->valueint < op.low || v->valueint > op.high)
          return false;
        out.value = v->valueint;
      }
    }
    out.op = &op;
    memcpy(out.id, id, 37);
    return true;
  }
  return false;
}

inline bool expired(const Command &c, uint64_t now) {
  if (!c.op || !mediaOp(c.op->kind))
    return iot::windowError(c.issued, c.expires, now) != nullptr;
  return c.expires <= c.issued || c.expires - c.issued > 60000 ||
         now < iot::MIN_CLOCK_MS || c.issued > now + iot::FUTURE_SKEW_MS ||
         c.expires <= now;
}
// One resource per image. Rotate this RAM ledger only with a fresh MQTT UUID.
// A newer intent supersedes older ones even after their cache slots expire.
struct Ledger {
  struct Entry {
    char id[37];
    uint64_t expiry;
  };
  Entry slots[32]{};
  uint64_t newest = 0;
  const char *claim(const Command &c, uint64_t now) {
    if (expired(c, now))
      return "expired";
    Entry *freeSlot = nullptr;
    for (auto &s : slots) {
      if (!strcmp(s.id, c.id))
        return "duplicate";
      if (!s.expiry || now > s.expiry + 2000)
        freeSlot = &s;
    }
    if (c.issued <= newest)
      return "superseded";
    if (!freeSlot)
      return "busy";
    memcpy(freeSlot->id, c.id, 37);
    freeSlot->expiry = c.expires;
    newest = c.issued;
    return nullptr;
  }
};

inline const char *boolean(bool b) { return b ? "true" : "false"; }
struct Snapshot {
  bool ready = false, busy = false, on = false, sampled = false;
  float temperature = 0, humidity = 0;
  int fileBytes = 0, volume = 25, peak = -1, gaps = 0, quality = 15, frames = 0;
};
struct Packets {
  char status[64], telemetry[64], cmd[64], ack[64], online[512], will[128],
      report[320];
  char boot[37];
  void init(const char *id, const char *uuid) {
    memcpy(boot, uuid, 37);
    snprintf(status, sizeof status, "iot/%s/status", id);
    snprintf(telemetry, sizeof telemetry, "iot/%s/telemetry", id);
    snprintf(cmd, sizeof cmd, "iot/%s/cmd", id);
    snprintf(ack, sizeof ack, "iot/%s/ack", id);
    char caps[240] = {};
    if (*Required)
      snprintf(caps, sizeof caps, "\"%s\"", Required);
    for (auto &op : Actions)
      if (op.name) {
        size_t n = strlen(caps);
        snprintf(caps + n, sizeof caps - n, "%s\"%s\"", n ? "," : "", op.name);
      }
    snprintf(
        online, sizeof online,
        R"({"protocolVersion":3,"bootId":"%s","online":true,"manifest":{"profile":"%s","board":"%s","fwVersion":"%s","capabilities":[%s]}})",
        boot, Profile, Board, Version, caps);
    snprintf(will, sizeof will,
             R"({"protocolVersion":3,"bootId":"%s","online":false})", boot);
  }
  void update(const Snapshot &s, int rssi) {
    char fields[160];
#ifdef APP_AUDIO
    snprintf(
        fields, sizeof fields,
        R"("micReady":%s,"speakerReady":%s,"busy":%s,"volume":%d,"fileBytes":%d)",
        boolean(s.ready), boolean(s.ready), boolean(s.busy), s.volume,
        s.fileBytes);
    size_t len = strlen(fields);
    if (s.peak >= 0)
      snprintf(fields + len, sizeof fields - len, R"(,"peak":%d,"gaps":%d)",
               s.peak, s.gaps);
#elif defined(APP_CAMERA)
    snprintf(fields, sizeof fields,
             R"("cameraReady":%s,"busy":%s,"quality":%d,"frames":%d)",
             boolean(s.ready), boolean(s.busy), s.quality, s.frames);
#elif defined(APP_RELAY)
    snprintf(fields, sizeof fields, R"("relay":%s)", boolean(s.on));
#else
    if (s.ready)
      snprintf(fields, sizeof fields,
               R"("sensorState":"ok","temperature":%.2f,"humidity":%.2f)",
               s.temperature, s.humidity);
    else
      snprintf(fields, sizeof fields, R"("sensorState":"%s")",
               s.sampled ? "error" : "unknown");
#endif
    char signal[24] = {};
    if (rssi >= -150 && rssi <= 0)
      snprintf(signal, sizeof signal, R"(,"rssi":%d)", rssi);
    snprintf(report, sizeof report,
             R"({"protocolVersion":3,"bootId":"%s","profile":"%s",%s%s})", boot,
             Profile, fields, signal);
  }
  void response(char (&buf)[320], const Command &c, const Result &r,
                const char *progress = nullptr) const {
    char suffix[104] = {}, fields[72] = {};
    if (!progress && !r.error) {
      switch (c.op->kind) {
      case Measure:
        snprintf(fields, sizeof fields, R"("peak":%d,"gaps":%d)", r.peak,
                 r.gaps);
        break;
      case Loopback:
        snprintf(fields, sizeof fields, R"("peak":%d,"played":true)", r.peak);
        break;
      case Capture:
      case ReceiveFile:
      case SendFile:
        snprintf(fields, sizeof fields, R"("bytes":%d)", r.bytes);
        break;
      case Play:
      case Tone:
        strcpy(fields, R"("played":true)");
        break;
      case SetRelay:
        snprintf(fields, sizeof fields, R"("state":%s)", boolean(c.value));
        break;
      default:
        snprintf(fields, sizeof fields, R"("%s":%d)", c.op->field, c.value);
      }
      snprintf(suffix, sizeof suffix, R"(,"result":{%s})", fields);
    } else if (r.error)
      snprintf(suffix, sizeof suffix, R"(,"error":"%s")", r.error);
    snprintf(
        buf, sizeof buf,
        R"({"protocolVersion":3,"bootId":"%s","id":"%s","action":"%s","phase":"%s"%s})",
        boot, c.id, c.op->name,
        progress  ? progress
        : r.error ? "failed"
                  : "completed",
        suffix);
  }
};
} // namespace wire
