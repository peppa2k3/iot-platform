// Include once after selecting connection::Broker, ConfigNamespace and SetupButton.
#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include <WiFi.h>
#include <mbedtls/x509_crt.h>
#include "Portal.h"

namespace connection {
namespace {
using namespace device;
Config cfg{};
Network candidate{};
Broker broker;
Portal portal;
QueueHandle_t commands = nullptr;
bool configured = false, linked = false, joining = false;
unsigned profile = 0;
uint32_t joinAt = 0, attempt = 0, clockLog = 0;
constexpr uint32_t Timeout = 20000;

bool save(const Config &data) {
  Preferences prefs;
  if (!prefs.begin(ConfigNamespace, false))
    return false;
  size_t len = encodedSize(data);
  bool ok = prefs.putBytes("cfg3", &data, len) == len;
  prefs.end();
  return ok;
}
bool load() {
  Preferences prefs;
  if (!prefs.begin(ConfigNamespace, true))
    return false;
  size_t n = prefs.getBytesLength("cfg3");
  bool ok = n && n <= sizeof cfg && prefs.getBytes("cfg3", &cfg, n) == n && valid(cfg, n);
  prefs.end();
  return ok;
}

bool readExact(void *dest, size_t n) {
  auto *out = static_cast<uint8_t *>(dest);
  uint32_t start = millis();
  size_t used = 0;
  while (used < n && millis() - start < 5000) {
    int available = Serial.available();
    if (available <= 0) {
      delay(2);
      continue;
    }
    size_t count = size_t(available) < n - used ? size_t(available) : n - used;
    used += Serial.read(out + used, count);
  }
  return used == n;
}
// Only the physical USB-UART can replace the broker identity. A failed
// transfer must leave the active configuration and committed NVS intact.
bool receive(Config &fresh) {
  uint8_t header[12];
  Serial.println("\nS3CFG3 READY");
  if (!readExact(header, sizeof header) || memcmp(header, "CFG3", 4))
    return false;
  size_t n = little(header + 4);
  if (!n || n > sizeof fresh || !readExact(&fresh, n) ||
      checksum(&fresh, n) != little(header + 8) || !valid(fresh, n))
    return false;
  mbedtls_x509_crt ca;
  mbedtls_x509_crt_init(&ca);
  bool good = mbedtls_x509_crt_parse(&ca, reinterpret_cast<const unsigned char *>(fresh.ca),
                                     strlen(fresh.ca) + 1) == 0 &&
              ca.ca_istrue && !ca.next;
  mbedtls_x509_crt_free(&ca);
  return good && save(fresh);
}
void usb() {
  broker.stop();
  auto *fresh = new (std::nothrow) Config{};
  bool ok = fresh && receive(*fresh);
  delete fresh;
  if (ok) {
    Serial.println("S3CFG3 SAVED");
    Serial.flush();
    delay(250);
    ESP.restart();
  } else {
    Serial.println("S3CFG3 FAILED");
    delay(300);
    while (Serial.available())
      Serial.read();
  }
}
void startPortal() {
  if (!configured) {
    Serial.println("Run Setup-Device.cmd first");
    return;
  }
  if (portal.running())
    return;
  broker.stop();
  linked = false;
  joining = false;
  candidate = Network{};
  WiFi.disconnect();
  WiFi.mode(WIFI_AP);
  if (!portal.open(cfg)) {
    Serial.println("AP failed");
    WiFi.mode(WIFI_STA);
    joinAt = millis();
  }
}
void button() {
  static uint32_t pressed = 0;
  static bool held = false;
  if (digitalRead(SetupButton) == HIGH) {
    pressed = 0;
    held = false;
    return;
  }
  if (!pressed)
    pressed = millis();
  if (!held && millis() - pressed >= 5000) {
    held = true;
    startPortal();
  }
}
void info() {
  if (!configured) {
    Serial.println("Not configured. Run Setup-Device.cmd");
    return;
  }
  Serial.printf("Device %s | Wi-Fi %s | clock %s | free heap=%u PSRAM=%u\n", cfg.id,
                portal.running() ? "setup"
                : linked         ? "connected"
                                 : "searching",
                time(nullptr) >= 1700000000 ? "ready" : "waiting", unsigned(ESP.getFreeHeap()),
                unsigned(ESP.getFreePsram()));
  if (linked)
    Serial.printf("RSSI %d dBm\n", int(WiFi.RSSI()));
  broker.describe();
}
void network() {
  uint32_t now = millis();
  if (portal.running()) {
    portal.poll(candidate);
    if (!portal.running()) {
      WiFi.mode(WIFI_STA);
      profile = 0;
      joinAt = millis();
    }
    return;
  }
  if (!configured)
    return;
  bool trial = candidate.ssid[0] != 0;
  const Network &want = trial ? candidate : cfg.wifi[profile];
  if (joining && WiFi.status() == WL_CONNECTED && WiFi.SSID() == want.ssid &&
      WiFi.localIP() != IPAddress(0, 0, 0, 0)) {
    linked = true;
    joining = false;
    Serial.printf("Wi-Fi connected RSSI=%d dBm | NTP sync\n", int(WiFi.RSSI()));
    if (trial) {
      prefer(cfg.wifi, candidate);
      candidate = Network{};
      profile = 0;
      Serial.println(save(cfg) ? "New Wi-Fi saved" : "NVS failed: new Wi-Fi temporary only");
    }
    configTime(0, 0, "pool.ntp.org", "time.google.com", "time.cloudflare.com");
    clockLog = now;
  }
  if (linked) {
    if (WiFi.status() != WL_CONNECTED) {
      Serial.println("Wi-Fi lost");
      broker.stop(false);
      linked = false;
      joinAt = millis() + 1000;
    } else if (time(nullptr) < 1700000000) {
      if (now - clockLog > 15000) {
        Serial.println("Waiting for NTP. Check DNS and UDP 123.");
        clockLog = now;
      }
    } else
      broker.poll(cfg);
    return;
  }
  if (joining && now - attempt >= Timeout) {
    WiFi.disconnect();
    joining = false;
    if (trial) {
      Serial.println("Wi-Fi trial failed. Restoring saved profiles.");
      candidate = Network{};
      profile = 0;
    } else {
      profile = (profile + 1) % Profiles;
      if (!cfg.wifi[profile].ssid[0])
        profile = 0;
      Serial.println("Wi-Fi timeout. Retry or press w to change network.");
    }
    joinAt = now + 1500;
  }
  if (!joining && due(now, joinAt)) {
    Serial.printf("Wi-Fi joining profile %d (0 = trial)\n", trial ? 0 : int(profile) + 1);
    WiFi.begin(want.ssid, want.pass);
    joining = true;
    attempt = now;
  }
}
struct Request {
  char key;
  TaskHandle_t caller;
};
void run(void *) {
  configured = load();
  if (SetupButton >= 0) pinMode(SetupButton, INPUT_PULLUP);
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(false);
  WiFi.setMinSecurity(WIFI_AUTH_WPA2_PSK);
  portal.init();
  joinAt = millis();
  if (!configured)
    Serial.println("USB setup required: Setup-Device.cmd");
  for (;;) {
    Request req;
    if (xQueueReceive(commands, &req, pdMS_TO_TICKS(15)) == pdTRUE) {
      if (req.key == '@') {
        usb();
        xTaskNotifyGive(req.caller);
      }
      if (req.key == 'w')
        startPortal();
      if (req.key == 'n')
        info();
    }
    if (SetupButton >= 0) button();
    network();
  }
}
} // namespace
void begin() {
  commands = xQueueCreate(4, sizeof(Request));
  if (!commands ||
      xTaskCreatePinnedToCore(run, "iot-net", 12288, nullptr, 1, nullptr, 0) != pdPASS) {
    Serial.println("Network task failed. Reset device.");
    if (commands)
      vQueueDelete(commands);
    commands = nullptr;
  }
}
bool command(char key) {
  if (key != '@' && key != 'w' && key != 'n')
    return false;
  Request r{key, xTaskGetCurrentTaskHandle()};
  if (!commands || !xQueueSend(commands, &r, 0))
    Serial.println("Network busy");
  else if (key == '@')
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
  return true;
}
} // namespace connection
