#include "command_protocol.h"
#include <cassert>
#include <iostream>

int main() {
  const char *id = "33333333-3333-4333-8333-333333333333";
  const char *session = "11111111-1111-4111-8111-111111111111";
  assert(iot::uuid(id));
  assert(!iot::uuid(nullptr) && !iot::uuid("../") && !iot::uuid("33333333-3333-4333-8333-33333333333A"));
  uint64_t start = 0;
  assert(iot::parseIso("2026-03-01T00:00:00.000Z", start) && start == 1772323200000ULL);
  uint64_t out;
  assert(iot::parseIso("2024-02-29T12:00:00.123Z", out));
  assert(!iot::parseIso("2025-02-29T12:00:00.123Z", out));
  assert(!iot::parseIso("2026-03-01T24:00:00.000Z", out));
  assert(!iot::parseIso("2026-03-01T00:00:60.000Z", out));
  assert(!iot::parseIso("2026-03-01T00:00:00.00Z", out));
  assert(!iot::parseIso("2026-03-01T00:00:00.000+00:00", out));
  assert(!iot::windowError(start, start + 15000, start));
  assert(iot::windowError(start, start + 15000, start + 15000));
  assert(iot::windowError(start, start + 20001, start));
  assert(iot::windowError(start + 2001, start + 15000, start));
  assert(iot::windowError(start, start, start));
  assert(iot::windowError(start, start + 15000, 0));

  iot::Record journal[2]{};
  const int idx = iot::freeSlot(journal, 2, start);
  assert(idx == 0);
  iot::Record r{};
  r.magic = iot::RECORD_MAGIC; std::strcpy(r.id, id); std::strcpy(r.session, session);
  r.issued = start; r.expires = start + 15000; r.target = 2; r.state = 1; r.outcome = iot::Outcome::Pending;
  assert(iot::validRecord(r));
  // Simulate a crash after storing intent: reopen from serialized bytes.
  unsigned char raw[sizeof r];
  std::memcpy(raw, &r, sizeof r); std::memcpy(&journal[idx], raw, sizeof r);
  assert(iot::findRecord(journal, 2, id) == idx);
  assert(journal[idx].outcome == iot::Outcome::Pending);
  assert(iot::sameCommand(r, journal[idx]));
  r.state = 0; assert(!iot::sameCommand(r, journal[idx])); r.state = 1;
  std::strcpy(r.session, "22222222-2222-4222-8222-222222222222");
  assert(!iot::sameCommand(r, journal[idx]));
  assert(iot::freeSlot(journal, 2, start) == 1);
  journal[1] = journal[0];
  assert(iot::freeSlot(journal, 2, start + 15000) == -1);
  assert(iot::freeSlot(journal, 2, start + 74999) == -1);
  assert(iot::freeSlot(journal, 2, start + 75000) == 0);
  r.id[36] = 'a'; assert(!iot::validRecord(r));
  std::cout << "Firmware protocol validation, expiry and journal bounds PASS\n";
}
