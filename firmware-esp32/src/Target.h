#pragma once
#ifdef ARDUINO
#include <sdkconfig.h>
#endif
#if (defined(APP_AUDIO) + defined(APP_ENVIRONMENT) + defined(APP_RELAY) +      \
     defined(APP_CAMERA)) != 1
#error Select one application
#endif
namespace target {
#ifdef APP_AUDIO
constexpr char Version[] = "0.5.0";
#else
constexpr char Version[] = "0.4.0";
#endif

#if defined(APP_CAMERA) && defined(CONFIG_IDF_TARGET_ESP32)
constexpr char Board[] = "esp32-cam";
#elif defined(CONFIG_IDF_TARGET_ESP32)
constexpr char Board[] = "esp32";
constexpr int SensorPin = 27, RelayPin = 26;
#elif defined(CONFIG_IDF_TARGET_ESP32C3)
constexpr char Board[] = "esp32-c3";
constexpr int SensorPin = 4, RelayPin = 5;
#elif defined(CONFIG_IDF_TARGET_ESP32S2)
constexpr char Board[] = "esp32-s2";
constexpr int SensorPin = 4, RelayPin = 5;
#elif defined(CONFIG_IDF_TARGET_ESP32S3)
#ifdef N16R8
constexpr char Board[] = "esp32-s3-n16r8";
#else
constexpr char Board[] = "esp32-s3";
#endif
// Keep the S3 audio bus (4..7) untouched in other images.
constexpr int SensorPin = 15, RelayPin = 16;
#else
#error Unsupported board
#endif

enum Action {
  None,
  SetRelay,
  Tone,
  Measure,
  Loopback,
  Volume,
  Quality,
  Play,
  Capture,
  ReceiveFile,
  SendFile
};
inline bool mediaOp(Action a) {
  return a == Play || a == Capture || a == ReceiveFile || a == SendFile;
}
struct Operation {
  Action kind;
  const char *name;
  const char *field;
  int low, high;
};
#if defined(APP_AUDIO)
#if !defined(CONFIG_IDF_TARGET_ESP32S3) || !defined(N16R8)
#error Audio requires ESP32-S3 N16R8
#endif
constexpr char Profile[] = "audio.v1", Required[] = "audio.health",
               Storage[] = "s3audio";
constexpr Operation Actions[] = {
    {Play, "audio.play", "ticket", 0, 0},
    {Capture, "audio.capture", "ticket", 0, 0},
    {ReceiveFile, "file.receive", "ticket", 0, 0},
    {SendFile, "file.send", "ticket", 0, 0},
    {Tone, "audio.testTone", nullptr, 0, 0},
    {Measure, "audio.measure", "durationMs", 500, 8000},
    {Loopback, "audio.loopback", "durationMs", 500, 3000},
    {Volume, "audio.volume", "volume", 0, 100}};
#elif defined(APP_CAMERA)
#ifndef CONFIG_IDF_TARGET_ESP32
#error Only AI Thinker ESP32-CAM is supported
#endif
constexpr char Profile[] = "camera.v1", Required[] = "camera.health",
               Storage[] = "v3camera";
constexpr Operation Actions[] = {
    {Quality, "camera.configure", "quality", 10, 63}};
#elif defined(APP_RELAY)
constexpr char Profile[] = "relay.v1", Required[] = "", Storage[] = "v3relay";
constexpr Operation Actions[] = {{SetRelay, "relay.set", "state", 0, 1}};
#else
constexpr char Profile[] = "environment.v1", Required[] = "environment.read",
               Storage[] = "v3env";
constexpr Operation Actions[] = {{None, nullptr, nullptr, 0, 0}};
#endif
} // namespace target
namespace connection {
constexpr auto ConfigNamespace = target::Storage;
#if defined(APP_CAMERA)
constexpr int SetupButton = -1; // GPIO0 drives camera XCLK.
#elif defined(CONFIG_IDF_TARGET_ESP32C3)
constexpr int SetupButton = 9;
#else
constexpr int SetupButton = 0;
#endif
} // namespace connection
