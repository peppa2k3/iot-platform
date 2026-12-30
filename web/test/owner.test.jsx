// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, configure, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { OwnerManagement } from '../src/owner.jsx';
configure({asyncUtilTimeout:5000});
const owner={username:'owner',role:'admin',permissions:['device:read','user:manage']};
const row={deviceId:'test-board',name:'Bảng test',location:'Phòng A',group:'Thử nghiệm',enrollment:'active',online:true,commissioned:false};
const response=(value,status=200)=>({ok:status<400,status,json:async()=>value});
let inventory,requests,available;
beforeEach(()=>{
  inventory=[row];requests=[];available=true;
  vi.stubGlobal('fetch',vi.fn(async(url,opts)=>{
    requests.push({url,method:opts.method,body:opts.body});
    if(url==='/api/owner/devices'&&opts.method==='GET')return response({devices:inventory,managementAvailable:available});
    if(url==='/api/owner/onboarding')return response({host:'example.invalid',port:8883,maxDevices:16,caFingerprint:'AA:BB',firmwareTarget:'esp32dev',managementAvailable:available});
    if(url==='/api/audit?limit=50')return response([]);
    if(url==='/api/owner/devices'&&opts.method==='POST')return response({device:row,credentials:{username:'new-board',password:'synthetic-new-password'}});
    if(url.endsWith('/rotate'))return response({device:row,credentials:{username:'test-board',password:'rotated-test-secret'}});
    if(url.endsWith('/revoke')){inventory=[{...row,enrollment:'revoked'}];return response({device:inventory[0]});}
    if(url.endsWith('/test-board')&&opts.method==='PATCH'){inventory=[{...row,...JSON.parse(opts.body)}];return response({device:inventory[0]});}
    if(url==='/api/owner/password'&&opts.method==='POST')return response(null,204);
    if(url==='/api/owner/users/viewer-id'&&opts.method==='PATCH')return response({user:{id:'viewer-id'}});
    if(url==='/api/owner/users')return response({users:[{id:'owner-id',username:'owner',role:'admin',active:true},{id:'viewer-id',username:'viewer1',role:'viewer',active:true}]});
    return response({error:'not_found'},404);
  }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
const renderOwner=()=>render(<OwnerManagement me={owner} onLogout={vi.fn()}/>);
const board=()=>screen.getByRole('region',{name:'test-board'});
it('non-owner cannot fetch management information',()=>{
 render(<OwnerManagement me={{...owner,role:'viewer'}}/>);
 expect(screen.getByRole('alert').textContent).toMatch(/Không có quyền/);
 expect(requests).toHaveLength(0);
});
it('unavailable management cannot register or rotate',async()=>{
 available=false;renderOwner();
 await screen.findByText('Bảng test');
 expect(screen.getByRole('button',{name:'Đăng ký',exact:true}).disabled).toBe(true);
 expect(within(board()).getByRole('button',{name:'Đổi mật khẩu'}).disabled).toBe(true);
 expect(screen.getByText(/các thao tác quản lý bị khóa/)).toBeTruthy();
});
it('registration returns one time credentials, masked by default and cleared when dismissed',async()=>{
 renderOwner();await screen.findByText('Bảng test');
 const form=screen.getByRole('form',{name:'Đăng ký thiết bị'});
 fireEvent.change(within(form).getByLabelText('Mã thiết bị'),{target:{value:'new-board'}});
 fireEvent.submit(form);
 const pwd=await screen.findByLabelText('Mật khẩu MQTT (chỉ hiển thị một lần)');
 expect(pwd.value).toBe('synthetic-new-password');expect(pwd.type).toBe('password');
 fireEvent.click(screen.getByRole('button',{name:'Hiện mật khẩu'}));
 expect(pwd.type).toBe('text');
 fireEvent.click(screen.getByRole('button',{name:'Đã lưu an toàn'}));
 expect(screen.queryByLabelText('Mật khẩu MQTT (chỉ hiển thị một lần)')).toBeNull();
 expect(localStorage.length).toBe(0);expect(sessionStorage.length).toBe(0);
 expect(screen.getByRole('link',{name:'Tải chứng chỉ CA công khai'}).getAttribute('href')).toBe('/api/owner/ca');
});
it('rotate and revoke require confirmation; cancel issues no request',async()=>{
 renderOwner();await screen.findByText('Bảng test');
 fireEvent.click(within(board()).getByRole('button',{name:'Đổi mật khẩu'}));
 fireEvent.click(screen.getByRole('button',{name:'Hủy'}));expect(requests.filter(r=>r.method==='POST')).toHaveLength(0);
 fireEvent.click(within(board()).getByRole('button',{name:'Đổi mật khẩu'}));
 fireEvent.click(screen.getByRole('button',{name:'Xác nhận đổi mật khẩu'}));
 expect((await screen.findByLabelText('Mật khẩu MQTT (chỉ hiển thị một lần)')).value).toBe('rotated-test-secret');
 fireEvent.click(screen.getByRole('button',{name:'Đã lưu an toàn'}));
 await waitFor(()=>expect(within(board()).getByRole('button',{name:'Thu hồi'}).disabled).toBe(false));
 fireEvent.click(within(board()).getByRole('button',{name:'Thu hồi'}));
 fireEvent.click(screen.getByRole('button',{name:'Xác nhận thu hồi'}));
 await screen.findByText('Đã thu hồi');
 expect(requests.filter(r=>r.method==='POST').map(r=>r.url)).toEqual(['/api/owner/devices/test-board/rotate','/api/owner/devices/test-board/revoke']);
});
it('commissioning changes only onboarding metadata and requires confirmation',async()=>{
 renderOwner();await screen.findByText('Bảng test');
 fireEvent.click(within(board()).getByRole('button',{name:'Đánh dấu hoàn tất cài đặt'}));
 expect(requests.filter(r=>r.method==='PATCH')).toHaveLength(0);
 fireEvent.click(screen.getByRole('button',{name:'Xác nhận trạng thái cài đặt'}));
 await screen.findByText('Đã hoàn tất cài đặt');
 expect(JSON.parse(requests.find(r=>r.method==='PATCH').body)).toEqual({commissioned:true});
});

it('owner account is protected; other-user role change asks confirmation and self-password logs out',async()=>{
 const logout=vi.fn();
 render(<OwnerManagement me={owner} onLogout={logout}/>);
 await screen.findByText('Bảng test');
 fireEvent.click(screen.getByText('Quản lý người dùng và mật khẩu'));
 await screen.findByText('Tài khoản chủ hệ thống được bảo vệ.');
 fireEvent.click(screen.getByRole('button',{name:'Chuyển sang vận hành'}));
 expect(requests.filter(r=>r.method==='PATCH')).toHaveLength(0);
 fireEvent.click(screen.getByRole('button',{name:'Xác nhận thay đổi'}));
 await waitFor(()=>expect(requests.some(r=>r.url==='/api/owner/users/viewer-id'&&r.method==='PATCH')).toBe(true));
 const passwordForm=screen.getByRole('form',{name:'Đổi mật khẩu chủ hệ thống'});
 fireEvent.change(within(passwordForm).getByLabelText('Mật khẩu hiện tại'),{target:{value:'old-test-password-123'}});
 fireEvent.change(within(passwordForm).getByLabelText('Mật khẩu mới'),{target:{value:'new-test-password-123'}});
 fireEvent.submit(passwordForm);
 await waitFor(()=>expect(logout).toHaveBeenCalledOnce());
 expect(within(passwordForm).getByLabelText('Mật khẩu mới').value).toBe('');
});

it('pending registration is not offline and cannot be marked commissioned before a heartbeat',async()=>{
 inventory=[{...row,online:false,lifecycle:'pending'}];renderOwner();
 await screen.findByText('Chờ kết nối lần đầu');
 expect(within(board()).getByRole('button',{name:'Đánh dấu hoàn tất cài đặt'}).disabled).toBe(true);
 expect(within(board()).queryByText('Mất kết nối')).toBeNull();
});

it('revoked identities still occupy the fleet cap but may be explicitly re-enrolled',async()=>{
 inventory=Array.from({length:16},(_,i)=>({...row,deviceId:'board-'+i,name:'Bảng '+i,enrollment:i===0?'revoked':'active'}));renderOwner();
 await screen.findByText(/Đã dùng 16\/16 định danh/);
 expect(screen.getByRole('button',{name:'Đăng ký',exact:true}).disabled).toBe(true);
 expect(within(screen.getByRole('region',{name:'board-0'})).getByRole('button',{name:'Cấp lại quyền'}).disabled).toBe(false);
});

it('registers an explicit profile, board and only the selected actions',async()=>{
 const fetch=globalThis.fetch, fallback=fetch.getMockImplementation();
 fetch.mockImplementation((url,opts)=>url==='/api/owner/onboarding'?response({
   profiles:[{profile:'audio.v1',label:'Âm thanh',boards:['esp32-s3-n16r8'],
     actions:['audio.testTone','audio.measure'],ownerActions:['audio.measure']}],
 }):fallback(url,opts));
 renderOwner();
 const form=within(screen.getByRole('form',{name:'Đăng ký thiết bị'}));
 await form.findByText(/Âm thanh/);
 fireEvent.change(form.getByLabelText('Mã thiết bị'),{target:{value:'new-board'}});
 fireEvent.change(form.getByLabelText(/Hồ sơ firmware/),{target:{value:'audio.v1'}});
 fireEvent.change(form.getByLabelText(/Board dự kiến/),{target:{value:'esp32-s3-n16r8'}});
 fireEvent.click(form.getByLabelText('Thử loa'));
 fireEvent.click(form.getByRole('button',{name:'Đăng ký'}));
 await screen.findByLabelText('Mật khẩu MQTT (chỉ hiển thị một lần)');
 const input=JSON.parse(requests.find(r=>r.method==='POST').body);
 expect(input.binding).toEqual({profile:'audio.v1',board:'esp32-s3-n16r8',actions:['audio.testTone']});
 expect(input.actions).toBeUndefined();
});
