#!/usr/bin/env node
/*
 * MOMO 桌宠 · 通用 Agent 联动 / Hook 本地桥
 *
 * 1) 审批联动（Claude Code / CC-GUI 的 PermissionRequest / PreToolUse Hook）：
 *    - 从 stdin 读取 Hook 事件 JSON
 *    - 携带本机 Token 向桌宠主进程发起 /approval/request 长轮询
 *    - 把用户在桌宠上的决定转换为 Hook 输出；超时/失败时不输出，交回原窗口原生确认
 *
 * 2) 启动联动（任意 Agent 通用）：
 *    node electron/hook-bridge.js --ensure-pet [--agent <id>]
 *    MOMO 未运行时自动拉起，已运行则直接退出；可放进任意 Agent 的自定义启动脚本，
 *    或由 Claude Code / CC-GUI 的 SessionStart Hook 调用（事件名 SessionStart / session_start 均可）。
 *
 * 任何异常都必须快速退出且不阻塞 Agent；退出码始终为 0。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const paths = require('./paths');

function userDataDir() {
  return paths.userDataDir();
}

function readToken() {
  if (process.env.MOMO_BRIDGE_TOKEN) return String(process.env.MOMO_BRIDGE_TOKEN).trim();
  try {
    return fs.readFileSync(path.join(userDataDir(), 'bridge-token.txt'), 'utf8').trim();
  } catch (e) { return ''; }
}

function readPort() {
  if (process.env.MOMO_BRIDGE_PORT) return Number(process.env.MOMO_BRIDGE_PORT) || 47321;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'settings.json'), 'utf8'));
    const p = Number(s && s.security && s.security.bridgePort);
    if (p >= 1024 && p <= 65535) return p;
  } catch (e) { /* ignore */ }
  return 47321;
}

function readTimeoutMs() {
  const n = Number(process.env.MOMO_APPROVAL_TIMEOUT_MS);
  if (isFinite(n) && n >= 3000) return n;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'settings.json'), 'utf8'));
    const sec = Number(s && s.approval && s.approval.timeoutSec);
    if (sec >= 5 && sec <= 120) return Math.round(sec * 1000) + 4000;
  } catch (e) { /* ignore */ }
  return 30000;
}

function parseHookInput(raw, argv) {
  let j = {};
  if (raw && String(raw).trim()) {
    try { j = JSON.parse(raw); } catch (e) { j = {}; }
  }
  let eventArg = '';
  for (let i = 0; i < (argv || []).length; i++) {
    if (argv[i] === '--event' && argv[i + 1]) eventArg = argv[i + 1];
  }
  const eventName = String(j.hook_event_name || j.hookEventName || j.event || eventArg || 'PermissionRequest');
  const tool = j.tool_name || j.toolName || j.tool || 'tool';
  const input = j.tool_input || j.toolInput || j.input || {};
  const sessionId = j.session_id || j.sessionId || '';
  return {
    eventName: eventName,
    sessionId: String(sessionId || ''),
    tool: String(tool || 'tool'),
    input: input && typeof input === 'object' ? input : { raw: String(input) },
    cwd: String(j.cwd || ''),
    toolUseId: String(j.tool_use_id || j.toolUseId || ''),
    permissionMode: String(j.permission_mode || j.permissionMode || '')
  };
}

function isSessionStartEvent(eventName) {
  return String(eventName || '').toLowerCase().replace(/[_\s-]/g, '') === 'sessionstart';
}

function findArg(argv, name) {
  for (let i = 0; i < (argv || []).length; i++) {
    if (argv[i] === name && argv[i + 1] && argv[i + 1].charAt(0) !== '-') return argv[i + 1];
    if (String(argv[i]).indexOf(name + '=') === 0) return String(argv[i]).slice(name.length + 1);
  }
  return '';
}

function mapDecisionToHookOutput(eventName, decision) {
  const ev = String(eventName || 'PermissionRequest');
  if (decision !== 'allow' && decision !== 'deny') return null;
  const reason = decision === 'allow' ? '用户在 MOMO 桌宠上允许了此操作' : '用户在 MOMO 桌宠上拒绝了此操作';
  if (ev === 'PreToolUse') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision,
        permissionDecisionReason: reason
      }
    };
  }
  if (ev === 'PermissionRequest') {
    const d = decision === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: reason };
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } };
  }
  return null;
}

function requestApproval(hook, opts) {
  opts = opts || {};
  const token = opts.token != null ? opts.token : readToken();
  if (!token) return Promise.resolve({ decision: 'ask', reason: 'MOMO 桥接未初始化' });
  const port = opts.port || readPort();
  const body = JSON.stringify({
    agentId: 'claude',
    sessionId: hook.sessionId,
    tool: hook.tool,
    input: hook.input,
    cwd: hook.cwd,
    toolUseId: hook.toolUseId,
    event: hook.eventName,
    source: 'hook'
  });
  return new Promise((resolve) => {
    let done = false;
    const finish = (res) => { if (!done) { done = true; resolve(res); } };
    const req = http.request({
      host: '127.0.0.1',
      port: port,
      path: '/approval/request',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'X-Momo-Token': token
      },
      timeout: opts.timeoutMs || readTimeoutMs()
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try {
          const data = JSON.parse(buf || '{}');
          if (data && (data.decision === 'allow' || data.decision === 'deny')) finish(data);
          else finish({ decision: 'ask', reason: (data && data.reason) || '超时' });
        } catch (e) { finish({ decision: 'ask', reason: '响应解析失败' }); }
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch (e) { /* ignore */ } finish({ decision: 'ask', reason: 'timeout' }); });
    req.on('error', () => finish({ decision: 'ask', reason: '无法连接 MOMO 桌宠' }));
    req.write(body);
    req.end();
  });
}

