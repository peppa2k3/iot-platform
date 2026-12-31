import {useBroker,relativeTime} from './connection.js';
import {MediaPanel} from './media.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { call } from './auth.jsx';
import { Alerts, Settings } from './manage.jsx';
import { OwnerManagement, canManageOwner } from './owner.jsx';
import { fleetFilter, mergeCommands, mergeHistory, HISTORY_LIMIT } from './live.js';
import { typeName,ProfileInfo,ServiceState,ServiceControls,commandText } from './profiles.jsx';
import { FILTERS, FleetSummary, HistoryChart } from './overview.jsx';

const ERR = { duplicate_request:'Yêu cầu này đã gửi.',session_changed:'Phiên thiết bị đã đổi. Hãy đồng bộ lại.', device_offline: 'Thiết bị đang mất kết nối', command_pending: 'Lệnh trước chưa xong',
  mqtt_unavailable: 'Máy chủ MQTT gián đoạn', unsupported: 'Chức năng chưa được thiết bị báo hỗ trợ',
  forbidden: 'Bạn không có quyền thực hiện', upgrade_required: 'Thiết bị cần nâng cấp', state_unknown: 'Chưa xác nhận trạng thái đầu ra' };
const STATUS = { pending: 'Đang chờ xác nhận', acked: 'Đã xác nhận', failed: 'Thiết bị báo lỗi',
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
        setState(s => ({ ...s, devices, history:Object.fromEntries(Object.entries(s.history).filter(([id])=>id in devices)),commands:Object.fromEntries(Object.entries(s.commands).filter(([id])=>id in devices)), live: true, epoch: s.epoch + 1, alertVer: s.alertVer + 1 }));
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
    es.addEventListener('registry',()=>{if(!disposed)catchUp();});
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
  const v3=d.protocolVersion===3;
  const targets = v3?(d.availableActions??[]):d.telemetry?.tasks ?? ['led', 'buzzer', 'relay', 'fan', 'wake']
    .filter(t => t === 'wake' ? d.telemetry?.wake === true : typeof d.telemetry?.[t] === 'boolean');
  const [snapshot, setSnapshot] = useState([]);
  const [error, setError] = useState('');
  const [logFailed,setLogFailed]=useState(false);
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
    setReadyKey(null);setLogFailed(false);
    call(url, 'GET', undefined, { signal: controller.signal })
      .then(rows => {
        if (!controller.signal.aborted) { setSnapshot(rows); setReadyKey(requestKey); }
      }).catch(() => { if (!controller.signal.aborted) setLogFailed(true); });
    return () => controller.abort();
  }, [url, requestKey]);
  const log = useMemo(() => mergeCommands(snapshot, events), [snapshot, events]);
  const latest=log.find(c=>c.status==='pending')??log[0];
  const describe=c=>{
    const command=c.action?commandText(c):(momentary(c.target)?'':c.state?'Bật ':'Tắt ')+label(c.target);
    const result=c.target==='wake'&&c.status==='acked'?'Đã gửi lệnh, chưa xác minh PC':STATUS[c.status]??'Chưa xác định';
    return command+' · '+result;
  };
  const allowed = can && live && d.online && (v3 || d.protocolVersion === 2) && d.controlReady === true && ready && !busy;
  const send = async (target,params) => {
    if (!allowed || sending.current || !targets.includes(target) || log.some(c => c.target === (v3?target.split('.')[0]:target) && c.status === 'pending')) return;
    const risk = target==='shutdown'?'Tắt máy':target==='lock'?'Khóa màn hình':
      (target==='relay.set'&&params?.state)||(target==='relay'&&!d.telemetry?.relay)?'Bật relay':null;
    if (risk && !window.confirm(risk+' trên '+(d.name||d._id)+' ('+d._id+')?')) return;
    sending.current = true;
    setBusy(target); setError('');
    try {
      const body=v3?{action:target,params,bootId:d.bootId,requestId:crypto.randomUUID()}:
        {target,state:momentary(target)||!d.telemetry?.[target]};
      const command = await call(url, 'POST', body);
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
      {!can&&<small>Chỉ xem · Tài khoản không có quyền điều khiển.</small>}
      {can && live && d.online && d.reportReady && v3 && d.compatibility==='matched' && <ServiceControls d={d} allowed={allowed} send={send} log={log}/>}
      {can && !v3 && d.lifecycle!=='pending' && d.protocolVersion !== 2 && <small>Thiết bị cũ: chỉ giám sát; cần nâng cấp để điều khiển.</small>}
      {can && !d.binding && d.protocolVersion === 2 && d.controlReady !== true && <small>Chưa xác nhận trạng thái đầu ra; tạm khóa điều khiển.</small>}
      {can && !d.binding && d.protocolVersion === 2 && <p className="controls">{targets.filter(t => pc || !momentary(t)).map(t => (
        <button key={t} aria-pressed={momentary(t) ? undefined : d.telemetry?.[t] === true}
          onClick={() => send(t)} disabled={!allowed || log.some(c => c.target === t && c.status === 'pending')}>
          {momentary(t) ? label(t) : `${d.telemetry?.[t] ? 'Tắt' : 'Bật'} ${NAME[t]}`}
        </button>
      ))}</p>}
      {!ready&&!logFailed&&<small>Đang tải nhật ký…</small>}
      {!ready&&logFailed && <small>Chưa đồng bộ nhật ký lệnh. <button type="button" onClick={() => setRefresh(r => r + 1)}>Tải lại</button></small>}
      {error && <p role="alert">{error}</p>}
      {busy&&<p role="status">Đang gửi lệnh…</p>}
      {latest&&<details className="command-log">
        <summary><small>Nhật ký ({log.length}) · </small><span aria-live="polite">{describe(latest)}</span></summary>
        <small>{formatTime(latest.createdAt)} · {latest.user||'—'}{latest.attempts>1&&', gửi '+latest.attempts+' lần'}</small>
        <ul aria-label="Nhật ký lệnh">{log.filter(c=>c._id!==latest._id).map(c => (
          <li key={c._id}><small>{formatTime(c.createdAt)} · {c.user||'—'}</small>
            {describe(c)}{c.attempts>1&&', gửi '+c.attempts+' lần'}</li>
        ))}</ul>
      </details>}
    </>
  );
}

