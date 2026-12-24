/*
 * MOMO 桌宠 · 专注计时（番茄钟 / 休息 / 久坐 / 护眼）
 * - 主进程计时，状态可持久化，桌宠与工作台只负责显示与控制
 * - 支持跟随 Agent 工作状态自动开始/暂停专注
 * - 可注入 now() 便于测试
 */
'use strict';

const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function dayKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function validMode(m) { return m === 'focus' || m === 'short_break' || m === 'long_break'; }

class FocusTimer extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.statePath = opts.statePath || null;
    this.getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : () => ({ focus: {}, alerts: {} });
    this.now = opts.now || Date.now;
    this.timer = null;
    this.tickMs = opts.tickMs || 1000;

    this.mode = 'focus';
    this.status = 'idle';
    this.totalMs = 25 * 60 * 1000;
    this.remainingMs = this.totalMs;
    this.endsAt = 0;
    this.completedFocus = 0;
    this.stats = {}; // date -> { focusMinutes, pomodoros, breaks }
    this.autoPaused = false;
    this.workStatus = 'idle';
    this.notWorkingSince = 0;
    this.manualStopped = false;

    this.sedentaryAccumMs = 0;
    this.eyeAccumMs = 0;
    this.lastTickAt = this.now();
    this._lastEmitSec = -1;
    this._lastSaveAt = 0;
    this._dirty = false;

    this._normalizeFromSettings();
    this._load();
    this._lastTickAt = this.now();
    this._rolloverExpiredOnLoad();
  }

  /* ------------------------------ 配置读取 ------------------------------ */

  _focusCfg() {
    const s = this.getSettings() || {};
    const f = s.focus || {};
    return {
      enabled: f.enabled !== false,
      workMin: Math.max(1, Number(f.workMin) || 25),
      shortBreakMin: Math.max(1, Number(f.shortBreakMin) || 5),
      longBreakMin: Math.max(1, Number(f.longBreakMin) || 15),
      rounds: Math.max(1, Number(f.rounds) || 4),
      autoStartBreak: f.autoStartBreak !== false,
      autoStartNext: !!f.autoStartNext,
      followWork: f.followWork !== false,
      sedentaryMin: Math.max(0, Number(f.sedentaryMin) || 0),
      eyeRestMin: Math.max(0, Number(f.eyeRestMin) || 0),
      sound: f.sound !== false
    };
  }

  _durationFor(mode, cfg) {
    const c = cfg || this._focusCfg();
    if (mode === 'short_break') return c.shortBreakMin * 60 * 1000;
    if (mode === 'long_break') return c.longBreakMin * 60 * 1000;
    return c.workMin * 60 * 1000;
  }

  _normalizeFromSettings() {
    const cfg = this._focusCfg();
    if (this.status === 'idle' || this.remainingMs <= 0) {
      this.totalMs = this._durationFor(this.mode, cfg);
      this.remainingMs = this.totalMs;
    }
  }

  /* ------------------------------ 持久化 ------------------------------ */

  _today(now) {
    const key = dayKey(now == null ? this.now() : now);
    if (!this.stats[key] || typeof this.stats[key] !== 'object') {
      this.stats[key] = { focusMinutes: 0, pomodoros: 0, breaks: 0 };
    }
    const s = this.stats[key];
    s.focusMinutes = Math.max(0, Number(s.focusMinutes) || 0);
    s.pomodoros = Math.max(0, Number(s.pomodoros) || 0);
    s.breaks = Math.max(0, Number(s.breaks) || 0);
    return s;
  }

  _load() {
    if (!this.statePath) return;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8')); } catch (e) { raw = null; }
    if (!raw || typeof raw !== 'object') return;
    this.mode = validMode(raw.mode) ? raw.mode : 'focus';
    this.status = ['idle', 'running', 'paused'].indexOf(raw.status) >= 0 ? raw.status : 'idle';
    this.totalMs = Math.max(1000, Number(raw.totalMs) || this._durationFor(this.mode));
    this.remainingMs = Math.max(0, Number(raw.remainingMs) || 0);
    this.endsAt = Number(raw.endsAt) || 0;
    this.completedFocus = Math.max(0, Number(raw.completedFocus) || 0);
    this.autoPaused = !!raw.autoPaused;
    if (raw.stats && typeof raw.stats === 'object') {
      const keys = Object.keys(raw.stats).sort().slice(-30);
      for (const k of keys) {
        const v = raw.stats[k];
        if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
        this.stats[k] = {
          focusMinutes: Math.max(0, Number(v.focusMinutes) || 0),
          pomodoros: Math.max(0, Number(v.pomodoros) || 0),
          breaks: Math.max(0, Number(v.breaks) || 0)
        };
      }
    }
    if (this.status === 'paused' && this.remainingMs <= 0) {
      this.status = 'idle';
      this.remainingMs = this._durationFor(this.mode);
    }
    if (this.status === 'running' && !this.endsAt) {
      this.endsAt = this.now() + this.remainingMs;
    }
  }

  _save(force) {
    if (!this.statePath) return;
    const now = this.now();
    if (!force && now - this._lastSaveAt < 4000) { this._dirty = true; return; }
    this._lastSaveAt = now;
    this._dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const data = {
        version: 1,
        mode: this.mode,
        status: this.status,
        totalMs: this.totalMs,
        remainingMs: Math.max(0, Math.round(this.remainingMs)),
        endsAt: this.endsAt,
        completedFocus: this.completedFocus,
        autoPaused: this.autoPaused,
        stats: this.stats,
        savedAt: now
      };
      const tmp = this.statePath + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, this.statePath);
    } catch (e) { /* ignore */ }
  }

  _rolloverExpiredOnLoad() {
    if (this.status !== 'running' || !this.endsAt) return;
    const now = this.now();
    if (this.endsAt > now) {
      this.remainingMs = this.endsAt - now;
      this.lastTickAt = now;
      return;
    }
    // 应用关闭期间已到点：静默结算，不补发提醒
    const overdue = now - this.endsAt;
    if (this.mode === 'focus') {
      const today = this._today(now);
      today.focusMinutes += this._focusCfg().workMin;
      today.pomodoros += 1;
      this.completedFocus += 1;
      const cfg = this._focusCfg();
      this.mode = this.completedFocus % cfg.rounds === 0 ? 'long_break' : 'short_break';
      this.totalMs = this._durationFor(this.mode, cfg);
      this.remainingMs = this.totalMs;
      this.status = 'idle';
      this.endsAt = 0;
      this.lastTickAt = now;
      void overdue;
    } else {
      this.mode = 'focus';
      this.totalMs = this._durationFor('focus');
      this.remainingMs = this.totalMs;
      this.status = 'idle';
      this.endsAt = 0;
      this.lastTickAt = now;
    }
    this._save(true);
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  startTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { /* keep alive */ } }, this.tickMs);
    if (this.timer.unref) this.timer.unref();
  }

  stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this._save(true);
  }

  /* ------------------------------ 控制指令 ------------------------------ */

  start(mode) {
    const cfg = this._focusCfg();
    if (mode && validMode(mode) && mode !== this.mode) {
      this.mode = mode;
      this.totalMs = this._durationFor(mode, cfg);
      this.remainingMs = this.totalMs;
    }
    if (this.remainingMs <= 0) {
      this.totalMs = this._durationFor(this.mode, cfg);
      this.remainingMs = this.totalMs;
    }
    this.status = 'running';
    this.endsAt = this.now() + this.remainingMs;
    this.autoPaused = false;
    this.manualStopped = false;
    this._dirty = true;
    this._save(true);
    this._emit(true);
    return this.getState();
  }

  pause() {
    if (this.status !== 'running') return this.getState();
    const now = this.now();
    this.remainingMs = Math.max(0, this.endsAt - now);
    this.endsAt = 0;
    this.status = 'paused';
    this._save(true);
    this._emit(true);
    return this.getState();
  }

  resume() {
    if (this.status !== 'paused') return this.getState();
    this.status = 'running';
    this.endsAt = this.now() + Math.max(1000, this.remainingMs);
    this.autoPaused = false;
    this.manualStopped = false;
    this._save(true);
    this._emit(true);
    return this.getState();
  }

  toggle() {
    if (this.status === 'running') return this.pause();
    if (this.status === 'paused') return this.resume();
    return this.start();
  }

  reset() {
    const cfg = this._focusCfg();
    this.status = 'idle';
    this.mode = 'focus';
    this.totalMs = this._durationFor('focus', cfg);
    this.remainingMs = this.totalMs;
    this.endsAt = 0;
    this.autoPaused = false;
    this.manualStopped = true;
    this.sedentaryAccumMs = 0;
    this.eyeAccumMs = 0;
    this._save(true);
    this._emit(true);
    return this.getState();
  }

  setMode(mode, autoStart) {
    if (!validMode(mode)) return this.getState();
    const cfg = this._focusCfg();
    this.mode = mode;
    this.totalMs = this._durationFor(mode, cfg);
    this.remainingMs = this.totalMs;
    this.endsAt = 0;
    this.status = 'idle';
    this.autoPaused = false;
    if (autoStart) {
      this.status = 'running';
      this.endsAt = this.now() + this.remainingMs;
    }
    this._save(true);
    this._emit(true);
    return this.getState();
  }

  // 跳过当前阶段：不计入统计，直接进入下一阶段并停住
  skip() {
    const now = this.now();
    const cfg = this._focusCfg();
    if (this.mode === 'focus') {
      const nextCount = this.completedFocus + 1;
      this.mode = nextCount % cfg.rounds === 0 ? 'long_break' : 'short_break';
      this.sedentaryAccumMs = 0;
      this.eyeAccumMs = 0;
    } else {
      this.mode = 'focus';
    }
    this.totalMs = this._durationFor(this.mode, cfg);
    this.remainingMs = this.totalMs;
    this.status = 'idle';
    this.endsAt = 0;
    this.autoPaused = false;
    this.manualStopped = true;
    this._save(true);
    this._emit(true);
    this._emitReminder({ type: 'skipped', mode: this.mode, at: now });
    return this.getState();
  }

  settingsChanged() {
    const cfg = this._focusCfg();
    if (this.status === 'idle') {
      this.totalMs = this._durationFor(this.mode, cfg);
      this.remainingMs = this.totalMs;
    }
    if (!cfg.followWork) {
      this.autoPaused = false;
    }
    this._save(true);
    this._emit(true);
    return this.getState();
  }

  /* ------------------------------ 工作状态联动 ------------------------------ */

  setWorkState(state) {
    const status = state && state.status ? state.status : 'idle';
    const prev = this.workStatus;
    this.workStatus = status;
    const cfg = this._focusCfg();
    const now = this.now();
    if (!cfg.enabled || !cfg.followWork) return;
    if (status === 'working') {
      this.notWorkingSince = 0;
      if (this.mode !== 'focus') return;
      if (this.status === 'idle' && !this.manualStopped) {
        this.start();
      } else if (this.status === 'paused' && this.autoPaused) {
        this.resume();
      }
    } else if (prev === 'working' || status !== 'working') {
      if (!this.notWorkingSince) this.notWorkingSince = now;
      if (status !== 'working' && this.status === 'running' && this.mode === 'focus' &&
          now - this.notWorkingSince >= 5 * 60 * 1000) {
        this.pause();
        this.autoPaused = true;
        this._emit(true);
      }
    }
  }

  _accumulateWork(now) {
    const dt = Math.max(0, Math.min(5000, now - this.lastTickAt));
    this.lastTickAt = now;
    if (dt <= 0) return false;
    const cfg = this._focusCfg();
    const working = this.workStatus === 'working' || (this.mode === 'focus' && this.status === 'running');
    if (!working || this.status === 'paused') return false;
    let fired = false;
    if (cfg.sedentaryMin > 0) {
      this.sedentaryAccumMs += dt;
      if (this.sedentaryAccumMs >= cfg.sedentaryMin * 60 * 1000) {
        this.sedentaryAccumMs = 0;
        fired = true;
        this._emitReminder({
          type: 'sedentary', mode: this.mode, at: now,
          title: '起来活动一下',
          message: '已经连续坐了好一会儿啦，站起来伸个懒腰、走两步吧～'
        });
      }
    }
    if (cfg.eyeRestMin > 0) {
      this.eyeAccumMs += dt;
      if (this.eyeAccumMs >= cfg.eyeRestMin * 60 * 1000) {
        this.eyeAccumMs = 0;
        fired = true;
        this._emitReminder({
          type: 'eye_rest', mode: this.mode, at: now,
          title: '看看远处吧',
          message: '盯屏幕有一阵子啦，看看 6 米外 20 秒，让眼睛歇一歇～'
        });
      }
    }
    return fired;
  }

  /* ------------------------------ 到点结算 ------------------------------ */

  completePhase(now) {
    const cfg = this._focusCfg();
    const today = this._today(now);
    if (this.mode === 'focus') {
      today.focusMinutes += cfg.workMin;
      today.pomodoros += 1;
      this.completedFocus += 1;
      this.sedentaryAccumMs = 0;
      this.eyeAccumMs = 0;
      const nextMode = this.completedFocus % cfg.rounds === 0 ? 'long_break' : 'short_break';
      this.mode = nextMode;
      this.totalMs = this._durationFor(nextMode, cfg);
      this.remainingMs = this.totalMs;
      this.endsAt = 0;
      this.status = cfg.autoStartBreak ? 'running' : 'idle';
      if (this.status === 'running') this.endsAt = now + this.remainingMs;
      this.autoPaused = false;
      this._emitReminder({
        type: 'focus-done',
        mode: nextMode,
        at: now,
        title: '专注完成',
        message: nextMode === 'long_break'
          ? '完成一轮专注啦！起来走走、喝口水，好好休息一下～'
          : '完成一个番茄钟，休息一下眼睛吧～'
      });
    } else {
      today.breaks += 1;
      this.sedentaryAccumMs = 0;
      this.eyeAccumMs = 0;
      this.mode = 'focus';
      this.totalMs = this._durationFor('focus', cfg);
      this.remainingMs = this.totalMs;
      this.endsAt = 0;
      this.status = cfg.autoStartNext ? 'running' : 'idle';
      if (this.status === 'running') this.endsAt = now + this.remainingMs;
      this.autoPaused = false;
      this._emitReminder({
        type: 'break-done',
        mode: 'focus',
        at: now,
        title: '休息结束',
        message: '休息结束啦，准备好就开始下一轮专注吧～'
      });
    }
    this._save(true);
    this._emit(true);
  }

  tick() {
    const now = this.now();
    let stateChanged = false;
    if (this.status === 'running') {
      const rem = this.endsAt - now;
      if (rem <= 0) {
        this.completePhase(now);
        this._accumulateWork(now);
        return;
      }
      if (Math.abs(rem - this.remainingMs) >= 200) {
        this.remainingMs = rem;
        stateChanged = true;
      }
    }
    const remFired = this._accumulateWork(now);
    if (remFired) stateChanged = true;
    const sec = Math.ceil(this.remainingMs / 1000);
    if (stateChanged || sec !== this._lastEmitSec) {
      this._emit(false);
    }
    if (this._dirty) this._save(false);
  }

  /* ------------------------------ 输出 ------------------------------ */

  _emit(force) {
    this._lastEmitSec = Math.ceil(Math.max(0, this.remainingMs) / 1000);
    if (force) this._lastEmitSec = -1;
    const st = this.getState();
    this._lastEmitSec = st.remainingSec;
    this.emit('update', st);
  }

  _emitReminder(r) {
    this.emit('reminder', r);
  }

  getReminderConfig() {
    const s = this.getSettings() || {};
    const a = s.alerts || {};
    const f = s.focus || {};
    return {
      focusSound: f.sound !== false && (s.general ? s.general.sound !== false : true),
      quietEnabled: !!a.quietEnabled,
      quietFrom: a.quietFrom || '23:00',
      quietTo: a.quietTo || '08:00'
    };
  }

  getState() {
    const cfg = this._focusCfg();
    const now = this.now();
    const today = this._today(now);
    let remainingMs = this.remainingMs;
    if (this.status === 'running' && this.endsAt) remainingMs = Math.max(0, this.endsAt - now);
    const totalMs = Math.max(1000, this.totalMs);
    const elapsed = Math.max(0, Math.min(totalMs, totalMs - remainingMs));
    const inCycle = this.completedFocus % cfg.rounds;
    return {
      mode: this.mode,
      status: this.status,
      phase: this.mode === 'focus' ? (this.status === 'running' ? 'focusing' : this.status === 'paused' ? 'paused' : 'idle') : (this.status === 'running' ? 'break' : this.status === 'paused' ? 'paused' : 'break_due'),
      remainingMs: Math.max(0, Math.round(remainingMs)),
      remainingSec: Math.max(0, Math.ceil(remainingMs / 1000)),
      totalMs: totalMs,
      totalSec: Math.max(1, Math.round(totalMs / 1000)),
      progress: Math.max(0, Math.min(100, Math.round((elapsed / totalMs) * 100))),
      completedFocus: this.completedFocus,
      rounds: cfg.rounds,
      cycleIndex: inCycle,
      autoPaused: this.autoPaused,
      workStatus: this.workStatus,
      settings: {
        enabled: cfg.enabled,
        workMin: cfg.workMin,
        shortBreakMin: cfg.shortBreakMin,
        longBreakMin: cfg.longBreakMin,
        rounds: cfg.rounds,
        autoStartBreak: cfg.autoStartBreak,
        autoStartNext: cfg.autoStartNext,
        followWork: cfg.followWork,
        sedentaryMin: cfg.sedentaryMin,
        eyeRestMin: cfg.eyeRestMin,
        sound: cfg.sound
      },
      today: {
        date: dayKey(now),
        focusMinutes: today.focusMinutes,
        pomodoros: today.pomodoros,
        breaks: today.breaks
      },
      history: Object.keys(this.stats).sort().slice(-7).map((d) => ({ date: d, focusMinutes: this.stats[d].focusMinutes || 0, pomodoros: this.stats[d].pomodoros || 0, breaks: this.stats[d].breaks || 0 })),
      updatedAt: now
    };
  }
}

module.exports = { FocusTimer, dayKey };
