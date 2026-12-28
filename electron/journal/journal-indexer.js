/*
 * MOMO 桌宠 · 工作手账 · 增量索引器（纯 Node，无 Electron 依赖）
 *
 * - 只读扫描 ~/.claude/projects/<dir>/*.jsonl 与 ~/.codex/sessions/**\/*.jsonl
 * - 按字节偏移增量读取：未变化的文件只看 stat（size + mtime），已解析过的文件只读新增字节
 * - 分片执行：每处理 budgetMs 毫秒就让出事件循环并把游标与会话落盘，不阻塞主进程
 * - 会话记录一会话一文件；文件被截断/重写时回滚该会话并从头重读
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const EventEmitter = require('events');
const {
  SCHEMA, num, tokenSum, createSessionRecord, applyEvent, finalizeRecord
} = require('./journal-metrics');
const {
  PARSER_VERSION, lineInteresting, parseClaudeJson, parseCodexJson
} = require('./journal-parsers');

const CHUNK_BYTES = 1024 * 1024;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const DEFAULT_SCAN_INTERVAL_MS = 30000;
const DEFAULT_INITIAL_DELAY_MS = 3000;

function sha1(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex');
}
function normalizePath(p) {
  let out = path.resolve(p);
  try { out = fs.realpathSync(out); } catch (e) { /* keep resolved */ }
  return out;
}
function decodeProjectDirName(dirName) {
  // F--MOMO桌宠 → MOMO桌宠；--Users-me-proj → Users-me-proj（仅用于展示兜底，真实项目名优先取 transcript 中的 cwd）
  const s = String(dirName || '').replace(/^[A-Za-z]--/, '');
  return s || 'Claude 项目';
}
function unref(t) { if (t && t.unref) t.unref(); return t; }
function hasSessionData(rec) {
  if (!rec) return false;
  if (rec.turns && rec.turns.length) return true;
  if (rec.title || rec.summaryTitle) return true;
  if (num(rec._lastTs) > 0) return true;
  if (tokenSum(rec.overheadTokens) > 0) return true;
  return false;
}
function walkJsonl(dir, depth, out) {
  if (depth > 4) return;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const e of ents) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkJsonl(full, depth + 1, out);
    else if (e.isFile() && /\.jsonl$/i.test(e.name)) out.push(full);
  }
}

