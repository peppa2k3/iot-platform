import { useEffect, useMemo, useRef, useState } from 'react';
import { Users, call } from './auth.jsx';
import { Alerts, Settings } from './manage.jsx';
import { chartPoints, mergeCommands, mergeHistory, HISTORY_LIMIT } from './live.js';

const ERR = { device_offline: 'Thiết bị đang mất kết nối', command_pending: 'Lệnh trước chưa xong',
  mqtt_unavailable: 'Máy chủ MQTT gián đoạn', unsupported: 'Chức năng chưa được thiết bị báo hỗ trợ',
  forbidden: 'Bạn không có quyền thực hiện', upgrade_required: 'Thiết bị cần nâng cấp', state_unknown: 'Chưa xác nhận trạng thái đầu ra' };
const STATUS = { pending: 'Đang chờ xác nhận', acked: 'Thiết bị xác nhận thành công', failed: 'Thiết bị báo lỗi',
  timeout: 'Hết thời gian chờ — chưa rõ kết quả', expired: 'Lệnh hết hạn — chưa rõ kết quả',
  interrupted: 'Kết nối gián đoạn — chưa rõ kết quả' };
const NAME = { led: 'Đèn LED', buzzer: 'Còi', relay: 'Relay', fan: 'Quạt', wake: 'Đánh thức PC', lock: 'Khóa màn hình', shutdown: 'Tắt máy' };
const label = t => NAME[t] ?? (t?.startsWith('app:') ? `Mở ${t.slice(4)}` : t);
const momentary = t => /^(wake|lock|shutdown|app:)/.test(t);
const formatTime = date => date ? new Date(date).toLocaleString('vi-VN') : 'chưa có';
const emptyRows = Object.freeze([]);
const parse = e => { try { return JSON.parse(e.data); } catch { return null; } };

// Latest SSE updates are kept in bounded per-device buffers; React render batching
// cannot drop samples or command updates by replacing the last received event.
export function useFleet(onLogout, active = true) {
  const [state, setState] = useState({ devices: {}, history: {}, commands: {}, live: false, epoch: 0, alertVer: 0 });
  useEffect(() => {
    if (!active) return;
    let disposed = false, syncing = null, retry = null, checking = false, connected = false;
    let changedSinceSnapshot = new Map();
    const es = new EventSource('/api/stream');
    const clearSync = () => { clearTimeout(retry); syncing?.abort(); syncing = null; };
    const catchUp = async () => {
      clearSync();
      if (disposed || !connected) return;
      const controller = new AbortController();
      syncing = controller;
      changedSinceSnapshot = new Map();
      setState(s => ({ ...s, live: false }));
      try {
        const list = await call('/api/devices', 'GET', undefined, { signal: controller.signal });
        if (disposed || controller.signal.aborted || syncing !== controller) return;
        const devices = Object.fromEntries(list.map(d => [d._id, d]));
        for (const [id, d] of changedSinceSnapshot) devices[id] = d;
        setState(s => ({ ...s, devices, live: true, epoch: s.epoch + 1, alertVer: s.alertVer + 1 }));
      } catch (err) {
        if (disposed || controller.signal.aborted || syncing !== controller) return;
        if (err.status === 401) onLogout();
        else retry = setTimeout(catchUp, 3000);
      } finally {
        if (syncing === controller) syncing = null;
      }
    };
    es.onopen = () => { if (!disposed) { connected = true; catchUp(); } };
    es.onerror = () => {
      if (disposed) return;
      connected = false;
      clearSync();
      setState(s => ({ ...s, live: false }));
      if (!checking) {
        checking = true;
        call('/api/auth/me').catch(e => { if (!disposed && e.status === 401) onLogout(); })
          .finally(() => { checking = false; });
      }
    };
    es.onmessage = e => {
      if (disposed) return;
      const d = parse(e);
      if (typeof d?._id !== 'string') return;
      if (syncing) changedSinceSnapshot.set(d._id, d);
      setState(s => ({ ...s, devices: { ...s.devices, [d._id]: d } }));
    };
    es.addEventListener('telemetry', e => {
      const r = parse(e);
      if (disposed || typeof r?.deviceId !== 'string') return;
      setState(s => ({ ...s, history: { ...s.history, [r.deviceId]: mergeHistory(s.history[r.deviceId], [r]) } }));
    });
    es.addEventListener('command', e => {
      const c = parse(e);
      if (disposed || typeof c?.deviceId !== 'string') return;
      setState(s => ({ ...s, commands: { ...s.commands, [c.deviceId]: mergeCommands(s.commands[c.deviceId], [c]) } }));
    });
    es.addEventListener('alert', () => { if (!disposed) setState(s => ({ ...s, alertVer: s.alertVer + 1 })); });
    return () => { disposed = true; connected = false; clearSync(); es.close(); };
  }, [onLogout, active]);
  return state;
}

