import {useEffect,useRef,useState} from 'react';
import {call} from './auth.jsx';
import {MAX_BYTES,convertAudio} from './wav.js';
import {mediaNames} from './profiles.jsx';

const errors={
  media_missing:'Tệp đã hết hạn hoặc bị xóa.',media_full:'Kho tạm đầy. Hãy xóa bớt tệp.',
  media_busy:'Có nhiều lượt truyền cùng lúc. Vui lòng thử lại.',
  duration:'Chọn đoạn âm thanh dài tối đa 10 giây.',audio_size:'Chọn tệp âm thanh có dữ liệu và không quá 8 MiB.',
  invalid_size:'Dung lượng tệp phải từ 1 đến 320.044 byte.',invalid_wav:'Định dạng WAV không hợp lệ.',
  command_pending:'Thiết bị đang xử lý một lệnh khác.',muted:'Hãy tăng âm lượng trong mục Giám sát.',
  consent_timeout:'Đã hết 15 giây chờ bấm BOOT. Chưa thu âm.',weak_signal:'Tín hiệu mic quá yếu. Hãy nói gần mic hơn.',
  https_connect:'S3 không kết nối được HTTPS. Kiểm tra Wi-Fi, đồng hồ và chứng chỉ web.',
  transfer_expired:'Phiên truyền hết hạn hoặc quyền đã thay đổi.',file_missing:'Thiết bị không còn giữ tệp.',
  unsupported:'Kiểm tra firmware, quyền và trạng thái thiết bị.',session_changed:'Thiết bị vừa kết nối lại.',
  i2s_gap:'Ghi âm bị gián đoạn. Hãy thử lại.',forbidden:'Tính năng chỉ dành cho Owner.',
};
const displayError=e=>errors[e.message]??(e.name==='NotAllowedError'?'Hãy cấp quyền mic cho trình duyệt.':
  e.name==='EncodingError'?'Trình duyệt không đọc được tệp âm thanh này.':'Không hoàn tất thao tác. '+e.message);
const clock=t=>new Date(t).toLocaleTimeString('vi-VN');
const size=n=>n.toLocaleString('vi-VN')+' byte';
const endpoint='/api/media';
const stopTracks=stream=>stream?.getTracks().forEach(t=>t.stop());

function Preview({item}){
  const [url,setUrl]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    let objectURL;
    fetch(endpoint+'/'+item.id,{signal:controller.signal}).then(async r=>{
      if(!r.ok)throw Error('media_missing');
      const bytes=await r.arrayBuffer();
      if(controller.signal.aborted)return;
      objectURL=URL.createObjectURL(new Blob([bytes],{type:item.kind==='wav'?'audio/wav':'application/octet-stream'}));
      setUrl(objectURL);
    }).catch(e=>{if(!controller.signal.aborted)setError(displayError(e));});
    return ()=>{controller.abort();if(objectURL)URL.revokeObjectURL(objectURL);};
  },[item.id,item.kind]);
  if(error)return <small role="alert">{error}</small>;
  if(!url)return <small>Đang lấy tệp…</small>;
  return <>{item.kind==='wav'&&<audio controls preload="metadata" src={url}/>}
    <a href={url} download={item.kind==='wav'?item.name:item.name+'.bin'}>Tải về máy</a></>;
}

function UploadZone({kind,locked,onPick}) {
  const [file,setFile]=useState(null);
  const [drag,setDrag]=useState(false);
  const audio=kind==='wav';
  function choose(files) {
    if(locked||!files?.length)return;
    if(files.length===1)setFile({name:files[0].name,bytes:files[0].size});
    onPick(files,kind);
  }
  return <label className={'dropzone'+(drag?' dragging':'')} aria-disabled={locked}
    onDragOver={e=>{e.preventDefault();if(!locked)setDrag(true);}}
    onDragLeave={()=>setDrag(false)}
    onDrop={e=>{e.preventDefault();setDrag(false);choose(e.dataTransfer.files);}}>
    <input type="file" aria-label={audio?'Chọn âm thanh':'Chọn tệp'} accept={audio?'audio/*':undefined}
      disabled={locked} onChange={e=>{choose(e.target.files);e.target.value='';}}/>
    <strong>{audio?'Chọn âm thanh':'Chọn tệp'}</strong>
    <small>Hoặc kéo thả vào đây · {audio?'Tối đa 10 giây, 8 MiB':'Tối đa 320.044 byte'}</small>
    {file&&<span aria-live="polite">{file.name} · {size(file.bytes)}</span>}
  </label>;
}