function readSettingsFile() {
  try { return JSON.parse(fs.readFileSync(path.join(userDataDir(), 'settings.json'), 'utf8')); } catch (e) { return {}; }
}

function healthCheck(port, timeoutMs) {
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

function findElectronPath() {
  return paths.electronBinaryPath();
}

// 通用启动联动：MOMO 未运行时自动拉起（已运行则直接返回）
// 适用于任意 Agent：Claude SessionStart Hook、其他 Agent 的启动脚本、自定义拉起命令
function ensurePetRunning(opts) {
  opts = opts || {};
  const port = opts.port || readPort();
  const s = readSettingsFile();
  const g = s.general || {};
  if (opts.respectSettings !== false && (g.autoShowOnAgent === false)) {
    return Promise.resolve({ already: false, started: false, skipped: 'DISABLED' });
  }
  return healthCheck(port, opts.healthTimeoutMs || 600).then((up) => {
    if (up) return { already: true, started: false, port: port };
    if (typeof opts.ensurePet === 'function') {
      return Object.assign({ already: false, port: port }, opts.ensurePet({ port: port }) || { started: true });
    }
    if (opts.dryRun) return { already: false, started: false, port: port, dryRun: true };
    const electronPath = opts.electronPath || findElectronPath();
    if (!electronPath) return { already: false, started: false, port: port, error: 'ELECTRON_NOT_FOUND' };
    const appRoot = opts.appRoot || path.resolve(__dirname, '..');
    const packaged = opts.packaged != null ? !!opts.packaged : process.env.MOMO_PACKAGED === '1';
    const spec = paths.petLaunchSpec({ electronPath: electronPath, appRoot: appRoot, packaged: packaged });
    const args = spec.args.concat(['--agent-triggered']);
    const env = Object.assign({}, process.env);
    delete env.ELECTRON_RUN_AS_NODE;
    env.MOMO_AGENT_TRIGGERED = '1';
    if (opts.agentId) env.MOMO_AGENT_SOURCE = String(opts.agentId);
    try {
      const child = spawn(electronPath, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        cwd: spec.cwd,
        env: env
      });
      child.unref();
      return { already: false, started: true, pid: child.pid, port: port };
    } catch (e) {
      return { already: false, started: false, port: port, error: e && e.message ? e.message : String(e) };
    }
  });
}

function readStdin() {
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(buf); } };
    try {
      if (process.stdin.isTTY) { finish(); return; }
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => { buf += c; if (buf.length > 256 * 1024) { finish(); } });
      process.stdin.on('end', finish);
      process.stdin.on('error', finish);
      setTimeout(finish, 1200).unref();
    } catch (e) { finish(); }
  });
}

async function run(argv, opts) {
  opts = opts || {};
  const args = argv || process.argv.slice(2);
  const ensureFlag = args.indexOf('--ensure-pet') >= 0 || args.indexOf('--ensure') >= 0;
  const agentId = findArg(args, '--agent');
  const raw = opts.stdinText != null ? opts.stdinText : await readStdin();
  const hook = parseHookInput(raw, args);
  if (ensureFlag || isSessionStartEvent(hook.eventName)) {
    let ensured = null;
    const ensureOpts = Object.assign({}, opts, agentId && !opts.agentId ? { agentId: agentId } : {});
    try { ensured = await ensurePetRunning(ensureOpts); } catch (e) { ensured = { already: false, started: false, error: String(e && e.message || e) }; }
    return { hook: hook, result: { decision: 'noop', ensured: ensured }, output: null, ensured: ensured };
  }
  let result;
  try {
    result = await requestApproval(hook, opts);
  } catch (e) {
    result = { decision: 'ask', reason: 'bridge error' };
  }
  const out = mapDecisionToHookOutput(hook.eventName, result && result.decision);
  return { hook: hook, result: result, output: out };
}

if (require.main === module) {
  run(process.argv.slice(2)).then((r) => {
    if (r.output) process.stdout.write(JSON.stringify(r.output) + '\n');
    process.exit(0);
  }).catch((e) => {
    if (process.env.MOMO_HOOK_DEBUG) process.stderr.write('[momo-hook] ' + (e && e.stack ? e.stack : e) + '\n');
    process.exit(0);
  });
}

module.exports = { parseHookInput, mapDecisionToHookOutput, requestApproval, run, readToken, readPort, ensurePetRunning, healthCheck, isSessionStartEvent, findArg };
