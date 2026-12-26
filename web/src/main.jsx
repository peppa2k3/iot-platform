import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { Login, Users, call } from './auth.jsx';
import { Alerts, Settings } from './manage.jsx';
import './style.css';

const get = url => fetch(url, { signal: AbortSignal.timeout(8000) }).then(r => { if (!r.ok) throw Error(r.status); return r.json(); });

const ERR = { device_offline: 'Thiết bị đang mất kết nối', command_pending: 'Lệnh trước chưa xong', mqtt_unavailable: 'Máy chủ MQTT gián đoạn' };
const STATUS = { pending: 'Đang chờ', acked: 'Đã thực hiện', failed: 'Thiết bị từ chối', timeout: 'Không phản hồi' };
const NAME = { led: 'Đèn LED', buzzer: 'Còi', relay: 'Relay', fan: 'Quạt', wake: 'Đánh thức PC', lock: 'Khóa màn hình', shutdown: 'Tắt máy' };
const label = t => NAME[t] ?? `Mở ${t.slice(4)}`;
const momentary = t => /^(wake|lock|shutdown|app:)/.test(t);

function Controls({ d, event, can, pc }) {
  const targets = d.telemetry?.tasks ?? ['led', 'buzzer', 'relay', 'fan', 'wake'].filter(t => t === 'led' || t === 'buzzer' || d.telemetry?.[t] !== undefined);
  const [log, setLog] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const url = `/api/devices/${d._id}/commands`;
  useEffect(() => { get(url).then(setLog).catch(() => {}); }, [url, event]);
  const send = async target => {
    if (target === 'shutdown' && !window.confirm(`Tắt máy ${d.name || d._id}?`)) return;
    setBusy(target); setError('');
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, state: momentary(target) || !d.telemetry?.[target] }), signal: AbortSignal.timeout(8000) });
      if (!r.ok) { const b = await r.json().catch(() => ({})); setError(ERR[b.error] ?? 'Không gửi được lệnh'); }
      else get(url).then(setLog).catch(() => {});
    } catch { setError('Mất kết nối máy chủ'); }
    setBusy('');
  };
  return (
    <>
      {can && <p>{targets.filter(t => pc || !momentary(t)).map(t => (
        <button key={t} aria-pressed={!!d.telemetry?.[t]} onClick={() => send(t)}
          disabled={!d.online || busy === t || log.some(c => c.target === t && c.status === 'pending')}>
          {momentary(t) ? label(t) : `${d.telemetry?.[t] ? 'Tắt' : 'Bật'} ${NAME[t]}`}
        </button>
      ))}</p>}
      {error && <p role="alert">{error}</p>}
      <ul>{log.map(c => (
        <li key={c._id}>{new Date(c.createdAt).toLocaleTimeString('vi-VN')} {momentary(c.target) ? '' : c.state ? 'Bật ' : 'Tắt '}{label(c.target)}: {STATUS[c.status]}{c.attempts > 1 && `, gửi ${c.attempts} lần`}</li>
      ))}</ul>
    </>
  );
}

function Device({ d, event, can, manage, pc }) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    get(`/api/devices/${d._id}/telemetry`).then(setRows).catch(() => {});
  }, [d._id, d.lastSeen]);
  const line = rows.map((r, i) => `${(i / Math.max(rows.length - 1, 1)) * 300},${60 - ((r.temperature + 10) / 70) * 60}`).join(' ');
  return (
    <section className={d.online ? '' : 'off'}>
      <header><h2>{d.name || d._id}{d.room && <small> · {d.room}</small>}</h2><span>{d.online ? 'Trực tuyến' : 'Mất kết nối'}</span></header>
      {!d.telemetry?.tasks && <>
      <p><b>{d.telemetry?.temperature?.toFixed(1) ?? '–'}°C</b><b>{d.telemetry?.humidity?.toFixed(0) ?? '–'}%</b></p>
      <svg viewBox="0 0 300 60" role="img" aria-label="Lịch sử nhiệt độ"><polyline points={line} /></svg>
      </>}
      <Controls d={d} event={event} can={can} pc={pc} />
      {manage && <Settings d={d} />}
      <small>Cập nhật {d.lastSeen ? new Date(d.lastSeen).toLocaleString('vi-VN') : 'chưa có'}</small>
    </section>
  );
}

function App({ me, onLogout }) {
  const [devices, setDevices] = useState({});
  const [live, setLive] = useState(false);
  const [events, setEvents] = useState({});
  const [alertVer, setAlertVer] = useState(0);
  const [search, setSearch] = useState('');
  useEffect(() => {
    const es = new EventSource('/api/stream');
    es.onopen = () => { setLive(true); get('/api/devices').then(l => setDevices(Object.fromEntries(l.map(d => [d._id, d])))).catch(() => setLive(false)); };
    es.onerror = () => { setLive(false); call('/api/auth/me').catch(e => e.status === 401 && onLogout()); };
    es.onmessage = e => { const d = JSON.parse(e.data); setDevices(s => ({ ...s, [d._id]: d })); };
    es.addEventListener('command', e => { const c = JSON.parse(e.data); setEvents(s => ({ ...s, [c.deviceId]: `${c._id}${c.status}${c.attempts}` })); });
    es.addEventListener('alert', () => setAlertVer(v => v + 1));
    return () => es.close();
  }, []);
  const list = Object.values(devices);
  const shown = list.filter(d => `${d._id} ${d.name ?? ''} ${d.room ?? ''}`.toLowerCase().includes(search.toLowerCase()));
  const names = Object.fromEntries(list.map(d => [d._id, d.name]));
  return (
    <main>
      <h1>Trạm điều khiển IoT</h1>
      <p>{me.username} ({me.role}) <button onClick={() => call('/api/auth/logout', 'POST').then(onLogout)}>Đăng xuất</button></p>
      {me.permissions.includes('user:manage') && <Users me={me} />}
      <p role="status">{live ? 'Đang nhận dữ liệu trực tiếp' : 'Đang kết nối lại máy chủ…'}</p>
      {!list.length && <p>Chưa có thiết bị. Thêm thiết bị bằng scripts/add-device.sh rồi cấp nguồn cho ESP32.</p>}
      <Alerts version={alertVer} names={names} canAck={me.permissions.includes('device:command')} />
      {list.length > 0 && <p><input type="search" placeholder="Tìm theo tên, mã, khu vực" value={search} onChange={e => setSearch(e.target.value)} /> {list.filter(d => d.online).length}/{list.length} trực tuyến</p>}
      <div className="grid">{shown.map(d => <Device key={d._id} d={d} event={events[d._id]} can={me.permissions.includes('device:command')} manage={me.permissions.includes('device:manage')} pc={me.permissions.includes('pc:control')} />)}</div>
    </main>
  );
}
function Root() {
  const [me, setMe] = useState();
  useEffect(() => { call('/api/auth/me').then(setMe).catch(() => setMe(null)); }, []);
  if (me === undefined) return <main><p>Đang tải…</p></main>;
  return me ? <App me={me} onLogout={() => setMe(null)} /> : <Login onLogin={setMe} />;
}
createRoot(document.getElementById('root')).render(<Root />);
