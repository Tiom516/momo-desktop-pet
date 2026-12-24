/*
 * MOMO 桌宠 · 健康告警规则引擎
 * - 输入 SystemMonitor 的采样快照，按规则做「持续时间 + 迟滞恢复 + 冷却 + 免打扰」
 * - 只负责判定与告警记录，展示/音效/托盘通知由主进程与渲染层处理
 */
'use strict';

const fs = require('fs');
const EventEmitter = require('events');

const RULES = {
  cpu: { label: 'CPU 占用', unit: '%', recovery: 70, criticalAt: 95, kind: 'percent' },
  memory: { label: '内存占用', unit: '%', recovery: 82, criticalAt: 95, kind: 'percent' },
  temp: { label: 'CPU 温度', unit: '°C', recovery: 78, criticalAt: 90, kind: 'temp' },
  disk: { label: '磁盘空间', unit: '%', recovery: 88, criticalAt: 95, kind: 'disk' }
};

function toMin(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}
function inQuietWindow(now, from, to) {
  const a = toMin(from), b = toMin(to);
  if (a === b) return false;
  const d = new Date(now);
  const cur = d.getHours() * 60 + d.getMinutes();
  return a < b ? (cur >= a && cur < b) : (cur >= a || cur < b);
}
function fmtVal(rule, v) {
  const r = RULES[rule];
  if (r.kind === 'temp') return (Math.round(v * 10) / 10) + '°C';
  return Math.round(v) + '%';
}

