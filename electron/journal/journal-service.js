/*
 * MOMO 桌宠 · 工作手账 · 服务门面（主进程使用；核心逻辑不依赖 Electron）
 *
 * - 查询聚合 DTO（getOverview / listSessions / getSession）
 * - 模板小结 / AI 复盘（复用 ai-service 的模型配置与密钥管理，按需触发并缓存）
 * - 导出（Markdown / JSON，默认脱敏）
 * - 清空索引 / 刷新 / 设置联动
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const { JournalStore } = require('./journal-store');
const { JournalIndexer, decodeProjectDirName } = require('./journal-indexer');
const {
  num, clean, basename, tokenSum, stripInternal, costOfModels
} = require('./journal-metrics');
const { loadPricing } = require('../pricing');
const exporter = require('./journal-export');

const RANGE_NAMES = { today: '今日', yesterday: '昨天', week: '本周', month: '本月', all: '全部', '7d': '近 7 天', '30d': '近 30 天', custom: '自定义' };
const VALID_RANGES = ['today', 'yesterday', 'week', 'month', 'all', '7d', '30d', 'custom'];
const AGENT_LABELS = { claude: 'Claude', codex: 'Codex', custom: '自定义 Agent', bridge: '桥接 Agent' };

function agentLabelOf(agent) {
  const a = String(agent || '');
  if (AGENT_LABELS[a]) return AGENT_LABELS[a];
  return a ? a.charAt(0).toUpperCase() + a.slice(1) : 'Agent';
}
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function fmtDate(ts) {
  const d = new Date(Number(ts) || 0);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function startOfDay(ts) {
  const d = new Date(Number(ts) || 0);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}
function addDays(ts, n) {
  const d = new Date(Number(ts) || 0);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 0, 0, 0, 0).getTime();
}
function endOfDay(ts) { return addDays(startOfDay(ts), 1) - 1; }
function parseDateInput(v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  const s = String(v == null ? '' : v).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime();
  if (s && isFinite(Number(s))) return Number(s);
  return null;
}
function round4(n) { return Math.round((Number(n) || 0) * 10000) / 10000; }

function fmtDurationZh(ms) {
  ms = Math.max(0, Number(ms) || 0);
  if (ms < 60000) return Math.max(1, Math.round(ms / 1000)) + ' 秒';
  const min = Math.floor(ms / 60000);
  if (min < 60) return min + ' 分钟';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h + ' 小时' + (m ? ' ' + m + ' 分钟' : '');
}
function fmtTokensZh(n) {
  n = Number(n) || 0;
  if (n >= 100000000) return (n / 100000000).toFixed(2).replace(/\.?0+$/, '') + ' 亿';
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
  return String(Math.round(n));
}
function sha1(s) { return crypto.createHash('sha1').update(String(s)).digest('hex'); }

function topModelOf(models) {
  let best = '';
  let bestTotal = -1;
  for (const model of Object.keys(models || {})) {
    if (model === 'unknown' || model === '<synthetic>') continue;
    const t = tokenSum(models[model]);
    if (t > bestTotal) { bestTotal = t; best = model; }
  }
  if (!best) {
    const keys = Object.keys(models || {}).filter((k) => k !== '<synthetic>');
    best = keys[0] || '';
  }
  return best;
}

function turnMatchesQuery(turn, q, proj) {
  const parts = [turn.prompt, turn.reply, proj.name, proj.cwd];
  const acts = turn.actions || {};
  for (const f of acts.filesChanged || []) parts.push(f.path);
  for (const c of acts.commands || []) parts.push(c.cmd, c.desc);
  for (const td of acts.todos || []) parts.push(td.content);
  for (const sb of acts.subagents || []) parts.push(sb.name);
  for (const s of acts.searches || []) parts.push(s.q, s.tool);
  for (const w of acts.web || []) parts.push(w.q, w.tool);
  for (const s of turn.steps || []) parts.push(s.tool, s.label, s.detail);
  for (const p of parts) {
    if (p && String(p).toLowerCase().indexOf(q) >= 0) return true;
  }
  return false;
}

function isExcludedProject(proj, excluded) {
  if (!excluded || !excluded.length) return false;
  const name = String(proj.name || '').toLowerCase();
  const cwd = String(proj.cwd || '').toLowerCase();
  for (const ex of excluded) {
    if (!ex) continue;
    if (name === ex || cwd === ex || cwd.indexOf(ex) === 0 || name.indexOf(ex) >= 0) return true;
  }
  return false;
}

const AI_SYSTEM_PROMPT = [
  '你是 MOMO，一只陪伴用户写代码的桌面宠物。下面给你的是用户这段时间使用 AI Agent 的「工作手账」统计摘要。',
  '请用中文写一段 150~250 字的复盘：',
  '1) 先概括用户主要问了什么、完成了哪些工作；',
  '2) 指出时间或 Token 主要花在哪里（例如工具耗时多、缓存命中低、失败调用多、某个项目占比高）；',
  '3) 给出 2~3 条具体可执行的建议。',
  '语气温暖、简洁、不说空话，不要编造摘要里没有的数据。只输出复盘正文，不要标题，不要 Markdown 列表符号以外的格式。'
].join('\n');

class JournalService extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.userDataDir = opts.userDataDir || process.cwd();
    this.store = opts.store || new JournalStore({ dir: path.join(this.userDataDir, 'journal') });
    this.pricingPath = opts.pricingPath || path.join(this.userDataDir, 'model-pricing.json');
    this.getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : function () { return {}; };
    this.aiService = opts.aiService || null;
    this.now = opts.now || Date.now;
    this.indexer = opts.indexer || new JournalIndexer({
      store: this.store,
      claudeDir: opts.claudeDir,
      codexDir: opts.codexDir,
      getSettings: this.getSettings,
      budgetMs: opts.budgetMs,
      initialDelayMs: opts.initialDelayMs,
      scanIntervalMs: opts.scanIntervalMs
    });
    this._initialized = false;
    this._summarizing = null;

    const forward = (kind) => (info) => {
      if (info && info.scanning && info.done != null && info.total != null && info.progress == null) {
        info = Object.assign({}, info, { progress: info.total ? info.done / info.total : 1 });
      }
      this.emit('update', Object.assign({ kind }, this.indexer.getStatus(), info || {}));
    };
    this.indexer.on('update', forward('update'));
    this.indexer.on('progress', (info) => {
      if (info && (info.scanning || info.idle || info.disabled)) {
        this.emit('update', Object.assign({ kind: 'progress' }, this.indexer.getStatus(), info));
      }
    });
    this.indexer.on('error', () => { /* 索引异常不向上抛出 */ });
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  init() {
    if (!this._initialized) {
      this.indexer.load();
      this._initialized = true;
    }
    return this;
  }

  start() { this.init(); this.indexer.start(); return this; }
  stop() { this.indexer.stop(); }
  refresh() { this.init(); return this.indexer.refresh(); }
  settingsChanged() { this.init(); this.indexer.settingsChanged(); }
  getFreshness() { return this.indexer.getStatus(); }

  clearAll() {
    this.init();
    this.indexer.clearAll();
    return { ok: true };
  }

  _journalSettings() {
    const s = this.getSettings() || {};
    return s.journal || {};
  }

  /* ------------------------------ 时间范围 ------------------------------ */

  resolveRange(params) {
    params = params || {};
    const now = this.now();
    const preset = VALID_RANGES.indexOf(params.range) >= 0 ? params.range : 'today';
    const todayStart = startOfDay(now);
    const todayEnd = endOfDay(now);
    let from, to, prev = null;
    if (preset === 'today') {
      from = todayStart; to = todayEnd;
      prev = { from: addDays(todayStart, -1), to: todayStart - 1 };
    } else if (preset === 'yesterday') {
      from = addDays(todayStart, -1); to = todayStart - 1;
      prev = { from: addDays(from, -1), to: from - 1 };
    } else if (preset === 'week') {
      const wd = (new Date(todayStart).getDay() + 6) % 7; // 周一为一周起点
      from = addDays(todayStart, -wd); to = todayEnd;
      prev = { from: addDays(from, -7), to: from - 1 };
    } else if (preset === 'month') {
      const d = new Date(todayStart);
      from = new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0).getTime(); to = todayEnd;
      prev = { from: new Date(d.getFullYear(), d.getMonth() - 1, 1, 0, 0, 0, 0).getTime(), to: from - 1 };
    } else if (preset === 'all') {
      from = 0; to = todayEnd; prev = null;
    } else if (preset === '7d' || preset === '30d') {
      const n = preset === '7d' ? 7 : 30;
      from = addDays(todayStart, -(n - 1)); to = todayEnd;
      prev = { from: addDays(from, -n), to: from - 1 };
    } else {
      let f = parseDateInput(params.from);
      let t = parseDateInput(params.to);
      if (f == null && t == null) { f = todayStart; t = todayStart; }
      else if (f == null) f = t;
      else if (t == null) t = f;
      if (f > t) { const tmp = f; f = t; t = tmp; }
      from = startOfDay(f); to = endOfDay(t);
      const span = to - from + 1;
      prev = { from: from - span, to: from - 1 };
    }
    return { preset, from, to, fromDate: from ? fmtDate(from) : '', toDate: fmtDate(to), prev, label: RANGE_NAMES[preset] };
  }

  normalizeFilters(params) {
    params = params || {};
    return {
      agent: params.agent ? String(params.agent) : 'all',
      project: params.project ? String(params.project) : 'all',
      q: params.q ? String(params.q).trim().slice(0, 120) : ''
    };
  }

  _projectOf(rec) {
    const p = rec.project || {};
    let name = p.name || basename(p.cwd) || '';
    if (!name && p.dirName) name = decodeProjectDirName(p.dirName);
    return { name: name || '未命名项目', cwd: p.cwd || '', dirName: p.dirName || '' };
  }

  /* ------------------------------ 聚合 ------------------------------ */

  _aggregate(range, filters, opts) {
    opts = opts || {};
    const promptLimit = opts.promptLimit != null ? opts.promptLimit : 60;
    const jset = this._journalSettings();
    const pricing = loadPricing(this.pricingPath);
    const currency = pricing.currency || 'CNY';
    const configured = !!(pricing.models && Object.keys(pricing.models).length);
    const excluded = (Array.isArray(jset.excludedProjects) ? jset.excludedProjects : []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
    const ignored = new Set(Array.isArray(jset.ignoredSessions) ? jset.ignoredSessions.map(String) : []);
    const agentFilter = filters.agent && filters.agent !== 'all' ? String(filters.agent) : '';
    const projectFilter = filters.project && filters.project !== 'all' ? String(filters.project) : '';
    const q = filters.q ? String(filters.q).trim().toLowerCase() : '';
    const from = range.from, to = range.to;

    const acc = {
      sessionKeys: new Set(), promptCount: 0, doneTurns: 0, openTurns: 0, abortedTurns: 0, failedSteps: 0,
      commands: 0, todosDone: 0, subagents: 0,
      activeMs: 0, apiMs: 0, toolMs: 0, waitMs: 0, wallMs: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 0, requests: 0 },
      daily: new Map(), hourly: Array.from({ length: 24 }, (_, h) => ({ hour: h, prompts: 0, doneTurns: 0, activeMs: 0, tokens: 0 })),
      byAgent: new Map(), byProject: new Map(), byModel: new Map(), tools: new Map(),
      files: new Map(), commandsList: [], todosList: [], subagentsList: [], prompts: []
    };
    const touchAgent = (id) => {
      let a = acc.byAgent.get(id);
      if (!a) { a = { agent: id, label: agentLabelOf(id), sessions: new Set(), prompts: 0, doneTurns: 0, activeMs: 0, tokens: 0 }; acc.byAgent.set(id, a); }
      return a;
    };
    const touchProject = (name) => {
      let p = acc.byProject.get(name);
      if (!p) { p = { name, sessions: new Set(), prompts: 0, doneTurns: 0, activeMs: 0, tokens: 0 }; acc.byProject.set(name, p); }
      return p;
    };
    const touchDaily = (date) => {
      let d = acc.daily.get(date);
      if (!d) { d = { date, prompts: 0, doneTurns: 0, activeMs: 0, waitMs: 0, tokens: 0, cost: 0, byAgent: {} }; acc.daily.set(date, d); }
      return d;
    };
    const touchModel = (model) => {
      let m = acc.byModel.get(model);
      if (!m) { m = { model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 }; acc.byModel.set(model, m); }
      return m;
    };
    const touchTool = (name, label, kind) => {
      let t = acc.tools.get(name);
      if (!t) { t = { name, label, kind, count: 0, errors: 0, totalMs: 0 }; acc.tools.set(name, t); }
      return t;
    };

    for (const rec of this.indexer.sessions.values()) {
      if (!rec || ignored.has(rec.key)) continue;
      if (agentFilter && rec.agent !== agentFilter) continue;
      const proj = this._projectOf(rec);
      if (projectFilter && proj.name !== projectFilter) continue;
      if (isExcludedProject(proj, excluded)) continue;
      for (const turn of rec.turns || []) {
        if (!turn || !turn.promptAt || turn.promptAt < from || turn.promptAt > to) continue;
        if (q && !turnMatchesQuery(turn, q, proj, rec)) continue;
        const tokens = turn.tokens || {};
        const tTotal = tokenSum(tokens);
        const date = fmtDate(turn.promptAt);
        const costInfo = costOfModels(turn.models || {}, pricing);
        const est = costInfo.estimated;

        acc.sessionKeys.add(rec.key);
        acc.promptCount++;
        if (turn.endReason === 'done') acc.doneTurns++;
        else if (turn.endReason === 'open') acc.openTurns++;
        else if (turn.endReason === 'aborted') acc.abortedTurns++;
        acc.failedSteps += num(turn.errors);
        acc.activeMs += num(turn.activeMs);
        acc.apiMs += num(turn.apiMs);
        acc.toolMs += num(turn.toolMs);
        acc.waitMs += num(turn.waitMs);
        acc.wallMs += num(turn.wallMs);
        acc.tokens.input += num(tokens.input);
        acc.tokens.output += num(tokens.output);
        acc.tokens.cacheRead += num(tokens.cacheRead);
        acc.tokens.cacheWrite += num(tokens.cacheWrite);
        acc.tokens.thinking += num(tokens.thinking);
        acc.tokens.total += tTotal;
        acc.tokens.requests += num(tokens.requests);

        const day = touchDaily(date);
        day.prompts++;
        if (turn.endReason === 'done') day.doneTurns++;
        day.activeMs += num(turn.activeMs);
        day.waitMs += num(turn.waitMs);
        day.tokens += tTotal;
        if (est != null) day.cost = round4(day.cost + est);
        const dayAgent = day.byAgent[rec.agent] || (day.byAgent[rec.agent] = { tokens: 0, activeMs: 0, prompts: 0 });
        dayAgent.tokens += tTotal; dayAgent.activeMs += num(turn.activeMs); dayAgent.prompts++;
        const hourBucket = acc.hourly[new Date(turn.promptAt).getHours()];
        hourBucket.prompts++; if (turn.endReason === 'done') hourBucket.doneTurns++;
        hourBucket.activeMs += num(turn.activeMs); hourBucket.tokens += tTotal;

        const ag = touchAgent(rec.agent);
        ag.sessions.add(rec.key); ag.prompts++; if (turn.endReason === 'done') ag.doneTurns++;
        ag.activeMs += num(turn.activeMs); ag.tokens += tTotal;
        const pj = touchProject(proj.name);
        pj.sessions.add(rec.key); pj.prompts++; if (turn.endReason === 'done') pj.doneTurns++;
        pj.activeMs += num(turn.activeMs); pj.tokens += tTotal;

        for (const model of Object.keys(turn.models || {})) {
          const src = turn.models[model] || {};
          const m = touchModel(model);
          m.input += num(src.input); m.output += num(src.output);
          m.cacheRead += num(src.cacheRead); m.cacheWrite += num(src.cacheWrite);
          m.requests += num(src.requests);
        }
        for (const s of turn.steps || []) {
          if (!s) continue;
          const tl = touchTool(s.tool || 'tool', s.label || '工具', s.kind || 'other');
          tl.count++;
          if (s.status === 'error') tl.errors++;
          tl.totalMs += num(s.ms);
        }

        const acts = turn.actions || {};
        for (const f of acts.filesChanged || []) {
          if (!f || !f.path) continue;
          let item = acc.files.get(f.path);
          if (!item) { item = { path: f.path, ops: [], add: 0, del: 0, count: 0, ts: 0, project: proj.name }; acc.files.set(f.path, item); }
          for (const op of f.ops || []) if (item.ops.indexOf(op) < 0) item.ops.push(op);
          item.add += num(f.add); item.del += num(f.del); item.count++;
          if (num(f.ts) > item.ts) item.ts = num(f.ts);
        }
        let cmdCount = 0;
        for (const c of acts.commands || []) {
          if (!c) continue;
          cmdCount++;
          acc.commandsList.push({
            cmd: c.cmd || '', desc: c.desc || '', status: c.status || 'unknown', ms: num(c.ms),
            ts: num(c.ts) || turn.promptAt, project: proj.name, sessionKey: rec.key, turnId: turn.id,
            agent: rec.agent, agentLabel: agentLabelOf(rec.agent)
          });
        }
        acc.commands += cmdCount;
        let todoDone = 0;
        for (const td of acts.todos || []) {
          if (td && td.status === 'completed') {
            todoDone++;
            acc.todosList.push({ content: td.content || '', project: proj.name, ts: turn.promptAt, sessionKey: rec.key, turnId: turn.id, agent: rec.agent, agentLabel: agentLabelOf(rec.agent) });
          }
        }
        acc.todosDone += todoDone;
        for (const sb of acts.subagents || []) {
          if (!sb) continue;
          acc.subagents++;
          acc.subagentsList.push({ name: sb.name || '子任务', status: sb.status || 'unknown', ms: num(sb.ms), project: proj.name, ts: turn.promptAt, sessionKey: rec.key, agent: rec.agent, agentLabel: agentLabelOf(rec.agent) });
        }

        if (promptLimit > 0) {
          acc.prompts.push({
            turnKey: rec.key + ':' + turn.id, sessionKey: rec.key, turnId: turn.id,
            agent: rec.agent, agentLabel: agentLabelOf(rec.agent), project: proj.name,
            promptAt: turn.promptAt, prompt: turn.prompt || '', promptRedacted: !!turn.promptRedacted,
            reply: turn.reply || '', endReason: turn.endReason || 'unknown', source: turn.source || '',
            activeMs: num(turn.activeMs), apiMs: num(turn.apiMs), toolMs: num(turn.toolMs),
            waitMs: num(turn.waitMs), wallMs: num(turn.wallMs),
            steps: num(turn._stepCount) || (turn.steps || []).length, errors: num(turn.errors),
            tokens: { input: num(tokens.input), output: num(tokens.output), cacheRead: num(tokens.cacheRead), cacheWrite: num(tokens.cacheWrite), total: tTotal, requests: num(tokens.requests) },
            cost: est, costCoverage: costInfo.totalTokens ? costInfo.coverage : 0, costConfigured: configured,
            filesChanged: (acts.filesChanged || []).length, todosDone: todoDone, commands: cmdCount,
            model: topModelOf(turn.models), models: Object.keys(turn.models || {}).filter((m) => m !== '<synthetic>')
          });
        }
      }
    }

    // 模型费用与整体费用
    const byModel = [];
    let costSum = 0;
    let costAny = false;
    let pricedTokens = 0;
    let totalForCost = 0;
    const unpriced = [];
    for (const m of acc.byModel.values()) {
      const mTokens = { input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite };
      const total = tokenSum(mTokens);
      const synthetic = m.model === '<synthetic>' || m.model === 'unknown';
      let est = null;
      if (!synthetic) {
        totalForCost += total;
        const info = costOfModels({ [m.model]: mTokens }, pricing);
        est = info.estimated;
        if (est != null) { costSum += est; costAny = true; pricedTokens += total; }
        else unpriced.push(m.model);
      }
      byModel.push({ model: m.model, tokens: Object.assign({}, mTokens, { total, requests: m.requests }), cost: est, priced: est != null });
    }
    byModel.sort((a, b) => b.tokens.total - a.tokens.total || String(a.model).localeCompare(String(b.model)));
    const hitDenom = acc.tokens.cacheRead + acc.tokens.cacheWrite + acc.tokens.input;

    const kpis = {
      sessions: acc.sessionKeys.size,
      prompts: acc.promptCount,
      doneTurns: acc.doneTurns,
      openTurns: acc.openTurns,
      abortedTurns: acc.abortedTurns,
      failedSteps: acc.failedSteps,
      filesChanged: acc.files.size,
      commands: acc.commands,
      todosDone: acc.todosDone,
      subagents: acc.subagents,
      activeMs: acc.activeMs,
      apiMs: acc.apiMs,
      toolMs: acc.toolMs,
      waitMs: acc.waitMs,
      wallMs: acc.wallMs,
      tokens: Object.assign({}, acc.tokens, { cacheHitRate: hitDenom > 0 ? Math.round((acc.tokens.cacheRead / hitDenom) * 1000) / 1000 : 0 }),
      cost: {
        estimated: costAny ? round4(costSum) : null,
        currency,
        coverage: totalForCost > 0 ? Math.round((pricedTokens / totalForCost) * 1000) / 1000 : 0,
        pricedTokens, totalTokens: totalForCost, unpricedModels: unpriced, configured
      },
      delta: null
    };

    const daily = Array.from(acc.daily.values()).sort((a, b) => (a.date < b.date ? -1 : 1));
    const byAgent = Array.from(acc.byAgent.values()).map((a) => ({
      agent: a.agent, label: a.label, sessions: a.sessions.size, prompts: a.prompts, doneTurns: a.doneTurns, activeMs: a.activeMs, tokens: a.tokens
    })).sort((a, b) => b.tokens - a.tokens);
    const byProject = Array.from(acc.byProject.values()).map((p) => ({
      name: p.name, sessions: p.sessions.size, prompts: p.prompts, doneTurns: p.doneTurns, activeMs: p.activeMs, tokens: p.tokens
    })).sort((a, b) => b.tokens - a.tokens);
    const tools = Array.from(acc.tools.values()).sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)));
    const files = Array.from(acc.files.values()).sort((a, b) => b.count - a.count || (b.add + b.del) - (a.add + a.del) || String(a.path).localeCompare(String(b.path))).slice(0, 50);
    const commands = acc.commandsList.sort((a, b) => b.ts - a.ts).slice(0, 60);
    const todos = acc.todosList.sort((a, b) => b.ts - a.ts).slice(0, 50);
    const subagents = acc.subagentsList.sort((a, b) => b.ts - a.ts).slice(0, 40);
    const prompts = acc.prompts.sort((a, b) => b.promptAt - a.promptAt).slice(0, Math.max(0, promptLimit));

    const result = {
      kpis, daily,
      hourly: fmtDate(from) === fmtDate(to) ? acc.hourly : [],
      byAgent, byProject, byModel, tools,
      deliverables: { files, commands, todos, subagents },
      prompts
    };
    result.digestText = this._buildTemplateDigest(range, result, { currency });
    return result;
  }

  _facets(range) {
    const jset = this._journalSettings();
    const excluded = (Array.isArray(jset.excludedProjects) ? jset.excludedProjects : []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
    const ignored = new Set(Array.isArray(jset.ignoredSessions) ? jset.ignoredSessions.map(String) : []);
    const agents = new Map();
    const projects = new Map();
    const allAgents = new Map();
    for (const rec of this.indexer.sessions.values()) {
      if (!rec || ignored.has(rec.key)) continue;
      const proj = this._projectOf(rec);
      if (isExcludedProject(proj, excluded)) continue;
      for (const turn of rec.turns || []) {
        if (!turn || !turn.promptAt) continue;
        allAgents.set(rec.agent, (allAgents.get(rec.agent) || 0) + 1);
        if (turn.promptAt < range.from || turn.promptAt > range.to) continue;
        agents.set(rec.agent, (agents.get(rec.agent) || 0) + 1);
        projects.set(proj.name, (projects.get(proj.name) || 0) + 1);
      }
    }
    return {
      agents: Array.from(agents.entries()).map(([id, prompts]) => ({ id, label: agentLabelOf(id), prompts })).sort((a, b) => b.prompts - a.prompts),
      allAgents: Array.from(allAgents.entries()).map(([id, prompts]) => ({ id, label: agentLabelOf(id), prompts })).sort((a, b) => b.prompts - a.prompts),
      projects: Array.from(projects.entries()).map(([name, prompts]) => ({ name, prompts })).sort((a, b) => b.prompts - a.prompts)
    };
  }

  _digestKey(range, filters, agg) {
    // delta 随查询时刻变化，不参与缓存键；结果只取决于范围内的实际数据
    const kk = Object.assign({}, agg.kpis);
    delete kk.delta;
    return sha1(JSON.stringify({
      range: range.preset, from: range.from, to: range.to,
      agent: filters.agent, project: filters.project, q: filters.q || '',
      data: sha1(JSON.stringify({ k: kk, p: (agg.prompts || []).slice(0, 15).map((x) => [x.promptAt, x.prompt, x.reply]), f: (agg.deliverables.files || []).slice(0, 10).map((x) => x.path) }))
    }));
  }

  _buildTemplateDigest(range, agg, info) {
    const k = agg.kpis;
    const label = range.label || RANGE_NAMES[range.preset] || '';
    if (!k.prompts && !k.tokens.total) return label + '还没有找到和 Agent 的对话记录。';
    const parts = [];
    parts.push(label + '你向 Agent 提了 ' + k.prompts + ' 个问题，完成了 ' + k.doneTurns + ' 项工作（有结束标记）' +
      (k.failedSteps ? '，另有 ' + k.failedSteps + ' 次工具调用失败' : '') + '。');
    parts.push('共改了 ' + k.filesChanged + ' 个文件、执行 ' + k.commands + ' 条命令、完成 ' + k.todosDone + ' 条待办。');
    parts.push('有效工作 ' + fmtDurationZh(k.activeMs) + '（模型 ' + fmtDurationZh(k.apiMs) + '、工具 ' + fmtDurationZh(k.toolMs) + '）' +
      (k.waitMs >= 1000 ? '，另有 ' + fmtDurationZh(k.waitMs) + ' 的空等' : '') + '。');
    let tokenLine = '共消耗 ' + fmtTokensZh(k.tokens.total) + ' tokens（缓存命中 ' + Math.round((k.tokens.cacheHitRate || 0) * 100) + '%）';
    const c = k.cost || {};
    if (!c.configured) tokenLine += '；尚未配置模型单价，费用暂无法估算。';
    else if (c.estimated != null) tokenLine += '，按本地单价估算约 ' + c.estimated + ' ' + (info && info.currency || c.currency || 'CNY') + (c.coverage < 0.999 ? '（覆盖 ' + Math.round(c.coverage * 100) + '%，未计价：' + (c.unpricedModels || []).join('、') + '）' : '') + '。';
    else tokenLine += '；当前模型未配置单价，费用暂无法估算。';
    parts.push(tokenLine);
    if (agg.byProject.length) {
      const totalP = agg.byProject.reduce((s, p) => s + p.tokens, 0) || 1;
      const top = agg.byProject.slice(0, 3).map((p) => p.name + '（' + Math.round((p.tokens / totalP) * 100) + '%）').join('、');
      parts.push('主要在做：' + top + '。');
    }
    if (agg.tools.length) {
      parts.push('最常用的工具：' + agg.tools.slice(0, 3).map((t) => t.label + '（' + t.count + '）').join('、') + '。');
    }
    if (agg.daily.length) {
      let best = agg.daily[0];
      for (const d of agg.daily) if (d.activeMs > best.activeMs) best = d;
      if (best.activeMs > 0) parts.push('最集中的一天是 ' + best.date + '（' + fmtDurationZh(best.activeMs) + '）。');
    }
    if (k.abortedTurns) parts.push('有 ' + k.abortedTurns + ' 次提问被中断。');
    return parts.join('');
  }

  _buildAiPrompt(range, filters, agg) {
    const k = agg.kpis;
    const lines = [];
    lines.push('【范围】' + (range.fromDate || '不限') + ' ~ ' + (range.toDate || '') + '（' + (range.label || '') + '）');
    lines.push('【统计】会话 ' + k.sessions + '，提问 ' + k.prompts + '，完成工作 ' + k.doneTurns + '，失败步骤 ' + k.failedSteps +
      '，改动文件 ' + k.filesChanged + '，命令 ' + k.commands + '，待办完成 ' + k.todosDone);
    lines.push('【时间】有效 ' + fmtDurationZh(k.activeMs) + '（模型 ' + fmtDurationZh(k.apiMs) + '、工具 ' + fmtDurationZh(k.toolMs) + '），空等 ' + fmtDurationZh(k.waitMs));
    lines.push('【Token】总量 ' + k.tokens.total + '（输入 ' + k.tokens.input + '、输出 ' + k.tokens.output + '、缓存读 ' + k.tokens.cacheRead + '、缓存写 ' + k.tokens.cacheWrite + '），缓存命中 ' + Math.round((k.tokens.cacheHitRate || 0) * 100) + '%');
    if (k.cost && k.cost.configured && k.cost.estimated != null) lines.push('【估算费用】' + k.cost.estimated + ' ' + k.cost.currency + '（覆盖 ' + Math.round((k.cost.coverage || 0) * 100) + '%）');
    if (agg.byProject.length) lines.push('【项目分布】' + agg.byProject.slice(0, 5).map((p) => p.name + ' 提问' + p.prompts + '/tokens ' + p.tokens).join('；'));
    if (agg.byModel.length) lines.push('【模型分布】' + agg.byModel.slice(0, 5).map((m) => m.model + ' tokens ' + m.tokens.total + (m.priced ? '' : '(未计价)')).join('；'));
    if (agg.tools.length) lines.push('【工具】' + agg.tools.slice(0, 6).map((t) => t.label + '×' + t.count + (t.errors ? '(失败' + t.errors + ')' : '') + ' ' + fmtDurationZh(t.totalMs)).join('；'));
    if (agg.prompts.length) {
      lines.push('【近期提问（截断）】');
      for (const p of agg.prompts.slice(0, 15)) {
        lines.push('- [' + (p.project || '') + '] ' + clean(p.prompt, 60) + (p.reply ? ' → ' + clean(p.reply, 40) : '') + '（' + fmtDurationZh(p.activeMs) + '，' + (p.steps || 0) + ' 步，' + fmtTokensZh(p.tokens.total) + ' tokens）');
      }
    }
    const files = (agg.deliverables.files || []).slice(0, 8);
    if (files.length) lines.push('【改动文件】' + files.map((f) => basename(f.path)).join('、'));
    const failed = (agg.deliverables.commands || []).filter((c) => c.status === 'error').slice(0, 5);
    if (failed.length) lines.push('【失败命令】' + failed.map((c) => clean(c.cmd, 50)).join('；'));
    return lines.join('\n');
  }

  /* ------------------------------ 对外查询 ------------------------------ */

  getOverview(params) {
    this.init();
    params = params || {};
    const range = this.resolveRange(params);
    const filters = this.normalizeFilters(params);
    const promptLimit = params.limit != null ? Math.max(0, Math.min(500, Number(params.limit) || 0)) : 60;
    const agg = this._aggregate(range, filters, { promptLimit });
    // 先按未附加 delta 的统计结果计算摘要缓存键（与 summarize 保持一致）
    const aiKey = this._digestKey(range, filters, agg);
    const digests = this.store.loadDigests();
    const cachedAi = digests[aiKey] || null;

    if (range.prev) {
      const prev = this._aggregate({ from: range.prev.from, to: range.prev.to, label: '上期' }, filters, { promptLimit: 0 });
      const pk = prev.kpis;
      const tokensPct = pk.tokens.total > 0 ? Math.round(((agg.kpis.tokens.total - pk.tokens.total) / pk.tokens.total) * 1000) / 1000 : null;
      agg.kpis.delta = {
        sessions: agg.kpis.sessions - pk.sessions,
        prompts: agg.kpis.prompts - pk.prompts,
        doneTurns: agg.kpis.doneTurns - pk.doneTurns,
        activeMs: agg.kpis.activeMs - pk.activeMs,
        tokensPct
      };
    }

    return {
      ok: true,
      demo: false,
      generatedAt: this.now(),
      range: { preset: range.preset, from: range.from, to: range.to, fromDate: range.fromDate, toDate: range.toDate, label: range.label },
      filters,
      facets: this._facets(range),
      freshness: this.indexer.getStatus(),
      kpis: agg.kpis,
      daily: agg.daily,
      hourly: agg.hourly || [],
      byAgent: agg.byAgent,
      byProject: agg.byProject,
      byModel: agg.byModel,
      tools: agg.tools,
      deliverables: agg.deliverables,
      prompts: agg.prompts,
      digest: {
        template: agg.digestText,
        ai: cachedAi ? { text: cachedAi.text, model: cachedAi.model, createdAt: cachedAi.createdAt } : null
      }
    };
  }

  listSessions(params) {
    this.init();
    params = params || {};
    const range = this.resolveRange(params);
    const filters = this.normalizeFilters(params);
    const jset = this._journalSettings();
    const excluded = (Array.isArray(jset.excludedProjects) ? jset.excludedProjects : []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
    const ignored = new Set(Array.isArray(jset.ignoredSessions) ? jset.ignoredSessions.map(String) : []);
    const pricing = loadPricing(this.pricingPath);
    const q = filters.q ? filters.q.toLowerCase() : '';
    const out = [];
    for (const rec of this.indexer.sessions.values()) {
      if (!rec || ignored.has(rec.key)) continue;
      if (filters.agent !== 'all' && rec.agent !== filters.agent) continue;
      const proj = this._projectOf(rec);
      if (filters.project !== 'all' && proj.name !== filters.project) continue;
      if (isExcludedProject(proj, excluded)) continue;
      const turns = (rec.turns || []).filter((t) => t && t.promptAt >= range.from && t.promptAt <= range.to && (!q || turnMatchesQuery(t, q, proj, rec)));
      if (!turns.length) continue;
      let tokens = 0, active = 0, done = 0;
      const models = {};
      for (const t of turns) {
        tokens += tokenSum(t.tokens);
        active += num(t.activeMs);
        if (t.endReason === 'done') done++;
        for (const model of Object.keys(t.models || {})) {
          const src = t.models[model] || {};
          const m = models[model] || (models[model] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 });
          m.input += num(src.input); m.output += num(src.output);
          m.cacheRead += num(src.cacheRead); m.cacheWrite += num(src.cacheWrite);
          m.requests += num(src.requests);
        }
      }
      const cost = costOfModels(models, pricing);
      out.push({
        key: rec.key, agent: rec.agent, agentLabel: agentLabelOf(rec.agent), sessionId: rec.sessionId,
        title: rec.title || (turns[0] && turns[0].prompt) || '未命名会话', summaryTitle: rec.summaryTitle || '',
        project: proj.name, gitBranch: rec.gitBranch || '',
        startedAt: Math.min.apply(null, turns.map((t) => t.promptAt)), endedAt: Math.max.apply(null, turns.map((t) => num(t.endedAt) || t.promptAt)),
        turns: turns.length, doneTurns: done, activeMs: active, tokens,
        cost: cost.estimated, costConfigured: cost.configured, costCoverage: cost.totalTokens ? cost.coverage : 0,
        models: Object.keys(models), open: !!rec.flags.open
      });
    }
    out.sort((a, b) => b.endedAt - a.endedAt);
    return { ok: true, range: { preset: range.preset, fromDate: range.fromDate, toDate: range.toDate, label: range.label }, sessions: out };
  }

  getSession(params) {
    this.init();
    params = params || {};
    const key = String(params.key || '');
    const rec = this.indexer.sessions.get(key);
    if (!rec) return { ok: false, error: 'NOT_FOUND' };
    const pricing = loadPricing(this.pricingPath);
    const jset = this._journalSettings();
    const ignored = new Set(Array.isArray(jset.ignoredSessions) ? jset.ignoredSessions.map(String) : []);
    const out = stripInternal(rec);
    out.project = this._projectOf(rec);
    out.agentLabel = agentLabelOf(rec.agent);
    out.ignored = ignored.has(rec.key);
    let costSum = 0, costAny = false, pricedTokens = 0, totalForCost = 0;
    const unpriced = new Set();
    out.turns = (out.turns || []).map((t, i) => {
      const orig = (rec.turns || [])[i] || {};
      const c = costOfModels(orig.models || {}, pricing);
      for (const m of c.unpricedModels || []) unpriced.add(m);
      totalForCost += c.totalTokens || 0;
      pricedTokens += c.pricedTokens || 0;
      if (c.estimated != null) { costSum += c.estimated; costAny = true; }
      // 每个模型的费用明细（供详情页展示）
      t.modelCosts = {};
      for (const model of Object.keys(orig.models || {})) {
        const mc = costOfModels({ [model]: orig.models[model] }, pricing);
        t.modelCosts[model] = { estimated: mc.estimated, priced: mc.estimated != null, tokens: tokenSum(orig.models[model]) };
      }
      t.cost = c.estimated;
      t.costConfigured = c.configured;
      t.costCoverage = c.totalTokens ? c.coverage : 0;
      t.model = topModelOf(orig.models);
      t.stepsCount = num(orig._stepCount) || (t.steps || []).length;
      return t;
    });
    out.cost = {
      estimated: costAny ? round4(costSum) : null,
      currency: pricing.currency || 'CNY',
      coverage: totalForCost > 0 ? Math.round((pricedTokens / totalForCost) * 1000) / 1000 : 0,
      unpricedModels: Array.from(unpriced),
      configured: !!(pricing.models && Object.keys(pricing.models).length)
    };
    out.demo = false;
    return { ok: true, session: out };
  }
  /* ------------------------------ 小结 / AI 复盘 ------------------------------ */

  async summarize(params) {
    this.init();
    params = params || {};
    const wantAi = params.style === 'ai' || params.ai === true;
    const range = this.resolveRange(params);
    const filters = this.normalizeFilters(params);
    const agg = this._aggregate(range, filters, { promptLimit: 80 });
    const template = agg.digestText;
    if (!wantAi) return { ok: true, text: template, source: 'template' };

    const key = this._digestKey(range, filters, agg);
    const digests = this.store.loadDigests();
    if (!params.force && digests[key] && digests[key].text) {
      return { ok: true, text: digests[key].text, source: 'ai', cached: true, model: digests[key].model || '', createdAt: digests[key].createdAt || 0 };
    }
    if (!agg.kpis.prompts && !agg.kpis.tokens.total) {
      return { ok: false, code: 'NO_DATA', message: '这个范围内还没有可复盘的数据', fallbackText: template };
    }
    if (!this.aiService || typeof this.aiService.complete !== 'function') {
      return { ok: false, code: 'AI_NOT_READY', message: '尚未配置 AI 助手，可在「设置 → AI 助手」完成配置后再试', fallbackText: template };
    }
    if (this._summarizing) return this._summarizing;
    const prompt = this._buildAiPrompt(range, filters, agg);
    this._summarizing = (async () => {
      try {
        const res = await this.aiService.complete({
          system: AI_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.5,
          maxTokens: 900
        });
        if (!res || !res.ok || !res.text) {
          return { ok: false, code: (res && res.code) || 'AI_ERROR', message: (res && res.message) || 'AI 复盘失败，请稍后重试', fallbackText: template };
        }
        const entry = { text: String(res.text).slice(0, 4000), model: res.model || '', createdAt: this.now() };
        digests[key] = entry;
        const keys = Object.keys(digests);
        if (keys.length > 60) {
          keys.sort((a, b) => (digests[a].createdAt || 0) - (digests[b].createdAt || 0));
          for (const k of keys.slice(0, keys.length - 60)) delete digests[k];
        }
        this.store.saveDigests(digests);
        return { ok: true, text: entry.text, source: 'ai', cached: false, model: entry.model, createdAt: entry.createdAt };
      } finally {
        this._summarizing = null;
      }
    })();
    return this._summarizing;
  }

  /* ------------------------------ 导出 ------------------------------ */

  buildExport(params) {
    this.init();
    params = params || {};
    const format = params.format === 'json' ? 'json' : 'md';
    const overview = this.getOverview(Object.assign({}, params, { limit: 500 }));
    const redact = params.redact !== false;
    let digestText = '';
    if (params.digestText) digestText = String(params.digestText).slice(0, 6000);
    const text = format === 'json'
      ? exporter.exportJson(overview, { redact, now: this.now() })
      : exporter.exportMarkdown(overview, { redact, digestText, now: this.now() });
    const stamp = overview.range.fromDate + '_' + overview.range.toDate;
    const filename = 'momo-journal-' + (overview.range.preset || 'range') + '-' + stamp + (format === 'json' ? '.json' : '.md');
    return { ok: true, format, text, filename, redacted: redact, overview };
  }

  /* ------------------------------ 设置 ------------------------------ */

  getSettingsView() {
    const j = this._journalSettings();
    const fresh = this.indexer.getStatus();
    const counts = {};
    for (const rec of this.indexer.sessions.values()) {
      if (!rec) continue;
      counts[rec.agent] = (counts[rec.agent] || 0) + 1;
    }
    const exists = (p) => { try { return !!p && fs.existsSync(p); } catch (e) { return false; } };
    const claudePath = path.join(this.indexer.claudeDir || '', 'projects');
    const codexPath = this.indexer.codexDir || '';
    const srcOn = (k) => !(j.sources && j.sources[k] === false);
    return {
      ok: true,
      settings: {
        enabled: j.enabled !== false,
        sources: { claude: srcOn('claude'), codex: srcOn('codex'), bridge: srcOn('bridge') },
        recordPromptText: j.recordPromptText !== false,
        retentionDays: j.retentionDays == null ? 365 : j.retentionDays,
        petNotes: j.petNotes !== false,
        dailyNote: j.dailyNote !== false,
        excludedProjects: Array.isArray(j.excludedProjects) ? j.excludedProjects : [],
        ignoredSessions: Array.isArray(j.ignoredSessions) ? j.ignoredSessions : []
      },
      sourceInfo: {
        claude: { enabled: srcOn('claude'), indexed: counts.claude || 0, detected: exists(claudePath), path: claudePath, supported: true },
        codex: { enabled: srcOn('codex'), indexed: counts.codex || 0, detected: exists(codexPath), path: codexPath, supported: true },
        bridge: { enabled: srcOn('bridge'), indexed: 0, detected: false, path: '', supported: false, reserved: true }
      },
      freshness: fresh,
      dataDir: this.store.dir,
      storage: this.store.stats()
    };
  }
}

module.exports = { JournalService, agentLabelOf, fmtDate, AI_SYSTEM_PROMPT };