function Sensor({ d, incoming, epoch, live, children }) {
  const [minutes, setMinutes] = useState(60);
  const h = useHistory(d._id, incoming, epoch, minutes);
  const fresh = live && d.online && d.sensorState === 'ok' && d.sensorReady === true;
  const value = (name, digits) => fresh && Number.isFinite(d.telemetry?.[name]) ? d.telemetry[name].toFixed(digits) : '–';
  return <>
    <div className="reading-grid">
      <div><span>Nhiệt độ hiện tại</span><b>{value('temperature', 1)}<small>°C</small></b></div>
      <div><span>Độ ẩm hiện tại</span><b>{value('humidity', 0)}<small>%</small></b></div>
    </div>
    <div className="sensor-health">
      <span className={`status-pill ${fresh?'good':d.sensorState==='error'&&live&&d.online?'bad':'muted'}`}>
        {fresh ? 'Cảm biến hoạt động' : d.sensorState === 'error' && live && d.online ? 'Lỗi cảm biến' : 'Chưa có dữ liệu cảm biến trực tiếp'}
      </span>
      <small>Đo hợp lệ cuối: {formatTime(d.lastTelemetryAt)}</small>
    </div>
    {children}
    <details className="history-panel">
      <summary>Lịch sử cảm biến</summary>
      <label className="range-control">Khoảng thời gian <select aria-label="Khoảng thời gian" value={minutes}
        onChange={e=>setMinutes(Number(e.target.value))}>
        <option value={15}>15 phút</option><option value={60}>1 giờ</option><option value={360}>6 giờ</option>
        <option value={1440}>24 giờ</option><option value={10080}>7 ngày</option><option value={43200}>30 ngày</option>
      </select></label>
      {h.loading && <p role="status">Đang tải lịch sử…</p>}
      {h.error && <p role="alert">Không tải được lịch sử. <button onClick={h.reload}>Tải lại</button></p>}
      {h.rows.length > 0 && <>
        <small>Lịch sử {h.rows.length} mẫu · mẫu cuối: {formatTime(h.rows.at(-1).ts)}</small>
        {h.rows.length===HISTORY_LIMIT && <p className="data-note">Đang hiển thị tối đa 500 mẫu mới nhất trong khoảng này. Dữ liệu cũ hơn chưa được hiển thị.</p>}
        {h.error && <small>Dữ liệu đang hiển thị có thể chưa đầy đủ.</small>}
        <HistoryChart rows={h.rows} metric="temperature"/>
        <HistoryChart rows={h.rows} metric="humidity"/>
        <small>Đường đứt tại khoảng gián đoạn trên 1 phút; thống kê tính trên mẫu đang hiển thị.</small>
      </>}
      {!h.loading && !h.error && !h.rows.length && <small>Chưa có lịch sử đo trong khoảng này.</small>}
    </details>
  </>;
}

