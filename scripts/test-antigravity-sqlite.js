/*
 * Antigravity 摘要库（SQLite）+ transcript 联合解析测试
 * 需要 Node 22.5+ 的 node:sqlite；由 scripts/test-agent-hub.js 通过 Electron 自带 Node 运行：
 *   ELECTRON_RUN_AS_NODE=1 electron scripts/test-antigravity-sqlite.js
 * 运行：node scripts/test-antigravity-sqlite.js（Node >= 22.5 时也可直接运行）
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let DatabaseSync;
try {
  DatabaseSync = require('node:sqlite').DatabaseSync;
} catch (e) {
  console.log('SKIP: node:sqlite not available in this runtime (Node ' + process.version + ')');
  process.exit(0);
}

const {
  AntigravityAdapter, parseWorkspaceUris, parseTimestamp
} = require('../electron/agent/adapters/antigravity-adapter');

function check(name, ok, extra) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!ok) process.exitCode = 1;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'momo-antigravity-sqlite-'));
const convId = 'ag-sqlite-conv-1';
const transcript = path.join(tmp, 'brain', convId, '.system_generated', 'logs', 'transcript_full.jsonl');
fs.mkdirSync(path.dirname(transcript), { recursive: true });

const now = new Date();
const iso = now.toISOString();
const sqliteTime = now.toISOString().replace('T', ' ').replace('Z', '+00:00') + '0000';
// 摘要库时间形如 "2026-12-28 08:20:19.5356501+00:00"
const sqliteTimeExact = now.toISOString().replace('T', ' ').replace(/\.(\d{3})Z$/, '.$10000+00:00');

const rows = [
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: iso, content: '<USER_REQUEST>\n实现订单续费逻辑\n</USER_REQUEST>' },
  {
    step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso,
    model: 'gemini-test', input_tokens: 1000, cache_read_tokens: 2000, output_tokens: 300, thinking: 'plan',
    tool_calls: [
      { name: 'update_focus', args: { focus: '实现续费逻辑' } },
      { name: 'run_command', args: { CommandLine: 'npm test', toolSummary: '运行测试' } }
    ]
  },
  { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: iso, content: 'ok' },
  { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: iso, content: 'ok' }
];
fs.writeFileSync(transcript, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

const dbPath = path.join(tmp, 'conversation_summaries.db');
{
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE conversation_summaries (conversation_id text, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '', step_count integer NOT NULL DEFAULT 0, last_modified_time datetime NOT NULL, workspace_uris text NOT NULL, status text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '', project_id text NOT NULL DEFAULT '', agent_name text NOT NULL DEFAULT '', parent_conversation_id text, nesting_depth integer, battle_id text, winning_conversation_id text, not_fully_idle integer, killed integer, last_user_input_time datetime, last_user_input_step_index integer, app_data_dir text, raw_summary text, group_id text)");
  db.prepare("INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, last_user_input_time, killed, not_fully_idle) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(convId, 'Demo Product Requirements Analysis', 'Demo Product Requirements Analysis', 4, sqliteTimeExact, '["file:///e%3A/demo-workspace"]', 'CASCADE_RUN_STATUS_RUNNING', sqliteTimeExact, 0, 1);
  db.close();
}

const adapter = new AntigravityAdapter({ antigravityDir: tmp, pollMs: 999999 });
adapter.tick();
let states = adapter.getSessions();
let st = states[0] || null;
check('adapter info reports available with session/token capabilities', !!(adapter.info().status === 'available' && adapter.info().capabilities.sessions === true && adapter.info().capabilities.tokens === true), JSON.stringify(adapter.info()));
check('summary title + workspace + running status applied', !!(st && st.title === 'Demo Product Requirements Analysis' && st.projectName === 'demo-workspace' && /^e:\\demo-workspace$/.test(st.cwd) && st.status === 'working' && st.sessionKey === 'antigravity:' + convId),
  st ? JSON.stringify({ title: st.title, project: st.projectName, cwd: st.cwd, status: st.status, key: st.sessionKey }) : 'none');
check('transcript model/tokens/tool parsed', !!(st && st.model === 'gemini-test' && st.tokens.inputTotal === 1000 && st.tokens.cacheReadTotal === 2000 && st.tokens.outputTotal === 300 && st.contextTokens === 3000 && st.phaseLabel === '思考中' && st.phaseDetail === '实现续费逻辑' && st.stepsCompleted === 2),
  st ? JSON.stringify({ model: st.model, tokens: st.tokens, phase: st.phaseLabel, detail: st.phaseDetail, steps: st.stepsCompleted }) : 'none');

// 追加最终回复 + 摘要库状态置为 IDLE
fs.appendFileSync(transcript, JSON.stringify({ step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date().toISOString(), model: 'gemini-test', input_tokens: 500, cache_read_tokens: 3500, output_tokens: 120, content: '已完成订单续费逻辑并通过测试' }) + '\n', 'utf8');
{
  const db = new DatabaseSync(dbPath);
  db.prepare('UPDATE conversation_summaries SET status = ?, last_modified_time = ? WHERE conversation_id = ?').run('CASCADE_RUN_STATUS_IDLE', new Date().toISOString().replace('T', ' ').replace(/\.(\d{3})Z$/, '.$10000+00:00'), convId);
  db.close();
}
adapter.tick();
states = adapter.getSessions();
st = states[0] || null;
check('final reply transitions to done with cumulative tokens', !!(st && st.status === 'done' && st.progress === 100 && st.phaseLabel === '已完成' && /已完成订单续费逻辑/.test(st.phaseDetail) && st.tokens.inputTotal === 1500 && st.tokens.cacheReadTotal === 5500 && st.tokens.outputTotal === 420 && st.completedAt > 0),
  st ? JSON.stringify({ status: st.status, progress: st.progress, phase: st.phaseLabel, detail: st.phaseDetail, tokens: st.tokens }) : 'none');

check('workspace uri decoding handles encoded Windows drive paths', parseWorkspaceUris('["file:///e%3A/demo-workspace"]') === 'e:\\demo-workspace' && parseWorkspaceUris('["file:///home/me/proj/"]') === '/home/me/proj',
  parseWorkspaceUris('["file:///e%3A/demo-workspace"]') + ' | ' + parseWorkspaceUris('["file:///home/me/proj/"]'));
check('sqlite timestamp parsing handles nanosecond fraction', parseTimestamp('2026-12-28 08:20:19.5356501+00:00') === Date.parse('2026-12-28T08:20:19.535Z'),
  String(parseTimestamp('2026-12-28 08:20:19.5356501+00:00')));

adapter.stop();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
setTimeout(() => {
  console.log('\n--- RESULT ---');
  const failed = process.exitCode ? 1 : 0;
  console.log(failed ? 'SOME ANTIGRAVITY SQLITE TESTS FAILED' : 'ALL ANTIGRAVITY SQLITE TESTS PASSED');
  process.exit(failed);
}, 30);
