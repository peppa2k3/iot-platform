#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WiFiUdp.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <Preferences.h>
#include <esp_system.h>
#include <driver/gpio.h>
#include <sys/time.h>
#include "secrets.h"
#include "command_protocol.h"
#include "hardware_config.h"

#if IOT_DHT_PIN >= 0
DHT dht(IOT_DHT_PIN, DHT22);
#endif
WiFiClientSecure net;
PubSubClient mqtt(net);
const String base = String("iot/") + DEVICE_ID;
struct Output { const char* name; int pin; bool activeLow; bool on; };
// activeLow must match the actual module. All outputs default off on reboot.
Output outputs[] = {{"led", IOT_LED_PIN, IOT_LED_ACTIVE_LOW, false},
                    {"buzzer", IOT_BUZZER_PIN, IOT_BUZZER_ACTIVE_LOW, false},
                    {"relay", IOT_RELAY_PIN, IOT_RELAY_ACTIVE_LOW, false},
                    {"fan", IOT_FAN_PIN, IOT_FAN_ACTIVE_LOW, false}};
#ifdef WOL_MAC
bool sendWol() {
  const uint8_t mac[6] = WOL_MAC;
  WiFiUDP udp;
  if (!udp.beginPacket(WiFi.broadcastIP(), 9)) return false;
  for (int i = 0; i < 6; i++) if (udp.write(0xFF) != 1) return false;
  for (int i = 0; i < 16; i++) if (udp.write(mac, 6) != 6) return false;
  return udp.endPacket() == 1;
}
#endif
void apply(Output& o, bool on) {
  if (o.pin < 0) return;
  o.on = on; digitalWrite(o.pin, on != o.activeLow);
}
void outputsOff() { for (auto& o : outputs) if (o.pin >= 0 && o.on) apply(o, false); }
void dropConnection() {
  outputsOff();
  // Close TCP first, so the broker emits the will rather than treating this
  // as a graceful disconnect. If it cannot, backend heartbeat expiry applies.
  net.stop();
  mqtt.disconnect();
}

Preferences prefs;
iot::Record records[iot::JOURNAL_CAPACITY]{};
bool journalReady = false;
char sessionId[37] = "";
uint64_t lastClock = 0;
unsigned long lastSend = 0, lastTry = 0, lastWifi = 0, backoff = 2000;
bool sendImmediately = true, protocolReady = false;
const char* sensorState = "unknown";

uint64_t clockMs() {
  struct timeval tv{};
  if (gettimeofday(&tv, nullptr) != 0 || tv.tv_sec < 0) return 0;
  return static_cast<uint64_t>(tv.tv_sec) * 1000 + tv.tv_usec / 1000;
}
void makeSessionId() {
  uint8_t b[16];
  esp_fill_random(b, sizeof b);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  snprintf(sessionId, sizeof sessionId, "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
    b[0],b[1],b[2],b[3],b[4],b[5],b[6],b[7],b[8],b[9],b[10],b[11],b[12],b[13],b[14],b[15]);
}
void slotKey(size_t idx, char (&key)[8]) { snprintf(key, sizeof key, "cmd%02u", static_cast<unsigned>(idx)); }
bool openJournal() {
  if (!prefs.begin("iot-cmd-v2", false)) return false;
  for (size_t i = 0; i < iot::JOURNAL_CAPACITY; ++i) {
    char key[8]; slotKey(i, key);
    if (!prefs.isKey(key)) continue;
    if (prefs.getBytesLength(key) != sizeof(iot::Record) ||
        prefs.getBytes(key, &records[i], sizeof(iot::Record)) != sizeof(iot::Record) ||
        !iot::validRecord(records[i])) return false;
  }
  return true;
}
bool persist(size_t i, const iot::Record& record) {
  char key[8]; slotKey(i, key);
  // Preferences commits each putBytes. Never actuate if storage fails.
  if (prefs.putBytes(key, &record, sizeof record) != sizeof record) {
    journalReady = false;
    return false;
  }
  return true;
}

