/*
 * Codex CLI / 桌面版 Adapter
 * 监听 ~/.codex/sessions/**\/*.jsonl（可用 MOMO_CODEX_DIR 覆盖根目录）。
 * Codex 的 JSONL 事件格式随版本有差异，这里采用容错解析：
 * 同时兼容 {type, payload} 与直接事件对象，未知行会被安全跳过。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { describeTool, cleanText, summaryOfPrompt, isLongRunningTool, PENDING_STALL_MS, ABANDON_SETTLE_MS } = require('../../claude-watcher');
const { estimateCost } = require('../../pricing');

const TAIL_BYTES = 512 * 1024;
const MAX_LOGS = 30;
const LONG_TOOL_FACTOR = 4;
const LONG_TOOL_MIN_MS = 120000;

function readJsonLine(line) {
  try { return JSON.parse(line); } catch (e) { return null; }
}
function timestampOf(j, fallback) {
  const v = j && (j.timestamp || j.ts || (j.payload && j.payload.timestamp));
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string') { const n = Date.parse(v); if (isFinite(n)) return n; }
  return fallback || Date.now();
}
function safeStat(p) { try { return fs.statSync(p); } catch (e) { return null; } }

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => {
      if (typeof c === 'string') return c;
      if (c && typeof c === 'object') return c.text || c.input_text || c.output_text || '';
      return '';
    }).join(' ').trim();
  }
  if (content && typeof content === 'object') return content.text || JSON.stringify(content);
  return '';
}
function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch (e) { return { command: raw }; }
  }
  return {};
}

function describeCodexTool(name, input) {
  const n = String(name || '');
  if (n === 'shell' || n === 'local_shell' || n === 'exec_command' || n === 'container.exec') {
    return { label: '执行命令', detail: cleanText(input.cmd || input.command || input.description || '运行命令', 34) };
  }
  if (n === 'apply_patch') {
    const s = String(input.patch || input.input || '');
    const m = s.match(/\*\*\* (?:Update|Add|Delete) File: ([^\n]+)/);
    return { label: '编写代码', detail: cleanText(m ? m[1].split(/[\\/]/).pop() : '补丁修改', 28) };
  }
  if (n === 'web_search' || n === 'web_search_call') {
    return { label: '搜索资料', detail: cleanText(input.query || '', 30) };
  }
  return describeTool(n, input);
}

class CodexSessionParser {
  constructor(filePath, nowFn) {
    this.filePath = filePath;
    this.now = nowFn || Date.now;
    this.offset = 0;
    this.partial = '';
    this.reset();
    this.loadTail();
  }

  reset() {
    this.sessionId = '';
    this.cwd = '';
    this.promptText = '';
    this.promptStartedAt = 0;
    this.turnEnded = false;
    this.turnEndedAt = 0;
    this.pending = new Map();
    this.actions = [];
    this.logs = [];
    this.todos = [];
    this.subagents = [];
    this.stepsCompleted = 0;
    this.lastActivityAt = 0;
    this.lastEntryTs = 0;
    this.model = '';
    this.phaseLabel = '理解需求';
    this.phaseDetail = '';
    this.activity = 'thinking';
    this.tokens = { contextTokens: 0, contextWindow: null, inputTotal: 0, cacheReadTotal: 0, cacheWriteTotal: 0, outputTotal: 0 };
    this.tokenHistory = [];
    this.outputTokens = 0;
    this.errorCount = 0;
    this.lastError = null;
    this.lastAssistantText = '';
  }

  pushLog(t, text, kind) {
    this.logs.push({ t: t || this.now(), text: cleanText(text, 90), kind: kind || 'info' });
    if (this.logs.length > MAX_LOGS) this.logs = this.logs.slice(-MAX_LOGS);
  }

  loadTail() {
    const st = safeStat(this.filePath);
    if (!st) return;
    const start = Math.max(0, st.size - TAIL_BYTES);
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
    if (st.size < this.offset) { this.offset = 0; this.partial = ''; this.reset(); this.loadTail(); return true; }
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
      const j = readJsonLine(line);
      if (!j || typeof j !== 'object') continue;
      try { this.handle(j); } catch (e) { /* 容错：跳过异常事件 */ }
    }
  }

  setPrompt(text, ts) {
    this.promptText = text;
    this.promptStartedAt = ts || this.now();
    this.turnEnded = false;
    this.turnEndedAt = 0;
    this.pending.clear();
    this.actions = [];
    this.todos = [];
    this.subagents = [];
    this.stepsCompleted = 0;
    this.lastError = null;
    this.activity = 'thinking';
    this.phaseLabel = '理解需求';
    this.phaseDetail = summaryOfPrompt(text);
    this.lastAssistantText = '';
    this.pushLog(this.promptStartedAt, '开始任务：' + cleanText(text, 52), 'start');
  }

  startTool(id, name, input, ts) {
    if (!id) id = 'tool-' + (ts || this.now());
    if (this.pending.has(id)) return;
    const info = describeCodexTool(name, input);
    const action = {
      id: id, name: name || 'tool', label: info.label, detail: info.detail,
      input: input || {}, startedAt: ts || this.now(), status: 'running'
    };
    this.pending.set(id, action);
    this.actions.push(action);
    if (this.actions.length > 12) this.actions = this.actions.slice(-12);
    this.activity = 'tool';
    this.phaseLabel = info.label;
    this.phaseDetail = info.detail;
    this.turnEnded = false;
    this.pushLog(action.startedAt, action.label + (action.detail ? ' · ' + action.detail : ''), 'phase');
  }

  finishTool(id, output, isError, ts) {
    const action = id ? this.pending.get(id) : Array.from(this.pending.values()).pop();
    if (!action) return;
    const failed = !!isError;
    action.status = failed ? 'error' : 'done';
    action.endedAt = ts || this.now();
    this.pending.delete(action.id);
    this.stepsCompleted += 1;
    this.activity = 'thinking';
    if (this.pending.size === 0) { this.phaseLabel = '整理结果'; this.phaseDetail = '等待下一步'; }
    if (failed) {
      this.errorCount += 1;
      this.lastError = { t: action.endedAt, tool: action.name, label: action.label, detail: action.detail, message: cleanText(contentText(output) || '工具执行失败', 100) };
      this.pushLog(action.endedAt, action.label + ' 未成功 · ' + cleanText(this.lastError.message, 50), 'error');
    }
  }

  markDone(ts) {
    this.turnEnded = true;
    this.turnEndedAt = ts || this.now();
    this.activity = 'done';
    this.phaseLabel = '已完成';
    this.phaseDetail = this.lastAssistantText || '全部步骤已完成';
    this.pushLog(this.turnEndedAt, '任务完成 · 共执行 ' + this.stepsCompleted + ' 步', 'done');
  }

  handle(j) {
    const p = (j.payload && typeof j.payload === 'object') ? j.payload : j;
    const ts = timestampOf(j, this.now());
    if (ts > this.lastEntryTs) this.lastEntryTs = ts;
    if (ts > this.lastActivityAt) this.lastActivityAt = ts;
    const topType = String(j.type || '');
    const subType = String(p.type || '');

    if (topType === 'session_meta' || subType === 'session_meta' || j.session_id || p.id && p.cwd) {
      if (p.id) this.sessionId = String(p.id);
      if (p.cwd) this.cwd = String(p.cwd);
      if (p.model) this.model = String(p.model);
      else if (p.model_provider) this.model = String(p.model_provider);
    }
    if (p.cwd && !this.cwd) this.cwd = String(p.cwd);
    if (p.model && !this.model) this.model = String(p.model);

    // 用户消息
    if (subType === 'user_message' || (topType === 'response_item' && p.role === 'user') || topType === 'user_message') {
      const txt = contentText(p.message || p.content || p.text || p.message).trim();
      if (txt && !/^<[a-z][\w-]*>/.test(txt)) this.setPrompt(txt, ts);
      return;
    }
    // 推理 / 思考
    if (subType === 'reasoning' || subType === 'agent_reasoning' || p.type === 'reasoning') {
      if (this.pending.size === 0 && !this.turnEnded) { this.activity = 'thinking'; this.phaseLabel = '思考中'; this.phaseDetail = '正在分析下一步'; }
      return;
    }
    // 助手文字
    if (subType === 'agent_message' || subType === 'assistant_message' || (topType === 'response_item' && p.role === 'assistant' && p.type === 'message') || (p.role === 'assistant' && typeof p.content === 'string')) {
      const txt = contentText(p.message || p.content || p.text).trim();
      if (txt) {
        this.lastAssistantText = cleanText(txt, 60);
        if (this.pending.size === 0) { this.activity = 'replying'; this.phaseLabel = '组织回复'; this.phaseDetail = this.lastAssistantText; }
      }
      return;
    }
    // 工具调用
    if (subType === 'function_call' || subType === 'custom_tool_call' || subType === 'local_shell_call' || topType === 'function_call' || topType === 'custom_tool_call') {
      const id = p.call_id || p.id || p.tool_call_id || ('call-' + ts);
      const name = p.name || (subType === 'local_shell_call' ? 'local_shell' : 'tool');
      const input = parseArgs(p.arguments || p.input || p.action || p);
      this.startTool(id, name, input, ts);
      return;
    }
    if (subType === 'web_search_call' || topType === 'web_search_call') {
      const id = p.id || ('ws-' + ts);
      this.startTool(id, 'web_search', { query: p.query || (p.action && p.action.query) || '' }, ts);
      return;
    }
    // 工具结果
    if (subType === 'function_call_output' || subType === 'custom_tool_call_output' || subType === 'local_shell_call_output' || topType === 'function_call_output') {
      const id = p.call_id || p.id || p.tool_call_id;
      const out = p.output || p.result || p.content;
      let isErr = !!p.is_error;
      if (!isErr && typeof out === 'string' && /^(error:|failed|exit code [1-9])/i.test(out.trim())) isErr = true;
      this.finishTool(id, out, isErr, ts);
      return;
    }
    // 任务开始 / 完成
    if (subType === 'task_started' || topType === 'task_started') {
      if (!this.turnEnded) this.activity = 'thinking';
      return;
    }
    if (subType === 'task_complete' || subType === 'turn_complete' || topType === 'task_complete' || subType === 'turn.completed') {
      if (this.pending.size === 0) this.markDone(ts);
      return;
    }
    // Token 统计
    if (subType === 'token_count' || topType === 'token_count' || p.info) {
      const info = p.info || p;
      const usage = info.total_token_usage || info.last_token_usage || info.usage || info;
      if (usage && typeof usage === 'object') {
        const input = Number(usage.input_tokens) || 0;
        const cached = Number(usage.cached_input_tokens || usage.cache_read_input_tokens) || 0;
        const output = Number(usage.output_tokens) || 0;
        if (input || cached || output) {
          this.tokens.inputTotal = Math.max(this.tokens.inputTotal, input);
          this.tokens.cacheReadTotal = Math.max(this.tokens.cacheReadTotal, cached);
          this.tokens.outputTotal = Math.max(this.tokens.outputTotal, output);
          this.tokens.contextTokens = input + cached;
          this.tokenHistory.push(input + cached);
          if (this.tokenHistory.length > 24) this.tokenHistory = this.tokenHistory.slice(-24);
          this.outputTokens = output;
        }
      }
      return;
    }
  }

  getState(session, opts, estimateCostFn) {
    const now = (opts && opts.now) || this.now();
    const hasPrompt = !!this.promptText;
    const recent = now - (this.lastActivityAt || 0) < 3000;
    const pendingList = Array.from(this.pending.values());
    const current = pendingList.length ? pendingList[pendingList.length - 1] : null;
    let status = 'idle';
    if (hasPrompt) {
      if (this.turnEnded && !current) status = 'done';
      else if (recent || current || !this.turnEnded) status = 'working';
      else status = 'done';
    }
    let approval = null;
    let approvalHint = null;
    let stalled = false;
    const threshold = (opts && opts.approvalHeuristicMs) || 25000;
    const pendingStallMs = opts && typeof opts.pendingStallMs === 'number' ? opts.pendingStallMs : PENDING_STALL_MS;
    const abandonSettleMs = opts && typeof opts.abandonSettleMs === 'number' ? opts.abandonSettleMs : ABANDON_SETTLE_MS;
    const registryUpdatedAt = (session && session.updatedAt) || 0;
    const lastSeen = Math.max(this.lastActivityAt || 0, registryUpdatedAt);
    const silentForLastSeen = now - lastSeen;
    const stalledPending = !!(hasPrompt && current && silentForLastSeen >= pendingStallMs);
    // 陈旧会话自愈：未完成工具长时间无任何写入，达到上限后释放
    if (hasPrompt && !this.turnEnded && current && stalledPending && silentForLastSeen >= abandonSettleMs) {
      status = 'idle';
    }
    if (hasPrompt && status === 'working' && current) {
      if (stalledPending) {
        stalled = true;
      } else if (!(opts && opts.suppressHeuristic)) {
        const age = now - (current.startedAt || now);
        const silent = now - (this.lastActivityAt || now);
        const hintThreshold = isLongRunningTool(current.name)
          ? Math.max(threshold * LONG_TOOL_FACTOR, LONG_TOOL_MIN_MS)
          : threshold;
        if (age >= hintThreshold && silent >= hintThreshold) {
          approvalHint = {
            id: 'hint-codex-' + current.id,
            title: '可能等待确认：' + current.label,
            detail: current.detail || '',
            tool: current.name || '',
            since: current.startedAt || now,
            source: 'heuristic',
            confidence: 'low',
            advisory: true,
            kind: 'approval'
          };
        }
      }
    }
    let phaseLabel = this.phaseLabel || '理解需求';
    let phaseDetail = this.phaseDetail || '';
    if (status === 'working' && current) { phaseLabel = current.label; phaseDetail = current.detail; }
    else if (status === 'done') { phaseLabel = '已完成'; phaseDetail = this.lastAssistantText || '全部步骤已完成'; }
    const tokens = this.tokens;
    let cost = null;
    if (typeof estimateCostFn === 'function') { try { cost = estimateCostFn(tokens, this.model); } catch (e) { cost = null; } }
    const phases = this.actions.length
      ? this.actions.slice(-5).map((a) => ({
          label: a.label, detail: a.detail + (a.status === 'error' ? ' · 未成功' : ''), end: 100, icon: 'sparkles',
          state: a.status === 'error' ? 'error' : (a.status === 'running' && status !== 'done' ? 'active' : 'done')
        }))
      : (hasPrompt ? [{ label: status === 'done' ? '已完成' : phaseLabel, detail: phaseDetail || summaryOfPrompt(this.promptText), end: 100, icon: 'inbox', state: status === 'done' ? 'done' : 'active' }] : []);
    let phaseIndex = 0;
    for (let i = 0; i < phases.length; i++) { if (phases[i].state === 'active') { phaseIndex = i; break; } phaseIndex = i; }
    const files = [];
    for (let i = this.actions.length - 1; i >= 0; i--) {
      const a = this.actions[i];
      if (a.label === '编写代码' && a.detail && files.indexOf(a.detail) < 0) files.push(a.detail);
      if (files.length >= 6) break;
    }
    const cwd = this.cwd || (session && session.cwd) || '';
    const projectName = cwd ? path.basename(cwd.replace(/\\/g, '/')) : 'Codex 会话';
    const sid = this.sessionId || (session && session.sessionId) || path.basename(this.filePath, '.jsonl');
    const elapsedMs = hasPrompt ? Math.max(0, (status === 'done' && this.turnEndedAt ? this.turnEndedAt : now) - this.promptStartedAt) : 0;
    const done = status === 'done';
    return {
      source: 'agent', agentId: 'codex', agentLabel: 'Codex',
      sessionKey: 'codex:' + sid,
      taskId: hasPrompt ? 'codex-' + String(sid).slice(0, 8) : null,
      sessionId: sid, sessionName: session && session.name || 'Codex', cwd: cwd, projectName: projectName,
      model: this.model || '', title: cleanText(this.promptText || '', 58), shortTitle: summaryOfPrompt(this.promptText),
      category: projectName, intro: cleanText(this.promptText, 140),
      status: hasPrompt ? status : 'idle',
      activity: approval ? 'waiting' : this.activity,
      phaseLabel: phaseLabel, phaseDetail: phaseDetail,
      actionText: current ? (current.label + (current.detail ? ' · ' + current.detail : '')) : (phaseLabel + (phaseDetail ? ' · ' + phaseDetail : '')),
      progress: done && hasPrompt ? 100 : 0, progressKnown: done && hasPrompt,
      phaseIndex: phaseIndex, phases: phases,
      stepsCompleted: this.stepsCompleted, totalSteps: null, todos: [],
      subagents: this.subagents.slice(), outputs: files.map((f) => f + ' · 已修改'),
      logs: this.logs.slice(-26),
      startedAt: this.promptStartedAt, completedAt: this.turnEndedAt || 0,
      elapsedMs: elapsedMs, updatedAt: now,
      lastActivityAt: this.lastActivityAt || (session && session.updatedAt) || 0,
      contextTokens: tokens.contextTokens, outputTokens: tokens.outputTotal, currentTool: current ? { name: current.name, label: current.label, detail: current.detail } : null,
      tokens: Object.assign({}, tokens), tokenHistory: this.tokenHistory.slice(),
      errorCount: this.errorCount, lastError: this.lastError, cost: cost, approval: approval,
      approvalHint: approvalHint, stalled: stalled,
      confidence: approval ? (approval.confidence || 'high') : 'high',
      capabilities: { sessions: true, liveProgress: 'stream', tools: true, todos: false, subagents: false, tokens: true, cost: true, approvals: 'hint' }
    };
  }
}

