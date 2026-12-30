#pragma once
#include <cassert>
#include <vector>
enum { HTTP_TRANSPORT_OVER_SSL, HTTP_METHOD_PUT, HTTP_METHOD_GET };
struct esp_http_client_config_t {
  const char *host, *path, *cert_pem;
  int port, transport_type, timeout_ms, method, buffer_size;
  bool disable_auto_redirect;
};
using esp_http_client_handle_t = esp_http_client_config_t *;
static std::vector<uint8_t> response, uploaded;
static int offset, requests;
static bool truncated;
inline esp_http_client_handle_t
esp_http_client_init(esp_http_client_config_t *cfg) {
  assert(cfg->port == 443 && cfg->transport_type == HTTP_TRANSPORT_OVER_SSL &&
         cfg->cert_pem);
  assert(cfg->disable_auto_redirect &&
         !strcmp(cfg->host, "iot.techreview.io.vn"));
  assert(!strcmp(cfg->path, "/api/media/transfer"));
  return cfg;
}
inline void esp_http_client_cleanup(esp_http_client_handle_t) {}
inline int esp_http_client_set_header(esp_http_client_handle_t, const char *key,
                                      const char *value) {
  if (!strcmp(key, "Authorization"))
    assert(strlen(value) == 43 && !strncmp(value, "Bearer ", 7));
  return ESP_OK;
}
inline int esp_http_client_open(esp_http_client_handle_t h, int n) {
  requests++;
  offset = 0;
  uploaded.clear();
  assert((h->method == HTTP_METHOD_PUT) == (n > 0));
  return ESP_OK;
}
inline int esp_http_client_fetch_headers(esp_http_client_handle_t) {
  return response.size();
}
inline int esp_http_client_get_status_code(esp_http_client_handle_t h) {
  return h->method == HTTP_METHOD_PUT ? 201 : 200;
}
inline bool esp_http_client_is_chunked_response(esp_http_client_handle_t) {
  return false;
}
inline int esp_http_client_write(esp_http_client_handle_t, char *p, int n) {
  if (n > 777)
    n = 777;
  uploaded.insert(uploaded.end(), p, p + n);
  return n;
}
inline int esp_http_client_read(esp_http_client_handle_t, char *p, int n) {
  if (truncated && offset)
    return 0;
  if (n > 123)
    n = 123;
  assert(offset + n <= int(response.size()));
  memcpy(p, response.data() + offset, n);
  offset += n;
  return n;
}