void sendAck(const char* id, bool ok, const char* error = nullptr, int state = -1) {
  JsonDocument doc;
  doc["id"] = id; doc["ok"] = ok; doc["bootId"] = sessionId;
  if (error) doc["error"] = error;
  if (state >= 0) doc["state"] = state != 0;
  char buf[256];
  if (measureJson(doc) >= sizeof buf) return;
  serializeJson(doc, buf);
  // PubSubClient supports outbound QoS 0 only. The server may retry relay
  // setters in this same session and the durable record returns the ACK.
  if (!mqtt.publish((base + "/ack").c_str(), buf)) dropConnection();
  sendImmediately = true;
}

iot::Outcome applyCommand(uint8_t target, bool state) {
  if (target < 4 && outputs[target].pin >= 0) {
    apply(outputs[target], state);
    return iot::Outcome::Applied;
  }
#ifdef WOL_MAC
  if (target == 4) return sendWol() ? iot::Outcome::Applied : iot::Outcome::Unknown;
#endif
  return iot::Outcome::Unknown;
}

void onCommand(char* topic, byte* payload, unsigned int len) {
  if (!protocolReady || String(topic) != base + "/cmd" || len > 768) return;
  JsonDocument in;
  if (deserializeJson(in, payload, len)) return;
  const char* id = in["id"].as<const char*>();
  const char* boot = in["bootId"].as<const char*>();
  if (!iot::uuid(id) || !boot || strcmp(boot, sessionId) != 0) return;
  // PubSubClient's receive callback does not expose RETAIN. A random, fresh
  // session nonce known to the server only after subscribe gates queued
  // commands across connection/reboot boundaries; expiry gates stale ones.
  if (!in["protocolVersion"].is<int>() || in["protocolVersion"].as<int>() != 2 ||
      !in["state"].is<bool>()) { sendAck(id, false, "invalid_command"); return; }
  const char* target = in["target"].as<const char*>();
  if (!target) { sendAck(id, false, "unsupported"); return; }
  int index = -1;
  for (size_t i = 0; i < sizeof(outputs) / sizeof(outputs[0]); ++i)
    if (outputs[i].pin >= 0 && strcmp(target, outputs[i].name) == 0) index = static_cast<int>(i);
#ifdef WOL_MAC
  if (strcmp(target, "wake") == 0 && in["state"].as<bool>()) index = 4;
#endif
  if (index < 0) { sendAck(id, false, "unsupported"); return; }
  uint64_t issued, expires;
  if (!iot::parseIso(in["issuedAt"].as<const char*>(), issued) ||
      !iot::parseIso(in["expiresAt"].as<const char*>(), expires)) {
    sendAck(id, false, "invalid_expiry"); return;
  }
  uint64_t now = clockMs();
  if (lastClock > now && lastClock - now > 1000) { sendAck(id, false, "clock_rollback"); return; }
  if (now > lastClock) lastClock = now;
  iot::Record record{};
  record.magic = iot::RECORD_MAGIC; memcpy(record.id, id, sizeof record.id);
  memcpy(record.session, sessionId, sizeof record.session);
  record.issued = issued; record.expires = expires; record.target = static_cast<uint8_t>(index);
  record.state = in["state"].as<bool>() ? 1 : 0; record.outcome = iot::Outcome::Pending;
  const auto result = iot::dispatch(records, iot::JOURNAL_CAPACITY, journalReady, record,
                                    now, persist, applyCommand, clockMs);
  sendAck(id, result.ok, result.error, result.state);
  if (!journalReady) dropConnection();
}

