/*
 * 多 Agent 中枢测试：
 *  - Claude 会话 + Codex JSONL + WorkBuddy 工作区 + 豆包/Antigravity 桥接事件
 *  - 多会话列表、置顶跟随、等待审批 override、费用估算
 * 运行：node scripts/test-agent-hub.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { AgentHub } = require('../electron/agent/agent-hub');
const ROOT = path.resolve(__dirname, '..');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-hub-test-'));
function check(name, ok, extra) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!ok) process.exitCode = 1;
}
function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}
const nowIso = () => new Date().toISOString();

// 1) Claude 临时会话
const claudeDir = path.join(tmp, 'claude');
const sid = 'claude-test-1';
fs.mkdirSync(path.join(claudeDir, 'sessions'), { recursive: true });
fs.writeFileSync(path.join(claudeDir, 'sessions', process.pid + '.json'), JSON.stringify({
  pid: process.pid, sessionId: sid, cwd: 'F:\\ClaudeProj', name: 'claude-proj', status: 'busy', updatedAt: Date.now()
}));
writeJsonl(path.join(claudeDir, 'projects', 'F--ClaudeProj', sid + '.jsonl'), [
  { type: 'user', sessionId: sid, cwd: 'F:\\ClaudeProj', timestamp: nowIso(), message: { role: 'user', content: 'Claude 测试任务' } },
  {
    type: 'assistant', sessionId: sid, timestamp: nowIso(),
    message: {
      role: 'assistant', model: 'claude-test', content: [{ type: 'tool_use', id: 'c-tool-1', name: 'Read', input: { file_path: 'a.js' } }],
      stop_reason: 'tool_use', usage: { input_tokens: 100, cache_read_input_tokens: 200, output_tokens: 50 }
    }
  }
]);

// 2) Codex 临时会话
const codexDir = path.join(tmp, 'codex');
const codexFile = path.join(codexDir, 'sessions', '2026', '12', '24', 'rollout-1.jsonl');
writeJsonl(codexFile, [
  { timestamp: nowIso(), type: 'session_meta', payload: { id: 'codex-sess-1', cwd: 'F:\\CodexProj', model: 'codex-test-model' } },
  { timestamp: nowIso(), type: 'event_msg', payload: { type: 'user_message', message: 'Codex 测试任务' } },
  { timestamp: nowIso(), type: 'response_item', payload: { type: 'function_call', call_id: 'cf-1', name: 'apply_patch', arguments: JSON.stringify({ patch: '*** Update File: src/app.js\n' }) } },
  { timestamp: nowIso(), type: 'response_item', payload: { type: 'function_call_output', call_id: 'cf-1', output: 'ok' } },
  { timestamp: nowIso(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 200 } } } },
  { timestamp: nowIso(), type: 'event_msg', payload: { type: 'task_complete' } }
]);

// 3) WorkBuddy 临时工作区
const wbRoot = path.join(tmp, 'workbuddy');
const wbDir = path.join(wbRoot, '2026-12-24-demo');
fs.mkdirSync(path.join(wbDir, '.workbuddy', 'memory'), { recursive: true });
fs.writeFileSync(path.join(wbDir, '.workbuddy', 'memory', '2026-12-24.md'), '# 2026-12-24\n- 完成 WorkBuddy 演示任务\n', 'utf8');
fs.writeFileSync(path.join(wbDir, 'output.txt'), 'demo output', 'utf8');

// 3b) Antigravity 临时会话（brain/<id>/.system_generated/logs/transcript_full.jsonl）
const agRoot = path.join(tmp, 'antigravity');
const agConvId = 'ag-conv-0001';
const agTranscript = path.join(agRoot, 'brain', agConvId, '.system_generated', 'logs', 'transcript_full.jsonl');
const agTs = nowIso();
const agTurn1 = [
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: agTs, content: '<USER_REQUEST>\n重构订单续费逻辑\n</USER_REQUEST>' },
  {
    step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: agTs,
    model: 'antigravity-test-model', input_tokens: 1000, cache_read_tokens: 2000, output_tokens: 300, thinking: 'plan',
    tool_calls: [
      { name: 'update_focus', args: { focus: '分析订单续费模块' } },
      { name: 'read_file', args: { Path: 'E:\\AgProj\\src\\order.js' } },
      { name: 'write_file', args: { Path: 'E:\\AgProj\\src\\order.js' } }
    ]
  },
  { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: agTs, content: 'ok' },
  { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: agTs, content: 'ok' }
];
writeJsonl(agTranscript, agTurn1);

const pricing = { currency: 'CNY', models: { 'codex-test-model': { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1 }, 'antigravity-test-model': { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1 } } };
const agentSettings = { agents: { claude: { enabled: true, notify: true }, codex: { enabled: true, notify: true }, workbuddy: { enabled: true, notify: true }, doubao: { enabled: true, notify: true }, antigravity: { enabled: true, notify: true }, bridge: { enabled: true, notify: true } } };
const hub = new AgentHub({
  userDataPath: tmp, claudeDir: claudeDir, codexDir: codexDir, workbuddyRoot: wbRoot, antigravityDir: agRoot,
  pricing: pricing, claudePollMs: 999999, codexPollMs: 999999, workbuddyPollMs: 999999, antigravityPollMs: 999999, approvalHeuristicMs: 999999,
  getSettings: () => agentSettings
});
let lastUpdate = null;
hub.on('update', (u) => { lastUpdate = u; });
hub.claudeWatcher.tick();
hub.codexAdapter.tick();
hub.workbuddyAdapter.tick();
hub.antigravityAdapter.tick();
hub.emitAll();

let sessions = hub.getSessions();
const claudeS = sessions.find((s) => s.agentId === 'claude');
const codexS = sessions.find((s) => s.agentId === 'codex');
const wbS = sessions.find((s) => s.agentId === 'workbuddy');
check('claude session discovered via hub', !!(claudeS && claudeS.title === 'Claude 测试任务'), claudeS && claudeS.title);
check('codex jsonl parsed (title/tool/steps/outputs)', !!(codexS && codexS.agentLabel === 'Codex' && codexS.title === 'Codex 测试任务' && codexS.stepsCompleted === 1 && codexS.outputs.some((o) => o.indexOf('app.js') >= 0)),
  codexS ? JSON.stringify({ title: codexS.title, steps: codexS.stepsCompleted, outputs: codexS.outputs, status: codexS.status }) : 'none');
check('codex tokens + estimated cost computed', !!(codexS && codexS.tokens.inputTotal === 1000 && codexS.tokens.cacheReadTotal === 500 && codexS.tokens.outputTotal === 200 && codexS.cost && codexS.cost.estimated > 0),
  codexS && codexS.cost ? JSON.stringify({ tokens: codexS.tokens, cost: codexS.cost }) : 'none');
check('workbuddy workspace activity adapter works', !!(wbS && wbS.agentLabel === 'WorkBuddy' && wbS.confidence === 'low'), wbS && wbS.phaseDetail);
const agNative = sessions.find((s) => s.agentId === 'antigravity' && s.sessionId === agConvId);
check('antigravity transcript parsed (working, tool, tokens, outputs, cost)',
  !!(agNative && agNative.agentLabel === 'Antigravity' && agNative.status === 'working' && agNative.title === '重构订单续费逻辑'
    && agNative.phaseLabel === '编写代码' && agNative.currentTool && agNative.currentTool.detail === 'order.js'
    && agNative.stepsCompleted === 2 && agNative.outputs.some((o) => o.indexOf('order.js') >= 0)
    && agNative.tokens.inputTotal === 1000 && agNative.tokens.cacheReadTotal === 2000 && agNative.tokens.outputTotal === 300
    && agNative.contextTokens === 3000 && agNative.cost && agNative.cost.estimated > 0 && agNative.sessionKey === 'antigravity:' + agConvId),
  agNative ? JSON.stringify({ status: agNative.status, title: agNative.title, phase: agNative.phaseLabel, tool: agNative.currentTool, steps: agNative.stepsCompleted, tokens: agNative.tokens, cost: agNative.cost, outputs: agNative.outputs }) : 'none');

// 续写 Antigravity transcript：最后一个工具完成 + 最终回复 → done
fs.appendFileSync(agTranscript, [
  { step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: nowIso(), content: 'written' },
  { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: nowIso(), model: 'antigravity-test-model', input_tokens: 500, cache_read_tokens: 3500, output_tokens: 120, content: '已完成重构并补充单元测试' }
].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
hub.antigravityAdapter.tick();
const agDone = hub.getSessions().find((s) => s.agentId === 'antigravity' && s.sessionId === agConvId);
check('antigravity transcript transitions to done with final reply',
  !!(agDone && agDone.status === 'done' && agDone.progress === 100 && agDone.phaseLabel === '已完成' && agDone.phaseDetail === '已完成重构并补充单元测试'
    && agDone.tokens.inputTotal === 1500 && agDone.tokens.cacheReadTotal === 5500 && agDone.tokens.outputTotal === 420 && agDone.stepsCompleted === 3),
  agDone ? JSON.stringify({ status: agDone.status, progress: agDone.progress, phase: agDone.phaseLabel, detail: agDone.phaseDetail, steps: agDone.stepsCompleted, tokens: agDone.tokens }) : 'none');
const agInfoNow = hub.getAdaptersInfo().find((a) => a.id === 'antigravity');
check('antigravity adapter reports available with sessions/tokens capabilities', !!(agInfoNow && agInfoNow.status === 'available' && agInfoNow.capabilities && agInfoNow.capabilities.sessions === true && agInfoNow.capabilities.tokens === true && agInfoNow.confidence === 'high'), JSON.stringify(agInfoNow));

// 4) Bridge events: 豆包 + Antigravity + approval
hub.ingestEvent({ agentId: 'doubao', sessionId: 'db-1', type: 'prompt.submitted', payload: { title: '豆包对话测试', project: '豆包', cwd: 'web', windowTitle: 'Doubao' } });
hub.ingestEvent({ agentId: 'doubao', sessionId: 'db-1', type: 'tool.started', payload: { id: 't1', name: 'WebSearch', input: { query: '桌面宠物' } } });
hub.ingestEvent({ agentId: 'doubao', sessionId: 'db-1', type: 'tool.finished', payload: { id: 't1' } });
hub.ingestEvent({ agentId: 'doubao', sessionId: 'db-1', type: 'todo.updated', payload: { todos: [{ id: 1, content: '整理结果', status: 'completed' }, { id: 2, content: '输出回复', status: 'in_progress' }] } });
hub.ingestEvent({ agentId: 'antigravity', sessionId: 'ag-1', type: 'prompt.submitted', payload: { title: 'Antigravity 任务', project: 'Antigravity' } });
hub.ingestEvent({ agentId: 'antigravity', sessionId: 'ag-1', type: 'approval.requested', payload: { id: 'ag-ap-1', title: '允许执行命令 npm test', detail: 'bash', tool: 'Bash' } });

sessions = hub.getSessions();
const dbS = sessions.find((s) => s.agentId === 'doubao');
const agS = sessions.find((s) => s.sessionKey === 'antigravity:ag-1');
check('doubao session with todo/progress/generic tool', !!(dbS && dbS.agentLabel === '豆包' && dbS.progressKnown === true && dbS.progress === 50 && dbS.stepsCompleted === 1),
  dbS ? JSON.stringify({ p: dbS.progress, known: dbS.progressKnown, steps: dbS.stepsCompleted }) : 'none');
check('antigravity approval event puts session awaiting', !!(agS && agS.status === 'awaiting_approval' && agS.approval && agS.approval.source === 'event' && agS.agentLabel === 'Antigravity'),
  agS ? JSON.stringify({ status: agS.status, ap: agS.approval }) : 'none');
const activeNow = hub.getActiveState();
check('active state exposes pendingApprovals', !!(activeNow.pendingApprovals && activeNow.pendingApprovals.length >= 1 && activeNow.pendingApprovals.some((p) => p.agentId === 'antigravity')),
  activeNow.pendingApprovals ? JSON.stringify(activeNow.pendingApprovals.map((p) => p.agentLabel + ':' + p.sessionKey)) : 'none');

// 5) pin session
hub.pinSession('doubao:db-1');
check('pinSession switches active follow session', hub.getActiveState().sessionKey === 'doubao:db-1', hub.getActiveState().sessionKey);
const focus = hub.focusInfo('doubao:db-1');
check('focusInfo carries window hint', !!(focus && focus.titlePattern === 'Doubao'), JSON.stringify(focus));

// 6) resolve approval -> working
hub.ingestEvent({ agentId: 'antigravity', sessionId: 'ag-1', type: 'approval.resolved', payload: {} });
const agS2 = hub.getSessions().find((s) => s.sessionKey === 'antigravity:ag-1');
check('approval.resolved resumes session', !!(agS2 && agS2.status === 'working' && !agS2.approval), agS2 && agS2.status);

// 7) Claude explicit approval override + clear
hub.ingestEvent({ agentId: 'claude', sessionId: sid, type: 'approval.requested', payload: { id: 'cl-ap-1', title: '允许编辑文件', detail: 'a.js', tool: 'Edit' } });
let claudeActive = hub.getSessions().find((s) => s.agentId === 'claude');
check('claude approval override (hook/event) works', !!(claudeActive && claudeActive.status === 'awaiting_approval' && claudeActive.approval && claudeActive.approval.source === 'event'),
  claudeActive && JSON.stringify({ status: claudeActive.status, ap: claudeActive.approval }));
hub.ingestEvent({ agentId: 'claude', sessionId: sid, type: 'approval.resolved', payload: {} });
claudeActive = hub.getSessions().find((s) => s.agentId === 'claude');
check('claude approval override cleared on resolved', !!(claudeActive && claudeActive.status !== 'awaiting_approval'), claudeActive && claudeActive.status);

// 8) adapters info + failure session
hub.ingestEvent({ agentId: 'doubao', sessionId: 'db-1', type: 'tool.failed', payload: { id: 't2', error: '网络请求失败' } });
const dbS2 = hub.getSessions().find((s) => s.agentId === 'doubao');
check('tool failure recorded', !!(dbS2 && dbS2.errorCount === 1 && dbS2.lastError && /网络请求失败/.test(dbS2.lastError.message)), dbS2 && JSON.stringify(dbS2.lastError));
// agent enable/disable settings filter sessions
agentSettings.agents.doubao.enabled = false;
hub.refresh();
check('disabled agent is hidden from sessions + active', !hub.getSessions().some((s) => s.agentId === 'doubao') && !hub.getActiveState().pendingApprovals.some((p) => p.agentId === 'doubao'),
  hub.getSessions().map((s) => s.agentId).join(','));
agentSettings.agents.doubao.enabled = true;
hub.refresh();
check('re-enabled agent returns to sessions', hub.getSessions().some((s) => s.agentId === 'doubao'), hub.getSessions().map((s) => s.agentId).join(','));
const infos = hub.getAdaptersInfo().map((a) => a.id);
check('adapter info lists all agents', ['claude', 'codex', 'workbuddy', 'antigravity', 'doubao', 'bridge'].every((id) => infos.indexOf(id) >= 0), infos.join(','));

// 9) 启发式弱提示不进审批、不抢活跃位；陈旧会话让位；显式置顶仍优先
const hub2 = new AgentHub({
  userDataPath: tmp, claudeDir: path.join(tmp, 'claude-empty'), codexDir: path.join(tmp, 'codex-empty'),
  workbuddyRoot: path.join(tmp, 'wb-empty'), pricing: pricing,
  claudePollMs: 999999, codexPollMs: 999999, workbuddyPollMs: 999999,
  getSettings: () => agentSettings
});
const tnow = Date.now();
const mkState = (sid, status, extra) => Object.assign({
  source: 'claude', agentId: 'claude', agentLabel: 'Claude', sessionId: sid, sessionKey: 'claude:' + sid,
  title: '任务-' + sid, shortTitle: '任务-' + sid, status, activity: 'tool', phaseLabel: '执行命令', phaseDetail: '',
  progress: 0, progressKnown: false, phases: [], logs: [], outputs: [], todos: [], tokens: null,
  updatedAt: tnow, registryUpdatedAt: tnow, lastActivityAt: tnow, approval: null, approvalHint: null, stalled: false
}, extra || {});
hub2.setAdapterStates('claude', [
  mkState('old', 'awaiting_approval', { lastActivityAt: tnow - 200000, approval: { id: 'heur-1', title: '等待确认：执行命令', confidence: 'low', source: 'heuristic', advisory: true } }),
  mkState('new', 'working', { lastActivityAt: tnow })
]);
hub2.activeKey = 'claude:old';
hub2.claudeWatcher.currentState = { sessionKey: 'claude:new' };
hub2.emitAll();
let h2active = hub2.getActiveState();
check('low-confidence heuristic wait is excluded from pendingApprovals', h2active.pendingApprovals.length === 0, JSON.stringify(h2active.pendingApprovals));
check('heuristic wait does not steal active from fresh working session', h2active.sessionKey === 'claude:new', h2active.sessionKey);

hub2.setAdapterStates('claude', [
  mkState('old2', 'working', { lastActivityAt: tnow - 200000 }),
  mkState('new2', 'working', { lastActivityAt: tnow, approvalHint: { id: 'hint-new2', title: '可能等待确认：读取文件', confidence: 'low', source: 'heuristic', advisory: true } })
]);
hub2.activeKey = 'claude:old2';
hub2.claudeWatcher.currentState = { sessionKey: 'claude:new2' };
hub2.emitAll();
check('stale active working session yields to fresher active session', hub2.getActiveState().sessionKey === 'claude:new2', hub2.getActiveState().sessionKey);

hub2.pinSession('claude:old2');
hub2.emitAll();
check('explicit pin keeps user-selected session even if stale', hub2.getActiveState().sessionKey === 'claude:old2', hub2.getActiveState().sessionKey);

hub2.ingestEvent({ agentId: 'claude', sessionId: 'new2', type: 'approval.requested', payload: { id: 'ap-2', title: '允许编辑文件', detail: 'b.js', tool: 'Edit' } });
const ovState = hub2.getSessions().find((s) => s.sessionKey === 'claude:new2');
check('confirmed approval override upgrades status and clears hint', !!(ovState && ovState.status === 'awaiting_approval' && ovState.approval && ovState.confidence === 'high' && !ovState.approvalHint),
  ovState && JSON.stringify({ status: ovState.status, ap: ovState.approval && ovState.approval.source, hint: ovState.approvalHint }));
check('confirmed approval enters pendingApprovals', hub2.getActiveState().pendingApprovals.some((p) => p.sessionKey === 'claude:new2'),
  JSON.stringify(hub2.getActiveState().pendingApprovals.map((p) => p.sessionKey)));
hub2.ingestEvent({ agentId: 'claude', sessionId: 'new2', type: 'approval.resolved', payload: {} });
const ovCleared = hub2.getSessions().find((s) => s.sessionKey === 'claude:new2');
check('confirmed approval resolves back to working', !!(ovCleared && ovCleared.status === 'working' && !ovCleared.approval), ovCleared && ovCleared.status);
hub2.pinSession(null);

hub.stop();

// 10) Antigravity 摘要库（SQLite）+ transcript 联合解析：需要 node:sqlite，借助 Electron 自带 Node 运行
const electronBin = require('../electron/paths').electronBinaryPath(ROOT);
if (electronBin && fs.existsSync(electronBin)) {
  const sub = spawnSync(electronBin, [path.join(__dirname, 'test-antigravity-sqlite.js')], {
    cwd: ROOT, env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }), encoding: 'utf8', timeout: 40000, windowsHide: true
  });
  const subOut = ((sub.stdout || '') + (sub.stderr || '')).trim();
  if (subOut) console.log(subOut.split(/\r?\n/).map((l) => '  ' + l).join('\n'));
  check('antigravity summary sqlite + status integration (electron node)', sub.status === 0 && /ALL ANTIGRAVITY SQLITE TESTS PASSED/.test(subOut), 'status=' + sub.status);
} else {
  console.log('SKIP antigravity summary sqlite integration (Electron binary not found)');
}

fs.rmSync(tmp, { recursive: true, force: true });
setTimeout(() => {
  console.log('\n--- RESULT ---');
  const failed = process.exitCode ? 1 : 0;
  console.log(failed ? 'SOME TESTS FAILED' : 'ALL HUB TESTS PASSED');
  process.exit(failed);
}, 50);
