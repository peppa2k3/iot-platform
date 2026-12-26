import {test,expect} from '@playwright/test';
test('public demo shows viewer-only live dashboard',async({page})=>{
 await page.goto('http://127.0.0.1:18080');
 await expect(page.getByText('DEMO · CHỈ ĐỌC')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Phòng máy'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Kho thiết bị'})).toBeVisible();
 await expect(page.getByText('Lỗi cảm biến',{exact:true}).first()).toBeVisible();
 await expect(page.getByRole('button',{name:'Bật Đèn LED'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Đăng xuất'})).toHaveCount(0);
 await page.setViewportSize({width:360,height:800});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
