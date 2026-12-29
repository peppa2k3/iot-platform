#pragma once
#ifdef S3_ONLINE
#include <Arduino.h>
#include <DNSServer.h>
#include <WebServer.h>
#include "DeviceConfig.h"

namespace connection {
// Routes only exist while the station is disconnected. No credential read API.
class Portal {
  WebServer web{80};
  DNSServer dns;
  String nonce;
  uint32_t deadline = 0;
  bool active = false, submitted = false;
  device::Network next{};

  void home() {
    if (web.hostHeader() != "192.168.4.1") {
      web.sendHeader("Location", "http://192.168.4.1/");
      web.send(302, "text/plain", "Open 192.168.4.1");
      return;
    }
    web.sendHeader("Cache-Control", "no-store");
    web.sendHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; "
                                              "frame-ancestors 'none'; form-action 'self'");
    String page = R"html(<!doctype html><html lang="vi"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Wi-Fi · Danisa Audio</title>
<style>
body{background:#eff5fa;color:#163349;font:16px/1.5 system-ui;margin:0;padding:22px}
main{background:white;border-radius:20px;margin:6vh auto;padding:26px;max-width:410px}
small{color:#02695e;font-weight:bold;letter-spacing:2px}
h1{font-size:26px;margin:8px 0} label{display:block;font-weight:600;margin:18px 0}
input,button{display:block;box-sizing:border-box;width:100%;padding:13px;border-radius:10px;border:1px solid #a2b6c2;font:inherit;margin-top:5px}
button{background:#04695e;border:none;color:white;font-weight:bold}p{color:#4b6576}
</style><main><small>DANISA AUDIO / S3</small>
<h1>Đổi mạng Wi-Fi</h1><p>Chọn mạng 2,4 GHz có mật khẩu. Thông tin MQTT vẫn được giữ nguyên.</p>
<form method="post" action="/wifi" autocomplete="off">
<label>Tên Wi-Fi<input name="ssid" maxlength="32" required autocapitalize="none"></label>
<label>Mật khẩu<input type="password" minlength="8" maxlength="63" name="pass" required autocomplete="new-password"></label>
<input type="hidden" name="token" value=")html";
    page += nonce;
    page += R"html("><button>Thử kết nối</button></form>
<p>Trang sẽ ngắt kết nối khi ESP thử mạng mới. Nếu thất bại, ESP quay lại mạng đã lưu.</p></main></html>)html";
    web.send(200, "text/html; charset=utf-8", page);
  }
  void save() {
    if (WiFi.getMode() != WIFI_AP || web.client().localIP() != WiFi.softAPIP() ||
        web.hostHeader() != "192.168.4.1" || web.arg("token") != nonce || nonce.isEmpty()) {
      web.send(403, "text/plain", "Reopen setup");
      return;
    }
    String ssid = web.arg("ssid"), pass = web.arg("pass");
    if (ssid.length() > 32 || ssid.isEmpty() || pass.length() < 8 || pass.length() > 63 ||
        strlen(ssid.c_str()) != ssid.length() || strlen(pass.c_str()) != pass.length()) {
      web.send(400, "text/plain", "SSID 1-32 bytes, password 8-63 bytes");
      return;
    }
    ssid.toCharArray(next.ssid, sizeof next.ssid);
    pass.toCharArray(next.pass, sizeof next.pass);
    web.sendHeader("Cache-Control", "no-store");
    web.send(200, "text/plain; charset=utf-8",
             "Đang thử mạng mới. Xem kết quả bằng phím n trên Serial Monitor.");
    submitted = true;
  }

public:
  void init() {
    web.on("/", HTTP_GET, [this]() { home(); });
    web.on("/wifi", HTTP_POST, [this]() { save(); });
    web.onNotFound([this]() { home(); });
  }
  bool running() const { return active; }
  bool open(const device::Config &cfg) {
    String name = "Danisa-" + String(cfg.id);
    if (name.length() > 32)
      name = "Danisa-" + String(cfg.id).substring(strlen(cfg.id) - 25);
    if (WiFi.getMode() != WIFI_AP || !WiFi.softAP(name.c_str(), cfg.apKey, 1, 0, 1))
      return false;
    char buf[33];
    snprintf(buf, sizeof buf, "%08x%08x%08x%08x", esp_random(), esp_random(), esp_random(),
             esp_random());
    nonce = buf;
    dns.start(53, "*", WiFi.softAPIP());
    web.begin();
    active = true;
    submitted = false;
    deadline = millis() + 300000;
    Serial.printf("SETUP Wi-Fi %s  http://192.168.4.1/  (5 min, use key from USB setup)\n",
                  name.c_str());
    return true;
  }
  void close() {
    if (!active)
      return;
    web.stop();
    dns.stop();
    WiFi.softAPdisconnect(true);
    nonce = "";
    next = device::Network{};
    active = false;
  }
  void poll(device::Network &candidate) {
    dns.processNextRequest();
    web.handleClient();
    if (submitted) {
      candidate = next;
      delay(250);
      close();
    } else if (device::due(millis(), deadline))
      close();
  }
};
} // namespace connection
#endif
