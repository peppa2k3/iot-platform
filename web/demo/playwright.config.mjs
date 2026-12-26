import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'.',testMatch:'public-browser.e2e.mjs',timeout:30000,use:{launchOptions:{executablePath:process.env.CHROMIUM_PATH}}});
