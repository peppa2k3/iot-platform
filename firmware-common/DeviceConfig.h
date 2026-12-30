#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

namespace device {
constexpr unsigned Profiles = 3;
constexpr unsigned MaxPem = 4096;
constexpr char Host[] = "iot.techreview.io.vn";
constexpr unsigned Port = 8883;

struct Network {
  char ssid[33];
  char pass[64];
};

// All fields are bytes. The USB payload ends at the first NUL after the PEM.
// Keep the layout in sync with setup_device.py. No pointers or compiler padding.
struct Config {
  char id[33];
  char password[129];
  char apKey[25];
  Network wifi[Profiles];
  char ca[MaxPem + 1];
};
static_assert(offsetof(Config, ca) == 478, "USB layout changed");
inline size_t encodedSize(const Config &c) { return offsetof(Config, ca) + strlen(c.ca) + 1; }

template <size_t N> inline bool field(const char (&s)[N], size_t minimum) {
  const void *end = memchr(s, 0, N);
  return end && size_t(static_cast<const char *>(end) - s) >= minimum;
}
inline bool validNetwork(const Network &n) { return field(n.ssid, 1) && field(n.pass, 8); }
inline bool valid(const Config &c, size_t bytes) {
  if (bytes <= offsetof(Config, ca) + 1 || bytes > sizeof(c) || !field(c.ca, 1) ||
      bytes != encodedSize(c) || strncmp(c.ca, "-----BEGIN CERTIFICATE-----", 27) ||
      !strstr(c.ca, "-----END CERTIFICATE-----") || strstr(c.ca, "PRIVATE KEY"))
    return false;
  if (!field(c.id, 3) || !strcmp(c.id, "backend") || !strcmp(c.id, "iot-provisioner") ||
      !field(c.password, 12) || !field(c.apKey, 24) || !validNetwork(c.wifi[0]))
    return false;
  for (unsigned i = 0; c.id[i]; i++) {
    char ch = c.id[i];
    if ((ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') && !(ch == '-' && i && c.id[i + 1]))
      return false;
  }
  for (const auto &n : c.wifi)
    if (n.ssid[0] && !validNetwork(n))
      return false;
  return true;
}
inline void prefer(Network (&list)[Profiles], const Network &n) {
  unsigned at = 0;
  while (at + 1 < Profiles && strcmp(list[at].ssid, n.ssid))
    ++at;
  while (at) {
    list[at] = list[at - 1];
    --at;
  }
  list[0] = n;
}
// Serial line noise check only. Trust comes from physical USB provisioning and TLS.
inline uint32_t checksum(const void *data, size_t n) {
  const auto *p = static_cast<const uint8_t *>(data);
  uint32_t v = 2166136261u;
  while (n--)
    v = (v ^ *p++) * 16777619u;
  return v;
}
inline uint32_t little(const uint8_t *p) {
  return uint32_t(p[0]) | (uint32_t(p[1]) << 8) | (uint32_t(p[2]) << 16) | (uint32_t(p[3]) << 24);
}
inline bool due(uint32_t now, uint32_t target) { return int32_t(now - target) >= 0; }
} // namespace device