function DeviceSelect({label,options,id,setId,disabled,live}){
  return <label>{label}<select value={id} disabled={disabled} onChange={e=>setId(e.target.value)}>
    <option value="">Chọn thiết bị</option>
    {options.map(d=><option value={d._id} key={d._id}>{d.name||d._id} · {d._id} {!live?'· Chưa xác minh':d.lifecycle==='pending'?'· Chờ kết nối':d.online?'':'· Ngoại tuyến'}</option>)}
  </select></label>;
}

export function MediaPanel({devices,commands,live}){
  const options=devices.filter(d=>d.deviceType==='audio');
  const [source,setSource]=useState(''),[dest,setDest]=useState('');
  const from=options.find(d=>d._id===source), to=options.find(d=>d._id===dest);
  const [items,setItems]=useState([]),[selected,select]=useState('');
  const [loading,setLoading]=useState(true);
  const item=items.find(m=>m.id===selected);
  const [working,work]=useState(false),[recording,record]=useState(false);
  const [error,fail]=useState(''),[job,setJob]=useState(null);
  const rec=useRef(null),session=useRef(null),revision=useRef(0);
  const pending=job?.status==='pending',locked=working||pending;
  const current=d=>live&&d?.online&&d.lifecycle!=='pending'&&d.reportReady===true;
  const can=(d,a)=>!locked&&current(d)&&d.availableActions?.includes(a)&&
    !commands[d._id]?.some(c=>c.target==='audio'&&c.status==='pending');
  function changeDevice(setId,id){
    if(locked)return;
    setJob(null);fail('');setId(id);
  }
  async function refresh(commandId,uploadId){
    const rev=++revision.current;
    try{
      const list=await call(endpoint);
      if(rev!==revision.current)return;
      setItems(list);
      const incoming=uploadId?list.find(m=>m.id===uploadId):commandId&&list.find(m=>m.commandId===commandId);
      select(id=>incoming?.id??(list.some(m=>m.id===id)?id:''));
    }catch(e){if(rev===revision.current)fail(displayError(e));}
    finally{if(rev===revision.current)setLoading(false);}
  }
  useEffect(()=>{
    const scope=new AbortController();
    session.current=scope;
    refresh();
    const interval=setInterval(()=>refresh(),30000);
    return ()=>{
      clearInterval(interval);
      scope.abort();
      revision.current++;
      if(rec.current)rec.current.cancel();
    };
  },[]);
  // SSE drives progress. Poll only a pending command to recover a missed terminal event.
  const event=commands[job?.deviceId]?.find(c=>c._id===job?._id);
  useEffect(()=>{
    if(!pending)return;
    if(event&&event.status!=='pending'){setJob(event);return;}
    let cancelled=false;
    const timer=setInterval(async()=>{
      try{
        const history=await call('/api/devices/'+job.deviceId+'/commands');
        const row=history.find(c=>c._id===job._id);
        if(!cancelled&&row&&row.status!=='pending')setJob(row);
      }catch{/* The deadline also releases the UI if connectivity is lost. */}
      if(!cancelled&&Date.now()>Date.parse(job.expiresAt)+10000)
        setJob(prev=>prev?.status==='pending'?{...prev,status:'timeout'}:prev);
    },4000);
    return ()=>{cancelled=true;clearInterval(timer);};
  },[job,pending,event]);
  useEffect(()=>{if(job&&!pending)refresh(job._id);},[job,pending]);

  async function run(fn){
    if(locked)return;
    work(true);fail('');setJob(null);
    try{await fn(session.current.signal);}catch(e){fail(displayError(e));}finally{work(false);}
  }
  function send(d,action,mediaId){
    if(!can(d,action))return;
    if(action==='file.receive'&&d.telemetry?.fileBytes&&!window.confirm('Thay tệp đang lưu tạm trên '+d._id+'?'))return;
    if(!mediaId)select('');
    run(async signal=>{
      const body={requestId:crypto.randomUUID(),bootId:d.bootId,action,params:mediaId?{mediaId}:{}};
      setJob(await call('/api/devices/'+d._id+'/commands','POST',body,{signal}));
    });
  }
  async function upload(file,kind,signal,mic=false){
    if(kind==='file'&&(!file.size||file.size>MAX_BYTES))throw Error('invalid_size');
    const body=kind==='wav'?await convertAudio(file,mic):file;
    const name=mic?'Ghi âm web '+clock(Date.now())+'.wav':
      kind==='wav'?file.name.replace(/\.[^.]+$/,'').slice(0,70)+'.wav':file.name.slice(0,80);
    const response=await fetch(endpoint+'?'+new URLSearchParams({kind,name}),{
      method:'POST',headers:{'Content-Type':'application/octet-stream'},body,
      signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])});
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    await refresh(null,data.id);
  }
  function pick(files,kind){
    select('');
    if(files.length!==1){fail('Mỗi lần chỉ chọn một tệp.');return;}
    const file=files[0];
    run(signal=>upload(file,kind,signal));
  }
  function start(){
    select('');
    run(async signal=>{
      if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)throw Error('Cần HTTPS và trình duyệt hỗ trợ mic.');
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      let timer;
      try{
        if(signal.aborted)return;
        const recorder=new MediaRecorder(stream),chunks=[];
        let cancel=false;
        const clip=await new Promise((resolve,reject)=>{
          recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
          recorder.onerror=()=>reject(Error('Lỗi ghi âm'));
          recorder.onstop=()=>resolve(new Blob(chunks,{type:recorder.mimeType}));
          const stop=()=>{if(recorder.state!=='inactive')recorder.stop();stopTracks(stream);};
          rec.current={stop,cancel:()=>{cancel=true;stop();}};
          recorder.start();record(true);
          timer=setTimeout(stop,9800);
        });
        record(false);
        if(!cancel&&!signal.aborted)await upload(clip,'wav',signal,true);
      }finally{stopTracks(stream);clearTimeout(timer);rec.current=null;record(false);}
    });
  }
  const result=!job?'':pending?(job.action==='audio.capture'?'Trong 15 giây, nhấn rồi thả BOOT trên S3. Nói sau tiếng bíp và chờ tải lên.':'Đang chờ thiết bị xác nhận…'):
    job.status==='acked'?'Thiết bị đã xác nhận'+(job.result?.bytes?' · '+size(job.result.bytes):''):
    job.status==='failed'?(errors[job.error]??'Thiết bị báo lỗi '+job.error):'Chưa rõ kết quả. Kiểm tra kho tạm và lịch sử lệnh.';
  return <div className="media-panel">
    <div className="media-head"><div><h2>Âm thanh &amp; tệp</h2>
      <small>Dữ liệu tạm tự xóa sau 15 phút hoặc khi server khởi động lại.</small><details className="technical"><summary>Chi tiết kỹ thuật</summary><small>Owner · S3 N16R8 v0.5.0 · audio.v1</small></details></div>
      <button onClick={()=>refresh()} disabled={working}>Làm mới kho</button></div>
    {!live&&<p role="status">Mất kết nối trực tiếp. Tạm khóa lệnh thiết bị.</p>}
    {!options.some(d=>d.actions?.some(a=>mediaNames[a]))&&<p>Trong Quản lý thiết bị, chọn hồ sơ âm thanh và cấp quyền truyền tệp hoặc âm thanh.</p>}
    <div className="media-grid">
      <section><small className="eyebrow">01 · NGUỒN</small><h2>Từ trình duyệt</h2>
        {recording?<div className="media-row"><strong role="status">● Đang ghi</strong>
          <button onClick={()=>rec.current?.stop()}>Dừng và lưu</button><button onClick={()=>rec.current?.cancel()}>Hủy</button></div>:
          <button disabled={locked} onClick={start}>Ghi mic và lưu lên web · tối đa 10 giây</button>}
        <UploadZone kind="wav" locked={locked} onPick={pick}/>
        <UploadZone kind="file" locked={locked} onPick={pick}/>
        <h2>Từ thiết bị</h2>
        <DeviceSelect live={live} label="Thiết bị nguồn" options={options} id={source} setId={id=>changeDevice(setSource,id)} disabled={locked}/>
        {from&&!current(from)&&<small>Chưa có tín hiệu mới. Tạm khóa thu và lấy tệp.</small>}
        <small>Người cạnh S3 cần nhấn nhanh BOOT trong 15 giây để đồng ý gửi bản ghi lên web. Đặt âm lượng trên 0.</small>
        <div className="media-row"><button disabled={!can(from,'audio.capture')||!from?.telemetry?.volume} onClick={()=>send(from,'audio.capture')}>Yêu cầu thu 5 giây</button>
          <button disabled={!can(from,'file.send')} onClick={()=>send(from,'file.send')}>Lấy tệp từ S3</button></div>
      </section>
      <section><small className="eyebrow">02 · KHO TẠM</small><h2>Chọn nội dung ({items.length}/32)</h2>
        {loading?<p role="status">Đang tải kho tạm…</p>:!items.length&&!error&&<p>Chưa có dữ liệu. Ghi âm hoặc tải một tệp lên để bắt đầu.</p>}
        <div className="media-items">{items.map(m=><button key={m.id} disabled={locked} aria-pressed={m.id===selected} onClick={()=>{setJob(null);select(m.id);}}>
          <b>{m.name}</b><span>{m.kind==='wav'?((m.bytes-44)/32000).toFixed(1)+' giây':size(m.bytes)} · {m.source} · {clock(m.createdAt)}</span>
        </button>)}</div>
        {item&&<><small>{size(item.bytes)} · Hết hạn lúc {clock(item.expiresAt)}</small><Preview key={item.id} item={item}/></>}
        {item&&<button className="media-delete" disabled={locked} onClick={()=>run(async()=>{await call(endpoint+'/'+item.id,'DELETE');await refresh();})}>Xóa khỏi kho web</button>}
      </section>
      <section><small className="eyebrow">03 · ĐÍCH</small><h2>{item?.name??'Chưa chọn tệp'}</h2>

        <DeviceSelect live={live} label="Thiết bị đích" options={options} id={dest} setId={id=>changeDevice(setDest,id)} disabled={locked}/>
        {to&&!current(to)&&<small>Chưa xác minh bộ nhớ và âm lượng. Tạm khóa gửi.</small>}
        {current(to)&&<small>{to.telemetry?.fileBytes==null?'Chưa rõ bộ nhớ':to.telemetry.fileBytes?'Đang giữ '+size(to.telemetry.fileBytes):'Bộ nhớ tệp trống'} · Âm lượng {to.telemetry?.volume??'–'}%</small>}
        <button className="media-play" disabled={item?.kind!=='wav'||!can(to,'audio.play')||!to?.telemetry?.volume}
          onClick={()=>send(to,'audio.play',item.id)}>Phát trên loa S3</button>
        <button disabled={!item||!can(to,'file.receive')} onClick={()=>send(to,'file.receive',item.id)}>Gửi vào bộ nhớ S3</button>
        <small>S3 chỉ giữ một tệp trong RAM, tối đa 15 phút hoặc đến khi mất phiên MQTT. Tệp không tự chạy.</small>

      </section>
    </div>
    {error&&<p className="media-status" role="alert">{error}</p>}
    {(job||working)&&<p role="status" className="media-status">{job?mediaNames[job.action]+' · '+job.deviceId+' · '+result:recording?'Đang thu mic trình duyệt…':'Đang xử lý…'}</p>}
  </div>;
}
