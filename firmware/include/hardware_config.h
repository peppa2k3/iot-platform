#pragma once
// Default is monitor-only. Set only deliberately wired GPIOs in local secrets.h.
#ifndef IOT_LED_PIN
#define IOT_LED_PIN -1
#endif
#ifndef IOT_BUZZER_PIN
#define IOT_BUZZER_PIN -1
#endif
#ifndef IOT_RELAY_PIN
#define IOT_RELAY_PIN -1
#endif
#ifndef IOT_FAN_PIN
#define IOT_FAN_PIN -1
#endif
#ifndef IOT_DHT_PIN
#define IOT_DHT_PIN -1
#endif
#ifndef IOT_LED_ACTIVE_LOW
#define IOT_LED_ACTIVE_LOW 0
#endif
#ifndef IOT_BUZZER_ACTIVE_LOW
#define IOT_BUZZER_ACTIVE_LOW 0
#endif
#ifndef IOT_RELAY_ACTIVE_LOW
#define IOT_RELAY_ACTIVE_LOW 1
#endif
#ifndef IOT_FAN_ACTIVE_LOW
#define IOT_FAN_ACTIVE_LOW 0
#endif
#ifndef MQTT_PORT
#define MQTT_PORT 8883
#endif
namespace hardware {
// ESP32 DevKit (classic ESP32). Exclude boot strapping, flash/PSRAM,
// UART, input-only GPIO. These pins are not a substitute for safe circuitry.
constexpr bool allowedPin(int pin) {
  return pin == -1 || pin == 13 || pin == 14 || pin == 18 || pin == 19 ||
    pin == 21 || pin == 22 || pin == 23 || pin == 25 || pin == 26 ||
    pin == 27 || pin == 32 || pin == 33;
}
constexpr bool distinct(int a, int b) { return a < 0 || b < 0 || a != b; }
constexpr bool polarity(int p) { return p == 0 || p == 1; }
static_assert(allowedPin(IOT_LED_PIN) && allowedPin(IOT_BUZZER_PIN) &&
  allowedPin(IOT_RELAY_PIN) && allowedPin(IOT_FAN_PIN) && allowedPin(IOT_DHT_PIN),
  "Use -1 or an approved GPIO on esp32dev");
static_assert(distinct(IOT_LED_PIN, IOT_BUZZER_PIN) && distinct(IOT_LED_PIN, IOT_RELAY_PIN) &&
  distinct(IOT_LED_PIN, IOT_FAN_PIN) && distinct(IOT_LED_PIN, IOT_DHT_PIN) &&
  distinct(IOT_BUZZER_PIN, IOT_RELAY_PIN) && distinct(IOT_BUZZER_PIN, IOT_FAN_PIN) &&
  distinct(IOT_BUZZER_PIN, IOT_DHT_PIN) && distinct(IOT_RELAY_PIN, IOT_FAN_PIN) &&
  distinct(IOT_RELAY_PIN, IOT_DHT_PIN) && distinct(IOT_FAN_PIN, IOT_DHT_PIN),
  "Configured ESP32 GPIOs must be distinct");
static_assert(polarity(IOT_LED_ACTIVE_LOW) && polarity(IOT_BUZZER_ACTIVE_LOW) &&
  polarity(IOT_RELAY_ACTIVE_LOW) && polarity(IOT_FAN_ACTIVE_LOW),
  "Set polarity to 0 (active-high) or 1 (active-low)");
static_assert(MQTT_PORT >= 1 && MQTT_PORT <= 65535, "Invalid TLS MQTT port");
}
