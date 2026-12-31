import {useState} from 'react';
import {actionName} from './profiles.jsx';
import {normalize} from './live.js';

const events = {
  'alert.ack':'Xác nhận đã xem', 'device.profile':'Đổi hồ sơ', 'device.update':'Cài đặt thiết bị',
  'device.metadata':'Cập nhật thiết bị', 'device.credential.register':'Đăng ký thiết bị',
  'device.credential.rotate':'Đổi mật khẩu thiết bị', 'device.credential.revoke':'Thu hồi quyền',
  'device.credential.unconfirmed':'Thay đổi quyền chưa xác minh',
  'user.logout_all':'Đăng xuất mọi phiên', 'owner.password_change':'Đổi mật khẩu chủ hệ thống',
  'user.create':'Tạo tài khoản', 'user.password_reset':'Đặt lại mật khẩu', 'user.update':'Sửa tài khoản',
};
const outcomes = {
  accept:'Đã tiếp nhận', acked:'Thành công', failed:'Thất bại', timeout:'Hết thời gian',
  expired:'Hết hạn', interrupted:'Gián đoạn'
};

export function auditRows(entries) {
  const starts = new Map();
  const paired = new Set();
  const key = a => JSON.stringify([a.commandId,a.subject,a.actor,a.target]);
  for (const a of entries) {
    if (a.commandId && a.action==='command.accept') starts.set(key(a),a);
  }
  const rows = entries.map(a=>{
    if (!a.action.startsWith('command.')) {
      return {...a,event:events[a.action] ?? a.action,status:a.action.endsWith('.unconfirmed')?'Chưa xác minh':'Đã ghi nhận'};
    }
    const phase = a.action.slice(8);
    const start = a.commandId && starts.get(key(a));
    let status = outcomes[phase] ?? phase;
    if (start && phase!=='accept' && outcomes[phase]) {
      paired.add(start);
      const ms = Date.parse(a.at)-Date.parse(start.at);
      if (ms>=0) status+=' · '+(ms<1000?'< 1':Math.round(ms/1000))+' giây';
    }
    return {...a,event:actionName(a.target),status};
  });
  return rows.filter((_,i)=>!paired.has(entries[i]));
}

// Group only resolved outages in the retrieved window. Preserve individual acknowledgements.
export function alertGroups(entries, now=Date.now()) {
  const groups=[], outages=new Map();
  for (const a of entries) {
    const age=now-Date.parse(a.openedAt);
    const eligible=a.open===false && a.type==='offline' && age>=0 && age<86400000;
    if (eligible && outages.has(a.deviceId)) {
      outages.get(a.deviceId).push(a);
    } else {
      const group=[a];
      groups.push(group);
      if (eligible) outages.set(a.deviceId,group);
    }
  }
  return groups;
}

const columns=['Thời gian','Thiết bị / đối tượng','Sự kiện','Trạng thái','Người thực hiện'];
const pageSize=5;
export function ActivityTable({label,rows}) {
  const [index,setIndex]=useState(0);
  const pages=Math.ceil(rows.length/pageSize);
  const page=Math.max(0,Math.min(index,pages-1));
  if (!rows.length) return <p>Chưa có nội dung.</p>;
  return <>
    <div className="activity-scroll">
      <table aria-label={label}>
        <thead><tr>{columns.map(c=><th scope="col" key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.slice(page*pageSize,(page+1)*pageSize).map(r=>{
          const date=new Date(r.at);
          const stamp=<time dateTime={r.at}>{date.toLocaleTimeString('vi-VN')} <small>{date.toLocaleDateString('vi-VN')}</small></time>;
          return <tr key={r._id}>{[stamp,r.subject,r.event,r.status,r.actor||'—'].map((cell,i)=>
            <td key={columns[i]} data-label={columns[i]}><div>{cell}</div></td>)}</tr>;
        })}</tbody>
      </table>
    </div>
    {pages>1&&<div className="pager">
      <button disabled={!page} onClick={()=>setIndex(page-1)}>Trang trước</button>
      <small aria-live="polite">{page+1} / {pages}</small>
      <button disabled={page+1===pages} onClick={()=>setIndex(page+1)}>Trang sau</button>
    </div>}
  </>;
}

export function AuditPanel({entries,retry}) {
  const [query,setQuery]=useState('');
  const rows=auditRows(entries??[]).filter(a=>
    normalize([a.actor,a.subject,a.event,a.status,a.action,a.target].join(' ')).includes(normalize(query)));
  return <section className="activity">
    <div className="section-heading"><h2>Nhật ký quản trị gần đây</h2>
      <input type="search" aria-label="Lọc nhật ký" placeholder="Thiết bị, người gửi, kết quả…" value={query} onChange={e=>setQuery(e.target.value)}/>
    </div>
    {entries===undefined?<p role="status">Đang tải nhật ký…</p>:entries===null?
      <p role="alert">Chưa tải được nhật ký. <button onClick={retry}>Thử lại</button></p>:
      <><small>Gộp các bước cùng mã lệnh trong {entries.length} bản ghi gần nhất.</small>
      <ActivityTable key={query} label="Nhật ký quản trị" rows={rows}/></>}
  </section>;
}
