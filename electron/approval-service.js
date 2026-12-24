/*
 * MOMO 桌宠 · 审批请求服务
 * - 接收 Hook 桥接创建的审批请求，维护生命周期：pending → decided / expired / cancelled
 * - 风险分级（low / medium / high），高风险需要二次确认
 * - 决策分发：Hook 长轮询得到的决策、桌宠/工作台 IPC 决策统一走 decide()
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');

const HIGH_RISK_PATTERNS = [
  { re: /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-rf|-fr)\b/i, reason: '递归强制删除' },
  { re: /\b(del|erase)\s+\/[sq]\b/i, reason: '批量删除文件' },
  { re: /\b(rmdir|rd)\s+\/s\b/i, reason: '递归删除目录' },
  { re: /\bformat\s+[a-z]:/i, reason: '格式化磁盘' },
  { re: /\bdiskpart\b/i, reason: '磁盘分区操作' },
  { re: /\bmkfs(\.|\s)/i, reason: '格式化文件系统' },
  { re: /\bdd\s+if=/i, reason: '底层磁盘写入' },
  { re: /\breg\s+(add|delete|import)\b/i, reason: '修改系统注册表' },
  { re: /\bregedit\b/i, reason: '修改系统注册表' },
  { re: /\bbcdedit\b/i, reason: '修改启动配置' },
  { re: /\bshutdown\b/i, reason: '关机/重启系统' },
  { re: /\b(restart-computer|stop-computer)\b/i, reason: '关机/重启系统' },
  { re: /\b(taskkill)\b[^\n]*\/f/i, reason: '强制结束进程' },
  { re: /\b(sudo|runas)\b/i, reason: '提权执行' },
  { re: /\bset-executionpolicy\b/i, reason: '修改脚本执行策略' },
  { re: /\bgit\s+push\b[^\n]*(--force|-f)(\s|$)/i, reason: '强制推送远程仓库' },
  { re: /\b(curl|wget|iwr|invoke-webrequest)\b[^\n|]*\|\s*(sh|bash|iex|powershell|cmd)\b/i, reason: '下载并直接执行远程脚本' },
  { re: /\bremove-item\b[^\n]*-(recurse|force)/i, reason: '递归强制删除' },
  { re: /\bchmod\s+(-r\s+)?777\b/i, reason: '放宽文件权限' }
];

const LOW_RISK_TOOLS = /^(Read|Glob|Grep|LS|WebSearch|WebFetch|TodoWrite|TaskCreate|TaskUpdate|TaskGet|TaskList|NotebookRead|BashOutput|ListMcpResourcesTool)$/i;
const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit|ApplyPatch|Patch)$/i;

function clean(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function basename(p) {
  return String(p || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
}

function classifyRisk(tool, input) {
  const name = String(tool || '');
  const p = (input && typeof input === 'object') ? input : {};
  if (name === 'Bash' || name === 'bash' || name === 'Shell' || name === 'shell') {
    const cmd = String(p.command || '');
    const reasons = [];
    for (const it of HIGH_RISK_PATTERNS) {
      if (it.re.test(cmd) && reasons.indexOf(it.reason) < 0) reasons.push(it.reason);
    }
    if (reasons.length) return { riskLevel: 'high', riskReasons: reasons };
    return { riskLevel: 'medium', riskReasons: [] };
  }
  if (LOW_RISK_TOOLS.test(name)) {
    if (name === 'WebFetch') return { riskLevel: 'low', riskReasons: ['访问外部网络'] };
    return { riskLevel: 'low', riskReasons: [] };
  }
  if (EDIT_TOOLS.test(name)) {
    const file = String(p.file_path || p.path || p.notebook_path || '');
    return { riskLevel: 'medium', riskReasons: ['修改文件：' + (basename(file) || '未知文件')] };
  }
  if (/^(Task|Agent|Subagent)$/i.test(name)) return { riskLevel: 'medium', riskReasons: ['启动子代理'] };
  if (/^mcp__/i.test(name)) return { riskLevel: 'medium', riskReasons: ['调用扩展工具'] };
  return { riskLevel: 'medium', riskReasons: [] };
}

function describeApproval(tool, input) {
  const name = String(tool || 'tool');
  const p = (input && typeof input === 'object') ? input : {};
  if (name === 'Bash' || name === 'bash' || name === 'Shell' || name === 'shell') {
    const cmd = String(p.command || '');
    const desc = p.description ? String(p.description) : '';
    return {
      title: '允许执行命令',
      detail: clean(desc || cmd, 80),
      summary: clean(cmd || desc, 300)
    };
  }
  if (EDIT_TOOLS.test(name)) {
    const file = String(p.file_path || p.path || p.notebook_path || '');
    return { title: '允许' + (/^Write$/i.test(name) ? '写入' : '编辑') + '文件', detail: basename(file) || clean(file, 60), summary: clean(file, 300) };
  }
  if (/^(Read|Glob|Grep)$/i.test(name)) {
    const target = p.file_path || p.path || p.pattern || '';
    return { title: '允许读取', detail: clean(target, 60), summary: clean(String(target), 300) };
  }
  if (name === 'WebFetch') return { title: '允许访问网页', detail: clean(p.url || '', 60), summary: clean(p.url || '', 300) };
  if (/^(Task|Agent|Subagent)$/i.test(name)) return { title: '允许启动子任务', detail: clean(p.description || p.subagent_type || '', 60), summary: clean(p.description || p.prompt || '', 300) };
  return { title: '允许调用工具', detail: clean(name, 40), summary: clean(name + ' ' + JSON.stringify(p || {}), 300) };
}

function makeId(now) {
  return 'ap-' + (now || Date.now()).toString(36) + '-' + crypto.randomBytes(4).toString('hex');
}

class ApprovalService extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : () => ({ approval: {} });
    this.now = opts.now || Date.now;
    this.historyPath = opts.historyPath || null;
    this.pending = new Map();
    this.waiters = new Map();   // id -> [{ resolve }]
    this.settled = new Map();   // id -> { decision, reason, at }
    this.history = [];
    this._load();
  }

  _cfg() {
    const s = this.getSettings() || {};
    const a = s.approval || {};
    return {
      timeoutSec: Math.max(5, Math.min(120, Number(a.timeoutSec) || 25)),
      highRiskMode: a.highRiskMode === 'jump' ? 'jump' : 'confirm',
      heuristicSec: Math.max(5, Number(a.heuristicSec) || 25)
    };
  }

  _load() {
    if (!this.historyPath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      if (raw && Array.isArray(raw.history)) this.history = raw.history.slice(-200);
    } catch (e) { /* ignore */ }
  }

  _save() {
    if (!this.historyPath) return;
    try {
      fs.mkdirSync(path.dirname(this.historyPath), { recursive: true });
      const tmp = this.historyPath + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify({ history: this.history.slice(-200) }), 'utf8');
      fs.renameSync(tmp, this.historyPath);
    } catch (e) { /* ignore */ }
  }

  _settle(id, result) {
    this.settled.set(id, Object.assign({ at: this.now() }, result));
    if (this.settled.size > 200) {
      const oldest = Array.from(this.settled.keys()).slice(0, 50);
      for (const k of oldest) this.settled.delete(k);
    }
    const list = this.waiters.get(id) || [];
    this.waiters.delete(id);
    for (const w of list) {
      try { w.resolve(result); } catch (e) { /* ignore */ }
    }
  }

  createRequest(payload) {
    payload = payload || {};
    const now = this.now();
    const cfg = this._cfg();
    const agentId = String(payload.agentId || 'claude');
    const sessionId = String(payload.sessionId || payload.session_id || '');
    const sessionKey = String(payload.sessionKey || (agentId === 'claude' && sessionId ? 'claude:' + sessionId : (agentId + ':' + (sessionId || 'default'))));
    const tool = String(payload.tool || payload.tool_name || 'tool');
    const input = payload.input && typeof payload.input === 'object' ? payload.input : (typeof payload.input === 'string' ? { raw: payload.input } : {});
    if (payload.id && this.pending.has(String(payload.id))) return this.pending.get(String(payload.id));
    const risk = classifyRisk(tool, input);
    const desc = describeApproval(tool, input);
    let inputText = '';
    try { inputText = JSON.stringify(input); } catch (e) { inputText = String(input); }
    const timeoutSec = Math.max(5, Math.min(120, Number(payload.timeoutSec) || cfg.timeoutSec));
    const request = {
      id: String(payload.id || makeId(now)),
      agentId: agentId,
      agentLabel: String(payload.agentLabel || (agentId === 'claude' ? 'Claude' : agentId)),
      sessionId: sessionId || null,
      sessionKey: sessionKey,
      tool: tool,
      input: input,
      inputText: inputText.slice(0, 4000),
      cwd: String(payload.cwd || ''),
      title: desc.title,
      detail: desc.detail,
      summary: desc.summary,
      riskLevel: risk.riskLevel,
      riskReasons: risk.riskReasons,
      canDecide: true,
      source: String(payload.source || 'hook'),
      event: String(payload.event || ''),
      toolUseId: String(payload.toolUseId || payload.tool_use_id || ''),
      createdAt: now,
      expiresAt: now + timeoutSec * 1000,
      status: 'pending'
    };
    this.pending.set(request.id, request);
    const timer = setTimeout(() => { try { this.expire(request.id, 'timeout'); } catch (e) { /* ignore */ } }, timeoutSec * 1000);
    if (timer.unref) timer.unref();
    request._timer = timer;
    this.emit('request', request);
    this.emit('update', this.listPending());
    return request;
  }

  waitForDecision(id) {
    const st = this.settled.get(String(id));
    if (st) return Promise.resolve({ decision: st.decision, reason: st.reason, requestId: String(id) });
    const req = this.pending.get(String(id));
    if (!req) return Promise.resolve({ decision: 'ask', reason: '请求已失效', requestId: String(id) });
    return new Promise((resolve) => {
      const list = this.waiters.get(req.id) || [];
      list.push({ resolve });
      this.waiters.set(req.id, list);
    });
  }

  listPending() {
    return Array.from(this.pending.values()).map((r) => this._public(r));
  }

  _public(r) {
    return {
      id: r.id, agentId: r.agentId, agentLabel: r.agentLabel,
      sessionId: r.sessionId, sessionKey: r.sessionKey,
      tool: r.tool, cwd: r.cwd, title: r.title, detail: r.detail, summary: r.summary,
      riskLevel: r.riskLevel, riskReasons: r.riskReasons, canDecide: r.canDecide,
      source: r.source, createdAt: r.createdAt, expiresAt: r.expiresAt, status: r.status,
      inputText: r.inputText
    };
  }

  getRequest(id) {
    const r = this.pending.get(String(id));
    return r ? this._public(r) : null;
  }

  decide(id, decision, opts) {
    opts = opts || {};
    id = String(id || '');
    const req = this.pending.get(id);
    if (!req) {
      return { ok: false, error: 'NOT_PENDING' };
    }
    const now = this.now();
    if (now >= req.expiresAt) {
      this.expire(id, 'timeout');
      return { ok: false, error: 'EXPIRED' };
    }
    const dec = decision === 'deny' ? 'deny' : (decision === 'allow' ? 'allow' : null);
    if (!dec) return { ok: false, error: 'INVALID_DECISION' };
    const cfg = this._cfg();
    if (dec === 'allow' && req.riskLevel === 'high') {
      if (cfg.highRiskMode === 'jump') return { ok: false, error: 'HIGH_RISK_JUMP_ONLY' };
      if (!opts.confirmed) return { ok: false, error: 'HIGH_RISK_CONFIRM_REQUIRED', request: this._public(req) };
    }
    if (req._timer) clearTimeout(req._timer);
    req.status = dec === 'allow' ? 'allowed' : 'denied';
    req.decidedAt = now;
    this.pending.delete(id);
    const reason = dec === 'allow' ? (opts.reason || '用户已允许') : (opts.reason || '用户已拒绝');
    const entry = {
      id: req.id, ts: req.createdAt, decidedAt: now, latencyMs: Math.max(0, now - req.createdAt),
      agentId: req.agentId, sessionId: req.sessionId, sessionKey: req.sessionKey,
      tool: req.tool, title: req.title, summary: req.summary, cwd: req.cwd,
      riskLevel: req.riskLevel, riskReasons: req.riskReasons,
      decision: dec, reason: reason, status: req.status, source: req.source
    };
    this.history.push(entry);
    if (this.history.length > 200) this.history = this.history.slice(-200);
    this._save();
    this._settle(id, { decision: dec, reason: reason, requestId: id });
    const result = { ok: true, request: this._public(Object.assign({}, req, { status: req.status })), decision: dec };
    this.emit('decision', { request: req, decision: dec, entry: entry });
    this.emit('update', this.listPending());
    return result;
  }

  expire(id, reason) {
    id = String(id || '');
    const req = this.pending.get(id);
    if (!req) return null;
    if (req._timer) clearTimeout(req._timer);
    this.pending.delete(id);
    req.status = reason === 'cancelled' ? 'cancelled' : 'expired';
    const entry = {
      id: req.id, ts: req.createdAt, decidedAt: this.now(), latencyMs: Math.max(0, this.now() - req.createdAt),
      agentId: req.agentId, sessionId: req.sessionId, sessionKey: req.sessionKey,
      tool: req.tool, title: req.title, summary: req.summary, cwd: req.cwd,
      riskLevel: req.riskLevel, riskReasons: req.riskReasons,
      decision: 'expired', reason: reason === 'cancelled' ? '会话取消' : '等待超时，已回原窗口处理', status: req.status, source: req.source
    };
    this.history.push(entry);
    if (this.history.length > 200) this.history = this.history.slice(-200);
    this._save();
    const reasonText = reason === 'cancelled' ? '请求已取消' : '等待超时，请在原窗口处理';
    this._settle(id, { decision: 'ask', reason: reasonText, requestId: id });
    this.emit('expire', { request: req, reason: reason, entry: entry });
    this.emit('update', this.listPending());
    return entry;
  }

  cancelForSession(sessionKey) {
    let n = 0;
    for (const [id, req] of Array.from(this.pending.entries())) {
      if (sessionKey && req.sessionKey === sessionKey) {
        this.expire(id, 'cancelled');
        n++;
      }
    }
    return n;
  }

  getHistory(limit) {
    const arr = this.history.slice();
    return limit ? arr.slice(-limit).reverse() : arr.reverse();
  }

  getState() {
    return {
      pending: this.listPending(),
      history: this.getHistory(20),
      settings: this._cfg()
    };
  }
}

module.exports = { ApprovalService, classifyRisk, describeApproval, HIGH_RISK_PATTERNS };
