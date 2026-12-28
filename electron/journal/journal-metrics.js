/*
 * MOMO 桌宠 · 工作手账（Work Journal）· 指标计算核心（纯 Node，无 Electron 依赖）
 *
 * 口径（与 docs/JOURNAL-DESIGN.md 第 7、8 节保持一致）：
 *   - 轮次 Turn：一条真实用户提问 → 下一次提问 / 结束标记 stop_reason=end_turn|stop / 文件末尾
 *   - 有效工作时长 activeMs = 模型调用区间 ∪ 工具执行区间（区间并集）
 *       · 模型调用区间：上一条可观测事件 → 携带本次 usage 的助手记录
 *       · 工具执行区间：tool_use → tool_result（未完成按 15 分钟截断）
 *   - 任务跨度 wallMs = endedAt - promptAt；等待 waitMs = wallMs - activeMs
 *   - Token：input / output / cacheRead / cacheWrite 四项之和；同一 API 响应按 requestRef || message.id 去重
 *
 * 持久化记录中的 `_` 前缀字段为内部状态（增量续算用），对外输出前由 stripInternal() 剔除。
 */
'use strict';

const { describeTool } = require('../claude-watcher');

const SCHEMA = 1;
const MAX_STEPS = 80;
const MAX_COMMANDS = 40;
const MAX_LINKS = 40;
const MAX_PROMPT_LEN = 2000;
const MAX_REPLY_LEN = 300;
const MAX_ERROR_LEN = 100;
const MAX_ITEM_LEN = 80;
const SUMMARY_LEN = 40;
const MAX_PENDING_TOOL_MS = 15 * 60 * 1000; // 与 claude-watcher 的 ABANDON_SETTLE_MS 对齐

function num(v) {
  const n = Number(v);
  return isFinite(n) && n > 0 ? n : 0;
}
function clean(v, max) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, Math.max(1, max - 1)) + '…';
}
function summarize(text) {
  return clean(text, SUMMARY_LEN);
}
function basename(p) {
  return String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || '';
}
function hostOf(url) {
  try { return new URL(url).hostname; } catch (e) { return clean(url, 32); }
}

/* ------------------------------ Token 结构 ------------------------------ */

function emptyTokens() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 0, requests: 0 };
}
function addTokens(target, add, requests) {
  if (!target || !add) return target;
  target.input += num(add.input);
  target.output += num(add.output);
  target.cacheRead += num(add.cacheRead);
  target.cacheWrite += num(add.cacheWrite);
  target.thinking += num(add.thinking);
  target.total = target.input + target.output + target.cacheRead + target.cacheWrite;
  if (requests) target.requests = num(target.requests) + requests;
  return target;
}
function tokenSum(t) {
  if (!t) return 0;
  return num(t.input) + num(t.output) + num(t.cacheRead) + num(t.cacheWrite);
}
function emptyModelTokens() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 };
}
function addModelTokens(target, add) {
  target.input += num(add.input);
  target.output += num(add.output);
  target.cacheRead += num(add.cacheRead);
  target.cacheWrite += num(add.cacheWrite);
  target.requests = num(target.requests) + 1;
  return target;
}

/* ------------------------------ 工具分类与明细 ------------------------------ */

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch']);
const WRITE_TOOLS = new Set(['Write']);
const READ_TOOLS = new Set(['Read', 'read_file', 'view_image']);
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'grep', 'glob', 'list_dir', 'find_files']);
const BASH_TOOLS = new Set(['Bash', 'bash', 'shell', 'local_shell', 'exec_command', 'container.exec', 'shell_command']);
const WEB_SEARCH_TOOLS = new Set(['WebSearch', 'WebFetch', 'web_search', 'web_search_call', 'web_fetch']);
const TASK_TOOLS = new Set(['Task', 'Agent', 'Subagent']);
const TODO_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate']);

