/*
 * MOMO 桌宠 · 安装后确保 Electron 二进制存在
 *
 * Electron 45 起不再在 electron 包内提供 postinstall，二进制改为按需下载：
 *   - 普通 Node 程序里 require('electron') 首次调用时才触发下载
 *   - 或手动执行 `npx install-electron`
 * 本项目通过本脚本在 npm install / npm ci 后主动下载，保证 momo-pet doctor/start/smoke 可用。
 * 可通过 ELECTRON_SKIP_BINARY_DOWNLOAD=1 跳过；下载源可设置 ELECTRON_MIRROR。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD === '1') process.exit(0);

const root = path.resolve(__dirname, '..');
let paths;
try {
  paths = require('../electron/paths');
} catch (e) {
  process.exit(0);
}

// 已有可用二进制（本地开发环境 / 已下载）→ 直接通过
if (paths.electronBinaryPath(root)) process.exit(0);

// 定位 electron 包目录（兼容 npm 提升到上层 node_modules 的情况）
let pkgDir = '';
try {
  pkgDir = path.dirname(require.resolve('electron/package.json', { paths: [root, __dirname] }));
} catch (e) {
  // electron 尚未安装（如单独使用该脚本）→ 不阻塞
  process.exit(0);
}
const installScript = path.join(pkgDir, 'install.js');
if (!fs.existsSync(installScript)) process.exit(0);

console.log('[momo] 正在下载 Electron 运行时（首次约 100MB，请稍候）...');
const res = spawnSync(process.execPath, [installScript], { stdio: 'inherit', cwd: pkgDir });
if (res.status === 0 && paths.electronBinaryPath(root)) {
  console.log('[momo] Electron 运行时已就绪');
  process.exit(0);
}

console.error('');
console.error('[momo] Electron 运行时下载失败。请检查：');
console.error('  1) Node.js 版本需 >= 22.12（当前 ' + process.version + '）');
console.error('  2) 中国大陆网络可设置镜像后重试：');
console.error('     bash:       ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install');
console.error('     PowerShell: $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install');
console.error('  3) 也可手动执行：npx install-electron');
process.exit(res.status || 1);
