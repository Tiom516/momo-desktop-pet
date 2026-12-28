/*
 * MOMO 桌宠 · 演示模式（无需真实 AI Agent）
 *
 * 用法：
 *   npm run demo                  启动桌宠 + 工作台，并按时间线自动演示完整流程
 *   npm run demo -- --loop        循环演示（适合录屏 / 展台）
 *   npm run demo -- --no-workspace 只显示桌宠，不自动打开工作台
 *   npm run demo -- --duration 30 单个周期时长参考（秒）
 *
 * 原理：使用隔离的临时 userData / 端口启动 Electron，再通过本地 HTTP 桥 /event
 * 驱动一条确定性的多 Agent 演示时间线：任务提交 → 工具调用 → Todo 进度 → 审批 → 完成。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const paths = require('../electron/paths');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const out = { loop: false, workspace: true, linger: 6000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--loop') out.loop = true;
    else if (a === '--no-workspace') out.workspace = false;
    else if (a === '--yes') { /* no-op, non-interactive friendly */ }
    else if (a === '--linger' && argv[i + 1]) { out.linger = Math.max(0, Number(argv[i + 1]) || 0); i++; }
    else if (a.startsWith('--linger=')) out.linger = Math.max(0, Number(a.slice(9)) || 0);
  }
  return out;
}

function request(port, method, urlPath, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: port, path: urlPath, method: method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
      timeout: timeoutMs || 2000
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(buf || '{}') }); }
        catch (e) { resolve({ status: res.statusCode, body: buf }); }
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch (e) { /* ignore */ } reject(new Error('timeout')); });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitHealth(port, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 20000);
  while (Date.now() < deadline) {
    try {
      const r = await request(port, 'GET', '/health', null, 800);
      if (r.status === 200 && r.body && r.body.ok) return true;
    } catch (e) { /* retry */ }
    await sleep(400);
  }
  return false;
}

function ev(agentId, sessionId, type, payload) {
  return { agentId: agentId, sessionId: sessionId, type: type, payload: payload || {} };
}