function classifyTool(name) {
  const n = String(name || '');
  if (WRITE_TOOLS.has(n)) return 'write';
  if (EDIT_TOOLS.has(n)) return 'edit';
  if (READ_TOOLS.has(n)) return 'read';
  if (SEARCH_TOOLS.has(n)) return 'search';
  if (BASH_TOOLS.has(n)) return 'bash';
  if (TASK_TOOLS.has(n)) return 'task';
  if (TODO_TOOLS.has(n)) return 'todo';
  if (/^mcp__/i.test(n)) return 'mcp';
  if (WEB_SEARCH_TOOLS.has(n)) return 'web';
  return 'other';
}

const CODEX_TOOL_ALIASES = {
  shell: 'Bash', local_shell: 'Bash', exec_command: 'Bash', 'container.exec': 'Bash', shell_command: 'Bash',
  apply_patch: 'Edit', read_file: 'Read', view_image: 'Read', web_search: 'WebSearch', web_search_call: 'WebSearch',
  web_fetch: 'WebFetch', list_dir: 'Glob', find_files: 'Glob'
};

// 统一工具的中文标签与摘要：Codex 工具名先映射到 Claude 工具名，复用 describeTool（含 mcp__ 等）
function describeToolInfo(name, input) {
  const n = String(name || 'tool');
  const p = input && typeof input === 'object' ? input : {};
  const alias = CODEX_TOOL_ALIASES[n] || n;
  const mapped = alias === 'Bash' && (p.cmd || p.command) && !p.description
    ? Object.assign({}, p, { description: p.cmd || p.command })
    : (alias === 'Edit' && (p.patch || p.input) ? Object.assign({}, p, { file_path: parsePatchFile(p.patch || p.input) || '' }) : p);
  const info = describeTool(alias, mapped);
  return { label: info.label, detail: clean(info.detail, 60) };
}

function parsePatchFile(patch) {
  const m = String(patch || '').match(/\*\*\* (?:Update|Add|Delete) File:\s*([^\n]+)/);
  return m ? m[1].trim() : '';
}
function parsePatchFiles(patch) {
  // 按文件段落统计各自的 +/- 行数（忽略 +++ / --- 文件头）
  const out = [];
  let cur = null;
  for (const line of String(patch || '').split('\n')) {
    const m = line.match(/^\*\*\* (Update|Add|Delete) File:\s*([^\n]+)/);
    if (m) {
      cur = { op: m[1], path: m[2].trim(), add: 0, del: 0 };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.indexOf('*** ') === 0) { if (/^\*\*\* (End|Begin)/.test(line)) cur = null; continue; }
    if (line.indexOf('+++') === 0 || line.indexOf('---') === 0) continue;
    if (line[0] === '+') cur.add++;
    else if (line[0] === '-') cur.del++;
  }
  return out;
}
function countLines(text) {
  const s = String(text == null ? '' : text);
  if (!s) return 0;
  return s.split('\n').length;
}
function lineDelta(name, input) {
  const p = input && typeof input === 'object' ? input : {};
  if (name === 'Edit') return { add: countLines(p.new_string), del: countLines(p.old_string) };
  if (name === 'MultiEdit') {
    let add = 0, del = 0;
    for (const e of Array.isArray(p.edits) ? p.edits : []) { add += countLines(e && e.new_string); del += countLines(e && e.old_string); }
    return { add, del };
  }
  if (name === 'Write') return { add: countLines(p.content), del: 0 };
  if (name === 'apply_patch') {
    const patch = String(p.patch || p.input || '');
    let add = 0, del = 0;
    for (const line of patch.split('\n')) {
      if (line.indexOf('+++') === 0 || line.indexOf('---') === 0) continue;
      if (line[0] === '+') add++;
      else if (line[0] === '-') del++;
    }
    return { add, del };
  }
  return { add: 0, del: 0 };
}

/* ------------------------------ 区间计算 ------------------------------ */

