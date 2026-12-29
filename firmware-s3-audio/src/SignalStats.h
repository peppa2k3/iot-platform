#pragma once
#include <math.h>
#include <stdint.h>

namespace diag {
constexpr int Rate=16000, Block=160, Window=640;
static_assert(Window%Block==0 && Rate%Window==0, "40 ms windows");
struct Level {
  int peak=0, clipped=0;
  float rms=0, tone[2]={};
  bool flat=false;
};
// AC RMS rejects DC. Coherent projection over 40 ms (20 or 40 cycles).
inline Level measure(const int16_t *x) {
  Level v;
  int lo=32767,hi=-32768;
  double sum=0, power=0;
  float re[2]={},im[2]={};
  static const float s[32]={0,.19509f,.382683f,.55557f,.707107f,.83147f,.92388f,.980785f,
     1,.980785f,.92388f,.83147f,.707107f,.55557f,.382683f,.19509f,
     0,-.19509f,-.382683f,-.55557f,-.707107f,-.83147f,-.92388f,-.980785f,
     -1,-.980785f,-.92388f,-.83147f,-.707107f,-.55557f,-.382683f,-.19509f};
  for(int i=0;i<Window;i++){
    int a=x[i], mag=a<0?-a:a;
    if(a<lo) lo=a;
    if(a>hi) hi=a;
    if(mag>v.peak) v.peak=mag;
    if(mag>=32760) v.clipped++;
    sum+=a; power+=double(a)*a;
    for(int k=0;k<2;k++){
      int p=(i<<k)&31;
      re[k]+=a*s[p]; im[k]+=a*s[(p+8)&31];
    }
  }
  v.flat=(lo==hi);
  v.rms=sqrt(fmax(0.,power/Window-(sum/Window)*(sum/Window)));
  for(int k=0;k<2;k++) v.tone[k]=hypotf(re[k],im[k])*1.41421356f/Window;
  return v;
}
struct Track {
  int total=0,hits=0,run=0,longest=0;
  void add(bool ok) {
    total++;
    if(ok){ hits++; run=0; }
    else if(++run>longest) longest=run;
  }
  bool stable()const {return total>0 && hits*10>=9*total && longest<2;}
};
inline bool heard(const Level &v,int k,float background){
  float a=v.tone[k];
  return a>fmaxf(4.f,background*3.f) && a>v.rms*.35f && a>2*v.tone[1-k];
}
inline int16_t limitSample(int32_t v){
  return v>6000?6000:(v< -6000?-6000:v);
}
}
