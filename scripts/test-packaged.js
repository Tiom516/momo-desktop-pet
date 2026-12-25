/*
 * 打包产物冒烟检查：
 *   1) 用 electron-builder --dir 生成当前平台的未压缩产物（--skip-build 可复用已有 dist）
 *   2) 断言 asar 与关键解包资源存在（Hook 桥、后台监听脚本、角色资源、字体）
 *   3) Windows（或显式 --run-smoke）下对打包后的可执行文件运行完整 smoke
 *
 * 用法：node scripts/test-packaged.js [--skip-build] [--run-smoke]
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runSmoke } = require('./run-smoke');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const skipBuild = args.includes('--skip-build');
const forceSmoke = args.includes('--run-smoke');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}

function findFile(dir, predicate, maxDepth) {
  if (!dir || !fs.existsSync(dir)) return '';
  const depth = maxDepth == null ? 4 : maxDepth;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return ''; }
  for (const ent of entries) {
    if (predicate(ent.name, path.join(dir, ent.name), ent)) return path.join(dir, ent.name);
  }
  if (depth <= 0) return '';
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const found = findFile(path.join(dir, ent.name), predicate, depth - 1);
    if (found) return found;
  }
  return '';
}

function locatePackaged() {
  const dist = path.join(ROOT, 'dist');
  if (!fs.existsSync(dist)) return null;
  const platform = process.platform;
  if (platform === 'win32') {
    const dir = path.join(dist, 'win-unpacked');
    const exe = findFile(dir, (name) => /\.exe$/i.test(name) && !/^uninstall/i.test(name), 0);
    return exe ? { exe: exe, resources: path.join(dir, 'resources'), dir: dir, dist: dist } : null;
  }
  if (platform === 'darwin') {
    const entries = fs.readdirSync(dist);
    for (const ent of entries) {
      if (!/^mac/.test(ent)) continue;
      const appDir = path.join(dist, ent);
      const app = findFile(appDir, (name, full, d) => d.isDirectory() && /\.app$/.test(name), 0);
      if (!app) continue;
      const macos = path.join(app, 'Contents', 'MacOS');
      const exe = findFile(macos, (name) => !/^\./.test(name), 0);
      return exe ? { exe: exe, resources: path.join(app, 'Contents', 'Resources'), dir: appDir, dist: dist } : null;
    }
    return null;
  }
  const dir = path.join(dist, 'linux-unpacked');
  let exe = '';
  try {
    const names = fs.readdirSync(dir);
    for (const n of names) {
      if (n === 'resources' || n === 'locales' || /\.(so|pak|bin|dat|json|png)$/.test(n)) continue;
      const full = path.join(dir, n);
      try { if (fs.statSync(full).isFile() && (fs.statSync(full).mode & 0o111)) { exe = full; break; } } catch (e) { /* ignore */ }
    }
  } catch (e) { exe = ''; }
  return exe ? { exe: exe, resources: path.join(dir, 'resources'), dir: dir, dist: dist } : null;
}

function main() {
  if (!skipBuild) {
    const bin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');
    if (!fs.existsSync(bin)) {
      console.error('未找到 electron-builder，请先运行 npm install');
      process.exit(1);
    }
    console.log('[packaged] building unpacked app via scripts/build-dist.js --dir ...');
    const r = spawnSync(process.execPath, [path.join(__dirname, 'build-dist.js'), '--dir'], {
      cwd: ROOT,
      stdio: 'inherit',
      env: Object.assign({}, process.env, { CSC_IDENTITY_AUTO_DISCOVERY: 'false' })
    });
    if (r.status !== 0) {
      console.log('FAIL electron-builder --dir');
      process.exit(1);
    }
  }

  const info = locatePackaged();
  check('packaged output found', !!info, info ? info.exe : 'dist/ 中未找到打包产物');
  if (!info) { console.log('\n' + passed + ' passed, ' + failed + ' failed'); process.exit(1); }

  const res = info.resources;
  check('app.asar exists', fs.existsSync(path.join(res, 'app.asar')));
  const unpacked = path.join(res, 'app.asar.unpacked');
  check('unpacked hook-bridge.js exists', fs.existsSync(path.join(unpacked, 'electron', 'hook-bridge.js')));
  check('unpacked agent-watch.js exists', fs.existsSync(path.join(unpacked, 'electron', 'agent-watch.js')));
  check('unpacked main.js & paths.js exist', fs.existsSync(path.join(unpacked, 'electron', 'main.js')) && fs.existsSync(path.join(unpacked, 'electron', 'paths.js')));
  check('unpacked characters manifest exists', fs.existsSync(path.join(unpacked, 'characters', 'momo', 'manifest.json')));
  check('unpacked fonts exist', fs.existsSync(path.join(unpacked, 'assets', 'fonts', 'Nunito.ttf')));

  const canSmoke = process.platform === 'win32' || forceSmoke;
  if (canSmoke) {
    console.log('[packaged] running smoke on ' + info.exe);
    const smoke = runSmoke({ exe: info.exe, timeoutMs: 180000 });
    if (!smoke.ok) console.log(smoke.text.slice(-2500));
    check('packaged app passes smoke suite', smoke.ok, smoke.error || '');
  } else {
    console.log('[packaged] 当前平台跳过 GUI 冒烟（可用 --run-smoke 强制启用）');
  }

  console.log('\n--- PACKAGED RESULT ---');
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main();
