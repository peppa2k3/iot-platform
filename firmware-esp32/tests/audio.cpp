#include "Audio.h"
#include <Arduino.h>
#include <cassert>
#include <driver/i2s.h>
#include <initializer_list>
namespace worker {
std::atomic<uint32_t> generation{1};
std::atomic<bool> connected{true};
} // namespace worker
int main() {
  using namespace worker;
  assert(audio::startAudio());
  Snapshot s;
  s.ready = true;
  auto run = [&](Action a, int n) {
    Job job{};
    for (const auto &op : Actions)
      if (op.kind == a)
        job.cmd.op = &op;
    job.cmd.value = n;
    audio::run(job, s);
    for (int i = 0; i < audio::Samples; i++)
      assert(audio::clip[i] == 0);
    return job.result;
  };
  assert(!run(Volume, 0).error);
  assert(run(Tone, 0).error);
  assert(!run(Volume, 50).error && s.volume == 50);
  assert(!run(Tone, 0).error);
  scenario = 2;
  assert(run(Measure, 8000).peak == 500);
  for (int ms : {500, 501, 2999, 3000})
    assert(!run(Loopback, ms).error);
  scenario = 1;
  assert(run(Loopback, 500).error && s.gaps > 0);
  scenario = 4;
  assert(run(Tone, 0).error && !s.ready);
  free(audio::clip);
}
