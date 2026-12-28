/*
 * MOMO 桌宠 · 工作手账 · 存储层（纯 Node，无 Electron 依赖）
 *
 * 目录布局（<userData>/journal/）：
 *   state.json                 索引状态：schema / parserVersion / 每个 transcript 文件的游标
 *   sessions/<key>.json        一个会话一个文件（紧凑记录，不含原始工具输出）
 *   digests.json               AI 复盘缓存
 *   *.tmp-<pid>-<seq>          原子写临时文件（写后 rename）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SCHEMA, deserializeRecord, serializeRecord } = require('./journal-metrics');

let tmpSeq = 0;

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + (++tmpSeq);
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows 上目标被占用时 rename 可能瞬时失败：重试一次后回退为直接覆盖
    try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
    fs.writeFileSync(file, text, 'utf8');
  }
}

function readJsonFile(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const j = JSON.parse(raw);
    return j == null ? fallback : j;
  } catch (e) {
    return fallback;
  }
}

function shellFileName(key) {
  const safe = String(key || 'session').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 72);
  const hash = crypto.createHash('sha1').update(String(key || '')).digest('hex').slice(0, 10);
  return safe + '_' + hash + '.json';
}

class JournalStore {
  constructor(opts) {
    opts = opts || {};
    this.dir = opts.dir;
    this.statePath = path.join(this.dir, 'state.json');
    this.sessionsDir = path.join(this.dir, 'sessions');
    this.digestsPath = path.join(this.dir, 'digests.json');
  }

  ensure() {
    try { fs.mkdirSync(this.sessionsDir, { recursive: true }); } catch (e) { /* ignore */ }
  }

  defaultState() {
    return { schema: SCHEMA, parserVersion: 0, createdAt: Date.now(), updatedAt: 0, files: {} };
  }

  loadState() {
    const st = readJsonFile(this.statePath, null);
    if (!st || typeof st !== 'object') return this.defaultState();
    return {
      schema: Number(st.schema) || 0,
      parserVersion: Number(st.parserVersion) || 0,
      createdAt: Number(st.createdAt) || Date.now(),
      updatedAt: Number(st.updatedAt) || 0,
      files: st.files && typeof st.files === 'object' ? st.files : {}
    };
  }

  saveState(state) {
    if (!state) return;
    state.updatedAt = Date.now();
    // _seenSet 等运行时字段不落盘；state.files 只包含纯 JSON 数据
    try { atomicWrite(this.statePath, JSON.stringify(state)); } catch (e) { /* 写入失败不阻塞主流程 */ }
  }

  sessionPath(key) { return path.join(this.sessionsDir, shellFileName(key)); }

  loadSession(key) {
    const raw = readJsonFile(this.sessionPath(key), null);
    if (!raw) return null;
    raw.key = raw.key || key;
    return deserializeRecord(raw);
  }

  loadAllSessions() {
    const out = [];
    let names = [];
    try { names = fs.readdirSync(this.sessionsDir); } catch (e) { return out; }
    for (const name of names) {
      if (!/\.json$/i.test(name) || name.indexOf('.tmp-') >= 0) continue;
      const raw = readJsonFile(path.join(this.sessionsDir, name), null);
      if (!raw || typeof raw !== 'object') continue;
      if (!raw.key) raw.key = name.replace(/\.json$/i, '');
      out.push(deserializeRecord(raw));
    }
    return out;
  }

  saveSession(rec) {
    if (!rec || !rec.key) return;
    this.ensure();
    try { atomicWrite(this.sessionPath(rec.key), JSON.stringify(serializeRecord(rec))); } catch (e) { /* ignore */ }
  }

  deleteSession(key) {
    try { fs.unlinkSync(this.sessionPath(key)); return true; } catch (e) { return false; }
  }

  removeAllSessions() {
    try { fs.rmSync(this.sessionsDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    this.ensure();
  }

  loadDigests() {
    const d = readJsonFile(this.digestsPath, null);
    return d && typeof d === 'object' && d.items && typeof d.items === 'object' ? d.items : {};
  }

  saveDigests(items) {
    try { atomicWrite(this.digestsPath, JSON.stringify({ items: items || {} })); } catch (e) { /* ignore */ }
  }

  // 清理超过保留期的会话索引（绝不触碰原始 transcript）
  prune(retentionDays, now) {
    const days = Number(retentionDays);
    if (!isFinite(days) || days <= 0) return { removed: 0, keptKeys: null };
    const cutoff = (now || Date.now()) - days * 86400000;
    let removed = 0;
    let names = [];
    try { names = fs.readdirSync(this.sessionsDir); } catch (e) { return { removed: 0, keptKeys: null }; }
    const keptKeys = new Set();
    for (const name of names) {
      if (!/\.json$/i.test(name) || name.indexOf('.tmp-') >= 0) continue;
      const full = path.join(this.sessionsDir, name);
      const raw = readJsonFile(full, null);
      if (!raw) {
        try { fs.unlinkSync(full); } catch (e) { /* ignore */ }
        removed++;
        continue;
      }
      const ts = Math.max(Number(raw.endedAt) || 0, Number(raw.startedAt) || 0, Number(raw._lastTs) || 0);
      if (ts && ts < cutoff) {
        try { fs.unlinkSync(full); removed++; } catch (e) { /* ignore */ }
      } else if (raw.key) {
        keptKeys.add(raw.key);
      }
    }
    return { removed, keptKeys };
  }

  // 清空整个手账索引目录（设置里「清空手账索引」使用；原始 transcript 不受影响）
  clear() {
    try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    this.ensure();
  }

  stats() {
    const out = { files: 0, bytes: 0 };
    try {
      for (const name of fs.readdirSync(this.sessionsDir)) {
        if (!/\.json$/i.test(name)) continue;
        try { out.bytes += fs.statSync(path.join(this.sessionsDir, name)).size; out.files++; } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
    return out;
  }
}

module.exports = { JournalStore, atomicWrite, readJsonFile, shellFileName };
