#include <cassert>
#include <cstring>
#include <cstdio>
#include "../src/DeviceConfig.h"
#include "../src/Protocol.h"
using namespace device;
int main() {
  uint8_t h[12];
  Config c{};
  assert(fread(h, 1, sizeof h, stdin) == 12 && !memcmp(h, "CFG3", 4));
  size_t len = little(h + 4);
  assert(len <= sizeof c && fread(&c, 1, len, stdin) == len);
  assert(checksum(&c, len) == little(h + 8));
  assert(!strcmp(c.id, "esp32-s3-01") && !strcmp(c.wifi[0].ssid, "Nhà 2.4G"));
  assert(!strcmp(c.wifi[0].pass, "test-wifi") && strlen(c.password) == 64);
  assert(valid(c, len));
  assert(!valid(c, len - 1));
  c.password[0] ^= 1;
  assert(checksum(&c, len) != little(h + 8));
  c.password[0] ^= 1;
  Network second = {"second", "network2"};
  Network third = {"third", "network3"};
  prefer(c.wifi, second);
  prefer(c.wifi, third);
  assert(!strcmp(c.wifi[2].ssid, "Nhà 2.4G"));
  prefer(c.wifi, second);
  assert(!strcmp(c.wifi[0].ssid, "second") && !strcmp(c.wifi[1].ssid, "third"));
  assert(!strcmp(c.wifi[2].ssid, "Nhà 2.4G"));
  assert(due(10, 0xfffffff0u) && !due(0xfffffff0u, 10));
  protocol::Packets p;
  char session[37];
  uint8_t bytes[16]{};
  protocol::session(session, bytes);
  p.init(c.id, session);
  p.update(session, -53);
  puts(p.status);
  puts(p.online);
  puts(p.telemetry);
  puts(p.report);
  puts(p.will);
  p.update(session, 127);
  puts(p.report);
  memset(c.id, 'a', sizeof c.id);
  assert(!valid(c, len));
}
