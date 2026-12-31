import {useEffect,useState} from 'react';

// A 503 still contains individual health flags. Never infer broker health from SSE alone.
export function useBroker(live, demo, epoch) {
  const [health,setHealth]=useState({});
  useEffect(()=>{
    if (!live || demo) return;
    const controller=new AbortController();
    let timer;
    async function check() {
      let mqtt=null;
      try {
        const r=await fetch('/api/health',{cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])});
        if (r.ok || r.status===503) {
          const data=await r.json();
          if (typeof data?.mqtt==='boolean') mqtt=data.mqtt;
        }
      } catch { /* unknown: controls stay locked */ }
      if (controller.signal.aborted) return;
      setHealth({epoch,mqtt});
      timer=setTimeout(check,mqtt?10000:3000);
    }
    check();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[live,demo,epoch]);
  return demo?true:live&&health.epoch===epoch?health.mqtt:null;
}

export function relativeTime(date,now) {
  const elapsed=now-Date.parse(date);
  if (!Number.isFinite(elapsed)) return 'Chưa có tín hiệu';
  const minutes=Math.floor(elapsed/60000);
  if (minutes<1) return 'Vừa cập nhật';
  const [value,unit]=minutes<60?[minutes,'phút']:minutes<1440?[Math.floor(minutes/60),'giờ']:[Math.floor(minutes/1440),'ngày'];
  return 'Cập nhật '+value+' '+unit+' trước';
}
