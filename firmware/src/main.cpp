#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WiFiUdp.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <time.h>
#include "secrets.h"

DHT dht(4, DHT22);  // DATA -> GPIO4
WiFiClientSecure net;
PubSubClient mqtt(net);
const String base = String("iot/") + DEVICE_ID;
struct Output { const char* name; int pin; bool activeLow; bool on; };
// đổi activeLow theo module relay của bạn
Output outputs[] = {{"led", 2, false, false}, {"buzzer", 25, false, false},
                    {"relay", 26, true, false}, {"fan", 27, false, false}};
#ifdef WOL_MAC
void sendWol() {
  const uint8_t mac[6] = WOL_MAC;
  WiFiUDP udp;
  for (int n = 0; n < 3; n++) {
    udp.beginPacket(WiFi.broadcastIP(), 9);
    for (int i = 0; i < 6; i++) udp.write(0xFF);
    for (int i = 0; i < 16; i++) udp.write(mac, 6);
    udp.endPacket();
    delay(50);
  }
}
#endif
void apply(Output& o, bool on) { o.on = on; digitalWrite(o.pin, on != o.activeLow); }
String seen[8];  // chống thực thi lặp khi server gửi lại
int seenAt = 0;
unsigned long lastSend = 0, lastTry = 0, lastWifi = 0, backoff = 2000;

void onCommand(char*, byte* payload, unsigned int len) {
  JsonDocument in;
  if (deserializeJson(in, payload, len)) return;
  String id = in["id"] | "", target = in["target"] | "";
  if (id.length() != 36) return;
  Output* out_ = nullptr;
  for (auto& o : outputs) if (target == o.name) out_ = &o;
  bool wake = false;
#ifdef WOL_MAC
  wake = target == "wake";
#endif
  bool valid = wake || (out_ && in["state"].is<bool>());
  bool dup = false;
  for (auto& s : seen) if (s == id) dup = true;
  if (valid && !dup) {
    if (!wake) apply(*out_, in["state"].as<bool>());
#ifdef WOL_MAC
    else sendWol();
#endif
    seen[seenAt] = id; seenAt = (seenAt + 1) % 8;
  }
  JsonDocument out;
  out["id"] = id; out["ok"] = valid;
  if (valid && !wake) out["state"] = out_->on;
  else if (!valid) out["error"] = "unsupported";
  char buf[160];
  serializeJson(out, buf);
  mqtt.publish((base + "/ack").c_str(), buf);
  lastSend = 0;
}

void setup() {
  for (auto& o : outputs) { apply(o, false); pinMode(o.pin, OUTPUT); apply(o, false); }
  Serial.begin(115200);
  dht.begin();
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  configTime(0, 0, "pool.ntp.org", "time.google.com");  // TLS cần giờ đúng
  net.setCACert(CA_CERT);
  net.setHandshakeTimeout(10);
  mqtt.setServer(MQTT_HOST, 8883);
  mqtt.setSocketTimeout(10);
  mqtt.setKeepAlive(30);
  mqtt.setCallback(onCommand);
}

void loop() {
  unsigned long now = millis();
  if (WiFi.status() != WL_CONNECTED) {
    if (now - lastWifi > 15000) { lastWifi = now; WiFi.reconnect(); }
    return;
  }
  if (time(nullptr) < 1700000000) return;
  if (!mqtt.connected()) {
    if (now - lastTry < backoff) return;
    lastTry = now;
    String st = base + "/status";
    if (mqtt.connect(DEVICE_ID, DEVICE_ID, DEVICE_PASS, st.c_str(), 1, true, "{\"online\":false}")) {
      mqtt.publish(st.c_str(), "{\"online\":true}", true);
      mqtt.subscribe((base + "/cmd").c_str(), 1);
      backoff = 2000;
    } else {
      Serial.printf("MQTT lỗi %d\n", mqtt.state());
      backoff = min(backoff * 2, 30000UL);
      return;
    }
  }
  mqtt.loop();
  if (now - lastSend >= 5000) {
    lastSend = now;
    float t = dht.readTemperature(), h = dht.readHumidity();
    if (isnan(t) || isnan(h)) { Serial.println("Lỗi đọc DHT22"); return; }
    JsonDocument doc;
    doc["temperature"] = t; doc["humidity"] = h; doc["rssi"] = WiFi.RSSI();
    for (auto& o : outputs) doc[o.name] = o.on;
#ifdef WOL_MAC
    doc["wake"] = false;
#endif
    char buf[240];
    serializeJson(doc, buf);
    mqtt.publish((base + "/telemetry").c_str(), buf);
  }
}
