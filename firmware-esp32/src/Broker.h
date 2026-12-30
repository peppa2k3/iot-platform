#pragma once
#include "../../firmware-common/DeviceConfig.h"
#include "Worker.h"
#include <WiFi.h>
#include <mqtt_client.h>

namespace connection {
class Broker {
  enum State { Down, Connecting, Up, Lost };
  std::atomic<State> state{Down};
  esp_mqtt_client_handle_t client = nullptr;
  struct Frame {
    char raw[wire::MaxCommand + 1];
    int n;
  };
  QueueHandle_t inbox = nullptr;
  wire::Packets packets{};
  wire::Ledger ledger{};
  int subId = -1;
  uint32_t retryAt = 0, started = 0, lastBeat = 0, backoff = 2000;
  bool first = true, changed = false;

  void lost() {
    worker::connected = false;
    state = Lost;
  }
  static void event(void *arg, esp_event_base_t, int32_t type, void *data) {
    auto &b = *static_cast<Broker *>(arg);
    auto &e = *static_cast<esp_mqtt_event_t *>(data);
    switch (type) {
    case MQTT_EVENT_CONNECTED:
      b.subId = esp_mqtt_client_subscribe(e.client, b.packets.cmd, 1);
      if (b.subId < 0)
        b.lost();
      break;
    case MQTT_EVENT_SUBSCRIBED:
      if (e.msg_id == b.subId && b.state == Connecting) {
        if (e.data && e.data_len == 1 && uint8_t(e.data[0]) != 1) {
          b.lost();
          break;
        }
        b.state = Up;
      }
      break;
    case MQTT_EVENT_DATA:
      // Copy only complete, live messages for this device. Do no I/O here.
      if (b.state == Up && !e.retain && e.qos == 1 && e.topic && e.data &&
          e.topic_len == int(strlen(b.packets.cmd)) &&
          !memcmp(e.topic, b.packets.cmd, e.topic_len) &&
          e.current_data_offset == 0 && e.data_len == e.total_data_len &&
          e.data_len > 0 && e.data_len <= wire::MaxCommand) {
        Frame f{};
        f.n = e.data_len;
        memcpy(f.raw, e.data, f.n);
        if (!xQueueSend(b.inbox, &f, 0))
          b.lost();
      }
      break;
    case MQTT_EVENT_ERROR:
      if (e.error_handle) {
        auto err = e.error_handle;
        Serial.printf("MQTT error=%d refusal=%d TLS=%d certFlags=0x%x\n",
                      int(err->error_type), int(err->connect_return_code),
                      int(err->esp_tls_last_esp_err),
                      unsigned(err->esp_tls_cert_verify_flags));
      }
      b.lost();
      break;
    case MQTT_EVENT_DISCONNECTED:
      b.lost();
      break;
    }
  }
  void retry() {
    stop(false);
    retryAt = millis() + backoff + esp_random() % 500;
    if (backoff < 30000)
      backoff = backoff > 15000 ? 30000 : backoff * 2;
  }
  void start(const device::Config &cfg) {
    if (!inbox)
      inbox = xQueueCreate(4, sizeof(Frame));
    if (!inbox) {
      retry();
      return;
    }
    xQueueReset(inbox);
    ledger = wire::Ledger{};
    char uuid[37];
    uint8_t randomBytes[16];
    esp_fill_random(randomBytes, sizeof randomBytes);
    protocol::session(uuid, randomBytes);
    packets.init(cfg.id, uuid);
    esp_mqtt_client_config_t opts{};
    opts.host = device::Host;
    opts.port = device::Port;
    opts.transport = MQTT_TRANSPORT_OVER_SSL;
    opts.cert_pem = cfg.ca;
    opts.client_id = opts.username = cfg.id;
    opts.password = cfg.password;
    opts.keepalive = 30;
    opts.network_timeout_ms = 10000;
    opts.disable_auto_reconnect = true;
    opts.disable_clean_session = false;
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
    if (!client ||
        esp_mqtt_client_register_event(client, MQTT_EVENT_ANY, event, this) !=
            ESP_OK ||
        esp_mqtt_client_start(client) != ESP_OK) {
      Serial.println("MQTT start failed");
      retry();
    }
  }
  bool sendAck(const worker::Job &j, const char *phase = nullptr) {
    char buf[320];
    packets.response(buf, j.cmd, j.result, phase);
    return state == Up && esp_mqtt_client_enqueue(client, packets.ack, buf, 0,
                                                  1, 0, true) >= 0;
  }
  bool dispatch() {
    using namespace worker;
    Job j{};
    if (xQueueReceive(done, &j, 0)) {
      changed = true;
      if (j.epoch == generation && !sendAck(j))
        return false;
    }
    Frame frame;
    if (!xQueueReceive(inbox, &frame, 0))
      return true;
    j = Job{};
    if (!wire::parse(frame.raw, frame.n, packets.boot, j.cmd)) {
      Serial.println("MQTT rejected command schema/session");
      return true;
    }
    j.epoch = generation;
    j.result.error = ledger.claim(j.cmd, now());
    if (j.result.error) {
      // Never turn a repeated PUBLISH into a failure of the original command.
      if (!strcmp(j.result.error, "duplicate"))
        return true;
      return sendAck(j);
    }
    if (occupied.exchange(true)) {
      j.result.error = "busy";
      return sendAck(j);
    }
    if (!sendAck(j, "accepted")) {
      occupied = false;
      return false;
    }
    if (!xQueueSend(jobs, &j, 0)) {
      occupied = false;
      j.result.error = "busy";
      return sendAck(j);
    }
    changed = true;
    return sendAck(j, "running");
  }

public:
  void stop(bool notify = true) {
    worker::connected = false;
    ++worker::generation;
    if (client) {
      if (notify && state == Up)
        esp_mqtt_client_publish(client, packets.status, packets.will, 0, 0, 0);
      esp_mqtt_client_destroy(client);
      client = nullptr;
    }
    state = Down;
    retryAt = millis();
  }
  void describe() {
    const char *label[] = {"down", "connecting", "subscribed", "lost"};
    Serial.printf("MQTT TLS %s:%u %s | %s %s v%s\n", device::Host, device::Port,
                  label[int(state.load())], target::Board, target::Profile,
                  target::Version);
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
    if (state != Up)
      return;
    if (!first && !dispatch()) {
      retry();
      return;
    }
    if (!first && now - lastBeat < (changed ? 1100u : 5000u))
      return;
    wire::Snapshot snapshot;
    if (!xQueuePeek(worker::reports, &snapshot, 0))
      return;
    snapshot.busy = worker::occupied;
    packets.update(snapshot, WiFi.RSSI());
    if (esp_mqtt_client_publish(client, packets.status, packets.online, 0, 0,
                                0) < 0 ||
        esp_mqtt_client_publish(client, packets.telemetry, packets.report, 0, 0,
                                0) < 0) {
      retry();
      return;
    }
    if (first) {
      worker::connected = true;
      if (state != Up) {
        worker::connected = false;
        return;
      }
      Serial.printf("MQTT TLS connected | %s | v3 SUBACK + heartbeat\n",
                    cfg.id);
    }
    first = changed = false;
    lastBeat = now;
    backoff = 2000;
  }
};
} // namespace connection
