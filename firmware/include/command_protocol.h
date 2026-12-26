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
// Never evict an active/unexpired command to make room for new actuation.
inline int freeSlot(const Record* slots, size_t count, uint64_t now) {
  for (size_t i = 0; i < count; ++i)
    if (!slots[i].magic || (now > slots[i].expires && now - slots[i].expires >= JOURNAL_GRACE_MS)) return static_cast<int>(i);
  return -1;
}
}  // namespace iot
