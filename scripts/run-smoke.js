/* 隔离式 Electron 冒烟运行器：
 * - 使用临时用户目录与随机端口，避免与正在运行的桌宠实例冲突
 * - 在临时目录构造一个确定性的「活跃 Claude 会话」夹具（sessions 注册表 + transcript），
 *   使冒烟测试在干净机器 / CI 上无需真实 Claude 会话也能完整通过
 */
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

// ---- 构造 Claude 会话夹具（pid 使用当前常驻的 node 进程，保证 pidAlive 为真）----
const SESSION_ID = 'sess-smoke-0001';
const claudeDir = path.join(tmp, 'claude');
const sessionsDir = path.join(claudeDir, 'sessions');
const projectDir = path.join(claudeDir, 'projects', 'smoke-project');
const cwd = path.join(tmp, 'project');
fs.mkdirSync(sessionsDir, { recursive: true });
fs.mkdirSync(projectDir, { recursive: true });
fs.mkdirSync(cwd, { recursive: true });
const nowIso = () => new Date().toISOString();
fs.writeFileSync(path.join(sessionsDir, process.pid + '.json'), JSON.stringify({
  pid: process.pid,
  sessionId: SESSION_ID,
  cwd: cwd,
  name: 'smoke-project',
  status: 'busy',
  updatedAt: Date.now() + 60 * 60 * 1000
}));
const transcriptLines = [
  {
    type: 'user', sessionId: SESSION_ID, cwd: cwd, timestamp: nowIso(),
    message: { role: 'user', content: '实现 MOMO 冒烟测试任务' }
  },
  {
    type: 'assistant', sessionId: SESSION_ID, cwd: cwd, timestamp: nowIso(),
    message: {
      role: 'assistant', model: 'claude-smoke-model',
      content: [
        { type: 'thinking', thinking: '先列出步骤再修改文件' },
        {
          type: 'tool_use', id: 'smoke-todo-1', name: 'TodoWrite',
          input: {
            todos: [
              { content: '读取项目结构', status: 'completed', activeForm: '读取项目结构' },
              { content: '实现冒烟测试', status: 'in_progress', activeForm: '正在实现冒烟测试' },
              { content: '整理结果', status: 'pending', activeForm: '整理结果' }
            ]
          }
        },
        { type: 'tool_use', id: 'smoke-edit-1', name: 'Edit', input: { file_path: path.join(cwd, 'src', 'index.js') } }
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 120, cache_read_input_tokens: 800, output_tokens: 60 }
    }
  }
];
fs.writeFileSync(path.join(projectDir, SESSION_ID + '.jsonl'), transcriptLines.map((o) => JSON.stringify(o)).join('\n') + '\n');

// 隔离其他 Agent 数据源，避免受本机真实会话影响
const emptyCodex = path.join(tmp, 'empty-codex');
const emptyWorkbuddy = path.join(tmp, 'empty-workbuddy');
fs.mkdirSync(emptyCodex, { recursive: true });
fs.mkdirSync(emptyWorkbuddy, { recursive: true });

const env = Object.assign({}, process.env, {
  MOMO_USER_DATA: path.join(tmp, 'user-data'),
  MOMO_BRIDGE_PORT: String(47500 + Math.floor(Math.random() * 1000)),
  MOMO_DISABLE_WATCHER: '1',
  MOMO_CCSWITCH_DISABLE: '1',
  MOMO_CLAUDE_DIR: claudeDir,
  MOMO_CLAUDE_SESSION_ID: SESSION_ID,
  CLAUDE_CODE_SESSION_ID: SESSION_ID,
  MOMO_CODEX_DIR: emptyCodex,
  MOMO_WORKBUDDY_ROOT: emptyWorkbuddy
});
delete env.MOMO_AGENT_TRIGGERED;
delete env.MOMO_BRIDGE_TOKEN;
const r = spawnSync(electron, [ROOT, '--smoke'], { cwd: ROOT, env: env, encoding: 'utf8', timeout: 180000, windowsHide: true });
const text = (r.stdout || '') + (r.stderr || '');
process.stdout.write(text);
const ok = /\[smoke\] OK/.test(text) && /0 failed/.test(text) && r.status === 0;
if (!ok && !text.trim()) {
  console.error('[run-smoke] 未捕获到冒烟输出，退出码：' + r.status + (r.error ? ' · ' + r.error.message : ''));
}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
process.exit(ok ? 0 : 1);