export function useHistory(deviceId, incoming = emptyRows, epoch, minutes = null, enabled = true) {
  const [snapshot, setSnapshot] = useState({ key: null, rows: [], loading: true, error: false });
  const [retry, setRetry] = useState(0);
  const key = `${deviceId}/${minutes ?? 'latest'}`;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setSnapshot(s => ({ key, rows: s.key === key ? s.rows : [], loading: true, error: false }));
    const query = new URLSearchParams({ limit: String(HISTORY_LIMIT) });
    if (minutes != null) query.set('minutes', String(minutes));
    call(`/api/devices/${encodeURIComponent(deviceId)}/telemetry?${query}`, 'GET', undefined, { signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) setSnapshot({ key, rows, loading: false, error: false }); })
      .catch(() => {
        if (!controller.signal.aborted) setSnapshot(s => ({ ...s, key, loading: false, error: true }));
      });
    return () => controller.abort();
  }, [deviceId, epoch, key, minutes, enabled, retry]);
  const since = minutes == null ? -Infinity : Date.now() - minutes * 60000;
  const rows = useMemo(() => mergeHistory(snapshot.key === key ? snapshot.rows : [], incoming,
    HISTORY_LIMIT, since), [snapshot, key, incoming, since]);
  return { rows, loading: snapshot.key !== key || snapshot.loading, error: snapshot.key === key && snapshot.error,
    reload: () => setRetry(r => r + 1) };
}

function Controls({ d, events = emptyRows, epoch, live, can, pc }) {
  const targets = d.telemetry?.tasks ?? ['led', 'buzzer', 'relay', 'fan', 'wake']
    .filter(t => t === 'wake' ? d.telemetry?.wake === true : typeof d.telemetry?.[t] === 'boolean');
  const [snapshot, setSnapshot] = useState([]);
  const [error, setError] = useState('');
  const [readyKey, setReadyKey] = useState(null);
  const [busy, setBusy] = useState('');
  const [refresh, setRefresh] = useState(0);
  const sending = useRef(false);
  const mounted = useRef(false);
  const url = `/api/devices/${encodeURIComponent(d._id)}/commands`;
  const requestKey = `${url}/${epoch}/${refresh}`;
  const ready = readyKey === requestKey;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    setReadyKey(null);
    call(url, 'GET', undefined, { signal: controller.signal })
      .then(rows => {
        if (!controller.signal.aborted) { setSnapshot(rows); setReadyKey(requestKey); }
      }).catch(() => { if (!controller.signal.aborted) setReadyKey(null); });
    return () => controller.abort();
  }, [url, requestKey]);
  const log = useMemo(() => mergeCommands(snapshot, events), [snapshot, events]);
  const allowed = live && d.online && d.protocolVersion === 2 && d.controlReady === true && ready && !busy;
  const send = async target => {
    if (!allowed || sending.current || !targets.includes(target) || log.some(c => c.target === target && c.status === 'pending')) return;
    if (target === 'shutdown' && !window.confirm(`Tắt máy ${d.name || d._id}?`)) return;
    sending.current = true;
    setBusy(target); setError('');
    try {
      const command = await call(url, 'POST', { target, state: momentary(target) || !d.telemetry?.[target] });
      if (mounted.current) setSnapshot(c => mergeCommands(c, [command]));
    } catch (err) {
      if (mounted.current) {
        setError(err.status ? ERR[err.message] ?? 'Không gửi được lệnh' :
          'Mất kết nối. Chưa rõ lệnh đã được gửi hay chưa; kiểm tra nhật ký trước khi thử lại.');
        setReadyKey(null);
        setRefresh(r => r + 1);
      }
    } finally {
      sending.current = false;
      if (mounted.current) setBusy('');
    }
  };
  return (
    <>
      {can && d.protocolVersion !== 2 && <small>Thiết bị cũ: chỉ giám sát; cần nâng cấp để điều khiển.</small>}
      {can && d.protocolVersion === 2 && d.controlReady !== true && <small>Chưa xác nhận trạng thái đầu ra; tạm khóa điều khiển.</small>}
      {can && d.protocolVersion === 2 && <p className="controls">{targets.filter(t => pc || !momentary(t)).map(t => (
        <button key={t} aria-pressed={momentary(t) ? undefined : d.telemetry?.[t] === true}
          onClick={() => send(t)} disabled={!allowed || log.some(c => c.target === t && c.status === 'pending')}>
          {momentary(t) ? label(t) : `${d.telemetry?.[t] ? 'Tắt' : 'Bật'} ${NAME[t]}`}
        </button>
      ))}</p>}
      {!ready && <small>Chưa đồng bộ nhật ký lệnh. <button type="button" onClick={() => setRefresh(r => r + 1)}>Tải lại</button></small>}
      {error && <p role="alert">{error}</p>}
      <ul aria-label="Nhật ký lệnh">{log.map(c => (
        <li key={c._id}>{new Date(c.createdAt).toLocaleTimeString('vi-VN')} {momentary(c.target) ? '' : c.state ? 'Bật ' : 'Tắt '}{label(c.target)}: {STATUS[c.status] ?? 'Chưa xác định'}{c.attempts > 1 && `, gửi ${c.attempts} lần`}</li>
      ))}</ul>
    </>
  );
}

