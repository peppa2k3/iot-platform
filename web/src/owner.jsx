import { useEffect, useRef, useState } from 'react';
import { call } from './auth.jsx';
import { ProfileFields,ProfileInfo,readProfile } from './profiles.jsx';
import { normalize } from './live.js';
const base='/api/owner/devices';
export const canManageOwner = me => !me.demo && me.role==='admin' && me.permissions?.includes('user:manage');
const time=t=>t&&Number.isFinite(Date.parse(t))?new Date(t).toLocaleString('vi-VN'):'Chưa có';
const states={active:'Đã đăng ký',revoked:'Đã thu hồi',unmanaged:'Chưa quản lý'};
const errors={403:'Bạn không có quyền quản lý.',409:'Mã thiết bị đã tồn tại, đã đạt giới hạn đăng ký hoặc trạng thái đã thay đổi. Hãy đồng bộ lại.',400:'Thông tin không hợp lệ.',503:'Dịch vụ đăng ký chưa sẵn sàng. Đồng bộ lại; nếu mật khẩu chưa được nhận, đổi mật khẩu để cấp mới.',429:'Quá nhiều thao tác; hãy chờ một phút.'};
const errorText=e=>e.message==='device_not_seen'?'Thiết bị chưa gửi tín hiệu của phiên đăng ký; chưa thể xác nhận cài đặt.':errors[e.status]??'Không xác nhận được kết quả từ máy chủ. Tải lại danh sách trước khi thử lại.';
const endpoint=(id,suffix='')=>base+'/'+encodeURIComponent(id)+suffix;

