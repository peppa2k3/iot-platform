export const RATE=16000, MAX_BYTES=320044;
export function encodeWav(samples){
  if(!samples.length||samples.length>RATE*10)throw Error('duration');
  const bytes=new ArrayBuffer(44+2*samples.length);
  const v=new DataView(bytes);
  function tag(offset,s){for(let i=0;i<s.length;i++)v.setUint8(offset+i,s.charCodeAt(i));}
  tag(0,'RIFF');
  tag(8,'WAVEfmt ');
  tag(36,'data');
  for(const [offset,n] of [[4,bytes.byteLength-8],[16,16],[24,RATE],[28,RATE*2],[40,bytes.byteLength-44]])
    v.setUint32(offset,n,true);
  for(const [offset,n] of [[20,1],[22,1],[32,2],[34,16]])v.setUint16(offset,n,true);
  samples.forEach((n,i)=>v.setInt16(44+i*2,Math.round(Math.min(1,Math.max(-1,n))*32767),true));
  return bytes;
}
export async function convertAudio(file,recording=false){
  if(!file.size||file.size>8*1024*1024)throw Error('audio_size');
  // Decode at the target sample rate, then let Web Audio downmix to one channel.
  const decoder=new OfflineAudioContext(1,1,RATE);
  const input=await decoder.decodeAudioData(await file.arrayBuffer());
  if(!input.length||(!recording&&input.length>10*RATE))throw Error('duration');
  const render=new OfflineAudioContext(1,Math.min(input.length,10*RATE),RATE);
  const source=render.createBufferSource();
  source.buffer=input;
  source.connect(render.destination);
  source.start();
  return encodeWav((await render.startRendering()).getChannelData(0));
}
