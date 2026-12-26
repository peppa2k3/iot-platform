#pragma once

#include <cstdint>
#include <cstddef>
#include <cstring>

namespace iot {
constexpr uint64_t MAX_TTL_MS = 20000;
constexpr uint64_t FUTURE_SKEW_MS = 2000;
constexpr uint64_t MIN_CLOCK_MS = 1700000000000ULL;
constexpr uint64_t JOURNAL_GRACE_MS = 60000;
constexpr size_t JOURNAL_CAPACITY = 32;
constexpr uint32_t RECORD_MAGIC = 0x49505432;  // IPT2

inline bool uuid(const char* s) {
  if (!s || std::strlen(s) != 36) return false;
  for (int i = 0; i < 36; ++i) {
    const char c = s[i];
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (c != '-') return false;
    } else if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
  }
  return true;
}
inline int digits(const char* s, int len) {
  int n = 0;
  for (int i = 0; i < len; ++i) {
    if (s[i] < '0' || s[i] > '9') return -1;
    n = n * 10 + s[i] - '0';
  }
  return n;
}
inline bool leap(int year) { return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0); }
inline int monthDays(int year, int month) {
  const int days[] = {31,28,31,30,31,30,31,31,30,31,30,31};
  return days[month - 1] + (month == 2 && leap(year) ? 1 : 0);
}
// Accept exactly JavaScript Date#toISOString format in UTC, including millis.
inline bool parseIso(const char* s, uint64_t& result) {
  if (!s || std::strlen(s) != 24 || s[4] != '-' || s[7] != '-' || s[10] != 'T' ||
      s[13] != ':' || s[16] != ':' || s[19] != '.' || s[23] != 'Z') return false;
  const int y = digits(s, 4), m = digits(s + 5, 2), d = digits(s + 8, 2),
            h = digits(s + 11, 2), min = digits(s + 14, 2), sec = digits(s + 17, 2), ms = digits(s + 20, 3);
  if (y < 2023 || y > 2099 || m < 1 || m > 12 || d < 1 || d > monthDays(y, m) ||
      h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59 || ms < 0) return false;
  uint64_t days = 0;
  for (int year = 1970; year < y; ++year) days += leap(year) ? 366 : 365;
  for (int month = 1; month < m; ++month) days += monthDays(y, month);
  days += d - 1;
  result = ((((days * 24 + h) * 60 + min) * 60 + sec) * 1000) + ms;
  return true;
}
inline const char* windowError(uint64_t issued, uint64_t expires, uint64_t now) {
  if (expires <= issued || expires - issued > MAX_TTL_MS) return "invalid_expiry";
  if (now < MIN_CLOCK_MS || issued > now + FUTURE_SKEW_MS || expires <= now) return "expired";
  return nullptr;
}

enum class Outcome : uint8_t { Pending = 0, Applied = 1, Unknown = 2, Expired = 3 };
struct Record {
  uint32_t magic;
  char id[37];
  char session[37];
  uint64_t issued;
  uint64_t expires;
  uint8_t target;
  uint8_t state;
  Outcome outcome;
};
inline bool validRecord(const Record& r) {
  // Termination checks avoid out-of-bounds reads on damaged persistent data.
  return r.magic == RECORD_MAGIC && r.id[36] == '\0' && r.session[36] == '\0' &&
    uuid(r.id) && uuid(r.session) && r.issued >= MIN_CLOCK_MS && r.expires > r.issued &&
    r.expires - r.issued <= MAX_TTL_MS && r.target <= 4 && r.state <= 1 &&
    static_cast<uint8_t>(r.outcome) <= static_cast<uint8_t>(Outcome::Expired);
}
inline bool sameCommand(const Record& a, const Record& b) {
  return std::strcmp(a.session, b.session) == 0 && a.issued == b.issued &&
    a.expires == b.expires && a.target == b.target && a.state == b.state;
}
inline int findRecord(const Record* slots, size_t count, const char* id) {
  for (size_t i = 0; i < count; ++i)
    if (slots[i].magic == RECORD_MAGIC && std::strcmp(slots[i].id, id) == 0) return static_cast<int>(i);
  return -1;
}
// Same-target order is determined by durable issuance time, not MQTT
// delivery order. Include pending/unknown/failed intents: their effects may
// have happened. The grace period exceeds maximum TTL, so any newer record
// relevant to an older still-valid command remains available.
inline bool superseded(const Record* slots, size_t count, const Record& record) {
  for (size_t i = 0; i < count; ++i) {
    const auto& prior = slots[i];
    if (prior.magic == RECORD_MAGIC && prior.target == record.target &&
        std::strcmp(prior.session, record.session) == 0 && prior.issued >= record.issued) return true;
  }
  return false;
}
// Never evict an active/unexpired command to make room for new actuation.
inline int freeSlot(const Record* slots, size_t count, uint64_t now) {
  for (size_t i = 0; i < count; ++i)
    if (!slots[i].magic || (now > slots[i].expires && now - slots[i].expires >= JOURNAL_GRACE_MS)) return static_cast<int>(i);
  return -1;
}

struct Result { bool ok; const char* error; int state; };
inline Result recordResult(const Record& r) {
  switch (r.outcome) {
    case Outcome::Applied: return {true, nullptr, r.target < 4 ? r.state : -1};
    case Outcome::Expired: return {false, "expired", -1};
    default: return {false, "outcome_unknown", -1};
  }
}
// Pure, hardware-independent decision path used by the ESP32 callback.
// save must durably commit before returning true; act is called at most
// once for each live intent, and never for an unknown prior outcome.
template<class Save, class Act, class Clock>
Result dispatch(Record* slots, size_t count, bool journalReady, Record record,
                uint64_t now, Save save, Act act, Clock clock) {
  if (!validRecord(record)) return {false, "invalid_command", -1};
  if (const char* error = windowError(record.issued, record.expires, now))
    return {false, error, -1};
  if (!journalReady) return {false, "journal_unavailable", -1};
  const int existing = findRecord(slots, count, record.id);
  if (existing >= 0) {
    const Record& old = slots[existing];
    if (!sameCommand(old, record)) return {false, "id_conflict", -1};
    return recordResult(old);
  }
  if (superseded(slots, count, record)) return {false, "superseded", -1};
  const int slot = freeSlot(slots, count, now);
  if (slot < 0) return {false, "journal_full", -1};
  record.outcome = Outcome::Pending;
  if (!save(slot, record)) return {false, "journal_unavailable", -1};
  slots[slot] = record;
  if (windowError(record.issued, record.expires, clock())) record.outcome = Outcome::Expired;
  else record.outcome = act(record.target, record.state != 0);
  if (!save(slot, record)) return {false, "outcome_unknown", -1};
  slots[slot] = record;
  return recordResult(record);
}
}  // namespace iot
