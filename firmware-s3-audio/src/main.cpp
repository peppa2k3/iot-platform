#include <Arduino.h>
#include "Connection.h"
#ifdef AUDIO_TEST
#include "../../firmware-common/AudioDriver.h"
using namespace audio;
namespace {
bool mic(bool record){
  if(record&&!clip){Serial.println("No recording buffer");return false;}
  Serial.println(record?"REC 3s: speak now":"MIC 8s: 2s quiet, then speak continuously");
  int windows=record?75:200;
  float strongest[2]={},part[2]={};
  int peak[2]={},flat[2]={},run[2]={},longest[2]={},clipped[2]={};
  // Keep both slots during recording until channel selection is known.
  int16_t* other=record?(int16_t*)ps_malloc(Samples*sizeof(int16_t)):nullptr;
  if(record&&!other){Serial.println("Second buffer failed"); return false;}
  bool ok=true;
  for(int w=0;w<windows;w++){
    if(!transfer()){ok=false;break;}
    for(int c=0;c<2;c++){
      Level v=measure(input[c]);
      strongest[c]=fmaxf(strongest[c],v.rms);
      part[c]=fmaxf(part[c],v.rms);
      if(v.peak>peak[c]) peak[c]=v.peak;
      clipped[c]+=v.clipped;
      if(v.flat){
        flat[c]++; run[c]++;
        if(run[c]>longest[c]) longest[c]=run[c];
        if(run[c]==2) Serial.printf("FLAT slot%d at %dms\n",c,(w-1)*40);
      } else run[c]=0;
      if(record) memcpy((c?other:clip)+w*Window,input[c],sizeof input[c]);
    }
    if(w%10==9 && !record){
      Serial.printf("%dms AC RMS max A=%.1f B=%.1f\n",(w+1)*40,part[0],part[1]);
      part[0]=part[1]=0;
    }
  }
  int c=choose(strongest[0],strongest[1]);
  for(int i=0;i<2;i++) Serial.printf("slot%d peak=%d rmsMax=%.1f flat=%d/%d longest=%dms clip=%d\n",
    i,peak[i],strongest[i],flat[i],windows,longest[i]*40,clipped[i]);
  Serial.printf("MIC slot%d %s\n",c,strongest[c]<3?"WEAK/FLAT":(longest[c]>=2?"CHECK GAPS":"AC ACTIVITY"));
  if(record){
    if(ok && c) memcpy(clip,other,Samples*sizeof(int16_t));
    memset(other,0,Samples*sizeof(int16_t));free(other);
    if(ok&&strongest[c]>=3){
      Serial.printf("PLAY x%d\n",gain);
      for(int i=0;i<Samples;i+=Window) if(!transfer(-1,clip+i)){ok=false;break;}
    }else Serial.println("PLAY skipped");
    memset(clip,0,Samples*sizeof(int16_t));
  }
  return ok;
}
void help(){
#ifdef S3_ONLINE
  Serial.println("n=network | w=Wi-Fi setup (or hold BOOT 5s)");
#endif
  Serial.println("m=mic 8s | t=2 tones | d=5 rounds | r=record/play 3s");
  Serial.println("a=auto 0/1=force slot | +/- playback gain | h=help");
}
void execute(char cmd){
  if(cmd=='h'||cmd=='?'){help();return;}
  if(cmd=='a'||cmd=='0'||cmd=='1'){
    selected=cmd=='a'?-1:cmd-'0';Serial.printf("slot=%d (-1 auto)\n",selected);return;
  }
  if(cmd=='+'||cmd=='-'){
    if(cmd=='+'&&gain<16)gain*=2;
    if(cmd=='-'&&gain>1)gain/=2;
    Serial.printf("Playback gain x%d\n",gain);return;
  }
  if(cmd!='m'&&cmd!='r'&&cmd!='d'&&cmd!='t')return;
  // Discard samples and overflow events accumulated while idle.
  pollEvents();
  bool ok=true;
  for(int w=0;w<6 && ok;w++) ok=transfer();
  health=Health{};
  if(ok) ok=(cmd=='m'||cmd=='r')?mic(cmd=='r'):speaker(cmd=='d'?5:1);
  if(ok) for(int w=0;w<3 && ok;w++) ok=transfer();
  if(!result("mute",i2s_zero_dma_buffer(Port))) ok=false;
  pollEvents();
  Serial.printf("I2S %s RX_OVF=%d DMA_ERR=%d SLOW=%d\n",
    !ok?"FAIL":health.clean()?"OK":"WARN",health.overflow,health.dma,health.slow);
  Serial.println("Ready");
}
}
#endif
void setup(){
#ifdef S3_ONLINE
  Serial.setRxBufferSize(6144);
#endif
  Serial.begin(115200); delay(1300);
  uint32_t flash=ESP.getFlashChipSize(), ram=ESP.getPsramSize();
  Serial.printf("S3 v0.3.0 Flash=%u PSRAM=%u\n",unsigned(flash),unsigned(ram));
  Serial.println(flash==16777216 && ram>=7*1024*1024?"N16R8 OK":"Check memory configuration");
#ifdef AUDIO_TEST
#ifdef S3_ONLINE
  connection::begin();
#endif
  ready=startAudio();
  if(ready)help();
#else
  Serial.println("Memory check only. Upload env audio for I2S.");
#endif
}
void loop(){
#ifdef AUDIO_TEST
  if(Serial.available()){
    char key=Serial.read();
#ifdef S3_ONLINE
    if(connection::command(key))return;
#endif
    if(ready)execute(key);
  }
#endif
  delay(5);
}
