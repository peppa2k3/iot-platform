#include <Arduino.h>
static uint32_t elapsed;
static bool approve;
constexpr int LOW = 0;
inline int digitalRead(int) {
  return !(approve && elapsed >= 100 && elapsed < 300);
}
#define delay(n) (elapsed += (n))
#define millis() elapsed
#include "Media.h"
namespace worker {
std::atomic<uint32_t> generation{1};
std::atomic<bool> connected{true};
} // namespace worker
int main() {
  using namespace worker;
  assert(audio::startAudio());
  Snapshot s;
  s.ready = true;
  scenario = 2;
  auto run = [&](Action a) {
    Job j{};
    elapsed = 0;
    j.epoch = generation;
    j.cmd.issued = now();
    j.cmd.expires = j.cmd.issued + 60000;
    strcpy(j.cmd.ticket, "cc4fa238-eb15-4b06-b133-01809c1a22de");
    for (auto &op : Actions)
      if (op.kind == a)
        j.cmd.op = &op;
    media::run(j, s);
    return j.result;
  };
  assert(!strcmp(run(Capture).error, "consent_timeout") && requests == 0 &&
         blocks == 0);
  approve = true;
  assert(run(Capture).bytes == wav::CaptureSize && s.peak == 500);
  assert(uploaded.size() == wav::CaptureSize &&
         wav::valid(uploaded.data(), uploaded.size()));
  response = uploaded;
  assert(!run(Play).error);
  int before = blocks;
  truncated = true;
  assert(!strcmp(run(Play).error, "incomplete") && blocks == before);
  truncated = false;
  response[20] = 3;
  assert(!strcmp(run(Play).error, "invalid_wav") && blocks == before);
  response = {0, 1, 2, 255};
  assert(run(ReceiveFile).bytes == 4 && s.fileBytes == 4);
  response.assign(300, 1);
  truncated = true;
  assert(run(ReceiveFile).error && s.fileBytes == 4);
  assert(run(SendFile).bytes == 4 &&
         uploaded == std::vector<uint8_t>({0, 1, 2, 255}));
  ++generation;
  assert(media::expireFile(s) && s.fileBytes == 0);
  assert(!strcmp(run(SendFile).error, "file_missing"));
  free(audio::clip);
  puts("PASS S3 media consent, partial I/O, WAV, atomic PSRAM slot, session "
       "expiry");
}
