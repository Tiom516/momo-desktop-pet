/*
 * 打包构建包装器：
 * 本项目把 electron 放在 dependencies 中，以便 `npm install -g momo-desktop-pet` 可用；
 * 但 electron-builder 要求 electron 只能位于 devDependencies。
 * 本脚本在临时目录生成一份构建副本（不污染仓库），把 electron 移入 devDependencies 并复用 node_modules，
 * 再以 electron-builder 打包，产物输出到项目 dist/。
 *
 * 用法：node scripts/build-dist.js [--dir] [--win|--mac|--linux] [--publish never]
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const EXCLUDE_TOP = new Set(['node_modules', 'dist', '.git', 'screenshots', '.workbuddy', 'bridge', 'release', 'out', '.cache']);

function copyFilter(src) {
  // Windows 下 fs.cpSync 传入的源路径带 \\?\ 扩展前缀，需先规范化再做相对路径计算
  const normSrc = process.platform === 'win32' ? String(src).replace(/^\\\\\?\\/, '') : String(src);
  const rel = path.relative(ROOT, normSrc);
  if (!rel) return true;
  const parts = rel.split(path.sep);
  if (EXCLUDE_TOP.has(parts[0])) return false;
  if (parts[0] === 'assets' && parts[1] === 'raw') return false;
  if (/\.(log|tgz)$/i.test(path.basename(src))) return false;
  if (path.basename(src) === 'release-notes.md') return false;
  if (parts[0] === '.github') return false;
  if (parts[0] === 'docs' && parts[1] === 'images') return true;
  if (parts[0] === 'docs' && /^PROMOTION/.test(parts[1] || '')) return false;
  return true;
}

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-dist-stage-'));
const outStage = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-dist-out-'));
const nmDst = path.join(stage, 'node_modules');
let linked = false;
let exitCode = 1;

try {
  fs.cpSync(ROOT, stage, { recursive: true, filter: copyFilter });

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const electronRange = pkg.dependencies && pkg.dependencies.electron;
  if (electronRange) {
    pkg.devDependencies = Object.assign({}, pkg.devDependencies, { electron: electronRange });
    delete pkg.dependencies.electron;
    if (Object.keys(pkg.dependencies).length === 0) delete pkg.dependencies;
  }
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8');

  // 复用项目已安装的 node_modules（junction / symlink，不复制）
  fs.symlinkSync(path.join(ROOT, 'node_modules'), nmDst, process.platform === 'win32' ? 'junction' : 'dir');
  linked = true;

  const bin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');
  if (!fs.existsSync(bin)) {
    console.error('[build-dist] 未找到 electron-builder，请先运行 npm install（Node >= 22.12）');
    process.exitCode = 1;
  } else {
    // 先输出到临时目录（与 staging 同盘，避免 F: 等非 NTFS 盘上 rcedit 无法提交资源的问题），成功后复制到项目 dist/
    const ebArgs = args.concat(['-c.directories.output=' + outStage]);
    const r = spawnSync(bin, ebArgs, {
      cwd: stage,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: Object.assign({}, process.env, { CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY || 'false' })
    });
    exitCode = r.status == null ? 1 : r.status;
    if (exitCode === 0) {
      const distDir = path.join(ROOT, 'dist');
      fs.mkdirSync(distDir, { recursive: true });
      fs.cpSync(outStage, distDir, { recursive: true, force: true });
      console.log('[build-dist] artifacts copied to ' + distDir);
    }
  }
} catch (e) {
  console.error('[build-dist] ' + (e && e.stack ? e.stack : e));
  exitCode = 1;
} finally {
  try {
    if (linked) { try { fs.unlinkSync(nmDst); } catch (e) { /* ignore */ } }
    fs.rmSync(stage, { recursive: true, force: true });
    fs.rmSync(outStage, { recursive: true, force: true });
  } catch (e) { /* ignore */ }
}
process.exit(exitCode);
