#!/usr/bin/env node
/*
 * MOMO 桌宠 · 命令行入口（momo-pet）
 *
 * 用法：
 *   momo-pet start [--detach] [--user-data <dir>]   启动桌宠
 *   momo-pet setup [--yes] [--dry-run] [--json] [--hooks|--no-hooks] [--startup|--no-startup] [--start]
 *   momo-pet doctor [--json]                        环境体检
 *   momo-pet hooks status|install|uninstall [--claude-dir <dir>]
 *   momo-pet ensure [--dry-run]                     未运行则后台拉起（通用 Agent 启动联动）
 *   momo-pet uninstall [--purge] [--yes]            移除 Hook / 自启 / 启动器（--purge 同时清理用户数据）
 *   momo-pet report ...                             外部进度汇报（等价 scripts/pet-report.js）
 *   momo-pet agent-report ...                       通用 Agent 事件上报（等价 scripts/agent-report.js）
 *
 * 所有运行期数据都写入用户目录（userData），不会修改本仓库目录。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const APP_ROOT = path.resolve(__dirname, '..');
const pkg = require(path.join(APP_ROOT, 'package.json'));
const paths = require(path.join(APP_ROOT, 'electron', 'paths'));
const hookInstaller = require(path.join(APP_ROOT, 'electron', 'hook-installer'));
const hookBridge = require(path.join(APP_ROOT, 'electron', 'hook-bridge'));
const startupWatcher = require(path.join(APP_ROOT, 'electron', 'startup-watcher'));

const MIN_NODE_RECOMMENDED = '22.12.0';

/* ---------------------------------- 工具 ---------------------------------- */

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push.apply(positional, argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) { flags[key] = next; i++; }
        else flags[key] = true;
      }
    } else if (a.startsWith('-') && a.length === 2) {
      flags[a.slice(1)] = true;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function isJson(flags) { return !!(flags && flags.json); }
function out(s) { process.stdout.write(String(s) + '\n'); }
function err(s) { process.stderr.write(String(s) + '\n'); }

function resolveUserData(flags) {
  if (flags && flags['user-data']) return path.resolve(String(flags['user-data']));
  return paths.userDataDir();
}

function resolveClaudeDir(flags) {
  if (flags && flags['claude-dir']) return path.resolve(String(flags['claude-dir']));
  if (process.env.MOMO_CLAUDE_DIR) return process.env.MOMO_CLAUDE_DIR;
  return path.join(os.homedir(), '.claude');
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

function readSettings(userData) {
  return readJson(paths.settingsPath(userData), null) || {};
}

function resolvePort(userData, flags) {
  if (flags && flags.port) { const p = Number(flags.port); if (p >= 1024 && p <= 65535) return p; }
  if (process.env.MOMO_BRIDGE_PORT) { const p = Number(process.env.MOMO_BRIDGE_PORT); if (p >= 1024 && p <= 65535) return p; }
  const s = readSettings(userData);
  const p = Number(s && s.security && s.security.bridgePort);
  return p >= 1024 && p <= 65535 ? p : 47321;
}

function httpJson(port, method, pathname, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: port, path: pathname, method: method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
      timeout: timeoutMs || 1500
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

async function healthCheck(port, timeoutMs) {
  try {
    const r = await httpJson(port, 'GET', '/health', null, timeoutMs || 800);
    return r.status === 200 ? r.body : null;
  } catch (e) { return null; }
}

function whichSync(cmd) {
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { timeout: 2500, encoding: 'utf8', windowsHide: true });
    return r.status === 0 ? String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '' : '';
  } catch (e) { return ''; }
}

function electronInfo() {
  const binary = paths.electronBinaryPath(APP_ROOT);
  let version = '';
  try { version = require(path.join(APP_ROOT, 'node_modules', 'electron', 'package.json')).version || ''; } catch (e) { version = ''; }
  if (!version) version = paths.electronVersion(APP_ROOT);
  return { binary: binary, version: version, ok: !!binary && fs.existsSync(binary) };
}

function ensureToken(userData) {
  const file = paths.tokenPath(userData);
  try {
    const cur = fs.readFileSync(file, 'utf8').trim();
    if (cur.length >= 16) return { token: cur, created: false, path: file };
  } catch (e) { /* create below */ }
  const token = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(file, token, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (e) { /* ignore */ }
  return { token: token, created: true, path: file };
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
  add('antigravity', 'Antigravity', [path.join(home, '.antigravity'), path.join(home, '.antigravity-ide')], { bin: '' });
  return list;
}

function askYesNo(question, def) {
  let readline;
  try { readline = require('readline/promises'); } catch (e) { return Promise.resolve(/^y/i.test(def || 'n')); }
  const suffix = def === 'y' ? ' [Y/n] ' : ' [y/N] ';
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return rl.question(question + suffix).then((ans) => {
    rl.close();
    const s = String(ans || '').trim();
    if (!s) return def === 'y';
    return /^y(es)?$/i.test(s);
  }).catch(() => { try { rl.close(); } catch (e) { /* ignore */ } return def === 'y'; });
}

/* ---------------------------------- start ---------------------------------- */

function launchElectron(opts) {
  opts = opts || {};
  const info = electronInfo();
  if (!info.ok) {
    throw new Error('未找到 Electron 可执行文件。请先在项目目录运行 npm install（如下载缓慢可设置 ELECTRON_MIRROR）');
  }
  const env = Object.assign({}, process.env);
  if (opts.userData) env.MOMO_USER_DATA = opts.userData;
  const args = [APP_ROOT].concat(opts.extraArgs || []);
  if (opts.detach) {
    const child = spawn(info.binary, args, { detached: true, stdio: 'ignore', cwd: APP_ROOT, env: env });
    child.unref();
    return { ok: true, detached: true, pid: child.pid, binary: info.binary };
  }
  return new Promise((resolve) => {
    const child = spawn(info.binary, args, { stdio: 'inherit', cwd: APP_ROOT, env: env });
    child.on('exit', (code) => resolve({ ok: true, exitCode: code == null ? 0 : code }));
    child.on('error', (e) => resolve({ ok: false, error: e.message }));
  });
}

async function cmdStart(positional, flags) {
  const userData = resolveUserData(flags);
  const extraArgs = [];
  if (flags.smoke) extraArgs.push('--smoke');
  if (flags['agent-triggered']) extraArgs.push('--agent-triggered');
  if (flags.live) extraArgs.push('--live-shot');
  const res = await launchElectron({ detach: !!(flags.detach || flags.d), userData: flags['user-data'] ? userData : '', extraArgs: extraArgs });
  if (!res.ok) { err(res.error || '启动失败'); return 1; }
  if (res.detached) {
    if (isJson(flags)) out(JSON.stringify(res));
    else out('MOMO 桌宠已在后台启动（pid ' + res.pid + '）');
    return 0;
  }
  return res.exitCode || 0;
}

/* ---------------------------------- ensure ---------------------------------- */

async function cmdEnsure(positional, flags) {
  const res = await hookBridge.ensurePetRunning({
    dryRun: !!flags['dry-run'],
    agentId: flags.agent ? String(flags.agent) : '',
    port: flags.port ? Number(flags.port) : undefined
  });
  if (isJson(flags)) out(JSON.stringify(res));
  else if (res.already) out('MOMO 桌宠已在运行');
  else if (res.started) out('已拉起 MOMO 桌宠（pid ' + (res.pid || '-') + '）');
  else if (res.dryRun) out('dry-run：将拉起 MOMO 桌宠');
  else if (res.skipped) out('已跳过：' + res.skipped);
  else out('未拉起：' + JSON.stringify(res));
  return 0;
}

/* ---------------------------------- doctor ---------------------------------- */

async function cmdDoctor(positional, flags) {
  const userData = resolveUserData(flags);
  const claudeDir = resolveClaudeDir(flags);
  const port = resolvePort(userData, flags);
  const checks = [];
  function add(name, status, detail) { checks.push({ name: name, status: status, detail: detail || '' }); }

  const ver = String(process.versions.node || '0').split('.').map((n) => Number(n) || 0);
  const nodeOk = ver[0] > 22 || (ver[0] === 22 && ver[1] >= 12);
  const ei = electronInfo();
  // 运行期可在更早 Node 上工作；但全新安装 Electron 45 需要 Node >= 22.12
  add('node', nodeOk ? 'ok' : (ei.ok ? 'warn' : 'fail'), 'Node ' + process.version + (nodeOk ? '' : '（全新 npm install 需要 >= 22.12；已有 Electron 时可继续使用，建议升级）'));
  add('platform', 'ok', process.platform + ' ' + process.arch);
  add('electron', ei.ok ? 'ok' : 'fail', ei.ok ? ('Electron ' + (ei.version || '?') + ' · ' + ei.binary) : '未安装或二进制缺失，请使用 Node >= 22.12 运行 npm install');
  add('app-files', fs.existsSync(path.join(APP_ROOT, 'src', 'pet', 'index.html')) && fs.existsSync(path.join(APP_ROOT, 'characters')) ? 'ok' : 'fail', APP_ROOT);
  // 只检查可写性，不主动创建目录（避免 doctor 产生副作用）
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
  const health = await healthCheck(port, 900);
  add('bridge', health ? 'ok' : 'warn', health ? ('运行中 · 127.0.0.1:' + port + ' · 会话 ' + (health.sessions || 0) + ' · 待审批 ' + (health.pendingApprovals || 0)) : ('未运行（端口 ' + port + ' 可稍后随桌宠启动）'));
  const agents = detectAgents();
  for (const a of agents) add('agent:' + a.id, a.detected ? 'ok' : 'info', a.detected ? ('已检测到 · ' + a.paths[0] + (a.bin ? ' · CLI ' + a.bin : '')) : '未检测到');
  const hookInfo = hookInstaller.inspect({ claudeDir: claudeDir });
  add('claude-hooks', hookInfo.installed ? 'ok' : 'info', hookInfo.installed ? ('已安装 · ' + hookInfo.path) : ('未安装 · ' + claudeDir));
  const startupInfo = startupWatcher.inspect({});
  add('startup-watcher', startupInfo.installed ? 'ok' : 'info', startupInfo.installed ? ('已启用 · ' + startupInfo.path) : ('未启用' + (startupInfo.supported ? '' : '（当前平台不支持）')));

  const failed = checks.filter((c) => c.status === 'fail');
  const summary = { ok: failed.length === 0, app: pkg.name, version: pkg.version, userData: userData, port: port, running: !!health, claudeDir: claudeDir, checks: checks, agents: agents.map((a) => ({ id: a.id, detected: a.detected })) };
  if (isJson(flags)) { out(JSON.stringify(summary, null, 2)); return failed.length ? 1 : 0; }
  out('MOMO 桌宠体检 · v' + pkg.version);
  const icon = { ok: '[ OK ]', warn: '[WARN]', info: '[ -- ]', fail: '[FAIL]' };
  for (const c of checks) out('  ' + (icon[c.status] || '[????]') + ' ' + c.name.padEnd(18) + ' ' + c.detail);
  out(failed.length ? '存在 ' + failed.length + ' 项阻塞问题' : '环境就绪');
  return failed.length ? 1 : 0;
}

/* ---------------------------------- hooks ---------------------------------- */

function installHooksFor(flags, userData) {
  const claudeDir = resolveClaudeDir(flags);
  const ei = electronInfo();
  const launcher = paths.writeHookLauncher({
    userDataDir: userData,
    electronPath: ei.binary,
    appRoot: APP_ROOT,
    packaged: false
  });
  const opts = {
    claudeDir: claudeDir,
    scriptPath: paths.hookBridgeScriptPath(APP_ROOT),
    timeoutMs: 25000
  };
  if (launcher && launcher.ok) opts.launcherPath = launcher.path;
  else if (process.execPath) opts.nodePath = process.execPath;
  const res = hookInstaller.install(opts);
  return Object.assign({ claudeDir: claudeDir, launcher: launcher }, res);
}

async function cmdHooks(positional, flags) {
  const sub = positional[0] || 'status';
  const userData = resolveUserData(flags);
  const claudeDir = resolveClaudeDir(flags);
  if (sub === 'status') {
    const info = hookInstaller.inspect({ claudeDir: claudeDir });
    if (isJson(flags)) out(JSON.stringify(info, null, 2));
    else out(info.installed ? ('MOMO Hook 已安装：' + info.path + '（PermissionRequest: ' + (info.permissionInstalled ? '是' : '否') + '，SessionStart: ' + (info.sessionInstalled ? '是' : '否') + '）') : ('MOMO Hook 未安装（检查路径：' + info.path + '）'));
    return info.ok ? 0 : 1;
  }
  if (sub === 'install') {
    ensureToken(userData);
    const res = installHooksFor(flags, userData);
    if (isJson(flags)) out(JSON.stringify(res, null, 2));
    else if (res.ok) out(res.already ? 'MOMO Hook 已是最新状态' : ('已安装 MOMO Hook：' + res.path + (res.backup ? '（原文件已备份到 ' + res.backup + '）' : '')));
    else out('安装失败：' + (res.error || 'UNKNOWN'));
    return res.ok ? 0 : 1;
  }
  if (sub === 'uninstall') {
    const res = hookInstaller.uninstall({ claudeDir: claudeDir });
    if (isJson(flags)) out(JSON.stringify(res, null, 2));
    else if (res.ok) out('已移除 MOMO Hook 条目：' + (res.removed || 0) + ' 条');
    else out('卸载失败：' + (res.error || 'UNKNOWN'));
    return res.ok ? 0 : 1;
  }
  err('未知 hooks 子命令：' + sub + '（支持 status / install / uninstall）');
  return 2;
}

/* ---------------------------------- setup ---------------------------------- */

async function cmdSetup(positional, flags) {
  const userData = resolveUserData(flags);
  const claudeDir = resolveClaudeDir(flags);
  const dryRun = !!flags['dry-run'];
  const interactive = !flags.yes && !flags.json && !!process.stdin.isTTY;
  const agents = detectAgents();
  const claudeAgent = agents.find((a) => a.id === 'claude') || { detected: false };

  const onlyList = flags.only ? String(flags.only).split(',').map((s) => s.trim()).filter(Boolean) : null;
  let wantHooks;
  if (onlyList) wantHooks = onlyList.indexOf('hooks') >= 0 || onlyList.indexOf('claude') >= 0;
  else if (flags['no-hooks']) wantHooks = false;
  else if (flags.hooks) wantHooks = true;
  else if (interactive) wantHooks = await askYesNo('为 Claude Code / CC-GUI 安装 MOMO Hook（审批转发到桌宠 + 启动时自动拉起桌宠）？', claudeAgent.detected ? 'y' : 'n');
  else wantHooks = !!claudeAgent.detected;

  let wantStartup;
  if (onlyList) wantStartup = onlyList.indexOf('startup') >= 0;
  else if (flags['no-startup']) wantStartup = false;
  else if (flags.startup) wantStartup = true;
  else if (interactive) wantStartup = await askYesNo('开启登录后后台监听（启动 Agent 时自动拉起桌宠，可随时用 momo-pet uninstall 移除）？', 'n');
  else wantStartup = false;

  const wantStart = !!flags.start;
  const ei = electronInfo();
  const plan = [];
  plan.push({ step: 'user-data', desc: '初始化用户数据目录与本地桥接 Token', target: userData });
  plan.push({ step: 'launcher', desc: '生成稳定 Hook 启动器（指向当前 Electron 与 hook-bridge.js）', target: paths.launcherPath(userData) });
  if (wantHooks) plan.push({ step: 'claude-hooks', desc: '向 Claude settings.json 追加 MOMO Hook（自动备份，幂等）', target: path.join(claudeDir, 'settings.json') });
  if (wantStartup) plan.push({ step: 'startup-watcher', desc: '写入登录自启后台监听', target: startupWatcher.entryPath({}) });
  if (wantStart) plan.push({ step: 'start', desc: '启动桌宠', target: '' });

  const result = { ok: true, dryRun: dryRun, version: pkg.version, userData: userData, plan: plan, facts: {}, warnings: [] };
  if (dryRun) {
    result.ok = true;
    if (isJson(flags)) out(JSON.stringify(result, null, 2));
    else {
      out('安装计划（dry-run，不写入任何文件）：');
      plan.forEach((p, i) => out('  ' + (i + 1) + '. [' + p.step + '] ' + p.desc + (p.target ? ' → ' + p.target : '')));
    }
    return 0;
  }
  if (!ei.ok) {
    result.ok = false;
    result.warnings.push('未找到 Electron 可执行文件，请先运行 npm install');
    if (isJson(flags)) out(JSON.stringify(result, null, 2));
    else err('未找到 Electron 可执行文件，请先运行 npm install');
    return 1;
  }

  const manifestFile = paths.setupManifestPath(userData);
  const prevManifest = readJson(manifestFile, null) || { schemaVersion: 1, history: [] };

  try {
    fs.mkdirSync(userData, { recursive: true });
    const token = ensureToken(userData);
    result.facts.token = { path: token.path, created: token.created };

    const launcher = paths.writeHookLauncher({ userDataDir: userData, electronPath: ei.binary, appRoot: APP_ROOT, packaged: false });
    result.facts.launcher = { ok: !!launcher.ok, path: launcher.path, updated: !!launcher.updated, error: launcher.error || '' };
    if (!launcher.ok) result.warnings.push('启动器生成失败：' + (launcher.error || 'UNKNOWN'));

    if (wantHooks) {
      const before = hookInstaller.inspect({ claudeDir: claudeDir });
      const opts = {
        claudeDir: claudeDir,
        scriptPath: paths.hookBridgeScriptPath(APP_ROOT),
        timeoutMs: 25000
      };
      if (launcher.ok) opts.launcherPath = launcher.path;
      else if (process.execPath) opts.nodePath = process.execPath;
      const res = hookInstaller.install(opts);
      result.facts.hooks = { ok: !!res.ok, already: !!res.already, installed: !!res.installed, path: res.path || '', backup: res.backup || '', error: res.error || '', wasInstalledBefore: !!before.installed };
      if (!res.ok) { result.ok = false; result.warnings.push('Claude Hook 安装失败：' + (res.error || 'UNKNOWN')); }
    } else {
      result.facts.hooks = { skipped: true, path: path.join(claudeDir, 'settings.json') };
    }

    if (wantStartup) {
      const watchScript = paths.runtimeScriptPath('agent-watch.js', APP_ROOT);
      const res = startupWatcher.install({
        userDataDir: userData,
        electronPath: ei.binary,
        watchScript: watchScript,
        packaged: false
      });
      result.facts.startup = { ok: !!res.ok, installed: !!res.installed, path: res.path || '', error: res.error || '', supported: res.supported !== false };
      if (!res.ok) {
        result.ok = false;
        result.warnings.push('登录自启监听启用失败：' + (res.error || 'UNKNOWN'));
      }
    } else {
      result.facts.startup = { skipped: true };
    }

    const manifest = {
      schemaVersion: 1,
      version: pkg.version,
      updatedAt: new Date().toISOString(),
      userData: userData,
      claudeDir: claudeDir,
      hooks: result.facts.hooks,
      startup: result.facts.startup,
      history: (Array.isArray(prevManifest.history) ? prevManifest.history : []).concat([{ at: new Date().toISOString(), version: pkg.version, hooks: wantHooks, startup: wantStartup }]).slice(-20)
    };
    try { fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n', 'utf8'); } catch (e) { /* ignore */ }
    result.manifest = manifestFile;

    if (wantStart && result.ok) {
      const startRes = await launchElectron({ detach: true, userData: userData });
      result.facts.start = startRes;
    }
  } catch (e) {
    result.ok = false;
    result.warnings.push(e && e.message ? e.message : String(e));
  }

  if (isJson(flags)) {
    out(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }
  out('MOMO 桌宠配置' + (result.ok ? '完成' : '未完全成功') + ' · v' + pkg.version);
  out('  用户数据目录：' + userData);
  if (result.facts.token) out('  桥接 Token：' + result.facts.token.path + (result.facts.token.created ? '（新建）' : '（已有）'));
  if (result.facts.launcher) out('  Hook 启动器：' + result.facts.launcher.path + (result.facts.launcher.updated ? '（已更新）' : '（未变化）'));
  if (result.facts.hooks && !result.facts.hooks.skipped) {
    out('  Claude Hook：' + (result.facts.hooks.ok ? (result.facts.hooks.already ? '已安装（无需改动）' : '已安装' + (result.facts.hooks.backup ? '，原文件备份：' + result.facts.hooks.backup : '')) : '失败 ' + result.facts.hooks.error));
  } else if (result.facts.hooks && result.facts.hooks.skipped) out('  Claude Hook：未启用（可运行 momo-pet hooks install 启用）');
  if (result.facts.startup && !result.facts.startup.skipped) out('  登录自启监听：' + (result.facts.startup.ok ? '已启用 · ' + result.facts.startup.path : '失败 ' + result.facts.startup.error));
  else out('  登录自启监听：未启用（可运行 momo-pet setup --startup 启用）');
  for (const w of result.warnings) out('  提示：' + w);
  if (result.facts.start) out(result.facts.start.detached ? '  桌宠已启动（pid ' + result.facts.start.pid + '）' : '  桌宠已启动');
  else out('  下一步：运行 momo-pet start 启动桌宠');
  return result.ok ? 0 : 1;
}

/* ---------------------------------- uninstall ---------------------------------- */

function isSafeToRemoveDir(dir) {
  const resolved = path.resolve(dir);
  const home = path.resolve(os.homedir());
  if (!dir || resolved.length < 5) return false;
  if (resolved === home || resolved === path.parse(resolved).root) return false;
  const base = path.basename(resolved);
  if (/momo/i.test(base)) return true;
  // 自定义 --user-data 目录：仅当其中包含 MOMO 特征文件（Token + 状态/配置清单）时才允许清理
  try {
    return fs.existsSync(path.join(resolved, 'bridge-token.txt')) &&
      (fs.existsSync(path.join(resolved, 'setup-manifest.json')) || fs.existsSync(path.join(resolved, 'settings.json')) || fs.existsSync(path.join(resolved, 'momo-desktop-state.json')));
  } catch (e) { return false; }
}

async function cmdUninstall(positional, flags) {
  const userData = resolveUserData(flags);
  const claudeDir = resolveClaudeDir(flags);
  const result = { ok: true, hooks: null, startup: null, launcher: null, purged: false };
  result.hooks = hookInstaller.uninstall({ claudeDir: claudeDir });
  result.startup = startupWatcher.remove({});
  result.launcher = paths.removeHookLauncher({ userDataDir: userData, platform: process.platform });
  if (flags.purge) {
    const confirmed = flags.yes || !process.stdin.isTTY || await askYesNo('确认删除用户数据目录（设置、AI 对话历史、自定义角色、Token）？ ' + userData, 'n');
    if (confirmed && isSafeToRemoveDir(userData)) {
      try { fs.rmSync(userData, { recursive: true, force: true }); result.purged = true; }
      catch (e) { result.ok = false; result.purgeError = e.message; }
    } else if (confirmed) {
      result.ok = false;
      result.purgeError = 'REFUSED_UNSAFE_PATH';
    }
  }
  if (isJson(flags)) out(JSON.stringify(result, null, 2));
  else {
    out('已移除 MOMO Hook 条目：' + ((result.hooks && result.hooks.removed) || 0) + ' 条');
    out('已移除登录自启监听：' + (result.startup && result.startup.ok ? '是' : '否'));
    out('已移除 Hook 启动器：' + (result.launcher && result.launcher.ok ? '是' : '否'));
    out(result.purged ? '已删除用户数据目录：' + userData : '用户数据目录保留：' + userData + '（加 --purge 可一并删除）');
  }
  return result.ok ? 0 : 1;
}

/* ---------------------------------- report ---------------------------------- */

function runScript(relScript, args) {
  const script = path.join(APP_ROOT, relScript);
  const r = spawnSync(process.execPath, [script].concat(args), { stdio: 'inherit' });
  return r.status == null ? 1 : r.status;
}

/* ---------------------------------- help ---------------------------------- */

function printHelp() {
  out([
    'MOMO 桌宠 v' + pkg.version + ' — 命令行工具',
    '',
    '用法：momo-pet <命令> [选项]',
    '',
    '  start [--detach] [--user-data <dir>]   启动桌宠（默认前台；--detach 后台）',
    '  setup [--yes] [--dry-run] [--json]     自动检测并配置（Hook / 自启 / 启动器）',
    '        [--hooks|--no-hooks] [--startup|--no-startup] [--start] [--only hooks,startup]',
    '  doctor [--json]                        环境体检',
    '  hooks status|install|uninstall         管理 Claude Code / CC-GUI Hook',
    '  ensure [--dry-run]                     未运行则后台拉起（任意 Agent 可调用）',
    '  uninstall [--purge] [--yes]            移除 Hook / 自启 / 启动器',
    '  report --title <标题> [--phase ...]    外部进度汇报（等价 scripts/pet-report.js）',
    '  agent-report --agent <id> ...          通用 Agent 事件上报',
    '  version | help',
    '',
    '通用选项：--user-data <dir>  --claude-dir <dir>  --json  --dry-run'
  ].join('\n'));
}

/* ---------------------------------- main ---------------------------------- */

async function main() {
  const argv = process.argv.slice(2);
  const parsed = parseArgs(argv);
  let cmd = parsed.positional[0] || 'help';
  let positional = parsed.positional.slice(1);
  const flags = parsed.flags;

  if (flags.version || flags.v || cmd === 'version') { out(pkg.version); return 0; }
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') { printHelp(); return 0; }
  if (cmd === 'report') return runScript(path.join('scripts', 'pet-report.js'), argv.slice(1));
  if (cmd === 'agent-report') return runScript(path.join('scripts', 'agent-report.js'), argv.slice(1));
  if (cmd === 'start' || cmd === 'run') return cmdStart(positional, flags);
  if (cmd === 'ensure') return cmdEnsure(positional, flags);
  if (cmd === 'doctor') return cmdDoctor(positional, flags);
  if (cmd === 'hooks') return cmdHooks(positional, flags);
  if (cmd === 'setup') return cmdSetup(positional, flags);
  if (cmd === 'uninstall') return cmdUninstall(positional, flags);
  err('未知命令：' + cmd + '（运行 momo-pet help 查看用法）');
  return 2;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = typeof code === 'number' ? code : 0; }).catch((e) => {
    err('[momo-pet] ' + (e && e.stack ? e.stack : e));
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, detectAgents, isSafeToRemoveDir };