function Device({ d, incoming, events, epoch, live, can, manage, pc, now }) {
  const controls = <Controls key={d.protocolVersion===3?d.bootId:d.protocolVersion} d={d} events={events} epoch={epoch} live={live} can={can} pc={pc} />;
  return (
    <section aria-label={d.name || d._id} className={live && d.online ? '' : 'off'}>
      <header><div><h2>{d.name || d._id}</h2><small>{d.location || d.room || 'Chưa gán khu vực'} · {d.group?d.group+' · ':''}{d._id}</small></div>
        <span className={`status-pill ${!live||d.lifecycle==='pending'?'muted':d.online?'good':'bad'}`}>{!live ? 'Chưa xác minh' : d.lifecycle==='pending' ? 'Chờ kết nối lần đầu' : d.online ? 'Trực tuyến' : 'Mất kết nối'}</span></header>
      {d.deviceType&&<ProfileInfo d={d} live={live}/>}
      {d.lifecycle==='pending'?<p className="data-note">Đang chờ tín hiệu đầu tiên. Điều khiển sẽ mở sau khi xác minh thiết bị.</p>:
        (d.deviceType?d.deviceType==='environment':!Array.isArray(d.telemetry?.tasks))?
        <Sensor d={d} incoming={incoming} epoch={epoch} live={live}>
          {d.protocolVersion===3&&<ServiceState d={d} live={live}/>}{controls}
        </Sensor>:<><ServiceState d={d} live={live}/>{controls}</>}
      {manage && d.lifecycle!=='pending' && <Settings d={d} />}
      {d.lifecycle!=='pending'&&<footer className="device-footer">
        <small title={formatTime(d.lastSeen)}>{relativeTime(d.lastSeen,now)}</small>
        {(!live||!d.online)&&<small>Điều khiển đã khóa</small>}
      </footer>}
    </section>
  );
}

