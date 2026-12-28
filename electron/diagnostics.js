/*
 * MOMO 桌宠 · 共享环境诊断（CLI `momo-pet doctor` 与主进程 IPC `app:diagnose` 共用）
 * 只读检查，不创建/修改任何文件。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const paths = require('./paths');
const hookInstaller = require('./hook-installer');
const startupWatcher = require('./startup-watcher');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

function resolveUserData(opts) {
  opts = opts || {};
  return opts.userData || paths.userDataDir();
}

function resolveClaudeDir(opts) {
  opts = opts || {};
  if (opts.claudeDir) return opts.claudeDir;
  if (process.env.MOMO_CLAUDE_DIR) return process.env.MOMO_CLAUDE_DIR;
  return path.join(os.homedir(), '.claude');
}

function resolvePort(userData, explicitPort) {
  if (explicitPort && Number(explicitPort) >= 1024 && Number(explicitPort) <= 65535) return Number(explicitPort);
  if (process.env.MOMO_BRIDGE_PORT) {
    const p = Number(process.env.MOMO_BRIDGE_PORT);
    if (p >= 1024 && p <= 65535) return p;
  }
  const s = readJson(paths.settingsPath(userData), {}) || {};
  const p = Number(s && s.security && s.security.bridgePort);
  return p >= 1024 && p <= 65535 ? p : 47321;
}

function appVersion() {
  try { return require(path.join(paths.APP_ROOT, 'package.json')).version || ''; } catch (e) { return ''; }
}

function electronInfo(appRoot) {
  const root = appRoot || paths.APP_ROOT;
  const binary = paths.electronBinaryPath(root);
  let version = '';
  try { version = require(path.join(root, 'node_modules', 'electron', 'package.json')).version || ''; } catch (e) { version = ''; }
  if (!version) version = paths.electronVersion(root);
  return { binary: binary, version: version, ok: !!binary && fs.existsSync(binary) };
}

function whichSync(cmd) {
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { timeout: 2500, encoding: 'utf8', windowsHide: true });
    return r.status === 0 ? String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '' : '';
  } catch (e) { return ''; }
}

function detectAgents() {
  const home = os.homedir();
  const list = [];
  function add(id, label, pathsList, extra) {
    const found = pathsList.some((p) => { try { return !!p && fs.existsSync(p); } catch (e) { return false; } });
    list.push(Object.assign({ id: id, label: label, detected: found, paths: pathsList.filter(Boolean), bin: extra && extra.bin ? extra.bin : '' }, extra || {}));
  }
  const claudeBin = whichSync('claude');
  add('claude', 'Claude Code / CC-GUI', [process.env.MOMO_CLAUDE_DIR || path.join(home, '.claude')], { bin: claudeBin });
  const codexBin = whichSync('codex');
  add('codex', 'Codex CLI', [process.env.MOMO_CODEX_DIR || path.join(home, '.codex')], { bin: codexBin });
  const wbBin = whichSync('workbuddy');
  add('workbuddy', 'WorkBuddy', [process.env.MOMO_WORKBUDDY_ROOT || path.join(home, 'WorkBuddy-cd'), path.join(home, '.workbuddy')], { bin: wbBin });
  const agPaths = process.env.MOMO_ANTIGRAVITY_DIR
    ? process.env.MOMO_ANTIGRAVITY_DIR.split(path.delimiter).filter(Boolean)
    : [path.join(home, '.gemini', 'antigravity'), path.join(home, '.gemini', 'antigravity-ide'), path.join(home, '.antigravity'), path.join(home, '.antigravity-ide')];
  add('antigravity', 'Antigravity', agPaths, { bin: '' });
  return list;
}

function httpBridgeJson(port, pathname, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: port, path: pathname, timeout: timeoutMs || 900 }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(buf || '{}') }); }
        catch (e) { resolve({ status: res.statusCode, body: buf }); }
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch (e) { /* ignore */ } reject(new Error('timeout')); });
    req.on('error', reject);
  });
}

async function healthCheck(port, timeoutMs) {
  try {
    const r = await httpBridgeJson(port, '/health', timeoutMs || 800);
    return r.status === 200 ? r.body : null;
  } catch (e) { return null; }
}

