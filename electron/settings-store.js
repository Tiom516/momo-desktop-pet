/*
 * MOMO 桌宠 · 统一设置存储
 * - 单一 settings.json，带默认值与字段级校验，避免渲染层写入非法值
 * - 原子写入（临时文件 + rename），读取失败自动回退默认值
 * - API Key 不保存在这里，由 ai-service 使用 safeStorage 单独加密保存
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeCustomProcesses } = require('./agent-processes');

const DEFAULTS = {
  version: 1,
  general: {
    autoLaunch: false,
    showOnStart: true,
    autoShowOnAgent: true,
    agentWatcher: true,
    agentWatchCustom: [], // 自定义 Agent 进程名/通配符，对所有 Agent 生效
    alwaysOnTop: true,
    sound: true,
    sfxVolume: 0.65,
    motionMode: 'standard', // eco | standard | lively
    language: 'auto', // auto | zh-CN | en-US
    autoCheckUpdates: false
  },
  onboarding: {
    completed: true, // 升级用户默认已完成；全新安装（无 settings.json）在 sanitize 时置为 false
    version: 1
  },
  approval: {
    hookEnabled: false,
    timeoutSec: 25,
    heuristicSec: 25,
    highRiskMode: 'confirm' // confirm | jump
  },
  ai: {
    mode: 'auto', // auto | manual | off
    enabled: false,
    provider: 'openai-compatible', // openai-compatible | anthropic
    baseUrl: '',
    model: '',
    temperature: 0.4,
    maxTokens: 800,
    autoSummary: false,
    contextMode: 'state', // state | logs | full
    dailyLimit: 100,
    persona: ''
  },
  agents: {
    claude: { enabled: true, notify: true },
    codex: { enabled: true, notify: true },
    workbuddy: { enabled: true, notify: true },
    antigravity: { enabled: true, notify: true },
    doubao: { enabled: true, notify: true },
    bridge: { enabled: true, notify: true }
  },
  alerts: {
    enabled: true,
    sound: true,
    notify: true,
    cooldownSec: 600,
    snoozeMin: 30,
    quietEnabled: false,
    quietFrom: '23:00',
    quietTo: '08:00',
    cpu: { threshold: 85, durationSec: 30 },
    memory: { threshold: 90, durationSec: 60 },
    temp: { threshold: 85, durationSec: 15 },
    disk: { threshold: 92, durationSec: 5 }
  },
  focus: {
    enabled: true,
    workMin: 25,
    shortBreakMin: 5,
    longBreakMin: 15,
    rounds: 4,
    autoStartBreak: true,
    autoStartNext: false,
    followWork: true,
    sedentaryMin: 60,
    eyeRestMin: 0,
    sound: true
  },
  security: {
    restrictCors: true,
    bridgePort: 47321
  },
  journal: {
    enabled: true,
    sources: { claude: true, codex: true, bridge: true }, // 只读的数据来源开关
    recordPromptText: true, // 关：不保存提问 / 回复正文，仅保留前 40 字摘要与计数
    retentionDays: 365,     // 手账索引保留天数（不影响原始 transcript）
    petNotes: true,         // 任务完成后桌宠手账小记
    dailyNote: true,        // 每日首次见面的手账小结
    excludedProjects: [],   // 按项目名或 cwd 前缀排除
    ignoredSessions: []     // 手动忽略的会话 key
  }
};

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function toBool(v, def) {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 1 || v === '1') return true;
  if (v === 'false' || v === 0 || v === '0') return false;
  return def;
}
function toNum(v, min, max, def, int) {
  let n = Number(v);
  if (!isFinite(n)) n = def;
  n = Math.max(min, Math.min(max, n));
  return int ? Math.round(n) : n;
}
function toStr(v, max, def) {
  if (v == null) return def;
  return String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}
function toEnum(v, allowed, def) {
  return allowed.indexOf(v) >= 0 ? v : def;
}
function toTime(v, def) {
  const s = String(v == null ? '' : v).trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : def;
}
function toStrList(v, maxItems, maxLen) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of v) {
    const s = toStr(raw, maxLen, '');
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitize(input, opts) {
  opts = opts || {};
  input = isObj(input) ? input : {};
  const out = clone(DEFAULTS);

  const g = isObj(input.general) ? input.general : {};
  out.general.autoLaunch = toBool(g.autoLaunch, DEFAULTS.general.autoLaunch);
  out.general.showOnStart = toBool(g.showOnStart, DEFAULTS.general.showOnStart);
  out.general.autoShowOnAgent = toBool(g.autoShowOnAgent, DEFAULTS.general.autoShowOnAgent);
  out.general.agentWatcher = toBool(g.agentWatcher, DEFAULTS.general.agentWatcher);
  out.general.agentWatchCustom = normalizeCustomProcesses(g.agentWatchCustom);
  out.general.alwaysOnTop = toBool(g.alwaysOnTop, DEFAULTS.general.alwaysOnTop);
  out.general.sound = toBool(g.sound, DEFAULTS.general.sound);
  out.general.sfxVolume = toNum(g.sfxVolume, 0, 1, DEFAULTS.general.sfxVolume, false);
  out.general.motionMode = toEnum(g.motionMode, ['eco', 'standard', 'lively'], DEFAULTS.general.motionMode);
  out.general.language = toEnum(g.language, ['auto', 'zh-CN', 'en-US'], DEFAULTS.general.language);
  out.general.autoCheckUpdates = toBool(g.autoCheckUpdates, DEFAULTS.general.autoCheckUpdates);

  const ob = isObj(input.onboarding) ? input.onboarding : {};
  out.onboarding.completed = toBool(ob.completed, opts.freshInstall ? false : DEFAULTS.onboarding.completed);
  out.onboarding.version = toNum(ob.version, 1, 10, DEFAULTS.onboarding.version, true);

  const a = isObj(input.approval) ? input.approval : {};
  out.approval.hookEnabled = toBool(a.hookEnabled, DEFAULTS.approval.hookEnabled);
  out.approval.timeoutSec = toNum(a.timeoutSec, 5, 120, DEFAULTS.approval.timeoutSec, true);
  out.approval.heuristicSec = toNum(a.heuristicSec, 5, 600, DEFAULTS.approval.heuristicSec, true);
  out.approval.highRiskMode = toEnum(a.highRiskMode, ['confirm', 'jump'], DEFAULTS.approval.highRiskMode);

  const ai = isObj(input.ai) ? input.ai : {};
  out.ai.mode = toEnum(ai.mode, ['auto', 'manual', 'off'], DEFAULTS.ai.mode);
  out.ai.enabled = toBool(ai.enabled, DEFAULTS.ai.enabled);
  out.ai.provider = toEnum(ai.provider, ['openai-compatible', 'anthropic'], DEFAULTS.ai.provider);
  out.ai.baseUrl = toStr(ai.baseUrl, 300, '').replace(/\/+$/, '');
  out.ai.model = toStr(ai.model, 120, '');
  out.ai.temperature = toNum(ai.temperature, 0, 2, DEFAULTS.ai.temperature, false);
  out.ai.maxTokens = toNum(ai.maxTokens, 32, 8192, DEFAULTS.ai.maxTokens, true);
  out.ai.autoSummary = toBool(ai.autoSummary, DEFAULTS.ai.autoSummary);
  out.ai.contextMode = toEnum(ai.contextMode, ['state', 'logs', 'full'], DEFAULTS.ai.contextMode);
  out.ai.dailyLimit = toNum(ai.dailyLimit, 1, 500, DEFAULTS.ai.dailyLimit, true);
  out.ai.persona = toStr(ai.persona, 600, '');

  const ag = isObj(input.agents) ? input.agents : {};
  for (const id of Object.keys(DEFAULTS.agents)) {
    const cur = isObj(ag[id]) ? ag[id] : {};
    out.agents[id].enabled = toBool(cur.enabled, true);
    out.agents[id].notify = toBool(cur.notify, true);
  }

  const al = isObj(input.alerts) ? input.alerts : {};
  out.alerts.enabled = toBool(al.enabled, DEFAULTS.alerts.enabled);
  out.alerts.sound = toBool(al.sound, DEFAULTS.alerts.sound);
  out.alerts.notify = toBool(al.notify, DEFAULTS.alerts.notify);
  out.alerts.cooldownSec = toNum(al.cooldownSec, 0, 86400, DEFAULTS.alerts.cooldownSec, true);
  out.alerts.snoozeMin = toNum(al.snoozeMin, 1, 1440, DEFAULTS.alerts.snoozeMin, true);
  out.alerts.quietEnabled = toBool(al.quietEnabled, DEFAULTS.alerts.quietEnabled);
  out.alerts.quietFrom = toTime(al.quietFrom, DEFAULTS.alerts.quietFrom);
  out.alerts.quietTo = toTime(al.quietTo, DEFAULTS.alerts.quietTo);
  for (const k of ['cpu', 'memory', 'temp', 'disk']) {
    const r = isObj(al[k]) ? al[k] : {};
    out.alerts[k].threshold = toNum(r.threshold, 1, 100, DEFAULTS.alerts[k].threshold, false);
    out.alerts[k].durationSec = toNum(r.durationSec, 0, 3600, DEFAULTS.alerts[k].durationSec, true);
  }

  const f = isObj(input.focus) ? input.focus : {};
  out.focus.enabled = toBool(f.enabled, DEFAULTS.focus.enabled);
  out.focus.workMin = toNum(f.workMin, 1, 180, DEFAULTS.focus.workMin, true);
  out.focus.shortBreakMin = toNum(f.shortBreakMin, 1, 60, DEFAULTS.focus.shortBreakMin, true);
  out.focus.longBreakMin = toNum(f.longBreakMin, 1, 120, DEFAULTS.focus.longBreakMin, true);
  out.focus.rounds = toNum(f.rounds, 1, 12, DEFAULTS.focus.rounds, true);
  out.focus.autoStartBreak = toBool(f.autoStartBreak, DEFAULTS.focus.autoStartBreak);
  out.focus.autoStartNext = toBool(f.autoStartNext, DEFAULTS.focus.autoStartNext);
  out.focus.followWork = toBool(f.followWork, DEFAULTS.focus.followWork);
  out.focus.sedentaryMin = toNum(f.sedentaryMin, 0, 240, DEFAULTS.focus.sedentaryMin, true);
  out.focus.eyeRestMin = toNum(f.eyeRestMin, 0, 120, DEFAULTS.focus.eyeRestMin, true);
  out.focus.sound = toBool(f.sound, DEFAULTS.focus.sound);

  const s = isObj(input.security) ? input.security : {};
  out.security.restrictCors = toBool(s.restrictCors, DEFAULTS.security.restrictCors);
  out.security.bridgePort = toNum(s.bridgePort, 1024, 65535, DEFAULTS.security.bridgePort, true);

  const j = isObj(input.journal) ? input.journal : {};
  out.journal.enabled = toBool(j.enabled, DEFAULTS.journal.enabled);
  const jsrc = isObj(j.sources) ? j.sources : {};
  out.journal.sources.claude = toBool(jsrc.claude, DEFAULTS.journal.sources.claude);
  out.journal.sources.codex = toBool(jsrc.codex, DEFAULTS.journal.sources.codex);
  out.journal.sources.bridge = toBool(jsrc.bridge, DEFAULTS.journal.sources.bridge);
  out.journal.recordPromptText = toBool(j.recordPromptText, DEFAULTS.journal.recordPromptText);
  out.journal.retentionDays = toNum(j.retentionDays, 1, 3650, DEFAULTS.journal.retentionDays, true);
  out.journal.petNotes = toBool(j.petNotes, DEFAULTS.journal.petNotes);
  out.journal.dailyNote = toBool(j.dailyNote, DEFAULTS.journal.dailyNote);
  out.journal.excludedProjects = toStrList(j.excludedProjects, 50, 120);
  out.journal.ignoredSessions = toStrList(j.ignoredSessions, 200, 160);

  out.version = DEFAULTS.version;
  return out;
}

class SettingsStore {
  constructor(opts) {
    opts = opts || {};
    this.filePath = opts.filePath || path.join(process.cwd(), 'settings.json');
    this.onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
    this.data = sanitize(null);
    this.load();
  }

  load() {
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')); } catch (e) { raw = null; }
    if (!raw) {
      // 全新安装：onboarding 默认未完成，供首次启动引导使用
      this.data = sanitize(null, { freshInstall: true });
      this.save();
    } else {
      this.data = sanitize(raw);
    }
    return this.get();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (e) { /* 配置写入失败不阻塞主流程 */ }
  }

  get() { return clone(this.data); }

  getSection(section) { return this.data[section] ? clone(this.data[section]) : null; }

  update(patch) {
    if (!isObj(patch)) return this.get();
    const merged = clone(this.data);
    for (const section of Object.keys(DEFAULTS)) {
      if (section === 'version') continue;
      if (!isObj(patch[section])) continue;
      if (!isObj(merged[section])) merged[section] = {};
      for (const key of Object.keys(patch[section])) {
        if (!(key in DEFAULTS[section])) continue;
        const val = patch[section][key];
        if (isObj(DEFAULTS[section][key])) {
          if (isObj(val)) {
            merged[section][key] = Object.assign({}, merged[section][key], val);
          }
        } else {
          merged[section][key] = val;
        }
      }
    }
    this.data = sanitize(merged);
    this.save();
    if (this.onChange) {
      try { this.onChange(this.get()); } catch (e) { /* ignore */ }
    }
    return this.get();
  }

  reset(section) {
    if (section && DEFAULTS[section] && section !== 'version') {
      this.data[section] = clone(DEFAULTS[section]);
    } else {
      this.data = clone(DEFAULTS);
    }
    this.save();
    if (this.onChange) {
      try { this.onChange(this.get()); } catch (e) { /* ignore */ }
    }
    return this.get();
  }
}

module.exports = { SettingsStore, DEFAULTS, sanitize, toStrList };
