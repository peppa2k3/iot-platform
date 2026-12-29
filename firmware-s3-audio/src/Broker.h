#pragma once
#ifdef S3_ONLINE
#include <Arduino.h>
#include <WiFi.h>
#include <atomic>
#include <mqtt_client.h>
#include "DeviceConfig.h"
#include "Protocol.h"

namespace connection {
class Broker {
  enum State { Down, Connecting, Up, Lost };
  std::atomic<State> state{Down};
  esp_mqtt_client_handle_t client = nullptr;
  protocol::Packets packets{};
  char sessionId[37] = {};
  uint32_t retryAt = 0, started = 0, lastBeat = 0, backoff = 2000;
  bool first = true;

  static void event(void *arg, esp_event_base_t, int32_t type, void *data) {
    auto *self = static_cast<Broker *>(arg);
    auto *e = static_cast<esp_mqtt_event_t *>(data);
    if (type == MQTT_EVENT_CONNECTED)
      self->state = Up;
    if (type == MQTT_EVENT_DISCONNECTED)
      self->state = Lost;
    if (type == MQTT_EVENT_ERROR && e->error_handle) {
      auto *err = e->error_handle;
      if (err->error_type == MQTT_ERROR_TYPE_CONNECTION_REFUSED)
        Serial.printf("MQTT refused code=%d (4/5: check device ID, password and enrollment)\n",
                      err->connect_return_code);
      else
        Serial.printf(
            "MQTT transport error=%d certFlags=0x%x. Check time, CA, DNS and port 8883.\n",
            int(err->esp_tls_last_esp_err), unsigned(err->esp_tls_cert_verify_flags));
      self->state = Lost;
    }
  }
  void retry() {
    stop(false);
    retryAt = millis() + backoff + esp_random() % 500;
    if (backoff < 30000)
      backoff = backoff > 15000 ? 30000 : backoff * 2;
  }
  void start(const device::Config &cfg) {
    uint8_t randomBytes[16];
    esp_fill_random(randomBytes, sizeof randomBytes);
    protocol::session(sessionId, randomBytes);
    packets.init(cfg.id, sessionId);
    esp_mqtt_client_config_t opts{};
    opts.host = device::Host;
    opts.port = device::Port;
    opts.transport = MQTT_TRANSPORT_OVER_SSL;
    opts.cert_pem = cfg.ca;
    opts.client_id = opts.username = cfg.id;
    opts.password = cfg.password;
    opts.keepalive = 30;
    opts.network_timeout_ms = 10000;
    opts.disable_auto_reconnect = true; // A new connection requires a fresh v2 bootId and LWT.
    opts.lwt_topic = packets.status;
    opts.lwt_msg = packets.will;
    opts.lwt_qos = 1;
    opts.lwt_retain = 0;
    opts.protocol_ver = MQTT_PROTOCOL_V_3_1_1;
    opts.task_stack = 8192;
    state = Connecting;
    started = millis();
    first = true;
    client = esp_mqtt_client_init(&opts);
    if (!client || esp_mqtt_client_register_event(client, MQTT_EVENT_ANY, event, this) != ESP_OK ||
        esp_mqtt_client_start(client) != ESP_OK) {
      Serial.println("MQTT start failed");
      retry();
    }
  }
  bool publish(const char *topic, const char *data) {
    // v1.4 ignores replayed retained packets. Repeat a live pair every 5 s.
    return esp_mqtt_client_publish(client, topic, data, 0, 0, 0) >= 0;
  }

public:
  void stop(bool notify = true) {
    if (client) {
      if (notify && state == Up)
        publish(packets.status, packets.will);
      esp_mqtt_client_destroy(client);
      client = nullptr;
    }
    state = Down;
    retryAt = millis();
  }
  void describe() {
    const char *label[] = {"down", "connecting", "connected", "lost"};
    Serial.printf("MQTT TLS %s:%u %s", device::Host, device::Port, label[int(state.load())]);
    if (state == Up && !first)
      Serial.printf(" | last local publish %lus ago", (millis() - lastBeat) / 1000UL);
    Serial.println();
  }
  void poll(const device::Config &cfg) {
    uint32_t now = millis();
    if (!client) {
      if (device::due(now, retryAt))
        start(cfg);
      return;
    }
    if (state == Lost || (state == Connecting && now - started > 25000)) {
      retry();
      return;
    }
    if (state != Up || (!first && now - lastBeat < 5000))
      return;
    packets.update(sessionId, WiFi.RSSI());
    if (!publish(packets.status, packets.online) || !publish(packets.telemetry, packets.report)) {
      Serial.println("Heartbeat failed");
      retry();
      return;
    }
    if (first)
      Serial.printf("MQTT TLS connected | %s | v2 heartbeat sent, check Web Admin\n", cfg.id);
    first = false;
    lastBeat = now;
    backoff = 2000;
  }
};
} // namespace connection
#endif
