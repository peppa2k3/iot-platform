#include "ProtocolV3.h"
#include <cassert>
#include <string>
using namespace wire;

int main() {
  char boot[37];
  uint8_t random[16] = {1, 2, 3};
  protocol::session(boot, random);
  Packets p{};
  p.init("esp-test", boot);
  puts(p.online);
  puts(p.will);
  Snapshot s;
  p.update(s, -151);
  puts(p.report);
  s.ready = true;
  s.temperature = 25.5;
  s.humidity = 68.7;
  s.peak = 32768;
  p.update(s, -55);
  puts(p.report);
  s.ready = false;
  s.sampled = true;
  p.update(s, -55);
  puts(p.report);
  auto frame = [&](const char *action, std::string params) {
    return std::string(R"({"protocolVersion":3,"bootId":")") + boot +
           R"(","issuedAt":"2026-12-30T10:00:00.000Z","expiresAt":"2026-12-30T10:00:15.000Z","id":"cd4fa238-eb15-4b06-b133-01809c1a22de","action":")" +
           action + R"(","params":)" + params + "}";
  };
  Command c{};
  auto valid = [&](std::string x) {
    return parse(x.c_str(), x.size(), boot, c);
  };
  assert(!valid(frame("shutdown", "{}")));
  assert(!valid(frame("wake", "{}")));
  for (auto &op : Actions) {
    if (!op.name)
      continue;
    auto params = [&](std::string v) {
      return std::string("{\"") + (op.field ? op.field : "invalid") +
             "\":" + v + "}";
    };
    assert(!valid(frame(op.name, params("null"))));
    assert(!valid(frame(op.name, params("1.5"))));
    assert(!valid(frame(op.name, params(std::to_string(op.high + 1)))));
    assert(!valid(frame(op.name, params(std::to_string(op.low - 1)))));
    assert(!valid(frame(op.name, R"({"extra":1})")));
    for (int value : {op.low, op.high}) {
      auto data =
          frame(op.name, !op.field ? "{}"
                                   : params(op.kind == SetRelay
                                                ? boolean(value)
                                                : std::to_string(value)));
      assert(!valid(data + "!"));
      assert(!valid(data.substr(0, data.size() - 1) +
                    ",\"action\":\"shutdown\"}"));
      assert(!valid(data.substr(0, 9) + std::string(1, 0) + data.substr(9)));
      assert(!valid(data.substr(0, data.size() - 1)));
      assert(!parse(data.c_str(), data.size(), "other", c));
      assert(valid(data) && c.value == value);
      Ledger ledger;
      assert(ledger.claim(c, c.expires));
      assert(ledger.claim(c, c.issued - 2001));
      assert(!ledger.claim(c, c.issued));
      assert(!strcmp(ledger.claim(c, c.issued), "duplicate"));
      Command late = c;
      late.id[1] = '1';
      assert(!strcmp(ledger.claim(late, c.issued), "superseded"));
      char buf[320];
      p.response(buf, c, {}, "accepted");
      puts(buf);
      p.response(buf, c, {}, "running");
      puts(buf);
      p.response(buf, c, {"busy", 0, 0});
      puts(buf);
      p.response(buf, c, {nullptr, 32768, 2});
      puts(buf);
    }
  }
}
