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

  // Exercise the exact command dispatch used in onCommand, with fake actuators
  // and durable records simulated by bytes. No GPIO or LAN traffic.
  iot::Record live[1]{};
  iot::Record durable[1]{};
  iot::Record cmd{};
  cmd.magic = iot::RECORD_MAGIC;
  std::strcpy(cmd.id, id); std::strcpy(cmd.session, session);
  cmd.issued = start; cmd.expires = start + 15000; cmd.target = 2; cmd.state = 1;
  int actions = 0, saves = 0;
  int failAt = 0;
  uint64_t now = start;
  auto save = [&](int i, const iot::Record& next) {
    if (++saves == failAt) return false;
    durable[i] = next; return true;
  };
  auto act = [&](uint8_t target, bool state) {
    assert(target == 2 && state); ++actions;
    return iot::Outcome::Applied;
  };
  auto clock = [&]() { return now; };
  auto run = [&](iot::Record request, bool ready = true) {
    return iot::dispatch(live, 1, ready, request, start, save, act, clock);
  };
  assert(run(cmd).ok && actions == 1 && saves == 2);
  assert(run(cmd).ok && actions == 1 && saves == 2);  // lost ACK / duplicate
  live[0] = durable[0];  // restart from persistent record
  assert(run(cmd).ok && actions == 1);
  auto different = cmd; different.state = 0;
  assert(std::strcmp(run(different).error, "id_conflict") == 0 && actions == 1);
  std::strcpy(different.id, "44444444-4444-4444-8444-444444444444");
  assert(std::strcmp(run(different).error, "journal_full") == 0 && actions == 1);
  assert(std::strcmp(run(cmd, false).error, "journal_unavailable") == 0);
  live[0] = {}; durable[0] = {}; saves = 0; failAt = 1;
  assert(!run(cmd).ok && actions == 1);  // failed durable intent, no effect
  saves = 0; failAt = 2;
  assert(std::strcmp(run(cmd).error, "outcome_unknown") == 0 && actions == 2);  // lost outcome, action uncertainty
  live[0] = durable[0];
  assert(std::strcmp(run(cmd).error, "outcome_unknown") == 0 && actions == 2);
  live[0] = {}; durable[0] = {}; failAt = 0; now = start + 15000;
  assert(std::strcmp(run(cmd).error, "expired") == 0 && actions == 2);  // expires while reserving
  std::cout << "Firmware protocol validation, expiry and journal bounds PASS\n";
}