function unionLength(intervals, minTs, maxTs) {
  const list = [];
  for (const iv of intervals || []) {
    if (!iv) continue;
    let a = Number(iv[0]);
    let b = Number(iv[1]);
    if (!isFinite(a) || !isFinite(b)) continue;
    if (minTs != null) a = Math.max(a, minTs);
    if (maxTs != null) b = Math.min(b, maxTs);
    if (b > a) list.push([a, b]);
  }
  if (!list.length) return 0;
  list.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let total = 0;
  let curS = list[0][0];
  let curE = list[0][1];
  for (let i = 1; i < list.length; i++) {
    if (list[i][0] <= curE) {
      if (list[i][1] > curE) curE = list[i][1];
    } else {
      total += curE - curS;
      curS = list[i][0];
      curE = list[i][1];
    }
  }
  total += curE - curS;
  return Math.max(0, Math.round(total));
}

/* ------------------------------ 记录结构 ------------------------------ */

function emptyActions() {
  return { filesChanged: [], commands: [], searches: [], web: [], todos: [], subagents: [] };
}

function createSessionRecord(meta) {
  meta = meta || {};
  return {
    schema: SCHEMA,
    key: String(meta.key || ''),
    agent: String(meta.agent || 'claude'),
    sessionId: String(meta.sessionId || ''),
    title: '',
    summaryTitle: '',
    project: { name: meta.projectName || '', cwd: meta.cwd || '', dirName: meta.dirName || '' },
    gitBranch: '',
    startedAt: 0,
    endedAt: 0,
    turns: [],
    overheadTokens: emptyTokens(),
    sidechain: { requests: 0, tokens: emptyTokens() },
    reportedCost: null,
    flags: { open: false, filteredEntries: 0, skippedLines: 0 },
    _seen: [],
    _lastTs: 0,
    _lastPromptRaw: '',
    _lastPromptAt: 0
  };
}

function getSeenSet(rec) {
  if (!rec._seenSet) {
    let set;
    if (typeof rec._seen === 'string') set = new Set(rec._seen ? rec._seen.split('\n').filter(Boolean) : []);
    else set = new Set(Array.isArray(rec._seen) ? rec._seen : []);
    Object.defineProperty(rec, '_seenSet', { value: set, writable: true, enumerable: false, configurable: true });
  }
  return rec._seenSet;
}

function lastTurn(rec) {
  return rec && rec.turns && rec.turns.length ? rec.turns[rec.turns.length - 1] : null;
}
function lastOpenTurn(rec) {
  const t = lastTurn(rec);
  return t && t._open ? t : null;
}

function normalizeTurn(t) {
  if (!t) return t;
  if (!t.tokens) t.tokens = emptyTokens();
  if (!t.models) t.models = {};
  if (!Array.isArray(t.steps)) t.steps = [];
  if (!t.actions) t.actions = emptyActions();
  for (const k of ['filesChanged', 'commands', 'searches', 'web', 'todos', 'subagents']) {
    if (!Array.isArray(t.actions[k])) t.actions[k] = [];
  }
  if (!t.subagentTokens) t.subagentTokens = emptyTokens();
  return t;
}

/* ------------------------------ 事件应用 ------------------------------ */

function applyMeta(rec, ev) {
  if (ev.cwd) {
    if (!rec.project.cwd) rec.project.cwd = String(ev.cwd);
    // 目录名解码出的项目名只是兜底；拿到真实 cwd 后自动替换为最后一级目录名
    const b = basename(ev.cwd);
    const dirName = String(rec.project.dirName || '');
    const autoNames = ['', dirName, dirName.replace(/^[A-Za-z]--/, ''), 'Codex', 'Codex 项目', 'Claude 项目', '未命名项目'];
    if (b && autoNames.indexOf(String(rec.project.name || '')) >= 0) rec.project.name = b;
  }
  if (ev.gitBranch && !rec.gitBranch) rec.gitBranch = String(ev.gitBranch);
  if (ev.sessionId && !rec.sessionId) rec.sessionId = String(ev.sessionId);
}

