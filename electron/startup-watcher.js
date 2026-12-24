/*
 * MOMO 桌宠 · 登录后台监听（Agent 启动自动拉起）
 *
 * - Windows：在用户启动文件夹写入 MOMO-Agent-Watcher.vbs（UTF-16，隐藏运行 agent-watch.js）
 * - macOS：  在 ~/Library/LaunchAgents 写入 com.momo.desktoppet.watcher.plist，并尝试 launchctl 加载
 * - Linux：  在 ~/.config/autostart 写入 momo-desktop-pet-watcher.desktop
 * 各平台均以 ELECTRON_RUN_AS_NODE=1 启动 Electron 自带的 Node 运行时，无需系统全局 node
 * 关闭开关时移除自启条目；不修改系统注册表。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const VBS_NAME = 'MOMO-Agent-Watcher.vbs';
const PID_NAME = 'agent-watch.pid';
const LAUNCH_AGENT_LABEL = 'com.momo.desktoppet.watcher';
const LAUNCH_AGENT_NAME = LAUNCH_AGENT_LABEL + '.plist';
const DESKTOP_NAME = 'momo-desktop-pet-watcher.desktop';

function platformOf(opts) {
  return (opts && opts.platform) || process.platform;
}

function homeOf(opts) {
  const env = (opts && opts.env) || process.env;
  return env.HOME || env.USERPROFILE || os.homedir();
}

function startupDirOf(env) {
  env = env || process.env;
  const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

function vbsPath(opts) {
  opts = opts || {};
  return path.join(opts.startupDir || startupDirOf(opts.env), VBS_NAME);
}

function launchAgentDirOf(opts) {
  opts = opts || {};
  return opts.launchAgentDir || path.join(homeOf(opts), 'Library', 'LaunchAgents');
}

function launchAgentPath(opts) {
  return path.join(launchAgentDirOf(opts), LAUNCH_AGENT_NAME);
}

function autostartDirOf(opts) {
  opts = opts || {};
  const env = opts.env || process.env;
  const home = homeOf(opts);
  return opts.autostartDir || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'autostart');
}

function desktopPath(opts) {
  return path.join(autostartDirOf(opts), DESKTOP_NAME);
}

function entryPath(opts) {
  opts = opts || {};
  const platform = platformOf(opts);
  if (platform === 'win32') return vbsPath(opts);
  if (platform === 'darwin') return launchAgentPath(opts);
  return desktopPath(opts);
}

function escapeVbs(s) {
  return String(s == null ? '' : s).replace(/"/g, '""');
}

function escapeXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function escapeDesktopArg(s) {
  return '"' + String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/`/g, '\\`').replace(/\$/g, '\\$') + '"';
}

function buildVbs(opts) {
  const electron = opts.electronPath || process.execPath;
  const watchJs = opts.watchScript || path.join(__dirname, 'agent-watch.js');
  const userData = opts.userDataDir || '';
  const lines = [
    'Set sh = CreateObject("WScript.Shell")',
    'Set env = sh.Environment("PROCESS")',
    'env("ELECTRON_RUN_AS_NODE") = "1"'
  ];
  if (userData) lines.push('env("MOMO_USER_DATA") = "' + escapeVbs(userData) + '"');
  if (opts.packaged) lines.push('env("MOMO_PACKAGED") = "1"');
  lines.push('sh.Run """' + escapeVbs(electron) + '"" ""' + escapeVbs(watchJs) + '""", 0, False');
  lines.push('');
  return lines.join('\r\n');
}

function buildPlist(opts) {
  const electron = opts.electronPath || process.execPath;
  const watchJs = opts.watchScript || path.join(__dirname, 'agent-watch.js');
  const userData = opts.userDataDir || '';
  const env = [
    '      <key>ELECTRON_RUN_AS_NODE</key><string>1</string>'
  ];
  if (userData) env.push('      <key>MOMO_USER_DATA</key><string>' + escapeXml(userData) + '</string>');
  if (opts.packaged) env.push('      <key>MOMO_PACKAGED</key><string>1</string>');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key><string>' + LAUNCH_AGENT_LABEL + '</string>',
    '  <key>ProgramArguments</key>',
    '  <array>',
    '    <string>' + escapeXml(electron) + '</string>',
    '    <string>' + escapeXml(watchJs) + '</string>',
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    env.join('\n'),
    '  </dict>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><false/>',
    '</dict>',
    '</plist>',
    ''
  ].join('\n');
}

function buildDesktop(opts) {
  const electron = opts.electronPath || process.execPath;
  const watchJs = opts.watchScript || path.join(__dirname, 'agent-watch.js');
  const userData = opts.userDataDir || '';
  const envArgs = ['ELECTRON_RUN_AS_NODE=1'];
  if (userData) envArgs.push('MOMO_USER_DATA=' + userData);
  if (opts.packaged) envArgs.push('MOMO_PACKAGED=1');
  const execLine = 'env ' + envArgs.map(escapeDesktopArg).join(' ') + ' ' + escapeDesktopArg(electron) + ' ' + escapeDesktopArg(watchJs);
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=MOMO Agent Watcher',
    'Comment=Launch MOMO desktop pet when an AI agent starts',
    'Exec=' + execLine,
    'Terminal=false',
    'NoDisplay=true',
    'X-GNOME-Autostart-enabled=true',
    ''
  ].join('\n');
}

function build(opts) {
  opts = opts || {};
  const platform = platformOf(opts);
  if (platform === 'win32') return buildVbs(opts);
  if (platform === 'darwin') return buildPlist(opts);
  return buildDesktop(opts);
}

function inspect(opts) {
  opts = opts || {};
  const platform = platformOf(opts);
  const supported = platform === 'win32' || platform === 'darwin' || platform === 'linux';
  const file = entryPath(opts);
  let exists = false;
  let content = '';
  try { content = fs.readFileSync(file, 'utf8'); exists = true; } catch (e) { exists = false; }
  return {
    supported: supported,
    installed: exists,
    path: file,
    content: content
  };
}

function runLaunchctl(args, opts) {
  opts = opts || {};
  if (opts.skipLaunchctl) return { ok: false, skipped: true };
  try {
    execFileSync('launchctl', args, { timeout: 5000, stdio: 'ignore' });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function install(opts) {
  opts = opts || {};
  const platform = platformOf(opts);
  const supported = platform === 'win32' || platform === 'darwin' || platform === 'linux';
  if (!supported) return { ok: false, supported: false, error: 'UNSUPPORTED_PLATFORM', installed: false };
  const file = entryPath(opts);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = build(opts);
    if (platform === 'win32') {
      const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, file);
    } else {
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, text, opts.packaged ? { encoding: 'utf8' } : { encoding: 'utf8', mode: 0o644 });
      fs.renameSync(tmp, file);
      if (platform === 'darwin' && !opts.skipLaunchctl) {
        runLaunchctl(['unload', file], { skipLaunchctl: true });
        runLaunchctl(['load', '-w', file]);
      }
    }
    return { ok: true, supported: true, installed: true, path: file, platform: platform };
  } catch (e) {
    return { ok: false, supported: true, installed: false, error: e.message || 'INSTALL_FAILED', path: file };
  }
}

function remove(opts) {
  opts = opts || {};
  const platform = platformOf(opts);
  const file = entryPath(opts);
  try {
    if (platform === 'darwin' && !opts.skipLaunchctl) runLaunchctl(['unload', '-w', file]);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return { ok: true, installed: false, path: file };
  } catch (e) {
    return { ok: false, installed: true, error: e.message || 'REMOVE_FAILED', path: file };
  }
}

function pidFilePath(userDataDir) {
  return path.join(userDataDir || '', PID_NAME);
}

module.exports = {
  VBS_NAME, PID_NAME, LAUNCH_AGENT_LABEL, LAUNCH_AGENT_NAME, DESKTOP_NAME,
  startupDirOf, vbsPath, launchAgentDirOf, launchAgentPath, autostartDirOf, desktopPath, entryPath,
  buildVbs, buildPlist, buildDesktop, build, inspect, install, remove, pidFilePath
};
