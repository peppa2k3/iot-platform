#pragma once
using i2s_port_t=int; using i2s_mode_t=int; using QueueHandle_t=int*; using esp_err_t=int;
enum {ESP_OK,I2S_NUM_0,I2S_MODE_MASTER,I2S_MODE_TX,I2S_MODE_RX,I2S_BITS_PER_SAMPLE_32BIT,I2S_CHANNEL_FMT_RIGHT_LEFT,I2S_COMM_FORMAT_STAND_I2S,I2S_PIN_NO_CHANGE,I2S_EVENT_RX_Q_OVF,I2S_EVENT_DMA_ERROR,pdTRUE};
struct i2s_config_t{ int mode,sample_rate,bits_per_sample,channel_format,communication_format,dma_buf_count,dma_buf_len; bool tx_desc_auto_clear;};
struct i2s_pin_config_t{int mck_io_num,bck_io_num,ws_io_num,data_in_num,data_out_num;};
struct i2s_event_t{int type;};
int xQueueReceive(QueueHandle_t,i2s_event_t*,int){return 0;}
const char* esp_err_to_name(int){return "mock";}
int pdMS_TO_TICKS(int x){return x;}
int i2s_driver_install(int,i2s_config_t*,int,QueueHandle_t*){return 0;}
int i2s_set_pin(int,i2s_pin_config_t*){return 0;}
int i2s_zero_dma_buffer(int){return 0;}
int32_t saved[320]; int scenario=0, blocks=0, tones=0;
int i2s_write(int,const void* p,size_t n,size_t* out,int){
 memcpy(saved,p,n); *out=scenario==4?0:n;return 0;
}
int i2s_read(int,void* p,size_t n,size_t* out,int){
 auto dst=(int32_t*)p;
 if(scenario==5 && saved[2]!=0 && ++tones>=41 && tones<=52) memset(saved,0,sizeof saved);
 for(int i=0;i<320;i+=2){
 dst[i]=0;
 dst[i+1]=scenario==1?0:scenario==2?(i%4?500:-500)*65536:saved[i]/12;
 }
 *out=scenario==3?0:n;blocks++;return 0;
}
