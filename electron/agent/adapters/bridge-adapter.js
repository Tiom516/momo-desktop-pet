/*
 * 通用事件桥接 Adapter：接收外部 Agent/扩展通过 POST /event 上报的统一事件。
 * 支持 agentId: workbuddy / doubao / antigravity / codex / custom 等任意工具。
 */
'use strict';

const EventEmitter = require('events');
const { describeTool } = require('../../claude-watcher');
const { estimateCost } = require('../../pricing');

const AGENT_LABELS = {
  claude: 'Claude', codex: 'Codex', workbuddy: 'WorkBuddy',
  doubao: '豆包', antigravity: 'Antigravity', custom: 'Agent'
};
function clean(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (!n || s.length <= n) return s;
  return s.slice(0, n - 1) + '…';
}

class BridgeAdapter extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.id = 'bridge';
    this.displayName = '外部桥接';
    this.now = opts.now || Date.now;
    this.pricing = opts.pricing || null;
    this.sessions = new Map();
    this.maxAgeMs = opts.maxAgeMs || 30 * 60 * 1000;
  }

  setPricing(pricing) { this.pricing = pricing || null; }

  info() {
    return {
      id: this.id, displayName: this.displayName, status: 'available', confidence: 'high',
      paths: ['http://127.0.0.1:47321/event'],
      capabilities: { sessions: true, liveProgress: 'stream', tools: true, todos: true, subagents: true, tokens: true, cost: true, approvals: 'event' },
      note: '任意 Agent/浏览器扩展可 POST /event 上报统一事件'
    };
  }

  ensureSession(agentId, sessionId, payload) {
    const aid = String(agentId || 'custom');
    const sid = String(sessionId || 'default');
    const key = aid + ':' + sid;
    let st = this.sessions.get(key);
    const now = this.now();
    if (!st) {
      const label = AGENT_LABELS[aid] || aid;
      st = {
        source: 'agent', agentId: aid, agentLabel: label,
        sessionKey: key, taskId: key, sessionId: sid, sessionName: payload.sessionName || sid,
        cwd: payload.cwd || '', projectName: payload.project || payload.category || label,
        model: payload.model || '', title: '', shortTitle: '', category: payload.category || label, intro: '',
        status: 'idle', activity: 'thinking', phaseLabel: '等待任务', phaseDetail: '',
        actionText: '等待任务', progress: 0, progressKnown: false, phaseIndex: 0, phases: [],
        stepsCompleted: 0, totalSteps: null, todos: [], subagents: [], outputs: [], logs: [],
        startedAt: 0, completedAt: 0, elapsedMs: 0, updatedAt: now, lastActivityAt: now,
        contextTokens: 0, outputTokens: 0, currentTool: null,
        tokens: { contextTokens: 0, contextWindow: null, inputTotal: 0, cacheReadTotal: 0, cacheWriteTotal: 0, outputTotal: 0 },
        tokenHistory: [], errorCount: 0, lastError: null, cost: null, approval: null,
        pending: {}, confidence: 'high',
        capabilities: { sessions: true, liveProgress: 'stream', tools: true, todos: true, subagents: true, tokens: true, cost: true, approvals: 'event' },
        focusHint: null,
        _startedAtByPrompt: 0
      };
      this.sessions.set(key, st);
    }
    if (payload.project && payload.project !== st.projectName) st.projectName = clean(payload.project, 32);
    if (payload.category) st.category = clean(payload.category, 20);
    if (payload.cwd) st.cwd = String(payload.cwd);
    if (payload.model) st.model = String(payload.model);
    if (payload.windowTitle || payload.pid) st.focusHint = { titlePattern: payload.windowTitle || '', pid: payload.pid };
    return st;
  }

  addLog(st, text, kind, ts) {
    st.logs.push({ t: ts || this.now(), text: clean(text, 90), kind: kind || 'info' });
    if (st.logs.length > 26) st.logs = st.logs.slice(-26);
  }

  refreshDerived(st, now) {
    const total = st.todos.length;
    if (total > 0) {
      const done = st.todos.filter((t) => t.status === 'completed').length;
      st.progressKnown = true; st.progress = Math.round((done / total) * 100); st.totalSteps = total;
      st.phases = st.todos.map((t, i) => ({
        label: t.content || t.activeForm || ('步骤 ' + (i + 1)),
        detail: t.status === 'completed' ? '已完成' : (t.activeForm || ''),
        end: Math.round(((i + 1) / total) * 100),
        icon: ['inbox', 'layers', 'sparkles', 'pen', 'check'][i % 5],
        state: t.status === 'completed' ? 'done' : t.status === 'in_progress' ? (st.status === 'working' ? 'active' : 'paused') : 'pending'
      }));
      let pi = 0;
      for (let i = 0; i < st.phases.length; i++) { if (st.phases[i].state === 'active') { pi = i; break; } pi = i; }
      st.phaseIndex = pi;
    } else if (st.status === 'done') {
      st.progressKnown = true; st.progress = 100;
    } else {
      st.progressKnown = false; st.progress = 0; st.totalSteps = null;
      if (st.phases.length === 0) {
        st.phases = [{ label: st.phaseLabel, detail: st.phaseDetail || '', end: 100, icon: 'sparkles', state: st.status === 'done' ? 'done' : 'active' }];
      }
    }
    if (st.status === 'done') { st.progressKnown = true; st.progress = 100; st.completedAt = st.completedAt || now; }
    st.elapsedMs = st.startedAt ? Math.max(0, (st.status === 'done' && st.completedAt ? st.completedAt : now) - st.startedAt) : 0;
    st.actionText = st.phaseLabel + (st.phaseDetail ? ' · ' + st.phaseDetail : '');
    st.updatedAt = now;
    st.contextTokens = st.tokens.contextTokens;
    st.outputTokens = st.tokens.outputTotal;
    if (this.pricing) {
      try { st.cost = estimateCost(st.tokens, st.model, this.pricing); } catch (e) { /* ignore */ }
    }
  }

  ingest(ev) {
    if (!ev || typeof ev !== 'object') return null;
    const now = this.now();
    const ts = typeof ev.ts === 'number' ? ev.ts : now;
    const type = String(ev.type || '');
    const payload = (ev.payload && typeof ev.payload === 'object') ? ev.payload : ev;
    const st = this.ensureSession(ev.agentId, ev.sessionId, payload);
    st.lastActivityAt = now;
    const pending = st.pending;

    if (type === 'session.started' || type === 'prompt.submitted') {
      const txt = String(payload.title || payload.prompt || payload.text || st.title || '新的任务');
      st.title = clean(txt, 58);
      st.shortTitle = clean(txt, 18);
      st.intro = clean(txt, 140);
      st.startedAt = ts;
      st.completedAt = 0;
      st.status = 'working';
      st.activity = 'thinking';
      st.phaseLabel = '理解需求';
      st.phaseDetail = payload.detail ? clean(payload.detail, 40) : st.shortTitle;
      st.stepsCompleted = 0;
      st.todos = [];
      st.subagents = [];
      st.phases = [];
      st.logs = [];
      st.approval = null;
      st.errorCount = 0; st.lastError = null;
      st.pending = {};
      if (type === 'prompt.submitted') st.startedAt = ts;
      this.addLog(st, '开始任务：' + clean(txt, 52), 'start', now);
    } else if (type === 'agent.thinking') {
      st.status = 'working'; st.activity = 'thinking'; st.phaseLabel = '思考中';
      if (payload.detail) st.phaseDetail = clean(payload.detail, 40);
    } else if (type === 'agent.replying') {
      st.status = 'working'; st.activity = 'replying'; st.phaseLabel = '组织回复';
      if (payload.text) st.phaseDetail = clean(payload.text, 60);
    } else if (type === 'tool.started') {
      const info = describeTool(payload.name || 'tool', payload.input || payload);
      const id = String(payload.id || payload.toolUseId || ('t-' + now));
      const action = { id: id, name: payload.name || 'tool', label: payload.label || info.label, detail: payload.detail || info.detail, status: 'running', startedAt: ts };
      pending[id] = action;
      st.status = 'working'; st.activity = 'tool';
      st.phaseLabel = action.label; st.phaseDetail = action.detail;
      st.currentTool = { name: action.name, label: action.label, detail: action.detail, id: id };
      st.phases = st.phases.filter((p) => p.state !== 'active');
      st.phases.push({ label: action.label, detail: action.detail, end: 100, icon: 'sparkles', state: 'active' });
      st.phaseIndex = st.phases.length - 1;
      st.approval = null;
      this.addLog(st, action.label + (action.detail ? ' · ' + action.detail : ''), 'phase', now);
    } else if (type === 'tool.finished' || type === 'tool.failed') {
      const id = payload.id != null ? String(payload.id) : null;
      let action = id && pending[id] ? pending[id] : Object.values(pending).pop();
      if (action) {
        delete pending[action.id];
        st.stepsCompleted += 1;
        if (st.phases.length) {
          const last = st.phases[st.phases.length - 1];
          if (last.state === 'active') last.state = (type === 'tool.failed' || payload.error || payload.is_error) ? 'error' : 'done';
        }
      }
      const failed = type === 'tool.failed' || !!payload.error || !!payload.is_error;
      if (failed) {
        st.errorCount += 1;
        st.lastError = { t: now, tool: action ? action.name : '', label: action ? action.label : '工具', detail: action ? action.detail : '', message: clean(payload.error || payload.message || '工具执行失败', 100) };
        this.addLog(st, (action ? action.label : '工具') + ' 未成功 · ' + clean(st.lastError.message, 50), 'error', now);
      }
      st.currentTool = null;
      if (Object.keys(pending).length === 0 && st.status === 'working') {
        st.activity = 'thinking'; st.phaseLabel = '整理结果'; st.phaseDetail = '等待下一步';
      }
    } else if (type === 'todo.updated') {
      const list = Array.isArray(payload.todos) ? payload.todos : [];
      st.todos = list.map((t, i) => ({
        id: String(t.id != null ? t.id : (i + 1)),
        content: clean(t.content || t.subject || t.title || ('步骤 ' + (i + 1)), 40),
        activeForm: clean(t.activeForm || '', 30),
        status: t.status || 'pending'
      }));
    } else if (type === 'subagent.started') {
      st.subagents.push({ id: String(payload.id || payload.subagentId || ('sub-' + now)), name: clean(payload.name || payload.description || '子任务', 26), detail: clean(payload.detail || '', 40), status: 'running', startedAt: now });
      if (st.subagents.length > 8) st.subagents = st.subagents.slice(-8);
    } else if (type === 'subagent.finished') {
      const id = String(payload.id || payload.subagentId || '');
      const sb = st.subagents.filter((x) => x.id === id)[0] || st.subagents[st.subagents.length - 1];
      if (sb) { sb.status = payload.error ? 'error' : 'done'; sb.endedAt = now; }
    } else if (type === 'approval.requested') {
      st.status = 'awaiting_approval';
      st.activity = 'waiting';
      st.phaseLabel = '等待确认';
      st.phaseDetail = clean(payload.detail || payload.title || '等待用户确认', 60);
      st.approval = {
        id: String(payload.id || ('ap-' + now)),
        title: clean(payload.title || '等待确认', 60),
        detail: clean(payload.detail || '', 80),
        tool: clean(payload.tool || '', 24),
        since: ts,
        source: 'event',
        confidence: 'high'
      };
      this.addLog(st, '等待确认 · ' + st.approval.title, 'pause', now);
    } else if (type === 'approval.resolved') {
      st.approval = null;
      if (st.status === 'awaiting_approval' || st.status === 'awaiting_input') {
        st.status = 'working'; st.activity = 'tool';
        st.phaseLabel = payload.nextPhase || '继续执行';
        st.phaseDetail = payload.detail ? clean(payload.detail, 40) : '';
      }
      this.addLog(st, '用户已处理确认 · 继续执行', 'resume', now);
    } else if (type === 'input.waiting') {
      st.status = 'awaiting_input';
      st.activity = 'waiting';
      st.phaseLabel = '等待输入';
      st.phaseDetail = clean(payload.detail || payload.title || '等待用户输入', 60);
      st.approval = {
        id: String(payload.id || ('input-' + now)), title: clean(payload.title || '等待输入', 60),
        detail: clean(payload.detail || '', 80), tool: '', since: ts, source: 'event', confidence: 'high', kind: 'input'
      };
      this.addLog(st, '等待输入 · ' + st.phaseDetail, 'pause', now);
    } else if (type === 'turn.finished' || type === 'session.done') {
      st.status = 'done'; st.activity = 'done';
      st.phaseLabel = '已完成';
      st.phaseDetail = clean(payload.summary || payload.text || '全部步骤已完成', 60);
      st.approval = null;
      st.completedAt = now;
      st.phases.forEach((p) => { if (p.state === 'active' || p.state === 'paused') p.state = 'done'; });
      this.addLog(st, '任务完成' + (payload.summary ? ' · ' + clean(payload.summary, 50) : ''), 'done', now);
    } else if (type === 'error') {
      st.errorCount += 1;
      st.lastError = { t: now, tool: payload.tool || '', label: '错误', detail: '', message: clean(payload.message || payload.error || '发生错误', 100) };
      st.status = payload.fatal === false ? st.status : 'error';
      st.activity = 'error';
      st.phaseLabel = '出错';
      st.phaseDetail = st.lastError.message;
      this.addLog(st, '错误 · ' + clean(st.lastError.message, 60), 'error', now);
    } else if (type === 'session.ended') {
      st.status = 'done';
      if (!st.completedAt) st.completedAt = now;
      this.addLog(st, '会话结束', 'done', now);
    } else if (type === 'state' || type === 'snapshot') {
      const s = (payload.state && typeof payload.state === 'object') ? payload.state : payload;
      const fields = ['title', 'shortTitle', 'status', 'phaseLabel', 'phaseDetail', 'category', 'project', 'model', 'cwd', 'progress', 'progressKnown', 'stepsCompleted', 'outputs', 'todos', 'subagents'];
      for (const f of fields) {
        if (s[f] !== undefined) {
          if (f === 'project') st.projectName = clean(s.project, 32);
          else if (f === 'progress') { st.progress = Number(s.progress) || 0; st.progressKnown = s.progressKnown !== false; }
          else if (f === 'todos' && Array.isArray(s.todos)) st.todos = s.todos;
          else if (f === 'subagents' && Array.isArray(s.subagents)) st.subagents = s.subagents;
          else if (f === 'outputs' && Array.isArray(s.outputs)) st.outputs = s.outputs;
          else if (f === 'title') { st.title = clean(s.title, 58); if (!st.shortTitle) st.shortTitle = clean(s.title, 18); }
          else if (f === 'progressKnown') { /* handled with progress */ }
          else st[f] = s[f];
        }
      }
      if (s.tokens && typeof s.tokens === 'object') {
        st.tokens.inputTotal = Number(s.tokens.inputTotal) || st.tokens.inputTotal;
        st.tokens.cacheReadTotal = Number(s.tokens.cacheReadTotal) || st.tokens.cacheReadTotal;
        st.tokens.cacheWriteTotal = Number(s.tokens.cacheWriteTotal) || st.tokens.cacheWriteTotal;
        st.tokens.outputTotal = Number(s.tokens.outputTotal) || st.tokens.outputTotal;
        st.tokens.contextTokens = Number(s.tokens.contextTokens) || st.tokens.contextTokens;
      }
      if (!st.startedAt) st.startedAt = now;
      if (s.status === 'done') { st.completedAt = now; st.approval = null; }
      if (s.approval) st.approval = s.approval;
    } else {
      // 未知事件：只更新时间，不破坏状态
    }
    if (st.todos.length > 0) {
      const activeTodo = st.todos.filter((t) => t.status === 'in_progress')[0];
      if (activeTodo && activeTodo.activeForm && st.status === 'working' && !st.currentTool) st.phaseDetail = activeTodo.activeForm;
    }
    if (st.status === 'working' && st.phaseLabel === '理解需求') st.phaseDetail = st.phaseDetail || st.shortTitle;
    this.refreshDerived(st, now);
    this.emitUpdate();
    return st;
  }

  emitUpdate() {
    this.emit('sessions', this.getSessions());
  }

  getSessions() {
    const now = this.now();
    const out = [];
    for (const [key, st] of this.sessions) {
      // 长时间无更新的桥接会话自动清理（保留 awaiting 等待状态 60 分钟）
      const limit = (st.status === 'awaiting_approval' || st.status === 'awaiting_input') ? 60 * 60 * 1000 : this.maxAgeMs;
      if (now - (st.lastActivityAt || 0) > limit) { this.sessions.delete(key); continue; }
      out.push(st);
    }
    return out;
  }

  start() { /* 事件驱动，无需定时器 */ }
  stop() { this.sessions.clear(); }
}

module.exports = { BridgeAdapter, AGENT_LABELS };
