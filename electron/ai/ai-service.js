/*
 * MOMO 桌宠 · AI 服务
 * - 管理加密 API Key（Electron safeStorage）、对话历史、每日用量、任务总结缓存
 * - 统一调用 providers.callChat；所有模型请求在主进程发起，API Key 不进入渲染层
 * - 可注入 settings / safeStorage / fetch，便于单元测试
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { callChat } = require('./providers');
const pb = require('./prompt-builder');

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function today(now) {
  const d = new Date(now || Date.now());
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function isLocalBaseUrl(u) {
  const s = String(u || '');
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(s) || /localhost|127\.0\.0\.1/i.test(s);
}

class AiService {
  constructor(opts) {
    opts = opts || {};
    this.userDataPath = opts.userDataPath || process.cwd();
    this.getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : () => ({ ai: {} });
    this.safeStorage = opts.safeStorage || null;
    this.now = opts.now || Date.now;
    this.callChat = typeof opts.callChat === 'function' ? opts.callChat : callChat;
    this.fetchImpl = opts.fetchImpl || null;
    this.ccSwitchDetector = opts.ccSwitchDetector || null;
    this.ccSwitchInfo = null;
    this.autoConn = null;
    this._autoSig = '';
    this.secretPath = path.join(this.userDataPath, 'ai-secret.json');
    this.usagePath = path.join(this.userDataPath, 'ai-usage.json');
    this.historyPath = path.join(this.userDataPath, 'chat-history.json');
    this.summariesPath = path.join(this.userDataPath, 'summaries.json');
    this.secret = this._loadSecret();
    this.usage = this._loadUsage();
    this.histories = this._loadJson(this.historyPath, { conversations: {} }).conversations || {};
    const sumRaw = this._loadJson(this.summariesPath, { items: {} });
    this.summaries = sumRaw.items || {};
    this._loadedSummaries = sumRaw;
  }

  _loadJson(file, def) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return j && typeof j === 'object' ? j : def;
    } catch (e) { return def; }
  }

  _saveJson(file, data) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------ 密钥 ------------------------------ */

  _loadSecret() {
    const j = this._loadJson(this.secretPath, null);
    if (!j || !j.data) return { key: '', secure: false };
    try {
      if (j.secure) {
        if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) return { key: '', secure: false };
        const key = String(this.safeStorage.decryptString(Buffer.from(j.data, 'base64')) || '');
        return { key: key || '', secure: true };
      }
      const key = Buffer.from(j.data, 'base64').toString('utf8');
      return { key: key || '', secure: false };
    } catch (e) { return { key: '', secure: false }; }
  }

  setApiKey(key) {
    const k = String(key || '').trim();
    if (!k) return this.clearApiKey();
    let secure = false;
    let data = '';
    if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
      try {
        const enc = this.safeStorage.encryptString(k);
        data = Buffer.from(enc).toString('base64');
        secure = true;
      } catch (e) { secure = false; }
    }
    if (!secure) data = Buffer.from(k, 'utf8').toString('base64');
    this.secret = { key: k, secure: secure };
    this._saveJson(this.secretPath, { version: 1, secure: secure, data: data, updatedAt: this.now() });
    return this.getConfig();
  }

  clearApiKey() {
    this.secret = { key: '', secure: false };
    try { fs.unlinkSync(this.secretPath); } catch (e) { /* ignore */ }
    return this.getConfig();
  }

  getConfig() {
    const s = this.getSettings() || {};
    const ai = s.ai || {};
    const key = this.secret.key || '';
    const provider = ai.provider === 'anthropic' ? 'anthropic' : 'openai-compatible';
    const baseUrl = String(ai.baseUrl || '');
    const model = String(ai.model || '');
    const local = provider === 'openai-compatible' && isLocalBaseUrl(baseUrl);
    const mode = ai.mode === 'manual' ? 'manual' : (ai.mode === 'off' ? 'off' : 'auto');
    const manualReady = !!(model && (baseUrl || provider === 'anthropic') && (key || local));
    const manualConfigured = !!(ai.enabled && manualReady);
    const auto = mode === 'auto' && this.autoConn ? this.autoConn : null;
    const enabled = mode === 'off' ? false : (auto ? true : !!ai.enabled);
    const configured = mode === 'off' ? false : (auto ? true : manualConfigured);
    const source = mode === 'off' ? 'off' : (auto ? 'ccswitch' : (manualConfigured ? 'manual' : 'none'));
    const activeProvider = auto ? 'anthropic' : provider;
    const activeBaseUrl = auto ? auto.baseUrl : baseUrl;
    const activeModel = auto ? auto.model : model;
    const info = this.ccSwitchInfo;
    return {
      mode: mode,
      enabled: enabled,
      configured: configured,
      source: source,
      autoConnected: !!auto,
      provider: activeProvider,
      baseUrl: activeBaseUrl,
      model: activeModel,
      temperature: typeof ai.temperature === 'number' ? ai.temperature : 0.4,
      maxTokens: Number(ai.maxTokens) || 800,
      autoSummary: !!ai.autoSummary,
      contextMode: ai.contextMode || 'state',
      dailyLimit: Number(ai.dailyLimit) || 100,
      persona: ai.persona || '',
      hasKey: auto ? true : !!key,
      keyTail: auto ? '' : (key ? key.slice(-4) : ''),
      secure: auto ? true : !!this.secret.secure,
      localNoKey: auto ? false : (local && !key),
      manual: {
        enabled: !!ai.enabled,
        provider: provider,
        baseUrl: baseUrl,
        model: model,
        temperature: typeof ai.temperature === 'number' ? ai.temperature : 0.4,
        maxTokens: Number(ai.maxTokens) || 800,
        autoSummary: !!ai.autoSummary,
        contextMode: ai.contextMode || 'state',
        dailyLimit: Number(ai.dailyLimit) || 100,
        persona: ai.persona || '',
        hasKey: !!key,
        keyTail: key ? key.slice(-4) : '',
        secure: !!this.secret.secure,
        configured: manualConfigured,
        ready: manualReady
      },
      ccSwitch: info ? {
        installed: !!info.installed,
        available: !!info.available,
        reason: info.reason || '',
        detail: info.detail || '',
        source: info.source || '',
        baseUrl: info.baseUrl || '',
        model: info.model || '',
        modelLabel: info.modelLabel || '',
        providerLabel: info.providerLabel || 'CC Switch',
        proxyHost: info.proxy ? info.proxy.host : '',
        proxyPort: info.proxy ? info.proxy.port : 0,
        reachable: !!(info.proxy && info.proxy.reachable),
        dir: info.dir || '',
        checkedAt: info.checkedAt || 0
      } : null
    };
  }

  async refreshAuto(force) {
    if (!this.ccSwitchDetector) {
      const had = !!this.autoConn;
      this.autoConn = null;
      return { changed: had, available: false, info: null };
    }
    let info = null;
    try { info = await this.ccSwitchDetector.detect({ force: !!force }); } catch (e) { info = null; }
    this.ccSwitchInfo = info || null;
    this.autoConn = info && info.available ? info : null;
    const sig = this.autoConn ? [this.autoConn.baseUrl, this.autoConn.model, this.autoConn.providerLabel].join('|') : '';
    const changed = sig !== this._autoSig;
    this._autoSig = sig;
    return { changed: changed, available: !!this.autoConn, info: this.ccSwitchInfo };
  }

  _cfgForCall(override) {
    const c = this.getConfig();
    const ov = override || {};
    const hasOverride = ov.provider != null || ov.baseUrl != null || ov.model != null || (ov.apiKey != null && String(ov.apiKey).trim());
    if (hasOverride) {
      const m = c.manual || {};
      return {
        provider: ov.provider || m.provider || c.provider,
        baseUrl: ov.baseUrl != null ? String(ov.baseUrl) : (m.baseUrl || ''),
        model: ov.model != null ? String(ov.model) : (m.model || ''),
        apiKey: ov.apiKey != null && String(ov.apiKey).trim() ? String(ov.apiKey).trim() : (this.secret.key || ''),
        temperature: c.temperature,
        maxTokens: c.maxTokens
      };
    }
    if (c.source === 'ccswitch' && this.autoConn) {
      return {
        provider: 'anthropic',
        baseUrl: this.autoConn.baseUrl,
        model: this.autoConn.model,
        apiKey: this.autoConn.apiKey || 'PROXY_MANAGED',
        temperature: c.temperature,
        maxTokens: c.maxTokens
      };
    }
    return {
      provider: c.provider,
      baseUrl: c.baseUrl,
      model: c.model,
      apiKey: this.secret.key || '',
      temperature: c.temperature,
      maxTokens: c.maxTokens
    };
  }

  /* ------------------------------ 用量限流 ------------------------------ */

  _hasOverride(override) {
    const ov = override || {};
    return ov.provider != null || ov.baseUrl != null || ov.model != null || (ov.apiKey != null && String(ov.apiKey).trim().length > 0);
  }

  // 展示用模型名：CC Switch 自动连接时使用其供应商/模型显示名（如 DeepSeek · deepseek-flash），
  // 避免把本地代理的 Claude 别名（claude-sonnet-5）误当成真实模型展示。
  _displayModelLabel(resModel, callCfg, overrideUsed) {
    const c = this.getConfig();
    if (!overrideUsed && c.source === 'ccswitch' && c.ccSwitch) {
      const cc = c.ccSwitch;
      const raw = String(cc.providerLabel || '').replace(/^CC Switch(?:\s*·\s*)?/i, '').trim();
      if (raw && !/^claude-(sonnet|opus|haiku|fable)/i.test(raw)) return raw;
      if (cc.modelLabel && !/^claude-(sonnet|opus|haiku|fable)/i.test(cc.modelLabel)) return cc.modelLabel;
    }
    const m = resModel || (callCfg && callCfg.model) || c.model || '';
    return m;
  }

  _loadUsage() {
    const u = this._loadJson(this.usagePath, null);
    const day = today(this.now());
    if (!u || u.date !== day) return { date: day, calls: 0, promptTokens: 0, completionTokens: 0, lifetimeCalls: (u && Number(u.lifetimeCalls)) || 0 };
    return {
      date: day,
      calls: Math.max(0, Number(u.calls) || 0),
      promptTokens: Math.max(0, Number(u.promptTokens) || 0),
      completionTokens: Math.max(0, Number(u.completionTokens) || 0),
      lifetimeCalls: Math.max(0, Number(u.lifetimeCalls) || 0)
    };
  }

  _ensureUsageDay() {
    const day = today(this.now());
    if (this.usage.date !== day) {
      this.usage = { date: day, calls: 0, promptTokens: 0, completionTokens: 0, lifetimeCalls: this.usage.lifetimeCalls || 0 };
      this._saveJson(this.usagePath, this.usage);
    }
  }

  checkLimit() {
    this._ensureUsageDay();
    const limit = this.getConfig().dailyLimit;
    if (this.usage.calls >= limit) return { ok: false, code: 'RATE_LIMIT', message: '今日 AI 调用次数已达上限（' + limit + ' 次），可在设置中调整' };
    return { ok: true, remaining: Math.max(0, limit - this.usage.calls) };
  }

  recordUsage(usage) {
    this._ensureUsageDay();
    this.usage.calls += 1;
    this.usage.lifetimeCalls = (this.usage.lifetimeCalls || 0) + 1;
    if (usage) {
      this.usage.promptTokens += Number(usage.promptTokens) || 0;
      this.usage.completionTokens += Number(usage.completionTokens) || 0;
    }
    this._saveJson(this.usagePath, this.usage);
  }

  getUsage() {
    this._ensureUsageDay();
    const limit = this.getConfig().dailyLimit;
    return {
      date: this.usage.date,
      calls: this.usage.calls,
      limit: limit,
      remaining: Math.max(0, limit - this.usage.calls),
      promptTokens: this.usage.promptTokens,
      completionTokens: this.usage.completionTokens,
      lifetimeCalls: this.usage.lifetimeCalls || 0
    };
  }

  /* ------------------------------ 对话历史 ------------------------------ */

  getHistory(key) {
    key = String(key || 'default');
    const arr = this.histories[key];
    return Array.isArray(arr) ? arr.map((m) => ({ role: m.role, content: m.content, t: m.t })) : [];
  }

  appendHistory(key, role, content) {
    key = String(key || 'default');
    if (!Array.isArray(this.histories[key])) this.histories[key] = [];
    this.histories[key].push({ role: role === 'assistant' ? 'assistant' : 'user', content: String(content || '').slice(0, 4000), t: this.now() });
    if (this.histories[key].length > 50) this.histories[key] = this.histories[key].slice(-50);
    const keys = Object.keys(this.histories);
    if (keys.length > 20) {
      keys.sort((a, b) => {
        const la = this.histories[a].length ? this.histories[a][this.histories[a].length - 1].t : 0;
        const lb = this.histories[b].length ? this.histories[b][this.histories[b].length - 1].t : 0;
        return la - lb;
      });
      for (const k of keys.slice(0, keys.length - 20)) delete this.histories[k];
    }
    this._saveJson(this.historyPath, { conversations: this.histories });
  }

  clearHistory(key) {
    if (key) delete this.histories[String(key)];
    else this.histories = {};
    this._saveJson(this.historyPath, { conversations: this.histories });
    return { ok: true };
  }

  /* ------------------------------ 对话 ------------------------------ */

  async chat(opts) {
    opts = opts || {};
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      return { ok: false, code: 'AI_DISABLED', message: cfg.mode === 'off' ? 'AI 助手已在设置中关闭' : 'AI 助手尚未启用：未检测到可用的 CC Switch，可在「设置 → AI 助手」手动配置，或切换为自动连接' };
    }
    if (!cfg.configured) return { ok: false, code: 'AI_NOT_CONFIGURED', message: '请先在「设置 → AI 助手」打开 CC Switch 或完成手动模型配置' };
    const lim = this.checkLimit();
    if (!lim.ok) return { ok: false, code: lim.code, message: lim.message };
    const callCfg = this._cfgForCall();
    const history = opts.history || this.getHistory(opts.conversationKey);
    const built = pb.buildChatMessages({
      persona: cfg.persona,
      state: opts.state || null,
      history: history,
      userMessage: opts.userMessage || '',
      contextMode: cfg.contextMode
    });
    const req = {
      system: built.system,
      messages: built.messages,
      temperature: cfg.temperature,
      maxTokens: cfg.maxTokens,
      onDelta: typeof opts.onDelta === 'function' ? opts.onDelta : null,
      signal: opts.signal
    };
    try {
      const res = await this.callChat(callCfg, req);
      this.recordUsage(res.usage);
      const reply = String(res.text || '').trim();
      if (!reply) return { ok: false, code: 'EMPTY_REPLY', message: '模型没有返回内容，请稍后重试' };
      const actualModel = res.model || callCfg.model;
      return { ok: true, reply: reply, model: actualModel, modelLabel: this._displayModelLabel(actualModel, callCfg, false), usage: res.usage || null };
    } catch (e) {
      if (e && (e.name === 'AbortError' || /aborted|abort/i.test(String(e.message || '')))) {
        return { ok: false, code: 'ABORTED', message: '已停止生成' };
      }
      return { ok: false, code: 'AI_ERROR', message: 'AI 调用失败：' + (e && e.message ? e.message : '未知错误') };
    }
  }

  /* ------------------------------ 通用文本生成（工作手账 AI 复盘等） ------------------------------ */

  async complete(opts) {
    opts = opts || {};
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      return { ok: false, code: 'AI_DISABLED', message: cfg.mode === 'off' ? 'AI 助手已在设置中关闭' : 'AI 助手尚未启用：未检测到可用的 CC Switch，可在「设置 → AI 助手」手动配置，或切换为自动连接' };
    }
    if (!cfg.configured) return { ok: false, code: 'AI_NOT_CONFIGURED', message: '请先在「设置 → AI 助手」打开 CC Switch 或完成手动模型配置' };
    const lim = this.checkLimit();
    if (!lim.ok) return { ok: false, code: lim.code, message: lim.message };
    const callCfg = this._cfgForCall();
    try {
      const res = await this.callChat(callCfg, {
        system: opts.system || '',
        messages: Array.isArray(opts.messages) ? opts.messages : [],
        temperature: opts.temperature != null ? opts.temperature : 0.4,
        maxTokens: Math.max(64, Math.min(2048, Number(opts.maxTokens) || 600)),
        signal: opts.signal
      });
      this.recordUsage(res.usage);
      const text = String(res.text || '').trim();
      if (!text) return { ok: false, code: 'EMPTY_REPLY', message: '模型没有返回内容，请稍后重试' };
      return { ok: true, text: text, model: res.model || callCfg.model, usage: res.usage || null };
    } catch (e) {
      if (e && (e.name === 'AbortError' || /aborted|abort/i.test(String(e.message || '')))) {
        return { ok: false, code: 'ABORTED', message: '已取消生成' };
      }
      return { ok: false, code: 'AI_ERROR', message: 'AI 调用失败：' + (e && e.message ? e.message : '未知错误') };
    }
  }

  /* ------------------------------ 完成总结 ------------------------------ */

  async summarize(opts) {
    opts = opts || {};
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      return { ok: false, code: 'AI_DISABLED', message: cfg.mode === 'off' ? 'AI 助手已在设置中关闭' : 'AI 助手尚未启用：未检测到可用的 CC Switch，可在「设置 → AI 助手」手动配置，或切换为自动连接' };
    }
    if (!cfg.configured) return { ok: false, code: 'AI_NOT_CONFIGURED', message: '请先在「设置 → AI 助手」打开 CC Switch 或完成手动模型配置' };
    const lim = this.checkLimit();
    if (!lim.ok) return { ok: false, code: lim.code, message: lim.message };
    const callCfg = this._cfgForCall();
    const built = pb.buildSummaryMessages({ state: opts.state || {}, finalReplyText: opts.finalReplyText || '' });
    const baseReq = {
      system: built.system,
      messages: built.messages,
      temperature: 0.25,
      maxTokens: Math.max(400, Math.min(1200, cfg.maxTokens))
    };
    let res;
    try {
      try {
        res = await this.callChat(callCfg, Object.assign({}, baseReq, { responseFormat: 'json' }));
      } catch (e) {
        // 部分兼容服务不支持 response_format，降级重试一次
        if (e && (e.status === 400 || e.status === 422)) {
          res = await this.callChat(callCfg, baseReq);
        } else {
          throw e;
        }
      }
    } catch (e) {
      if (e && (e.name === 'AbortError' || /aborted|abort/i.test(String(e.message || '')))) {
        return { ok: false, code: 'ABORTED', message: '已取消生成' };
      }
      return { ok: false, code: 'AI_ERROR', message: 'AI 总结失败：' + (e && e.message ? e.message : '未知错误') };
    }
    const parsed = pb.parseSummary(res.text);
    this.recordUsage(res.usage);
    const actualModel = res.model || callCfg.model;
    const summary = Object.assign(parsed, {
      key: opts.key || null,
      generatedAt: this.now(),
      model: actualModel,
      modelLabel: this._displayModelLabel(actualModel, callCfg, false),
      providerLabel: (this.getConfig().source === 'ccswitch' && this.autoConn) ? (this.autoConn.providerLabel || '') : '',
      usage: res.usage || null,
      source: 'ai'
    });
    if (opts.key) this.saveSummary(opts.key, summary);
    return { ok: true, summary: summary };
  }

  /* ------------------------------ 总结缓存 ------------------------------ */

  saveSummary(key, summary) {
    if (!key) return;
    this.summaries[String(key)] = summary;
    const keys = Object.keys(this.summaries);
    if (keys.length > 100) {
      keys.sort((a, b) => (this.summaries[a].generatedAt || 0) - (this.summaries[b].generatedAt || 0));
      for (const k of keys.slice(0, keys.length - 100)) delete this.summaries[k];
    }
    this._saveJson(this.summariesPath, { items: this.summaries });
  }

  getSummary(key) {
    return key && this.summaries[key] ? clone(this.summaries[key]) : null;
  }

  listSummaries() {
    return Object.keys(this.summaries).map((k) => clone(this.summaries[k])).sort((a, b) => (b.generatedAt || 0) - (a.generatedAt || 0));
  }

  clearSummaries() {
    this.summaries = {};
    this._saveJson(this.summariesPath, { items: {} });
    return { ok: true };
  }

  /* ------------------------------ 连接测试 ------------------------------ */

  async testConnection(override) {
    const cfg = this._cfgForCall(override);
    if (!cfg.model) return { ok: false, error: '未填写模型名称' };
    if (!cfg.baseUrl && cfg.provider !== 'anthropic') return { ok: false, error: '未填写 Base URL' };
    if (!cfg.apiKey && !(cfg.provider === 'openai-compatible' && isLocalBaseUrl(cfg.baseUrl))) {
      return { ok: false, error: '未填写 API Key' };
    }
    const t0 = this.now();
    const overrideUsed = this._hasOverride(override);
    try {
      const res = await this.callChat(cfg, {
        system: '你是连接测试助手，只回复 OK。',
        messages: [{ role: 'user', content: 'ping' }],
        temperature: 0,
        maxTokens: 16,
        signal: undefined
      });
      const actualModel = res.model || cfg.model;
      return { ok: true, latencyMs: Math.max(0, this.now() - t0), model: this._displayModelLabel(actualModel, cfg, overrideUsed), actualModel: actualModel, preview: String(res.text || '').trim().slice(0, 40) };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : '连接失败', latencyMs: Math.max(0, this.now() - t0) };
    }
  }
}

module.exports = { AiService, isLocalBaseUrl };