function recordFileChanges(actions, name, input, ts) {
  let entries = [];
  if (name === 'apply_patch') {
    for (const f of parsePatchFiles(input.patch || input.input || '')) {
      entries.push({ path: f.path, op: f.op === 'Update' ? 'edit' : (f.op === 'Add' ? 'write' : 'edit'), add: f.add, del: f.del });
    }
  } else {
    const path = input.file_path || input.notebook_path || input.path || '';
    if (path) {
      const d = lineDelta(name, input);
      entries.push({ path: String(path), op: name === 'Write' ? 'write' : 'edit', add: d.add, del: d.del });
    }
  }
  for (const e of entries) {
    let item = actions.filesChanged.filter((x) => x.path === e.path)[0];
    if (!item) {
      if (actions.filesChanged.length >= MAX_LINKS) continue;
      item = { path: e.path, ops: [], add: 0, del: 0, ts: ts || 0 };
      actions.filesChanged.push(item);
    }
    if (item.ops.indexOf(e.op) < 0) item.ops.push(e.op);
    item.add += num(e.add);
    item.del += num(e.del);
    item.ts = Math.max(item.ts || 0, ts || 0);
  }
}

function applyTodo(actions, name, input) {
  if (name === 'TodoWrite' && Array.isArray(input.todos)) {
    actions.todos = input.todos.map((t, i) => {
      const item = {
        id: t && t.id != null ? String(t.id) : String(i + 1),
        content: clean(t && (t.content || t.subject || t.activeForm || ''), MAX_ITEM_LEN),
        status: (t && t.status) || 'pending'
      };
      return item;
    }).filter((t) => t.content).slice(0, 40);
    return;
  }
  if (name === 'TaskCreate') {
    const content = clean(input.subject || input.description || '新任务', MAX_ITEM_LEN);
    if (content && actions.todos.length < 40) actions.todos.push({ content, status: 'pending' });
    return;
  }
  if (name === 'TaskUpdate') {
    const tid = input.taskId != null ? String(input.taskId) : '';
    let todo = null;
    for (const t of actions.todos) if (tid && String(t.id) === tid) { todo = t; break; }
    if (!todo && input.subject) {
      todo = { content: clean(input.subject, MAX_ITEM_LEN), status: 'pending' };
      if (actions.todos.length < 40) actions.todos.push(todo);
    }
    if (!todo) return;
    if (tid) todo.id = tid;
    if (input.subject) todo.content = clean(input.subject, MAX_ITEM_LEN);
    if (input.status === 'deleted') actions.todos = actions.todos.filter((t) => t !== todo);
    else if (input.status) todo.status = input.status;
  }
}

