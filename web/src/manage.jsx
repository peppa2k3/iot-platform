import { useEffect, useState } from 'react';
import { call } from './auth.jsx';

const TEXT = { temp_high: 'Nhiệt độ cao', hum_high: 'Độ ẩm cao', offline: 'Mất kết nối' };

export function Alerts({ version, canAck, names }) {
  const [list, setList] = useState([]);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    call('/api/alerts', 'GET', undefined, { signal: controller.signal })
      .then(rows => {
        if (!controller.signal.aborted) { setList(rows); setError(''); }
      }).catch(() => { if (!controller.signal.aborted) setError('Chưa đồng bộ được danh sách cảnh báo.'); });
    return () => controller.abort();
  }, [version, refresh]);
  async function ack(id) {
    setPending(id);
    try {
      await call(`/api/alerts/${id}/ack`, 'POST');
      setRefresh(r => r + 1);
    } catch { setError('Không xác nhận được cảnh báo.'); }
    finally { setPending(''); }
  }
  if (!list.length && !error) return null;
  return (
    <section aria-live="polite">
      <h2>Cảnh báo</h2>
      {error && <p role="alert">{error} <button onClick={() => setRefresh(r => r + 1)}>Tải lại</button></p>}
      <ul>{list.map(a => (
        <li key={a._id}>{new Date(a.openedAt).toLocaleString('vi-VN')} · {names[a.deviceId] || a.deviceId}: {TEXT[a.type] ?? a.type}{a.value != null && ` (${a.value})`} · {a.open ? 'Đang xảy ra' : 'Đã hết'}
          {a.ackedBy ? ` · ${a.ackedBy} đã xem` : canAck && <button disabled={!!pending} onClick={() => ack(a._id)}>Đã xem</button>}
        </li>
      ))}</ul>
    </section>
  );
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
