/*
 * Antigravity Adapter
 * 只读监听 ~/.gemini/antigravity 与 ~/.gemini/antigravity-ide（可用 MOMO_ANTIGRAVITY_DIR 覆盖，多个目录用 path.delimiter 分隔）：
 *  - brain/<conversationId>/.system_generated/logs/transcript_full.jsonl（每步一行 JSONL，实时追加）
 *  - conversation_summaries.db（SQLite，提供标题、工作区、运行状态；依赖 Node 22+ 的 node:sqlite）
 *
 * 说明：
 *  - 旧版 conversations/<id>.pb（protobuf）不解析，仅提供有 JSONL transcript 的新版会话
 *  - 无法读取时（如低版本 Node、数据库被锁）会降级为仅解析 transcript，仍可汇报进度与完成状态
 *  - transcript 的 input_tokens 为未命中缓存的输入，cache_read_tokens 为缓存命中，output_tokens 含思考输出
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { describeTool, cleanText, summaryOfPrompt } = require('../../claude-watcher');
const { estimateCost } = require('../../pricing');

const MAX_LOGS = 30;
const ACTIVE_WINDOW_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 4;
const FULL_READ_LIMIT = 4 * 1024 * 1024;
const STALE_WORKING_MS = 90 * 1000;
const SUMMARY_SQL = 'SELECT conversation_id, title, preview, status, step_count, last_modified_time, workspace_uris, last_user_input_time, killed FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 40';

function safeStat(p) { try { return fs.statSync(p); } catch (e) { return null; } }

function parseTimestamp(v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  let s = String(v == null ? '' : v).trim();
  if (!s) return 0;
  // SQLite 形如 "2026-12-28 08:23:19.547324+00:00"
  s = s.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const n = Date.parse(s);
  return Number.isFinite(n) ? n : 0;
}

function parseWorkspaceUris(raw) {
  if (!raw) return '';
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch (e) { arr = [raw]; }
  }
  if (!Array.isArray(arr)) arr = [arr];
  for (const u of arr) {
    if (typeof u !== 'string' || !u) continue;
    let s = u;
    if (/^file:\/\//i.test(s)) {
      s = s.replace(/^file:\/\//i, '');
      try { s = decodeURIComponent(s); } catch (e) { /* keep raw */ }
      if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
    }
    s = s.replace(/[\\/]+$/, '');
    if (!s) continue;
    if (/^[A-Za-z]:\//.test(s)) s = s.replace(/\//g, '\\');
    return s;
  }
  return '';
}

function baseName(p) {
  const s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

function argOf(args, keys) {
  if (!args || typeof args !== 'object') return '';
  for (const k of keys) {
    if (args[k] != null && args[k] !== '') return args[k];
  }
  return '';
}

function extractUserText(content) {
  let s = typeof content === 'string' ? content : '';
  if (!s) return '';
  const m = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (m) s = m[1];
  s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '');
  s = s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, 4000);
}

function describeAntigravityTool(name, args) {
  const n = String(name || '');
  const a = (args && typeof args === 'object') ? args : {};
  if (n === 'update_focus') return { label: '聚焦目标', detail: cleanText(a.focus || '', 34) };
  if (n === 'read_file') {
    const p = argOf(a, ['Path', 'path', 'AbsolutePath', 'file_path']);
    return { label: '读取文件', detail: baseName(p) || cleanText(p, 26) };
  }
  if (/^(write_file|edit_file|replace_file_content|multi_replace_file_content|write_to_file|create_file)$/i.test(n)) {
    const p = argOf(a, ['Path', 'path', 'TargetFile', 'file_path', 'AbsolutePath']);
    return { label: '编写代码', detail: baseName(p) || cleanText(p, 26) };
  }
  if (n === 'run_command') {
    return { label: '执行命令', detail: cleanText(a.toolSummary || a.CommandLine || a.command || '运行命令', 34) };
  }
  if (/^(search_web|web_search|search)$/i.test(n)) {
    return { label: '搜索资料', detail: cleanText(argOf(a, ['query', 'Query', 'search_term', 'SearchTerm']), 30) };
  }
  if (/^(read_url_content|fetch_url|open_url)$/i.test(n)) {
    const u = String(argOf(a, ['Url', 'url']) || '');
    let host = '';
    try { host = new URL(u).host; } catch (e) { host = cleanText(u, 30); }
    return { label: '查阅网页', detail: host };
  }
  if (/^(update_steps|manage_task|create_plan|update_plan|todo)/i.test(n)) {
    return { label: '规划步骤', detail: cleanText(argOf(a, ['summary', 'description', 'title']) || '更新任务步骤', 26) };
  }
  const d = describeTool(n, a);
  if (d.label === '调用工具' && n) return { label: '调用工具', detail: cleanText(n, 24) };
  return d;
}

