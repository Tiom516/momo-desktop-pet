/*
 * Electron 新增功能交互测试（Playwright _electron）：
 *  - 设置中心打开 / 分页 / 修改保存 / 恢复默认
 *  - 专注计时开始、暂停、重置与桌宠胶囊联动
 *  - 健康测试告警 → 工作台告警条 + 桌宠气泡 → 稍后提醒
 *  - Hook 审批闭环：桌宠允许 / 高风险二次确认 / 工作台拒绝、Token 校验、CORS 限制
 *  - AI：mock OpenAI 服务、密钥掩码、桌宠流式聊天、任务完成自动总结卡片
 * 运行：node scripts/test-features-ui.js
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { _electron: electron } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rawRequest(port, method, urlPath, body, headers, timeoutMs) {
  return new Promise((resolve) => {
    const data = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: port, path: urlPath, method: method,
      headers: Object.assign(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}, headers || {}),
      timeout: timeoutMs || 15000
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let parsed = buf;
        try { parsed = JSON.parse(buf); } catch (e) { /* keep text */ }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch (e) {} resolve({ status: 0, error: 'timeout' }); });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const results = [];
  const check = (name, ok, extra) => {
    results.push({ name, ok: !!ok, extra: extra || '' });
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  };

  // mock LLM 服务
  let llmCalls = 0;
  const llm = http.createServer((req, res) => {
    let buf = '';
    req.on('data', (c) => { buf += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(buf || '{}'); } catch (e) { body = {}; }
      const sys = (body.messages && body.messages[0] && body.messages[0].content) || '';
      const isSummary = /工作汇报助手|任务总结|JSON/.test(sys);
      if (isSummary) {
        const content = '```json\n{"headline":"完成登录页","summary":"实现了登录表单与校验逻辑，并补齐了测试。","changes":["login.vue 登录表单","login.spec.js 测试"],"decisions":["复用现有校验组件"],"risks":["未做真机验证"],"followUps":["联调后端接口","补充无障碍检查","观察线上错误日志"]}\n```';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: content } }], usage: { prompt_tokens: 60, completion_tokens: 42 } }));
        return;
      }
      llmCalls++;
      const stream = !!body.stream;
      if (stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '这是来自测试模型的实时回复。' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: ' 我看到了当前任务。' } }], usage: { prompt_tokens: 20, completion_tokens: 12 } }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }));
      }
    });
  });
  await new Promise((resolve) => llm.listen(0, '127.0.0.1', resolve));
  const llmBase = 'http://127.0.0.1:' + llm.address().port + '/v1';

  const tmpUser = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-ui-features-'));
  const app = await electron.launch({
    executablePath: require('../electron/paths').electronBinaryPath(ROOT),
    args: ['.'],
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      MOMO_USER_DATA: tmpUser,
      MOMO_BRIDGE_PORT: process.env.MOMO_BRIDGE_PORT || '47399',
      MOMO_CLAUDE_DIR: path.join(tmpUser, 'empty-claude'),
      MOMO_CODEX_DIR: path.join(tmpUser, 'empty-codex'),
      MOMO_WORKBUDDY_ROOT: path.join(tmpUser, 'empty-workbuddy'),
      MOMO_ANTIGRAVITY_DIR: path.join(tmpUser, 'empty-antigravity'),
      MOMO_CCSWITCH_DISABLE: '1',
      MOMO_SKIP_ONBOARDING: '1', MOMO_DISABLE_WATCHER: '1'
    })
  });
  let originalSettings = null;
  let hadKey = false;
  let petPage = null;
  try {
    const pet = await app.firstWindow();
    petPage = pet;
    pet.on('pageerror', (e) => console.log('[pet pageerror]', e.message));
    await pet.waitForTimeout(2200);

    const meta = await pet.evaluate(() => window.petAPI.getMeta());
    const port = meta.bridgePort;
    if (!port) throw new Error('bridge port missing');

    originalSettings = await pet.evaluate(() => window.petAPI.getSettings());
    const aiBefore = await pet.evaluate(() => window.petAPI.aiGetState());
    hadKey = !!(aiBefore && aiBefore.config && aiBefore.config.hasKey);

    // 稳定环境：关闭跟随工作、声音与托盘通知（避免测试期间专注自动启动 / 告警铃声）
    await pet.evaluate(() => window.petAPI.updateSettings({ focus: { followWork: false }, alerts: { sound: false, notify: false } }));
    await pet.evaluate(() => window.petAPI.focusCommand({ action: 'reset' }));
    await pet.waitForTimeout(400);

    // 打开任务台
    const taskPromise = app.waitForEvent('window');
    await pet.evaluate(() => window.petAPI.openTask({}));
    const task = await taskPromise;
    task.on('pageerror', (e) => console.log('[task pageerror]', e.message));
    await task.waitForLoadState('domcontentloaded');
    await task.waitForTimeout(900);

    /* ---------------- 1. 设置中心 ---------------- */
    await task.locator('#btnSettings').click();
    await task.waitForTimeout(500);
    const settingsOpen = await task.evaluate(() => ({
      visible: !document.querySelector('#settingsModal').hidden,
      tabs: document.querySelectorAll('#settingsNav [data-settings-tab]').length,
      text: document.querySelector('#settingsBody').textContent.slice(0, 240)
    }));
    check('settings center opens with tabs', settingsOpen.visible && settingsOpen.tabs === 8 && /开机自启动|启动与窗口/.test(settingsOpen.text), JSON.stringify(settingsOpen));
    const autoRows = await task.evaluate(() => ({
      text: document.querySelector('#settingsBody').textContent.replace(/\s+/g, ' '),
      showCb: !!document.querySelector('#settingsBody [data-setting="general.autoShowOnAgent"]'),
      watchCb: !!document.querySelector('#settingsBody [data-setting="general.agentWatcher"]'),
      customCb: !!document.querySelector('#settingsBody [data-setting="general.agentWatchCustom"]'),
      showChecked: !!(document.querySelector('#settingsBody [data-setting="general.autoShowOnAgent"]') || {}).checked,
      watchChecked: !!(document.querySelector('#settingsBody [data-setting="general.agentWatcher"]') || {}).checked
    }));
    check('general settings expose Agent auto-show + background watcher toggles', /Agent 启动联动/.test(autoRows.text) && autoRows.showCb && autoRows.watchCb && autoRows.showChecked && autoRows.watchChecked, JSON.stringify({ show: autoRows.showChecked, watch: autoRows.watchChecked }));
    check('general auto-launch settings are Agent-agnostic (custom process field + generic copy)', autoRows.customCb && /适用于所有 Agent/.test(autoRows.text) && /自定义 Agent 进程名/.test(autoRows.text) && /内置识别/.test(autoRows.text) && /通用命令/.test(autoRows.text),
      autoRows.text.slice(0, 160));
    const customInput = task.locator('#settingsBody [data-setting="general.agentWatchCustom"]');
    await customInput.fill('my-agent, *my-cli*, my-agent, *');
    await customInput.dispatchEvent('change');
    await pet.waitForTimeout(700);
    const customSettings = await pet.evaluate(() => window.petAPI.getSettings());
    check('general settings custom Agent process input persists normalized rules', !!(customSettings && customSettings.general && customSettings.general.agentWatchCustom && customSettings.general.agentWatchCustom.join('|') === 'my-agent|*my-cli*'),
      JSON.stringify(customSettings && customSettings.general && customSettings.general.agentWatchCustom));
    const autoStatusCustom = await pet.evaluate(() => window.petAPI.getAutoStatus());
    check('auto status exposes generic Agent catalog + custom processes + labels', !!(autoStatusCustom && Array.isArray(autoStatusCustom.supportedAgents) && autoStatusCustom.supportedAgents.length >= 20 && autoStatusCustom.customProcesses.join('|') === 'my-agent|*my-cli*' && Array.isArray(autoStatusCustom.detectedAgentLabels) && /hook-bridge\.js --ensure-pet/.test(autoStatusCustom.genericEnsureCommand || '')),
      JSON.stringify({ supported: autoStatusCustom && autoStatusCustom.supportedAgents && autoStatusCustom.supportedAgents.length, custom: autoStatusCustom && autoStatusCustom.customProcesses, labels: autoStatusCustom && autoStatusCustom.detectedAgentLabels }));
    const motionSel = task.locator('#settingsBody [data-setting="general.motionMode"]');
    const motionDefault = (await motionSel.count()) === 1 ? await motionSel.inputValue() : '';
    await motionSel.selectOption('eco');
    await pet.waitForTimeout(800);
    const motionEcoState = await pet.evaluate(async () => {
      const s = await window.petAPI.getSettings();
      return { mode: s.general.motionMode, htmlClass: document.documentElement.className, transform: document.querySelector('#petMotion').style.transform, indeterminate: document.querySelector('#taskPill').classList.contains('is-indeterminate') };
    });
    check('general settings expose motionMode and eco applies to pet', motionDefault === 'standard' && motionEcoState.mode === 'eco' && /\bmotion-eco\b/.test(motionEcoState.htmlClass), JSON.stringify(motionEcoState));
    check('eco mode stops ambient pet clock', motionEcoState.transform === '', 'transform=' + JSON.stringify(motionEcoState.transform));
    await task.locator('#settingsBody [data-setting="general.motionMode"]').selectOption('standard');
    await pet.waitForTimeout(700);
    const motionStdState = await pet.evaluate(async () => {
      const s = await window.petAPI.getSettings();
      return { mode: s.general.motionMode, htmlClass: document.documentElement.className, transform: document.querySelector('#petMotion').style.transform };
    });
    check('restoring standard mode resumes pet animation', motionStdState.mode === 'standard' && /\bmotion-standard\b/.test(motionStdState.htmlClass) && motionStdState.transform !== '', JSON.stringify(motionStdState));
    await task.locator('#settingsNav [data-settings-tab="agents"]').click();
    await pet.waitForTimeout(450);
    const agentsDom = await task.evaluate(() => ({
      cards: document.querySelectorAll('#settingsBody .agent-card').length,
      text: document.querySelector('#settingsBody').textContent.replace(/\s+/g, ' '),
      toggles: document.querySelectorAll('#settingsBody [data-setting^="agents."]').length
    }));
    check('Agent tab lists adapters for multiple tools', agentsDom.cards >= 6 && /Claude/.test(agentsDom.text) && /Codex/.test(agentsDom.text) && /WorkBuddy/.test(agentsDom.text) && /豆包/.test(agentsDom.text) && /Antigravity/.test(agentsDom.text) && agentsDom.toggles >= 12,
      'cards=' + agentsDom.cards + ' toggles=' + agentsDom.toggles);
    const notifyCb = task.locator('#settingsBody [data-setting="agents.workbuddy.notify"]');
    await notifyCb.uncheck();
    await pet.waitForTimeout(500);
    const agentOff = await pet.evaluate(() => window.petAPI.getSettings());
    check('Agent tab per-agent notify toggle persists', agentOff && agentOff.agents && agentOff.agents.workbuddy.notify === false, JSON.stringify(agentOff && agentOff.agents && agentOff.agents.workbuddy));
    await task.locator('#settingsBody [data-setting="agents.workbuddy.notify"]').check();
    await pet.waitForTimeout(400);
    await task.screenshot({ path: path.join(OUT, 'ui-features-settings-agents.png') });
    await task.locator('#settingsNav [data-settings-tab="focus"]').click();
    await task.waitForTimeout(250);
    const workInput = task.locator('#settingsBody [data-setting="focus.workMin"]');
    await workInput.fill('30');
    await workInput.dispatchEvent('change');
    await pet.waitForTimeout(600);
    const afterWorkChange = await pet.evaluate(() => window.petAPI.getSettings());
    check('settings edit saves immediately', afterWorkChange && afterWorkChange.focus.workMin === 30, String(afterWorkChange && afterWorkChange.focus.workMin));
    await task.locator('#settingsBody [data-settings-action="reset-section"][data-section="focus"]').click();
    await pet.waitForTimeout(700);
    const afterResetSection = await pet.evaluate(() => window.petAPI.getSettings());
    check('settings reset section restores defaults', afterResetSection && afterResetSection.focus.workMin === 25, String(afterResetSection && afterResetSection.focus.workMin));
    await task.screenshot({ path: path.join(OUT, 'ui-features-settings.png') });
    await task.locator('#settingsClose').click();
    await task.waitForTimeout(250);
    check('settings modal closes', await task.evaluate(() => document.querySelector('#settingsModal').hidden));

    /* ---------------- 2. 专注计时 ---------------- */
    await task.locator('#focusToggle').click();
    await pet.waitForTimeout(1400);
    const focusRunning = await pet.evaluate(async () => {
      const st = await window.petAPI.getFocusState();
      const chip = document.querySelector('#focusChip');
      return { status: st.status, mode: st.mode, chipHidden: chip.hidden, chipText: document.querySelector('#focusChipText').textContent, remain: st.remainingSec };
    });
    check('focus timer starts from task card and pet chip appears', focusRunning.status === 'running' && !focusRunning.chipHidden && /专注 \d\d:\d\d/.test(focusRunning.chipText) && focusRunning.remain <= 25 * 60 && focusRunning.remain > 24 * 60, JSON.stringify(focusRunning));
    await pet.evaluate(() => window.__momoDemo.clickPet());
    await pet.waitForTimeout(500);
    const bubbleLayout = await pet.evaluate(() => {
      const b = document.querySelector('#bubble');
      const c = document.querySelector('#focusChip');
      const br = b.getBoundingClientRect();
      const cr = c.getBoundingClientRect();
      return { shown: b.classList.contains('show'), bubbleTop: Math.round(br.top), bubbleBottom: Math.round(br.bottom), chipTop: Math.round(cr.top), chipBottom: Math.round(cr.bottom), overlap: cr.top < br.bottom - 1 && cr.bottom > br.top + 1, scale: window.__momoDemo ? window.__momoDemo.scale() : 1 };
    });
    check('focus chip sits below speech bubble without blocking progress bubble', bubbleLayout.shown && !bubbleLayout.overlap && bubbleLayout.chipTop >= bubbleLayout.bubbleBottom + 6 * (bubbleLayout.scale || 1), JSON.stringify(bubbleLayout));
    const measureScaled = async (sc) => {
      await pet.evaluate((s) => window.__momoDemo.setScale(s), sc);
      await pet.waitForTimeout(320);
      return pet.evaluate(() => {
        const r = (sel) => { const x = document.querySelector(sel).getBoundingClientRect(); return { top: Math.round(x.top), bottom: Math.round(x.bottom), left: Math.round(x.left), right: Math.round(x.right) }; };
        const pill = r('#taskPill'), bubble = r('#bubble'), chip = r('#focusChip'), petEl = r('#petFloat');
        return { scale: window.__momoDemo.scale(), compact: document.querySelector('#petWorld').classList.contains('is-compact-ui'), bubbleShown: document.querySelector('#bubble').classList.contains('show'), pill, bubble, chip, pet: petEl, uiStacked: pill.bottom <= bubble.top + 1 && bubble.bottom <= chip.top + 1, abovePet: chip.bottom <= petEl.top + 2 };
      });
    };
    const halfScale = await measureScaled(0.5);
    check('at 50% scale task/bubble/timer stack without overlap above pet', halfScale.bubbleShown && halfScale.uiStacked && halfScale.abovePet, JSON.stringify(halfScale));
    const minScale = await measureScaled(0.2);
    check('at 20% compact scale task/bubble/timer stay readable and clear of each other and pet', minScale.bubbleShown && minScale.compact && minScale.uiStacked && minScale.abovePet && (minScale.bubble.right - minScale.bubble.left) >= 70, JSON.stringify(minScale));
    await pet.evaluate(() => window.__momoDemo.setScale(1));
    await pet.waitForTimeout(320);
    await pet.evaluate(() => window.__momoDemo.closeAll());
    await pet.waitForTimeout(500);
    const chipRestored = await pet.evaluate(() => {
      const c = document.querySelector('#focusChip');
      const b = document.querySelector('#bubble');
      const p = document.querySelector('#taskPill');
      const cr = c.getBoundingClientRect();
      const pr = p.getBoundingClientRect();
      return { bubbleShown: b.classList.contains('show'), chipTop: c.style.top, visible: !c.hidden, noOverlap: cr.top >= pr.bottom - 1 };
    });
    check('focus chip returns under task capsule after bubble hides', !chipRestored.bubbleShown && chipRestored.visible && chipRestored.chipTop !== '' && chipRestored.noOverlap, JSON.stringify(chipRestored));
    const focusTaskDom = await task.evaluate(() => ({
      time: document.querySelector('#focusTime').textContent,
      pill: document.querySelector('#focusPillText').textContent,
      toggle: document.querySelector('#focusToggle').textContent
    }));
    check('task focus card mirrors running state', /^24:\d\d$|^25:00$/.test(focusTaskDom.time) && focusTaskDom.pill === '专注中' && focusTaskDom.toggle === '暂停', JSON.stringify(focusTaskDom));
    await pet.locator('#focusChip').click();
    await pet.waitForTimeout(500);
    const focusPaused = await pet.evaluate(async () => {
      const st = await window.petAPI.getFocusState();
      return { status: st.status, chip: document.querySelector('#focusChipText').textContent };
    });
    check('clicking pet focus chip pauses timer', focusPaused.status === 'paused' && /已暂停/.test(focusPaused.chip), JSON.stringify(focusPaused));
    await task.locator('#focusReset').click();
    await pet.waitForTimeout(500);
    const focusReset = await pet.evaluate(async () => {
      const st = await window.petAPI.getFocusState();
      return { status: st.status, mode: st.mode, chipHidden: document.querySelector('#focusChip').hidden };
    });
    check('focus reset returns to idle and hides pet chip', focusReset.status === 'idle' && focusReset.mode === 'focus' && focusReset.chipHidden === true, JSON.stringify(focusReset));
    await task.screenshot({ path: path.join(OUT, 'ui-features-focus.png') });

    /* ---------------- 3. 健康告警 ---------------- */
    await pet.evaluate(() => window.petAPI.alertsTest('cpu'));
    await pet.waitForTimeout(800);
    const alertPet = await pet.evaluate(() => ({
      bubble: document.querySelector('#bubbleText').textContent,
      alertState: document.querySelector('#bubble').classList.contains('show')
    }));
    const alertTask = await task.evaluate(() => ({
      hidden: document.querySelector('#healthAlerts').hidden,
      text: document.querySelector('#healthAlerts').textContent
    }));
    check('test health alert shows on pet bubble', alertPet.bubble && /CPU/.test(alertPet.bubble), alertPet.bubble.slice(0, 60));
    check('test health alert appears in task health card', !alertTask.hidden && /CPU/.test(alertTask.text) && /稍后提醒/.test(alertTask.text), alertTask.text.slice(0, 60).replace(/\s+/g, ' '));
    await task.locator('#healthAlerts [data-alert-action="snooze"]').first().click();
    await pet.waitForTimeout(600);
    const alertAfter = await task.evaluate(() => ({ hidden: document.querySelector('#healthAlerts').hidden, alerts: window.petAPI.getAlertsState().then((s) => s.active.length) }));
    const activeCount = await pet.evaluate(async () => (await window.petAPI.getAlertsState()).active.length);
    check('snoozing alert clears active alert', alertAfter.hidden && activeCount === 0, 'active=' + activeCount);
    await task.screenshot({ path: path.join(OUT, 'ui-features-alerts.png') });

    /* ---------------- 4. 审批闭环 ---------------- */
    const binfo = await pet.evaluate(() => window.petAPI.getBridgeInfo());
    const token = binfo.token;
    check('bridge info exposes token + hook status', !!(token && token.length >= 16 && binfo.hook), 'tokenLen=' + (token || '').length);

    // Token 校验 & CORS
    const noToken = await rawRequest(port, 'POST', '/approval/request', { sessionId: 'x', tool: 'Read', input: {} }, {});
    check('approval request rejects missing token', noToken.status === 401);
    const evilCors = await rawRequest(port, 'GET', '/health', null, { Origin: 'https://evil.example' });
    const localCors = await rawRequest(port, 'GET', '/health', null, { Origin: 'http://localhost:1234' });
    check('CORS restricts untrusted origins', !evilCors.headers['access-control-allow-origin'] && localCors.headers['access-control-allow-origin'] === 'http://localhost:1234',
      'evil=' + String(evilCors.headers['access-control-allow-origin']) + ' local=' + String(localCors.headers['access-control-allow-origin']));

    // 普通审批：桌宠上点击允许
    let p1 = rawRequest(port, 'POST', '/approval/request', { agentId: 'claude', sessionId: 'ui-sess-1', tool: 'Bash', input: { command: 'npm test', description: '运行测试' }, cwd: 'F:\\Demo' }, { 'X-Momo-Token': token }, 30000);
    await pet.waitForTimeout(900);
    const apprPet = await pet.evaluate(() => ({
      bar: !document.querySelector('#approvalBar').hidden,
      text: document.querySelector('#approvalText').textContent,
      allowVisible: !document.querySelector('#approvalAllow').hidden && getComputedStyle(document.querySelector('#approvalAllow')).display !== 'none',
      detail: document.querySelector('#approvalDetail').textContent,
      riskHidden: document.querySelector('#approvalRisk').hidden
    }));
    const apprTask = await task.evaluate(() => ({
      visible: !document.querySelector('#approvalCenter').hidden,
      text: document.querySelector('#approvalCenter').textContent.replace(/\s+/g, ' ').slice(0, 120),
      items: document.querySelectorAll('#approvalList .approval-item').length
    }));
    check('hook approval shows actionable buttons on pet', apprPet.bar && /等你确认/.test(apprPet.text) && apprPet.allowVisible && /npm test/.test(apprPet.detail) && apprPet.riskHidden === true, JSON.stringify(apprPet));
    check('hook approval shows in task approval center', apprTask.visible && apprTask.items === 1 && /运行测试|允许执行命令/.test(apprTask.text), apprTask.text);
    await pet.screenshot({ path: path.join(OUT, 'ui-features-approval-pet.png') });
    await task.screenshot({ path: path.join(OUT, 'ui-features-approval-task.png') });
    await pet.locator('#approvalAllow').click();
    const res1 = await p1;
    await pet.waitForTimeout(700);
    const afterAllow = await pet.evaluate(async () => ({
      barHidden: document.querySelector('#approvalBar').hidden,
      pending: (await window.petAPI.getApprovalState()).pending.length,
      history: (await window.petAPI.getApprovalState()).history
    }));
    check('pet allow resolves hook request with allow', res1.status === 200 && res1.body && res1.body.decision === 'allow', JSON.stringify(res1.body));
    check('approval card clears and logs decision', afterAllow.barHidden && afterAllow.pending === 0 && afterAllow.history[0] && afterAllow.history[0].decision === 'allow' && afterAllow.history[0].summary === 'npm test',
      JSON.stringify(afterAllow.history[0] || null));

    // 高风险审批：二次确认
    let p2 = rawRequest(port, 'POST', '/approval/request', { agentId: 'claude', sessionId: 'ui-sess-1', tool: 'Bash', input: { command: 'rm -rf build' }, cwd: 'F:\\Demo' }, { 'X-Momo-Token': token }, 30000);
    await pet.waitForTimeout(900);
    const highPet = await pet.evaluate(() => ({
      risk: !document.querySelector('#approvalRisk').hidden,
      riskText: document.querySelector('#approvalRisk').textContent,
      allowText: document.querySelector('#approvalAllow').textContent,
      detail: document.querySelector('#approvalDetail').textContent
    }));
    check('high risk approval shows warning badge', highPet.risk && /高风险/.test(highPet.riskText) && /rm -rf build/.test(highPet.detail), JSON.stringify(highPet));
    await pet.locator('#approvalAllow').click();
    await pet.waitForTimeout(350);
    const confirmState = await task.evaluate(async () => {
      const st = await window.petAPI.getApprovalState();
      return { pending: st.pending.length };
    });
    const confirmPet = await pet.evaluate(() => document.querySelector('#approvalAllow').textContent);
    check('high risk allow requires a second click', /再次点击确认允许/.test(confirmPet) && confirmState.pending === 1, confirmPet + ' pending=' + confirmState.pending);
    await pet.locator('#approvalAllow').click();
    const res2 = await p2;
    await pet.waitForTimeout(500);
    check('high risk approval resolves as allow after confirmation', res2.status === 200 && res2.body && res2.body.decision === 'allow', JSON.stringify(res2.body));

    // 工作台拒绝
    let p3 = rawRequest(port, 'POST', '/approval/request', { agentId: 'claude', sessionId: 'ui-sess-2', tool: 'Edit', input: { file_path: 'F:\\Demo\\app.js' }, cwd: 'F:\\Demo' }, { 'X-Momo-Token': token }, 30000);
    await pet.waitForTimeout(900);
    const taskDenyVisible = await task.evaluate(() => !document.querySelector('#approvalCenter').hidden && !!document.querySelector('#approvalList [data-approval-action="deny"]'));
    if (taskDenyVisible) {
      await task.locator('#approvalList [data-approval-action="deny"]').first().click();
    } else {
      await pet.locator('#approvalDeny').click();
    }
    const res3 = await p3;
    await pet.waitForTimeout(500);
    check('deny from task approval center resolves hook request', res3.status === 200 && res3.body && res3.body.decision === 'deny', JSON.stringify(res3.body));

    /* ---------------- 5. AI 对话与完成总结 ---------------- */
    if (!hadKey) {
      await pet.evaluate((opts) => window.petAPI.updateSettings({ ai: { enabled: true, provider: 'openai-compatible', baseUrl: opts.base, model: 'mock-model', autoSummary: true, dailyLimit: 20, contextMode: 'logs' } }), { base: llmBase });
      const keyRes = await pet.evaluate(() => window.petAPI.aiSetKey({ apiKey: 'sk-ui-secret-1234' }));
      check('ai config + encrypted key saved', !!(keyRes && keyRes.ok && keyRes.config.hasKey && keyRes.config.keyTail === '1234' && keyRes.config.configured && keyRes.config.secure),
        JSON.stringify({ hasKey: keyRes.config.hasKey, tail: keyRes.config.keyTail, configured: keyRes.config.configured, secure: keyRes.config.secure }));

      // AI 设置页不回显明文
      await task.locator('#btnSettings').click();
      await task.waitForTimeout(400);
      await task.locator('#settingsNav [data-settings-tab="ai"]').click();
      await task.waitForTimeout(400);
      const aiSettingsDom = await task.evaluate(() => ({
        text: document.querySelector('#settingsBody').textContent,
        keyInputValue: (document.querySelector('#settingsApiKey') || {}).value || '',
        modeValue: (document.querySelector('#settingsBody [data-setting="ai.mode"]') || {}).value || ''
      }));
      check('AI settings shows masked key and no plaintext', /尾号 1234/.test(aiSettingsDom.text) && aiSettingsDom.text.indexOf('sk-ui-secret-1234') < 0 && aiSettingsDom.inputValue !== 'sk-ui-secret-1234' && aiSettingsDom.keyInputValue === '',
        'len=' + aiSettingsDom.text.length);
      check('AI settings shows connection mode + CC Switch auto card', /AI 连接方式/.test(aiSettingsDom.text) && /CC Switch/.test(aiSettingsDom.text) && /手动配置/.test(aiSettingsDom.text) && !!aiSettingsDom.modeValue,
        'mode=' + aiSettingsDom.modeValue);
      await task.screenshot({ path: path.join(OUT, 'ui-features-settings-ai.png') });
      await task.locator('#settingsClose').click();
      await pet.waitForTimeout(300);

      // 桌宠流式聊天
      await pet.evaluate(() => { window.__momoDemo.closeAll(); window.__momoDemo.openChat(); });
      await pet.waitForTimeout(300);
      const aiBadge = await pet.evaluate(() => !document.querySelector('#chatAiBadge').hidden);
      check('pet chat shows AI badge when configured', aiBadge);
      await pet.locator('#chatInput').fill('进度如何？');
      await pet.locator('#chatInput').press('Enter');
      await pet.waitForTimeout(1500);
      const aiReply = await pet.evaluate(() => {
        const list = document.querySelectorAll('#chatMsgs .msg-pet');
        return list[list.length - 1] ? list[list.length - 1].textContent : '';
      });
      check('pet chat uses streamed AI reply', /测试模型/.test(aiReply) && llmCalls >= 1, aiReply.slice(0, 60));
      await pet.screenshot({ path: path.join(OUT, 'ui-features-ai-chat.png') });
      await pet.evaluate(() => window.__momoDemo.closeChat());

      // 手动完成任务触发自动总结
      await rawRequest(port, 'POST', '/task', { title: 'AI 总结测试任务', phase: '已完成', progress: 100, status: 'done' });
      let summaryText = '';
      let summaryReady = false;
      for (let i = 0; i < 25; i++) {
        await task.waitForTimeout(200);
        summaryText = await task.evaluate(() => document.querySelector('#summaryBody').textContent);
        if (/完成登录页/.test(summaryText)) { summaryReady = true; break; }
      }
      check('completed task auto-generates AI summary card', summaryReady && /实现了登录表单/.test(summaryText) && /联调后端接口/.test(summaryText) && /login\.vue/.test(summaryText), summaryText.replace(/\s+/g, ' ').slice(0, 120));
      const summaryDom = await task.evaluate(() => ({
        regen: document.querySelector('#summaryRegen').textContent,
        copyHidden: document.querySelector('#summaryCopy').hidden,
        cardHidden: document.querySelector('#summaryCard').hidden
      }));
      check('summary card shows copy + regenerate actions', !summaryDom.cardHidden && summaryDom.regen === '重新生成' && summaryDom.copyHidden === false, JSON.stringify(summaryDom));
      await task.screenshot({ path: path.join(OUT, 'ui-features-summary.png') });
      const aiStateNow = await pet.evaluate(() => window.petAPI.aiGetState());
      check('ai usage counted for chat + summary', !!(aiStateNow.usage && aiStateNow.usage.calls >= 2 && aiStateNow.usage.limit === 20), JSON.stringify(aiStateNow.usage));
      await rawRequest(port, 'POST', '/task', { status: 'idle' });
      await pet.waitForTimeout(300);
    } else {
      console.log('SKIP AI tests: pre-existing API key found in user data');
    }

    // 6. Agent 启动联动：隐藏桌宠后被 Agent 触发自动显示 + 状态接口
    const autoStatus0 = await pet.evaluate(() => window.petAPI.getAutoStatus());
    check('auto status reports settings + hook/session fields', !!(autoStatus0 && autoStatus0.autoShowOnAgent === true && autoStatus0.agentWatcher === true && autoStatus0.watcherSupported === (process.platform === 'win32') && autoStatus0.hookPermissionInstalled === false && autoStatus0.hookSessionInstalled === false),
      JSON.stringify(autoStatus0));
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'MOMO 桌宠');
      if (w) w.hide();
    });
    await pet.waitForTimeout(250);
    const hiddenBefore = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'MOMO 桌宠');
      return w ? !w.isVisible() : null;
    });
    const testShow = await pet.evaluate(() => window.petAPI.testAutoShow());
    await pet.waitForTimeout(350);
    const visibleAfter = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'MOMO 桌宠');
      return w ? w.isVisible() : null;
    });
    const autoStatus1 = await pet.evaluate(() => window.petAPI.getAutoStatus());
    check('auto-show brings hidden pet back when triggered by Agent', hiddenBefore === true && testShow && testShow.shown === true && visibleAfter === true && /test/.test(autoStatus1.lastAutoTriggerReason || ''),
      JSON.stringify({ hiddenBefore, shown: testShow && testShow.shown, visibleAfter, reason: autoStatus1.lastAutoTriggerReason }));

    // 7. 自定义标题栏窗口控制（Electron）
    const tbWin = await task.evaluate(() => {
      const box = document.querySelector('#tbWin');
      const maxBtn = document.querySelector('#winMax');
      const dlg = box ? getComputedStyle(box).display : 'missing';
      const r = maxBtn ? maxBtn.getBoundingClientRect() : null;
      return { display: dlg, buttons: document.querySelectorAll('#tbWin .tb-win-btn').length, maxRight: r ? Math.round(r.right) : 0, width: window.innerWidth };
    });
    await task.locator('#winMax').click();
    await task.waitForTimeout(500);
    const maxState = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'MOMO 任务台');
      return w ? { max: w.isMaximized() } : null;
    });
    const maxIcon = await task.evaluate(() => document.querySelector('#winMaxIcon').getAttribute('data-icon'));
    await task.locator('#winMax').click();
    await task.waitForTimeout(500);
    const restoreState = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'MOMO 任务台');
      return w ? { max: w.isMaximized() } : null;
    });
    check('custom titlebar window controls visible and maximize/restore toggles icon',
      tbWin.display === 'flex' && tbWin.buttons === 3 && tbWin.maxRight <= tbWin.width && maxState && maxState.max === true && maxIcon === 'restore' && restoreState && restoreState.max === false,
      JSON.stringify({ tbWin, maxState, maxIcon, restoreState }));

    const failed = results.filter((r) => !r.ok);
    console.log('\n--- RESULT ---');
    console.log(results.length + ' checks, ' + failed.length + ' failed');
    if (failed.length) process.exitCode = 1;
  } catch (err) {
    console.error('[test-features-ui] FAILED:', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    try {
      // 恢复初始设置与测试数据
      if (petPage && originalSettings) {
        const restore = {};
        ['general', 'approval', 'ai', 'alerts', 'focus', 'security'].forEach((k) => { if (originalSettings[k]) restore[k] = originalSettings[k]; });
        await petPage.evaluate(async (payload) => {
          try {
            await window.petAPI.updateSettings(payload.restore);
            if (payload.clearKey) await window.petAPI.aiSetKey({ clear: true });
            await window.petAPI.aiClearHistory();
            await window.petAPI.aiClearSummaries();
            await window.petAPI.focusCommand({ action: 'reset' });
            await window.petAPI.alertsDismiss(null);
          } catch (e) { /* ignore */ }
        }, { restore, clearKey: !hadKey });
        await sleep(250);
      }
    } catch (e) { /* ignore */ }
    try { await app.close(); } catch (e) { /* ignore */ }
    try { llm.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(tmpUser, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    process.exit(process.exitCode || 0);
  }
})().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
