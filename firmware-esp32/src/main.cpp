#include "Worker.h"
#ifdef APP_AUDIO
#include "Media.h"
SET_LOOP_TASK_STACK_SIZE(16384)
#elif defined(APP_ENVIRONMENT)
#include <DHT.h>
#elif defined(APP_CAMERA)
#include "Camera.h"
#endif
namespace connection {
void begin();
bool command(char key);
} // namespace connection
namespace worker {
QueueHandle_t jobs = nullptr, done = nullptr, reports = nullptr;
std::atomic<uint32_t> generation{1};
std::atomic<bool> connected{false}, occupied{false};
Snapshot snapshot;
uint32_t lastSample = 0;
#ifdef APP_ENVIRONMENT
DHT sensor(SensorPin, DHT22);
#elif defined(APP_CAMERA)
bool cameraInitialized = false;
#elif defined(APP_RELAY)
uint32_t ownerEpoch = 0;
void drive(bool on) {
  digitalWrite(RelayPin, on ? HIGH : LOW);
  snapshot.on = digitalRead(RelayPin) == HIGH;
}
#endif
void publishSnapshot() { xQueueOverwrite(reports, &snapshot); }
void initialize() {
#ifdef APP_AUDIO
  audio::volume = snapshot.volume;
  snapshot.ready = audio::startAudio() && audio::clip;
  if (snapshot.ready)
    audio::clearSamples();
#elif defined(APP_ENVIRONMENT)
  sensor.begin();
#elif defined(APP_CAMERA)
  cameraInitialized = camera::begin(snapshot.quality);
  snapshot.ready = cameraInitialized && camera::probe(snapshot);
#elif defined(APP_RELAY)
  drive(false);
  snapshot.ready = true;
#endif
  publishSnapshot();
}
void tick() {
#ifdef APP_AUDIO
  if (media::expireFile(snapshot))
    publishSnapshot();
#elif defined(APP_ENVIRONMENT)
  if (millis() - lastSample < 2500)
    return;
  lastSample = millis();
  float t = sensor.readTemperature(), h = sensor.readHumidity();
  snapshot.sampled = true;
  snapshot.ready = t >= -40 && t <= 125 && h >= 0 && h <= 100;
  if (snapshot.ready) {
    snapshot.temperature = t;
    snapshot.humidity = h;
  }
  publishSnapshot();
#elif defined(APP_RELAY)
  if (snapshot.on && (!connected || generation != ownerEpoch)) {
    drive(false);
    publishSnapshot();
  }
#elif defined(APP_CAMERA)
  if (millis() - lastSample >= 10000) {
    lastSample = millis();
    if (cameraInitialized)
      snapshot.ready = camera::probe(snapshot);
    publishSnapshot();
  }
#endif
}
void execute(Job &j) {
  if (!live(j))
    j.result.error = "interrupted";
#ifdef APP_AUDIO
  else if (mediaOp(j.cmd.op->kind))
    media::run(j, snapshot);
#endif
  else if (!snapshot.ready)
    j.result.error = "not_ready";
  else {
#ifdef APP_AUDIO
    audio::run(j, snapshot);
#elif defined(APP_CAMERA)
    camera::configure(j, snapshot);
#elif defined(APP_RELAY)
    ownerEpoch = j.epoch;
    drive(j.cmd.value != 0);
    if (snapshot.on != bool(j.cmd.value))
      j.result.error = "gpio_mismatch";
#endif
  }
  publishSnapshot();
  Serial.printf("%s %s\n", j.cmd.op->name,
                j.result.error ? j.result.error : "done");
  if (j.epoch)
    xQueueSend(done, &j, portMAX_DELAY);
  occupied = false;
}
void serialKey(char key) {
#ifdef APP_RELAY
  if (key == '@' || key == 'w') {
    drive(false);
    publishSnapshot();
  }
#endif
  if (connection::command(key))
    return;
  if (key == 'h' || key == '?') {
    Serial.println("n=network w=Wi-Fi h=help s=status");
#ifdef APP_AUDIO
    Serial.println("m=mic 8s t=tones d=5 acoustic checks r=loopback 3s +/- "
                   "volume a/0/1 mic slot");
#endif
  }
  if (key == 's') {
    Serial.printf("%s %s ready=%d busy=%d\n", Board, Profile, snapshot.ready,
                  int(occupied.load()));
    wire::Packets p{};
    // Local diagnostic only, no MQTT identity.
    p.update(snapshot, -151);
    const char *fields = strstr(p.report, "\"profile\"");
    if (fields)
      Serial.printf("{%s\n", fields);
  }
#ifdef APP_AUDIO
  if (key == 'd') {
    if (!snapshot.ready || !snapshot.volume) {
      Serial.println("Check I2S and volume");
      return;
    }
    if (occupied.exchange(true)) {
      Serial.println("Audio busy");
      return;
    }
    audio::pollEvents();
    audio::health = audio::Health{};
    if (!audio::speaker(5))
      snapshot.ready = false;
    if (i2s_zero_dma_buffer(audio::Port) != ESP_OK)
      snapshot.ready = false;
    audio::clearSamples();
    publishSnapshot();
    occupied = false;
    return;
  }
  if (key == 'a' || key == '0' || key == '1') {
    audio::selected = key == 'a' ? -1 : key - '0';
    return;
  }
  Action kind = key == 'm'                   ? Measure
                : key == 'r'                 ? Loopback
                : key == 't'                 ? Tone
                : (key == '+' || key == '-') ? Volume
                                             : None;
  for (auto &op : Actions)
    if (op.kind == kind) {
      if (occupied.exchange(true)) {
        Serial.println("Audio busy");
        return;
      }
      Job j{};
      j.cmd.op = &op;
      int level = snapshot.volume + (key == '+' ? 5 : -5);
      j.cmd.value = kind == Measure    ? 8000
                    : kind == Loopback ? 3000
                    : kind == Volume   ? constrain(level, 0, 100)
                                       : 0;
      execute(j);
      Serial.printf("Volume %d\n", snapshot.volume);
    }
#endif
}
} // namespace worker
void setup() {
  using namespace worker;
#ifdef APP_RELAY
  // Set OFF before console startup or any fallible allocation.
  digitalWrite(RelayPin, LOW);
  pinMode(RelayPin, OUTPUT);
  drive(false);
#endif
  Serial.setRxBufferSize(6144);
  Serial.begin(115200);
  delay(1300);
  Serial.printf("ESP32 v%s | %s | %s | flash=%u PSRAM=%u\n", Version, Board,
                Profile, unsigned(ESP.getFlashChipSize()),
                unsigned(ESP.getPsramSize()));
#ifdef N16R8
  if (ESP.getFlashChipSize() != 16777216 ||
      ESP.getPsramSize() < 7 * 1024 * 1024) {
    Serial.println("STOP: N16R8 memory mismatch");
    return;
  }
#endif
  jobs = xQueueCreate(1, sizeof(Job));
  done = xQueueCreate(1, sizeof(Job));
  reports = xQueueCreate(1, sizeof(Snapshot));
  if (!jobs || !done || !reports) {
    jobs = nullptr;
    Serial.println("STOP: queues");
    return;
  }
  initialize();
  connection::begin();
  serialKey('h');
}
void loop() {
  using namespace worker;
  if (!jobs) {
    delay(500);
    return;
  }
  Job j{};
  if (xQueueReceive(jobs, &j, 0))
    execute(j);
  tick();
  if (Serial.available())
    serialKey(Serial.read());
  delay(5);
}