function applyEvent(rec, ev, ctx) {
  if (!rec || !ev || typeof ev !== 'object') return;
  ctx = ctx || {};
  const recordPromptText = ctx.recordPromptText !== false;
  const ts = num(ev.ts);

  if (ev.kind === 'meta') { applyMeta(rec, ev); return; }
  if (ev.kind === 'summary') { if (ev.title) rec.summaryTitle = clean(ev.title, 120); return; }
  if (ev.kind === 'filtered') { rec.flags.filteredEntries = num(rec.flags.filteredEntries) + 1; return; }
  if (ev.kind === 'reported_cost') {
    const d = ev.data || {};
    rec.reportedCost = {
      usd: isFinite(Number(d.usd)) ? Math.round(Number(d.usd) * 10000) / 10000 : null,
      apiDurationMs: num(d.apiDurationMs),
      toolDurationMs: num(d.toolDurationMs),
      linesAdded: num(d.linesAdded),
      linesRemoved: num(d.linesRemoved)
    };
    return;
  }
  if (ev.kind === 'prompt') {
    if (ev.sidechain) return;
    applyMeta(rec, ev);
    const text = String(ev.text || '').trim();
    if (!text) return;
    // 不记录正文时，去重键也只保留摘要哈希形态，避免完整原文经由内部字段落盘
    const rawKey = recordPromptText ? text : ('h:' + summarize(text));
    if (rec._lastPromptRaw === rawKey && ts - (rec._lastPromptAt || 0) < 2000) return; // 重复写入防抖
    const open = lastOpenTurn(rec);
    if (open) closeTurn(rec, ts, 'next_prompt');
    rec._lastPromptRaw = rawKey;
    rec._lastPromptAt = ts;
    if (!rec.title) rec.title = summarize(text);
    if (!rec.startedAt) rec.startedAt = ts;
    const turn = {
      id: 't' + (rec.turns.length + 1),
      prompt: recordPromptText ? text.slice(0, MAX_PROMPT_LEN) : summarize(text),
      promptAt: ts,
      source: ev.source || 'unknown',
      endedAt: 0,
      endReason: 'open',
      activeMs: 0, apiMs: 0, toolMs: 0, waitMs: 0, wallMs: 0,
      tokens: emptyTokens(),
      models: {},
      steps: [],
      actions: emptyActions(),
      subagentTokens: emptyTokens(),
      errors: 0,
      reply: '',
      replyChars: 0,
      _open: true,
      _lastPointTs: ts,
      _modelIv: [],
      _toolIv: [],
      _stepCount: 0
    };
    if (!recordPromptText) turn.promptRedacted = true;
    rec.turns.push(turn);
    if (ts > rec._lastTs) rec._lastTs = ts;
    return;
  }
  if (ev.kind === 'usage') {
    const model = String(ev.model || 'unknown');
    const u = ev.usage || {};
    const add = { input: num(u.input), output: num(u.output), cacheRead: num(u.cacheRead), cacheWrite: num(u.cacheWrite), thinking: num(u.thinking) };
    add.total = add.input + add.output + add.cacheRead + add.cacheWrite;
    const key = String(ev.key || '');
    const seen = getSeenSet(rec);
    const open = lastOpenTurn(rec);
    if (key && seen.has(key)) {
      // 同一次 API 响应的多个 content block 重复携带 usage：不重复计数，只把当前响应的时间线推进到该条目的时间戳
      if (open) {
        const ivs = open._modelIv || (open._modelIv = []);
        const lastIv = ivs.length ? ivs[ivs.length - 1] : null;
        if (lastIv && lastIv[1] != null && ts >= lastIv[1] && ts <= lastIv[1] + 10 * 60 * 1000) {
          if (ts > lastIv[1]) lastIv[1] = ts;
        }
        if (ts > (open._lastPointTs || 0)) open._lastPointTs = ts;
      }
      return;
    }
    if (key) {
      seen.add(key);
      if (!Array.isArray(rec._seen)) rec._seen = [];
      rec._seen.push(key);
    }
    if (ts > (rec._lastTs || 0)) rec._lastTs = ts;
    if (open) {
      addTokens(open.tokens, add, 1);
      const m = open.models[model] || (open.models[model] = emptyModelTokens());
      addModelTokens(m, add);
      if (ev.sidechain) addTokens(open.subagentTokens, add, 1);
      const start = open._lastPointTs != null ? open._lastPointTs : (open.promptAt != null ? open.promptAt : ts);
      const end = Math.max(start, ts);
      if (!Array.isArray(open._modelIv)) open._modelIv = [];
      if (end > start) open._modelIv.push([start, end]);
      open._lastPointTs = end;
    } else {
      addTokens(rec.overheadTokens, add, 1);
    }
    if (ev.sidechain) {
      rec.sidechain.requests = num(rec.sidechain.requests) + 1;
      addTokens(rec.sidechain.tokens, add, 0);
    }
    if (!recordPromptText && rec.title === '') rec.title = '';
    return;
  }
  if (ev.kind === 'tool_use') {
    if (ev.sidechain) return;
    const t = lastOpenTurn(rec);
    if (!t) return;
    const id = String(ev.id || '');
    if (!Array.isArray(t._toolIv)) t._toolIv = [];
    if (id && t._toolIv.some((iv) => iv && iv.id === id)) return;
    const name = String(ev.name || 'tool');
    const input = ev.input && typeof ev.input === 'object' ? ev.input : {};
    const kind = classifyTool(name);
    const info = describeToolInfo(name, input);
    const step = {
      kind, tool: name, label: info.label, detail: info.detail,
      startedAt: ts, endedAt: 0, ms: 0, status: 'running', error: '', _id: id
    };
    t._toolIv.push({ id, start: ts, end: null });
    t._stepCount = num(t._stepCount) + 1;
    if (t.steps.length < MAX_STEPS) t.steps.push(step);
    const actions = t.actions;
    if (kind === 'edit' || kind === 'write') {
      recordFileChanges(actions, name, input, ts);
    } else if (kind === 'bash') {
      if (actions.commands.length < MAX_COMMANDS) {
        actions.commands.push({
          cmd: clean(input.command || input.cmd || input.command_line || '', 200),
          desc: clean(input.description || '', 80),
          status: 'running', ms: 0, ts, _id: id
        });
      }
    } else if (kind === 'search') {
      if (actions.searches.length < MAX_LINKS) actions.searches.push({ tool: name, q: clean(input.pattern || input.path || input.query || '', 80), _id: id });
    } else if (kind === 'web') {
      if (actions.web.length < MAX_LINKS) {
        const q = /WebFetch|web_fetch/i.test(name) ? hostOf(input.url || '') : clean(input.query || '', 80);
        actions.web.push({ tool: name, q, _id: id });
      }
    } else if (kind === 'todo') {
      applyTodo(actions, name, input);
    } else if (kind === 'task') {
      if (actions.subagents.length < MAX_LINKS) {
        actions.subagents.push({
          name: clean(input.description || input.subagent_type || input.name || '子任务', 60),
          status: 'running', ms: 0, ts, _id: id
        });
      }
    }
    if (ts > (rec._lastTs || 0)) rec._lastTs = ts;
    return;
  }
  if (ev.kind === 'tool_result') {
    const t = lastOpenTurn(rec) || lastTurn(rec);
    if (!t) return;
    const id = String(ev.id || '');
    let endTs = ts;
    if (t._toolIv) {
      for (const iv of t._toolIv) {
        if (iv && iv.id === id && iv.end == null) { iv.end = Math.max(iv.start, ts); endTs = iv.end; break; }
      }
    }
    let step = null;
    for (let i = t.steps.length - 1; i >= 0; i--) {
      const s = t.steps[i];
      if (s && s._id === id && s.status === 'running') { step = s; break; }
    }
    if (step) {
      step.status = ev.isError ? 'error' : 'done';
      step.endedAt = Math.max(step.startedAt, ts);
      step.ms = step.endedAt - step.startedAt;
    }
    if (ev.isError) {
      t.errors = num(t.errors) + 1;
      if (step) step.error = clean(ev.text || '工具执行失败', MAX_ERROR_LEN);
    }
    for (const list of [t.actions.commands, t.actions.subagents]) {
      for (const item of list) {
        if (item && item._id === id && item.status === 'running') {
          item.status = ev.isError ? 'error' : 'done';
          item.ms = item.ts != null ? Math.max(0, endTs - item.ts) : 0;
        }
      }
    }
    if (t._open && ts > (t._lastPointTs || 0)) t._lastPointTs = ts;
    if (ts > (rec._lastTs || 0)) rec._lastTs = ts;
    return;
  }
  if (ev.kind === 'text') {
    if (ev.sidechain) return;
    const t = lastOpenTurn(rec) || lastTurn(rec);
    if (!t) return;
    const txt = String(ev.text || '').trim();
    if (!txt) return;
    t.replyChars = txt.length;
    t.reply = recordPromptText ? clean(txt, MAX_REPLY_LEN) : summarize(txt);
    if (!recordPromptText) t.replyRedacted = true;
    return;
  }
  if (ev.kind === 'stop') {
    const t = lastOpenTurn(rec);
    if (!t) return;
    const r = String(ev.reason || '');
    if (r === 'end_turn' || r === 'stop') {
      if (!hasPendingTools(t)) closeTurn(rec, ts, 'done');
    }
    if (ts > (rec._lastTs || 0)) rec._lastTs = ts;
    return;
  }
  if (ev.kind === 'interrupt') {
    const t = lastOpenTurn(rec);
    if (t) closeTurn(rec, Math.max(ts, t._lastPointTs || 0), 'aborted');
    if (ts > (rec._lastTs || 0)) rec._lastTs = ts;
  }
}