function Sensor({ d, incoming, epoch, live }) {
  const h = useHistory(d._id, incoming, epoch);
  const fresh = live && d.online && d.sensorState === 'ok' && d.sensorReady === true;
  const value = (name, digits) => fresh && Number.isFinite(d.telemetry?.[name]) ? d.telemetry[name].toFixed(digits) : '–';
  const line = chartPoints(h.rows, 'temperature');
  return <>
    <p><b>{value('temperature', 1)}°C</b><b>{value('humidity', 0)}%</b></p>
    <small>{fresh ? 'Cảm biến hoạt động' : d.sensorState === 'error' && live && d.online ? 'Lỗi cảm biến' : 'Chưa có dữ liệu cảm biến trực tiếp'}</small>
    {h.rows.length > 0 && <>
      <svg viewBox="0 0 300 72" role="img" aria-label="Lịch sử nhiệt độ">{h.rows.length === 1
        ? <circle cx="150" cy="36" r="3" fill="currentColor" /> : <polyline points={line} />}</svg>
      <small>Lịch sử {h.rows.length} mẫu · mẫu cuối: {formatTime(h.rows.at(-1).ts)}</small>
    </>}
    {h.loading && <p role="status">Đang tải lịch sử…</p>}
    {h.error && <p role="alert">Không tải được lịch sử. <button onClick={h.reload}>Tải lại</button></p>}
    {!h.loading && !h.error && !h.rows.length && <small>Chưa có lịch sử đo.</small>}
  </>;
}

function Device({ d, incoming, events, epoch, live, can, manage, pc }) {
  return (
    <section aria-label={d.name || d._id} className={live && d.online ? '' : 'off'}>
      <header><h2>{d.name || d._id}{d.room && <small> · {d.room}</small>}</h2>
        <span>{!live ? 'Chưa xác minh' : d.online ? 'Trực tuyến' : 'Mất kết nối'}</span></header>
      {!Array.isArray(d.telemetry?.tasks) && <Sensor d={d} incoming={incoming} epoch={epoch} live={live} />}
      <Controls d={d} events={events} epoch={epoch} live={live} can={can} pc={pc} />
      {manage && <Settings d={d} />}
      <small>Tín hiệu cuối: {formatTime(d.lastSeen)}</small>
    </section>
  );
}

export function App({ me, onLogout }) {
  const { devices, history, commands, epoch, live, alertVer } = useFleet(onLogout);
  const [search, setSearch] = useState('');
  const list = Object.values(devices);
  const shown = list.filter(d => `${d._id} ${d.name ?? ''} ${d.room ?? ''}`.toLowerCase().includes(search.toLowerCase()));
  const names = Object.fromEntries(list.map(d => [d._id, d.name]));
  return (
    <main>
      <h1>Trạm điều khiển IoT</h1>
      <p>{me.username} ({me.role}) <button onClick={() => call('/api/auth/logout', 'POST').then(onLogout)}>Đăng xuất</button></p>
      {me.permissions.includes('user:manage') && <Users me={me} />}
      <p role="status">{live ? 'Đang nhận dữ liệu trực tiếp' : 'Đang kết nối lại máy chủ…'}</p>
      {!list.length && (live ? <p>Chưa có thiết bị. Thêm thiết bị bằng scripts/add-device.sh rồi cấp nguồn cho ESP32.</p> : <p>Đang tải danh sách thiết bị.</p>)}
      <Alerts version={alertVer} names={names} canAck={live && me.permissions.includes('device:command')} />
      {list.length > 0 && <p><input aria-label="Tìm thiết bị" type="search" placeholder="Tìm theo tên, mã, khu vực" value={search} onChange={e => setSearch(e.target.value)} /> {live ? `${list.filter(d => d.online).length}/${list.length} trực tuyến` : 'Chưa xác minh kết nối'}</p>}
      <div className="grid">{shown.map(d => <Device key={d._id} d={d} incoming={history[d._id]} events={commands[d._id]} epoch={epoch} live={live} can={me.permissions.includes('device:command')} manage={me.permissions.includes('device:manage')} pc={me.permissions.includes('pc:control')} />)}</div>
      {list.length > 0 && !shown.length && <p>Không tìm thấy thiết bị phù hợp.</p>}
    </main>
  );
}
