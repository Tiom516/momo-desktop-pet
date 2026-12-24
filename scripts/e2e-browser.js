/* 浏览器演示模式端到端验证：真实鼠标事件 + 截图 + 关键断言 */
const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { findChrome } = require('./find-chrome');

const CHROME = findChrome();
if (!CHROME) { console.error('未找到 Chrome/Edge，可用 CHROME_PATH 指定可执行文件路径'); process.exit(1); }
const OUT = path.join(__dirname, '..', 'screenshots');
const BASE = process.env.PREVIEW_BASE || 'http://127.0.0.1:4173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1']
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push('console: ' + m.text()); });

  const results = [];
  const check = (name, ok, extra) => {
    results.push({ name, ok: !!ok, extra: extra || '' });
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  };
  const shot = async (name) => {
    await page.screenshot({ path: path.join(OUT, name + '.png') });
    console.log('shot ' + name);
  };
  const hitCenter = async () => {
    const box = await page.locator('#petHit').boundingBox();
    return { x: box.x + box.width * 0.5, y: box.y + box.height * 0.52 };
  };
  const rightClickPet = async () => {
    const c = await hitCenter();
    await page.mouse.click(c.x, c.y, { button: 'right' });
    await page.waitForTimeout(320);
  };

  await page.goto(BASE + '/src/pet/index.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(4900); // 等问候动作结束，回到专注工作状态
  await shot('10-browser-working');

  // 0. 右下角手柄拖动缩放
  const beforeShell = await page.locator('#petShell').boundingBox();
  const resizeBox = await page.locator('#petResize').boundingBox();
  await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeBox.x + resizeBox.width / 2 + 70, resizeBox.y + resizeBox.height / 2 + 18, { steps: 10 });
  await page.waitForTimeout(160);
  const scaledInfo = await page.evaluate(() => ({
    scale: window.__momoDemo.scale(),
    shellW: document.querySelector('#petShell').getBoundingClientRect().width,
    badge: document.querySelector('#resizeBadge').hidden ? '' : document.querySelector('#resizeBadge').textContent
  }));
  await shot('10b-browser-resized');
  await page.mouse.up();
  await page.waitForTimeout(260);
  check('drag resize handle enlarges pet', scaledInfo.scale > 1.05 && scaledInfo.shellW > beforeShell.width + 20,
    JSON.stringify({ scale: scaledInfo.scale.toFixed(2), w: Math.round(scaledInfo.shellW) }));
  check('resize badge shows percentage while dragging', /^\d+%$/.test(scaledInfo.badge) && parseInt(scaledInfo.badge, 10) > 100, scaledInfo.badge);
  await page.evaluate(() => window.__momoDemo.setScale(1));
  await page.waitForTimeout(280);
  const resetShell = await page.locator('#petShell').boundingBox();
  check('pet scale resets to 100%', Math.abs(resetShell.width - beforeShell.width) < 2 && Math.abs(resetShell.height - beforeShell.height) < 2,
    Math.round(resetShell.width) + 'x' + Math.round(resetShell.height));

  // 1. 右键打开互动面板
  await rightClickPet();
  const menuVisible = await page.locator('#ctxMenu').isVisible();
  check('right click opens context menu', menuVisible);
  const menuBox = await page.locator('#ctxMenu').boundingBox();
  const shellBox = await page.locator('#petShell').boundingBox();
  check('menu stays inside pet window', menuBox && shellBox && menuBox.x >= shellBox.x && menuBox.y >= shellBox.y && menuBox.x + menuBox.width <= shellBox.x + shellBox.width && menuBox.y + menuBox.height <= shellBox.y + shellBox.height,
    menuBox && shellBox ? JSON.stringify({ relX: Math.round(menuBox.x - shellBox.x), relY: Math.round(menuBox.y - shellBox.y), w: Math.round(menuBox.width), h: Math.round(menuBox.height) }) : 'no box');
  await shot('11-context-menu');

  // 2. 摸摸头
  await page.locator('#ctxMenu [data-action="pat"]').click();
  await page.waitForTimeout(300);
  const patVisible = await page.locator('#petWorld').evaluate((el) => el.classList.contains('expr-happy') && el.classList.contains('action-pat'));
  check('pat action triggers happy expression + pat animation', patVisible);
  const patBubble = await page.locator('#bubbleText').textContent();
  check('pat shows speech bubble', !!(await page.locator('#bubble').evaluate((el) => el.classList.contains('show'))) && patBubble.length > 2, patBubble);
  await shot('12-pat-action');

  // 3. 投喂糖果
  await page.waitForTimeout(1000);
  await rightClickPet();
  await page.locator('#ctxMenu [data-action="feed"]').click();
  await page.waitForTimeout(900);
  const eatActive = await page.locator('#petWorld').evaluate((el) => el.classList.contains('expr-eat') && el.classList.contains('action-eat'));
  check('feed action reaches eating expression', eatActive);
  await shot('13-feed-action');

  // 4. 聊天面板
  await page.waitForTimeout(1200);
  await rightClickPet();
  await page.locator('#ctxMenu [data-action="chat"]').click();
  await page.waitForTimeout(550);
  check('chat panel opens', await page.locator('#chatPanel').isVisible());
  await shot('14-chat-open');
  await page.locator('#chatInput').fill('今天有点累，任务好多');
  await page.locator('#chatInput').press('Enter');
  await page.waitForTimeout(1300);
  const lastPetMsg = await page.locator('#chatMsgs .msg-pet').last().textContent();
  check('chat replies to tired message', /深呼吸|一小步/.test(lastPetMsg), lastPetMsg.slice(0, 40));
  await shot('15-chat-reply');
  await page.locator('#chatQuick [data-quick="讲个笑话"]').click();
  await page.waitForTimeout(1300);
  const jokeMsg = await page.locator('#chatMsgs .msg-pet').last().textContent();
  check('chat tells a joke', /云朵|番茄|Windows/.test(jokeMsg), jokeMsg.slice(0, 32));
  await page.locator('#chatClose').click();
  await page.waitForTimeout(350);
  check('chat closes', !(await page.locator('#chatPanel').isVisible()));

  // 5. 左键小表情
  const c1 = await hitCenter();
  await page.mouse.click(c1.x, c1.y);
  await page.waitForTimeout(300);
  const leftExpr = await page.locator('#petWorld').evaluate((el) => el.classList.contains('expr-happy') || el.classList.contains('anim-tilt') || el.classList.contains('expr-shy'));
  check('left click triggers expression interaction', leftExpr);
  await shot('16-left-click-mood');

  // 6. 点击头顶任务 → 打开任务台
  await page.waitForTimeout(500);
  await page.locator('#taskPill').click();
  await page.waitForTimeout(1500);
  check('workspace overlay opens', await page.locator('#workspaceOverlay').isVisible());
  const frame = page.frameLocator('#workspaceFrame');
  const heroTitle = await frame.locator('#heroTitle').textContent();
  check('task workspace shows synced title', /Q4 用户反馈/.test(heroTitle), heroTitle);
  const heroPct = await frame.locator('#heroPct').textContent();
  check('task workspace shows progress', Number(heroPct) >= 31, heroPct + '%');
  await shot('17-workspace-from-pet');

  // 7. 任务台内暂停 / 继续
  await frame.locator('#btnPause').click();
  await page.waitForTimeout(550);
  const petPaused = await page.evaluate(() => window.__momoDemo.state().status);
  const pauseLabel = await frame.locator('#btnPauseLabel').textContent();
  check('pause from workspace syncs to pet engine', petPaused === 'paused', 'pet=' + petPaused + ', label=' + pauseLabel);
  await shot('18-workspace-paused');
  await frame.locator('#btnPause').click();
  await page.waitForTimeout(500);
  const petWorking = await page.evaluate(() => window.__momoDemo.state().status);
  check('resume from workspace syncs back', petWorking === 'working', petWorking);

  // 8. 回到桌面
  await frame.locator('#btnBackDesktop').click();
  await page.waitForTimeout(550);
  check('back to desktop closes workspace', !(await page.locator('#workspaceOverlay').isVisible()));

  // 9. 任务完成庆祝
  await page.evaluate(() => window.__momoDemo.advance(34000));
  await page.waitForTimeout(700);
  const finalState = await page.evaluate(() => window.__momoDemo.state());
  const finalBubble = await page.locator('#bubbleText').textContent();
  check('task reaches 100% done', finalState.status === 'done' && finalState.progress === 100, finalState.status + ' ' + finalState.progress + '%');
  check('celebration bubble appears', /任务完成/.test(finalBubble), finalBubble);
  const doneClass = await page.locator('#petWorld').evaluate((el) => el.classList.contains('is-done') && el.classList.contains('action-celebrate'));
  check('pet shows done + celebrate state', doneClass);
  await shot('19-task-complete-celebration');

  await page.waitForTimeout(1400);
  await shot('20-task-complete-done');

  // 10. 完成后点任务胶囊 → 任务台完成态
  await page.waitForTimeout(800);
  await page.locator('#taskPill').click();
  await page.waitForTimeout(1300);
  const frame2 = page.frameLocator('#workspaceFrame');
  const doneLabel = await frame2.locator('#heroStatusText').textContent();
  const donePct = await frame2.locator('#heroPct').textContent();
  check('workspace reflects completed task', doneLabel === '已完成' && donePct === '100', doneLabel + ' ' + donePct + '%');
  await shot('21-workspace-done');

  console.log('\n--- RESULT ---');
  const failed = results.filter((r) => !r.ok);
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  if (errors.length) {
    console.log('--- PAGE ERRORS ---');
    errors.forEach((e) => console.log(e));
  } else {
    console.log('no page errors');
  }
  await browser.close();
  if (failed.length || errors.length) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