function hasPendingTools(t) {
  if (Array.isArray(t._toolIv) && t._toolIv.some((iv) => iv && iv.end == null)) return true;
  return Array.isArray(t.steps) && t.steps.some((s) => s && s.status === 'running');
}

function closeTurn(rec, at, reason) {
  const t = lastTurn(rec);
  if (!t || !t._open) return;
  at = Math.max(num(at), t._lastPointTs || 0, t.promptAt || 0);
  finalizeTurn(t, at, reason, false);
}

/*
 * 计算轮次时长并写入结果。
 * isOpen=true 时为进行中的临时结果（保留区间，等待增量续算）；closed 时清理内部区间状态。
 */
function finalizeTurn(t, at, reason, isOpen) {
  t._open = !!isOpen;
  t.endReason = reason;
  t.endedAt = at;
  const modelIv = Array.isArray(t._modelIv) ? t._modelIv : [];
  const toolIv = [];
  if (Array.isArray(t._toolIv)) {
    for (const iv of t._toolIv) {
      if (!iv) continue;
      const start = num(iv.start);
      let end = iv.end == null ? Math.min(at, start + MAX_PENDING_TOOL_MS) : num(iv.end);
      if (end < start) end = start;
      toolIv.push([start, end]);
      // 注意：不得把暂定结束时间写回 pending 区间（iv.end 保持 null），否则后续 tool_result 到达时无法正确闭合
    }
  }
  // 步骤 / 命令 / 子任务中的未完成项：闭合时标记状态，进行中保持 running 以便续算
  if (!isOpen) {
    for (const s of t.steps) {
      if (s && s.status === 'running') {
        const start = num(s.startedAt);
        const end = Math.min(at, start + MAX_PENDING_TOOL_MS);
        s.endedAt = Math.max(start, end);
        s.ms = s.endedAt - start;
        s.status = reason === 'aborted' ? 'aborted' : 'unknown';
      }
    }
    for (const list of [t.actions.commands, t.actions.subagents]) {
      for (const item of list) {
        if (item && item.status === 'running') {
          item.status = reason === 'aborted' ? 'aborted' : 'unknown';
          item.ms = item.ts != null ? Math.max(0, Math.min(at, item.ts + MAX_PENDING_TOOL_MS) - item.ts) : 0;
        }
      }
    }
  } else {
    for (const s of t.steps) {
      if (s && s.status === 'running') {
        const start = num(s.startedAt);
        s.endedAt = Math.max(start, Math.min(at, start + MAX_PENDING_TOOL_MS));
        s.ms = s.endedAt - start;
      }
    }
  }
  const anchor = num(t.promptAt);
  const wallMs = Math.max(0, at - anchor);
  const apiMs = unionLength(modelIv, anchor, at);
  const toolMs = unionLength(toolIv, anchor, at);
  const activeMs = unionLength(modelIv.concat(toolIv), anchor, at);
  t.wallMs = wallMs;
  t.apiMs = apiMs;
  t.toolMs = toolMs;
  t.activeMs = Math.min(activeMs, wallMs);
  t.waitMs = Math.max(0, wallMs - t.activeMs);
  t.tokens.total = tokenSum(t.tokens);
  if (t.subagentTokens) t.subagentTokens.total = tokenSum(t.subagentTokens);
  if (!isOpen) {
    delete t._modelIv;
    delete t._toolIv;
  }
}

