/*
 * 工作手账（Work Journal）UI 自动化测试
 *   A. 浏览器演示模式（MomoJournalDemo）：手账主页 / 筛选 / 搜索 / 详情 / 导出提示 / AI 回退 / 截图
 *   B. Electron 真实主进程 + 合成夹具（MOMO_CLAUDE_DIR / MOMO_CODEX_DIR 指向临时夹具）：
 *      视图切换、索引、详情、设置页、隐私口径切换重建、忽略会话、导出 dryRun、AI 未配置回退、本地 HTTP 桥
 * 运行：node scripts/test-journal-ui.js [--browser-only|--electron-only]
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const { chromium, _electron: electron } = require('playwright-core');
const { findChrome } = require('./find-chrome');
const { writeFixtures } = require('./fixtures/journal/make-fixtures');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const args = process.argv.slice(2);
const ONLY_BROWSER = args.includes('--browser-only');
const ONLY_ELECTRON = args.includes('--electron-only');

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); }
}

function httpGet(port, p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout: 4000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.on('timeout', () => { try { req.destroy(); } catch (e) { /* ignore */ } resolve({ status: 0, error: 'timeout' }); });
  });
}
function rawRequest(port, method, p, body, headers) {
  return new Promise((resolve) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path: p, method,
      headers: Object.assign(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}, headers || {}),
      timeout: 8000
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(buf) }); } catch (e) { resolve({ status: res.statusCode, body: buf }); } });
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.on('timeout', () => { try { req.destroy(); } catch (e) { /* ignore */ } resolve({ status: 0, error: 'timeout' }); });
    if (data) req.write(data);
    req.end();
  });
}

/* ========================================================================== */
/* A. 浏览器演示模式                                                           */
/* ========================================================================== */

