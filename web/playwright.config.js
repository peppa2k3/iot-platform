import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir:'./browser', testMatch:'**/*.e2e.js', workers:1, timeout:60_000, expect:{timeout:10_000},
  use:{baseURL:'http://127.0.0.1:4176', viewport:{width:1280,height:900}, screenshot:'only-on-failure',
    launchOptions:process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:undefined},
  webServer:{command:'node browser/fixture-server.mjs', url:'http://127.0.0.1:4176', reuseExistingServer:false}
});
