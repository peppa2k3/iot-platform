import {ActivityTable,alertGroups} from './activity.jsx';
import { useEffect, useState } from 'react';
import { call } from './auth.jsx';

const TEXT = { temp_high: 'Nhiệt độ cao', hum_high: 'Độ ẩm cao', offline: 'Mất kết nối' };

export function Alerts({ version, canAck, names, onCount }) {
  const [list, setList] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    call('/api/alerts', 'GET', undefined, { signal: controller.signal })
      .then(rows => {
        if (!controller.signal.aborted) { setList(rows); onCount(rows.filter(a=>a.open).length); setError(''); }
      }).catch(() => { if (!controller.signal.aborted) setError('Chưa đồng bộ được danh sách cảnh báo.'); });
    return () => controller.abort();
  }, [version, refresh, onCount]);
  async function ack(id) {
    setPending(id);
    try {
      await call(`/api/alerts/${id}/ack`, 'POST');
      setRefresh(r => r + 1);
    } catch { setError('Không xác nhận được cảnh báo.'); }
    finally { setPending(''); }
  }
  const actor=a=>a.ackedBy?<span>{a.ackedBy} · Đã xem</span>:canAck?
    <button disabled={!!pending} onClick={()=>ack(a._id)}>{pending===a._id?'Đang lưu…':'Đánh dấu đã xem'}</button>:'Chưa xem';
  const rows=alertGroups(list??[]).map(group=>{
    const a=group[0], multiple=group.length>1;
    const count=group.filter(item=>item.ackedBy).length;
    const value=a.value==null?'':' · '+a.value+(a.type==='temp_high'?' °C':a.type==='hum_high'?'%':'');
    return {
      _id:a._id, at:a.openedAt, subject:names[a.deviceId]&&names[a.deviceId]!==a.deviceId?
        <>{names[a.deviceId]}<small>{a.deviceId}</small></>:a.deviceId,
      event:<>{TEXT[a.type]??a.type}{value}{multiple&&<small>{group.length} lần trong 24 giờ qua</small>}</>,
      status:<span className={'status-pill '+(a.open?'bad':'muted')}>{a.open?'Đang xảy ra':'Đã hết'}</span>,
      actor:multiple?<details><summary>Đã xem {count}/{group.length}</summary>
        {group.map(item=><div key={item._id}><small>{new Date(item.openedAt).toLocaleString('vi-VN')}</small>{actor(item)}</div>)}
      </details>:actor(a)
    };
  });
  return <section id="alerts" className="activity" aria-label="Cảnh báo">
    <div className="section-heading"><h2>Cảnh báo</h2>
      {list&&<small>Trong {list.length} bản ghi gần đây · Ưu tiên cảnh báo đang xảy ra</small>}
    </div>
    {error&&<p role="alert">{error} <button onClick={()=>setRefresh(r=>r+1)}>Tải lại</button></p>}
    {list?<ActivityTable label="Lịch sử cảnh báo" rows={rows}/>:!error&&<p role="status">Đang tải cảnh báo…</p>}
  </section>;
}

export function Settings({ d }) {
  const env=!d.deviceType||d.deviceType==='environment';
  const [msg, setMsg] = useState('');
  const save = e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const num = v => v === '' ? null : Number(v);
    call(`/api/devices/${d._id}`, 'PATCH', { name: f.name, room: f.room, ...(env?{tempMax:num(f.tempMax),humMax:num(f.humMax)}:{}) })
      .then(() => setMsg('Đã lưu')).catch(() => setMsg('Không lưu được, kiểm tra giá trị'));
  };
  return (
    <details>
      <summary>Cài đặt thiết bị</summary>
      <form key={JSON.stringify([d.name,d.location,d.room,d.tempMax,d.humMax])} onSubmit={save}>
        <input name="name" placeholder="Tên hiển thị" maxLength="60" defaultValue={d.name} />
        <input name="room" placeholder="Khu vực" maxLength="60" defaultValue={d.location??d.room} />
        {env&&<><input name="tempMax" type="number" min="-40" max="125" step="0.1" placeholder="Cảnh báo khi trên °C" defaultValue={d.tempMax ?? ''} />
        <input name="humMax" type="number" min="1" max="100" step="1" placeholder="Cảnh báo khi trên % ẩm" defaultValue={d.humMax ?? ''} /></>}
        <button>Lưu</button>
      </form>
      <small role="status">{msg}</small>
    </details>
  );
}
