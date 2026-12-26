#include "hardware_config.h"
static_assert(hardware::allowedPin(-1), "disabled");
static_assert(hardware::allowedPin(25), "demo");
static_assert(!hardware::allowedPin(0) && !hardware::allowedPin(6) &&
              !hardware::allowedPin(34) && !hardware::allowedPin(1), "unsafe pin rejected");
static_assert(!hardware::distinct(25, 25) && hardware::distinct(-1, -1), "uniqueness");
int main() { return 0; }