async function browserPhase() {
  console.log('\n=== A. 浏览器演示模式（演示数据） ===');
  const CHROME = findChrome();
  if (!CHROME) { check('browser: chrome/edge available', false, '未找到 Chrome/Edge'); return; }
  const PORT = 4199;
  const server = spawn(process.execPath, [path.join(ROOT, 'scripts', 'serve.js')], {
    cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT) }), stdio: 'ignore'
  });
  let up = false;
  for (let i = 0; i < 50; i++) {
    const r = await httpGet(PORT, '/src/task/index.html');
    if (r.status === 200) { up = true; break; }
    await sleep(100);
  }
  check('browser: preview server started', up);
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--hide-scrollbars', '--force-device-scale-factor=1'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'zh-CN', deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push('console: ' + m.text()); });
    await page.goto('http://127.0.0.1:' + PORT + '/src/task/index.html?mode=window&view=journal', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.jv-kpis', { timeout: 8000 });

    const top = await page.evaluate(() => ({
      demoHidden: document.querySelector('#jvDemoBadge').hidden,
      viewVisible: !document.querySelector('#journalView').hidden,
      workspaceHidden: document.querySelector('.workspace').hidden,
      switchOn: document.querySelector('#viewSwitch .vs-btn.is-on').getAttribute('data-view'),
      kpis: Array.from(document.querySelectorAll('.jv-kpi')).map((k) => ({
        label: k.querySelector('.jv-kpi-label').textContent,
        value: k.querySelector('.jv-kpi-value').textContent,
        sub: k.querySelector('.jv-kpi-sub') ? k.querySelector('.jv-kpi-sub').textContent : ''
      })),
      prompts: Array.from(document.querySelectorAll('.jp-item')).map((x) => x.textContent.replace(/\s+/g, ' ').trim()),
      digest: document.querySelector('[data-jv-digest] .jv-digest-text').textContent,
      secondary: document.querySelector('.jv-kpi-secondary') ? document.querySelector('.jv-kpi-secondary').textContent : '',
      agentPills: Array.from(document.querySelectorAll('#jvAgentFilter .jv-agent-pill')).map((b) => ({ id: b.getAttribute('data-agent'), text: b.textContent })),
      searchSummary: document.querySelector('.jv-search-summary') ? document.querySelector('.jv-search-summary').textContent : '',
      hourlyBars: document.querySelectorAll('.jv-bar').length
    }));
    check('demo: journal view visible with view switch on journal', top.viewVisible && top.workspaceHidden && top.switchOn === 'journal');
    check('demo: demo badge shown', top.demoHidden === false);
    check('demo: four overview KPI tiles rendered', top.kpis.length === 4, top.kpis.length);
    check('demo: overview KPI values (prompts 3, tokens 233.6 万, cost ¥0.85, cache hit 97%, secondary sessions 1)',
      top.kpis[1].value === '3' && top.kpis[2].value === '233.6 万' && top.kpis[3].value === '¥0.85' && /缓存命中 97%/.test(top.kpis[2].sub) && /会话 1/.test(top.secondary), { kpis: top.kpis, secondary: top.secondary });
    check('demo: three prompt items with agent badge & status', top.prompts.length === 3 && /Claude/.test(top.prompts[0]) && /Safari/.test(top.prompts[0]) && /已完成/.test(top.prompts[0]), top.prompts[0]);
    check('demo: digest template rendered', /提了 3 个问题/.test(top.digest) && /233\.6 万/.test(top.digest), top.digest.slice(0, 80));
    check('demo: multi-agent filter renders pills for all / Claude / Codex', top.agentPills.length === 3 && top.agentPills.some((p) => p.id === 'claude') && top.agentPills.some((p) => p.id === 'codex'), top.agentPills);
    check('demo: today trend renders 24 hourly bars', top.hourlyBars === 24, top.hourlyBars);

    // 切到全部范围后有多 Agent 数据（今日只有 Claude；Codex 在前天）
    await page.locator('[data-jv="range"][data-range="all"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 6, null, { timeout: 5000 });
    // 多 Agent 筛选：切换到 Codex 再回到全部
    await page.locator('[data-jv="agent-pill"][data-agent="codex"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 1 && /Codex/.test(document.querySelector('.jp-list').innerText), null, { timeout: 5000 });
    const codexPillOn = await page.evaluate(() => document.querySelector('[data-jv="agent-pill"].is-on').getAttribute('data-agent'));
    check('demo: agent pill filters to Codex only', codexPillOn === 'codex' && (await page.locator('.jp-item').count()) === 1, codexPillOn);
    await page.locator('[data-jv="agent-pill"][data-agent="all"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 6, null, { timeout: 5000 });
    check('demo: switching back to all agents restores 6 prompts', (await page.locator('.jp-item').count()) === 6);

    // 工作成果 tabs
    const fileText = (await page.locator('[data-jv-work]').innerText()).replace(/\s+/g, ' ');
    check('demo: work panel lists changed files with colored diff stats', /journal-service\.js/.test(fileText) && /≈ \+210 −18/.test(fileText) && (await page.locator('[data-jv-work] .jw-add').count()) >= 1 && (await page.locator('[data-jv-work] .jw-del').count()) >= 1, fileText.slice(0, 140));
    await page.locator('[data-jv="work-tab"][data-tab="commands"]').click();
    await page.waitForTimeout(150);
    const cmdText = await page.locator('[data-jv-work]').innerText();
    check('demo: work panel commands tab shows error command', /safaridriver/.test(cmdText) && /47秒|47s/.test(cmdText), cmdText.slice(0, 160));
    await page.locator('[data-jv="work-tab"][data-tab="tools"]').click();
    await page.waitForTimeout(150);
    const toolText = await page.locator('[data-jv-work]').innerText();
    check('demo: work panel tools tab lists tool counts', /Bash|Edit|Read|Agent|执行命令/.test(toolText) && /×/.test(toolText), toolText.slice(0, 120));

    // 图表
    const charts = await page.evaluate(() => ({
      bars: document.querySelectorAll('.jv-bar').length,
      segs: document.querySelectorAll('.jt-seg').length,
      hit: document.querySelector('.jt-hit strong') ? document.querySelector('.jt-hit strong').textContent : '',
      distRows: document.querySelectorAll('.jd-row').length
    }));
    check('demo: charts render (3 daily bars in all range, token segments, hit rate, distribution incl. agents)', charts.bars === 3 && charts.segs === 4 && /%/.test(charts.hit) && charts.distRows >= 3, charts);

    // 进入详情 → 轮次时间线 → 返回
    await page.locator('.jp-item').first().click();
    await page.waitForSelector('.jd-turn', { timeout: 6000 });
    const detail = await page.evaluate(() => ({
      turns: document.querySelectorAll('.jd-turn').length,
      openTurns: document.querySelectorAll('.jd-turn.is-open').length,
      text: document.querySelector('#jvBody').innerText
    }));
    check('demo: detail view shows 3 turns, clicked turn expanded', detail.turns === 3 && detail.openTurns === 1, { t: detail.turns, o: detail.openTurns });
    check('demo: detail shows steps, reply and outcome sidebar', /login\.css/i.test(detail.text) && /最终回复|Final reply/.test(detail.text) && /(改动文件|Changed files)/.test(detail.text) && /(模型明细|Models)/.test(detail.text), detail.text.slice(0, 200));
    await page.locator('.jd-turn:not(.is-open) .jd-turn-head').first().click();
    await page.waitForTimeout(150);
    check('demo: toggling another turn expands it', (await page.locator('.jd-turn.is-open').count()) === 2);
    await page.locator('[data-jv="detail-back"]').first().click();
    await page.waitForSelector('.jv-kpis', { timeout: 5000 });

    // 全部范围 + 搜索 + 清除筛选
    await page.locator('[data-jv="range"][data-range="all"]').click();
    await page.waitForFunction(() => /6 条提问/.test(document.body.textContent), null, { timeout: 5000 });
    check('demo: range=all lists 6 prompts', (await page.locator('.jp-item').count()) === 6);
    await page.locator('#jvSearch').fill('Safari');
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 1 && /匹配 1 条提问/.test(document.body.textContent), null, { timeout: 5000 });
    const searchText = await page.locator('.jp-list').innerText();
    const markCount = await page.locator('.jp-mark').count();
    check('demo: search filters prompts (Safari → 1) with highlight & summary', (await page.locator('.jp-item').count()) === 1 && /Safari/.test(searchText) && /匹配 1 条提问/.test(await page.locator('.jv-search-summary').textContent()) && markCount >= 1, { markCount, text: searchText.slice(0, 120) });
    await page.locator('#jvSearch').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 6, null, { timeout: 5000 });
    check('demo: clearing search restores 6 prompts', (await page.locator('.jp-item').count()) === 6);

    // 「更多范围」：昨天 / 自定义（日期改动需点击「应用」）
    await page.locator('#jvRangeMore').click();
    const menuVisible = await page.locator('#jvRangeMenu').isVisible();
    await page.locator('[data-jv="range-extra"][data-range="yesterday"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 2, null, { timeout: 5000 });
    check('demo: more-range menu → yesterday shows 2 prompts', menuVisible && (await page.locator('.jp-item').count()) === 2);
    const dates = await page.evaluate(() => {
      const pad = (n) => (n < 10 ? '0' + n : '' + n);
      const f = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
      const t = new Date(); const y = new Date(); y.setDate(y.getDate() - 1);
      return { today: f(t), yesterday: f(y) };
    });
    await page.locator('#jvRangeMore').click();
    await page.locator('[data-jv="range-extra"][data-range="custom"]').click();
    await page.locator('#jvFrom').fill(dates.yesterday);
    await page.locator('#jvTo').fill(dates.today);
    await page.waitForTimeout(350);
    const beforeApply = await page.evaluate(() => ({ range: window.MomoJournal._state.range, items: document.querySelectorAll('.jp-item').length }));
    check('demo: custom date edits do not query until apply', beforeApply.range === 'yesterday' && beforeApply.items === 2, beforeApply);
    await page.locator('[data-jv="range-apply"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 5, null, { timeout: 5000 });
    check('demo: custom range applied (yesterday..today → 5 prompts)', (await page.locator('.jp-item').count()) === 5 && (await page.evaluate(() => window.MomoJournal._state.range)) === 'custom');

    // 趋势指标切换（自定义多日范围：按日柱状图）
    await page.locator('[data-jv="trend-metric"][data-metric="prompts"]').click();
    await page.waitForTimeout(120);
    const tm = await page.evaluate(() => ({ on: document.querySelector('.jv-tm-btn.is-on').getAttribute('data-metric'), y: document.querySelector('.jv-yaxis').textContent, bars: document.querySelectorAll('.jv-bar').length }));
    check('demo: trend metric switch to prompts re-renders chart', tm.on === 'prompts' && /3/.test(tm.y) && tm.bars === 2, tm);
    await page.locator('[data-jv="trend-metric"][data-metric="activeMs"]').click();
    await page.waitForTimeout(120);
    await page.locator('[data-jv="range"][data-range="all"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 6, null, { timeout: 5000 });

    // 导出提示（演示模式）：先打开导出菜单
    await page.locator('[data-jv="export-menu"]').click();
    await page.locator('[data-jv="export-md"]').click();
    await page.waitForTimeout(400);
    const toast1 = await page.evaluate(() => ({ hidden: document.querySelector('#toast').hidden, text: document.querySelector('#toast').textContent }));
    check('demo: export shows demo-data notice', toast1.hidden === false && /演示数据/.test(toast1.text), toast1);

    // AI 复盘回退
    await page.locator('[data-jv="digest-ai"]').click();
    await page.waitForSelector('.jv-digest-note', { timeout: 5000 });
    const aiFallback = await page.evaluate(() => ({
      note: document.querySelector('.jv-digest-note').textContent,
      text: document.querySelector('[data-jv-digest] .jv-digest-text').textContent
    }));
    check('demo: AI review falls back to template with notice', /AI 复盘暂不可用/.test(aiFallback.note) && /提了 6 个问题/.test(aiFallback.text), aiFallback.note.slice(0, 80));

    // 回到今日并截图
    await page.locator('[data-jv="range"][data-range="today"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.jp-item').length === 3, null, { timeout: 5000 });
    await page.waitForTimeout(250);
    fs.mkdirSync(OUT, { recursive: true });
    await page.evaluate(() => { const b = document.querySelector('.jv-body'); if (b) b.scrollTop = 0; });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT, 'journal-browser.png') });
    await page.locator('.jp-item').first().click();
    await page.waitForSelector('.jd-turn', { timeout: 5000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, 'journal-browser-detail.png') });
    check('demo: no page/console errors', errors.length === 0, errors.join(' | '));
  } finally {
    try { await browser.close(); } catch (e) { /* ignore */ }
    try { server.kill(); } catch (e) { /* ignore */ }
  }
}

