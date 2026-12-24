/*
 * MOMO 桌宠 · Agent 启动后台监听进程
 * 由 Windows 登录启动脚本（或主进程）以 ELECTRON_RUN_AS_NODE=1 启动：
 *   - 每 2.5 秒轻量检查一次进程列表
 *   - 发现相关 Agent 新打开，且 MOMO 桌宠未运行时，自动拉起桌宠
 *   - 读取 settings.general.autoShowOnAgent / agentWatcher；关闭时自动退出
 *   - 单实例：通过 userData/agent-watch.pid 避免重复运行
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { agentLabels, createAgentProcessDetector, normalizeCustomProcesses } = require('./agent-processes');
const { pidFilePath } = require('./startup-watcher');
const paths = require('./paths');

function userDataDir() {
  return paths.userDataDir();
}

function readSettings(userData) {
  try { return JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')); } catch (e) { return {}; }
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!n || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

function checkHealth(port, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
    const req = http.get({ host: '127.0.0.1', port: port, path: '/health', timeout: timeoutMs || 600 }, (res) => {
      res.resume();
      finish(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('timeout', () => { try { req.destroy(); } catch (e) { /* ignore */ } finish(false); });
    req.on('error', () => finish(false));
  });
}

function launchPet(opts) {
  opts = opts || {};
  const appRoot = opts.appRoot || path.resolve(__dirname, '..');
  const electronPath = opts.electronPath || process.execPath;
  const userData = opts.userDataDir || userDataDir();
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  env.MOMO_USER_DATA = userData;
  env.MOMO_AGENT_TRIGGERED = '1';
  if (opts.source) env.MOMO_AGENT_SOURCE = String(opts.source);
  const packaged = opts.packaged != null ? !!opts.packaged : (process.env.MOMO_PACKAGED === '1' || /app\.asar/.test(appRoot));
  const spec = paths.petLaunchSpec({ electronPath: electronPath, appRoot: appRoot, packaged: packaged });
  const args = spec.args.concat(['--agent-triggered']);
  try {
    const child = spawn(electronPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      cwd: spec.cwd,
      env: env
    });
    child.unref();
    return { ok: true, pid: child.pid };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function createWatcher(opts) {
  opts = opts || {};
  const userData = opts.userDataDir || userDataDir();
  const port = Number(opts.port || process.env.MOMO_BRIDGE_PORT) || 0;
  const pollMs = opts.pollMs || 2500;
  const getSettings = opts.getSettings || (() => readSettings(userData));
  // 通用检测器：内置进程清单 + node/python 等 CLI 命令行 + 设置里的自定义进程
  const detector = opts.detector || createAgentProcessDetector({ platform: opts.platform });
  const listAgents = opts.listAgents || ((info) => detector.detect((info && info.customProcesses) || []));
  // 生产环境（默认检测器）：桌宠运行中时不扫描进程与命令行，避免与主进程重复消耗资源；
  // 仅在桌宠关闭时监听新打开的 Agent 并自动拉起。单元测试注入 listAgents 时默认关闭该行为。
  const watchHealth = opts.watchHealth === true || (opts.watchHealth !== false && !opts.listAgents);
  const healthCheck = opts.checkHealth || checkHealth;
  const healthIntervalMs = Number(opts.healthIntervalMs) >= 0 ? Number(opts.healthIntervalMs) : 5000;
  const ensurePet = opts.ensurePet || (async (info) => {
    if (await checkHealth(port || readPort(getSettings()), 700)) return { already: true };
    return launchPet({
      appRoot: opts.appRoot,
      electronPath: opts.electronPath,
      userDataDir: userData,
      source: info && info.agents ? info.agents.join(',') : ''
    });
  });
  const state = {
    agents: [],
    seen: new Set(),
    launchingUntil: 0,
    lastLaunch: null,
    stopped: false,
    timer: null,
    initialBaselineDone: false,
    petRunning: false,
    nextHealthCheckAt: 0,
    needBaseline: false
  };

  function readPort(s) {
    const p = Number(s && s.security && s.security.bridgePort);
    return p >= 1024 && p <= 65535 ? p : 47321;
  }

  async function poll() {
    if (state.stopped) return { stopped: true };
    const s = getSettings() || {};
    const g = s.general || {};
    if (g.autoShowOnAgent === false || g.agentWatcher === false) {
      return { disabled: true, agents: state.agents };
    }
    const prePort = port || readPort(s);
    if (watchHealth) {
      const nowH = Date.now();
      if (state.petRunning && nowH < state.nextHealthCheckAt) {
        return { agents: state.agents, launched: null, running: true, skipped: true };
      }
      let up = false;
      try { up = await healthCheck(prePort, 600); } catch (e) { up = false; }
      state.nextHealthCheckAt = nowH + healthIntervalMs;
      if (up) {
        state.petRunning = true;
        state.agents = state.agents || [];
        return { agents: state.agents, launched: null, running: true, skipped: true };
      }
      if (state.petRunning) {
        // 桌宠从运行变为关闭：先把当前已存在的 Agent 作为基线，之后新打开才拉起
        state.petRunning = false;
        state.needBaseline = true;
      }
    }
    let detected;
    const custom = normalizeCustomProcesses(g.agentWatchCustom);
    try { detected = await listAgents({ customProcesses: custom }); } catch (e) { detected = { agents: [] }; }
    const current = (detected && detected.agents) || [];
    state.agents = current;
    if (state.needBaseline) {
      state.needBaseline = false;
      state.initialBaselineDone = true;
      state.seen = new Set(current);
      return { agents: current, launched: null, baseline: true };
    }
    if (opts.skipInitialLaunch && !state.initialBaselineDone) {
      state.initialBaselineDone = true;
      state.seen = new Set(current);
      return { agents: current, launched: null };
    }
    const previous = state.seen;
    const fresh = current.filter((a) => !previous.has(a));
    state.seen = new Set(current);
    if (!fresh.length) return { agents: current, launched: null };
    const now = Date.now();
    if (now < state.launchingUntil) return { agents: current, launched: null };
    const checkPort = port || readPort(s);
    state.launchingUntil = now + 8000;
    let res;
    try {
      res = await ensurePet({ agents: fresh, labels: agentLabels(fresh, custom), port: checkPort, customProcesses: custom });
    } catch (e) {
      res = { ok: false, error: e && e.message ? e.message : String(e) };
    }
    state.lastLaunch = Object.assign({ at: now, agents: fresh }, res || {});
    return { agents: current, launched: state.lastLaunch };
  }

  function start() {
    if (state.timer) return state;
    poll().catch(() => {});
    state.timer = setInterval(() => { poll().catch(() => {}); }, pollMs);
    return state;
  }

  function stop() {
    state.stopped = true;
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
  }

  return { state: state, poll: poll, start: start, stop: stop };
}

function acquirePidLock(userData) {
  const file = pidFilePath(userData);
  try {
    fs.mkdirSync(userData, { recursive: true });
  } catch (e) { /* ignore */ }
  try {
    const cur = Number(fs.readFileSync(file, 'utf8').trim());
    if (cur && cur !== process.pid && pidAlive(cur)) return false;
  } catch (e) { /* no lock */ }
  try { fs.writeFileSync(file, String(process.pid), 'utf8'); } catch (e) { /* ignore */ }
  return true;
}

function releasePidLock(userData) {
  const file = pidFilePath(userData);
  try {
    const cur = Number(fs.readFileSync(file, 'utf8').trim());
    if (cur === process.pid) fs.unlinkSync(file);
  } catch (e) { /* ignore */ }
}

if (require.main === module) {
  const userData = userDataDir();
  if (!acquirePidLock(userData)) {
    process.exit(0);
  }
  let stopped = false;
  const watcher = createWatcher({ userDataDir: userData, skipInitialLaunch: process.env.MOMO_WATCHER_SKIP_INITIAL === '1' });
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    try { watcher.stop(); } catch (e) { /* ignore */ }
    releasePidLock(userData);
  };
  process.on('exit', cleanup);
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });
  const tick = async () => {
    if (stopped) return;
    let res;
    try { res = await watcher.poll(); } catch (e) { res = null; }
    if (res && res.disabled) {
      cleanup();
      process.exit(0);
      return;
    }
    setTimeout(tick, 2500);
  };
  tick();
  // 初次先写 pid，再开始轮询；不持有事件循环以外的资源
  const keepAlive = setInterval(() => {}, 60000);
  if (keepAlive.unref) keepAlive.unref();
}

module.exports = { createWatcher, launchPet, checkHealth, readSettings, userDataDir, acquirePidLock, releasePidLock };