export function App({ me, onLogout }) {
  const [page,setPage]=useState('dashboard');
  const isOwner=canManageOwner(me);
  const { devices, history, commands, epoch, live:server, alertVer } = useFleet(onLogout);
  const broker=useBroker(server,me.demo,epoch);
  const live=server&&broker===true;
  const [openAlerts,setOpenAlerts]=useState(0);
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),30000);
    return ()=>clearInterval(timer);
  },[]);
  const [search, setSearch] = useState('');
  const [room, setRoom] = useState('');
  const [health, setHealth] = useState('all');
  const list = Object.values(devices);
  const [kind,setKind]=useState('all');
  const kinds=[...new Set(list.map(d=>d.deviceType).filter(Boolean))];
  const shown = fleetFilter(list, { search, room, health, live }).filter(d=>kind==='all'||kind===d.deviceType);
  const rooms = [...new Set(list.map(d=>d.room).filter(room=>room?.trim()))].sort((a,b)=>a.localeCompare(b,'vi'));
  const names = Object.fromEntries(list.map(d => [d._id, d.name]));
  const reset = () => { setSearch(''); setRoom(''); setHealth('all'); setKind('all'); };
  return (
    <main className="dashboard">
      <div className="topbar">
        <h1>Trạm điều khiển IoT</h1>
        <div className="account"><span>{me.username} <small>({({admin:'Quản trị',operator:'Vận hành',viewer:'Chỉ xem'})[me.role]??me.role})</small></span>{!me.demo&&<button title="Đăng xuất tất cả phiên của tài khoản" onClick={()=>call('/api/auth/logout','POST').then(onLogout)}>Đăng xuất</button>}</div>
      </div>
      {isOwner&&<nav aria-label="Điều hướng" className="owner-nav">
        <button aria-current={page==='dashboard'?'page':undefined} onClick={()=>setPage('dashboard')}>Giám sát</button>
        <button aria-current={page==='owner'?'page':undefined} onClick={()=>setPage('owner')}>Quản lý thiết bị</button>
        <button aria-current={page==='media'?'page':undefined} onClick={()=>setPage('media')}>Âm thanh &amp; tệp</button>
      </nav>}
      {!me.demo&&<div className={`connection-banner ${live?'connected':'disconnected'}`} role="status">
        <span className="connection-dot"/>{server?'Máy chủ đã kết nối':'Đang kết nối lại máy chủ…'}
        <span>{broker===true?'MQTT hoạt động':broker===false?'Mất kết nối MQTT':'MQTT chưa xác minh'}</span>
        {!live&&<small>Tạm khóa điều khiển</small>}
        {page==='dashboard'&&openAlerts>0&&<a href="#alerts">{openAlerts} cảnh báo đang xảy ra ↓</a>}
      </div>}
      {isOwner&&page==='media'?<MediaPanel devices={list} commands={commands} live={live}/>:isOwner&&page==='owner'?<OwnerManagement live={live} me={me} onLogout={onLogout}/>:<>
      {me.demo&&<aside className="demo-banner" aria-label="Chế độ demo"><strong>DEMO · CHỈ ĐỌC</strong><span>Dữ liệu hoàn toàn giả lập. Không có tài khoản thật, không kết nối hay điều khiển thiết bị thật. Số liệu mẫu cập nhật mỗi 5 giây.</span></aside>}
      {!list.length && (server ? <p>Chưa có thiết bị. Chủ hệ thống có thể đăng ký trong mục Quản lý thiết bị.</p> : <p>Đang tải danh sách thiết bị.</p>)}
      <FleetSummary list={list} live={live} health={health} onHealth={setHealth}/>

      {list.length > 0 && <details className="filter-panel">
        <summary>Tìm và lọc thiết bị {Boolean(search||room||health!=='all'||kind!=='all')&&'· Đang lọc'}</summary>
        <div className="toolbar">
        <div><label htmlFor="device-search">Tìm thiết bị</label><input id="device-search" type="search" placeholder="Tên, mã, khu vực, nhóm (không cần dấu)" value={search} onChange={e=>setSearch(e.target.value)} /></div>
        {(kinds.length>0||kind!=='all')&&<div><label htmlFor="profile-filter">Loại thiết bị</label>
          <select id="profile-filter" value={kind} onChange={e=>setKind(e.target.value)}>
            <option value="all">Tất cả loại</option>
            {[...new Set([...kinds,...(kind!=='all'?[kind]:[])])].map(k=><option key={k} value={k}>{typeName(k)}</option>)}
          </select></div>}
        <div><label htmlFor="room-filter">Khu vực</label><select id="room-filter" value={room} onChange={e=>setRoom(e.target.value)}>
          <option value="">Tất cả khu vực</option>{rooms.map(r=><option key={r} value={`assigned:${r}`}>{r}</option>)}
          <option value="unassigned">Chưa gán khu vực</option>
        </select></div>
        <div><label htmlFor="health-filter">Trạng thái</label><select id="health-filter" value={health} onChange={e=>setHealth(e.target.value)}>
          {Object.entries(FILTERS).map(([key,label])=><option key={key} value={key} disabled={!live&&key!=='all'}>{label}</option>)}
        </select></div>
        <button onClick={reset}>Xóa lọc</button>
      </div></details>}
      <div className="section-heading"><h2>Thiết bị</h2><small aria-live="polite">{shown.length}/{list.length} thiết bị hiển thị</small></div>
      <div className="grid">{shown.map(d => <Device now={now} key={d._id} d={d} incoming={history[d._id]} events={commands[d._id]} epoch={epoch} live={live} can={me.permissions.includes('device:command')} manage={me.permissions.includes('device:manage')} pc={me.permissions.includes('pc:control')} />)}</div>
      {list.length > 0 && !shown.length && <p className="empty-state">{!live&&health!=='all'?'Chưa xác minh trạng thái kết nối. Xóa lọc để xem thiết bị đã nhận.':'Không tìm thấy thiết bị phù hợp.'} <button onClick={reset}>Xóa lọc</button></p>}
      <Alerts onCount={setOpenAlerts} version={alertVer} names={names} canAck={server&&me.permissions.includes('device:command')} />
      </>}
    </main>
  );
}
