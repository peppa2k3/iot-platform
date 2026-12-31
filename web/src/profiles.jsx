import { useState } from 'react';

const titles={environment:'Môi trường',relay:'Đầu ra số',audio:'Âm thanh',camera:'Camera',pc:'Máy tính',unknown:'Chưa phân loại'};
export const typeName=t=>titles[t]??'Thiết bị';
export const mediaNames={
  'audio.play':'Phát âm thanh từ web','audio.capture':'Thu âm gửi về web',
  'file.receive':'Nhận tệp vào S3','file.send':'Gửi tệp về web',
};
const names={
  ...mediaNames,
  'relay.set':'Relay','fan.set':'Quạt','led.set':'Đèn LED','buzzer.set':'Còi',
  'audio.testTone':'Thử loa','audio.measure':'Đo tín hiệu mic','audio.loopback':'Thu và phát lại tại thiết bị',
  'audio.volume':'Đặt âm lượng','camera.configure':'Đặt mức nén JPEG',
};
export const actionName=key=>names[key]??names[key+'.set']??({wake:'Đánh thức PC',lock:'Khóa màn hình',shutdown:'Tắt máy'})[key]??key??'Lệnh thiết bị';
const reasons={
  profile_mismatch:'Sai hồ sơ hoặc board. Kiểm tra firmware và cấu hình Owner.',
  invalid_capabilities:'Firmware khai báo chức năng không phù hợp.',
  unsupported_profile:'Server chưa hỗ trợ loại firmware hoặc board này.',
  unassigned:'Chờ Owner gán hồ sơ thiết bị.',
  upgrade_required:'Firmware chưa hỗ trợ giao thức v3. Đã khóa lệnh từ xa.',
  awaiting_manifest:'Chờ firmware khai báo hồ sơ.',
};
export function ProfileInfo({d,capabilities=[],live=false}){
  const m=d.manifest;
  return <div className="profile-info">
    <strong>{typeName(d.deviceType)}</strong>
    <details className="technical"><summary>Chi tiết kỹ thuật</summary>
      <small>{[m?.board??d.binding?.board,m?.fwVersion&&'FW '+m.fwVersion,m?.profile??d.binding?.profile,
        d.protocolVersion?'Giao thức v'+d.protocolVersion:'Chưa xác minh giao thức'].filter(Boolean).join(' · ')}</small>
      {live&&d.online&&d.reportReady&&d.lifecycle!=='pending'&&Number.isFinite(d.telemetry?.peak)&&<small>Đỉnh tín hiệu {d.telemetry.peak} / 32768 <meter max="32768" value={d.telemetry.peak}/></small>}
      {live&&d.online&&d.reportReady&&d.lifecycle!=='pending'&&Number.isFinite(d.telemetry?.rssi)&&<small>Wi-Fi · {d.telemetry.rssi} dBm</small>}
      {capabilities.length>0&&<small>Khả năng báo cáo · {capabilities.join(', ')}</small>}
    </details>
    {reasons[d.compatibility]&&<p role="status">{reasons[d.compatibility]}</p>}
    {d.deviceType==='audio'&&d.protocolVersion===2&&<small>Kiểm tra qua Monitor.cmd bằng phím t, m hoặc r.</small>}
  </div>;
}

