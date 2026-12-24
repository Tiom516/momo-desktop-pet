/*
 * MOMO 桌宠 · 统一路径解析（主进程 / CLI / Hook 桥 / 后台监听进程共用）
 *
 * - userDataDir：与 Electron 旧版默认一致（Windows %APPDATA%\momo-desktop-pet），
 *   并补齐 macOS（~/Library/Application Support/...）与 Linux（~/.config/...）
 * - hook 启动器：生成到 userData/bin/ 下的稳定入口（momo-hook.cmd / momo-hook），
 *   用户 Agent 的 settings.json 只引用该稳定路径，应用升级或仓库移动后由主进程自愈重写
 * - 打包（asar）场景：运行时脚本与资源自动映射到 app.asar.unpacked
 *
 * 本模块只依赖 Node 内置模块，可被纯 Node CLI 安全引用。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_ID = 'momo-desktop-pet';
const LAUNCHER_MARKER = 'momo-hook-launcher-v1';
const APP_ROOT = path.resolve(__dirname, '..');

function platformHome(env) {
  env = env || process.env;
  return env.HOME || env.USERPROFILE || os.homedir();
}

// 与 Electron 跨平台默认 userData 位置保持一致的显式路径
function defaultUserDataDir(env, platform) {
  env = env || process.env;
  platform = platform || process.platform;
  const home = platformHome(env);
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_ID);
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', APP_ID);
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_ID);
}

function userDataDir(env, platform) {
  env = env || process.env;
  if (env.MOMO_USER_DATA) return path.resolve(env.MOMO_USER_DATA);
  return defaultUserDataDir(env, platform);
}

function settingsPath(userData) { return path.join(userData || userDataDir(), 'settings.json'); }
function tokenPath(userData) { return path.join(userData || userDataDir(), 'bridge-token.txt'); }
function setupManifestPath(userData) { return path.join(userData || userDataDir(), 'setup-manifest.json'); }
function pidFilePath(userData) { return path.join(userData || userDataDir(), 'agent-watch.pid'); }

function launcherPath(userData, platform) {
  platform = platform || process.platform;
  return path.join(userData || userDataDir(), 'bin', platform === 'win32' ? 'momo-hook.cmd' : 'momo-hook');
}

// 把 app.asar 内的路径映射到 app.asar.unpacked（仅当解包文件存在时）
function unpackedPath(p) {
  const s = String(p || '');
  if (!s || /app\.asar\.unpacked/.test(s) || !/app\.asar/.test(s)) return s;
  const mapped = s.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  return mapped !== s ? mapped : s;
}

function resolveUnpacked(p) {
  const mapped = unpackedPath(p);
  if (mapped !== p && fs.existsSync(mapped)) return mapped;
  return p;
}

// 可被 node 直接执行、或由 ELECTRON_RUN_AS_NODE 执行的脚本路径
function runtimeScriptPath(filename, appRoot) {
  const root = appRoot || APP_ROOT;
  const full = path.join(root, 'electron', filename.endsWith('.js') ? filename : filename + '.js');
  return resolveUnpacked(full);
}

function electronPackageDirs(appRoot) {
  const dirs = [];
  const root = appRoot || APP_ROOT;
  try {
    // 只解析 package.json 路径，不执行 electron/index.js（避免二进制缺失时触发下载副作用）
    dirs.push(path.dirname(require.resolve('electron/package.json', { paths: [root, __dirname] })));
  } catch (e) { /* ignore */ }
  let d = path.resolve(root);
  for (let i = 0; i < 6; i++) {
    dirs.push(path.join(d, 'node_modules', 'electron'));
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  const seen = new Set();
  return dirs.filter((p) => {
    const key = path.resolve(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function electronBinaryPath(appRoot) {
  const envPath = process.env.MOMO_ELECTRON_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;
  // 在 Electron 主进程 / ELECTRON_RUN_AS_NODE 下：当前可执行文件即 Electron
  if (process.versions && process.versions.electron) return process.execPath;
  const rel = process.platform === 'win32'
    ? [process.platform === 'win32' ? 'electron.exe' : 'electron']
    : (process.platform === 'darwin'
      ? [path.join('Electron.app', 'Contents', 'MacOS', 'Electron')]
      : ['electron']);
  for (const pkgDir of electronPackageDirs(appRoot)) {
    // 优先读取 electron/path.txt（npm 安装后由 postinstall 写入）
    try {
      const relPath = fs.readFileSync(path.join(pkgDir, 'path.txt'), 'utf8').trim();
      if (relPath) {
        const full = path.join(pkgDir, 'dist', relPath);
        if (fs.existsSync(full)) return full;
      }
    } catch (e) { /* try next */ }
    for (const r of rel) {
      const full = path.join(pkgDir, 'dist', r);
      if (fs.existsSync(full)) return full;
    }
  }
  return '';
}

function electronVersion(appRoot) {
  for (const pkgDir of electronPackageDirs(appRoot)) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
      if (j && j.version) return String(j.version);
    } catch (e) { /* try next */ }
  }
  return '';
}

function hookBridgeScriptPath(appRoot) {
  return runtimeScriptPath('hook-bridge.js', appRoot);
}

function quoteCmdArg(s) {
  return '"' + String(s == null ? '' : s).replace(/"/g, '') + '"';
}

function quoteShArg(s) {
  return "'" + String(s == null ? '' : s).replace(/'/g, "'\\''") + "'";
}

function buildHookLauncherContent(opts) {
  opts = opts || {};
  const platform = opts.platform || process.platform;
  const userData = opts.userDataDir || userDataDir();
  const electron = opts.electronPath !== undefined ? opts.electronPath : electronBinaryPath(opts.appRoot);
  const script = opts.hookBridgeScript || hookBridgeScriptPath(opts.appRoot);
  const packaged = !!opts.packaged;
  if (!electron) return { ok: false, error: 'ELECTRON_NOT_FOUND' };
  let content;
  if (platform === 'win32') {
    content = [
      '@echo off',
      'rem ' + LAUNCHER_MARKER,
      'setlocal',
      'if not defined ELECTRON_RUN_AS_NODE set "ELECTRON_RUN_AS_NODE=1"',
      'if not defined MOMO_USER_DATA set "MOMO_USER_DATA=' + String(userData).replace(/"/g, '') + '"',
      'set "MOMO_PACKAGED=' + (packaged ? '1' : '0') + '"',
      quoteCmdArg(electron) + ' ' + quoteCmdArg(script) + ' %*',
      ''
    ].join('\r\n');
  } else {
    content = [
      '#!/bin/sh',
      '# ' + LAUNCHER_MARKER,
      'export ELECTRON_RUN_AS_NODE="${ELECTRON_RUN_AS_NODE:-1}"',
      'export MOMO_USER_DATA="${MOMO_USER_DATA:-' + String(userData).replace(/(["\\$`])/g, '\\$1') + '}"',
      'export MOMO_PACKAGED="' + (packaged ? '1' : '0') + '"',
      'exec ' + quoteShArg(electron) + ' ' + quoteShArg(script) + ' "$@"',
      ''
    ].join('\n');
  }
  return { ok: true, content: content, platform: platform, electronPath: electron, hookBridgeScript: script, userDataDir: userData, packaged: packaged };
}

// 写入/自愈 Hook 启动器；内容未变化时不重写（updated=false）
function writeHookLauncher(opts) {
  opts = opts || {};
  const platform = opts.platform || process.platform;
  const userData = opts.userDataDir || userDataDir();
  const file = opts.launcherPath || launcherPath(userData, platform);
  const built = buildHookLauncherContent(Object.assign({}, opts, { platform: platform, userDataDir: userData }));
  if (!built.ok) return Object.assign({ ok: false, path: file, updated: false }, built);
  try {
    let prev = null;
    try { prev = fs.readFileSync(file, 'utf8'); } catch (e) { prev = null; }
    if (prev === built.content) return Object.assign({ updated: false }, built, { path: file });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, built.content, { encoding: 'utf8', mode: 0o755 });
    try { fs.chmodSync(tmp, 0o755); } catch (e) { /* windows */ }
    fs.renameSync(tmp, file);
    return Object.assign({ updated: true }, built, { path: file });
  } catch (e) {
    return Object.assign({ ok: false, error: e && e.message ? e.message : String(e), updated: false }, built, { path: file });
  }
}

function removeHookLauncher(opts) {
  opts = opts || {};
  const file = opts.launcherPath || launcherPath(opts.userDataDir || userDataDir(), opts.platform);
  try { if (fs.existsSync(file)) fs.unlinkSync(file); return { ok: true, removed: true, path: file }; }
  catch (e) { return { ok: false, removed: false, path: file, error: e.message }; }
}

// ensurePetRunning / agent-watch 拉起桌宠时使用的启动参数（区分 npm 源码模式与打包模式）
function petLaunchSpec(opts) {
  opts = opts || {};
  const packaged = opts.packaged != null ? !!opts.packaged : process.env.MOMO_PACKAGED === '1';
  const electronPath = opts.electronPath || electronBinaryPath(opts.appRoot);
  if (packaged) return { command: electronPath, args: [], cwd: path.dirname(electronPath) };
  const appRoot = opts.appRoot || APP_ROOT;
  return { command: electronPath, args: [appRoot], cwd: appRoot };
}

module.exports = {
  APP_ID,
  LAUNCHER_MARKER,
  APP_ROOT,
  defaultUserDataDir,
  userDataDir,
  settingsPath,
  tokenPath,
  setupManifestPath,
  pidFilePath,
  launcherPath,
  unpackedPath,
  resolveUnpacked,
  runtimeScriptPath,
  electronBinaryPath,
  electronVersion,
  hookBridgeScriptPath,
  buildHookLauncherContent,
  writeHookLauncher,
  removeHookLauncher,
  petLaunchSpec
};
