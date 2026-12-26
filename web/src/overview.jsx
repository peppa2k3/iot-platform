import { useId } from 'react';
import { chartModel } from './live.js';

const metricInfo = { temperature: { title: 'Nhiệt độ', unit: '°C', digits: 1 }, humidity: {title:'Độ ẩm',unit:'%',digits:1} };
const shortTime = date => new Date(date).toLocaleString('vi-VN',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});

export function HistoryChart({ rows, metric }) {
  const id = useId();
  const {title,unit,digits} = metricInfo[metric];
  const model = chartModel(rows, metric);
  if (!model) return null;
  const fmt = number => number.toFixed(digits);
  return <figure className={`metric-chart ${metric}`}>
    <figcaption><strong>{title}</strong><small>{unit} · theo thời điểm máy chủ nhận mẫu</small></figcaption>
    <svg viewBox="0 0 310 96" role="img" aria-labelledby={id}>
      <title id={id}>{`Biểu đồ lịch sử ${title.toLowerCase()}, ${rows.length} mẫu, thấp nhất ${fmt(model.min)}${unit}, cao nhất ${fmt(model.max)}${unit}`}</title>
      {[8,41,74].map((y,i)=><g key={y}>
        <line className="chart-grid" x1="36" y1={y} x2="300" y2={y} />
        <text y={y+3} textAnchor="end" x="31">{fmt(model.hi - (model.hi-model.lo)*i/2)}</text>
      </g>)}
      {model.groups.map((points,index)=>points.length===1
        ? <circle key={index} cx={points[0][0]} cy={points[0][1]} r="2.5" className="sample-dot"/>
        : <polyline key={index} points={points.map(p=>p.join(',')).join(' ')}/>)}
    </svg>
    <div className="chart-timestamps"><span>{shortTime(model.first)}</span><span>{shortTime(model.last)}</span></div>
    <dl className="metric-stats">
      { [['Thấp nhất',model.min], ['Trung bình mẫu',model.average],['Cao nhất',model.max]].map(([key,v])=>
        <div key={key}><dt>{key}</dt><dd>{fmt(v)}{unit}</dd></div>) }
    </dl>
  </figure>;
}

export const FILTERS = { all:'Tất cả',online:'Trực tuyến',offline:'Mất kết nối',pending:'Chờ kết nối',sensor:'Lỗi cảm biến' };
export function FleetSummary({ list, live, health, onHealth }) {
  const connected = list.filter(d=>d.online===true);
  const pending=list.filter(d=>d.lifecycle==='pending').length;
  const counts = { all:list.length, online:connected.length,offline:list.filter(d=>d.online!==true&&d.lifecycle!=='pending').length,pending,
    sensor:connected.filter(d=>d.sensorState==='error').length };
  return <section className="summary" aria-label="Tổng quan thiết bị">
    {Object.entries(FILTERS).map(([key,label])=><button key={key} type="button" className={`fleet-tile tile-${key}`}
      disabled={!live && key!=='all'} aria-pressed={health===key} onClick={()=>onHealth(key)}>
      <span>{label}</span><strong>{live || key==='all' ? counts[key] : '—'}</strong>
      <small>{key==='sensor'?'Có kết nối, lỗi đo':key==='offline'?'Cần kiểm tra kết nối':key==='online'?'Có tín hiệu gần đây':key==='pending'?'Chưa nhận tín hiệu lần đầu':'Tổng thiết bị đã nhận'}</small>
    </button>)}
  </section>;
}
