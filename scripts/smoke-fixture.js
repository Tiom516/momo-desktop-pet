/*
 * 冒烟测试 / 打包产物测试共用的隔离夹具：
 * 在临时目录创建确定性的「活跃 Claude 会话」（sessions 注册表 + transcript JSONL），
 * 并隔离其它 Agent 数据源，保证在干净机器 / CI / 打包产物上不依赖本机真实会话。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SMOKE_SESSION_ID = 'sess-smoke-0001';

function createSmokeFixture(tmp) {
  const nowIso = () => new Date().toISOString();
  const sessionId = SMOKE_SESSION_ID;
  const claudeDir = path.join(tmp, 'claude');
  const sessionsDir = path.join(claudeDir, 'sessions');
  const projectDir = path.join(claudeDir, 'projects', 'smoke-project');
  const cwd = path.join(tmp, 'project');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });

  // pid 使用当前常驻的 node 进程（父进程在 spawnSync 期间存活），保证 pidAlive 为真
  fs.writeFileSync(path.join(sessionsDir, process.pid + '.json'), JSON.stringify({
    pid: process.pid,
    sessionId: sessionId,
    cwd: cwd,
    name: 'smoke-project',
    status: 'busy',
    updatedAt: Date.now() + 60 * 60 * 1000
  }));

  const transcriptLines = [
    {
      type: 'user', sessionId: sessionId, cwd: cwd, timestamp: nowIso(),
      message: { role: 'user', content: '实现 MOMO 冒烟测试任务' }
    },
    {
      type: 'assistant', sessionId: sessionId, cwd: cwd, timestamp: nowIso(),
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
  fs.writeFileSync(path.join(projectDir, sessionId + '.jsonl'), transcriptLines.map((o) => JSON.stringify(o)).join('\n') + '\n');

  const emptyCodex = path.join(tmp, 'empty-codex');
  const emptyWorkbuddy = path.join(tmp, 'empty-workbuddy');
  const emptyAntigravity = path.join(tmp, 'empty-antigravity');
  fs.mkdirSync(emptyCodex, { recursive: true });
  fs.mkdirSync(emptyWorkbuddy, { recursive: true });
  fs.mkdirSync(emptyAntigravity, { recursive: true });

  const env = {
    MOMO_USER_DATA: path.join(tmp, 'user-data'),
    MOMO_BRIDGE_PORT: String(47500 + Math.floor(Math.random() * 1000)),
    MOMO_DISABLE_WATCHER: '1',
    MOMO_CCSWITCH_DISABLE: '1',
    MOMO_SKIP_ONBOARDING: '1',
    MOMO_CLAUDE_DIR: claudeDir,
    MOMO_CLAUDE_SESSION_ID: sessionId,
    CLAUDE_CODE_SESSION_ID: sessionId,
    MOMO_CODEX_DIR: emptyCodex,
    MOMO_WORKBUDDY_ROOT: emptyWorkbuddy,
    MOMO_ANTIGRAVITY_DIR: emptyAntigravity
  };
  return { env: env, sessionId: sessionId, claudeDir: claudeDir, cwd: cwd };
}

module.exports = { createSmokeFixture, SMOKE_SESSION_ID };
