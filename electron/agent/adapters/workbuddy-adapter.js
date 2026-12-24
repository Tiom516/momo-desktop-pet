/*
 * WorkBuddy Adapter（低置信度工作区活动探测 + 桥接）
 * 默认探测 ~/WorkBuddy-cd/<时间戳>/（含 .workbuddy/memory/*.md 与生成文件），
 * 可通过构造参数 workspaceRoot 或环境变量 MOMO_WORKBUDDY_ROOT 指定其他工作区根目录。
 * 该 Adapter 只做工作区活动探测（低置信度）；精确进度建议通过 POST /event 桥接上报。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

function safeStat(p) { try { return fs.statSync(p); } catch (e) { return null; } }
function cleanText(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

class WorkBuddyAdapter extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.id = 'workbuddy';
    this.displayName = 'WorkBuddy';
    this.roots = [];
    if (opts.workspaceRoot) this.roots.push(opts.workspaceRoot);
    if (process.env.MOMO_WORKBUDDY_ROOT) this.roots.push(process.env.MOMO_WORKBUDDY_ROOT);
    this.roots.push(path.join(os.homedir(), 'WorkBuddy-cd'));
    this.homeDir = path.join(os.homedir(), '.workbuddy');
    this.pollMs = opts.pollMs || 5000;
    this.now = opts.now || Date.now;
    this.timer = null;
    this.sessions = [];
    this.scanAt = 0;
    this.cachedScan = null;
    this.lastEmitSig = '';
    this.titleCache = new Map();
  }

  probeRoots() {
    const found = [];
    for (const r of this.roots) { if (r && safeStat(r)) found.push(r); }
    if (safeStat(this.homeDir)) found.push(this.homeDir);
    return found;
  }

  info() {
    const roots = this.probeRoots();
    return {
      id: this.id, displayName: this.displayName,
      status: roots.length ? 'available' : 'not-found',
      confidence: 'low',
      paths: this.roots.concat([this.homeDir]),
      capabilities: { sessions: true, liveProgress: 'poll', tools: false, todos: false, subagents: false, tokens: false, cost: false, approvals: 'none' },
      note: '工作区活动探测为低置信度；完整实时进度建议使用 POST /event 桥接'
    };
  }

  scanWorkspaces() {
    const now = this.now();
    if (this.cachedScan && now - this.scanAt < 8000) return this.cachedScan;
    this.scanAt = now;
    const out = [];
    const roots = this.probeRoots().filter((r) => r !== this.homeDir);
    for (const root of roots) {
      let entries;
      try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { continue; }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const dir = path.join(root, ent.name);
        const wb = path.join(dir, '.workbuddy');
        if (!safeStat(wb)) continue;
        let latest = 0;
        let latestFile = '';
        let memoryTitle = '';
        const walk = (d, depth) => {
          if (depth > 3) return;
          let list;
          try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
          for (const f of list) {
            if (f.name === 'node_modules' || f.name === '.git') continue;
            const full = path.join(d, f.name);
            if (f.isDirectory()) walk(full, depth + 1);
            else {
              const st = safeStat(full);
              if (!st) continue;
              if (st.mtimeMs > latest) { latest = st.mtimeMs; latestFile = path.relative(dir, full); }
              if (!memoryTitle && /\.md$/i.test(f.name) && full.indexOf('.workbuddy') >= 0 && st.size < 256 * 1024) {
                // 按文件路径 + mtime/size 缓存标题，避免每轮扫描重复读取 Markdown 内容
                const cacheKey = full + '|' + st.mtimeMs + '|' + st.size;
                if (this.titleCache.has(cacheKey)) {
                  memoryTitle = this.titleCache.get(cacheKey) || '';
                } else {
                  try {
                    const txt = fs.readFileSync(full, 'utf8');
                    const line = txt.split(/\r?\n/).map((l) => l.replace(/^#+\s*|^-\s*/, '').trim()).filter((l) => l.length > 2).pop();
                    if (line) memoryTitle = cleanText(line, 46);
                  } catch (e) { /* ignore */ }
                  this.titleCache.set(cacheKey, memoryTitle);
                  if (this.titleCache.size > 400) this.titleCache.clear();
                }
              }
            }
          }
        };
        walk(dir, 0);
        if (latest && now - latest < 20 * 60 * 1000) {
          out.push({ sessionId: ent.name, workspace: ent.name, dir: dir, latest: latest, latestFile: latestFile, title: memoryTitle || ('WorkBuddy · ' + ent.name) });
        }
      }
    }
    out.sort((a, b) => b.latest - a.latest);
    this.cachedScan = out.slice(0, 5);
    return this.cachedScan;
  }

  buildStates() {
    const now = this.now();
    return this.scanWorkspaces().map((w) => {
      const active = now - w.latest < 15000;
      const status = active ? 'working' : 'done';
      const phaseLabel = active ? '处理工作区' : '最近活动';
      const phaseDetail = w.latestFile ? ('最近更新 · ' + w.latestFile) : w.workspace;
      return {
        source: 'agent', agentId: 'workbuddy', agentLabel: 'WorkBuddy',
        sessionKey: 'workbuddy:' + w.sessionId,
        taskId: 'workbuddy-' + w.sessionId,
        sessionId: w.sessionId, sessionName: w.workspace,
        cwd: w.dir, projectName: w.workspace, model: '',
        title: cleanText(w.title, 58), shortTitle: cleanText(w.title, 18),
        category: w.workspace, intro: 'WorkBuddy 工作区活动探测（低置信度）',
        status: status, activity: active ? 'tool' : 'done',
        phaseLabel: phaseLabel, phaseDetail: phaseDetail,
        actionText: phaseLabel + ' · ' + phaseDetail,
        progress: status === 'done' ? 100 : 0, progressKnown: status === 'done',
        phaseIndex: 0, phases: [{ label: phaseLabel, detail: phaseDetail, end: 100, icon: 'layers', state: status === 'done' ? 'done' : 'active' }],
        stepsCompleted: 0, totalSteps: null, todos: [], subagents: [], outputs: [],
        logs: [{ t: w.latest, text: '工作区最近更新 · ' + (w.latestFile || w.workspace), kind: active ? 'phase' : 'done' }],
        startedAt: w.latest, completedAt: status === 'done' ? w.latest : 0,
        elapsedMs: 0, updatedAt: now, lastActivityAt: w.latest,
        contextTokens: 0, outputTokens: 0, currentTool: null,
        tokens: { contextTokens: 0, contextWindow: null, inputTotal: 0, cacheReadTotal: 0, cacheWriteTotal: 0, outputTotal: 0 },
        tokenHistory: [], errorCount: 0, lastError: null, cost: null, approval: null,
        confidence: 'low',
        capabilities: { sessions: true, liveProgress: 'poll', tools: false, todos: false, subagents: false, tokens: false, cost: false, approvals: 'none' },
        focusHint: { titlePattern: w.workspace }
      };
    });
  }

  start() {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { /* keep alive */ } }, this.pollMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    const states = this.buildStates();
    this.sessions = states;
    const sig = states.map((s) => [s.sessionKey, s.status, s.title, s.phaseLabel, s.phaseDetail, s.lastActivityAt].join(':')).join('|');
    if (sig === this.lastEmitSig) return;
    this.lastEmitSig = sig;
    this.emit('sessions', states);
  }

  getSessions() { return this.sessions; }
}

module.exports = { WorkBuddyAdapter };