class AlertCenter extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : () => ({ alerts: {} });
    this.now = opts.now || Date.now;
    this.historyPath = opts.historyPath || null;
    this.breachSince = {};
    this.active = new Map();
    this.cooldownUntil = {};
    this.snoozeUntil = {};
    this.history = [];
    this._lastState = null;
    this._load();
  }

  _cfg() {
    const s = this.getSettings() || {};
    const a = s.alerts || {};
    const out = { enabled: a.enabled !== false, cooldownSec: Number(a.cooldownSec) || 0, quietEnabled: !!a.quietEnabled, quietFrom: a.quietFrom || '23:00', quietTo: a.quietTo || '08:00', rules: {} };
    for (const k of Object.keys(RULES)) {
      const r = (a[k] && typeof a[k] === 'object') ? a[k] : {};
      out.rules[k] = {
        threshold: Math.max(1, Number(r.threshold) || (k === 'disk' ? 92 : 85)),
        durationSec: Math.max(0, Number(r.durationSec) || 0)
      };
    }
    return out;
  }

  _load() {
    if (!this.historyPath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      if (raw && Array.isArray(raw.history)) this.history = raw.history.slice(-50);
    } catch (e) { /* ignore */ }
  }

  _save() {
    if (!this.historyPath) return;
    try {
      fs.mkdirSync(require('path').dirname(this.historyPath), { recursive: true });
      fs.writeFileSync(this.historyPath, JSON.stringify({ history: this.history.slice(-50) }), 'utf8');
    } catch (e) { /* ignore */ }
  }

  isQuiet(now) {
    const cfg = this._cfg();
    return cfg.quietEnabled && inQuietWindow(now == null ? this.now() : now, cfg.quietFrom, cfg.quietTo);
  }

  _valueOf(rule, state) {
    if (!state) return null;
    if (rule === 'cpu') return state.cpu && typeof state.cpu.pct === 'number' ? state.cpu.pct : null;
    if (rule === 'memory') return state.memory && typeof state.memory.pct === 'number' ? state.memory.pct : null;
    if (rule === 'temp') return state.temperature && state.temperature.available && typeof state.temperature.celsius === 'number' ? state.temperature.celsius : null;
    if (rule === 'disk') return state.disk && state.disk.available && typeof state.disk.pct === 'number' ? state.disk.pct : null;
    return null;
  }

  _message(rule, value, threshold) {
    if (rule === 'cpu') return 'CPU 占用持续偏高（' + fmtVal(rule, value) + '），电脑可能会有点卡顿';
    if (rule === 'memory') return '内存占用偏高（' + fmtVal(rule, value) + '），可用内存比较紧张';
    if (rule === 'temp') return 'CPU 温度达到 ' + fmtVal(rule, value) + '，注意散热与通风';
    if (rule === 'disk') return '系统盘空间不足（已用 ' + fmtVal(rule, value) + '），建议清理一些大文件';
    return rule + ' 超过阈值 ' + threshold;
  }

  _raise(rule, value, threshold, opts) {
    opts = opts || {};
    const now = this.now();
    const def = RULES[rule];
    const level = value >= def.criticalAt ? 'critical' : 'warn';
    const alert = {
      id: rule + '-' + now,
      rule: rule,
      level: level,
      title: def.label + (level === 'critical' ? '严重偏高' : '偏高'),
      message: this._message(rule, value, threshold),
      value: Math.round(value * 10) / 10,
      threshold: threshold,
      ts: now,
      clearedAt: 0,
      test: !!opts.test
    };
    if (rule === 'disk') {
      alert.title = level === 'critical' ? '磁盘空间严重不足' : '磁盘空间不足';
    }
    this.active.set(rule, alert);
    if (!opts.test) {
      this.history.push(Object.assign({}, alert));
      if (this.history.length > 50) this.history = this.history.slice(-50);
      this._save();
    }
    this.emit('alert', alert);
    this._emitState();
    return alert;
  }

  _clear(rule, reason) {
    const alert = this.active.get(rule);
    if (!alert) return null;
    this.active.delete(rule);
    const now = this.now();
    const cfg = this._cfg();
    if (reason !== 'dismissed' && !alert.test) {
      alert.clearedAt = now;
      alert.clearReason = reason || 'recovered';
      for (let i = this.history.length - 1; i >= 0; i--) {
        if (this.history[i].id === alert.id) { this.history[i] = Object.assign({}, alert); break; }
      }
      this.cooldownUntil[rule] = now + Math.max(0, cfg.cooldownSec) * 1000;
      this._save();
    }
    this.breachSince[rule] = 0;
    this.emit('cleared', alert);
    this._emitState();
    return alert;
  }

  handleSystemState(state) {
    if (!state) return this.getState();
    this._lastState = state;
    const now = this.now();
    const cfg = this._cfg();
    if (!cfg.enabled) {
      for (const k of Object.keys(RULES)) {
        if (this.active.has(k)) this._clear(k, 'disabled');
        this.breachSince[k] = 0;
      }
      return this.getState();
    }
    const quiet = this.isQuiet(now);
    for (const rule of Object.keys(RULES)) {
      const rc = cfg.rules[rule];
      const value = this._valueOf(rule, state);
      if (value == null) {
        this.breachSince[rule] = 0;
        if (this.active.has(rule)) this._clear(rule, 'unavailable');
        continue;
      }
      const cur = this.active.get(rule);
      if (cur) {
        // 测试告警由调用方在几秒后自动关闭，不被真实采样立即覆盖
        if (cur.test) continue;
        if (value < RULES[rule].recovery) {
          this._clear(rule, 'recovered');
        } else {
          cur.value = Math.round(value * 10) / 10;
          cur.message = this._message(rule, value, rc.threshold);
        }
        continue;
      }
      if (value < rc.threshold) {
        this.breachSince[rule] = 0;
        continue;
      }
      if (this.snoozeUntil[rule] && now < this.snoozeUntil[rule]) continue;
      if (quiet) continue;
      if (!this.breachSince[rule]) this.breachSince[rule] = now;
      if (this.cooldownUntil[rule] && now < this.cooldownUntil[rule]) continue;
      if (now - this.breachSince[rule] >= rc.durationSec * 1000) {
        this.breachSince[rule] = 0;
        this._raise(rule, value, rc.threshold, {});
      }
    }
    return this.getState();
  }

  snooze(rule, minutes) {
    const cfg = this._cfg();
    const s = this.getSettings() || {};
    const mins = Math.max(1, Number(minutes) || Number((s.alerts || {}).snoozeMin) || 30);
    const now = this.now();
    const until = now + mins * 60 * 1000;
    const targets = rule ? [rule] : Object.keys(RULES);
    for (const r of targets) {
      if (!RULES[r]) continue;
      this.snoozeUntil[r] = until;
      if (this.active.has(r)) this._clear(r, 'snoozed');
      this.cooldownUntil[r] = until;
    }
    this._emitState();
    return this.getState();
  }

  dismiss(rule) {
    if (rule && this.active.has(rule)) this._clear(rule, 'dismissed');
    else this.active.clear();
    this._emitState();
    return this.getState();
  }

  test(rule) {
    rule = RULES[rule] ? rule : 'cpu';
    const def = RULES[rule];
    const cfg = this._cfg();
    const value = rule === 'temp' ? Math.max(cfg.rules[rule].threshold + 3, 88) : Math.min(99, cfg.rules[rule].threshold + 5);
    const old = this.active.get(rule);
    if (old) this.active.delete(rule);
    return this._raise(rule, value, cfg.rules[rule].threshold, { test: true });
  }

  refresh() {
    this._emitState();
    return this.getState();
  }

  _emitState() {
    this.emit('update', this.getState());
  }

  getState() {
    const now = this.now();
    const cfg = this._cfg();
    const active = Array.from(this.active.values());
    let snoozeUntil = 0;
    for (const k of Object.keys(this.snoozeUntil)) {
      if (this.snoozeUntil[k] > now && this.snoozeUntil[k] > snoozeUntil) snoozeUntil = this.snoozeUntil[k];
    }
    return {
      enabled: cfg.enabled,
      quiet: this.isQuiet(now),
      active: active,
      history: this.history.slice(-30).reverse(),
      snoozeUntil: snoozeUntil,
      now: now
    };
  }
}

module.exports = { AlertCenter, RULES, inQuietWindow };
