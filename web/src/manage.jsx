import { useEffect, useState } from 'react';
import { call } from './auth.jsx';

const TEXT = { temp_high: 'Nhiệt độ cao', hum_high: 'Độ ẩm cao', offline: 'Mất kết nối' };

export function Alerts({ version, canAck, names }) {
  const [list, setList] = useState([]);
  const load = () => call('/api/alerts').then(setList).catch(() => {});
  useEffect(() => { load(); }, [version]);
  if (!list.length) return null;
  return (
    <section aria-live="polite">
      <h2>Cảnh báo</h2>
      <ul>{list.map(a => (
        <li key={a._id}>{new Date(a.openedAt).toLocaleString('vi-VN')} · {names[a.deviceId] || a.deviceId}: {TEXT[a.type]}{a.value != null && ` (${a.value})`} · {a.open ? 'Đang xảy ra' : 'Đã hết'}
          {a.ackedBy ? ` · ${a.ackedBy} đã xem` : canAck && <button onClick={() => call(`/api/alerts/${a._id}/ack`, 'POST').then(load).catch(() => {})}>Đã xem</button>}
        </li>
      ))}</ul>
    </section>
  );
}

export function Settings({ d }) {
  const [msg, setMsg] = useState('');
  const save = e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const num = v => v === '' ? null : Number(v);
    call(`/api/devices/${d._id}`, 'PATCH', { name: f.name, room: f.room, tempMax: num(f.tempMax), humMax: num(f.humMax) })
      .then(() => setMsg('Đã lưu')).catch(() => setMsg('Không lưu được, kiểm tra giá trị'));
  };
  return (
    <details>
      <summary>Cài đặt thiết bị</summary>
      <form onSubmit={save}>
        <input name="name" placeholder="Tên hiển thị" maxLength="40" defaultValue={d.name} />
        <input name="room" placeholder="Khu vực" maxLength="40" defaultValue={d.room} />
        <input name="tempMax" type="number" step="0.1" placeholder="Cảnh báo khi trên °C" defaultValue={d.tempMax ?? ''} />
        <input name="humMax" type="number" step="1" placeholder="Cảnh báo khi trên % ẩm" defaultValue={d.humMax ?? ''} />
        <button>Lưu</button>
      </form>
      <small role="status">{msg}</small>
    </details>
  );
}
