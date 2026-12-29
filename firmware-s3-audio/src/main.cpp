#include <Arduino.h>
#include "Connection.h"
#ifdef AUDIO_TEST
#include <driver/i2s.h>
#include "SignalStats.h"
using namespace diag;
namespace {
constexpr i2s_port_t Port=I2S_NUM_0;
constexpr int Samples=Rate*3;
int16_t *clip=nullptr;
int16_t wave[32], input[2][Window];
int32_t tx[2*Block],rx[2*Block];
QueueHandle_t events=nullptr;
bool ready=false;
int selected=-1, gain=4;
struct Health {
  int overflow=0,dma=0,slow=0;
  bool clean() const {return !(overflow||dma||slow);}
} health;
bool result(const char *op,esp_err_t e){
  if(e==ESP_OK) return true;
  Serial.printf("FAIL %s: %s\n",op,esp_err_to_name(e)); return false;
}
bool startAudio(){
  clip=(int16_t*)ps_malloc(Samples*sizeof(int16_t));
  if(!clip) Serial.println("PSRAM allocation failed: r disabled, m/t still available");
  for(int i=0;i<32;i++) wave[i]=int16_t(1600*sinf(i*0.19634954f));
  i2s_config_t cfg{};
  cfg.mode=i2s_mode_t(I2S_MODE_MASTER|I2S_MODE_TX|I2S_MODE_RX);
  cfg.sample_rate=Rate;
  cfg.bits_per_sample=I2S_BITS_PER_SAMPLE_32BIT;
  cfg.channel_format=I2S_CHANNEL_FMT_RIGHT_LEFT;
  cfg.communication_format=I2S_COMM_FORMAT_STAND_I2S;
  cfg.dma_buf_count=6;
  cfg.dma_buf_len=Block;
  cfg.tx_desc_auto_clear=true;
  i2s_pin_config_t pins{};
  pins.mck_io_num=I2S_PIN_NO_CHANGE;
  pins.bck_io_num=4; pins.ws_io_num=5;
  pins.data_in_num=6; pins.data_out_num=7;
  return result("install",i2s_driver_install(Port,&cfg,32,&events)) &&
         result("pins",i2s_set_pin(Port,&pins)) &&
         result("silence",i2s_zero_dma_buffer(Port));
}
void pollEvents(){
  i2s_event_t e;
  while(xQueueReceive(events,&e,0)==pdTRUE){
    if(e.type==I2S_EVENT_RX_Q_OVF) health.overflow++;
    if(e.type==I2S_EVENT_DMA_ERROR) health.dma++;
  }
}
// Keep RX and TX moving together, including during microphone-only tests.
bool transfer(int k=-1,const int16_t* play=nullptr){
  for(int offset=0;offset<Window;offset+=Block){
    uint32_t start=millis();
    for(int j=0;j<Block;j++){
      int sample=play?limitSample(int32_t(play[offset+j])*gain):
                 (k>=0?wave[(j<<k)&31]:0);
      tx[2*j]=tx[2*j+1]=sample*65536;
    }
    size_t n=0;
    esp_err_t e=i2s_write(Port,tx,sizeof tx,&n,pdMS_TO_TICKS(180));
    if(e!=ESP_OK||n!=sizeof tx){
      Serial.printf("TX FAIL %s bytes=%u/1280\n",esp_err_to_name(e),unsigned(n)); return false;
    }
    n=0;
    e=i2s_read(Port,rx,sizeof rx,&n,pdMS_TO_TICKS(180));
    if(e!=ESP_OK||n!=sizeof rx){
      Serial.printf("RX FAIL %s bytes=%u/1280\n",esp_err_to_name(e),unsigned(n)); return false;
    }
    if(millis()-start>30) health.slow++;
    pollEvents();
    for(int j=0;j<Block;j++) for(int c=0;c<2;c++) input[c][offset+j]=rx[2*j+c]>>16;
  }
  return true;
}
int choose(float a,float b){return selected<0?(b>a?1:0):selected;}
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
// 160 ms guard exceeds RX+TX queue latency. Count only the steady tone.
bool speaker(int cycles){
  Serial.println("Keep quiet. Listen for 500 then 1000 Hz.");
  int good=0;
  for(int pass=0;pass<cycles;pass++){
    float bg[2][2]={};
    for(int w=0;w<20;w++){
      if(!transfer()) return false;
      if(w>=5) for(int c=0;c<2;c++){
        Level v=measure(input[c]);
        for(int k=0;k<2;k++) bg[c][k]+=v.tone[k]/15.f;
      }
    }
    Track stats[2][2];
    for(int k=0;k<2;k++){
      float maxTone[2]={};
      for(int w=0;w<29;w++){
        if(!transfer(k)) return false;
        if(w<4) continue;
        for(int c=0;c<2;c++){
          Level v=measure(input[c]);
          maxTone[c]=fmaxf(maxTone[c],v.tone[k]);
          stats[c][k].add(heard(v,k,bg[c][k]));
        }
      }
      for(int j=0;j<10;j++) if(!transfer()) return false;
      for(int c=0;c<2;c++){
        Track &s=stats[c][k];
        Serial.printf("%dHz slot%d bg=%.1f max=%.1f hits=%d/25 gapMax=%dms\n",
          500*(k+1),c,bg[c][k],maxTone[c],s.hits,s.longest*40);
      }
    }
    int c=choose(stats[0][0].hits+stats[0][1].hits,stats[1][0].hits+stats[1][1].hits);
    bool stable=stats[c][0].stable()&&stats[c][1].stable();
    good+=stable;
    Serial.printf("Round %d slot%d %s\n",pass+1,c,stable?"TWO TONES DETECTED":"WEAK/GAPS/NO MATCH");
  }
  Serial.printf("Acoustic matches %d/%d. Confirm by ear.\n",good,cycles);
  return true;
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
