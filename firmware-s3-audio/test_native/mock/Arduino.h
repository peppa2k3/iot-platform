#pragma once
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <stdint.h>
struct Console{
 template<typename... Args> void printf(const char *fmt,Args...args){std::printf(fmt,args...);}
 void begin(int){} void println(const char *s){puts(s);} int available(){return 0;} int read(){return -1;}
} Serial;
struct Chip {uint32_t getFlashChipSize(){return 16777216;} uint32_t getPsramSize(){return 8386279;}} ESP;
void delay(int){}
uint32_t millis(){return 0;}
void* ps_malloc(size_t n){return malloc(n);}
