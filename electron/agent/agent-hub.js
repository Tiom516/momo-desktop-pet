/*
 * MOMO 桌宠 · 多 Agent 中枢
 * 聚合 Claude / Codex / WorkBuddy / 通用桥接（豆包、Antigravity、自定义）等 Adapter，
 * 维护多会话列表、置顶/跟随、等待审批列表，并输出与旧版兼容的 active state。
 */
'use strict';

const EventEmitter = require('events');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { ClaudeWatcher } = require('../claude-watcher');
const { loadPricing, estimateCost } = require('../pricing');
const { CodexAdapter } = require('./adapters/codex-adapter');
const { WorkBuddyAdapter } = require('./adapters/workbuddy-adapter');
const { BridgeAdapter } = require('./adapters/bridge-adapter');
const { createDoubaoAdapter } = require('./adapters/probe-adapters');
const { AntigravityAdapter } = require('./adapters/antigravity-adapter');

function isAwaiting(s) {
  return s && (s.status === 'awaiting_approval' || s.status === 'awaiting_input');
}
// 仅真实 Hook / 桥接事件（高置信度）的等待才算审批；启发式低置信度状态一律按弱提示处理
function isHeuristicAwaiting(s) {
  return !!(isAwaiting(s) && s.approval && s.approval.confidence === 'low');
}
function isConfirmedAwaiting(s) {
  return !!(isAwaiting(s) && !isHeuristicAwaiting(s));
}
const ACTIVE_STALE_MS = 60 * 1000; // 活跃会话多久无新写入后可被更活跃的会话替代
function statusScore(s) {
  if (!s) return 0;
  if (s.status === 'awaiting_approval') return isHeuristicAwaiting(s) ? 70 : 100;
  if (s.status === 'awaiting_input') return isHeuristicAwaiting(s) ? 65 : 90;
  if (s.status === 'working') return s.stalled ? 55 : 80;
  if (s.status === 'paused') return 50;
  if (s.status === 'error') return 40;
  if (s.status === 'done') return 30;
  return 10;
}
function clean(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

class AgentHub extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.now = opts.now || Date.now;
    const userDataPath = opts.userDataPath || path.join(os.homedir(), 'AppData', 'Roaming', 'momo-desktop-pet');
    this.pricing = opts.pricing || loadPricing(opts.pricingPath || path.join(userDataPath, 'model-pricing.json'));
    this.getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : () => null;

    this.claudeWatcher = opts.claudeWatcher || new ClaudeWatcher({
      claudeDir: opts.claudeDir,
      pollMs: opts.claudePollMs || 500,
      pricing: this.pricing,
      approvalHeuristicMs: opts.approvalHeuristicMs
    });
    this.codexAdapter = opts.codexAdapter || new CodexAdapter({ codexDir: opts.codexDir, pricing: this.pricing, pollMs: opts.codexPollMs || 1000 });
    this.workbuddyAdapter = opts.workbuddyAdapter || new WorkBuddyAdapter({ workspaceRoot: opts.workbuddyRoot, pollMs: opts.workbuddyPollMs || 2000 });
    this.bridgeAdapter = opts.bridgeAdapter || new BridgeAdapter({ pricing: this.pricing });

    this.antigravityAdapter = opts.antigravityAdapter || new AntigravityAdapter({
      antigravityDir: opts.antigravityDir,
      pollMs: opts.antigravityPollMs || 1200,
      pricing: this.pricing
    });
    this.doubaoProbe = createDoubaoAdapter({});

    this.adapters = [
      { id: 'claude', adapter: this.claudeWatcher, event: 'sessions', getter: () => this.claudeWatcher.getAllStates() },
      { id: 'codex', adapter: this.codexAdapter, event: 'sessions', getter: () => this.codexAdapter.getSessions() },
      { id: 'workbuddy', adapter: this.workbuddyAdapter, event: 'sessions', getter: () => this.workbuddyAdapter.getSessions() },
      { id: 'antigravity', adapter: this.antigravityAdapter, event: 'sessions', getter: () => this.antigravityAdapter.getSessions() },
      { id: 'bridge', adapter: this.bridgeAdapter, event: 'sessions', getter: () => this.bridgeAdapter.getSessions() }
    ];
    this.adapterStates = new Map();
    for (const a of this.adapters) this.adapterStates.set(a.id, new Map());

    this.approvalOverrides = new Map(); // claude sessionKey -> override
    this.sessions = [];
    this.activeKey = null;
    this.pinnedKey = null;
    this.currentActive = null;
    this.started = false;

    this.claudeWatcher.on('sessions', (states) => this.setAdapterStates('claude', states || []));
    this.claudeWatcher.on('state', (state) => {
      if (!state) return;
      if (!state.sessionId) { this.setAdapterStates('claude', this.claudeWatcher.getAllStates()); return; }
      const map = this.adapterStates.get('claude');
      if (state.sessionId) map.set(state.sessionKey || ('claude:' + state.sessionId), state);
      this.emitAll();
    });
    this.codexAdapter.on('sessions', (states) => this.setAdapterStates('codex', states || []));
    this.workbuddyAdapter.on('sessions', (states) => this.setAdapterStates('workbuddy', states || []));
    this.antigravityAdapter.on('sessions', (states) => this.setAdapterStates('antigravity', states || []));
    this.bridgeAdapter.on('sessions', (states) => this.setAdapterStates('bridge', states || []));
  }

  setPricing(pricing) {
    this.pricing = pricing || { currency: 'CNY', models: {} };
    this.claudeWatcher.setPricing(this.pricing);
    this.codexAdapter.setPricing(this.pricing);
    this.bridgeAdapter.setPricing(this.pricing);
    this.emitAll();
  }

  setAdapterStates(sourceId, states) {
    const map = new Map();
    for (let st of states) {
      if (!st) continue;
      if (sourceId === 'claude') {
        st.agentId = 'claude';
        st.agentLabel = 'Claude';
        st.source = 'claude';
        st.sessionKey = 'claude:' + st.sessionId;
      } else if (sourceId === 'codex') {
        st.agentId = 'codex';
        st.agentLabel = 'Codex';
        st.source = 'agent';
        st.sessionKey = 'codex:' + st.sessionId;
      } else if (sourceId === 'workbuddy') {
        st.agentId = 'workbuddy';
        st.agentLabel = 'WorkBuddy';
        st.source = 'agent';
        st.sessionKey = st.sessionKey || ('workbuddy:' + st.sessionId);
      } else if (sourceId === 'antigravity') {
        st.agentId = 'antigravity';
        st.agentLabel = 'Antigravity';
        st.source = 'agent';
        st.sessionKey = st.sessionKey || ('antigravity:' + st.sessionId);
      }
      const key = st.sessionKey || ((st.agentId || sourceId) + ':' + st.sessionId);
      if (st.source === 'claude' || sourceId === 'claude') {
        st = this.applyApprovalOverride(st);
      }
      if (st.tokens && !st.cost) {
        try { st.cost = estimateCost(st.tokens, st.model, this.pricing); } catch (e) { /* ignore */ }
      }
      map.set(key, st);
    }
    this.adapterStates.set(sourceId, map);
    this.emitAll();
  }

  applyApprovalOverride(state) {
    const key = state.sessionKey;
    const ov = this.approvalOverrides.get(key);
    if (!ov) return state;
    const now = this.now();
    if (now - ov.createdAt > 5 * 60 * 1000) { this.approvalOverrides.delete(key); return state; }
    if (state.status === 'done' || state.status === 'idle' || (state.lastActivityAt && state.lastActivityAt > ov.createdAt + 500)) {
      this.approvalOverrides.delete(key);
      return state;
    }
    const merged = Object.assign({}, state);
    merged.status = ov.kind === 'input' ? 'awaiting_input' : 'awaiting_approval';
    merged.activity = 'waiting';
    merged.phaseLabel = ov.kind === 'input' ? '等待输入' : '等待确认';
    merged.phaseDetail = ov.approval.title + (ov.approval.detail ? ' · ' + ov.approval.detail : '');
    merged.approval = ov.approval;
    merged.approvalHint = null;
    merged.stalled = false;
    merged.confidence = 'high';
    return merged;
  }

  emptyActive(now) {
    return {
      source: 'claude', agentId: null, agentLabel: '', sessionKey: null, taskId: null,
      sessionId: null, sessionName: '', cwd: '', projectName: '', model: '',
      title: '', shortTitle: '', category: '', intro: '',
      status: 'idle', activity: 'idle', phaseLabel: '等待任务', phaseDetail: '',
      actionText: '等待任务', progress: 0, progressKnown: false, phaseIndex: 0, phases: [],
      stepsCompleted: 0, totalSteps: null, todos: [], subagents: [], outputs: [], logs: [],
      startedAt: 0, completedAt: 0, elapsedMs: 0, updatedAt: now, lastActivityAt: 0,
      contextTokens: 0, outputTokens: 0, currentTool: null,
      tokens: { contextTokens: 0, contextWindow: null, inputTotal: 0, cacheReadTotal: 0, cacheWriteTotal: 0, outputTotal: 0 },
      tokenHistory: [], errorCount: 0, lastError: null,
      cost: { estimated: null, currency: this.pricing.currency || 'CNY', reason: '未配置模型单价' },
      approval: null, approvalHint: null, stalled: false, pendingApprovals: [], sessionCount: 0, pinnedSessionKey: null
    };
  }

  isAgentEnabled(agentId) {
    const s = this.getSettings && this.getSettings();
    if (!s || !s.agents) return true;
    const id = String(agentId || 'bridge');
    const cfg = s.agents[id] || (id === 'custom' || id === 'antigravity' || id === 'doubao' ? s.agents.bridge : null);
    if (!cfg) return true;
    return cfg.enabled !== false;
  }

  refresh() {
    this.syncAdapterActivity();
    this.emitAll();
  }

  // 按 agents.*.enabled 开关启停对应 Adapter 的轮询定时器：关闭的 Agent 不再读取文件/扫描工作区
  syncAdapterActivity() {
    const s = this.getSettings && this.getSettings();
    for (const a of this.adapters) {
      const adapter = a && a.adapter;
      if (!adapter || typeof adapter.start !== 'function' || typeof adapter.stop !== 'function') continue;
      const cfg = s && s.agents ? s.agents[a.id] : null;
      const enabled = !cfg || cfg.enabled !== false;
      if (enabled) {
        if (!adapter.timer) { try { adapter.start(); } catch (e) { /* keep others alive */ } }
      } else if (adapter.timer) {
        try { adapter.stop(); } catch (e) { /* ignore */ }
      }
    }
  }

  emitAll() {
    const now = this.now();
    const byKey = new Map();
    // 先放入普通 adapter，再用 claude 覆盖同名 key
    for (const sourceId of ['codex', 'workbuddy', 'antigravity', 'bridge']) {
      const map = this.adapterStates.get(sourceId) || new Map();
      for (const [k, st] of map) {
        if (byKey.has(k) && sourceId === 'bridge') continue;
        byKey.set(k, st);
      }
    }
    const claudeMap = this.adapterStates.get('claude') || new Map();
    for (const [k, raw] of claudeMap) {
      const st = this.applyApprovalOverride(raw);
      byKey.set(k, st);
    }
    const allSorted = Array.from(byKey.values()).sort((a, b) => {
      const d = statusScore(b) - statusScore(a);
      if (d !== 0) return d;
      return (b.lastActivityAt || b.updatedAt || 0) - (a.lastActivityAt || a.updatedAt || 0);
    });
    const list = allSorted.filter((s) => this.isAgentEnabled(s.agentId || s.source || 'bridge'));
    const enabledKeys = new Set(list.map((s) => s.sessionKey));

    if (this.pinnedKey && enabledKeys.has(this.pinnedKey)) {
      this.activeKey = this.pinnedKey;
    } else if (this.activeKey && enabledKeys.has(this.activeKey)) {
      const cur = byKey.get(this.activeKey);
      // 当前会话必须是确认等待、或有新鲜活动的进行中会话，才继续占用活跃位；陈旧会话让位给其它活跃会话
      const curConfirmed = isConfirmedAwaiting(cur);
      const curFresh = !!(cur && (now - (cur.lastActivityAt || 0)) < ACTIVE_STALE_MS);
      const curActive = !!(cur && (curConfirmed || (cur.status === 'working' && !cur.stalled && curFresh)));
      const otherActive = list.some((s) => s.sessionKey !== this.activeKey && (isConfirmedAwaiting(s) || (s.status === 'working' && !s.stalled)));
      if (!curActive && otherActive) {
        this.activeKey = null;
      }
    } else if (this.activeKey && !enabledKeys.has(this.activeKey)) {
      this.activeKey = null;
    }
    if (!this.activeKey || !enabledKeys.has(this.activeKey)) {
      // 优先跟随 ClaudeWatcher 按环境/粘性选出的当前会话（从某会话内启动时即该会话）
      const preferredKey = this.claudeWatcher && this.claudeWatcher.currentState ? this.claudeWatcher.currentState.sessionKey : null;
      const preferred = preferredKey && enabledKeys.has(preferredKey) ? byKey.get(preferredKey) : null;
      const urgent = list.filter((s) => isConfirmedAwaiting(s) || (s.status === 'working' && !s.stalled))[0];
      const chosen = (preferred && statusScore(preferred) >= 80) ? preferred : (urgent || list[0]);
      this.activeKey = chosen ? chosen.sessionKey : null;
    }
    const active = this.activeKey ? byKey.get(this.activeKey) : null;
    const pendingApprovals = list.filter(isConfirmedAwaiting).map((s) => ({
      sessionKey: s.sessionKey,
      agentId: s.agentId,
      agentLabel: s.agentLabel,
      sessionId: s.sessionId,
      title: s.shortTitle || s.title || s.agentLabel,
      approval: s.approval,
      status: s.status,
      phaseLabel: s.phaseLabel,
      phaseDetail: s.phaseDetail,
      since: (s.approval && s.approval.since) || s.updatedAt
    }));
    const activeOut = active ? Object.assign({}, active) : this.emptyActive(now);
    activeOut.sessionCount = list.length;
    activeOut.pendingApprovals = pendingApprovals;
    activeOut.pinnedSessionKey = this.pinnedKey || null;
    if (activeOut.tokens && !activeOut.cost) {
      try { activeOut.cost = estimateCost(activeOut.tokens, activeOut.model, this.pricing); } catch (e) { /* ignore */ }
    }
    if (isConfirmedAwaiting(activeOut) && activeOut.approval) {
      activeOut.phaseLabel = activeOut.approval.kind === 'input' || activeOut.status === 'awaiting_input' ? '等待输入' : '等待确认';
    }
    this.sessions = list;
    this.currentActive = activeOut;
    this.emit('update', { active: activeOut, sessions: list });
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.syncAdapterActivity();
    this.emitAll();
  }

  stop() {
    this.started = false;
    for (const a of this.adapters) {
      try { a.adapter.stop(); } catch (e) { /* ignore */ }
    }
  }

  getActiveState() {
    if (!this.currentActive) this.emitAll();
    return this.currentActive;
  }

  getSessions() {
    return this.sessions || [];
  }

  getSession(keyOrId) {
    if (!keyOrId) return null;
    const s = this.sessions.find((x) => x.sessionKey === keyOrId || x.sessionId === keyOrId);
    return s || null;
  }

  pinSession(keyOrId) {
    if (!keyOrId) { this.pinnedKey = null; this.emitAll(); return null; }
    const s = this.getSession(keyOrId);
    const key = s ? s.sessionKey : String(keyOrId);
    this.pinnedKey = key;
    this.activeKey = key;
    const claude = this.sessions.find((x) => x.sessionKey === key && x.agentId === 'claude');
    if (claude) {
      try { this.claudeWatcher.stickySessionId = claude.sessionId; } catch (e) { /* ignore */ }
    }
    this.emitAll();
    return this.currentActive;
  }

  focusInfo(keyOrId) {
    const s = this.getSession(keyOrId) || this.currentActive;
    if (!s) return null;
    const hint = s.focusHint || {};
    return {
      sessionKey: s.sessionKey || null,
      agentId: s.agentId || null,
      agentLabel: s.agentLabel || '',
      sessionId: s.sessionId || null,
      cwd: s.cwd || '',
      projectName: s.projectName || s.category || '',
      pid: hint.pid || s.pid || null,
      titlePattern: hint.titlePattern || s.projectName || s.category || s.agentLabel || ''
    };
  }

  ingestEvent(ev) {
    if (!ev || typeof ev !== 'object') return { ok: false, error: 'INVALID_EVENT' };
    const agentId = String(ev.agentId || 'custom');
    if (!this.isAgentEnabled(agentId)) return { ok: false, error: 'AGENT_DISABLED' };
    const now = this.now();
    if (agentId === 'claude' && /^approval\.|^input\.waiting$/.test(String(ev.type || ''))) {
      const sessionId = String(ev.sessionId || 'default');
      const key = 'claude:' + sessionId;
      const payload = (ev.payload && typeof ev.payload === 'object') ? ev.payload : ev;
      if (ev.type === 'approval.resolved') {
        this.approvalOverrides.delete(key);
        // 仅因审批事件临时创建的占位会话在审批结束后移除，避免残留“等待确认”
        const map = this.adapterStates.get('claude');
        if (map && map.has(key)) {
          const cur = map.get(key);
          if (cur && cur._approvalPlaceholder) map.delete(key);
        }
        this.emitAll();
        return { ok: true, handled: 'approval-override-cleared' };
      }
      const kind = ev.type === 'input.waiting' ? 'input' : 'approval';
      const approval = {
        id: String(payload.id || payload.approvalId || ((kind === 'input' ? 'input-' : 'ap-') + now)),
        title: clean(payload.title || (kind === 'input' ? '等待用户输入' : '等待用户确认'), 60),
        detail: clean(payload.detail || payload.message || '', 80),
        tool: clean(payload.tool || '', 24),
        since: typeof ev.ts === 'number' ? ev.ts : now,
        source: 'event',
        confidence: 'high',
        kind: kind
      };
      this.approvalOverrides.set(key, { approval: approval, kind: kind, createdAt: now });
      // 若 native Claude 会话尚未出现，构造占位会话以便提醒可见
      const claudeMap = this.adapterStates.get('claude');
      if (!claudeMap.has(key)) {
        const placeholder = this.emptyActive(now);
        placeholder.source = 'claude'; placeholder.agentId = 'claude'; placeholder.agentLabel = 'Claude';
        placeholder.sessionKey = key; placeholder.sessionId = sessionId;
        placeholder.taskId = null; placeholder.title = 'Claude · ' + approval.title;
        placeholder.shortTitle = approval.title; placeholder.status = kind === 'input' ? 'awaiting_input' : 'awaiting_approval';
        placeholder.approval = approval;
        placeholder._approvalPlaceholder = true;
        claudeMap.set(key, placeholder);
      }
      this.emitAll();
      return { ok: true, handled: 'approval-override' };
    }
    if (agentId === 'claude') {
      // Claude 原生会话由 ClaudeAdapter 负责；非审批事件忽略，避免重复状态
      return { ok: true, ignored: true };
    }
    const st = this.bridgeAdapter.ingest(ev);
    return { ok: !!st, sessionKey: st ? st.sessionKey : null, agentId: agentId, sessionId: st ? st.sessionId : null };
  }

  setForcedClaudeSession(id) {
    this.claudeWatcher.setForcedSession(id);
  }

  getAdaptersInfo() {
    const claudeDir = this.claudeWatcher.claudeDir;
    let claudeOk = false;
    try { fs.accessSync(claudeDir); claudeOk = true; } catch (e) { /* ignore */ }
    const claudeInfo = {
      id: 'claude', displayName: 'Claude', status: claudeOk ? 'available' : 'not-found', confidence: 'high',
      paths: [path.join(claudeDir, 'sessions'), path.join(claudeDir, 'projects')],
      capabilities: { sessions: true, liveProgress: 'stream', tools: true, todos: true, subagents: true, tokens: true, cost: true, approvals: 'event' },
      note: '直接监听 ~/.claude 会话注册表与 transcript；可配合可选 hooks 获取低延迟审批事件'
    };
    return [claudeInfo, this.codexAdapter.info(), this.workbuddyAdapter.info(), this.antigravityAdapter.info(), this.doubaoProbe.info(), this.bridgeAdapter.info()];
  }
}

module.exports = { AgentHub };
