/* 视觉冒烟测试：用本机 Chrome 无头模式截图，检查浏览器演示页与任务台页面 */
const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const { findChrome } = require('./find-chrome');
const CHROME = findChrome();
if (!CHROME) { console.error('未找到 Chrome/Edge，可用 CHROME_PATH 指定可执行文件路径'); process.exit(1); }
const OUT = path.join(__dirname, '..', 'screenshots');
const BASE = process.env.PREVIEW_BASE || 'http://127.0.0.1:4173';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1', '--disable-lcd-text']
  });

  const errors = [];
  async function shot(name, url, width, height, action, wait) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(name + ' pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(name + ' console: ' + m.text()); });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(wait || 500);
    if (action) await action(page);
    await page.screenshot({ path: path.join(OUT, name + '.png') });
    console.log('shot', name);
    await ctx.close();
  }

  await shot('01-browser-desktop', BASE + '/src/pet/index.html', 1440, 900, null, 1400);
  await shot('02-task-standalone', BASE + '/src/task/index.html', 1180, 800, null, 700);

  await browser.close();
  if (errors.length) {
    console.log('--- ERRORS ---');
    errors.forEach((e) => console.log(e));
    process.exitCode = 1;
  } else {
    console.log('no console/page errors');
  }
})().catch((e) => { console.error(e); process.exit(1); });
