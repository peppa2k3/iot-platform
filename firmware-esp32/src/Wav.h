#pragma once
#include <stdint.h>
#include <string.h>

namespace wav {
constexpr int Header = 44, CaptureSize = Header + 5 * 32000,
              Max = Header + 10 * 32000;
inline void header(uint8_t *out, uint32_t n) {
  // PCM 16 kHz, mono, signed 16-bit LE. No extensions or metadata.
  const uint8_t base[Header] = {
      'R', 'I', 'F', 'F', 0,  0, 0,   0,   'W', 'A',  'V',  'E', 'f', 'm', 't',
      ' ', 16,  0,   0,   0,  1, 0,   1,   0,   0x80, 0x3e, 0,   0,   0,   0x7d,
      0,   0,   2,   0,   16, 0, 'd', 'a', 't', 'a',  0,    0,   0,   0};
  memcpy(out, base, Header);
  for (int i = 0; i < 4; i++) {
    out[4 + i] = (n - 8) >> (8 * i);
    out[40 + i] = (n - Header) >> (8 * i);
  }
}
inline bool valid(const uint8_t *data, int n) {
  if (n <= Header || n > Max || n % 2)
    return false;
  uint8_t expected[Header];
  header(expected, n);
  return !memcmp(data, expected, Header);
}
} // namespace wav