function Fields({item={},disabled=false}) {
  return <div className="owner-form-grid">
    <label>Tên hiển thị<input name="name" maxLength={60} defaultValue={item.name??''} disabled={disabled}/></label>
    <label>Khu vực<input name="location" maxLength={60} defaultValue={item.location??''} disabled={disabled}/></label>
    <label>Nhóm<input name="group" maxLength={60} defaultValue={item.group??''} disabled={disabled}/></label>
  </div>;
}
function Credential({value,onClose}) {
  const [show,setShow]=useState(false);
  const [copied,setCopied]=useState(false);
  return <section className="owner-credential" aria-label="Thông tin MQTT mới">
    <h2>Thông tin MQTT mới · {value.username}</h2>
    <p role="alert">Mật khẩu chỉ được trả về một lần. Hãy lưu vào nơi bảo mật và cấu hình thiết bị trước khi đóng. Không chia sẻ ảnh chụp hoặc mật khẩu này.</p>
    <label>Tài khoản MQTT<input value={value.username} readOnly autoComplete="off"/></label>
    <label>Mật khẩu MQTT (chỉ hiển thị một lần)<input type={show?'text':'password'} value={value.password} readOnly autoComplete="off" spellCheck={false}/></label>
    <div className="owner-actions"><button type="button" onClick={()=>setShow(v=>!v)}>{show?'Ẩn mật khẩu':'Hiện mật khẩu'}</button>
      {navigator.clipboard?.writeText&&<button type="button" onClick={()=>navigator.clipboard.writeText(value.password).then(()=>setCopied(true)).catch(()=>setCopied(false))}>Sao chép mật khẩu</button>}
      <button type="button" onClick={onClose}>Đã lưu an toàn</button></div>
    {copied&&<small role="status">Đã sao chép. Hãy xóa clipboard sau khi dùng.</small>}
  </section>;
}
function Onboarding({data}) {
  if(!data)return null;
  return <section aria-label="Hướng dẫn kết nối">
    <h2>Hướng dẫn kết nối lần đầu</h2>
    <dl className="owner-meta"><div><dt>Máy chủ MQTT TLS</dt><dd>{data.host||'Chưa cấu hình'}</dd></div><div><dt>Cổng</dt><dd>{data.port??'–'}</dd></div><div><dt>Giao thức</dt><dd>{data.protocolVersion===3?'v3 và v2':'v2'}</dd></div><div><dt>Giới hạn thiết bị</dt><dd>{data.maxDevices??'–'}</dd></div></dl>
    {data.caFingerprint&&<><p>SHA-256 CA: <code>{data.caFingerprint}</code></p><a className="owner-link" href="/api/owner/ca" download="iot-ca.crt">Tải chứng chỉ CA công khai</a></>}
    <ol><li>Đăng ký mã thiết bị, lưu thông tin MQTT mới vào nơi bảo mật.</li><li>Đối chiếu SHA-256 CA với nguồn tin cậy, dùng CA công khai và tên máy chủ TLS chính xác để cấu hình firmware. Không bỏ qua kiểm tra chứng chỉ.</li><li>Chọn đúng loại board và nạp firmware theo hướng dẫn trong repository, với đầu ra vật lý được tách khỏi tải.</li><li>Chờ thiết bị gửi tín hiệu kết nối. Thiết bị mới chỉ giám sát cho đến khi được xác minh an toàn.</li></ol>
  </section>;
}
function DeviceCard({d,profiles,busy,available,onRun,onConfirm}) {
  const id=d.deviceId;
  const capabilities=Array.isArray(d.capabilities)?d.capabilities.filter(x=>typeof x==='string'):[];
  return <section aria-label={id} className="owner-device">
    <header><div><h3>{d.name||id}</h3><small>{id}</small></div><span className={`status-pill ${d.enrollment==='active'?'good':d.enrollment==='revoked'?'bad':'muted'}`}>{states[d.enrollment]??'Chưa xác định'}</span></header>
    <dl className="owner-meta"><div><dt>Kết nối</dt><dd>{!available?'Chưa xác minh':d.enrollment==='revoked'?'Đã thu hồi kết nối':d.lifecycle==='pending'?'Chờ kết nối lần đầu':d.online===true?'Trực tuyến':d.online===false?'Mất kết nối':'Chưa xác minh'}</dd></div><div><dt>Tín hiệu cuối</dt><dd>{time(d.lastSeen)}</dd></div><div><dt>Chế độ</dt><dd>{d.commissioned?'Đã hoàn tất cài đặt':'Chưa hoàn tất cài đặt'}</dd></div><div><dt>Khả năng báo cáo</dt><dd>{capabilities.join(', ')||'Chưa xác minh'}</dd></div></dl>
    <ProfileInfo d={d}/>
    {profiles?.length>0&&d.enrollment==='active'&&<details><summary>Hồ sơ và quyền điều khiển</summary>
      <form key={JSON.stringify(d.binding)} onSubmit={e=>{
        e.preventDefault();
        const binding=readProfile(e.currentTarget);
        if(binding&&window.confirm('Áp dụng hồ sơ cho '+id+'? Các lệnh đang chờ sẽ bị ngắt.'))onRun(endpoint(id,'/profile'),'PATCH',binding);
      }}>
        <ProfileFields profiles={profiles} binding={d.binding} disabled={busy||!available} existing/>
        <button disabled={busy||!available}>Áp dụng hồ sơ</button>
      </form>
    </details>}
    <form key={JSON.stringify([d.name,d.location,d.group])} aria-label={'Sửa '+id} onSubmit={e=>{e.preventDefault();const fields=Object.fromEntries(new FormData(e.currentTarget));if(!fields.name?.trim())delete fields.name;onRun(endpoint(id),'PATCH',fields);}}>
      <Fields item={d} disabled={busy||!available}/><button disabled={busy||!available}>Lưu thông tin</button>
    </form>
    {d.enrollment==='revoked'&&<div className="owner-actions"><button disabled={busy||!available} onClick={()=>onConfirm({id,kind:'restore'})}>Cấp lại quyền</button></div>}
    {d.enrollment==='active'&&<div className="owner-actions">
      <button disabled={busy||!available||d.lifecycle==='pending'&&!d.commissioned} onClick={()=>onConfirm({id,kind:'commission',value:!d.commissioned})}>{d.commissioned?'Đánh dấu chưa hoàn tất':'Đánh dấu hoàn tất cài đặt'}</button>
      <button disabled={busy||!available} onClick={()=>onConfirm({id,kind:'rotate'})}>Đổi mật khẩu</button>
      <button disabled={busy||!available} className="owner-danger" onClick={()=>onConfirm({id,kind:'revoke'})}>Thu hồi</button>
    </div>}
  </section>;
}