/*
 * 会话收尾：把仍处于 open 的末尾轮次做「临时结算」。
 * 这样任何时刻查询都能看到正在进行的轮次；后续有增量写入时再用内部区间继续计算。
 */
function finalizeRecord(rec, now) {
  const t = lastTurn(rec);
  if (t && t._open) {
    const at = Math.max(num(t._lastPointTs), num(t.promptAt));
    finalizeTurn(t, at, 'open', true);
  }
  rec.flags.open = !!(t && t._open);
  rec.endedAt = Math.max(num(rec._lastTs), t ? num(t.endedAt) : 0);
  if (!rec.startedAt) rec.startedAt = num(rec._lastTs);
  if (!rec.project.name) rec.project.name = basename(rec.project.cwd) || rec.project.dirName || '未命名项目';
  // 内部游标字段（usage 去重键）在最终保存时序列化为换行字符串，读取时兼容数组
  return rec;
}

function serializeRecord(rec) {
  const out = JSON.parse(JSON.stringify(rec));
  // 只保留去重键；Set 本体不入盘
  out._seen = Array.isArray(rec._seen) ? rec._seen.slice() : [];
  return out;
}

function deserializeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw._seen === 'string') raw._seen = raw._seen.split('\n').filter(Boolean);
  if (!Array.isArray(raw._seen)) raw._seen = [];
  for (const t of raw.turns || []) normalizeTurn(t);
  if (!raw.flags) raw.flags = { open: false, filteredEntries: 0, skippedLines: 0 };
  if (!raw.overheadTokens) raw.overheadTokens = emptyTokens();
  if (!raw.sidechain) raw.sidechain = { requests: 0, tokens: emptyTokens() };
  return raw;
}

