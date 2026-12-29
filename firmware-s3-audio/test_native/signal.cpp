#include <cassert>
#include <cstdio>
#include "../src/SignalStats.h"
using namespace diag;
int main(){
 int16_t x[Window]={};
 assert(measure(x).flat);
 for(auto &a:x)a=1234;
 assert(measure(x).rms==0);
 for(int k=0;k<2;k++){
   for(int i=0;i<Window;i++) x[i]=300+80*sin((k+1)*i*0.19634954+1.8)+(i%11);
   Level v=measure(x);
   assert(heard(v,k,2)&&!heard(v,1-k,2)&&!heard(v,k,30));
 }
 Track t;
 for(int n=0;n<25;n++)t.add(n!=5&&n!=6);
 assert(t.hits==23 && !t.stable() && t.longest==2);
 Track u;
 for(int n=0;n<25;n++)u.add(n!=9);
 assert(u.stable());
 assert(limitSample(32767*16)==6000 && limitSample(-32768*16)==-6000);
 for(auto &a:x)a=-32768;
 assert(measure(x).peak==32768 && measure(x).clipped==Window);
 puts("PASS: silence DC tones interference 80ms-gap isolated-miss clipping limiter");
}