class CodexAdapter extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.id = 'codex';
    this.displayName = 'Codex';
    this.rootDir = opts.codexDir || process.env.MOMO_CODEX_DIR || path.join(os.homedir(), '.codex');
    this.sessionsDir = path.join(this.rootDir, 'sessions');
    this.pollMs = opts.pollMs || 1000;
    this.now = opts.now || Date.now;
    this.pricing = opts.pricing || null;
    this.timer = null;
    this.parsers = new Map();
    this.sessionStates = [];
    this.lastEmitSig = '';
    this._filesCache = { at: 0, files: [], scanned: false, scannedAt: 0, ttl: 1500 };
  }

  setPricing(pricing) { this.pricing = pricing || null; }

  findSessionFiles() {
    const now = this.now();
    if (now - this._filesCache.at < (this._filesCache.ttl || 1500)) return this._filesCache.files;
    this._filesCache.at = now;
    const dir = this.sessionsDir;
    if (!safeStat(dir)) {
      this._filesCache.files = [];
      this._filesCache.ttl = 10000; // 目录不存在时低频重试，避免每 1.5 秒 stat 一次
      this._filesCache.scanned = true;
      this._filesCache.scannedAt = now;
      return [];
    }
    const out = [];
    const walk = (d, depth) => {
      if (depth > 5) return;
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
      for (const ent of entries) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full, depth + 1);
        else if (/\.jsonl$/i.test(ent.name)) {
          const st = safeStat(full);
          if (st) out.push({ filePath: full, mtimeMs: st.mtimeMs, size: st.size });
        }
      }
    };
    walk(dir, 0);
    const hasActive = out.some((f) => now - f.mtimeMs < 90 * 1000);
    this._filesCache.ttl = hasActive ? 1500 : 4000;
    this._filesCache.files = out;
    this._filesCache.scanned = true;
    this._filesCache.scannedAt = now;
    return out;
  }

  probe() {
    const files = this.findSessionFiles();
    const exists = !!safeStat(this.rootDir);
    const now = this.now();
    // 活跃：最近 90 秒内有写入；或最近 10 分钟内完成
    const active = files.filter((f) => now - f.mtimeMs < 10 * 60 * 1000).sort((a, b) => b.mtimeMs - a.mtimeMs);
    return {
      available: active.length > 0 || exists,
      status: active.length ? 'available' : (exists ? 'idle' : 'not-found'),
      paths: [this.sessionsDir],
      sessionFiles: active.slice(0, 6).map((f) => f.filePath)
    };
  }

  info() {
    const pr = this.probe();
    return {
      id: this.id, displayName: this.displayName, status: pr.status, confidence: 'medium',
      paths: pr.paths,
      capabilities: { sessions: true, liveProgress: 'poll', tools: true, todos: false, subagents: false, tokens: true, cost: true, approvals: 'hint' },
      note: pr.status === 'not-found' ? '未发现 ~/.codex/sessions，可通过 MOMO_CODEX_DIR 指定或使用 /event 桥接' : ''
    };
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
    this.parsers.clear();
    this.sessionStates = [];
  }

  tick() {
    const now = this.now();
    const pr = this.probe();
    const states = [];
    const seen = new Set();
    if (pr.available) {
      for (const f of pr.sessionFiles) {
        seen.add(f);
        let entry = this.parsers.get(f);
        if (!entry) {
          entry = new CodexSessionParser(f, this.now);
          this.parsers.set(f, entry);
        } else {
          try { entry.poll(); } catch (e) { /* ignore */ }
        }
        const st = entry.getState({ sessionId: path.basename(f, '.jsonl'), cwd: entry.cwd || '', name: 'Codex', updatedAt: safeStat(f) ? safeStat(f).mtimeMs : now }, { now: now, approvalHeuristicMs: this.approvalHeuristicMs }, (tokens, model) => estimateCost(tokens, model, this.pricing || { currency: 'CNY', models: {} }));
        states.push(st);
      }
    }
    for (const key of Array.from(this.parsers.keys())) {
      if (!seen.has(key)) this.parsers.delete(key);
    }
    this.sessionStates = states;
    const sig = states.map((s) => [s.sessionKey, s.status, s.title, s.phaseLabel, s.phaseDetail, s.stepsCompleted, s.errorCount, s.approval && s.approval.id].join(':')).join('|');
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

module.exports = { CodexAdapter, CodexSessionParser };
