/*
 * ClaudeWatcher 单元测试（不启动 Electron）：
 * 构造临时 ~/.claude 目录，逐步追加 transcript 行，验证状态机、步骤、Todo 进度、文件清单与完成态。
 * 运行：node scripts/test-watcher.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ClaudeWatcher, TranscriptParser, DONE_GRACE_MS, PENDING_STALL_MS, ABANDON_SETTLE_MS } = require('../electron/claude-watcher');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-watcher-test-'));
const claudeDir = path.join(tmpRoot, '.claude');
const sessionsDir = path.join(claudeDir, 'sessions');
const projDir = path.join(claudeDir, 'projects', 'F--DemoProject');
fs.mkdirSync(sessionsDir, { recursive: true });
fs.mkdirSync(projDir, { recursive: true });

const sessionId = 'sess-test-0001';
const sessionFile = path.join(sessionsDir, process.pid + '.json');
function writeSession(status) {
  fs.writeFileSync(sessionFile, JSON.stringify({
    pid: process.pid,
    sessionId: sessionId,
    cwd: 'F:\\DemoProject',
    name: 'demo-project-1',
    status: status,
    updatedAt: Date.now()
  }));
}
writeSession('busy');

const transcript = path.join(projDir, sessionId + '.jsonl');
fs.writeFileSync(transcript, '');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS ' + name + (extra ? ' — ' + extra : '')); }
  else { failed++; console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); }
}
function append(obj) {
  fs.appendFileSync(transcript, JSON.stringify(obj) + '\n');
}
const nowIso = () => new Date().toISOString();

const watcher = new ClaudeWatcher({ claudeDir: claudeDir, pollMs: 999999, pricing: { currency: 'CNY', models: { 'claude-test-1': { input: 10, output: 20, cacheRead: 1, cacheWrite: 1 } } } });
let latest = null;
watcher.on('state', (s) => { latest = s; });
function tick() { watcher.tick(); return latest; }

(async () => {
  writeSession('busy');
  append({
    type: 'user', sessionId, cwd: 'F:\\DemoProject', timestamp: nowIso(),
    message: { role: 'user', content: '帮我实现一个登录页面' }
  });
  let s = tick();
  check('user prompt starts working task', s.status === 'working' && s.title === '帮我实现一个登录页面', s.status + ' | ' + s.title);
  check('phase starts at 理解需求 without fake progress', s.phaseLabel === '理解需求' && s.progressKnown === false, s.phaseLabel); // 标题截断不影响短标题

  append({
    type: 'assistant', sessionId, timestamp: nowIso(),
    message: {
      role: 'assistant', model: 'claude-test-1',
      content: [
        { type: 'thinking', thinking: '先读一下文件' },
        { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'F:\\DemoProject\\src\\login.vue' } }
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 40 }
    }
  });
  s = tick();
  check('tool_use shows real current action', s.status === 'working' && s.phaseLabel === '读取文件' && s.phaseDetail === 'login.vue', s.phaseLabel + ' · ' + s.phaseDetail);
  check('context tokens extracted from usage', s.contextTokens === 1000 && s.model === 'claude-test-1', 'tokens=' + s.contextTokens + ' model=' + s.model);
  check('token totals + estimated cost computed', !!(s.tokens && s.tokens.inputTotal === 100 && s.tokens.cacheReadTotal === 900 && s.tokens.outputTotal === 40 && s.cost && s.cost.estimated > 0), JSON.stringify(s.cost));

  append({
    type: 'user', sessionId, timestamp: nowIso(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'ok' }] }
  });
  s = tick();
  check('tool_result increments completed steps', s.stepsCompleted === 1 && s.phaseLabel === '整理结果', s.stepsCompleted + ' | ' + s.phaseLabel);

  append({
    type: 'assistant', sessionId, timestamp: nowIso(),
    message: {
      role: 'assistant', model: 'claude-test-1',
      content: [
        {
          type: 'tool_use', id: 'tu-2', name: 'TodoWrite',
          input: {
            todos: [
              { content: '读取页面代码', status: 'completed', activeForm: '读取页面代码' },
              { content: '编写登录表单', status: 'in_progress', activeForm: '正在编写登录表单' },
              { content: '自测并修复', status: 'pending', activeForm: '自测并修复' }
            ]
          }
        },
        { type: 'tool_use', id: 'tu-3', name: 'Edit', input: { file_path: 'F:\\DemoProject\\src\\login.vue' } }
      ],
      stop_reason: 'tool_use'
    }
  });
  s = tick();
  check('TodoWrite derives real progress 33%', s.progressKnown === true && s.progress === 33 && s.totalSteps === 3, 'progress=' + s.progress + ' known=' + s.progressKnown);
  check('in-progress activeForm wins phase detail', s.phaseLabel === '编写代码' && s.phaseDetail === '正在编写登录表单', s.phaseLabel + ' · ' + s.phaseDetail);
  check('edited file appears in outputs', (s.outputs || []).indexOf('login.vue · 已修改') >= 0, (s.outputs || []).join(','));
  check('phases mirror todo states', s.phases.length === 3 && s.phases[1].state === 'active' && s.phases[0].state === 'done', s.phases.map((p) => p.state).join(','));

  append({
    type: 'user', sessionId, timestamp: nowIso(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-2', content: 'ok' }, { type: 'tool_result', tool_use_id: 'tu-3', content: 'ok' }] }
  });
  s = tick();
  check('multiple tool results complete in one entry', s.stepsCompleted === 3 && s.progress === 33, 'steps=' + s.stepsCompleted);

  append({
    type: 'assistant', sessionId, timestamp: nowIso(),
    message: { role: 'assistant', model: 'claude-test-1', content: [{ type: 'text', text: '登录页面已经实现完成' }], stop_reason: 'end_turn' }
  });
  writeSession('idle');
  s = tick();
  check('end_turn + idle registry becomes done at 100%', s.status === 'done' && s.progress === 100 && s.progressKnown === true, s.status + ' ' + s.progress + '%');
  check('done state keeps logs and files', (s.logs || []).length >= 4 && s.outputs.length === 1, 'logs=' + (s.logs || []).length);

  // 新 prompt 重新开始
  writeSession('busy');
  append({
    type: 'user', sessionId, timestamp: nowIso(),
    message: { role: 'user', content: '再帮我加一个记住密码的选项' }
  });
  s = tick();
  check('new prompt resets turn and returns working', s.status === 'working' && s.title === '再帮我加一个记住密码的选项' && s.stepsCompleted === 0 && s.progressKnown === false, s.status + ' ' + s.title);

  // TaskCreate / TaskUpdate 清单
  append({
    type: 'assistant', sessionId, timestamp: nowIso(),
    message: { role: 'assistant', model: 'claude-test-1', content: [{ type: 'tool_use', id: 'tc-1', name: 'TaskCreate', input: { subject: '补充自动化测试', activeForm: '正在补测试' } }], stop_reason: 'tool_use' }
  });
  s = tick();
  check('TaskCreate appears as pending todo', !!(s.todos.length === 1 && s.todos[0].content === '补充自动化测试' && s.todos[0].status === 'pending'), JSON.stringify(s.todos));
  append({
    type: 'user', sessionId, timestamp: nowIso(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tc-1', content: 'Task #7 created successfully' }] }
  });
  s = tick();
  check('TaskCreate result fills task id', !!(s.todos.length === 1 && String(s.todos[0].id) === '7'), JSON.stringify(s.todos[0]));

  append({
    type: 'assistant', sessionId, timestamp: nowIso(),
    message: {
      role: 'assistant', model: 'claude-test-1',
      content: [
        { type: 'tool_use', id: 'tu-7', name: 'TaskUpdate', input: { taskId: '7', status: 'in_progress' } },
        { type: 'tool_use', id: 'sub-1', name: 'Task', input: { description: '子任务A', prompt: '写文档' } },
        { type: 'tool_use', id: 'edit-err', name: 'Edit', input: { file_path: 'F:\\DemoProject\\src\\login.vue' } }
      ],
      stop_reason: 'tool_use'
    }
  });
  s = tick();
  check('TaskUpdate moves todo to in_progress', !!(s.todos[0].status === 'in_progress' && s.progressKnown === true && s.progress === 0), JSON.stringify({ status: s.todos[0].status, p: s.progress }));
  check('subagent tool call tracked as running', !!(s.subagents.length === 1 && s.subagents[0].status === 'running' && s.subagents[0].name === '子任务A'), JSON.stringify(s.subagents));

  append({
    type: 'user', sessionId, timestamp: nowIso(),
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tu-7', content: 'ok' },
        { type: 'tool_result', tool_use_id: 'sub-1', content: 'done' },
        { type: 'tool_result', tool_use_id: 'edit-err', is_error: true, content: 'permission denied' }
      ]
    }
  });
  s = tick();
  check('tool failure recorded (errorCount + lastError + error log)', !!(s.errorCount === 1 && s.lastError && /permission denied/.test(s.lastError.message) && s.logs.some((l) => l.kind === 'error')),
    JSON.stringify(s.lastError));
  check('subagent finishes as done', !!(s.subagents.length === 1 && s.subagents[0].status === 'done'), JSON.stringify(s.subagents));

  append({
    type: 'assistant', sessionId, timestamp: nowIso(),
    message: { role: 'assistant', model: 'claude-test-1', content: [{ type: 'tool_use', id: 'tu-8', name: 'TaskUpdate', input: { taskId: '7', status: 'completed' } }], stop_reason: 'tool_use' }
  });
  append({
    type: 'user', sessionId, timestamp: nowIso(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-8', content: 'ok' }] }
  });
  s = tick();
  check('TaskUpdate completed gives 100% progress', !!(s.todos[0].status === 'completed' && s.progressKnown === true && s.progress === 100), 'progress=' + s.progress);

  // ---- 无任务时不能一直显示“进行中”：/compact 摘要、缺少 end_turn、完成回到待机 ----
  const extraDir = path.join(tmpRoot, 'extra');
  fs.mkdirSync(extraDir, { recursive: true });
  const ISO = (ms) => new Date(ms).toISOString();

  // 1) 已完成后的 /compact 摘要不是新任务
  const compactFile = path.join(extraDir, 'compact.jsonl');
  const cBase = Date.now() - 30000;
  fs.writeFileSync(compactFile, [
    { type: 'user', sessionId: 'sess-compact', timestamp: ISO(cBase), message: { role: 'user', content: '压缩前的任务' } },
    { type: 'assistant', sessionId: 'sess-compact', timestamp: ISO(cBase + 1000), message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: '完成' }], stop_reason: 'end_turn' } }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const compactMeta = { sessionId: 'sess-compact', cwd: 'F:\\Demo', status: 'idle', updatedAt: Date.now() };
  const cp = new TranscriptParser(compactFile);
  let cs = cp.getState(compactMeta, { now: Date.now() });
  check('baseline done before compaction', cs.status === 'done' && cs.title === '压缩前的任务', cs.status + ' | ' + cs.title);
  fs.appendFileSync(compactFile, [
    { type: 'system', subtype: 'compact_boundary', timestamp: ISO(Date.now()) },
    { type: 'user', sessionId: 'sess-compact', isCompactSummary: true, isVisibleInTranscriptOnly: true, timestamp: ISO(Date.now()), message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.' } },
    { type: 'last-prompt', sessionId: 'sess-compact', lastPrompt: '压缩前的任务' }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  cp.poll();
  cs = cp.getState(compactMeta, { now: Date.now() });
  check('compact summary is not treated as a new task', cs.status === 'done' && cs.title === '压缩前的任务' && !/continued|being continued/i.test(cs.title), cs.status + ' | ' + cs.title);

  // 2) 压缩后重新加载 transcript（尾部只有摘要 + last-prompt），空闲会话不能显示进行中
  const compactFreshFile = path.join(extraDir, 'compact-fresh.jsonl');
  fs.writeFileSync(compactFreshFile, [
    { type: 'system', subtype: 'compact_boundary', timestamp: ISO(Date.now()) },
    { type: 'user', sessionId: 'sess-compact', isCompactSummary: true, isVisibleInTranscriptOnly: true, timestamp: ISO(Date.now()), message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.' } },
    { type: 'last-prompt', sessionId: 'sess-compact', lastPrompt: '压缩前的任务' }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const fp = new TranscriptParser(compactFreshFile);
  const fsState = fp.getState({ sessionId: 'sess-compact', cwd: 'F:\\Demo', status: 'idle', updatedAt: Date.now() - 10 * 60 * 1000 }, { now: Date.now() });
  check('fresh compacted transcript with idle registry shows idle', fsState.status === 'idle' && fsState.taskId === null && fsState.phaseLabel === '等待任务', fsState.status + ' | ' + fsState.phaseLabel);

  // 3) 未收到 end_turn：登记会话空闲且长时间无新记录 -> 待机；仍在 busy -> 保持进行中
  const unendedFile = path.join(extraDir, 'unended.jsonl');
  const uBase = Date.now() - 60000;
  fs.writeFileSync(unendedFile, [
    { type: 'user', sessionId: 'sess-unended', timestamp: ISO(uBase), message: { role: 'user', content: '被中断的任务' } },
    { type: 'assistant', sessionId: 'sess-unended', timestamp: ISO(uBase + 1000), message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: '还在处理' }] } }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const up = new TranscriptParser(unendedFile);
  const uIdle = up.getState({ sessionId: 'sess-unended', cwd: 'F:\\Demo', status: 'idle', updatedAt: Date.now() }, { now: Date.now() });
  check('idle registry + missing end_turn settles to idle (not stuck working)', uIdle.status === 'idle' && uIdle.taskId === null, uIdle.status + ' | ' + uIdle.phaseLabel);
  const uBusy = up.getState({ sessionId: 'sess-unended', cwd: 'F:\\Demo', status: 'busy', updatedAt: Date.now() }, { now: Date.now() });
  check('busy registry keeps unended turn working', uBusy.status === 'working' && uBusy.title === '被中断的任务', uBusy.status + ' | ' + uBusy.title);

  // 4) 已完成展示保留一段时间后回到待机（只切一次，不来回抖动）
  const doneFile = path.join(extraDir, 'done.jsonl');
  const dBase = Date.now() - 30000;
  fs.writeFileSync(doneFile, [
    { type: 'user', sessionId: 'sess-done', timestamp: ISO(dBase), message: { role: 'user', content: '已完成的任务' } },
    { type: 'assistant', sessionId: 'sess-done', timestamp: ISO(dBase + 1000), message: { role: 'assistant', model: 'm', content: [{ type: 'text', text: '好了' }], stop_reason: 'end_turn' } }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const dp = new TranscriptParser(doneFile);
  const doneMeta = { sessionId: 'sess-done', cwd: 'F:\\Demo', status: 'idle', updatedAt: Date.now() };
  const dNow = Date.now();
  const dRecent = dp.getState(doneMeta, { now: dNow });
  const dLater = dp.getState(doneMeta, { now: dNow + DONE_GRACE_MS + 1000 });
  check('recently completed task shows done', dRecent.status === 'done' && dRecent.progress === 100, dRecent.status + ' ' + dRecent.progress);
  check('completed task returns to idle after grace (no lingering task)', dLater.status === 'idle' && dLater.taskId === null && dLater.logs.length === 0, dLater.status + ' | ' + dLater.phaseLabel);

  // 5) 启发式只产出 approvalHint 弱提示：不改写 status、不进入审批；长耗时工具阈值延长
  const hintDir = path.join(extraDir, 'hint');
  fs.mkdirSync(hintDir, { recursive: true });
  const hBase = Date.now() - 200000;
  const hintBashFile = path.join(hintDir, 'hint-bash.jsonl');
  fs.writeFileSync(hintBashFile, [
    { type: 'user', sessionId: 'sess-hint', timestamp: ISO(hBase), message: { role: 'user', content: '轮询 CI 状态' } },
    { type: 'assistant', sessionId: 'sess-hint', timestamp: ISO(hBase + 1000), message: { role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'hb-1', name: 'Bash', input: { command: 'npm test', description: '运行测试' } }], stop_reason: 'tool_use' } }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const hMeta = { sessionId: 'sess-hint', cwd: 'F:\\Demo', status: 'busy', updatedAt: hBase + 1000 };
  const hbp = new TranscriptParser(hintBashFile);
  const hSoon = hbp.getState(hMeta, { now: hBase + 1000 + 30000, approvalHeuristicMs: 25000 });
  check('pending Bash at 30s stays working (long tool threshold)', hSoon.status === 'working' && !hSoon.approval && !hSoon.approvalHint, hSoon.status + ' | ' + JSON.stringify(hSoon.approvalHint));
  const hLater = hbp.getState(hMeta, { now: hBase + 1000 + 130000, approvalHeuristicMs: 25000 });
  check('long silent Bash emits advisory approvalHint without awaiting status', hLater.status === 'working' && hLater.approval === null && hLater.approvalHint && hLater.approvalHint.confidence === 'low' && hLater.approvalHint.advisory === true && hLater.capabilities.approvals === 'hint',
    hLater.status + ' | ' + JSON.stringify(hLater.approvalHint));
  check('stalled fires after PENDING_STALL_MS with no activity', (() => {
    const st = hbp.getState(hMeta, { now: hBase + 1000 + PENDING_STALL_MS + 1000, approvalHeuristicMs: 25000 });
    return st.status === 'working' && st.stalled === true && !st.approvalHint;
  })(), JSON.stringify({ status: hbp.getState(hMeta, { now: hBase + 1000 + PENDING_STALL_MS + 1000 }).status, stalled: hbp.getState(hMeta, { now: hBase + 1000 + PENDING_STALL_MS + 1000 }).stalled }));
  const hAbandon = hbp.getState(hMeta, { now: hBase + 1000 + ABANDON_SETTLE_MS + 1000, approvalHeuristicMs: 25000 });
  check('abandoned pending session settles to idle after ABANDON_SETTLE_MS', hAbandon.status === 'idle' && hAbandon.taskId === null, hAbandon.status + ' | ' + hAbandon.taskId);
  fs.appendFileSync(hintBashFile, JSON.stringify({ type: 'user', sessionId: 'sess-hint', timestamp: ISO(Date.now()), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'hb-1', content: 'ok' }] } }) + '\n');
  hbp.poll();
  const hRecovered = hbp.getState({ sessionId: 'sess-hint', cwd: 'F:\\Demo', status: 'busy', updatedAt: Date.now() }, { now: Date.now() + 1000, approvalHeuristicMs: 25000 });
  check('pending session recovers on late tool_result (steps counted)', hRecovered.stepsCompleted === 1 && !hRecovered.stalled && hRecovered.status === 'working', hRecovered.status + ' steps=' + hRecovered.stepsCompleted);

  const hintReadFile = path.join(hintDir, 'hint-read.jsonl');
  fs.writeFileSync(hintReadFile, [
    { type: 'user', sessionId: 'sess-read', timestamp: ISO(hBase), message: { role: 'user', content: '读取文件' } },
    { type: 'assistant', sessionId: 'sess-read', timestamp: ISO(hBase + 1000), message: { role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'hr-1', name: 'Read', input: { file_path: 'a.js' } }], stop_reason: 'tool_use' } }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const hrp = new TranscriptParser(hintReadFile);
  const rMeta = { sessionId: 'sess-read', cwd: 'F:\\Demo', status: 'busy', updatedAt: hBase + 1000 };
  const rHint = hrp.getState(rMeta, { now: hBase + 1000 + 30000, approvalHeuristicMs: 25000 });
  check('ordinary silent tool emits hint but stays working', rHint.status === 'working' && rHint.approval === null && rHint.approvalHint && rHint.approvalHint.tool === 'Read', rHint.status + ' | ' + JSON.stringify(rHint.approvalHint));
  const rSuppressed = hrp.getState(rMeta, { now: hBase + 1000 + 30000, approvalHeuristicMs: 25000, suppressHeuristic: true });
  check('hook-enabled session suppresses heuristic hint', !rSuppressed.approvalHint && rSuppressed.status === 'working', JSON.stringify(rSuppressed.approvalHint));

  // 6) 多会话：旧会话静默长耗时 + 新会话活跃 → 粘性让位，旧会话不抢活跃位
  const multiDir = path.join(tmpRoot, '.claude-multi');
  const msDir = path.join(multiDir, 'sessions');
  const mProj = path.join(multiDir, 'projects', 'F--Multi');
  fs.mkdirSync(msDir, { recursive: true });
  fs.mkdirSync(mProj, { recursive: true });
  const mBase = Date.now() - 300000;
  const oldSid = 'sess-old';
  const newSid = 'sess-new';
  const writeMultiSessions = (oldUpdatedAt, newUpdatedAt) => {
    fs.writeFileSync(path.join(msDir, 'old.json'), JSON.stringify({ pid: process.pid, sessionId: oldSid, cwd: 'F:\\Multi', name: 'multi-old', status: 'busy', updatedAt: oldUpdatedAt }));
    fs.writeFileSync(path.join(msDir, 'new.json'), JSON.stringify({ pid: process.pid, sessionId: newSid, cwd: 'F:\\Multi', name: 'multi-new', status: 'busy', updatedAt: newUpdatedAt }));
  };
  writeMultiSessions(mBase, mBase + 5000);
  fs.writeFileSync(path.join(mProj, oldSid + '.jsonl'), [
    { type: 'user', sessionId: oldSid, timestamp: ISO(mBase), message: { role: 'user', content: '旧会话轮询任务' } },
    { type: 'assistant', sessionId: oldSid, timestamp: ISO(mBase + 1000), message: { role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'old-bash-1', name: 'Bash', input: { command: 'sleep 600' } }], stop_reason: 'tool_use' } }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(mProj, newSid + '.jsonl'), [
    { type: 'user', sessionId: newSid, timestamp: ISO(mBase + 5000), message: { role: 'user', content: '新会话任务' } },
    { type: 'assistant', sessionId: newSid, timestamp: ISO(mBase + 6000), message: { role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'new-read-1', name: 'Read', input: { file_path: 'b.js' } }], stop_reason: 'tool_use' } }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  let fakeNow = mBase + 10000;
  const mw = new ClaudeWatcher({ claudeDir: multiDir, pollMs: 999999, now: () => fakeNow, approvalHeuristicMs: 25000 });
  mw.stickySessionId = oldSid;
  mw.tick();
  check('sticky keeps recently updated old session first', mw.currentState.sessionId === oldSid, mw.currentState.sessionId);
  fakeNow = mBase + 200000;
  writeMultiSessions(mBase, fakeNow);
  fs.appendFileSync(path.join(mProj, newSid + '.jsonl'), JSON.stringify({
    type: 'assistant', sessionId: newSid, timestamp: ISO(fakeNow - 1000),
    message: { role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'new-read-2', name: 'Read', input: { file_path: 'c.js' } }], stop_reason: 'tool_use' }
  }) + '\n');
  mw.tick();
  const oldState = mw.getSessionState(oldSid);
  check('silent Bash old session stays working with advisory hint (never awaiting)', !!(oldState && oldState.status === 'working' && !oldState.approval && oldState.approvalHint && oldState.approvalHint.advisory === true),
    oldState ? (oldState.status + ' | ' + JSON.stringify(oldState.approvalHint)) : 'none');
  check('sticky yields to fresher active session', mw.currentState.sessionId === newSid && mw.stickySessionId === newSid, mw.currentState.sessionId + ' sticky=' + mw.stickySessionId);
  mw.stop();

  watcher.stop();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log('\n--- RESULT ---');
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
