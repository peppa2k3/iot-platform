// Synthetic example for compilation only. Use setup_secrets.py for real devices.
// Keep secrets.h and CA private key out of Git; CA_CERT is the public trust anchor.
#define WIFI_SSID "example-wifi"
#define WIFI_PASS "example-password"
#define MQTT_HOST "iot.techreview.io.vn"
#define MQTT_PORT 8883
#define DEVICE_ID "example-esp32"
#define DEVICE_PASS "example-device-password"
static const char CA_CERT[] = R"EOF(
-----BEGIN CERTIFICATE-----
...
-----END CERTIFICATE-----
)EOF";
// Optional: append explicit GPIO definitions in local secrets.h after provisioning.
// Default: no outputs, no sensor, no Wake-on-LAN.
// #define IOT_LED_PIN 25
// #define IOT_DHT_PIN 27
// #define IOT_LED_ACTIVE_LOW 0
