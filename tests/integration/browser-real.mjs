import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../web/package.json',import.meta.url));
const { chromium } = require('@playwright/test');
assert.equal(process.env.TEST_API_URL,'https://localhost:18443');
const browser = await chromium.launch({
  headless:true,
  ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {}),
});
try {
  // Ephemeral self-signed loopback reverse proxy only. Node smoke separately
  // validates the fixture CA and TLS; never disable production certificate checks.
  const context = await browser.newContext({ignoreHTTPSErrors:true});
  const page = await context.newPage();
  await page.goto(process.env.TEST_API_URL);
  await page.getByPlaceholder('Tài khoản',{exact:true}).fill('iot-admin');
  await page.getByPlaceholder('Mật khẩu',{exact:true}).fill(process.env.TEST_ADMIN_PASSWORD);
  await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();
  await page.getByRole('heading',{name:'Trạm điều khiển IoT'}).waitFor({timeout:30000});
  const token = (await context.cookies()).find(c=>c.name==='token');
  assert.ok(token?.secure && token.httpOnly && token.sameSite==='Strict','secure browser session cookie');
  assert.ok(await page.getByText('iot-admin',{exact:false}).first().isVisible());
  await page.getByRole('button',{name:'Đăng xuất',exact:true}).click();
  await page.getByRole('heading',{name:'Đăng nhập'}).waitFor({timeout:30000});
  await context.close();
  console.log('PASS: real built UI login, secure cookie, authorized owner dashboard and logout');
} finally { await browser.close(); }