export function ProfileFields({profiles=[],binding,disabled,existing=false}){
  const [selected,select]=useState(binding?.profile??'');
  const item=profiles.find(p=>p.profile===selected);
  if(!profiles.length)return null;
  return <fieldset className="profile-fields" disabled={disabled}>
    <label>Hồ sơ firmware<select name="profile" value={selected} onChange={e=>select(e.target.value)} required={existing}>
      {!binding&&<option value="">{existing?'Chọn hồ sơ v3':'Tương thích thiết bị cũ (v2)'}</option>}
      {profiles.map(p=><option key={p.profile} value={p.profile}>{p.label} · {p.profile}</option>)}
    </select></label>
    {item&&<div key={selected}>
      <label>Board dự kiến<select required name="board" defaultValue={selected===binding?.profile?binding.board:''}>
        <option value="">Chọn board</option>
        {item.boards.map(b=><option key={b}>{b}</option>)}
      </select></label>
      <small>Chỉ bật những lệnh cần dùng. Bỏ trống để chỉ giám sát.</small>
      {item.actions.map(a=><label key={a}><input name="actions" value={a} type="checkbox"
        defaultChecked={selected===binding?.profile&&binding.actions.includes(a)}/>{names[a]??a}{item.ownerActions.includes(a)?' · Chỉ Owner':''}</label>)}
      <small>Firmware v2 không nhận lệnh khi đã gán hồ sơ v3.</small>
    </div>}
  </fieldset>;
}
export function readProfile(form){
  const f=new FormData(form);
  return f.get('profile')?{profile:f.get('profile'),board:f.get('board'),actions:f.getAll('actions')}:undefined;
}
export function ServiceState({d,live}){
  const t=d.telemetry??{};
  if(d.protocolVersion!==3&&d.binding){
    return live&&d.reportReady&&Number.isFinite(t.rssi)?<small>Wi-Fi · {t.rssi} dBm</small>:null;
  }
  if(d.compatibility&& !['legacy','matched'].includes(d.compatibility))return null;
  if(!live||!d.online||!d.reportReady)return <p>Chờ dữ liệu mới từ thiết bị.</p>;
  const output=Object.entries(t).filter(([k,v])=>typeof v==='boolean'&&names[k+'.set']);
  const ready=v=>v?'Sẵn sàng':'Chưa sẵn sàng';
  return <div className="profile-info">
    {d.deviceType==='audio'&&<>
      <div>Mic · {ready(t.micReady)}　 Loa · {ready(t.speakerReady)}</div>

      {Number.isFinite(t.volume)&&<span>Âm lượng hiện tại {t.volume}% </span>}
      {Number.isFinite(t.gaps)&&<span>Gián đoạn {t.gaps} lần</span>}
    </>}
    {d.deviceType==='camera'&&<div>Camera · {ready(t.cameraReady)} · Mức nén {t.quality??'–'} · Số khung {t.frames??'–'}</div>}
    {output.map(([k,v])=><span key={k}>{names[k+'.set']} · {v?'Bật':'Tắt'}　</span>)}
    {t.busy&&<small>Thiết bị đang bận</small>}

  </div>;
}

export function ServiceControls({d,allowed,send,log}){
  const [draftVolume,setVolume]=useState(null);
  const volume=draftVolume??d.telemetry?.volume;
  const [draftQuality,setQuality]=useState(null);
  const quality=draftQuality??d.telemetry?.quality;
  function control(a){
    const key=a.split('.')[0],state=d.telemetry?.[key];
    const disabled=!allowed||!d.availableActions?.includes(a)||log.some(c=>c.status==='pending'&&c.target===key);
    if(a.endsWith('.set'))return <button key={a} disabled={disabled} onClick={()=>send(a,{state:!state})}>
      {typeof state!=='boolean'?'–':state?'Tắt':'Bật'} {names[a]}</button>;
    const slider=a==='audio.volume'||a==='camera.configure';
    const audio=key==='audio', value=audio?volume:quality;
    const params=slider?(audio?{volume}:{quality}):['audio.loopback','audio.measure'].includes(a)?{durationMs:3000}:{};
    if(slider&&!Number.isFinite(value))return null;
    return <div key={a}>
      {slider&&<label>{audio?'Chọn ':'Mức nén '}{value}{audio?'%':''}<input aria-label={names[a]} type="range" disabled={disabled} min={audio?0:10} max={audio?100:63}
        value={value} onChange={e=>(audio?setVolume:setQuality)(Number(e.target.value))}/></label>}
      <button disabled={disabled} onClick={()=>{
        if(params.durationMs&&!window.confirm('Dùng mic của '+d._id+' trong 3 giây tại thiết bị?'))return;
        send(a,params);
        if(slider)(audio?setVolume:setQuality)(null);
      }}>{names[a]}{params.durationMs?' · 3 giây':''}</button>
    </div>;
  }
  const actions=(d.actions??[]).filter(a=>!mediaNames[a]);
  const primary=actions.filter(a=>!['audio.measure','audio.loopback'].includes(a));
  const diagnostics=actions.filter(a=>!primary.includes(a));
  return <>
    <div className="service-controls">{primary.map(control)}{!actions.length&&<small>{d.actions?.length?'Mở Âm thanh & tệp để truyền dữ liệu.':'Chỉ giám sát'}</small>}</div>
    {diagnostics.length>0&&<details><summary>Kiểm tra mic</summary>
      <div className="service-controls">{diagnostics.map(control)}</div>
    </details>}
  </>;
}
export function commandText(c){
  const progress={sent:'Đã gửi',accepted:'Đã nhận',running:'Đang chạy'};
  const result=c.result??{};
  return [names[c.action],c.status==='pending'?progress[c.phase]:null,
    result.bytes!=null?result.bytes+' byte':null,
    result.peak!=null?'Đỉnh '+result.peak:null,result.gaps!=null?'Gián đoạn '+result.gaps:null,
    result.volume!=null?result.volume+'%':null,result.quality!=null?'Mức '+result.quality:null,
    result.state!=null?result.state?'Bật':'Tắt':null,c.error].filter(Boolean).join(' · ');
}