export function OwnerManagement({me,onLogout}) {
  if(!canManageOwner(me))return <p role="alert">Không có quyền quản lý thiết bị.</p>;
  return <ManagementContent me={me} onLogout={onLogout}/>;
}
function ManagementContent({me,onLogout}){
  const [inventory,setInventory]=useState(null), [onboarding,setOnboarding]=useState(null), [audit,setAudit]=useState(null);
  const [reload,setReload]=useState(0), [error,setError]=useState(''),[note,setNote]=useState(''),[search,setSearch]=useState('');
  const [busy,setBusy]=useState(false),[credentials,setCredentials]=useState(null),[confirmation,setConfirmation]=useState(null);
  const lock=useRef(false),mounted=useRef(false),confirmRef=useRef(null),credentialRef=useRef(null);
  useEffect(()=>{if(confirmation)confirmRef.current?.focus();},[confirmation]);
  useEffect(()=>{if(credentials)credentialRef.current?.focus();},[credentials]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    const c=new AbortController();
    setInventory(null);
    let fetching=false;
    const sync=async()=>{
      if(fetching||c.signal.aborted)return;fetching=true;
      try{const data=await call(base,'GET',undefined,{signal:c.signal});if(!c.signal.aborted)setInventory(data);}
      catch(e){if(!c.signal.aborted){setInventory(prev=>prev?{...prev,managementAvailable:false}:null);setError(errorText(e));}}
      finally{fetching=false;}
    };
    void sync();const poll=setInterval(sync,10000);
    call('/api/owner/onboarding','GET',undefined,{signal:c.signal}).then(data=>{if(!c.signal.aborted)setOnboarding(data);})
      .catch(()=>{if(!c.signal.aborted)setOnboarding(null);});
    call('/api/audit?limit=50','GET',undefined,{signal:c.signal}).then(data=>{if(!c.signal.aborted)setAudit(data);})
      .catch(()=>{if(!c.signal.aborted)setAudit(null);});
    return()=>{clearInterval(poll);c.abort();};
  },[reload]);
  const available=inventory?.managementAvailable===true;
  const unavailable=!available||busy||!!credentials||!!confirmation;
  const run=async(url,method,body)=>{
    if(lock.current||!available||credentials)return;
    lock.current=true;setBusy(true);setError('');setNote('');setConfirmation(null);
    try{
      const result=await call(url,method,body,{timeoutMs:120000});
      if(!mounted.current)return;
      if(typeof result?.credentials?.username==='string'&&typeof result.credentials.password==='string'){
        setCredentials({username:result.credentials.username,password:result.credentials.password});
      }
      setNote('Yêu cầu đã được máy chủ xác nhận.');
      setReload(v=>v+1);
      return true;
    }catch(e){if(mounted.current){setError(errorText(e));setReload(v=>v+1);}return false;}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  };
  const all=Array.isArray(inventory?.devices)?inventory.devices:[];
  const registeredCount=all.filter(d=>d.enrollment==='active'||d.enrollment==='revoked').length;
  const maxDevices=onboarding?.maxDevices??16;const full=available&&registeredCount>=maxDevices;
  const shown=all.filter(d=>normalize([d.deviceId,d.name,d.location,d.group].join(' ')).includes(normalize(search)));
  return <div className="owner-page">
    <div className="section-heading"><h2>Quản lý thiết bị</h2><button disabled={busy} onClick={()=>setReload(v=>v+1)}>Đồng bộ lại</button></div>
    <p role="status">{inventory===null?'Đang đồng bộ danh sách…':available?'Dịch vụ đăng ký đã sẵn sàng.':'Chưa có dịch vụ đăng ký thiết bị; các thao tác quản lý bị khóa.'}</p>
    {error&&<p role="alert">{error}</p>}
    {note&&<p role="status">{note}</p>}
    {credentials&&<div ref={credentialRef} tabIndex={-1}><Credential value={credentials} onClose={()=>setCredentials(null)}/></div>}
    {confirmation&&<section ref={confirmRef} tabIndex={-1} className="owner-confirm" aria-label="Xác nhận thao tác">
      <h3>{confirmation.kind==='restore'?'Cấp lại quyền':confirmation.kind==='rotate'?'Đổi mật khẩu':confirmation.kind==='commission'?'Xác nhận cài đặt':'Thu hồi'} · {confirmation.id}</h3>
      <p>{confirmation.kind==='restore'?'Thiết bị sẽ được cấp lại quyền với mật khẩu mới; mật khẩu cũ vẫn không hợp lệ.':confirmation.kind==='rotate'?'Mật khẩu cũ sẽ không còn hiệu lực. Thiết bị cần được cấu hình lại bằng mật khẩu mới.':confirmation.kind==='commission'?'Chỉ cập nhật ghi chú onboarding; không bật đầu ra hay thay đổi quyền điều khiển.':'Thiết bị sẽ mất quyền kết nối MQTT. Không tự động cấp lại quyền.'}</p>
      <div className="owner-actions"><button onClick={()=>setConfirmation(null)}>Hủy</button><button className="owner-danger" onClick={()=>confirmation.kind==='commission'?run(endpoint(confirmation.id),'PATCH',{commissioned:confirmation.value}):run(endpoint(confirmation.id,'/'+(confirmation.kind==='restore'?'rotate':confirmation.kind)),'POST',{})}>
        {confirmation.kind==='restore'?'Xác nhận cấp lại quyền':confirmation.kind==='rotate'?'Xác nhận đổi mật khẩu':confirmation.kind==='commission'?'Xác nhận trạng thái cài đặt':'Xác nhận thu hồi'}
      </button></div>
    </section>}
    <section>
      <h2>Đăng ký thiết bị</h2><p>Thiết bị có mật khẩu MQTT riêng. Với v3, chọn đúng board và từng lệnh cho phép. Chế độ v2 giữ quyền điều khiển cũ.</p>
      {available&&<p role="status">Đã dùng {registeredCount}/{maxDevices} định danh (gồm đã thu hồi). {full?'Hãy sử dụng một định danh đã thu hồi nếu cần cấp lại.':''}</p>}
      <form aria-label="Đăng ký thiết bị" onSubmit={async e=>{e.preventDefault();const f=e.currentTarget;
        const {profile,board,actions,...fields}=Object.fromEntries(new FormData(f));
        if(await run(base,'POST',{...fields,binding:readProfile(f)}))f.reset();}}>
        <label>Mã thiết bị<input name="deviceId" required minLength={3} maxLength={32} pattern="[a-z0-9][a-z0-9\-]{1,30}[a-z0-9]" placeholder="esp32-phong-1" disabled={unavailable||full}/></label>
        <ProfileFields key={reload} profiles={onboarding?.profiles} disabled={unavailable||full}/>
        <Fields disabled={unavailable||full}/><button disabled={unavailable||full}>Đăng ký</button>
      </form>
    </section>
    {onboarding?<Onboarding data={onboarding}/>:<p role="status">Chưa tải được thông tin chứng chỉ và hướng dẫn kết nối.</p>}
    <section><div className="section-heading"><h2>Danh sách đăng ký</h2><span>{shown.length}/{all.length} thiết bị</span></div>
      <label>Tìm thiết bị<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Mã, tên, khu vực hoặc nhóm"/></label>
    </section>
    <div className="owner-grid">{shown.map(d=><DeviceCard profiles={onboarding?.profiles} key={d.deviceId} d={d} busy={unavailable} available={available} onRun={run} onConfirm={setConfirmation}/>)}</div>
    {inventory&&shown.length===0&&<p>Không có thiết bị phù hợp.</p>}
    <OwnerUsers me={me} onLogout={onLogout} onChange={()=>setReload(v=>v+1)}/>
    <section><h2>Nhật ký quản trị gần đây</h2>{audit===null?<p>Chưa tải được nhật ký.</p>:audit.length===0?<p>Chưa có nội dung.</p>:<ul className="owner-audit">{audit.map((a,i)=><li key={a._id??i}><small>{time(a.at)}</small><strong>{a.action}</strong><span>{a.actor} · {a.subject}</span></li>)}</ul>}</section>
  </div>;
}