async function runDiagnostics(opts) {
  opts = opts || {};
  const appRoot = opts.appRoot || paths.APP_ROOT;
  const userData = resolveUserData(opts);
  const claudeDir = resolveClaudeDir(opts);
  const port = resolvePort(userData, opts.port);
  const checks = [];
  function add(id, status, detail) { checks.push({ id: id, name: id, status: status, detail: detail || '' }); }

  const ver = String(process.versions.node || '0').split('.').map((n) => Number(n) || 0);
  const nodeOk = ver[0] > 22 || (ver[0] === 22 && ver[1] >= 12);
  const ei = electronInfo(appRoot);
  // 运行期可在更早 Node 上工作；但全新安装 Electron 45 需要 Node >= 22.12
  add('node', nodeOk ? 'ok' : (ei.ok ? 'warn' : 'fail'), 'Node ' + process.version + (nodeOk ? '' : '（全新 npm install 需要 >= 22.12；已有 Electron 时可继续使用，建议升级）'));
  add('platform', 'ok', process.platform + ' ' + process.arch);
  add('electron', ei.ok ? 'ok' : 'fail', ei.ok ? ('Electron ' + (ei.version || '?') + ' · ' + ei.binary) : '未安装或二进制缺失，请使用 Node >= 22.12 运行 npm install');

  const petHtml = path.join(appRoot, 'src', 'pet', 'index.html');
  const charsDir = paths.resolveUnpacked(path.join(appRoot, 'characters'));
  add('app-files', fs.existsSync(petHtml) && fs.existsSync(charsDir) ? 'ok' : 'fail', appRoot);

  // 只检查可写性，不主动创建目录（避免诊断产生副作用）
  let writable = false;
  try {
    if (fs.existsSync(userData)) {
      fs.accessSync(userData, fs.constants.W_OK);
      writable = true;
    } else {
      let parent = path.dirname(path.resolve(userData));
      while (parent && !fs.existsSync(parent)) {
        const up = path.dirname(parent);
        if (up === parent) break;
        parent = up;
      }
      fs.accessSync(parent, fs.constants.W_OK);
      writable = true;
    }
  } catch (e) { writable = false; }
  add('user-data', writable ? 'ok' : 'fail', userData + (fs.existsSync(userData) ? '' : '（尚未创建，首次运行自动创建）'));

  const health = await healthCheck(port, opts.healthTimeoutMs || 900);
  add('bridge', health ? 'ok' : 'warn', health ? ('运行中 · 127.0.0.1:' + port + ' · 会话 ' + (health.sessions || 0) + ' · 待审批 ' + (health.pendingApprovals || 0)) : ('未运行（端口 ' + port + ' 可稍后随桌宠启动）'));

  const agents = opts.agents || detectAgents();
  for (const a of agents) add('agent:' + a.id, a.detected ? 'ok' : 'info', a.detected ? ('已检测到 · ' + a.paths[0] + (a.bin ? ' · CLI ' + a.bin : '')) : '未检测到');

  let hookInfo = { ok: true, installed: false, path: path.join(claudeDir, 'settings.json') };
  try { hookInfo = hookInstaller.inspect({ claudeDir: claudeDir }); } catch (e) { hookInfo = { ok: false, installed: false, path: path.join(claudeDir, 'settings.json') }; }
  add('claude-hooks', hookInfo.installed ? 'ok' : 'info', hookInfo.installed ? ('已安装 · ' + hookInfo.path) : ('未安装 · ' + claudeDir));

  let startupInfo = { supported: false, installed: false, path: '' };
  try { startupInfo = startupWatcher.inspect({}); } catch (e) { /* ignore */ }
  add('startup-watcher', startupInfo.installed ? 'ok' : 'info', startupInfo.installed ? ('已启用 · ' + startupInfo.path) : ('未启用' + (startupInfo.supported ? '' : '（当前平台不支持）')));

  const failed = checks.filter((c) => c.status === 'fail');
  return {
    ok: failed.length === 0,
    app: 'momo-desktop-pet',
    version: opts.version || appVersion(),
    userData: userData,
    port: port,
    running: !!health,
    claudeDir: claudeDir,
    checks: checks,
    agents: agents.map((a) => ({ id: a.id, label: a.label, detected: a.detected, bin: a.bin || '', paths: a.paths })),
    hooks: { installed: !!hookInfo.installed, permissionInstalled: !!hookInfo.permissionInstalled, sessionInstalled: !!hookInfo.sessionInstalled, path: hookInfo.path },
    startup: { supported: !!startupInfo.supported, installed: !!startupInfo.installed, path: startupInfo.path || '' }
  };
}

module.exports = {
  resolveUserData,
  resolveClaudeDir,
  resolvePort,
  electronInfo,
  whichSync,
  detectAgents,
  healthCheck,
  runDiagnostics
};
