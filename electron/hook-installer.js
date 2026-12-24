/*
 * MOMO 桌宠 · Claude Hook 安装/卸载（审批联动 + 启动联动）
 * - PermissionRequest：权限确认请求转发到桌宠，可直接允许/拒绝
 * - SessionStart：Claude Code / CC-GUI 打开会话时自动拉起 MOMO（已运行则跳过）
 * - 只修改用户确认的 ~/.claude/settings.json 中这两个 Hook；安装前备份原文件
 * - 卸载仅移除包含 hook-bridge.js 的条目
 * - 测试时传入临时 claudeDir，不触碰真实用户配置
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MARKER = 'hook-bridge.js';
const EVENTS = ['PermissionRequest', 'SessionStart'];

function settingsPathOf(claudeDir) {
  const dir = claudeDir || path.join(require('os').homedir(), '.claude');
  return path.join(dir, 'settings.json');
}

function readSettingsFile(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { exists: false, data: {} };
    throw e;
  }
  let data;
  try { data = JSON.parse(raw); } catch (e) {
    const err = new Error('CLAUDE_SETTINGS_INVALID_JSON');
    err.code = 'INVALID_JSON';
    throw err;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  return { exists: true, data: data, raw: raw };
}

function writeSettingsFile(file, data) {
  const tmp = file + '.momo-tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

// 兼容两种 MOMO 条目：
//  - 旧版：node "…/hook-bridge.js" --event …
//  - 新版：userData/bin/momo-hook(.cmd) --event …（稳定启动器，升级/移动目录后仍有效）
function isMomoCommand(cmd) {
  const s = String(cmd || '');
  return s.indexOf(MARKER) >= 0 || /(^|[\\/'"\s])momo-hook(\.cmd|\.sh)?["'\s]?/i.test(s);
}

function hookCommand(scriptPath, nodePath, eventName, ensurePet, opts) {
  const ev = eventName || 'PermissionRequest';
  const flags = '--event ' + ev + (ensurePet || ev === 'SessionStart' ? ' --ensure-pet' : '');
  if (opts && opts.launcherPath) {
    return '"' + String(opts.launcherPath).replace(/"/g, '') + '" ' + flags;
  }
  const node = nodePath || 'node';
  return '"' + String(node).replace(/"/g, '') + '" "' + String(scriptPath).replace(/"/g, '') + '" ' + flags;
}

function isMomoEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const hooks = Array.isArray(entry.hooks) ? entry.hooks : [];
  return hooks.some((h) => h && typeof h.command === 'string' && isMomoCommand(h.command));
}

function arrayOf(data, eventName) {
  if (!data || !data.hooks || !Array.isArray(data.hooks[eventName])) return [];
  return data.hooks[eventName];
}

function inspect(opts) {
  opts = opts || {};
  const file = settingsPathOf(opts.claudeDir);
  try {
    const r = readSettingsFile(file);
    const permArr = arrayOf(r.data, 'PermissionRequest');
    const startArr = arrayOf(r.data, 'SessionStart');
    const permissionInstalled = permArr.some(isMomoEntry);
    const sessionInstalled = startArr.some(isMomoEntry);
    return {
      ok: true,
      path: file,
      installed: permissionInstalled || sessionInstalled,
      permissionInstalled: permissionInstalled,
      sessionInstalled: sessionInstalled,
      count: permArr.filter(isMomoEntry).length + startArr.filter(isMomoEntry).length
    };
  } catch (e) {
    return { ok: false, path: file, installed: false, permissionInstalled: false, sessionInstalled: false, count: 0, error: e.message };
  }
}

function install(opts) {
  opts = opts || {};
  const claudeDir = opts.claudeDir || path.join(require('os').homedir(), '.claude');
  const file = settingsPathOf(claudeDir);
  const scriptPath = opts.scriptPath || path.join(__dirname, 'hook-bridge.js');
  try {
    fs.mkdirSync(claudeDir, { recursive: true });
    const r = readSettingsFile(file);
    const data = r.data;
    if (!data.hooks || typeof data.hooks !== 'object') data.hooks = {};
    if (!Array.isArray(data.hooks.PermissionRequest)) data.hooks.PermissionRequest = [];
    if (!Array.isArray(data.hooks.SessionStart)) data.hooks.SessionStart = [];
    const needPerm = !data.hooks.PermissionRequest.some(isMomoEntry);
    const needStart = !data.hooks.SessionStart.some(isMomoEntry);
    if (!needPerm && !needStart) {
      return { ok: true, already: true, path: file, installed: true, permissionInstalled: true, sessionInstalled: true };
    }
    let backup = null;
    if (r.exists) {
      backup = file + '.momo-backup-' + new Date().toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(backup, r.raw, 'utf8');
    }
    if (needPerm) {
      const timeoutSec = Math.max(10, Math.min(120, Math.round((Number(opts.timeoutMs) || 30000) / 1000) + 5));
      data.hooks.PermissionRequest.push({
        hooks: [{
          type: 'command',
          command: hookCommand(scriptPath, opts.nodePath, 'PermissionRequest', false, opts),
          timeout: timeoutSec
        }]
      });
    }
    if (needStart) {
      data.hooks.SessionStart.push({
        hooks: [{
          type: 'command',
          command: hookCommand(scriptPath, opts.nodePath, 'SessionStart', true, opts),
          timeout: 15
        }]
      });
    }
    writeSettingsFile(file, data);
    return {
      ok: true,
      already: false,
      path: file,
      backup: backup,
      installed: true,
      permissionInstalled: true,
      sessionInstalled: true,
      addedPermission: needPerm,
      addedSessionStart: needStart
    };
  } catch (e) {
    return { ok: false, error: e.message || 'INSTALL_FAILED', path: file, installed: false };
  }
}

function uninstall(opts) {
  opts = opts || {};
  const file = settingsPathOf(opts.claudeDir);
  try {
    const r = readSettingsFile(file);
    if (!r.exists) return { ok: true, removed: 0, path: file, installed: false, permissionInstalled: false, sessionInstalled: false };
    const data = r.data;
    let removed = 0;
    if (data.hooks && typeof data.hooks === 'object') {
      for (const ev of EVENTS) {
        if (!Array.isArray(data.hooks[ev])) continue;
        const before = data.hooks[ev].length;
        data.hooks[ev] = data.hooks[ev].filter((e) => !isMomoEntry(e));
        removed += before - data.hooks[ev].length;
        if (!data.hooks[ev].length) delete data.hooks[ev];
      }
      if (!Object.keys(data.hooks).length) delete data.hooks;
    }
    if (removed) writeSettingsFile(file, data);
    return { ok: true, removed: removed, path: file, installed: false, permissionInstalled: false, sessionInstalled: false };
  } catch (e) {
    return { ok: false, error: e.message || 'UNINSTALL_FAILED', path: file };
  }
}

module.exports = { inspect, install, uninstall, settingsPathOf, isMomoEntry, isMomoCommand, hookCommand, EVENTS, MARKER };
