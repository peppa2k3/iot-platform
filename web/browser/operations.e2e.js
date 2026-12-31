import {test,expect} from '@playwright/test';

async function setup(page,broker=true) {
  const at=seconds=>new Date(Date.now()-seconds*1000).toISOString();
  const actions=['audio.testTone','audio.volume','audio.play','audio.capture'];
  const devices=Array.from({length:16},(_,i)=>({
    _id:'esp-s3-'+(i+1),name:['Loa phòng máy','Loa kho vật tư','Loa sảnh chính'][i]??'Loa '+(i+1),
    location:'Tầng '+(1+i%3),protocolVersion:3,deviceType:'audio',bootId:'session',
    online:i%3===0,lifecycle:i%3===1?'pending':i%3===2?'offline':'online',lastSeen:i%3===0?at(3):at(305),
    reportReady:i%3===0,controlReady:i%3===0,compatibility:'matched',actions,availableActions:i%3===0?actions:[],
    telemetry:{micReady:true,speakerReady:true,peak:420,volume:i%3===0?35:97,fileBytes:1024}
  }));
  const json=(url,body,status=200)=>page.route(url,r=>r.fulfill({json:body,status}));
  await json('**/api/health',{mqtt:broker,mongo:true},broker?200:503);
  await json('**/api/auth/me',{username:'demo',role:'admin',permissions:['device:read','device:command','user:manage','device:manage']});
  await json('**/api/devices',devices);
  await json('**/api/alerts',Array.from({length:20},(_,i)=>({
    _id:String(i),deviceId:'esp-s3-3',type:'offline',openedAt:at(400+i*1000),open:i===0
  })));
  await json('**/api/devices/*/commands',Array.from({length:10},(_,i)=>({
    _id:String(i),user:'demo',action:'audio.testTone',status:'acked',createdAt:at(i*30+20)
  })));
  await json('**/api/owner/devices',{managementAvailable:true,devices:devices.map(d=>({...d,deviceId:d._id,enrollment:'active'}))});
  await json('**/api/owner/onboarding',{maxDevices:16,managementAvailable:true});
  await json('**/api/audit?limit=50',Array.from({length:50},(_,i)=>({
    _id:String(i),actor:'demo',subject:'esp-s3-1',at:at(4*i),target:'audio.testTone',
    action:i%2?'command.accept':'command.acked',commandId:String(Math.floor(i/2))
  })));
  await json('**/api/media',[]);
  await page.goto('/');
}
const fits=async page=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

test('compact fleet, grouped events, source and destination, mobile and desktop',async({page},info)=>{
  await setup(page);
  await expect(page.getByText('19 lần trong 24 giờ qua')).toBeVisible();
  const pending=page.getByRole('region',{name:'Loa kho vật tư'});
  await expect(pending.getByRole('slider')).toHaveCount(0);
  await expect(pending.getByText(/97%/)).toHaveCount(0);
  const active=page.getByRole('region',{name:'Loa phòng máy'});
  await expect(active.getByRole('button',{name:'Thử loa'})).toBeEnabled();
  await expect(active.getByText(/Nhật ký \(10\)/)).toBeVisible();
  await expect(active.getByRole('list')).not.toBeVisible();
  expect((await active.boundingBox()).y).toBeLessThan((await page.locator('#alerts').boundingBox()).y);
  await page.screenshot({path:info.outputPath('monitor.png')});
  await page.setViewportSize({width:360,height:820});
  await page.reload();
  await expect(active.getByRole('button',{name:'Thử loa'})).toBeEnabled();
  await fits(page);
  await expect(active.getByRole('button',{name:'Thử loa'})).toBeInViewport({ratio:1});
  await page.screenshot({path:info.outputPath('phone.png')});
  await page.setViewportSize({width:320,height:760});
  await fits(page);
  await page.getByRole('button',{name:'Quản lý thiết bị'}).click();
  const audit=page.getByRole('table',{name:'Nhật ký quản trị'});
  await expect(audit.locator('tbody tr')).toHaveCount(5);
  await expect(audit.getByText('Thành công · 4 giây')).toHaveCount(5);
  await page.getByRole('button',{name:'Trang sau'}).click();
  await expect(page.getByText('2 / 5')).toBeVisible();
  await fits(page);
  await page.emulateMedia({media:'print'});
  await expect(audit.locator('tbody tr')).toHaveCount(5);
  await expect(page.locator('.activity-scroll')).toHaveCSS('max-height','none');
  await page.emulateMedia({media:'screen'});
  await page.getByRole('button',{name:'Âm thanh & tệp'}).click();
  await page.getByLabel('Thiết bị đích').selectOption('esp-s3-3');
  await expect(page.getByText(/Chưa xác minh bộ nhớ/)).toBeVisible();
  await expect(page.getByText(/97%/)).toHaveCount(0);
  await expect(page.getByText('Phát trên loa S3')).toBeDisabled();
  await fits(page);
  await page.setViewportSize({width:1280,height:900});
  await page.screenshot({path:info.outputPath('media.png')});
  await page.getByLabel('Chọn tệp',{exact:true}).setInputFiles({name:'example.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(320045)});
  await expect(page.getByText('example.bin · 320.045 byte')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('320.044');
});

test('SSE online with broker unavailable never implies device availability',async({page})=>{
  await setup(page,false);
  await expect(page.getByText('Mất kết nối MQTT')).toBeVisible();
  await expect(page.getByRole('region',{name:'Loa phòng máy'}).getByText('Chưa xác minh')).toBeVisible();
  await expect(page.getByRole('button',{name:'Thử loa'})).toHaveCount(0);
});