void publishHealth() {
#if IOT_DHT_PIN >= 0
  const float t = dht.readTemperature(), h = dht.readHumidity();
  const bool healthy = isfinite(t) && isfinite(h) && t >= -40 && t <= 80 && h >= 0 && h <= 100;
  sensorState = healthy ? "ok" : "error";
#else
  sensorState = "unknown";
#endif
  JsonDocument status;
  status["online"] = true; status["protocolVersion"] = 2; status["bootId"] = sessionId;
  status["sensorState"] = sensorState;
  char sbuf[192]; serializeJson(status, sbuf);
  if (!mqtt.publish((base + "/status").c_str(), sbuf, true)) { dropConnection(); return; }

  JsonDocument doc;
  doc["protocolVersion"] = 2; doc["bootId"] = sessionId; doc["sensorState"] = sensorState;
#if IOT_DHT_PIN >= 0
  if (healthy) { doc["temperature"] = t; doc["humidity"] = h; }
#endif
  const int32_t rssi = WiFi.RSSI();
  if (rssi >= -150 && rssi <= 0) doc["rssi"] = rssi;
  // Always report commanded output state even when DHT22 fails; current
  // physical relay/toggle position cannot be independently sensed here.
  if (journalReady) for (auto& o : outputs) if (o.pin >= 0) doc[o.name] = o.on;
#ifdef WOL_MAC
  if (journalReady) doc["wake"] = true;  // capability only; never interpreted as current PC power
#endif
  char buf[512];
  if (measureJson(doc) < sizeof buf) {
    serializeJson(doc, buf);
    if (!mqtt.publish((base + "/telemetry").c_str(), buf)) dropConnection();
  }
}

void setup() {
  for (auto& o : outputs) {
    if (o.pin < 0) continue;
    // Set the OFF latch before enabling the output driver. Physical fail-safe
    // still requires external circuitry during reset/brownout.
    gpio_set_level(static_cast<gpio_num_t>(o.pin), o.activeLow);
    pinMode(o.pin, OUTPUT); apply(o, false);
  }
  Serial.begin(115200);
  journalReady = openJournal();
  if (!journalReady) Serial.println("Journal unavailable: commands disabled");
#if IOT_DHT_PIN >= 0
  dht.begin();
#endif
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  net.setCACert(CA_CERT);
  net.setHandshakeTimeout(10);
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setSocketTimeout(10);
  mqtt.setKeepAlive(30);
  protocolReady = String(DEVICE_ID) != "backend" && mqtt.setBufferSize(1024);
  mqtt.setCallback(onCommand);
}
void loop() {
  unsigned long now = millis();
  if (WiFi.status() != WL_CONNECTED) {
    if (mqtt.connected()) dropConnection();
    else outputsOff();
    if (now - lastWifi > 15000) { lastWifi = now; WiFi.reconnect(); }
    return;
  }
  const uint64_t wallNow = clockMs();
  if (!protocolReady || wallNow < iot::MIN_CLOCK_MS || (lastClock > wallNow && lastClock - wallNow > 1000)) {
    if (mqtt.connected()) dropConnection(); else outputsOff();
    return;
  }
  if (!mqtt.connected()) {
    outputsOff();
    if (now - lastTry < backoff) return;
    lastTry = now;
    makeSessionId();
    JsonDocument will;
    will["online"] = false; will["protocolVersion"] = 2; will["bootId"] = sessionId;
    char lwt[160]; serializeJson(will, lwt);
    const String st = base + "/status";
    if (mqtt.connect(DEVICE_ID, DEVICE_ID, DEVICE_PASS, st.c_str(), 1, true, lwt)) {
      if (!mqtt.subscribe((base + "/cmd").c_str(), 1)) { mqtt.disconnect(); return; }
      sendImmediately = true;
      lastSend = now - 5000UL;  // fresh session publishes immediately
      backoff = 2000;
    } else {
      Serial.printf("MQTT lỗi %d\n", mqtt.state());
      backoff = min(backoff * 2, 30000UL);
      return;
    }
  }
  if (!mqtt.loop()) { dropConnection(); return; }
  // DHT22 takes at least 2 seconds between measurements; cap command-
  // triggered reports too (duplicates must not create a telemetry storm).
  if ((sendImmediately && now - lastSend >= 2000) || now - lastSend >= 5000) {
    sendImmediately = false;
    lastSend = now;
    publishHealth();
  }
}
