/*
 * Electron 真实交互 UI 测试（Playwright _electron）：使用真实鼠标事件驱动桌宠窗口
 * 覆盖：真实 Claude 状态显示 / 右下角拖拽缩放（窗口尺寸不变）/ 左键心情 / 右键菜单互动 / 聊天 /
 *       拖拽移动（窗口不变形）/ 复位到桌面右下角 / 打开实时工作台
 * 运行：node scripts/test-electron-ui.js
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  // 使用独立临时 userData 与端口，避免与正在运行的桌宠实例冲突（单实例锁 / 端口占用）
  const tmpUser = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-ui-'));
  process.on('exit', () => { try { fs.rmSync(tmpUser, { recursive: true, force: true }); } catch (e) { /* ignore */ } });
  const bridgePort = process.env.MOMO_BRIDGE_PORT || '47397';
  const app = await electron.launch({
    executablePath: require('../electron/paths').electronBinaryPath(ROOT),
    args: ['.'],
    cwd: ROOT,
    env: Object.assign({}, process.env, { MOMO_USER_DATA: tmpUser, MOMO_BRIDGE_PORT: bridgePort, MOMO_CCSWITCH_DISABLE: '1', MOMO_SKIP_ONBOARDING: '1', MOMO_DISABLE_WATCHER: '1', MOMO_ANTIGRAVITY_DIR: path.join(tmpUser, 'empty-antigravity') })
  });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.waitForTimeout(1800);

  const results = [];
  const check = (name, ok, extra) => {
    results.push({ name, ok: !!ok, extra: extra || '' });
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  };
  const petBounds = async () => app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'MOMO 桌宠');
    return w ? { bounds: w.getBounds(), workArea: screen.getPrimaryDisplay().workArea } : null;
  });

  // 1. 真实 Claude 状态（通过 preload 的实时 IPC 接口读取）
  if (process.env.CLAUDE_CODE_SESSION_ID) {
    await new Promise((resolve) => {
      const http = require('http');
      const data = JSON.stringify({ sessionId: process.env.CLAUDE_CODE_SESSION_ID });
      const req = http.request({ host: '127.0.0.1', port: Number(bridgePort), path: '/select-session', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => { res.resume(); res.on('end', resolve); });
      req.on('error', resolve);
      req.end(data);
    });
    await page.waitForTimeout(700);
  }
  // 等待渲染层拿到主进程推送的状态（最多 4 秒）
  let state = null;
  for (let i = 0; i < 20; i++) {
    state = await page.evaluate(() => window.petAPI.getWorkState());
    if (state && state.sessionId) break;
    await page.waitForTimeout(200);
  }
  check('shows real Claude work state', !!(state && state.source === 'claude' && state.sessionId && state.title),
    state ? (state.source + ' / ' + state.status + ' / ' + state.phaseLabel) : 'none');
  await page.waitForTimeout(600);

  // 2. 右下角拖拽缩放
  const before = await petBounds();
  const handle = await page.locator('#petResize').boundingBox();
  const hx = handle.x + handle.width / 2;
  const hy = handle.y + handle.height / 2;
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + 55, hy + 12, { steps: 8 });
  await page.waitForTimeout(180);
  const during = await page.evaluate(() => ({
    scale: window.__momoDemo.scale(),
    badgeVisible: !document.querySelector('#resizeBadge').hidden,
    badge: document.querySelector('#resizeBadge').textContent,
    resizing: document.querySelector('#petWorld').classList.contains('is-resizing')
  }));
  await page.screenshot({ path: path.join(OUT, 'ui-electron-resizing.png') });
  await page.mouse.up();
  await page.waitForTimeout(280);
  const after = await petBounds();
  const afterScale = await page.evaluate(() => window.__momoDemo.scale());
  check('mouse drag on corner handle enlarges pet', during.scale > 1.03 && afterScale > 1.03, 'scale=' + afterScale.toFixed(3));
  check('resize badge shows percentage while dragging', during.badgeVisible && /^\d+%$/.test(during.badge) && during.resizing, during.badge);
  check('window size stays constant while scaling', before && after && Math.abs(before.bounds.width - after.bounds.width) <= 1 && Math.abs(before.bounds.height - after.bounds.height) <= 1,
    before && after ? before.bounds.width + 'x' + before.bounds.height + ' -> ' + after.bounds.width + 'x' + after.bounds.height : 'n/a');
  await page.screenshot({ path: path.join(OUT, 'ui-electron-resized.png') });
  await page.evaluate(() => window.__momoDemo.setScale(1));
  await page.waitForTimeout(250);

  // 2b. 缩小到最小 20%：手柄仍可抓取，进度胶囊仍可读
  const handleMin = await page.locator('#petResize').boundingBox();
  const minStartX = handleMin.x + handleMin.width / 2;
  const minStartY = handleMin.y + handleMin.height / 2;
  await page.mouse.move(minStartX, minStartY);
  await page.mouse.down();
  await page.mouse.move(minStartX - 320, minStartY - 100, { steps: 12 });
  await page.waitForTimeout(180);
  const minDuring = await page.evaluate(() => window.__momoDemo.scale());
  await page.mouse.up();
  await page.waitForTimeout(260);
  const minInfo = await page.evaluate(() => {
    const h = document.querySelector('#petResize').getBoundingClientRect();
    const p = document.querySelector('#taskPill').getBoundingClientRect();
    const f = document.querySelector('#petFloat').getBoundingClientRect();
    return {
      scale: window.__momoDemo.scale(), handleW: Math.round(h.width), handleH: Math.round(h.height),
      pillW: Math.round(p.width), pillH: Math.round(p.height), pillBottom: Math.round(p.bottom), petTop: Math.round(f.top),
      compact: document.querySelector('#petWorld').classList.contains('is-compact-ui')
    };
  });
  await page.waitForTimeout(2300); // 等调整大小的 toast 消失后再截图核对
  check('mouse drag can shrink pet down to 20%', minDuring <= 0.201 && Math.abs(minInfo.scale - 0.2) < 0.002, 'scale=' + minInfo.scale.toFixed(2));
  check('resize handle stays grabbable at 20%', minInfo.handleW >= 22 && minInfo.handleH >= 22, minInfo.handleW + 'x' + minInfo.handleH);
  check('compact task pill stays readable and above pet at 20%', minInfo.compact && minInfo.pillW >= 110 && minInfo.pillH >= 20 && minInfo.pillBottom <= minInfo.petTop + 6,
    minInfo.pillW + 'x' + minInfo.pillH + ' pillBottom=' + minInfo.pillBottom + ' petTop=' + minInfo.petTop);
  await page.screenshot({ path: path.join(OUT, 'ui-electron-min-scale.png') });
  // 20% 缩放下右键菜单也必须完整显示（不被窗口底部裁切）
  const hitMin = await page.locator('#petHit').boundingBox();
  if (hitMin) await page.mouse.click(hitMin.x + hitMin.width / 2, hitMin.y + hitMin.height / 2, { button: 'right' });
  await page.waitForTimeout(350);
  const menuMin = await page.evaluate(() => {
    const m = document.querySelector('#ctxMenu');
    if (!m || m.hidden) return null;
    const r = m.getBoundingClientRect();
    const chips = Array.from(m.querySelectorAll('.ctx-chip')).map((b) => b.getBoundingClientRect());
    return {
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      right: Math.round(r.right), bottom: Math.round(r.bottom), vw: window.innerWidth, vh: window.innerHeight,
      footerVisible: chips.length === 4 && chips.every((c) => c.width > 20 && c.height <= 34 && c.bottom <= window.innerHeight && c.bottom <= r.bottom + 1)
    };
  });
  check('context menu fully visible at 20% scale (not clipped by window)', !!menuMin && menuMin.x >= 0 && menuMin.y >= 0 && menuMin.right <= menuMin.vw && menuMin.bottom <= menuMin.vh && menuMin.footerVisible, JSON.stringify(menuMin));
  await page.evaluate(() => window.__momoDemo.closeAll());
  await page.waitForTimeout(150);
  await page.evaluate(() => window.__momoDemo.setScale(1));
  await page.waitForTimeout(280);

  // 3. 左键互动
  const hit = await page.locator('#petHit').boundingBox();
  const cx = hit.x + hit.width / 2;
  const cy = hit.y + hit.height / 2;
  await page.mouse.click(cx, cy);
  await page.waitForTimeout(320);
  const leftExpr = await page.evaluate(() => {
    const w = document.querySelector('#petWorld');
    const m = document.querySelector('#petMotion');
    return {
      expr: ['expr-happy', 'expr-shy', 'expr-cheer', 'expr-wink', 'expr-sleepy'].some((c) => w.classList.contains(c)),
      anim: ['anim-jump', 'anim-tilt', 'anim-shy', 'anim-cheer', 'anim-wiggle', 'anim-nod'].some((c) => m.classList.contains(c)),
      bubble: document.querySelector('#bubble').classList.contains('show')
    };
  });
  check('left click triggers mood expression + animation + bubble', leftExpr.expr && leftExpr.anim && leftExpr.bubble, JSON.stringify(leftExpr));

  // 4. 右键菜单 → 摸摸头
  await page.waitForTimeout(700);
  await page.mouse.click(cx, cy, { button: 'right' });
  await page.waitForTimeout(360);
  const menuVisible = await page.locator('#ctxMenu').isVisible();
  check('right click opens interaction menu', menuVisible);
  await page.screenshot({ path: path.join(OUT, 'ui-electron-menu.png') });
  if (menuVisible) {
    await page.locator('#ctxMenu [data-action="pat"]').click();
    await page.waitForTimeout(280);
    const pat = await page.evaluate(() => ({
      expr: document.querySelector('#petWorld').classList.contains('expr-happy'),
      anim: document.querySelector('#petWorld').classList.contains('action-pat'),
      text: document.querySelector('#bubbleText').textContent
    }));
    check('pat action works with expression + bubble', pat.expr && pat.anim && pat.text.length > 2, pat.text);
  } else {
    check('pat action works with expression + bubble', false, 'menu not visible');
  }

  // 5. 聊天（结合真实工作状态回答）
  await page.waitForTimeout(900);
  await page.mouse.click(cx, cy, { button: 'right' });
  await page.waitForTimeout(300);
  await page.locator('#ctxMenu [data-action="chat"]').click();
  await page.waitForTimeout(450);
  check('chat panel opens', await page.locator('#chatPanel').isVisible());
  await page.locator('#chatInput').fill('你在忙什么？');
  await page.locator('#chatInput').press('Enter');
  await page.waitForTimeout(1300);
  const reply = await page.evaluate(() => {
    const list = document.querySelectorAll('#chatMsgs .msg-pet');
    return list[list.length - 1] ? list[list.length - 1].textContent : '';
  });
  check('chat answers with real live work status', /正在|完成|空闲|步骤|进度/.test(reply), reply.slice(0, 64));
  await page.screenshot({ path: path.join(OUT, 'ui-electron-chat.png') });
  await page.locator('#chatClose').click();
  await page.waitForTimeout(300);

  // 6. 拖动桌宠位置（窗口尺寸保持不变）并复位到底部
  const beforeDrag = await petBounds();
  const hit2 = await page.locator('#petHit').boundingBox();
  const dx0 = hit2.x + hit2.width / 2;
  const dy0 = hit2.y + hit2.height / 2;
  await page.mouse.move(dx0, dy0);
  await page.mouse.down();
  await page.mouse.move(dx0 - 40, dy0 - 50, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await page.waitForTimeout(380);
  const afterDrag = await petBounds();
  check('dragging pet moves window', beforeDrag && afterDrag && (afterDrag.bounds.x !== beforeDrag.bounds.x || afterDrag.bounds.y !== beforeDrag.bounds.y),
    beforeDrag && afterDrag ? JSON.stringify(beforeDrag.bounds) + ' -> ' + JSON.stringify(afterDrag.bounds) : 'n/a');
  check('window size stays constant while moving', beforeDrag && afterDrag && Math.abs(afterDrag.bounds.width - beforeDrag.bounds.width) <= 1 && Math.abs(afterDrag.bounds.height - beforeDrag.bounds.height) <= 1,
    afterDrag ? afterDrag.bounds.width + 'x' + afterDrag.bounds.height : 'n/a');
  const resetInfo = await page.evaluate(() => window.petAPI.resetPetPosition());
  await page.waitForTimeout(280);
  const resetBounds = await petBounds();
  const resetScale = await page.evaluate(() => window.__momoDemo.scale());
  const vRight = resetBounds ? resetBounds.bounds.x + (resetBounds.bounds.width + 440 * resetScale) / 2 : 0;
  const vBottom = resetBounds ? resetBounds.bounds.y + resetBounds.bounds.height : 0;
  check('reset places visible pet at desktop bottom-right (12px right margin)',
    resetBounds && Math.abs(vBottom - (resetBounds.workArea.y + resetBounds.workArea.height)) <= 2 &&
    Math.abs(vRight - (resetBounds.workArea.x + resetBounds.workArea.width - 12)) <= 2,
    'visible right=' + vRight.toFixed(1) + ' bottom=' + vBottom.toFixed(1) + ' workArea=' + JSON.stringify(resetBounds && resetBounds.workArea));
  check('reset keeps fixed window size', resetBounds && beforeDrag && Math.abs(resetBounds.bounds.width - beforeDrag.bounds.width) <= 1 && Math.abs(resetBounds.bounds.height - beforeDrag.bounds.height) <= 1,
    resetBounds ? resetBounds.bounds.width + 'x' + resetBounds.bounds.height : 'n/a');

  // 6b. 拖到左下角 / 顶部也能停住（真实鼠标拖动）
  const visibleNow = async () => app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'MOMO 桌宠');
    return w ? { bounds: w.getBounds(), wa: screen.getPrimaryDisplay().workArea } : null;
  });
  const hit3 = await page.locator('#petHit').boundingBox();
  const hx3 = hit3.x + hit3.width / 2;
  const hy3 = hit3.y + hit3.height / 2;
  await page.mouse.move(hx3, hy3);
  await page.mouse.down();
  await page.mouse.move(Math.max(8, hx3 - 175), Math.min(700, hy3 + 90), { steps: 10 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await page.waitForTimeout(350);
  const bAfter = await visibleNow();
  const sNow = await page.evaluate(() => window.__momoDemo.scale());
  const vb = bAfter ? { x: bAfter.bounds.x + (bAfter.bounds.width - 440 * sNow) / 2, bottom: bAfter.bounds.y + bAfter.bounds.height } : null;
  const vLeft = bAfter ? bAfter.bounds.x + (bAfter.bounds.width - 440 * sNow) / 2 : 0;
  const vBottom2 = bAfter ? bAfter.bounds.y + bAfter.bounds.height : 0;
  const vTop2 = bAfter ? bAfter.bounds.y + bAfter.bounds.height - 680 * sNow : 0;
  check('real drag down-left keeps visible pet moved and inside workArea (no snap-back)',
    bAfter && vLeft >= bAfter.wa.x - 1.5 && vLeft < 860 && vBottom2 <= bAfter.wa.y + bAfter.wa.height + 1.5 && vTop2 >= bAfter.wa.y - 1.5,
    bAfter ? 'visible x=' + vLeft.toFixed(1) + ' top=' + vTop2.toFixed(1) + ' bottom=' + vBottom2.toFixed(1) : 'n/a');

  // 7. 点击头顶胶囊打开实时工作台
  const pillVisible = await page.locator('#taskPill').isVisible();
  if (pillVisible) {
    await page.locator('#taskPill').click();
    await page.waitForTimeout(1600);
    const taskWin = app.windows().find((w) => w !== page);
    check('task window opens from task pill', !!taskWin || (await app.windows()).length > 1, 'windows=' + (await app.windows()).length);
    if (taskWin) {
      await taskWin.waitForLoadState('domcontentloaded');
      await taskWin.waitForTimeout(700);
      const info = await taskWin.evaluate(() => ({
        title: document.querySelector('#heroTitle').textContent,
        source: document.querySelector('#heroSourceText').textContent,
        hasPauseVisible: !document.querySelector('#btnPause').hidden
      }));
      check('task window shows live source and hides fake pause button', /Claude/.test(info.source) && info.hasPauseVisible === false, info.source);
      await taskWin.screenshot({ path: path.join(OUT, 'ui-electron-task.png') });
    }
  } else {
    check('task window opens from task pill', true, 'skipped (idle pill)');
  }

  await app.close();
  const failed = results.filter((r) => !r.ok);
  console.log('\n--- RESULT ---');
  console.log(results.length + ' checks, ' + failed.length + ' failed');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
