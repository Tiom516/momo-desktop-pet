/* 隔离式 Electron 冒烟运行器：
 * - 使用临时用户目录与随机端口，避免与正在运行的桌宠实例冲突
 * - 通过 smoke-fixture.js 构造确定性的活跃 Claude 会话夹具，干净机器 / CI 也能完整通过
 * - 支持 --exe <路径>（或 MOMO_PACKAGED_EXE）对打包后的可执行文件运行冒烟
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const paths = require('../electron/paths');
const { createSmokeFixture } = require('./smoke-fixture');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = { exe: '' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--exe' && argv[i + 1]) { out.exe = argv[i + 1]; i++; }
    else if (argv[i].startsWith('--exe=')) out.exe = argv[i].slice(6);
  }
  return out;
}

function runSmoke(opts) {
  opts = opts || {};
  const packagedExe = opts.exe || process.env.MOMO_PACKAGED_EXE || '';
  let command = packagedExe;
  let args;
  if (packagedExe) {
    args = ['--smoke'];
  } else {
    command = paths.electronBinaryPath(ROOT);
    if (!command) {
      return { ok: false, status: 1, text: '', error: '未找到 Electron，可执行文件缺失；请先安装依赖（建议 Node >= 22.12）。' };
    }
    args = [ROOT, '--smoke'];
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-smoke-'));
  const fixture = createSmokeFixture(tmp);
  const env = Object.assign({}, process.env, fixture.env);
  delete env.MOMO_AGENT_TRIGGERED;
  delete env.MOMO_BRIDGE_TOKEN;

  const r = spawnSync(command, args, { cwd: ROOT, env: env, encoding: 'utf8', timeout: opts.timeoutMs || 180000, windowsHide: true });
  const text = (r.stdout || '') + (r.stderr || '');
  const ok = /\[smoke\] OK/.test(text) && /0 failed/.test(text) && r.status === 0;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  let error = '';
  if (!ok && !text.trim()) error = '[run-smoke] 未捕获到冒烟输出，退出码：' + r.status + (r.error ? ' · ' + r.error.message : '');
  return { ok: ok, status: r.status, text: text, error: error };
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const res = runSmoke({ exe: args.exe });
  if (res.text) process.stdout.write(res.text);
  if (res.error) console.error(res.error);
  process.exit(res.ok ? 0 : 1);
}

module.exports = { runSmoke };
