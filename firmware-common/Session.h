#pragma once
#include <stdint.h>
namespace protocol {
inline void session(char (&id)[37], uint8_t (&bytes)[16]) {
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  constexpr char hex[] = "0123456789abcdef";
  int p = 0;
  for (int i = 0; i < 16; i++) {
    if (i == 4 || i == 6 || i == 8 || i == 10)
      id[p++] = '-';
    id[p++] = hex[bytes[i] >> 4];
    id[p++] = hex[bytes[i] & 15];
  }
  id[p] = 0;
}
}
