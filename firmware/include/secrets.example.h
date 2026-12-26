// Copy thành secrets.h
#define WIFI_SSID "ten-wifi"
#define WIFI_PASS "mat-khau"
#define MQTT_HOST "mqtt.example.com"
#define DEVICE_ID "esp32-01"
#define DEVICE_PASS "mat-khau-thiet-bi"
// Bỏ comment và điền MAC card mạng dây của PC để bật Wake-on-LAN
// #define WOL_MAC {0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF}
// Nội dung mosquitto/certs/ca.crt
static const char CA_CERT[] = R"EOF(
-----BEGIN CERTIFICATE-----
...
-----END CERTIFICATE-----
)EOF";
