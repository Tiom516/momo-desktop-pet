/* 查找本机 Chrome/Edge/Chromium 可执行文件（可用 CHROME_PATH 覆盖），避免硬编码盘符 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function findChrome(explicit) {
  if (explicit && fs.existsSync(explicit)) return explicit;
  const env = process.env;
  const candidates = [
    env.CHROME_PATH,
    env.PUPPETEER_EXECUTABLE_PATH,
    process.platform === 'win32' && path.join(env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
    process.platform === 'win32' && path.join(env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Google/Chrome/Application/chrome.exe'),
    process.platform === 'win32' && path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'Google/Chrome/Application/chrome.exe'),
    process.platform === 'win32' && path.join(env.PROGRAMFILES || 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe'),
    process.platform === 'win32' && path.join(env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
    process.platform === 'darwin' && '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    process.platform === 'darwin' && '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    process.platform === 'darwin' && '/Applications/Chromium.app/Contents/MacOS/Chromium',
    process.platform === 'linux' && '/usr/bin/google-chrome',
    process.platform === 'linux' && '/usr/bin/google-chrome-stable',
    process.platform === 'linux' && '/usr/bin/chromium',
    process.platform === 'linux' && '/usr/bin/chromium-browser'
  ].filter(Boolean);
  return candidates.find((p) => { try { return fs.existsSync(p); } catch (e) { return false; } }) || '';
}

module.exports = { findChrome };