function snippetOf(content) {
  const s = String(content == null ? '' : content).replace(/\s+/g, ' ').trim();
  // 工具结果常带有 "Created At: ... Completed At: ... OK" 前缀，取最后一段可读文本
  const lines = s.split(/\s{2,}|(?=Completed At:)/).map((x) => x.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : s;
}

class AntigravityTranscriptParser {
  constructor(filePath, conversationId, nowFn) {
    this.filePath = filePath;
    this.conversationId = conversationId || path.basename(path.dirname(path.dirname(path.dirname(path.dirname(filePath)))));
    this.now = nowFn || Date.now;
    this.offset = 0;
    this.partial = '';
    this.resetAll();
    this.loadInitial();
  }

  resetAll() {
    this.promptText = '';
    this.firstPrompt = '';
    this.promptStartedAt = 0;
    this.promptCount = 0;
    this.cycles = [];
    this.pendingActions = [];
    this.actions = [];
    this.finalText = '';
    this.finalAt = 0;
    this.lastStepAt = 0;
    this.lastType = '';
    this.lastAssistantText = '';
    this.model = '';
    this.totals = { inputTotal: 0, cacheReadTotal: 0, cacheWriteTotal: 0, outputTotal: 0 };
    this.contextTokens = 0;
    this.tokenHistory = [];
    this.stepsCompleted = 0;
    this.errorCount = 0;
    this.lastError = null;
    this.logs = [];
    this.focus = '';
  }

  pushLog(t, text, kind) {
    this.logs.push({ t: t || this.now(), text: cleanText(text, 90), kind: kind || 'info' });
    if (this.logs.length > MAX_LOGS) this.logs = this.logs.slice(-MAX_LOGS);
  }

  loadInitial() {
    const st = safeStat(this.filePath);
    if (!st || !st.size) { this.offset = st ? st.size : 0; return; }
    const start = Math.max(0, st.size - FULL_READ_LIMIT);
    let buf;
    try {
      const fd = fs.openSync(this.filePath, 'r');
      try { buf = Buffer.alloc(st.size - start); fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
    } catch (e) { return; }
    let text = buf.toString('utf8');
    if (start > 0) { const nl = text.indexOf('\n'); text = nl >= 0 ? text.slice(nl + 1) : ''; }
    this.offset = st.size;
    this.consume(text.split('\n'));
  }

  poll() {
    const st = safeStat(this.filePath);
    if (!st) return false;
    if (st.size < this.offset) {
      this.offset = 0;
      this.partial = '';
      this.resetAll();
      this.loadInitial();
      return true;
    }
    if (st.size === this.offset) return false;
    let buf;
    try {
      const fd = fs.openSync(this.filePath, 'r');
      try { buf = Buffer.alloc(st.size - this.offset); fs.readSync(fd, buf, 0, buf.length, this.offset); } finally { fs.closeSync(fd); }
    } catch (e) { return false; }
    this.offset = st.size;
    const text = this.partial + buf.toString('utf8');
    const lines = text.split('\n');
    this.partial = lines.pop() || '';
    this.consume(lines);
    return true;
  }

  consume(lines) {
    for (const line of lines) {
      if (!line || line.length < 6) continue;
      let o;
      try { o = JSON.parse(line); } catch (e) { continue; }
      if (!o || typeof o !== 'object') continue;
      try { this.handle(o); } catch (e) { /* 容错：跳过异常步骤 */ }
    }
  }

  startPrompt(text, ts) {
    this.promptText = text;
    if (!this.firstPrompt) this.firstPrompt = text;
    this.promptStartedAt = ts || this.now();
    this.promptCount += 1;
    this.cycles = [];
    this.pendingActions = [];
    this.actions = [];
    this.finalText = '';
    this.finalAt = 0;
    this.stepsCompleted = 0;
    this.errorCount = 0;
    this.lastError = null;
    this.lastAssistantText = '';
    this.pushLog(this.promptStartedAt, '开始任务：' + cleanText(text, 52), 'start');
  }

  handle(o) {
    const type = String(o.type || '').toUpperCase();
    const ts = parseTimestamp(o.created_at) || this.now();
    const status = String(o.status || '').toUpperCase();
    if (ts > this.lastStepAt) this.lastStepAt = ts;
    if (type === 'USER_INPUT') {
      const text = extractUserText(o.content);
      if (text) this.startPrompt(text, ts);
      this.lastType = type;
      return;
    }
    if (type === 'PLANNER_RESPONSE') {
      if (this.finalAt && ts > this.finalAt) { this.finalAt = 0; this.finalText = ''; }
      if (o.model) this.model = String(o.model);
      const inp = Number(o.input_tokens) || 0;
      const cr = Number(o.cache_read_tokens) || 0;
      const out = Number(o.output_tokens) || 0;
      this.totals.inputTotal += inp;
      this.totals.cacheReadTotal += cr;
      this.totals.outputTotal += out;
      if (inp || cr || out) {
        this.contextTokens = inp + cr;
        this.tokenHistory.push(inp + cr);
        if (this.tokenHistory.length > 24) this.tokenHistory = this.tokenHistory.slice(-24);
      }
      const tools = Array.isArray(o.tool_calls) ? o.tool_calls : [];
      const cycle = { ts: ts, stepIndex: o.step_index, tools: [], focus: '', content: '' };
      let cycleFocus = '';
      for (const tc of tools) {
        const name = String((tc && (tc.name || tc.tool_name)) || 'tool');
        const args = (tc && tc.args && typeof tc.args === 'object') ? tc.args : {};
        const info = describeAntigravityTool(name, args);
        if (name === 'update_focus' && info.detail) { cycleFocus = info.detail; this.focus = info.detail; }
        const action = {
          id: 'ag-' + (o.step_index != null ? o.step_index : ts) + '-' + cycle.tools.length,
          name: name, label: info.label, detail: info.detail, input: args,
          startedAt: ts, endedAt: 0, status: 'running'
        };
        cycle.tools.push(action);
        this.actions.push(action);
        this.pendingActions.push(action);
        this.pushLog(ts, action.label + (action.detail ? ' · ' + action.detail : ''), 'phase');
      }
      cycle.focus = cycleFocus || this.focus;
      const content = typeof o.content === 'string' ? o.content.trim() : '';
      if (content) {
        cycle.content = cleanText(content, 140);
        this.lastAssistantText = cleanText(content, 120);
        if (!tools.length) { this.finalText = content; this.finalAt = ts; }
      }
      this.cycles.push(cycle);
      if (this.cycles.length > 8) this.cycles = this.cycles.slice(-8);
      if (this.actions.length > 24) this.actions = this.actions.slice(-24);
      this.lastType = type;
      return;
    }
    if (type === 'GENERIC') {
      const action = this.pendingActions.length ? this.pendingActions.shift() : null;
      const failed = status === 'ERROR' || (typeof o.exit_code === 'number' && o.exit_code !== 0) || !!o.error;
      if (action) {
        action.status = failed ? 'error' : (status === 'RUNNING' ? 'running' : 'done');
        action.endedAt = ts;
      }
      if (failed) {
        const msg = cleanText(o.error || snippetOf(o.content) || '工具执行失败', 100);
        this.errorCount += 1;
        this.lastError = {
          t: ts, tool: action ? action.name : '', label: action ? action.label : '工具',
          detail: action ? action.detail : '', message: msg
        };
        this.pushLog(ts, (action ? action.label : '工具') + ' 未成功 · ' + cleanText(msg, 50), 'error');
      } else if (status !== 'RUNNING') {
        this.stepsCompleted += 1;
      }
      this.lastType = type;
    }
  }

  getState(meta, opts, estimateCostFn) {
    const now = (opts && opts.now) || this.now();
    const m = meta || {};
    const summaryStatus = String(m.status || '').toUpperCase();
    const summaryModified = Number(m.lastModified) || 0;
    const mtimeMs = Number(opts && opts.mtimeMs) || 0;
    const hasPrompt = !!(this.promptText || m.preview || m.title || m.lastUserInputTime);
    const promptText = this.promptText || String(m.preview || m.title || '').trim();
    const promptStartedAt = this.promptStartedAt || Number(m.lastUserInputTime) || this.lastStepAt || now;
    const lastActivityAt = Math.max(this.lastStepAt || 0, summaryModified, mtimeMs);
    const finished = !!this.finalAt;
    let status = 'idle';
    if (hasPrompt) {
      if (finished) status = 'done';
      else if (summaryStatus === 'CASCADE_RUN_STATUS_RUNNING') status = 'working';
      else if (summaryStatus === 'CASCADE_RUN_STATUS_IDLE') {
        // 新步骤可能早于摘要库状态刷新：transcript 明显更新时仍按进行中处理
        const fresher = this.lastStepAt > summaryModified + 1500 && (now - lastActivityAt < STALE_WORKING_MS);
        status = fresher ? 'working' : 'done';
      } else if (this.lastType === 'USER_INPUT') {
        status = 'working';
      } else {
        status = (now - lastActivityAt < STALE_WORKING_MS) ? 'working' : 'done';
      }
    }

    const lastCycle = this.cycles.length ? this.cycles[this.cycles.length - 1] : null;
    let currentTool = null;
    if (status === 'working' && this.pendingActions.length) {
      const a = this.pendingActions[0];
      currentTool = { name: a.name, label: a.label, detail: a.detail };
    }

    let activity = 'thinking';
    let phaseLabel = '理解需求';
    let phaseDetail = summaryOfPrompt(promptText);
    let completedAt = 0;
    if (status === 'done') {
      activity = 'done';
      phaseLabel = finished ? '已完成' : '已结束';
      phaseDetail = cleanText(this.finalText || this.lastAssistantText || '本轮工作已结束', 60);
      completedAt = this.finalAt || lastActivityAt || now;
    } else if (status === 'working') {
      if (currentTool) {
        activity = 'tool';
        phaseLabel = currentTool.label;
        phaseDetail = currentTool.detail || this.focus || '执行工具';
      } else if (lastCycle && lastCycle.tools.length) {
        activity = 'thinking';
        phaseLabel = '思考中';
        phaseDetail = lastCycle.focus || this.focus || '正在分析下一步';
      } else {
        activity = 'thinking';
        phaseLabel = '理解需求';
        phaseDetail = this.focus || summaryOfPrompt(promptText);
      }
    } else if (hasPrompt) {
      activity = 'done';
      phaseLabel = '已结束';
      phaseDetail = '本轮工作已结束';
    }
    const elapsedMs = hasPrompt ? Math.max(0, (status === 'done' ? completedAt : now) - promptStartedAt) : 0;

    const phases = this.cycles.slice(-5).map((c, idx, arr) => {
      const isLast = idx === arr.length - 1;
      const hasErr = c.tools.some((a) => a.status === 'error');
      const shown = c.tools.filter((a) => a.name !== 'update_focus');
      const first = shown[0] || c.tools[0];
      const label = cleanText(c.focus || (first ? first.label : '思考中'), 28);
      let detail = '';
      if (c.content && !c.tools.length) detail = cleanText(c.content, 40);
      else if (shown.length) detail = shown.slice(0, 3).map((a) => a.label + (a.detail ? ' · ' + a.detail : '')).join('；');
      else if (c.tools.length) detail = c.tools.slice(0, 3).map((a) => a.label + (a.detail ? ' · ' + a.detail : '')).join('；');
      detail = cleanText(detail || c.focus || '', 56);
      let state = 'done';
      if (hasErr) state = 'error';
      else if (status === 'working' && isLast) state = 'active';
      return { label: label, detail: detail, end: 100, icon: 'sparkles', state: state };
    });
    if (!phases.length && hasPrompt) {
      phases.push({ label: phaseLabel, detail: phaseDetail, end: 100, icon: 'inbox', state: status === 'done' ? 'done' : 'active' });
    }
    let phaseIndex = 0;
    for (let i = 0; i < phases.length; i++) {
      phaseIndex = i;
      if (phases[i].state === 'active') break;
    }

    const files = [];
    for (let i = this.actions.length - 1; i >= 0; i--) {
      const a = this.actions[i];
      if (a.label === '编写代码' && a.detail && files.indexOf(a.detail) < 0) files.push(a.detail);
      if (files.length >= 6) break;
    }

    const workspace = m.workspace || '';
    const projectName = workspace ? (baseName(workspace) || 'Antigravity') : 'Antigravity 会话';
    const sid = this.conversationId;
    const titleSrc = m.title || this.firstPrompt || promptText || 'Antigravity 会话';
    const title = cleanText(titleSrc, 58);
    const tokens = {
      contextTokens: this.contextTokens,
      contextWindow: null,
      inputTotal: this.totals.inputTotal,
      cacheReadTotal: this.totals.cacheReadTotal,
      cacheWriteTotal: 0,
      outputTotal: this.totals.outputTotal
    };
    let cost = null;
    if (typeof estimateCostFn === 'function') {
      try { cost = estimateCostFn(tokens, this.model); } catch (e) { cost = null; }
    }
    const done = status === 'done';
    return {
      source: 'agent', agentId: 'antigravity', agentLabel: 'Antigravity',
      sessionKey: 'antigravity:' + sid,
      taskId: hasPrompt ? 'antigravity-' + String(sid).slice(0, 8) : null,
      sessionId: sid,
      sessionName: title || projectName,
      cwd: workspace, projectName: projectName,
      model: this.model || '',
      title: title,
      shortTitle: summaryOfPrompt(m.title || promptText),
      category: projectName,
      intro: cleanText(promptText, 140),
      status: hasPrompt ? status : 'idle',
      activity: activity,
      phaseLabel: phaseLabel, phaseDetail: phaseDetail,
      actionText: currentTool
        ? (currentTool.label + (currentTool.detail ? ' · ' + currentTool.detail : ''))
        : (phaseLabel + (phaseDetail ? ' · ' + phaseDetail : '')),
      progress: done && hasPrompt ? 100 : 0,
      progressKnown: done && hasPrompt,
      phaseIndex: phaseIndex, phases: phases,
      stepsCompleted: this.stepsCompleted, totalSteps: null, todos: [],
      subagents: [], outputs: files.map((f) => f + ' · 已修改'),
      logs: this.logs.slice(-26),
      startedAt: promptStartedAt, completedAt: completedAt,
      elapsedMs: elapsedMs, updatedAt: now,
      lastActivityAt: lastActivityAt,
      contextTokens: tokens.contextTokens, outputTokens: tokens.outputTotal,
      currentTool: currentTool,
      tokens: tokens, tokenHistory: this.tokenHistory.slice(),
      errorCount: this.errorCount, lastError: this.lastError,
      cost: cost, approval: null, approvalHint: null, stalled: false,
      confidence: 'high',
      capabilities: { sessions: true, liveProgress: 'poll', tools: true, todos: false, subagents: false, tokens: true, cost: true, approvals: 'event' },
      focusHint: { titlePattern: (workspace ? projectName : 'Antigravity') }
    };
  }
}

let sqliteState = { checked: false, ctor: null };
function getSqliteCtor() {
  if (sqliteState.checked) return sqliteState.ctor;
  sqliteState.checked = true;
  try {
    const mod = require('node:sqlite');
    sqliteState.ctor = (mod && typeof mod.DatabaseSync === 'function') ? mod.DatabaseSync : null;
  } catch (e) {
    sqliteState.ctor = null;
  }
  return sqliteState.ctor;
}

class AntigravitySummaryReader {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = null;
    this.last = null;
  }

  read() {
    const Ctor = getSqliteCtor();
    if (!Ctor || !safeStat(this.dbPath)) return this.last;
    try {
      if (!this.db) this.db = new Ctor(this.dbPath, { readOnly: true });
      const rows = this.db.prepare(SUMMARY_SQL).all();
      const map = new Map();
      for (const r of rows) {
        const id = String(r.conversation_id || '');
        if (!id) continue;
        map.set(id, {
          conversationId: id,
          title: String(r.title || '').trim(),
          preview: String(r.preview || '').trim(),
          status: String(r.status || '').trim(),
          stepCount: Number(r.step_count) || 0,
          lastModified: parseTimestamp(r.last_modified_time),
          lastUserInputTime: parseTimestamp(r.last_user_input_time),
          workspace: parseWorkspaceUris(r.workspace_uris),
          killed: !!r.killed
        });
      }
      this.last = map;
      return map;
    } catch (e) {
      try { if (this.db) this.db.close(); } catch (err) { /* ignore */ }
      this.db = null;
      return this.last;
    }
  }

  close() {
    try { if (this.db) this.db.close(); } catch (e) { /* ignore */ }
    this.db = null;
  }
}

class AntigravityAdapter extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.id = 'antigravity';
    this.displayName = 'Antigravity';
    let roots = [];
    if (opts.antigravityDir) roots.push(opts.antigravityDir);
    else if (Array.isArray(opts.rootDirs) && opts.rootDirs.length) roots = roots.concat(opts.rootDirs);
    else if (process.env.MOMO_ANTIGRAVITY_DIR) roots = process.env.MOMO_ANTIGRAVITY_DIR.split(path.delimiter).filter(Boolean);
    else {
      roots.push(path.join(os.homedir(), '.gemini', 'antigravity'));
      roots.push(path.join(os.homedir(), '.gemini', 'antigravity-ide'));
    }
    this.roots = Array.from(new Set(roots.filter(Boolean).map((r) => path.resolve(r))));
    this.pollMs = opts.pollMs || 1200;
    this.now = opts.now || Date.now;
    this.pricing = opts.pricing || null;
    this.timer = null;
    this.parsers = new Map();
    this.summaryReaders = new Map();
    this.sessionStates = [];
    this.lastEmitSig = '';
    this.lastEmitAt = 0;
    this._filesCache = { at: 0, files: [], scanned: false, ttl: 1500 };
  }

  setPricing(pricing) { this.pricing = pricing || null; }

  listTranscripts() {
    const now = this.now();
    const c = this._filesCache;
    if (c.scanned && now - c.at < (c.ttl || 1500)) return c.files;
    const out = [];
    for (const root of this.roots) {
      const brain = path.join(root, 'brain');
      if (!safeStat(brain)) continue;
      let entries;
      try { entries = fs.readdirSync(brain, { withFileTypes: true }); } catch (e) { continue; }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const logsDir = path.join(brain, ent.name, '.system_generated', 'logs');
        let picked = null;
        for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
          const p = path.join(logsDir, name);
          const st = safeStat(p);
          if (st && st.isFile()) { picked = { filePath: p, mtimeMs: st.mtimeMs, size: st.size }; break; }
        }
        if (!picked) continue;
        out.push({ root: root, conversationId: ent.name, filePath: picked.filePath, mtimeMs: picked.mtimeMs, size: picked.size });
      }
    }
    this._filesCache = { at: now, files: out, scanned: true, ttl: out.length ? 1200 : 5000 };
    return out;
  }

  probe() {
    const files = this.listTranscripts();
    const existing = this.roots.filter((r) => safeStat(r));
    return {
      available: files.length > 0 || existing.length > 0,
      status: existing.length ? 'available' : 'not-found',
      paths: this.roots.map((r) => path.join(r, 'brain')),
      sessionFiles: files.map((f) => f.filePath)
    };
  }

  info() {
    const pr = this.probe();
    return {
      id: this.id, displayName: this.displayName,
      status: pr.status, confidence: 'high',
      paths: pr.paths,
      capabilities: { sessions: true, liveProgress: 'poll', tools: true, todos: false, subagents: false, tokens: true, cost: true, approvals: 'event' },
      note: pr.status === 'not-found'
        ? '未发现 ~/.gemini/antigravity 会话数据；可通过 MOMO_ANTIGRAVITY_DIR 指定目录，或使用 /event 桥接'
        : '只读解析 ~/.gemini/antigravity 对话 transcript 与摘要库（旧版 .pb 会话不解析）'
    };
  }

  readerFor(root) {
    let r = this.summaryReaders.get(root);
    if (!r) {
      r = new AntigravitySummaryReader(path.join(root, 'conversation_summaries.db'));
      this.summaryReaders.set(root, r);
    }
    return r;
  }

  start() {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { /* keep alive */ } }, this.pollMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const r of this.summaryReaders.values()) { try { r.close(); } catch (e) { /* ignore */ } }
    this.summaryReaders.clear();
    this.parsers.clear();
    this.sessionStates = [];
    this.lastEmitSig = '';
    this._filesCache = { at: 0, files: [], scanned: false, ttl: 1500 };
  }

  tick() {
    const now = this.now();
    const files = this.listTranscripts();
    const summariesByRoot = new Map();
    const candidates = [];
    for (const f of files) {
      let summaries = summariesByRoot.get(f.root);
      if (summaries === undefined) {
        const reader = this.readerFor(f.root);
        const map = reader.read();
        summaries = map || null;
        summariesByRoot.set(f.root, summaries);
      }
      const meta = summaries ? summaries.get(f.conversationId) : null;
      const running = !!(meta && /RUNNING/i.test(meta.status || ''));
      const recent = now - f.mtimeMs < ACTIVE_WINDOW_MS;
      if (!running && !recent) continue;
      const lastAct = Math.max(f.mtimeMs, meta ? meta.lastModified : 0);
      candidates.push({ f: f, meta: meta, lastAct: lastAct });
    }
    candidates.sort((a, b) => b.lastAct - a.lastAct);
    const picked = candidates.slice(0, MAX_SESSIONS);
    const states = [];
    const seen = new Set();
    for (const c of picked) {
      const key = c.f.filePath;
      seen.add(key);
      let parser = this.parsers.get(key);
      if (!parser) {
        parser = new AntigravityTranscriptParser(key, c.f.conversationId, this.now);
        this.parsers.set(key, parser);
      } else {
        try { parser.poll(); } catch (e) { /* ignore */ }
      }
      const st = parser.getState(c.meta, { now: now, mtimeMs: c.f.mtimeMs }, (tokens, model) => estimateCost(tokens, model, this.pricing || { currency: 'CNY', models: {} }));
      states.push(st);
    }
    for (const key of Array.from(this.parsers.keys())) if (!seen.has(key)) this.parsers.delete(key);
    this.sessionStates = states;
    const sig = states.map((s) => [s.sessionKey, s.status, s.title, s.phaseLabel, s.phaseDetail, s.stepsCompleted, s.errorCount, s.lastActivityAt].join(':')).join('|');
    const active = states.some((s) => s.status === 'working' || s.status === 'awaiting_approval' || s.status === 'awaiting_input');
    if (sig !== this.lastEmitSig) {
      this.lastEmitSig = sig;
      this.lastEmitAt = now;
      this.emit('sessions', states);
    } else if (active && now - (this.lastEmitAt || 0) >= 1500) {
      this.lastEmitAt = now;
      this.emit('sessions', states);
    }
  }

  getSessions() { return this.sessionStates; }
}

module.exports = {
  AntigravityAdapter,
  AntigravityTranscriptParser,
  AntigravitySummaryReader,
  describeAntigravityTool,
  extractUserText,
  parseTimestamp,
  parseWorkspaceUris,
  getSqliteCtor
};
