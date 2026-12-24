#!/usr/bin/env node
/*
 * MOMO 桌宠 · 通用 Agent 事件上报 CLI（支持任意 agentId：workbuddy / doubao / antigravity / codex / custom）
 *
 * 示例：
 *   node scripts/agent-report.js --agent workbuddy --session wb-1 --type prompt.submitted --title "整理会议纪要"
 *   node scripts/agent-report.js --agent workbuddy --session wb-1 --type tool.started --tool Edit --detail 会议纪要.md
 *   node scripts/agent-report.js --agent workbuddy --session wb-1 --type tool.finished --id <上一个id>
 *   node scripts/agent-report.js --agent antigravity --session ag-1 --type approval.requested --title "允许运行 npm test"
 *   node scripts/agent-report.js --agent antigravity --session ag-1 --type approval.resolved
 *   node scripts/agent-report.js --agent doubao --session db-1 --type todo.updated --todos '[{"content":"整理","status":"completed"},{"content":"输出","status":"in_progress"}]'
 *   node scripts/agent-report.js --sessions        # 查看全部活跃会话
 *   node scripts/agent-report.js --adapters        # 查看各 Adapter 状态与本地路径
 */
'use strict';

const http = require('http');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const next = process.argv[i + 1];
  if (!next || next.startsWith('--')) return true;
  return next;
}
const PORT = Number(arg('port', process.env.MOMO_BRIDGE_PORT || 47321));

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: PORT, path, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(buf) }); }
        catch (e) { resolve({ status: res.statusCode, body: buf }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  try {
    if (arg('sessions', false) === true) {
      const r = await request('GET', '/sessions');
      const list = (r.body && r.body.sessions) || [];
      console.log('活跃会话 ' + list.length + ' 个：');
      list.forEach((s) => console.log(' - [' + (s.agentLabel || s.agentId) + '] ' + (s.shortTitle || s.title || s.sessionId) + ' · ' + s.status + ' · ' + (s.phaseLabel || '') + ' · ' + (s.progressKnown ? s.progress + '%' : (s.stepsCompleted || 0) + ' 步')));
      return;
    }
    if (arg('adapters', false) === true) {
      const r = await request('GET', '/adapters');
      const list = (r.body && r.body.adapters) || [];
      list.forEach((a) => console.log(' - ' + a.id + ' (' + a.displayName + ')：' + a.status + (a.note ? ' · ' + a.note : '') + (a.paths && a.paths.length ? ' · ' + a.paths.join(' | ') : '')));
      return;
    }
    const agentId = String(arg('agent', ''));
    const sessionId = String(arg('session', 'default'));
    const type = String(arg('type', ''));
    if (!agentId || !type) {
      console.error('需要 --agent 和 --type（或使用 --sessions / --adapters）');
      process.exit(2);
    }
    const payload = {};
    const rawJson = arg('payload', '');
    if (rawJson) {
      try { Object.assign(payload, JSON.parse(rawJson)); } catch (e) { console.error('--payload 不是合法 JSON'); process.exit(2); }
    }
    const title = arg('title', '');
    if (title !== '') payload.title = String(title);
    const detail = arg('detail', '');
    if (detail !== '') payload.detail = String(detail);
    const project = arg('project', '');
    if (project !== '') payload.project = String(project);
    const windowTitle = arg('window-title', '');
    if (windowTitle !== '') payload.windowTitle = String(windowTitle);
    const tool = arg('tool', '');
    if (tool !== '') { payload.name = String(tool); payload.tool = String(tool); }
    const id = arg('id', '');
    if (id !== '') { payload.id = String(id); payload.toolUseId = String(id); }
    const error = arg('error', '');
    if (error !== '') payload.error = String(error);
    const todos = arg('todos', '');
    if (todos) {
      try { payload.todos = JSON.parse(String(todos)); } catch (e) { console.error('--todos 不是合法 JSON 数组'); process.exit(2); }
    }
    const event = { agentId: agentId, sessionId: sessionId, type: type, payload: payload };
    const r = await request('POST', '/event', event);
    if (r.status === 200 && r.body && r.body.ok) {
      console.log('已上报：[' + agentId + '] ' + type + (r.body.sessionKey ? ' → ' + r.body.sessionKey : ''));
    } else {
      console.error('上报失败：', JSON.stringify(r.body));
      process.exit(1);
    }
  } catch (e) {
    console.error('连接 MOMO 桥接服务失败（端口 ' + PORT + '），请确认桌宠正在运行：' + e.message);
    process.exit(1);
  }
})();