function buildTimeline() {
  const SID = 'demo-claude-01';
  return [
    { wait: 0, label: 'Claude 提交新任务', send: () => ev('claude', SID, 'prompt.submitted', { title: '为 MOMO 设计一套新皮肤', project: 'MOMO 桌宠', model: 'claude-demo' }) },
    { wait: 1600, label: '思考中', send: () => ev('claude', SID, 'agent.thinking', { detail: '分析角色设定与配色' }) },
    { wait: 1400, label: '读取角色配置', send: () => ev('claude', SID, 'tool.started', { id: 'd1', name: 'Read', input: { file_path: 'characters/momo/manifest.json' } }) },
    { wait: 1800, label: '读取完成', send: () => ev('claude', SID, 'tool.finished', { id: 'd1' }) },
    { wait: 700, label: '拆解步骤 33%', send: () => ev('claude', SID, 'todo.updated', { todos: [
      { id: 1, content: '分析角色设定与配色', status: 'completed' },
      { id: 2, content: '绘制新皮肤立绘', status: 'in_progress' },
      { id: 3, content: '运行测试并导出资源', status: 'pending' }
    ] }) },
    { wait: 1700, label: '编辑皮肤配置', send: () => ev('claude', SID, 'tool.started', { id: 'd2', name: 'Edit', input: { file_path: 'characters/momo/skins/night.json' } }) },
    { wait: 2200, label: '编辑完成', send: () => ev('claude', SID, 'tool.finished', { id: 'd2' }) },
    { wait: 600, label: '拆解步骤 66%', send: () => ev('claude', SID, 'todo.updated', { todos: [
      { id: 1, content: '分析角色设定与配色', status: 'completed' },
      { id: 2, content: '绘制新皮肤立绘', status: 'completed' },
      { id: 3, content: '运行测试并导出资源', status: 'in_progress' }
    ] }) },
    { wait: 1200, label: '执行测试命令', send: () => ev('claude', SID, 'tool.started', { id: 'd3', name: 'Bash', input: { command: 'npm test' } }) },
    { wait: 1000, label: '⏸ 请求审批（桌宠弹条）', send: () => ev('claude', SID, 'approval.requested', { id: 'demo-ap-1', title: '允许执行命令 npm test', detail: 'npm test', tool: 'Bash' }) },
    { wait: 2600, label: '弹出多 Agent 会话（豆包）', send: () => ev('doubao', 'demo-db-01', 'prompt.submitted', { title: '整理本周会议纪要', project: '豆包' }) },
    { wait: 1200, label: '✓ 审批通过', send: () => ev('claude', SID, 'approval.resolved', {}) },
    { wait: 600, label: '测试通过', send: () => ev('claude', SID, 'tool.finished', { id: 'd3' }) },
    { wait: 700, label: '步骤全部完成', send: () => ev('claude', SID, 'todo.updated', { todos: [
      { id: 1, content: '分析角色设定与配色', status: 'completed' },
      { id: 2, content: '绘制新皮肤立绘', status: 'completed' },
      { id: 3, content: '运行测试并导出资源', status: 'completed' }
    ] }) },
    { wait: 800, label: '✨ 任务完成（桌宠庆祝）', send: () => ev('claude', SID, 'turn.finished', {}) }
  ];
}

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
  } catch (e) { /* ignore */ }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const electron = paths.electronBinaryPath(ROOT);
  if (!electron) {
    console.error('未找到 Electron，请先运行 npm install（Node >= 22.12）。');
    process.exit(1);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-demo-'));
  const port = 47700 + Math.floor(Math.random() * 200);
  const empty = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const env = Object.assign({}, process.env, {
    MOMO_USER_DATA: path.join(tmp, 'user-data'),
    MOMO_BRIDGE_PORT: String(port),
    MOMO_DISABLE_WATCHER: '1',
    MOMO_CCSWITCH_DISABLE: '1',
    MOMO_SKIP_ONBOARDING: '1',
    MOMO_CLAUDE_DIR: empty('empty-claude'),
    MOMO_CODEX_DIR: empty('empty-codex'),
    MOMO_WORKBUDDY_ROOT: empty('empty-workbuddy'),
    MOMO_ANTIGRAVITY_DIR: empty('empty-antigravity')
  });
  delete env.MOMO_AGENT_TRIGGERED;
  delete env.MOMO_BRIDGE_TOKEN;
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CLAUDE_CODE_SESSION_ID;

  const extraArgs = ['--demo'];
  if (args.workspace) extraArgs.push('--open-workspace');
  const child = spawn(electron, [ROOT].concat(extraArgs), { cwd: ROOT, env: env, stdio: 'ignore', windowsHide: false });

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    killTree(child);
    setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ } }, 800);
  };
  process.on('SIGINT', () => { console.log('\n正在结束演示…'); cleanup(); setTimeout(() => process.exit(0), 900); });
  process.on('SIGTERM', () => { cleanup(); setTimeout(() => process.exit(0), 900); });
  process.on('exit', cleanup);

  console.log('MOMO 演示模式：正在启动（隔离的临时数据目录，不影响你的真实设置）…');
  const up = await waitHealth(port, 25000);
  if (!up) {
    console.error('未能连接到 MOMO 桥接服务（端口 ' + port + '），启动失败。');
    cleanup();
    process.exit(1);
  }
  console.log('演示已开始' + (args.workspace ? '（已同时打开实时工作台）' : '') + '，按 Ctrl+C 结束。\n');

  const timeline = buildTimeline();
  let cycle = 0;
  while (true) {
    cycle++;
    if (args.loop) console.log('── 第 ' + cycle + ' 轮演示 ──');
    for (const step of timeline) {
      if (step.wait) await sleep(step.wait);
      try {
        const r = await request(port, 'POST', '/event', step.send());
        if (r.status !== 200) console.log('  [跳过] ' + step.label + ' → HTTP ' + r.status);
        else console.log('  ✓ ' + step.label);
      } catch (e) {
        console.log('  [错误] ' + step.label + ' → ' + e.message);
      }
    }
    if (!args.loop) break;
    await sleep(1500);
  }

  if (args.linger > 0) {
    console.log('\n演示时间线已播放完毕，停留 ' + Math.round(args.linger / 1000) + ' 秒后自动关闭（Ctrl+C 可提前结束）…');
    await sleep(args.linger);
  }
  cleanup();
  setTimeout(() => process.exit(0), 900);
}

main().catch((e) => {
  console.error('[demo] ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