class JournalIndexer extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.store = opts.store;
    this.claudeDir = opts.claudeDir || process.env.MOMO_CLAUDE_DIR || path.join(os.homedir(), '.claude');
    this.codexDir = opts.codexDir || process.env.MOMO_CODEX_DIR || path.join(os.homedir(), '.codex');
    this.getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : function () { return {}; };
    this.budgetMs = opts.budgetMs != null ? Number(opts.budgetMs) : 25;
    this.scanIntervalMs = opts.scanIntervalMs != null ? Number(opts.scanIntervalMs) : DEFAULT_SCAN_INTERVAL_MS;
    this.initialDelayMs = opts.initialDelayMs != null ? Number(opts.initialDelayMs) : DEFAULT_INITIAL_DELAY_MS;
    this.state = this.store.defaultState();
    this.sessions = new Map();
    this.scanning = false;
    this.total = 0;
    this.done = 0;
    this.lastIndexedAt = 0;
    this._busy = null;
    this._pending = false;
    this._started = false;
    this._stopped = false;
    this._initialTimer = null;
    this._interval = null;
    this._duration = 0;
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  load() {
    this.state = this.store.loadState();
    if (this.state.schema !== SCHEMA || this.state.parserVersion !== PARSER_VERSION) {
      this._resetIndex();
      return this;
    }
    const all = this.store.loadAllSessions();
    const byKey = new Map();
    for (const rec of all) byKey.set(rec.key, rec);
    this.sessions = new Map();
    const used = new Set();
    for (const fid of Object.keys(this.state.files)) {
      const e = this.state.files[fid];
      const rec = e && byKey.get(e.sessionKey);
      if (rec) { this.sessions.set(rec.key, rec); used.add(rec.key); }
      else delete this.state.files[fid]; // 游标在但会话文件丢失 → 下次从头重读
    }
    for (const rec of all) if (!used.has(rec.key)) { try { this.store.deleteSession(rec.key); } catch (e) { /* ignore */ } }
    this.lastIndexedAt = Number(this.state.updatedAt) || 0;
    return this;
  }

  _resetIndex() {
    this.store.removeAllSessions();
    this.sessions.clear();
    this.state = this.store.defaultState();
    this.state.schema = SCHEMA;
    this.state.parserVersion = PARSER_VERSION;
    this.store.saveState(this.state);
  }

  clearAll() {
    this.store.clear();
    this.sessions.clear();
    this.state = this.store.defaultState();
    this.state.schema = SCHEMA;
    this.state.parserVersion = PARSER_VERSION;
    this.store.saveState(this.state);
    this.lastIndexedAt = 0;
    this.emit('update', { scanning: false, progress: 1, indexedAt: 0, changed: true, sessionsIndexed: 0, cleared: true });
  }

  start() {
    if (this._started) return;
    this._started = true;
    this._stopped = false;
    const kick = () => { if (!this._stopped) this.tick(); };
    if (this.initialDelayMs > 0) this._initialTimer = unref(setTimeout(kick, this.initialDelayMs));
    else setImmediate(kick);
    if (this.scanIntervalMs > 0) this._interval = unref(setInterval(kick, this.scanIntervalMs));
  }

  stop() {
    this._stopped = true;
    this._started = false;
    if (this._initialTimer) { clearTimeout(this._initialTimer); this._initialTimer = null; }
    if (this._interval) { clearInterval(this._interval); this._interval = null; }
  }

  settingsChanged() {
    const enabled = this._journalEnabled();
    if (!enabled) { this.stop(); return; }
    if (!this._started) this.start();
  }

  _journalEnabled() {
    const s = this.getSettings() || {};
    return !(s.journal && s.journal.enabled === false);
  }

  refresh() {
    return this.tick();
  }

  getStatus() {
    const total = this.total;
    const done = this.done;
    return {
      scanning: this.scanning,
      done, total,
      progress: this.scanning && total > 0 ? Math.min(1, done / total) : 1,
      indexedAt: this.lastIndexedAt || 0,
      sessionsIndexed: this.sessions.size,
      enabled: this._journalEnabled()
    };
  }

  /* ------------------------------ 文件发现 ------------------------------ */

  discover() {
    const out = [];
    const settings = this.getSettings() || {};
    const src = (settings.journal && settings.journal.sources) || {};
    if (src.claude !== false) {
      const projectsDir = path.join(this.claudeDir, 'projects');
      let dirs = [];
      try { dirs = fs.readdirSync(projectsDir, { withFileTypes: true }); } catch (e) { dirs = []; }
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        let names = [];
        try { names = fs.readdirSync(path.join(projectsDir, d.name)); } catch (e) { continue; }
        for (const name of names) {
          if (!/\.jsonl$/i.test(name)) continue;
          const full = path.join(projectsDir, d.name, name);
          const npath = normalizePath(full);
          out.push({
            fileId: 'claude|' + sha1(npath).slice(0, 16),
            path: npath, agent: 'claude',
            sessionId: name.replace(/\.jsonl$/i, ''),
            dirName: d.name, projectName: decodeProjectDirName(d.name)
          });
        }
      }
    }
    if (src.codex !== false) {
      const files = [];
      walkJsonl(this.codexDir, 0, files);
      for (const full of files) {
        const npath = normalizePath(full);
        out.push({
          fileId: 'codex|' + sha1(npath).slice(0, 16),
          path: npath, agent: 'codex',
          sessionId: path.basename(npath).replace(/\.jsonl$/i, ''),
          dirName: '', projectName: 'Codex'
        });
      }
    }
    return out;
  }

  /* ------------------------------ 扫描主流程 ------------------------------ */

  tick() {
    if (this._busy) { this._pending = true; return this._busy; }
    this._busy = this._runTick()
      .catch((e) => { try { this.emit('error', e); } catch (e2) { /* ignore */ } })
      .then(() => {
        this._busy = null;
        if (this._pending) {
          this._pending = false;
          if (!this._stopped) {
            const t = unref(setTimeout(() => { if (!this._stopped) this.tick(); }, 60));
            this._deferred = t;
          }
        }
      });
    return this._busy;
  }

  async _runTick() {
    if (this._stopped) return;
    if (!this._journalEnabled()) {
      this.emit('progress', { scanning: false, done: 0, total: 0, progress: 1, indexedAt: this.lastIndexedAt, disabled: true });
      return;
    }
    const t0 = Date.now();
    const settings = this.getSettings() || {};
    const jset = settings.journal || {};
    const recordPromptText = jset.recordPromptText !== false;

    // 发现 + stat（只 stat，不读内容）
    const items = [];
    for (const f of this.discover()) {
      let st;
      try { st = fs.statSync(f.path); } catch (e) { continue; }
      if (!st.isFile() || st.size <= 0) continue;
      items.push({ file: f, st });
    }
    items.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs); // 新文件优先

    // 会话键归属：同 sessionId 的第二个文件追加短哈希后缀，避免相互覆盖
    const owner = new Map();
    for (const fid of Object.keys(this.state.files)) {
      const e = this.state.files[fid];
      if (e && e.sessionKey) owner.set(e.sessionKey, fid);
    }
    const pending = items.filter((it) => {
      const e = this.state.files[it.file.fileId];
      return !e || e.size !== it.st.size || e.mtimeMs !== it.st.mtimeMs;
    });

    this.scanning = true;
    this.total = pending.length;
    this.done = 0;
    this.emit('progress', { scanning: pending.length > 0, done: 0, total: pending.length, progress: pending.length ? 0 : 1, indexedAt: this.lastIndexedAt });

    let changed = pending.length > 0;
    for (const it of pending) {
      if (this._stopped) break;
      const f = it.file;
      let entry = this.state.files[f.fileId];
      if (!entry) {
        let key = f.agent + ':' + (f.sessionId || ('f' + sha1(f.path).slice(0, 8)));
        let guard = 0;
        while (owner.has(key) && owner.get(key) !== f.fileId && guard < 50) {
          key = f.agent + ':' + (f.sessionId || ('f' + sha1(f.path).slice(0, 8))) + '~' + sha1(f.path + '#' + guard).slice(0, 6);
          guard++;
        }
        owner.set(key, f.fileId);
        entry = this.state.files[f.fileId] = {
          path: f.path, agent: f.agent, sessionKey: key, sessionId: f.sessionId || '',
          size: 0, mtimeMs: 0, offset: 0, lastTs: 0, codexState: null, cwd: ''
        };
      }
      try {
        await this._processFile(f, entry, it.st, { recordPromptText, budgetMs: this.budgetMs });
      } catch (e) {
        // 单个文件异常不影响其他文件
      }
      this.done++;
      this.emit('progress', {
        scanning: this.done < this.total, done: this.done, total: this.total,
        progress: this.total ? this.done / this.total : 1, indexedAt: this.lastIndexedAt
      });
    }

    // 保留期清理（只清理手账索引，不触碰原始文件）
    let pruned = 0;
    try {
      const days = jset.retentionDays == null ? 365 : Number(jset.retentionDays);
      const res = this.store.prune(days, Date.now());
      pruned = res.removed;
      if (res.removed && res.keptKeys) {
        for (const key of Array.from(this.sessions.keys())) {
          if (!res.keptKeys.has(key)) this.sessions.delete(key);
        }
        changed = true;
      }
    } catch (e) { /* ignore */ }

    this.store.saveState(this.state);
    this.scanning = false;
    this.lastIndexedAt = Date.now();
    this._duration = Date.now() - t0;
    const info = {
      scanning: false, progress: 1, done: this.total, total: this.total,
      indexedAt: this.lastIndexedAt, changed, pruned,
      sessionsIndexed: this.sessions.size, tookMs: this._duration
    };
    if (changed) this.emit('update', info);
    else this.emit('progress', Object.assign({ idle: true }, info));
  }

  async _processFile(file, entry, st, opts) {
    const prevSize = entry.size;
    const prevMtime = entry.mtimeMs;
    let rec = this.sessions.get(entry.sessionKey);

    // 文件被截断或重写：回滚该会话的贡献，从头重读
    if (st.size < entry.offset) {
      this.sessions.delete(entry.sessionKey);
      this.store.deleteSession(entry.sessionKey);
      rec = null;
      entry.offset = 0;
      entry.size = 0;
      entry.mtimeMs = 0;
      entry.lastTs = 0;
      entry.codexState = null;
      entry.cwd = '';
    }
    if (!rec) {
      rec = createSessionRecord({
        key: entry.sessionKey, agent: file.agent, sessionId: file.sessionId || entry.sessionId || '',
        projectName: file.projectName, dirName: file.dirName
      });
      this.sessions.set(entry.sessionKey, rec);
    }
    if (file.dirName && !rec.project.dirName) rec.project.dirName = file.dirName;
    if (!rec.project.name) rec.project.name = file.projectName || rec.project.dirName || '';
    entry.path = file.path;
    entry.agent = file.agent;

    const pctx = { fallbackTs: entry.lastTs || 0, sidechain: false };
    if (file.agent === 'codex') {
      if (!entry.codexState) entry.codexState = { inputRaw: 0, cached: 0, output: 0 };
      pctx.codexState = entry.codexState;
      if (entry.cwd) pctx.cwd = entry.cwd;
    }
    const recordPromptText = opts.recordPromptText !== false;
    const budgetMs = opts.budgetMs != null ? opts.budgetMs : 25;

    let fd;
    try { fd = fs.openSync(file.path, 'r'); } catch (e) { return false; }
    let pos = entry.offset;
    let carry = Buffer.alloc(0);
    let lastYield = Date.now();
    let processedAny = false;
    const checkpoint = async () => {
      entry.lastTs = rec._lastTs || entry.lastTs || 0;
      if (file.agent === 'codex') { entry.codexState = pctx.codexState; if (pctx.cwd) entry.cwd = pctx.cwd; }
      if (hasSessionData(rec)) {
        finalizeRecord(rec);
        this.store.saveSession(rec);
      }
      this.store.saveState(this.state);
      await new Promise((r) => setImmediate(r));
      lastYield = Date.now();
    };
    try {
      while (pos < st.size) {
        if (this._stopped) break;
        const toRead = Math.min(CHUNK_BYTES, st.size - pos);
        const buf = Buffer.allocUnsafe(toRead);
        let n = 0;
        try { n = fs.readSync(fd, buf, 0, toRead, pos); } catch (e) { break; }
        if (n <= 0) break;
        pos += n;
        const chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
        let start = 0;
        let nl;
        let complete = 0;
        while ((nl = chunk.indexOf(0x0A, start)) >= 0) {
          let end = nl;
          if (end > start && chunk[end - 1] === 0x0D) end--;
          if (end > start) {
            this._handleLine(chunk.subarray(start, end), file, rec, pctx, recordPromptText);
            processedAny = true;
          }
          start = nl + 1;
          complete = start;
        }
        if (complete > 0) {
          carry = start < chunk.length ? Buffer.from(chunk.subarray(start)) : Buffer.alloc(0);
          entry.offset = Math.max(entry.offset, pos - carry.length);
        } else {
          carry = Buffer.from(chunk);
          if (carry.length > MAX_LINE_BYTES) {
            // 超长行（> 8MB）：整行跳过，游标推进到当前块末尾，后续从下一个换行重新对齐
            rec.flags.skippedLines = num(rec.flags.skippedLines) + 1;
            carry = Buffer.alloc(0);
            entry.offset = pos;
            processedAny = true;
          }
        }
        if (Date.now() - lastYield >= budgetMs) await checkpoint();
      }
    } finally {
      try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    }

    if (this._stopped) {
      await checkpoint();
      return false;
    }

    // 未完成的尾行（carry）不消费，留待下次读取
    entry.offset = Math.max(entry.offset, pos - carry.length);
    entry.lastTs = rec._lastTs || entry.lastTs || 0;
    if (file.agent === 'codex') { entry.codexState = pctx.codexState; if (pctx.cwd) entry.cwd = pctx.cwd; }
    if (hasSessionData(rec)) {
      finalizeRecord(rec);
      this.store.saveSession(rec);
    } else {
      this.sessions.delete(entry.sessionKey);
    }
    entry.size = st.size;
    entry.mtimeMs = st.mtimeMs;
    return processedAny || prevSize !== st.size || prevMtime !== st.mtimeMs;
  }

  _handleLine(lineBuf, file, rec, pctx, recordPromptText) {
    if (lineBuf.length < 8) return;
    if (lineBuf.length > MAX_LINE_BYTES) {
      rec.flags.skippedLines = num(rec.flags.skippedLines) + 1;
      return;
    }
    if (!lineInteresting(lineBuf, file.agent)) return;
    let j;
    try { j = JSON.parse(lineBuf.toString('utf8')); } catch (e) { return; }
    if (!j || typeof j !== 'object') return;
    pctx.fallbackTs = rec._lastTs || pctx.fallbackTs || 0;
    let events;
    try {
      events = file.agent === 'codex' ? parseCodexJson(j, pctx) : parseClaudeJson(j, pctx);
    } catch (e) { return; }
    for (const ev of events) {
      try { applyEvent(rec, ev, { recordPromptText }); } catch (e) { /* 单条事件异常不影响整体 */ }
    }
  }
}

module.exports = { JournalIndexer, decodeProjectDirName, hasSessionData, CHUNK_BYTES, MAX_LINE_BYTES };
