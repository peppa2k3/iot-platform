#include "../src/main.cpp"
#include <cassert>
int main(){
 setup();
#ifdef AUDIO_TEST
 assert(ready);
 execute('d');
 scenario=1;execute('t');
 scenario=2;execute('m');execute('r');
 for(int i=0;i<Samples;i++)assert(clip[i]==0);
 scenario=5;execute('t');
 scenario=3;execute('t');
 scenario=4;execute('t');
 free(clip);
#endif
}