function OwnerUsers({me,onLogout,onChange}) {
  const [users,setUsers]=useState(null), [open,setOpen]=useState(false), [version,setVersion]=useState(0);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState(''),[pending,setPending]=useState(null);
  const lock=useRef(false);
  useEffect(()=>{
    if(!open)return;
    const c=new AbortController();
    call('/api/owner/users','GET',undefined,{signal:c.signal}).then(v=>{if(!c.signal.aborted)setUsers(v.users);})
      .catch(e=>{if(!c.signal.aborted)setError(errorText(e));});
    return()=>c.abort();
  },[open,version]);
  const run=async(url,method,body,logout=false)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setNote('');setPending(null);
    try{
      await call(url,method,body,{timeoutMs:120000});
      if(logout){onLogout?.();return;}
      setNote('Đã cập nhật tài khoản.');setVersion(v=>v+1);onChange();
    }catch(e){setError(errorText(e));setVersion(v=>v+1);}
    finally{lock.current=false;setBusy(false);}
  };
  const submit=(e,url,method,logout=false)=>{
    e.preventDefault();const f=e.currentTarget;const values=Object.fromEntries(new FormData(f));
    // Do not keep passwords in React state; clear the form immediately.
    f.reset();run(url,method,values,logout);
  };
  return <section>
    <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>Quản lý người dùng và mật khẩu</summary>
      {open&&<>
      {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
      <h3>Thêm tài khoản</h3>
      <form aria-label="Thêm tài khoản" onSubmit={e=>submit(e,'/api/owner/users','POST')}>
        <label>Tên tài khoản<input name="username" minLength={3} maxLength={32} pattern="[a-z0-9._\-]{3,32}" autoComplete="off" required/></label>
        <label>Vai trò<select name="role"><option value="viewer">Chỉ xem</option><option value="operator">Vận hành</option></select></label>
        <label>Mật khẩu ban đầu<input name="password" type="password" minLength={16} maxLength={72} autoComplete="new-password" required/></label>
        <button disabled={busy}>Tạo tài khoản</button>
      </form>
      <p>Người vận hành chỉ sử dụng tính năng đã được hệ thống cho phép. Thay đổi vai trò, vô hiệu hóa hay đặt lại mật khẩu sẽ thu hồi phiên cũ.</p>
      {users===null?<p>Chưa tải được danh sách tài khoản. <button onClick={()=>setVersion(v=>v+1)}>Tải lại</button></p>:<div className="owner-grid">{users.map(u=><article key={u.id} className="owner-user">
        <h3>{u.username}</h3><p>{u.role} · {u.active?'Hoạt động':'Đã khóa'}</p>
        {u.username===me.username?<small>Tài khoản chủ hệ thống được bảo vệ.</small>:<>
          <div className="owner-actions"><button disabled={busy} onClick={()=>setPending({u,body:{active:!u.active},label:u.active?'Khóa tài khoản':'Mở khóa tài khoản'})}>{u.active?'Khóa tài khoản':'Mở khóa tài khoản'}</button>
          <button disabled={busy} onClick={()=>setPending({u,body:{role:u.role==='viewer'?'operator':'viewer'},label:u.role==='viewer'?'Chuyển sang vận hành':'Chuyển sang chỉ xem'})}>{u.role==='viewer'?'Chuyển sang vận hành':'Chuyển sang chỉ xem'}</button><button disabled={busy} onClick={()=>setPending({u,reset:true,label:'Đặt lại mật khẩu'})}>Đặt lại mật khẩu</button></div>
        </>}
      </article>)}</div>}
      {pending&&<div className="owner-confirm owner-user"><h3>{pending.label} · {pending.u.username}</h3>
        <p>Phiên đăng nhập hiện tại của tài khoản sẽ bị thu hồi.</p>
        {pending.reset?<form onSubmit={e=>submit(e,'/api/owner/users/'+encodeURIComponent(pending.u.id)+'/password','POST')}><label>Mật khẩu mới<input type="password" name="password" minLength={16} maxLength={72} autoComplete="new-password" required/></label><button disabled={busy}>Xác nhận đặt lại mật khẩu</button></form>:
        <button disabled={busy} onClick={()=>run('/api/owner/users/'+encodeURIComponent(pending.u.id),'PATCH',pending.body)}>Xác nhận thay đổi</button>}
        <button onClick={()=>setPending(null)}>Hủy</button></div>}
      <h3>Đổi mật khẩu của chủ hệ thống</h3><p>Đổi mật khẩu và đăng nhập lại bằng mật khẩu mới.</p>
      <form aria-label="Đổi mật khẩu chủ hệ thống" onSubmit={e=>submit(e,'/api/owner/password','POST',true)}>
        <label>Mật khẩu hiện tại<input name="currentPassword" type="password" autoComplete="current-password" required maxLength={72}/></label>
        <label>Mật khẩu mới<input name="newPassword" type="password" autoComplete="new-password" required minLength={16} maxLength={72}/></label>
        <button disabled={busy}>Đổi mật khẩu và đăng xuất</button>
      </form>
      </>}
    </details>
  </section>;
}