/* ========================================================================== */
/* B. Electron 真实主进程 + 合成夹具                                            */
/* ========================================================================== */

async function electronPhase() {
  console.log('\n=== B. Electron 集成（合成夹具） ===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-journal-ui-'));
  const fx = writeFixtures(tmp, { now: Date.now() });
  const userData = path.join(tmp, 'userdata');
  fs.mkdirSync(userData, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'config', 'model-pricing.example.json'), path.join(userData, 'model-pricing.json'));
  const port = 47397;
  const app = await electron.launch({
    executablePath: require('../electron/paths').electronBinaryPath(ROOT),
    args: ['.'],
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      MOMO_USER_DATA: userData,
      MOMO_BRIDGE_PORT: String(port),
      MOMO_CLAUDE_DIR: fx.claudeDir,
      MOMO_CODEX_DIR: fx.codexDir,
      MOMO_WORKBUDDY_ROOT: path.join(tmp, 'empty-workbuddy'),
      MOMO_ANTIGRAVITY_DIR: path.join(tmp, 'empty-antigravity'),
      MOMO_CCSWITCH_DISABLE: '1',
      MOMO_SKIP_ONBOARDING: '1',
      MOMO_DISABLE_WATCHER: '1'
    })
  });
  try {
    const pet = await app.firstWindow();
    await pet.waitForTimeout(1500);
    const token = fs.readFileSync(path.join(userData, 'bridge-token.txt'), 'utf8').trim();
    check('electron: bridge token exists', token.length > 8);

    // 从桌宠打开任务台的手账视图
    const taskPromise = app.waitForEvent('window');
    await pet.evaluate(() => window.petAPI.openTask({ view: 'journal' }));
    const task = await taskPromise;
    const taskErrors = [];
    task.on('pageerror', (e) => taskErrors.push(e.message));
    await task.waitForLoadState('domcontentloaded');
    await task.waitForSelector('.jv-kpis', { timeout: 20000 });
    await task.waitForTimeout(400);

    const initial = await task.evaluate(() => ({
      view: !document.querySelector('#journalView').hidden,
      demoHidden: document.querySelector('#jvDemoBadge').hidden,
      switchOn: document.querySelector('#viewSwitch .vs-btn.is-on').getAttribute('data-view'),
      kpis: Array.from(document.querySelectorAll('.jv-kpi')).map((k) => k.querySelector('.jv-kpi-value').textContent + ' || ' + (k.querySelector('.jv-kpi-sub') ? k.querySelector('.jv-kpi-sub').textContent : '')),
      secondary: document.querySelector('.jv-kpi-secondary') ? document.querySelector('.jv-kpi-secondary').textContent : '',
      agentPills: Array.from(document.querySelectorAll('#jvAgentFilter .jv-agent-pill')).map((b) => ({ id: b.getAttribute('data-agent'), text: b.textContent })),
      promptCount: document.querySelectorAll('.jp-item').length,
      promptsText: document.querySelector('.jp-list').innerText
    }));
    check('electron: task opens directly on journal view', initial.view && initial.switchOn === 'journal');
    check('electron: real index (not demo) badge hidden', initial.demoHidden === true);
    check('electron: today overview = 4 prompts / 1.4 万 tokens / 2 sessions', initial.kpis[1].indexOf('4 ||') === 0 && initial.kpis[2].indexOf('1.4 万 ||') === 0 && /会话 2/.test(initial.secondary), { kpis: initial.kpis, secondary: initial.secondary });
    check('electron: cost tile shows partial coverage with ≈ and unpriced model', /≈¥0\.141/.test(initial.kpis[3]) && /覆盖 96%/.test(initial.kpis[3]) && /gpt-5-codex/.test(initial.kpis[3]), initial.kpis[3]);
    check('electron: 4 prompt items incl. Claude + Codex, noise filtered', initial.promptCount === 4 && /Codex/.test(initial.promptsText) && /再写一份迁移说明/.test(initial.promptsText) && !/Caveat|command-name|子代理/.test(initial.promptsText), initial.promptCount);
    check('electron: multi-agent filter renders all / Claude / Codex pills', initial.agentPills.length === 3 && initial.agentPills.some((p) => p.id === 'claude') && initial.agentPills.some((p) => p.id === 'codex'), initial.agentPills);

    // 多 Agent 筛选（真实索引）：仅 Codex → 仅 Claude → 全部
    await task.locator('[data-jv="agent-pill"][data-agent="codex"]').click();
    await task.waitForFunction(() => document.querySelectorAll('.jp-item').length === 1 && /Codex/.test(document.querySelector('.jp-list').innerText), null, { timeout: 6000 });
    check('electron: agent=codex filter shows only the Codex prompt', (await task.locator('.jp-item').count()) === 1 && /Codex/.test(await task.locator('.jp-list').innerText()));
    await task.locator('[data-jv="agent-pill"][data-agent="claude"]').click();
    await task.waitForFunction(() => document.querySelectorAll('.jp-item').length === 3 && !/Codex/.test(document.querySelector('.jp-list').innerText), null, { timeout: 6000 });
    check('electron: agent=claude filter shows 3 Claude prompts', (await task.locator('.jp-item').count()) === 3);
    await task.locator('[data-jv="agent-pill"][data-agent="all"]').click();
    await task.waitForFunction(() => document.querySelectorAll('.jp-item').length === 4, null, { timeout: 6000 });
    check('electron: switching back to all agents restores 4 prompts', (await task.locator('.jp-item').count()) === 4);

    // 详情
    await task.locator('.jp-item:has-text("再写一份迁移说明")').click();
    await task.waitForSelector('.jd-turn', { timeout: 6000 });
    const detail = await task.evaluate(() => ({
      turns: document.querySelectorAll('.jd-turn').length,
      text: document.querySelector('#jvBody').innerText
    }));
    check('electron: detail of session A shows 3 turns and Write step on migration.md', detail.turns === 3 && /migration\.md/.test(detail.text) && /Write/.test(detail.text), detail.text.slice(0, 200));
    await task.screenshot({ path: path.join(OUT, 'journal-electron-detail.png') }).catch(() => {});
    await task.locator('[data-jv="detail-back"]').first().click();
    await task.waitForSelector('.jv-kpis', { timeout: 6000 });

    // 视图切换回当前任务，再切回手账
    await task.locator('#viewSwitch [data-view="task"]').click();
    await task.waitForTimeout(300);
    const taskView = await task.evaluate(() => ({ jvHidden: document.querySelector('#journalView').hidden, wsHidden: document.querySelector('.workspace').hidden }));
    check('electron: switching back to task view restores workspace', taskView.jvHidden === true && taskView.wsHidden === false, taskView);
    await task.locator('#viewSwitch [data-view="journal"]').click();
    await task.waitForSelector('.jv-kpis', { timeout: 6000 });
    check('electron: switching to journal again renders data', (await task.locator('.jp-item').count()) === 4);

    // 设置中心 → 工作手账
    await task.locator('#btnSettings').click();
    await task.locator('#settingsNav [data-settings-tab="journal"]').click();
    await task.waitForTimeout(500);
    const settingsText = await task.evaluate(() => document.querySelector('#settingsBody').innerText);
    check('electron: settings journal tab renders sections & data dir', /启用手账整理/.test(settingsText) && /记录提问与回复正文/.test(settingsText) && /清空手账索引/.test(settingsText) && /数据目录/.test(settingsText), settingsText.slice(0, 200));
    check('electron: settings shows source status cards (Claude/Codex indexed, bridge reserved)', /Claude Code/.test(settingsText) && /已索引 \d+ 个会话/.test(settingsText) && /未检测到目录|已检测到目录/.test(settingsText) && /预留/.test(settingsText) && /后续版本接入/.test(settingsText), settingsText.slice(0, 320));

    // 关闭正文记录 → 自动按新口径重建
    await task.locator('#settingsBody input[data-setting="journal.recordPromptText"]').click();
    await task.waitForTimeout(1800);
    let redacted = await task.evaluate(() => window.petAPI.journalGetOverview({ range: 'today' }));
    check('electron: disabling prompt recording rebuilds index with redacted text', redacted.ok && redacted.kpis.tokens.total === 13600 && redacted.prompts.length === 4 && redacted.prompts.every((p) => p.promptRedacted === true && p.prompt.length <= 40), { t: redacted.kpis && redacted.kpis.tokens.total, r: redacted.prompts && redacted.prompts.map((p) => p.promptRedacted) });
    const sessionFiles = fs.readdirSync(path.join(userData, 'journal', 'sessions'));
    const diskTurns = [];
    for (const f of sessionFiles) {
      const raw = JSON.parse(fs.readFileSync(path.join(userData, 'journal', 'sessions', f), 'utf8'));
      for (const t of raw.turns || []) diskTurns.push(t);
    }
    const diskRaw = sessionFiles.map((f) => fs.readFileSync(path.join(userData, 'journal', 'sessions', f), 'utf8')).join('\n');
    check('electron: redacted index stores flags & summary only (no unredacted turn)', diskRaw.indexOf('"promptRedacted":false') < 0 && diskTurns.length === 5 && diskTurns.every((t) => t.promptRedacted === true && t.prompt.length <= 40 && (t.reply || '').length <= 40), { turns: diskTurns.length, prompts: diskTurns.map((t) => t.prompt.length) });
    // 恢复记录正文 → 重建
    await task.locator('#settingsBody input[data-setting="journal.recordPromptText"]').click();
    await task.waitForTimeout(1800);
    let restored = await task.evaluate(() => window.petAPI.journalGetOverview({ range: 'today' }));
    check('electron: re-enabling prompt recording rebuilds full index', restored.ok && restored.kpis.tokens.total === 13600 && restored.prompts.every((p) => p.promptRedacted === false) && restored.prompts.some((p) => p.prompt === '再写一份迁移说明'));

    // 关闭设置，测试忽略会话
    await task.locator('#settingsClose').click();
    await task.waitForTimeout(300);
    await task.locator('.jp-item').first().click();
    await task.waitForSelector('.jd-turn', { timeout: 6000 });
    await task.locator('[data-jv="ignore-session"]').click();
    await task.waitForTimeout(900);
    const ignoredView = await task.evaluate(() => ({ note: !!document.querySelector('.jd-ignored-note'), btn: document.querySelector('[data-jv="ignore-session"]').textContent }));
    check('electron: ignoring session shows note & restore button', ignoredView.note && /恢复此会话/.test(ignoredView.btn), ignoredView);
    await task.locator('[data-jv="detail-back"]').first().click();
    await task.waitForSelector('.jv-kpis', { timeout: 6000 });
    await task.waitForTimeout(800);
    const afterIgnore = await task.evaluate(() => ({ count: document.querySelectorAll('.jp-item').length, kpi: document.querySelector('[data-kpi="prompts"]').textContent }));
    check('electron: ignoring codex session leaves Claude session only (3 prompts, 1 session)', afterIgnore.count === 3 && /提问\s*3/.test(afterIgnore.kpi), afterIgnore);
    await task.evaluate(() => window.petAPI.journalUpdateSettings({ ignoredSessions: [] }));
    await task.evaluate(() => { window.petAPI.journalRefresh(); });
    await task.evaluate(() => window.MomoJournal.reload());
    await task.waitForFunction(() => document.querySelectorAll('.jp-item').length === 4, null, { timeout: 6000 });
    check('electron: restoring ignored session brings prompts back', (await task.locator('.jp-item').count()) === 4);

    // 导出 dryRun（绕过系统保存对话框，验证生成内容）
    const expMd = await task.evaluate(() => window.petAPI.journalExport({ format: 'md', range: 'all', dryRun: true, redact: true }));
    check('electron: markdown export generated', expMd.ok && /^# MOMO 工作手账/.test(expMd.text) && /## 你问了什么/.test(expMd.text) && /帮我修复登录页在 Safari 下的样式错位/.test(expMd.text) && /^momo-journal-all-.*\.md$/.test(expMd.filename), expMd.filename);
    const expJson = await task.evaluate(() => window.petAPI.journalExport({ format: 'json', range: 'all', dryRun: true, redact: true }));
    let parsed = null; try { parsed = JSON.parse(expJson.text); } catch (e) { parsed = null; }
    check('electron: json export valid with 5 prompts across all range', !!parsed && parsed.kpis.prompts === 5 && parsed.prompts.length === 5 && Array.isArray(parsed.deliverables.files), parsed && parsed.kpis && parsed.kpis.prompts);

    // AI 复盘：未配置模型 → 失败并回退模板
    const aiRes = await task.evaluate(() => window.petAPI.journalSummarize({ style: 'ai', range: 'today' }));
    check('electron: AI digest without configuration returns fallback template', aiRes.ok === false && typeof aiRes.fallbackText === 'string' && /提了 4 个问题/.test(aiRes.fallbackText), { code: aiRes.code, msg: aiRes.message });
    const tpl = await task.evaluate(() => window.petAPI.journalSummarize({ style: 'template', range: 'today' }));
    check('electron: template digest via IPC', tpl.ok && tpl.source === 'template' && /提了 4 个问题/.test(tpl.text));

    // 本地 HTTP 桥只读接口
    const h1 = await rawRequest(port, 'GET', '/journal/overview?range=today');
    check('http: GET /journal/overview?range=today', h1.status === 200 && h1.body && h1.body.ok && h1.body.kpis.prompts === 4 && h1.body.kpis.tokens.total === 13600, h1.status);
    const h2 = await rawRequest(port, 'GET', '/journal/sessions?range=today');
    check('http: GET /journal/sessions', h2.status === 200 && h2.body.sessions.length === 2);
    const h3 = await rawRequest(port, 'GET', '/journal/session?key=' + encodeURIComponent(fx.sessionA.key));
    check('http: GET /journal/session', h3.status === 200 && h3.body.ok && h3.body.session.turns.length === 3);
    const h4 = await rawRequest(port, 'GET', '/journal/digest?range=today');
    check('http: GET /journal/digest', h4.status === 200 && h4.body.ok && /提了 4 个问题/.test(h4.body.text));
    const h5 = await rawRequest(port, 'POST', '/journal/refresh', {});
    check('http: POST /journal/refresh requires token', h5.status === 401, h5.status);
    const h6 = await rawRequest(port, 'POST', '/journal/refresh', {}, { 'X-Momo-Token': token });
    check('http: POST /journal/refresh with token succeeds', h6.status === 200 && h6.body.ok === true, h6.status);

    // 截图（主页）
    await task.locator('[data-jv="range"][data-range="today"]').click();
    await task.waitForFunction(() => document.querySelectorAll('.jp-item').length === 4, null, { timeout: 6000 });
    await task.waitForTimeout(500);
    fs.mkdirSync(OUT, { recursive: true });
    await task.screenshot({ path: path.join(OUT, 'journal-electron.png') }).catch(() => {});
    check('electron: no page errors in task window', taskErrors.length === 0, taskErrors.join(' | '));
  } finally {
    try { await app.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

(async () => {
  try {
    if (!ONLY_ELECTRON) await browserPhase();
    if (!ONLY_BROWSER) await electronPhase();
  } catch (e) {
    failed++;
    console.error('UNCAUGHT', e && e.stack ? e.stack : e);
  }
  console.log('\n[' + (failed ? 'FAILED' : 'OK') + '] journal UI tests: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