// 对外 DTO 前剔除所有内部字段（`_` 前缀）
function stripInternal(value) {
  if (Array.isArray(value)) return value.map(stripInternal);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      if (k[0] === '_') continue;
      out[k] = stripInternal(value[k]);
    }
    return out;
  }
  return value;
}

/* ------------------------------ 费用 ------------------------------ */

// 复用 pricing.js 的 estimateCost：入参使用 inputTotal/outputTotal/cacheReadTotal/cacheWriteTotal
function costOfModels(models, pricing) {
  const currency = (pricing && pricing.currency) || 'CNY';
  const out = { estimated: null, currency, coverage: 0, pricedTokens: 0, totalTokens: 0, unpricedModels: [], configured: !!(pricing && pricing.models && Object.keys(pricing.models).length) };
  let sum = 0;
  let pricedAny = false;
  for (const model of Object.keys(models || {})) {
    const m = models[model];
    const total = tokenSum(m);
    if (!total) continue;
    out.totalTokens += total;
    const tokens = { inputTotal: num(m.input), outputTotal: num(m.output), cacheReadTotal: num(m.cacheRead), cacheWriteTotal: num(m.cacheWrite) };
    let est = null;
    try {
      if (pricing) {
        const { estimateCost } = require('../pricing');
        est = estimateCost(tokens, model, pricing);
      }
    } catch (e) { est = null; }
    if (est && typeof est.estimated === 'number') {
      sum += est.estimated;
      pricedAny = true;
      out.pricedTokens += total;
    } else if (model !== '<synthetic>') {
      out.unpricedModels.push(model);
    }
  }
  out.estimated = pricedAny ? Math.round(sum * 10000) / 10000 : null;
  out.coverage = out.totalTokens > 0 ? Math.round((out.pricedTokens / out.totalTokens) * 1000) / 1000 : 0;
  return out;
}

module.exports = {
  SCHEMA,
  MAX_STEPS, MAX_COMMANDS, MAX_PROMPT_LEN, MAX_REPLY_LEN, MAX_PENDING_TOOL_MS, SUMMARY_LEN,
  num, clean, summarize, basename, hostOf,
  emptyTokens, addTokens, tokenSum, emptyModelTokens, addModelTokens,
  classifyTool, describeToolInfo, lineDelta, countLines, parsePatchFiles, unionLength,
  emptyActions, createSessionRecord, normalizeTurn, applyEvent, closeTurn, finalizeTurn, finalizeRecord,
  serializeRecord, deserializeRecord, stripInternal, costOfModels, lastTurn, lastOpenTurn
};
