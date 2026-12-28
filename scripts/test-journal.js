/*
 * 工作手账（Work Journal）单元 + 集成测试
 * 运行：node scripts/test-journal.js
 * 全部使用合成夹具（scripts/fixtures/journal/make-fixtures.js），不读取真实用户数据。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { writeFixtures } = require('./fixtures/journal/make-fixtures');
const M = require('../electron/journal/journal-metrics');
const P = require('../electron/journal/journal-parsers');
const E = require('../electron/journal/journal-export');
const { JournalService, fmtDate } = require('../electron/journal/journal-service');
const http = require('http');
const { AiService } = require('../electron/ai/ai-service');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); }
}
function near(a, b, eps) { return Math.abs(Number(a) - Number(b)) <= (eps || 1e-9); }
function noInternalKeys(obj) {
  if (Array.isArray(obj)) return obj.every(noInternalKeys);
  if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) {
      if (k[0] === '_') return false;
      if (!noInternalKeys(obj[k])) return false;
    }
  }
  return true;
}

/* ========================================================================== */
/* 一、纯函数单元测试                                                          */
/* ========================================================================== */

async function unitTests() {
  /* ---- 提问过滤 ---- */
  check('filter: normal text is real prompt', P.isRealClaudePrompt('帮我看下这个报错', {}) === true);
  check('filter: <command-name> injected is not prompt', P.isRealClaudePrompt('<command-name>/clear</command-name>', {}) === false);
  check('filter: Caveat prefix is not prompt', P.isRealClaudePrompt('Caveat: local command output', {}) === false);
  check('filter: compact continuation is not prompt', P.isRealClaudePrompt('This session is being continued from a previous conversation that ran out', {}) === false);
  check('filter: isMeta is not prompt', P.isRealClaudePrompt('meta', { isMeta: true }) === false);
  check('filter: isSidechain is not prompt', P.isRealClaudePrompt('sub', { isSidechain: true }) === false);
  check('filter: promptSource=system is not prompt', P.isRealClaudePrompt('system', { promptSource: 'system' }) === false);
  check('filter: task_notification is not prompt', P.isRealClaudePrompt('n', { turnOrigin: 'task_notification' }) === false);
  const intr = P.parseClaudeJson({ type: 'user', timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: '[Request interrupted by user for tool use]' } });
  check('parse: interrupt marker becomes interrupt event', intr.length === 1 && intr[0].kind === 'interrupt');
  const filtered = P.parseClaudeJson({ type: 'user', timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: '<command-name>x</command-name>' } });
  check('parse: injected user text becomes filtered event', filtered.length === 1 && filtered[0].kind === 'filtered');
  const apiLine = Buffer.from(JSON.stringify({ type: 'api-request', payload: { type: 'user', message: { content: 'nested' } } }));
  check('prefilter: api-request lines are skipped before JSON.parse', P.lineInteresting(apiLine, 'claude') === false);
  const asstLine = Buffer.from(JSON.stringify({ type: 'assistant', message: {} }));
  check('prefilter: assistant lines are interesting', P.lineInteresting(asstLine, 'claude') === true);

  /* ---- Token 去重 + 时间线推进 ---- */
  {
    const rec = M.createSessionRecord({ key: 'claude:dedupe', agent: 'claude', sessionId: 'dedupe' });
    const U = (input, output) => ({ input, output, cacheRead: 0, cacheWrite: 0 });
    M.applyEvent(rec, { kind: 'prompt', ts: 1000, text: 'hello', source: 'sdk' });
    M.applyEvent(rec, { kind: 'usage', ts: 2000, key: 'r1', model: 'm', usage: U(10, 5) });
    M.applyEvent(rec, { kind: 'usage', ts: 3000, key: 'r1', model: 'm', usage: U(10, 5) }); // 重复 block
    M.applyEvent(rec, { kind: 'usage', ts: 4000, key: 'r2', model: 'm', usage: U(20, 10) });
    M.applyEvent(rec, { kind: 'stop', ts: 4000, reason: 'end_turn' });
    M.finalizeRecord(rec);
    const t = rec.turns[0];
    check('dedupe: duplicate requestRef counted once', t.tokens.requests === 2 && t.tokens.input === 30 && t.tokens.output === 15 && t.tokens.total === 45, t.tokens);
    check('dedupe: duplicate block extends model interval instead of double counting', t.apiMs === 3000 && t.wallMs === 3000 && t.waitMs === 0, { apiMs: t.apiMs, wallMs: t.wallMs, waitMs: t.waitMs });
    check('turn: end_turn closes with done', t.endReason === 'done' && t._open === false && rec.flags.open === false);
    check('model breakdown accumulates by model', t.models.m && t.models.m.input === 30 && t.models.m.requests === 2);
  }
  {
    const rec = M.createSessionRecord({ key: 'claude:msgid', agent: 'claude' });
    M.applyEvent(rec, { kind: 'prompt', ts: 0, text: 'x' });
    const ev = { kind: 'usage', ts: 100, key: 'msg_1', model: 'm', usage: { input: 1, output: 2 } };
    M.applyEvent(rec, ev); M.applyEvent(rec, ev);
    check('dedupe: message.id without requestRef deduped', rec.turns[0].tokens.requests === 1 && rec.turns[0].tokens.total === 3);
  }

  /* ---- 并行工具取并集 ---- */
  {
    const rec = M.createSessionRecord({ key: 'claude:parallel', agent: 'claude' });
    M.applyEvent(rec, { kind: 'prompt', ts: 0, text: 'parallel' });
    M.applyEvent(rec, { kind: 'usage', ts: 1000, key: 'a', model: 'm', usage: { input: 1, output: 1 } });
    M.applyEvent(rec, { kind: 'tool_use', ts: 1000, id: 't1', name: 'Bash', input: { command: 'slow-1' } });
    M.applyEvent(rec, { kind: 'tool_use', ts: 1500, id: 't2', name: 'Bash', input: { command: 'slow-2' } });
    M.applyEvent(rec, { kind: 'tool_result', ts: 2500, id: 't2', isError: false });
    M.applyEvent(rec, { kind: 'tool_result', ts: 3500, id: 't1', isError: false });
    M.applyEvent(rec, { kind: 'usage', ts: 4500, key: 'b', model: 'm', usage: { input: 1, output: 1 } });
    M.applyEvent(rec, { kind: 'stop', ts: 4500, reason: 'end_turn' });
    const t = rec.turns[0];
    check('time: parallel tool intervals unioned (no double count)', t.toolMs === 2500, t.toolMs);
    check('time: api + tool intervals disjoint union', t.apiMs === 2000 && t.activeMs === 4500 && t.wallMs === 4500 && t.waitMs === 0, { apiMs: t.apiMs, toolMs: t.toolMs, activeMs: t.activeMs, wallMs: t.wallMs });
  }

  /* ---- 悬空工具按 15 分钟截断；waitMs 表示轮次内空档 ---- */
  {
    const rec = M.createSessionRecord({ key: 'claude:pending', agent: 'claude' });
    M.applyEvent(rec, { kind: 'prompt', ts: 0, text: 'first' });
    M.applyEvent(rec, { kind: 'usage', ts: 1000, key: 'a', model: 'm', usage: { input: 1, output: 1 } });
    M.applyEvent(rec, { kind: 'tool_use', ts: 1000, id: 'p1', name: 'Bash', input: { command: 'stuck' } });
    M.applyEvent(rec, { kind: 'prompt', ts: 20 * 60 * 1000, text: 'second' });
    const t1 = rec.turns[0];
    check('time: pending tool clamped to 15 minutes', t1.toolMs === 15 * 60 * 1000, t1.toolMs);
    check('time: active + wait === wall for closed turn', t1.activeMs + t1.waitMs === t1.wallMs && t1.wallMs === 20 * 60 * 1000, { activeMs: t1.activeMs, waitMs: t1.waitMs, wallMs: t1.wallMs });
    check('turn: next prompt closes previous as next_prompt and opens new turn', t1.endReason === 'next_prompt' && rec.turns.length === 2 && rec.turns[1]._open === true, { r: t1.endReason, n: rec.turns.length });
    check('pending tool step marked unknown when closed by next_prompt', t1.steps[0].status === 'unknown' && t1._toolIv === undefined);
  }

  /* ---- 增量续算：开放轮次跨多次 applyEvent 仍然闭合 ---- */
  {
    const rec = M.createSessionRecord({ key: 'claude:resume', agent: 'claude' });
    M.applyEvent(rec, { kind: 'prompt', ts: 0, text: 'open turn' });
    M.applyEvent(rec, { kind: 'usage', ts: 5000, key: 'a', model: 'm', usage: { input: 10, output: 5 } });
    M.applyEvent(rec, { kind: 'tool_use', ts: 5000, id: 'w1', name: 'Write', input: { file_path: 'a.txt', content: '1\n2' } });
    M.applyEvent(rec, { kind: 'stop', ts: 5000, reason: 'tool_use' });
    M.finalizeRecord(rec);
    const provisional = rec.turns[0];
    check('open turn: provisional state kept open with eof-like reason', provisional._open === true && provisional.endReason === 'open' && rec.flags.open === true);
    // 模拟落盘后再加载并追加
    const reloaded = M.deserializeRecord(JSON.parse(JSON.stringify(M.serializeRecord(rec))));
    M.applyEvent(reloaded, { kind: 'tool_result', ts: 8000, id: 'w1', isError: false });
    M.applyEvent(reloaded, { kind: 'usage', ts: 12000, key: 'b', model: 'm', usage: { input: 20, output: 10 } });
    M.applyEvent(reloaded, { kind: 'stop', ts: 12000, reason: 'end_turn' });
    M.finalizeRecord(reloaded);
    const t = reloaded.turns[0];
    check('open turn resumed incrementally and closed correctly', t._open === false && t.endReason === 'done' && t.apiMs === 9000 && t.toolMs === 3000 && t.activeMs === 12000 && t.waitMs === 0, { apiMs: t.apiMs, toolMs: t.toolMs, activeMs: t.activeMs, waitMs: t.waitMs });
    check('open turn: tokens continue accumulating without loss', t.tokens.requests === 2 && t.tokens.input === 30 && t.tokens.output === 15 && t.tokens.total === 45, t.tokens);
    check('open turn: pending step finished after resume', t.steps[0].status === 'done' && t.steps[0].ms === 3000);
  }

  /* ---- 等待时间：无结束标记时用户离开后中断 ---- */
  {
    const rec = M.createSessionRecord({ key: 'claude:wait', agent: 'claude' });
    M.applyEvent(rec, { kind: 'prompt', ts: 0, text: 'wait case' });
    M.applyEvent(rec, { kind: 'usage', ts: 10000, key: 'a', model: 'm', usage: { input: 1, output: 1 } });
    M.applyEvent(rec, { kind: 'text', ts: 10000, text: '先这样，等你确认' });
    M.applyEvent(rec, { kind: 'interrupt', ts: 70000 });
    const t = rec.turns[0];
    check('wait: interruption closes as aborted; gap before interrupt counts as wait', t.endReason === 'aborted' && t.activeMs === 10000 && t.wallMs === 70000 && t.waitMs === 60000, { end: t.endReason, active: t.activeMs, wall: t.wallMs, wait: t.waitMs });
  }

  /* ---- 文件改动、提效估算、待办合并 ---- */
  {
    const rec = M.createSessionRecord({ key: 'claude:actions', agent: 'claude' });
    M.applyEvent(rec, { kind: 'prompt', ts: 0, text: 'edit files' });
    M.applyEvent(rec, { kind: 'tool_use', ts: 100, id: 'e1', name: 'Edit', input: { file_path: '/p/a.js', old_string: 'a\nb', new_string: 'a\nb\nc\nd' } });
    M.applyEvent(rec, { kind: 'tool_result', ts: 200, id: 'e1', isError: false });
    M.applyEvent(rec, { kind: 'tool_use', ts: 300, id: 'e2', name: 'Edit', input: { file_path: '/p/a.js', old_string: 'x', new_string: 'y\nz' } });
    M.applyEvent(rec, { kind: 'tool_result', ts: 400, id: 'e2', isError: false });
    M.applyEvent(rec, { kind: 'tool_use', ts: 500, id: 'w1', name: 'Write', input: { file_path: '/p/b.js', content: '1\n2\n3' } });
    M.applyEvent(rec, { kind: 'tool_result', ts: 600, id: 'w1', isError: false });
    M.applyEvent(rec, { kind: 'tool_use', ts: 700, id: 'p1', name: 'apply_patch', input: { patch: '*** Begin Patch\n*** Update File: src/c.js\n@@\n-old\n+new1\n+new2\n*** Add File: src/d.js\n+hello\n*** End Patch' } });
    M.applyEvent(rec, { kind: 'tool_result', ts: 800, id: 'p1', isError: false });
    M.applyEvent(rec, { kind: 'tool_use', ts: 900, id: 'td1', name: 'TodoWrite', input: { todos: [{ content: '写单测', status: 'in_progress' }, { content: '改文档', status: 'pending' }] } });
    M.applyEvent(rec, { kind: 'tool_result', ts: 950, id: 'td1', isError: false });
    M.applyEvent(rec, { kind: 'tool_use', ts: 960, id: 'td2', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } });
    M.applyEvent(rec, { kind: 'tool_result', ts: 970, id: 'td2', isError: false });
    const t = rec.turns[0];
    const f = t.actions.filesChanged;
    check('files: same path merged into one entry', f.filter((x) => x.path === '/p/a.js').length === 1, f);
    const a = f.filter((x) => x.path === '/p/a.js')[0];
    check('files: edit add/del lines accumulated (4+2 add, 2+1 del)', a.add === 6 && a.del === 3 && a.ops.join(',') === 'edit', a);
    const b = f.filter((x) => x.path === '/p/b.js')[0];
    check('files: Write counts content lines as adds', b && b.add === 3 && b.del === 0 && b.ops[0] === 'write', b);
    const c = f.filter((x) => x.path === 'src/c.js')[0];
    const d = f.filter((x) => x.path === 'src/d.js')[0];
    check('files: apply_patch splits multiple files and counts +/- lines', c && c.add === 2 && c.del === 1 && d && d.add === 1, { c, d });
    check('todos: TodoWrite snapshot merged with TaskUpdate completion', t.actions.todos.length === 2 && t.actions.todos[0].status === 'completed' && t.actions.todos[1].status === 'pending', t.actions.todos);
    check('steps: all tool calls recorded with kind/label', t.steps.length === 6 && t.steps[0].kind === 'edit' && t.steps[2].kind === 'write' && t.steps[3].kind === 'edit' && t.steps[4].kind === 'todo' && t.steps[5].kind === 'todo', t.steps.map((s) => s.kind));
  }

  /* ---- 费用估算口径 ---- */
  {
    const pricing = { currency: 'CNY', models: { m: { input: 20, output: 100, cacheRead: 2, cacheWrite: 25 } } };
    const models = { m: { input: 1000000, output: 1000000, cacheRead: 1000000, cacheWrite: 1000000, requests: 5 } };
    const c = M.costOfModels(models, pricing);
    check('cost: four token categories priced with cache rates', c.estimated === 147 && c.coverage === 1 && c.unpricedModels.length === 0, c);
    const c2 = M.costOfModels({ m: models.m, other: { input: 1000000, output: 0, cacheRead: 0, cacheWrite: 0 } }, pricing);
    check('cost: unpriced model flagged, coverage reflects priced share', c2.unpricedModels.join(',') === 'other' && near(c2.coverage, 4 / 5, 1e-6) && c2.estimated === 147, c2);
    const c3 = M.costOfModels(models, { currency: 'CNY', models: {} });
    check('cost: no pricing configured → estimated null (never fabricate)', c3.estimated === null && c3.configured === false && c3.unpricedModels.length === 1, c3);
    const c4 = M.costOfModels({ '<synthetic>': { input: 100, output: 10 } }, pricing);
    check('cost: synthetic model excluded from unpriced list', c4.unpricedModels.length === 0 && c4.estimated === null);
  }

  /* ---- 区间并集 ---- */
  check('unionLength: overlapping + nested + touching', M.unionLength([[0, 10], [5, 15], [20, 30], [12, 22]]) === 30);
  check('unionLength: clamps to [min,max]', M.unionLength([[0, 100]], 20, 50) === 30);

  /* ---- Codex 累计 Token 差分与回退 ---- */
  {
    const rec = M.createSessionRecord({ key: 'codex:c1', agent: 'codex' });
    const pctx = { codexState: { inputRaw: 0, cached: 0, output: 0 } };
    const feed = (j) => { for (const ev of P.parseCodexJson(j, pctx)) M.applyEvent(rec, ev); };
    feed({ timestamp: '2026-01-01T00:00:00Z', type: 'session_meta', payload: { id: 'c1', cwd: 'F:/proj', model: 'gpt-5-codex' } });
    feed({ timestamp: '2026-01-01T00:00:01Z', type: 'event_msg', payload: { type: 'user_message', message: 'codex question' } });
    feed({ timestamp: '2026-01-01T00:00:05Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10 } } } });
    feed({ timestamp: '2026-01-01T00:00:10Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 300, cached_input_tokens: 100, output_tokens: 50 } } } });
    feed({ timestamp: '2026-01-01T00:00:15Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 50, cached_input_tokens: 10, output_tokens: 5 } } } }); // 回退
    feed({ timestamp: '2026-01-01T00:00:20Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 150, cached_input_tokens: 30, output_tokens: 15 } } } });
    feed({ timestamp: '2026-01-01T00:00:25Z', type: 'event_msg', payload: { type: 'task_complete' } });
    const t = rec.turns[0];
    const first = { fresh: 80, cacheRead: 20, output: 10 };
    const second = { fresh: 120, cacheRead: 80, output: 40 }; // 300-100 raw − (100-20) cached
    const afterReset = { fresh: 80, cacheRead: 20, output: 10 }; // 150-30 raw − (30-10) cached
    check('codex: deltas = first + second + afterReset (no negative delta on reset)',
      t.tokens.input === first.fresh + second.fresh + afterReset.fresh &&
      t.tokens.cacheRead === first.cacheRead + second.cacheRead + afterReset.cacheRead &&
      t.tokens.output === first.output + second.output + afterReset.output &&
      t.tokens.requests === 3,
      t.tokens);
    check('codex: input excludes cached portion (fresh = raw − cached)', t.tokens.input === 280 && t.tokens.cacheRead === 120, t.tokens);
    check('codex: tool + turn close work', t.steps.length === 0 || t.endReason === 'done');
  }

  /* ---- 脱敏 ---- */
  {
    const raw = 'key sk-abcdefghijklmnop123456 gh ghp_abcdefghijklmnopqrstuvwxyz0123 Bearer abcdefghijklmnop email alice.bob@example.com home C:\\Users\\bob\\proj and /home/bob/x';
    const out = E.redactText(raw);
    check('redact: sk- secret masked', out.indexOf('sk-abcdef') < 0 && out.indexOf('[已脱敏]') >= 0, out);
    check('redact: github token masked', out.indexOf('ghp_abc') < 0);
    check('redact: bearer masked', out.indexOf('Bearer abcdef') < 0 && out.indexOf('Bearer [已脱敏]') >= 0, out);
    check('redact: email keeps domain only', out.indexOf('alice.bob@') < 0 && out.indexOf('***@example.com') >= 0, out);
    check('redact: user home paths masked', out.indexOf('bob') < 0 && out.indexOf('\\proj') >= 0 && out.indexOf('~/x') >= 0, out);
    check('redact: disabled keeps content', E.maybeRedact(raw, false) === raw);
  }

  /* ---- 导出脱敏 ---- */
  {
    const fake = {
      range: { preset: 'custom', fromDate: '2026-01-01', toDate: '2026-01-01' },
      kpis: { sessions: 1, prompts: 1, doneTurns: 1, activeMs: 60000, apiMs: 40000, toolMs: 20000, wallMs: 60000, waitMs: 0, filesChanged: 0, commands: 0, todosDone: 0, failedSteps: 0, tokens: { total: 100, input: 60, output: 20, cacheRead: 20, cacheWrite: 0, cacheHitRate: 0.25 }, cost: { estimated: null, configured: false, coverage: 0, unpricedModels: [], currency: 'CNY' } },
      daily: [], deliverables: { files: [], commands: [], todos: [], subagents: [] }, byModel: [], tools: [],
      prompts: [{ promptAt: Date.now(), project: 'p', agent: 'claude', agentLabel: 'Claude', prompt: '我的密钥是 sk-abcdefghijklmnopqrstuvwx 请帮我看看', reply: '联系 alice@example.com 或看 C:\\Users\\bob\\proj 下的文件', activeMs: 60000, steps: 1, tokens: { total: 100 }, endReason: 'done', errors: 0 }]
    };
    const mdRed = E.exportMarkdown(fake, { redact: true });
    check('export md (redact): secrets / emails / home paths masked', mdRed.indexOf('sk-abcdef') < 0 && mdRed.indexOf('[已脱敏]') >= 0 && mdRed.indexOf('alice@example.com') < 0 && mdRed.indexOf('***@example.com') >= 0 && mdRed.indexOf('bob') < 0 && mdRed.indexOf('~') >= 0, mdRed.slice(0, 120));
    const mdRaw = E.exportMarkdown(fake, { redact: false });
    check('export md (redact=false): keeps original text', mdRaw.indexOf('sk-abcdefghijklmnopqrstuvwx') >= 0 && mdRaw.indexOf('alice@example.com') >= 0);
    const jsRed = E.exportJson(fake, { redact: true });
    let jsParsed = null; try { jsParsed = JSON.parse(jsRed); } catch (e) { jsParsed = null; }
    check('export json (redact): still valid JSON and masked', !!jsParsed && jsRed.indexOf('sk-abcdef') < 0 && jsRed.indexOf('***@example.com') >= 0);
  }

  /* ---- 不记录提问正文 ---- */
  {
    const rec = M.createSessionRecord({ key: 'claude:redacted', agent: 'claude' });
    const ctx = { recordPromptText: false };
    const longPrompt = '这是一段很长的提问正文，包含敏感信息 sk-abcdefghijklmnopqrstuvwxyz，不应该完整落盘，只保留前四十个字左右的摘要内容用于列表展示。';
    const longReply = '这是一段很长的回复正文，同样不应该完整落盘，只保留前四十个字左右的摘要内容用于会话详情里的结果预览。';
    M.applyEvent(rec, { kind: 'prompt', ts: 0, text: longPrompt }, ctx);
    M.applyEvent(rec, { kind: 'text', ts: 100, text: longReply }, ctx);
    const t = rec.turns[0];
    const json = JSON.stringify(M.serializeRecord(rec));
    check('privacy: prompt text redacted to summary when recordPromptText=false', t.promptRedacted === true && t.prompt.length <= 40 && json.indexOf('摘要内容用于列表展示') < 0 && json.indexOf('sk-abcdefghijklmnopqrstuvwxyz') < 0, { len: t.prompt.length });
    check('privacy: reply redacted while replyChars keeps original length', t.replyRedacted === true && t.reply.length <= 40 && t.replyChars === longReply.length && json.indexOf('摘要内容用于会话详情里的结果预览') < 0, { len: t.reply.length, chars: t.replyChars });
    check('privacy: title still generated from first prompt summary', rec.title && rec.title.length <= 40);
  }

  /* ---- 设置校验（journal 段） ---- */
  {
    const { sanitize, DEFAULTS } = require('../electron/settings-store');
    const def = sanitize({});
    check('settings: journal defaults present', def.journal && def.journal.enabled === true && def.journal.recordPromptText === true && def.journal.retentionDays === 365 && def.journal.sources.claude === true, def.journal);
    const bad = sanitize({ journal: { enabled: 'nope', retentionDays: 999999, excludedProjects: [' 测试 ', '测试', '', 123, 'D:\\tmp'], ignoredSessions: 'not-array', sources: { codex: false } } });
    check('settings: journal values clamped & lists normalized', bad.journal.enabled === true && bad.journal.retentionDays === 3650 && bad.journal.excludedProjects.join('|') === '测试|123|D:\\tmp' && Array.isArray(bad.journal.ignoredSessions) && bad.journal.ignoredSessions.length === 0 && bad.journal.sources.codex === false && bad.journal.sources.claude === true, bad.journal);
    check('settings: master DEFAULTS exposes journal section', !!DEFAULTS.journal && Array.isArray(DEFAULTS.journal.excludedProjects));
  }

  /* ---- stripInternal ---- */
  {
    const rec = M.createSessionRecord({ key: 'claude:strip', agent: 'claude' });
    M.applyEvent(rec, { kind: 'prompt', ts: 0, text: 'hi' });
    M.applyEvent(rec, { kind: 'tool_use', ts: 10, id: 'a', name: 'Read', input: { file_path: '/x' } });
    M.finalizeRecord(rec);
    const stripped = M.stripInternal(rec);
    check('stripInternal: no _ keys leak into DTO', noInternalKeys(stripped) && JSON.stringify(stripped).indexOf('"_') < 0);
  }
}

/* ========================================================================== */
/* 二、集成测试（夹具 → 索引器 → 服务查询 → 导出）                              */
/* ========================================================================== */

async function integrationTests() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-journal-test-'));
  const fx = writeFixtures(tmp, { now: Date.now() });
  const userData = path.join(tmp, 'userdata');
  fs.mkdirSync(userData, { recursive: true });
  const pricingPath = path.join(userData, 'model-pricing.json');
  // 只配置 claude-sonnet-5；claude-opus-5（昨天）与 gpt-5-codex（Codex）保持未计价
  fs.writeFileSync(pricingPath, JSON.stringify({ currency: 'CNY', models: { 'claude-sonnet-5': { input: 20, output: 100, cacheRead: 2, cacheWrite: 25 } } }), 'utf8');

  const settings = { journal: { enabled: true, retentionDays: 365, recordPromptText: true, petNotes: true, dailyNote: true, excludedProjects: [], ignoredSessions: [] } };
  const getSettings = () => settings;
  const svc = new JournalService({ userDataDir: userData, claudeDir: fx.claudeDir, codexDir: fx.codexDir, getSettings, budgetMs: 100000, initialDelayMs: 0, scanIntervalMs: 0 });
  svc.init();
  await svc.refresh();

  const o0 = svc.getOverview({ range: 'today' });
  check('index: first scan indexes 2 sessions today (Claude + Codex), yesterday excluded', o0.kpis.sessions === 2 && o0.kpis.prompts === 4, { s: o0.kpis.sessions, p: o0.kpis.prompts });
  check('index: open turn (no end marker) is not counted as done', o0.kpis.doneTurns === 2 && o0.kpis.openTurns === 1, { done: o0.kpis.doneTurns, open: o0.kpis.openTurns });
  check('index: open turn provisional tokens exclude un-appended response', o0.kpis.tokens.total === 13600 && o0.kpis.tokens.requests === 10, o0.kpis.tokens);
  check('index: open turn provisional active time', o0.kpis.activeMs === 122000 || o0.kpis.activeMs === 118000, o0.kpis.activeMs);
  const openPrompt = o0.prompts.filter((p) => p.prompt === '再写一份迁移说明')[0];
  check('index: open turn listed with endReason=open', !!openPrompt && openPrompt.endReason === 'open', openPrompt && openPrompt.endReason);

  // 追加 Turn 3 的 tool_result + 最终回复 → 增量索引
  fx.sessionA.append();
  await svc.refresh();
  const o = svc.getOverview({ range: 'today' });
  const k = o.kpis;

  check('incremental: appended lines complete the open turn → done', k.doneTurns === 3 && k.openTurns === 0 && k.abortedTurns === 1, { done: k.doneTurns, open: k.openTurns, aborted: k.abortedTurns });
  check('incremental: no double counting after append (tokens)', k.tokens.total === 16020 && k.tokens.requests === 11, k.tokens);
  check('kpi: token breakdown exact', k.tokens.input === 3250 && k.tokens.output === 820 && k.tokens.cacheRead === 11650 && k.tokens.cacheWrite === 300 && k.tokens.thinking === 10, k.tokens);
  check('kpi: cache hit rate', near(k.tokens.cacheHitRate, 0.766, 0.001), k.tokens.cacheHitRate);
  check('kpi: time totals exact (active = api + tool disjoint)', k.activeMs === 130000 && k.apiMs === 92000 && k.toolMs === 38000 && k.waitMs === 5000 && k.wallMs === 135000, { a: k.activeMs, api: k.apiMs, tool: k.toolMs, w: k.waitMs, wall: k.wallMs });
  check('kpi: active + wait === wall (global invariant)', k.activeMs + k.waitMs === k.wallMs);
  check('kpi: deliverables counts', k.filesChanged === 2 && k.commands === 3 && k.failedSteps === 1 && k.todosDone === 0 && k.subagents === 0, k);
  check('kpi: cost estimated from configured pricing only', k.cost.estimated === 0.1625 && k.cost.currency === 'CNY' && k.cost.configured === true, k.cost);
  check('kpi: cost coverage & unpriced models', near(k.cost.coverage, 0.964, 0.001) && k.cost.unpricedModels.join(',') === 'gpt-5-codex', k.cost);
  check('kpi: delta vs previous day (yesterday: 1 prompt, 1 session, 4700 tokens)', k.delta && k.delta.sessions === 1 && k.delta.prompts === 3 && k.delta.doneTurns === 2 && k.delta.activeMs === 110000 && near(k.delta.tokensPct, 2.409, 0.002), k.delta);

  check('daily: single day bucket for today', o.daily.length === 1 && o.daily[0].prompts === 4 && o.daily[0].doneTurns === 3 && o.daily[0].tokens === 16020 && o.daily[0].activeMs === 130000, o.daily);
  const ca = o.byAgent.filter((a) => a.agent === 'claude')[0];
  const cx = o.byAgent.filter((a) => a.agent === 'codex')[0];
  check('byAgent: claude 3 prompts / 15440 tokens; codex 1 prompt / 580 tokens', ca && ca.prompts === 3 && ca.tokens === 15440 && cx && cx.prompts === 1 && cx.tokens === 580, o.byAgent);
  check('byProject: momo-desktop-pet & blog', o.byProject.length === 2 && o.byProject[0].name === 'momo-desktop-pet' && o.byProject[0].prompts === 3 && o.byProject[1].name === 'blog', o.byProject);
  const sonnet = o.byModel.filter((m) => m.model === 'claude-sonnet-5')[0];
  const gpt = o.byModel.filter((m) => m.model === 'gpt-5-codex')[0];
  check('byModel: sonnet priced 0.1625; gpt unpriced', sonnet && sonnet.priced === true && sonnet.cost === 0.1625 && sonnet.tokens.total === 15440 && gpt && gpt.priced === false && gpt.cost === null && gpt.tokens.total === 580, o.byModel);
  const bash = o.tools.filter((t) => t.name === 'Bash')[0];
  const grep = o.tools.filter((t) => t.name === 'Grep')[0];
  check('tools: Bash ×2 (21s, 1 error) and Grep ×1 (2s, sidechain tool ignored)', bash && bash.count === 2 && bash.errors === 1 && bash.totalMs === 21000 && grep && grep.count === 1 && grep.totalMs === 2000, o.tools);

  const p1 = o.prompts.filter((p) => p.prompt === '帮我修复登录页在 Safari 下的样式错位')[0];
  const p2 = o.prompts.filter((p) => p.prompt === '顺便把注册页也检查一下，先别改')[0];
  const p3 = o.prompts.filter((p) => p.prompt === '再写一份迁移说明')[0];
  const pc = o.prompts.filter((p) => p.prompt === '给博客加一个 RSS 订阅')[0];
  check('prompts: 4 real prompts sorted by recency (codex first)', o.prompts.length === 4 && o.prompts[0].agent === 'codex', o.prompts.map((p) => p.prompt));
  check('prompt t1: done, 3 steps, 1 error, 6710 tokens, 0.0883 cost, model & files', p1 && p1.endReason === 'done' && p1.steps === 3 && p1.errors === 1 && p1.tokens.total === 6710 && p1.cost === 0.0883 && p1.model === 'claude-sonnet-5' && p1.filesChanged === 1 && p1.commands === 1, p1);
  check('prompt t2: aborted, 30s active, 4050 tokens', p2 && p2.endReason === 'aborted' && p2.activeMs === 30000 && p2.tokens.total === 4050, p2);
  check('prompt t3: done after append, 20s active, 4680 tokens', p3 && p3.endReason === 'done' && p3.activeMs === 20000 && p3.tokens.total === 4680, p3);
  check('prompt codex: done, 20000ms span / 15000ms active, 580 tokens, wait 5000', pc && pc.endReason === 'done' && pc.wallMs === 20000 && pc.activeMs === 15000 && pc.waitMs === 5000 && pc.tokens.total === 580, pc);
  check('prompts: filtered noise never becomes a prompt', o.prompts.every((p) => !/Caveat|command-name|continued from|meta injected|task notification|子代理/.test(p.prompt)));

  const files = o.deliverables.files;
  const loginCss = files.filter((f) => f.path === 'F:/momo-desktop-pet/src/login.css')[0];
  const migration = files.filter((f) => f.path === 'F:/momo-desktop-pet/docs/migration.md')[0];
  check('deliverables.files: edit & write entries with estimated line deltas', loginCss && loginCss.ops.join(',') === 'edit' && loginCss.add === 3 && loginCss.del === 3 && migration && migration.ops.join(',') === 'write' && migration.add === 3 && migration.del === 0, files);
  const sleepCmd = o.deliverables.commands.filter((c) => /sleep 999/.test(c.cmd))[0];
  const testCmd = o.deliverables.commands.filter((c) => /npm run test:unit/.test(c.cmd))[0];
  check('deliverables.commands: error & aborted states with durations', testCmd && testCmd.status === 'error' && testCmd.ms === 13000 && sleepCmd && sleepCmd.status === 'aborted' && sleepCmd.ms === 8000, o.deliverables.commands);
  check('facets: agents & projects in range', o.facets.agents.length === 2 && o.facets.projects.length === 2 && o.facets.projects[0].name === 'momo-desktop-pet', o.facets);
  check('facets: allAgents spans all time (Claude + Codex)', o.facets.allAgents && o.facets.allAgents.length === 2 && o.facets.allAgents.map((a) => a.id).sort().join(',') === 'claude,codex', o.facets.allAgents);
  check('hourly: 24 buckets for single-day range; empty for multi-day', o.hourly.length === 24 && o.hourly.reduce((s2, h) => s2 + h.prompts, 0) === 4 && o.hourly.reduce((s2, h) => s2 + h.tokens, 0) === 16020 && o.hourly.reduce((s2, h) => s2 + h.activeMs, 0) === 130000 && svc.getOverview({ range: 'all' }).hourly.length === 0, { len: o.hourly.length, sum: o.hourly.reduce((s2, h) => s2 + h.prompts, 0) });
  check('daily.byAgent: per-agent breakdown objects', o.daily[0].byAgent.claude && o.daily[0].byAgent.claude.tokens === 15440 && o.daily[0].byAgent.claude.prompts === 3 && o.daily[0].byAgent.claude.activeMs === 115000 && o.daily[0].byAgent.codex && o.daily[0].byAgent.codex.tokens === 580 && o.daily[0].byAgent.codex.prompts === 1, o.daily[0].byAgent);
  const oLim = svc.getOverview({ range: 'today', limit: 2 });
  check('prompts limit: returns only requested slice while KPIs stay complete', oLim.prompts.length === 2 && oLim.kpis.prompts === 4, { len: oLim.prompts.length, k: oLim.kpis.prompts });

  /* ---- 会话详情 ---- */
  const detail = svc.getSession({ key: fx.sessionA.key });
  const s = detail.session;
  check('detail: session loaded & internal keys stripped', detail.ok && s && noInternalKeys(s) && s.title.indexOf('帮我修复登录页') === 0, s && s.title);
  const t1 = s.turns[0];
  const t2 = s.turns[1];
  const t3 = s.turns[2];
  check('detail t1: 3 steps (call-started duplicate & sidechain ignored)', t1.steps.length === 3 && t1.steps.map((x) => x.tool).join(',') === 'Read,Edit,Bash', t1.steps.map((x) => x.tool));
  check('detail t1: error step records message & status', t1.steps[2].status === 'error' && t1.steps[2].error.indexOf('exit code 1') >= 0 && t1.errors === 1, t1.steps[2]);
  check('detail t1: sidechain tokens tracked separately but included in turn total', t1.tokens.total === 6710 && t1.tokens.requests === 5 && t1.subagentTokens.total === 60 && t1.subagentTokens.requests === 1, { t: t1.tokens, sub: t1.subagentTokens });
  check('detail t1: reply captured from final assistant text', t1.reply.indexOf('已修复登录页') >= 0 && t1.replyChars > 0, t1.reply);
  check('detail t1: files & commands linked', t1.actions.filesChanged.length === 1 && t1.actions.commands.length === 1 && t1.actions.commands[0].status === 'error' && t1.actions.commands[0].ms === 13000, t1.actions);
  check('detail t1: model costs computed', t1.cost === 0.0883 && t1.modelCosts['claude-sonnet-5'].estimated === 0.0883 && t1.costConfigured === true, { cost: t1.cost, mc: t1.modelCosts });
  check('detail t2: aborted turn, pending tool clamped at interrupt', t2.endReason === 'aborted' && t2.apiMs === 20000 && t2.toolMs === 10000 && t2.activeMs === 30000 && t2.wallMs === 30000 && t2.waitMs === 0, { api: t2.apiMs, tool: t2.toolMs, active: t2.activeMs, wall: t2.wallMs });
  check('detail t2: pending step & command marked aborted', t2.steps[1].status === 'aborted' && t2.actions.commands[0].status === 'aborted', { step: t2.steps[1].status, cmd: t2.actions.commands[0].status });
  check('detail t3: done, Write step, 20s active', t3.endReason === 'done' && t3.steps.length === 1 && t3.steps[0].kind === 'write' && t3.activeMs === 20000 && t3.apiMs === 16000 && t3.toolMs === 4000, { e: t3.endReason, a: t3.activeMs, api: t3.apiMs, tool: t3.toolMs });
  check('detail: reported cost-state preserved separately', s.reportedCost && s.reportedCost.usd === 0.123 && s.reportedCost.toolDurationMs === 38000, s.reportedCost);
  check('detail: session cost & project info', s.cost.estimated === 0.1625 && s.project.name === 'momo-desktop-pet' && s.project.cwd === 'F:/momo-desktop-pet' && s.agentLabel === 'Claude' && s.gitBranch === 'main', { cost: s.cost, proj: s.project });
  check('detail: unknown key returns NOT_FOUND', svc.getSession({ key: 'claude:nope' }).error === 'NOT_FOUND');

  /* ---- 会话列表 ---- */
  const ls = svc.listSessions({ range: 'today' });
  check('listSessions: 2 sessions today, newest ended first', ls.ok && ls.sessions.length === 2 && ls.sessions[0].key === fx.codex.key && ls.sessions[1].key === fx.sessionA.key, ls.sessions.map((x) => x.key));
  check('listSessions: summary stats for session A (cost computed from model totals)', ls.sessions[1].turns === 3 && ls.sessions[1].doneTurns === 2 && ls.sessions[1].tokens === 15440 && ls.sessions[1].cost === 0.1625 && ls.sessions[1].costCoverage === 1, ls.sessions[1]);

  /* ---- 范围：昨天（自定义）---- */
  const yesterday = fmtDate(Date.now() - 24 * 3600 * 1000);
  // 注意：夹具按「本地今天」生成，昨天必然是 now - 1 天（除非跨午夜瞬间）
  const oy = svc.getOverview({ range: 'custom', from: yesterday, to: yesterday });
  check('range custom(yesterday): session B only, opus unpriced → estimated null', oy.kpis.prompts === 1 && oy.kpis.sessions === 1 && oy.kpis.tokens.total === 4700 && oy.kpis.cost.estimated === null && oy.kpis.cost.configured === true && oy.kpis.cost.unpricedModels.join(',') === 'claude-opus-5' && oy.kpis.cost.coverage === 0, { k: oy.kpis, d: oy.range });
  check('range custom(yesterday): project name from cwd & delta exists', oy.byProject.length === 1 && oy.byProject[0].name === '示例项目' && oy.kpis.delta !== null && oy.byModel[0].priced === false, { p: oy.byProject, m: oy.byModel });

  /* ---- 范围：全部 ---- */
  const oa = svc.getOverview({ range: 'all' });
  check('range all: 3 sessions / 5 prompts / 20720 tokens', oa.kpis.sessions === 3 && oa.kpis.prompts === 5 && oa.kpis.tokens.total === 20720, { s: oa.kpis.sessions, p: oa.kpis.prompts, t: oa.kpis.tokens.total });
  check('range all: cost coverage 0.745 & both unpriced models listed', oa.kpis.cost.estimated === 0.1625 && near(oa.kpis.cost.coverage, 0.745, 0.001) && oa.kpis.cost.unpricedModels.sort().join(',') === 'claude-opus-5,gpt-5-codex', oa.kpis.cost);
  check('range all: no delta', oa.kpis.delta === null);
  check('range all: daily has 2 days (yesterday + today)', oa.daily.length === 2 && oa.daily[0].tokens === 4700 && oa.daily[1].tokens === 16020, oa.daily);
  const oyPreset = svc.getOverview({ range: 'yesterday' });
  check('range preset yesterday: range-scoped agents (Claude only) vs allAgents (Claude + Codex)', oyPreset.kpis.prompts === 1 && oyPreset.facets.agents.length === 1 && oyPreset.facets.agents[0].id === 'claude' && oyPreset.facets.allAgents.length === 2, oyPreset.facets);
  const svInfo = svc.getSettingsView();
  check('settings view: sourceInfo reports detected paths & indexed counts', svInfo.sourceInfo && svInfo.sourceInfo.claude.detected === true && svInfo.sourceInfo.claude.indexed === 2 && svInfo.sourceInfo.codex.detected === true && svInfo.sourceInfo.codex.indexed === 1 && svInfo.sourceInfo.bridge.supported === false && svInfo.sourceInfo.bridge.reserved === true, svInfo.sourceInfo);

  /* ---- 筛选与搜索 ---- */
  const oc = svc.getOverview({ range: 'today', agent: 'codex' });
  check('filter agent=codex', oc.kpis.prompts === 1 && oc.kpis.sessions === 1 && oc.kpis.tokens.total === 580, oc.kpis);
  check('filter agent=codex: facets stay range-scoped (options never disappear), allAgents keeps all-time counts', oc.facets.agents.length === 2 && oc.facets.allAgents.length === 2 && oc.facets.allAgents.find((a) => a.id === 'claude').prompts === 4, { a: oc.facets.agents, all: oc.facets.allAgents });
  const op = svc.getOverview({ range: 'all', project: '示例项目' });
  check('filter project=示例项目', op.kpis.prompts === 1 && op.kpis.sessions === 1 && op.kpis.tokens.total === 4700, op.kpis);
  const oq1 = svc.getOverview({ range: 'all', q: '迁移说明' });
  check('search: matches prompt text', oq1.kpis.prompts === 1 && oq1.prompts[0].prompt === '再写一份迁移说明', oq1.prompts.map((p) => p.prompt));
  const oq2 = svc.getOverview({ range: 'today', q: 'safari' });
  check('search: case-insensitive across prompt + tool inputs (t1 prompt + t2 Grep)', oq2.kpis.prompts === 2 && oq2.kpis.sessions === 1, oq2.prompts.map((p) => p.prompt));
  const oq3 = svc.getOverview({ range: 'today', q: 'npm run test:unit' });
  check('search: matches command text', oq3.kpis.prompts === 1 && oq3.prompts[0].prompt.indexOf('Safari') >= 0);
  const oq4 = svc.getOverview({ range: 'today', q: '不存在的关键词xyz' });
  check('search: no match → zero KPIs and empty digest state', oq4.kpis.prompts === 0 && oq4.kpis.tokens.total === 0 && oq4.prompts.length === 0 && oq4.digest.template.indexOf('没有找到') >= 0, oq4.digest.template);

  /* ---- 模板小结 / AI 复盘 ---- */
  const sumTpl = await svc.summarize({ range: 'today' });
  check('digest template: zh narrative includes key numbers', sumTpl.ok && sumTpl.source === 'template' && sumTpl.text.indexOf('提了 4 个问题') >= 0 && sumTpl.text.indexOf('完成了 3 项工作') >= 0 && sumTpl.text.indexOf('1.6 万') >= 0 && sumTpl.text.indexOf('0.1625') >= 0, sumTpl.text);
  let aiCalls = 0;
  let aiReq = null;
  svc.aiService = { complete: async (req) => { aiCalls++; aiReq = req; return { ok: true, text: 'AI 复盘内容：这段时间你很努力，建议保持缓存命中率。', model: 'mock-model' }; } };
  const ai1 = await svc.summarize({ range: 'today', style: 'ai' });
  check('AI digest: calls ai-service once with digest prompt (no raw transcript required)', ai1.ok && ai1.source === 'ai' && ai1.cached === false && aiCalls === 1 && aiReq.messages[0].content.indexOf('【统计】') >= 0 && aiReq.messages[0].content.indexOf('Safari') >= 0, ai1);
  const ai2 = await svc.summarize({ range: 'today', style: 'ai' });
  check('AI digest: second call hits cache', ai2.ok && ai2.cached === true && aiCalls === 1 && ai2.text === ai1.text, ai2);
  const oWithAi = svc.getOverview({ range: 'today' });
  check('overview exposes cached AI digest', oWithAi.digest.ai && oWithAi.digest.ai.text === ai1.text && oWithAi.digest.ai.model === 'mock-model');
  const aiForce = await svc.summarize({ range: 'today', style: 'ai', force: true });
  check('AI digest: force bypasses cache', aiForce.ok && aiForce.cached === false && aiCalls === 2);
  svc.aiService = null;
  const aiNo = await svc.summarize({ range: '7d', style: 'ai' });
  check('AI digest: not configured → AI_NOT_READY with template fallback', aiNo.ok === false && aiNo.code === 'AI_NOT_READY' && typeof aiNo.fallbackText === 'string' && aiNo.fallbackText.length > 0, aiNo);
  svc.aiService = { complete: async () => ({ ok: false, code: 'AI_ERROR', message: '模拟失败' }) };
  const aiErr = await svc.summarize({ range: '30d', style: 'ai' });
  check('AI digest: provider failure returns error + fallback (never throws)', aiErr.ok === false && aiErr.code === 'AI_ERROR' && aiErr.fallbackText && aiErr.fallbackText.indexOf('提了 5 个问题') >= 0, aiErr);
  svc.aiService = null;

  /* ---- AI 复盘 × 真实 AiService（本地 mock OpenAI 兼容服务）---- */
  {
    let seenReq = null, calls = 0;
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        calls++;
        try { seenReq = JSON.parse(body); } catch (e) { seenReq = null; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: 'mock-model', choices: [{ message: { role: 'assistant', content: '这段时间你主要在和手账较劲：完成了 3 件事，建议保持缓存命中率，并把失败命令补上测试。' } }], usage: { prompt_tokens: 420, completion_tokens: 60 } }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const aiDir = path.join(tmp, 'ud-ai');
    fs.mkdirSync(aiDir, { recursive: true });
    const aiStore = { ai: { mode: 'manual', enabled: true, provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:' + srv.address().port + '/v1', model: 'mock-model', temperature: 0.4, maxTokens: 800, dailyLimit: 20, contextMode: 'state', persona: '', autoSummary: false } };
    const ai = new AiService({ userDataPath: aiDir, getSettings: () => aiStore, safeStorage: null });
    ai.setApiKey('sk-test-1234');
    svc.aiService = ai;
    const r1 = await svc.summarize({ range: 'month', style: 'ai' });
    check('AI digest × AiService: ok, source ai, model text returned', r1.ok && r1.source === 'ai' && r1.cached === false && /手账较劲/.test(r1.text) && r1.model === 'mock-model', r1);
    const reqContent = seenReq && seenReq.messages && seenReq.messages[1] ? seenReq.messages[1].content : '';
    check('AI digest × AiService: request carries digest prompt (not raw transcript)', !!seenReq && seenReq.messages.length === 2 && seenReq.messages[0].role === 'system' && /MOMO/.test(seenReq.messages[0].content) && /【统计】/.test(reqContent) && /Safari/.test(reqContent) && reqContent.indexOf('"type":"assistant"') < 0 && reqContent.indexOf('"usage"') < 0, reqContent.slice(0, 90));
    const r2 = await svc.summarize({ range: 'month', style: 'ai' });
    check('AI digest × AiService: second call served from cache (no extra request)', r2.ok && r2.cached === true && calls === 1, { calls });
    const usage = ai.getUsage();
    check('AI digest × AiService: usage counted toward AI quota', usage.calls === 1 && usage.promptTokens === 420 && usage.completionTokens === 60, usage);
    const oCache = svc.getOverview({ range: 'month' });
    check('overview exposes AI digest cached by real AiService', oCache.digest.ai && /手账较劲/.test(oCache.digest.ai.text) && oCache.digest.ai.model === 'mock-model', oCache.digest.ai);
    svc.aiService = null;
    await new Promise((r) => srv.close(r));
  }

  /* ---- 导出 ---- */
  const md = svc.buildExport({ range: 'all', format: 'md' });
  check('export md: sections, prompts, deliverables, digest present', md.ok && md.format === 'md' && md.filename.endsWith('.md') && md.text.indexOf('# MOMO 工作手账') === 0 && md.text.indexOf('## 总览') > 0 && md.text.indexOf('## 你问了什么') > 0 && md.text.indexOf('## 做了哪些工作') > 0 && md.text.indexOf('## 小结') > 0 && md.text.indexOf('帮我修复登录页在 Safari 下的样式错位') > 0 && md.text.indexOf('src/login.css') > 0, md.filename);
  const js = svc.buildExport({ range: 'all', format: 'json' });
  let parsed = null;
  try { parsed = JSON.parse(js.text); } catch (e) { parsed = null; }
  check('export json: valid JSON with schema/kpis/prompts/deliverables', !!parsed && parsed.schema === 1 && parsed.kpis.prompts === 5 && parsed.prompts.length === 5 && Array.isArray(parsed.deliverables.files) && js.filename.endsWith('.json'), js.filename);
  check('export: limit=500 keeps all prompts', parsed && parsed.prompts.length === 5);

  /* ---- 'yesterday' 预设（桌宠每日小结使用）---- */
  {
    const oyp = svc.getOverview({ range: 'yesterday' });
    check('range yesterday: session B only with delta (prev day empty)', oyp.kpis.prompts === 1 && oyp.kpis.sessions === 1 && oyp.kpis.tokens.total === 4700 && oyp.kpis.delta && oyp.kpis.delta.prompts === 1 && oyp.kpis.delta.tokensPct === null && oyp.range.preset === 'yesterday', { k: oyp.kpis, r: oyp.range });
  }

  /* ---- 尾部半行不提前消费（JSONL 写入中的常见状态）---- */
  {
    const yBase = new Date();
    yBase.setDate(yBase.getDate() - 1);
    const lineTs = new Date(yBase.getFullYear(), yBase.getMonth(), yBase.getDate(), 17, 0, 0, 0).toISOString();
    const extraLine = JSON.stringify({ type: 'user', timestamp: lineTs, message: { role: 'user', content: '补一条写入到一半的提问' }, uuid: 'partial-1', sessionId: fx.sessionB.sessionId, cwd: 'F:/示例项目', promptSource: 'sdk' }) + '\n';
    const half = Math.floor(extraLine.length / 2);
    const partialBytes = Buffer.byteLength(extraLine.slice(0, half), 'utf8');
    fs.appendFileSync(fx.sessionB.file, extraLine.slice(0, half), 'utf8');
    await svc.refresh();
    const p1 = svc.getOverview({ range: 'yesterday' });
    check('partial line: incomplete trailing line is NOT consumed', p1.kpis.prompts === 1 && p1.kpis.tokens.total === 4700, { p: p1.kpis.prompts, t: p1.kpis.tokens.total });
    const before = fs.statSync(fx.sessionB.file).size;
    const entryB = Object.values(svc.indexer.state.files).filter((e) => e.sessionKey === fx.sessionB.key)[0];
    check('partial line: cursor stays before the partial tail', entryB && entryB.offset < before && entryB.offset === before - partialBytes, entryB && { off: entryB.offset, before, partialBytes });
    fs.appendFileSync(fx.sessionB.file, extraLine.slice(half), 'utf8');
    await svc.refresh();
    const p2 = svc.getOverview({ range: 'yesterday' });
    check('partial line: completed line is parsed on next tick', p2.kpis.prompts === 2 && p2.kpis.tokens.total === 4700 && p2.prompts.some((p) => p.prompt === '补一条写入到一半的提问' && p.endReason === 'open'), { p: p2.kpis.prompts, t: p2.kpis.tokens.total, e: p2.prompts.map((p) => p.endReason) });
  }

  /* ---- 忽略会话 / 排除项目 ---- */
  settings.journal.ignoredSessions = [fx.sessionA.key];
  const oIgn = svc.getOverview({ range: 'today' });
  check('ignoredSessions: session A excluded from stats', oIgn.kpis.sessions === 1 && oIgn.kpis.prompts === 1 && oIgn.kpis.tokens.total === 580, oIgn.kpis);
  settings.journal.ignoredSessions = [];
  settings.journal.excludedProjects = ['示例项目'];
  const oEx = svc.getOverview({ range: 'all' });
  check('excludedProjects: project name match removes its turns', oEx.kpis.prompts === 4 && oEx.kpis.sessions === 2, oEx.kpis);
  check('excludedProjects: facets also exclude project', oEx.facets.projects.every((p) => p.name !== '示例项目'));
  settings.journal.excludedProjects = [];

  /* ---- 不记录提问正文（端到端）---- */
  settings.journal.recordPromptText = false;
  svc.clearAll();
  await svc.refresh();
  const oRed = svc.getOverview({ range: 'today' });
  check('privacy e2e: stats unchanged when prompt text recording is off', oRed.kpis.prompts === 4 && oRed.kpis.tokens.total === 16020 && oRed.kpis.activeMs === 130000, { p: oRed.kpis.prompts, t: oRed.kpis.tokens.total });
  check('privacy e2e: prompts flagged redacted', oRed.prompts.every((p) => p.promptRedacted === true && p.prompt.length <= 40), oRed.prompts.map((p) => p.prompt.length));
  const redDetail = svc.getSession({ key: fx.sessionA.key }).session;
  check('privacy e2e: reply redacted flag set in session record', redDetail.turns[0].replyRedacted === true && redDetail.turns[0].promptRedacted === true);
  settings.journal.recordPromptText = true;
  svc.clearAll();
  await svc.refresh();
  const oRestored = svc.getOverview({ range: 'today' });
  check('rebuild after clearAll restores full stats without duplication', oRestored.kpis.tokens.total === 16020 && oRestored.kpis.prompts === 4 && oRestored.prompts.every((p) => !p.promptRedacted));

  /* ---- 游标与幂等 ---- */
  const entries = Object.values(svc.indexer.state.files);
  const entryA = entries.filter((e) => e.sessionKey === fx.sessionA.key)[0];
  check('cursor: offset advanced to end of file after full read', entryA && entryA.offset === fs.statSync(fx.sessionA.file).size, entryA && { off: entryA.offset, size: fs.statSync(fx.sessionA.file).size });
  await svc.refresh(); // 无变化的空转
  const oIdem = svc.getOverview({ range: 'today' });
  check('cursor: idle tick is idempotent (no double count)', oIdem.kpis.tokens.total === 16020 && oIdem.kpis.prompts === 4);

  /* ---- parserVersion 变更 → 自动重建 ---- */
  {
    const st = JSON.parse(fs.readFileSync(svc.store.statePath, 'utf8'));
    st.parserVersion = 0;
    fs.writeFileSync(svc.store.statePath, JSON.stringify(st), 'utf8');
    const svc2 = new JournalService({ userDataDir: userData, claudeDir: fx.claudeDir, codexDir: fx.codexDir, getSettings, budgetMs: 100000, initialDelayMs: 0, scanIntervalMs: 0 });
    svc2.init();
    check('parserVersion bump: index reset on load', svc2.indexer.sessions.size === 0 && svc2.indexer.state.files && Object.keys(svc2.indexer.state.files).length === 0);
    await svc2.refresh();
    const o2 = svc2.getOverview({ range: 'today' });
    check('parserVersion bump: full rebuild reproduces identical stats', o2.kpis.tokens.total === 16020 && o2.kpis.prompts === 4 && o2.kpis.activeMs === 130000, { t: o2.kpis.tokens.total, a: o2.kpis.activeMs });
  }

  /* ---- 文件截断 → 回滚重读 ---- */
  {
    const firstLine = fs.readFileSync(fx.sessionB.file, 'utf8').split('\n')[0];
    fs.writeFileSync(fx.sessionB.file, firstLine + '\n', 'utf8');
    await svc.refresh();
    const oy2 = svc.getOverview({ range: 'custom', from: yesterday, to: yesterday });
    check('truncation: rewritten file rolled back and re-read (tokens 0, 1 prompt, not done)', oy2.kpis.prompts === 1 && oy2.kpis.tokens.total === 0 && oy2.kpis.doneTurns === 0, { p: oy2.kpis.prompts, t: oy2.kpis.tokens.total, d: oy2.kpis.doneTurns });
  }

  /* ---- 保留期裁剪只影响手账索引 ---- */
  {
    const prune = svc.store.prune(1, Date.now() + 40 * 86400000);
    check('prune: sessions older than retention removed from journal index', prune.removed === 3 && prune.keptKeys && prune.keptKeys.size === 0, prune);
    check('prune: raw transcript files untouched', fs.existsSync(fx.sessionA.file) && fs.existsSync(fx.codex.file));
  }

  /* ---- Codex 端到端详情 ---- */
  {
    const svc3 = new JournalService({ userDataDir: path.join(tmp, 'ud3'), claudeDir: fx.claudeDir, codexDir: fx.codexDir, getSettings, budgetMs: 100000, initialDelayMs: 0, scanIntervalMs: 0 });
    svc3.init();
    await svc3.refresh();
    const cd = svc3.getSession({ key: fx.codex.key }).session;
    const t = cd && cd.turns && cd.turns[0];
    check('codex e2e: session detail has prompt, step, tokens, cost info', !!t && t.prompt === '给博客加一个 RSS 订阅' && t.tokens.total === 580 && t.tokens.input === 350 && t.tokens.cacheRead === 150 && t.tokens.output === 80 && t.steps.length === 1 && t.steps[0].tool === 'shell' && t.steps[0].label === '执行命令', t && { tok: t.tokens, steps: t.steps });
    check('codex e2e: unpriced model reported in session cost', cd.cost.estimated === null && cd.cost.unpricedModels.join(',') === 'gpt-5-codex' && cd.project.name === 'blog' && cd.agentLabel === 'Codex', cd.cost);
    check('codex e2e: time model (api 10s, tool 5s, active 15s, wait 5s)', t.apiMs === 10000 && t.toolMs === 5000 && t.activeMs === 15000 && t.waitMs === 5000 && t.wallMs === 20000, { api: t.apiMs, tool: t.toolMs, active: t.activeMs, wait: t.waitMs, wall: t.wallMs });
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  return { tmp, fx };
}

(async function main() {
  try {
    await unitTests();
    await integrationTests();
  } catch (e) {
    failed++;
    console.error('UNCAUGHT', e && e.stack ? e.stack : e);
  }
  console.log('\n[' + (failed ? 'FAILED' : 'OK') + '] journal tests: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
