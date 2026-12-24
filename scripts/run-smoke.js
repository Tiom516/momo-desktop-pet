/* 隔离式 Electron 冒烟运行器：使用临时用户目录与随机端口，避免与正在运行的桌宠实例冲突 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const paths = require('../electron/paths');

const ROOT = path.resolve(__dirname, '..');
const electron = paths.electronBinaryPath(ROOT);
if (!electron) {
  console.error('未找到 Electron，可执行文件缺失；请先安装依赖（建议 Node >= 22.12）。');
  process.exit(1);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-smoke-'));
const env = Object.assign({}, process.env, {
  MOMO_USER_DATA: path.join(tmp, 'user-data'),
  MOMO_BRIDGE_PORT: String(47500 + Math.floor(Math.random() * 1000)),
  MOMO_DISABLE_WATCHER: '1',
  MOMO_CCSWITCH_DISABLE: '1'
});
delete env.MOMO_AGENT_TRIGGERED;
const r = spawnSync(electron, [ROOT, '--smoke'], { cwd: ROOT, env: env, encoding: 'utf8', timeout: 180000, windowsHide: true });
const text = (r.stdout || '') + (r.stderr || '');
process.stdout.write(text);
const ok = /\[smoke\] OK/.test(text) && /0 failed/.test(text) && r.status === 0;
if (!ok && !text.trim()) {
  console.error('[run-smoke] 未捕获到冒烟输出，退出码：' + r.status + (r.error ? ' · ' + r.error.message : ''));
}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
process.exit(ok ? 0 : 1);
