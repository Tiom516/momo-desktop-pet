/*
 * MOMO 桌宠 · Claude 实时工作状态监听器
 *
 * 数据来源（全部为 Claude Code / CC-GUI 落盘的只读文件）：
 *   1. ~/.claude/sessions/<pid>.json        活跃会话注册表（sessionId / cwd / status / updatedAt）
 *   2. ~/.claude/projects/<encoded>/*.jsonl 会话 transcript（user / assistant / call-started / last-prompt）
 *
 * 设计参考公开的 claude-pet / agent-paperclip 方案：
 *   - 以文件系统为 ground truth，不依赖改用户 hooks 配置，也能追踪安装前已开启的会话；
 *   - 先读文件尾部建立初始状态，之后只按字节偏移增量读取，内存与 CPU 开销极低；
 *   - 输出统一的「工作状态」对象，主进程合并手动汇报后推给桌宠与任务台。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const EventEmitter = require('events');
const { estimateCost } = require('./pricing');

const TAIL_BYTES = 512 * 1024;
const MAX_LOGS = 40;
const MAX_ACTIONS = 16;
const DONE_GRACE_MS = 120000; // 会话结束很久且无活动后回到待机
const RECENT_ACTIVITY_MS = 3000;
const UNENDED_SILENCE_MS = 8000; // 已登记会话空闲且无待完成工具时，超过该时长无记录则结束未收到 end_turn 的轮次
const PENDING_STALL_MS = 10 * 60 * 1000;   // 未完成工具长时间无任何写入：标记 stalled（保留 pending，等 tool_result 到达后自动恢复）
const ABANDON_SETTLE_MS = 15 * 60 * 1000;  // 陈旧会话超过该时长无写入：释放并回到待机（与注册表 busy 窗口对齐）
const STICKY_YIELD_MS = 60 * 1000;         // 粘性会话静默超过该时长后，允许让位给更新鲜的活跃会话
const LONG_TOOL_FACTOR = 4;                // 长耗时工具的提示阈值倍率
const LONG_TOOL_MIN_MS = 120000;           // 长耗时工具的最小提示阈值
const LONG_RUNNING_TOOLS = ['Bash', 'bash', 'Agent', 'Task', 'Subagent', 'WebFetch', 'WebSearch', 'BashOutput', 'KillShell'];

function isLongRunningTool(name) {
  const n = String(name || '');
  if (LONG_RUNNING_TOOLS.indexOf(n) >= 0) return true;
  return /^mcp__/i.test(n);
}
// 兼容性防御：启发式低置信度等待永远不应被当作真实审批
function isHeuristicAwaiting(state) {
  return !!(state && (state.status === 'awaiting_approval' || state.status === 'awaiting_input') &&
    state.approval && state.approval.confidence === 'low');
}

function safeStat(p) {
  try { return fs.statSync(p); } catch (e) { return null; }
}
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}
function pidAlive(pid) {
  const n = Number(pid);
  if (!n || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}
function cleanText(text, max) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}
function basename(p) {
  return String(p || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
}
function hostOf(url) {
  try { return new URL(url).hostname; } catch (e) { return cleanText(url, 24); }
}
function parseTime(v, fallback) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string' && v) {
    const n = Date.parse(v);
    if (isFinite(n)) return n;
  }
  return fallback || Date.now();
}
function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function describeTool(name, input) {
  const p = input && typeof input === 'object' ? input : {};
  const n = String(name || 'tool');
  if (n === 'Bash' || n === 'bash') {
    return { label: '执行命令', detail: cleanText(p.description || p.command || '运行命令', 34) };
  }
  if (n === 'Read') return { label: '读取文件', detail: basename(p.file_path) || cleanText(p.file_path || '', 26) };
  if (n === 'Edit' || n === 'Write' || n === 'MultiEdit' || n === 'NotebookEdit') {
    return { label: '编写代码', detail: basename(p.file_path) || cleanText(p.file_path || '', 26) };
  }
  if (n === 'Glob' || n === 'Grep') {
    return { label: '检索代码', detail: cleanText(p.pattern || p.path || '搜索内容', 28) };
  }
  if (n === 'WebSearch') return { label: '搜索资料', detail: cleanText(p.query || '', 30) };
  if (n === 'WebFetch') return { label: '查阅网页', detail: hostOf(p.url) };
  if (n === 'Task' || n === 'Agent' || n === 'Subagent') {
    return { label: '处理子任务', detail: cleanText(p.description || p.prompt || '', 28) };
  }
  if (n === 'TodoWrite') return { label: '规划步骤', detail: '更新任务清单' };
  if (n === 'TaskCreate' || n === 'TaskUpdate') return { label: '规划步骤', detail: cleanText(p.subject || p.activeForm || '更新任务', 26) };
  if (n === 'Skill') return { label: '加载技能', detail: cleanText(p.skill || '', 24) };
  if (n === 'BashOutput' || n === 'KillShell') return { label: '管理后台任务', detail: cleanText(p.description || n, 24) };
  if (n.indexOf('mcp__') === 0) return { label: '调用扩展工具', detail: n.split('__').pop() };
  return { label: '调用工具', detail: cleanText(n, 24) };
}

function summaryOfPrompt(text) {
  const first = String(text || '').replace(/\s+/g, ' ').trim();
  if (!first) return '新的任务';
  return first.length > 18 ? first.slice(0, 17) + '…' : first;
}
function decodeProjectDirName(dirName) {
  // F--Antigravity-project → Antigravity-project（仅用于展示兜底）
  return String(dirName || '').replace(/^[A-Za-z]--/, '') || '项目';
}

/* ------------------------------ transcript 解析 ------------------------------ */

class TranscriptParser {
  constructor(filePath, nowFn) {
    this.filePath = filePath;
    this.offset = 0;
    this.partial = '';
    this.now = nowFn || Date.now;
    this.resetState();
    this.loadTail();
  }

  resetState() {
    this.promptText = '';
    this.promptSummary = '';
    this.promptStartedAt = 0;
    this.turnEnded = false;
    this.turnEndedAt = 0;
    this.pending = new Map();     // tool_use_id → action
    this.actions = [];            // 当前轮次的工具动作
    this.logs = [];
    this.todos = [];
    this.model = '';
    this.contextTokens = 0;
    this.outputTokens = 0;
    this.lastAssistantStop = '';
    this.currentActivity = 'thinking'; // thinking | replying | tool | starting
    this.phaseLabel = '理解需求';
    this.phaseDetail = '';
    this.lastEntryTs = 0;
    this.lastActivityAt = 0;
    this.stepsCompleted = 0;
    this.lastAssistantText = '';
    this.finalReplyText = '';
    this._lastAssistantFull = '';
    // 细粒度进度 / 费用 / 子代理 / 失败 / 审批
    this.inputTotal = 0;
    this.cacheReadTotal = 0;
    this.cacheWriteTotal = 0;
    this.outputTotal = 0;
    this.tokenHistory = [];
    this._usageKeys = new Set();
    this.subagents = [];
    this.errorCount = 0;
    this.lastError = null;
  }

  pushLog(t, text, kind) {
    this.logs.push({ t: t || this.now(), text: cleanText(text, 90), kind: kind || 'info' });
    if (this.logs.length > MAX_LOGS) this.logs = this.logs.slice(-MAX_LOGS);
  }

  loadTail() {
    const st = safeStat(this.filePath);
    if (!st || !st.isFile()) return;
    let start = Math.max(0, st.size - TAIL_BYTES);
    let buf;
    try {
      const fd = fs.openSync(this.filePath, 'r');
      try {
        buf = Buffer.alloc(st.size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
      } finally {
        fs.closeSync(fd);
      }
    } catch (e) { return; }
    let text = buf.toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    this.offset = st.size;
    this.consumeLines(text.split('\n'));
  }

  poll() {
    const st = safeStat(this.filePath);
    if (!st || !st.isFile()) return false;
    if (st.size < this.offset) {
      // 文件被截断/轮转，重新开始
      this.offset = 0;
      this.partial = '';
      this.resetState();
      this.loadTail();
      return true;
    }
    if (st.size === this.offset) return false;
    let buf;
    try {
      const fd = fs.openSync(this.filePath, 'r');
      try {
        buf = Buffer.alloc(st.size - this.offset);
        fs.readSync(fd, buf, 0, buf.length, this.offset);
      } finally {
        fs.closeSync(fd);
      }
    } catch (e) { return false; }
    this.offset = st.size;
    const text = this.partial + buf.toString('utf8');
    const lines = text.split('\n');
    this.partial = lines.pop() || '';
    this.consumeLines(lines);
    return true;
  }

  consumeLines(lines) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.length < 8) continue;
      if (line.indexOf('"api-request') >= 0) continue; // API 原始请求体，体积大且与进度无关
      if (!/"type":"(user|assistant|call-started|last-prompt)"/.test(line)) continue;
      let j;
      try { j = JSON.parse(line); } catch (e) { continue; }
      try { this.handleEntry(j); } catch (e) { /* 单条异常不影响整体 */ }
    }
  }

  handleEntry(j) {
    // last-prompt 只是提示词快照、没有时间戳，不能刷新活动时间，否则已完成状态会被误判为仍在工作
    if (j.type === 'last-prompt') {
      if (!this.promptText && j.lastPrompt) {
        const pts = parseTime(j.timestamp, this.lastEntryTs || this.now());
        this.setPrompt(String(j.lastPrompt), this.lastPromptTs || pts);
      }
      return;
    }
    // /compact 生成的续接摘要不是用户任务，也不应刷新活动时间
    if (j.isCompactSummary) return;
    const ts = parseTime(j.timestamp, this.now());
    if (ts > this.lastEntryTs) this.lastEntryTs = ts;
    if (ts > this.lastActivityAt) this.lastActivityAt = ts;
    if (j.type === 'user') {
      const msg = j.message || {};
      const content = msg.content;
      if (typeof content === 'string') {
        if (j.isMeta || j.isSidechain || j.isCompactSummary || j.isVisibleInTranscriptOnly) return;
        const text = content.trim();
        if (!text) return;
        if (/^<[a-z][\w-]*>/.test(text)) return; // 本地命令/系统注入消息
        if (/^Caveat:/.test(text)) return;
        // /compact 生成的续接摘要不是新的用户任务（旧版本可能没带 isCompactSummary 标记）
        if (/^This session is being continued from a previous conversation\b/.test(text)) return;
        this.setPrompt(text, ts);
        return;
      }
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block && block.type === 'tool_result') this.finishTool(block, ts);
        }
      }
      return;
    }
    if (j.type === 'call-started') {
      const id = j.toolUseId || j.toolUseID;
      if (!id) return;
      if (!this.pending.has(id) && !this.actions.some((a) => a.id === id)) {
        this.startTool(id, j.name, j.input, ts);
      }
      return;
    }
    if (j.type === 'assistant') {
      const msg = j.message || {};
      if (this.turnEnded && (msg.stop_reason !== 'end_turn' && msg.stop_reason !== 'stop')) {
        this.turnEnded = false;
        this.turnEndedAt = 0;
      }
      if (j.isSidechain) { /* 子代理消息仍记录工具但避免覆盖主阶段 */ }
      if (msg.model) this.model = msg.model;
      if (msg.usage) {
        const u = msg.usage;
        const input = Number(u.input_tokens) || 0;
        const cacheRead = Number(u.cache_read_input_tokens) || 0;
        const cacheWrite = Number(u.cache_creation_input_tokens) || 0;
        const output = Number(u.output_tokens) || 0;
        const total = input + cacheRead + cacheWrite;
        if (total > 0) this.contextTokens = total;
        if (output > 0) this.outputTokens += output;
        // 同一 API 响应的多个 block 可能重复带 usage：按 requestRef 去重累计
        const ukey = String(j.requestRef || msg.id || '');
        if (!ukey || !this._usageKeys.has(ukey)) {
          if (ukey) this._usageKeys.add(ukey);
          this.inputTotal += input;
          this.cacheReadTotal += cacheRead;
          this.cacheWriteTotal += cacheWrite;
          this.outputTotal += output;
          if (total > 0) {
            this.tokenHistory.push(total);
            if (this.tokenHistory.length > 24) this.tokenHistory = this.tokenHistory.slice(-24);
          }
        }
      }
      const content = msg.content;
      let fullText = '';
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'thinking') {
            if (this.pending.size === 0 && !this.turnEnded) {
              this.currentActivity = 'thinking';
              this.phaseLabel = '思考中';
              this.phaseDetail = '正在分析下一步';
            }
          } else if (block.type === 'text') {
            fullText += String(block.text || '');
            const t = cleanText(block.text || '', 60);
            if (t) {
              this.lastAssistantText = t;
              if (this.pending.size === 0) {
                this.currentActivity = 'replying';
                this.phaseLabel = '组织回复';
                this.phaseDetail = t;
              }
            }
          } else if (block.type === 'tool_use') {
            const id = block.id || ('tu-' + ts);
            this.startTool(id, block.name, block.input, ts);
          }
        }
      }
      if (fullText.trim() && !j.isSidechain) {
        this._lastAssistantFull = fullText.replace(/\s+/g, ' ').trim().slice(0, 4000);
      }
      if (msg.stop_reason) {
        this.lastAssistantStop = msg.stop_reason;
        if ((msg.stop_reason === 'end_turn' || msg.stop_reason === 'stop') && this.pending.size === 0) {
          this.markTurnDone(ts);
        } else if (msg.stop_reason === 'tool_use') {
          this.turnEnded = false;
          this.turnEndedAt = 0;
        }
      }
    }
  }

  setPrompt(text, ts) {
    this.promptText = text;
    this.promptSummary = summaryOfPrompt(text);
    this.promptStartedAt = ts || this.now();
    this.turnEnded = false;
    this.turnEndedAt = 0;
    this.lastAssistantStop = '';
    this.pending.clear();
    this.actions = [];
    this.todos = [];
    this.stepsCompleted = 0;
    this.subagents = [];
    this.lastError = null;
    this.currentActivity = 'starting';
    this.phaseLabel = '理解需求';
    this.phaseDetail = this.promptSummary;
    this.lastAssistantText = '';
    this.finalReplyText = '';
    this._lastAssistantFull = '';
    this.pushLog(this.promptStartedAt, '开始任务：' + cleanText(text, 52), 'start');
  }

  startTool(id, name, input, ts) {
    if (this.pending.has(id)) return;
    const info = describeTool(name, input);
    const action = {
      id: id,
      name: name || 'tool',
      label: info.label,
      detail: info.detail,
      input: input || {},
      startedAt: ts || this.now(),
      status: 'running'
    };
    this.pending.set(id, action);
    this.actions.push(action);
    if (this.actions.length > MAX_ACTIONS) this.actions = this.actions.slice(-MAX_ACTIONS);
    this.currentActivity = 'tool';
    this.phaseLabel = info.label;
    this.phaseDetail = info.detail;
    this.turnEnded = false;
    this.turnEndedAt = 0;
    if (name === 'TodoWrite' && input && Array.isArray(input.todos)) {
      this.todos = input.todos.map(function (t) {
        return {
          content: cleanText(t && (t.content || t.subject || ''), 40),
          activeForm: cleanText(t && t.activeForm || '', 30),
          status: (t && t.status) || 'pending'
        };
      }).filter(function (t) { return t.content || t.activeForm; });
      var activeTodo = this.todos.filter(function (t) { return t.status === 'in_progress'; })[0];
      if (activeTodo && activeTodo.activeForm) {
        this.phaseDetail = activeTodo.activeForm;
      }
    } else if (name === 'TaskUpdate' && input && input.taskId != null) {
      var tid = String(input.taskId);
      var todo = null;
      for (var ti = 0; ti < this.todos.length; ti++) {
        if (String(this.todos[ti].id) === tid) { todo = this.todos[ti]; break; }
      }
      if (!todo) {
        todo = { id: tid, content: cleanText(input.subject || ('任务 ' + tid), 40), activeForm: cleanText(input.activeForm || '', 30), status: 'pending' };
        this.todos.push(todo);
      }
      if (input.subject) todo.content = cleanText(input.subject, 40);
      if (input.activeForm) todo.activeForm = cleanText(input.activeForm, 30);
      if (input.status) {
        if (input.status === 'deleted') this.todos = this.todos.filter(function (t) { return t !== todo; });
        else todo.status = input.status;
      }
    } else if (name === 'TaskCreate' && input) {
      // 先记为占位待办，finishTool 拿到 taskId 后回填
      this.todos.push({
        id: 'pending-' + id,
        content: cleanText(input.subject || '新任务', 40),
        activeForm: cleanText(input.activeForm || '', 30),
        status: 'pending',
        _pendingTool: id
      });
    }
    if (name === 'Task' || name === 'Agent' || name === 'Subagent') {
      var sub = {
        id: id,
        name: cleanText((input && (input.description || input.subagent_type || input.name)) || '子任务', 26),
        detail: cleanText((input && (input.prompt || input.description)) || '', 40),
        status: 'running',
        startedAt: action.startedAt
      };
      this.subagents.push(sub);
      if (this.subagents.length > 8) this.subagents = this.subagents.slice(-8);
    }
    this.pushLog(action.startedAt, action.label + (action.detail ? ' · ' + action.detail : ''), 'phase');
  }

  finishTool(block, ts) {
    const id = block.tool_use_id;
    const action = this.pending.get(id);
    if (!action) return;
    const failed = !!block.is_error;
    action.status = failed ? 'error' : 'done';
    action.endedAt = ts || this.now();
    this.pending.delete(id);
    this.stepsCompleted += 1;
    this.currentActivity = 'thinking';
    if (this.pending.size === 0) {
      this.phaseLabel = '整理结果';
      this.phaseDetail = '等待下一步';
    }
    if (failed) {
      let errText = '';
      const c = block.content;
      if (typeof c === 'string') errText = c;
      else if (Array.isArray(c)) errText = c.map(function (x) { return typeof x === 'string' ? x : (x && x.text) || ''; }).join(' ');
      errText = cleanText(errText, 100);
      this.errorCount += 1;
      this.lastError = { t: action.endedAt, tool: action.name, label: action.label, detail: action.detail, message: errText || '工具执行失败' };
      this.pushLog(action.endedAt, action.label + ' 未成功 · ' + cleanText(errText || action.detail, 60), 'error');
    }
    // TaskCreate 结果回填 todo
    if (action.name === 'TaskCreate') {
      let raw = '';
      const rc = block.content;
      if (typeof rc === 'string') raw = rc;
      else if (Array.isArray(rc)) raw = rc.map(function (x) { return typeof x === 'string' ? x : (x && x.text) || ''; }).join(' ');
      else if (rc && typeof rc === 'object') raw = JSON.stringify(rc);
      let tid = null;
      let m = raw.match(/"taskId"\s*:\s*"?([A-Za-z0-9_-]+)/i) || raw.match(/Task\s*#?\s*(\d+)/i) || raw.match(/#(\d+)/);
      if (m) tid = m[1];
      const placeholder = this.todos.filter(function (t) { return t._pendingTool === id; })[0];
      if (placeholder) {
        if (failed) this.todos = this.todos.filter(function (t) { return t !== placeholder; });
        else {
          delete placeholder._pendingTool;
          placeholder.id = tid || ('task-' + (this.todos.length + 1));
          this.pushLog(action.endedAt, '创建任务 #' + placeholder.id + ' · ' + placeholder.content, 'info');
        }
      }
    }
    // 子代理状态
    if (action.name === 'Task' || action.name === 'Agent' || action.name === 'Subagent') {
      const sb = this.subagents.filter(function (x) { return x.id === id; })[0];
      if (sb) { sb.status = failed ? 'error' : 'done'; sb.endedAt = action.endedAt; }
    }
  }

  markTurnDone(ts) {
    this.turnEnded = true;
    this.turnEndedAt = ts || this.now();
    this.currentActivity = 'done';
    this.phaseLabel = '已完成';
    this.phaseDetail = this.lastAssistantText || '全部步骤已完成';
    this.finalReplyText = this._lastAssistantFull || this.lastAssistantText || '';
    const elapsedSec = this.promptStartedAt ? Math.max(1, Math.round(((ts || this.now()) - this.promptStartedAt) / 1000)) : 0;
    this.pushLog(ts || this.now(), '任务完成 · 共执行 ' + this.stepsCompleted + ' 步' + (elapsedSec ? '，用时 ' + elapsedSec + ' 秒' : ''), 'done');
  }

  /* 输出给桌宠/任务台的统一状态 */
  getState(session, opts) {
    const now = (opts && opts.now) || this.now();
    const hasPrompt = !!this.promptText;
    const busy = !!(session && session.status === 'busy');
    const isFallback = !!(session && session.fallback);
    const recentlyActive = (now - (this.lastActivityAt || 0)) < RECENT_ACTIVITY_MS;
    const pendingList = Array.from(this.pending.values());
    const currentPending = pendingList.length ? pendingList[pendingList.length - 1] : null;
    const doneGraceMs = opts && typeof opts.doneGraceMs === 'number' ? opts.doneGraceMs : DONE_GRACE_MS;
    const unendedSilenceMs = (opts && opts.unendedSilenceMs) || UNENDED_SILENCE_MS;
    const silentFor = now - (this.lastActivityAt || 0);
    const pendingStallMs = opts && typeof opts.pendingStallMs === 'number' ? opts.pendingStallMs : PENDING_STALL_MS;
    const abandonSettleMs = opts && typeof opts.abandonSettleMs === 'number' ? opts.abandonSettleMs : ABANDON_SETTLE_MS;
    const registryUpdatedAt = (session && session.updatedAt) || 0;
    const lastSeen = Math.max(this.lastActivityAt || 0, registryUpdatedAt);
    const silentForLastSeen = now - lastSeen;
    const stalledPending = !!(hasPrompt && currentPending && silentForLastSeen >= pendingStallMs);

    // 兜底：会话已不在忙、也没有待完成工具，但 transcript 始终没写到 end_turn
    // （上下文压缩、手动中断、代理未回传 stop_reason 等），不能永远停在「进行中」。
    let unendedSettled = false;
    if (hasPrompt && !this.turnEnded && !currentPending && !busy && !recentlyActive) {
      const hasRegistry = !!(session && session.status && !session.fallback);
      if ((hasRegistry && silentFor >= unendedSilenceMs) || (isFallback && silentFor >= doneGraceMs)) {
        unendedSettled = true;
      }
    }
    // 陈旧会话自愈：未完成工具长时间无任何写入（transcript 与注册表都静止），达到上限后释放，避免永远停留在「进行中」
    if (hasPrompt && !this.turnEnded && currentPending && stalledPending && silentForLastSeen >= abandonSettleMs) {
      unendedSettled = true;
    }

    let status = 'idle';
    if (hasPrompt && !unendedSettled) {
      if (this.turnEnded && !currentPending) status = 'done';
      else if (busy || recentlyActive || currentPending || !this.turnEnded) status = 'working';
      else status = 'done';
      // 已完成展示保留一段时间后回到待机，避免没有任务时一直停在完成/进行状态
      if (status === 'done' && !busy && !recentlyActive && this.turnEndedAt &&
          (now - this.turnEndedAt) >= doneGraceMs) {
        status = 'idle';
      }
    }
    const idleSettled = status === 'idle' && hasPrompt;

    // 当前阶段
    let phaseLabel = this.phaseLabel || '理解需求';
    let phaseDetail = this.phaseDetail || '';
    if (status === 'working') {
      if (currentPending) {
        phaseLabel = currentPending.label;
        phaseDetail = currentPending.detail;
      } else if (!hasPrompt) {
        phaseLabel = '等待任务';
      }
    } else if (status === 'done') {
      phaseLabel = '已完成';
      phaseDetail = this.lastAssistantText || '全部步骤已完成';
    } else if (idleSettled) {
      phaseLabel = '等待任务';
      phaseDetail = '';
    }

    // 等待审批：仅真实 Hook / 桥接事件（高置信度）算审批；
    // 启发式只在长时间静默时产出 approvalHint 弱提示，绝不改写 status，也不进入审批条/通知。
    let approval = null;
    let approvalHint = null;
    let stalled = false;
    const approvalThreshold = (opts && opts.approvalHeuristicMs) || 25000;
    const suppressHeuristic = !!(opts && opts.suppressHeuristic);
    if (hasPrompt && status === 'working' && currentPending) {
      if (stalledPending) {
        stalled = true;
      } else if (!suppressHeuristic) {
        const pendingAge = now - (currentPending.startedAt || now);
        const idleFor = now - (this.lastActivityAt || now);
        const threshold = isLongRunningTool(currentPending.name)
          ? Math.max(approvalThreshold * LONG_TOOL_FACTOR, LONG_TOOL_MIN_MS)
          : approvalThreshold;
        if (pendingAge >= threshold && idleFor >= threshold) {
          approvalHint = {
            id: 'hint-' + currentPending.id,
            title: '可能等待确认：' + currentPending.label,
            detail: currentPending.detail || '',
            tool: currentPending.name || '',
            since: currentPending.startedAt || now,
            source: 'heuristic',
            confidence: 'low',
            advisory: true,
            kind: 'approval'
          };
        }
      }
    }

    // 进度：优先 TodoWrite 清单；否则不做假百分比（progressKnown=false）
    const totalTodos = this.todos.length;
    const doneTodos = this.todos.filter(function (t) { return t.status === 'completed'; }).length;
    const activeTodo = this.todos.filter(function (t) { return t.status === 'in_progress'; })[0];
    if (activeTodo && activeTodo.activeForm && status === 'working') {
      phaseDetail = activeTodo.activeForm;
    }
    let progressKnown = false;
    let progress = 0;
    let totalSteps = null;
    if (totalTodos > 0) {
      progressKnown = true;
      totalSteps = totalTodos;
      progress = Math.round((doneTodos / totalTodos) * 100);
    }
    if (status === 'done' && hasPrompt) {
      progressKnown = true;
      progress = 100;
    }
    if (idleSettled) {
      progressKnown = false;
      progress = 0;
      totalSteps = null;
    }

    // 步骤列表
    let phases = [];
    if (totalTodos > 0) {
      phases = this.todos.map(function (t, i) {
        let st = 'pending';
        if (t.status === 'completed') st = 'done';
        else if (t.status === 'in_progress') st = status === 'working' ? 'active' : 'paused';
        return {
          label: t.content || t.activeForm,
          detail: t.status === 'completed' ? '已完成' : (t.activeForm || ''),
          end: Math.round(((i + 1) / totalTodos) * 100),
          icon: ['inbox', 'layers', 'sparkles', 'pen', 'check'][i % 5],
          state: st
        };
      });
    } else if (this.actions.length > 0) {
      const recent = this.actions.slice(-5);
      phases = recent.map(function (a) {
        let st = 'done';
        if (a.status === 'error') st = 'error';
        else if (a.status === 'running') st = status === 'done' ? 'done' : 'active';
        return {
          label: a.label,
          detail: a.detail + (a.status === 'error' ? ' · 未成功' : ''),
          end: 100,
          icon: 'sparkles',
          state: st
        };
      });
    } else if (hasPrompt) {
      phases = [{
        label: status === 'done' ? '已完成' : '理解需求',
        detail: phaseDetail || this.promptSummary,
        end: 100,
        icon: 'inbox',
        state: status === 'done' ? 'done' : 'active'
      }];
    }
    let phaseIndex = 0;
    for (let i = 0; i < phases.length; i++) {
      if (phases[i].state === 'active') { phaseIndex = i; break; }
      if (phases[i].state === 'done') phaseIndex = i;
    }
    if (status === 'done') phaseIndex = Math.max(0, phases.length - 1);
    if (idleSettled) { phases = []; phaseIndex = 0; }

    // 最近修改的文件（交付物线索）
    const fileSet = [];
    for (let i = this.actions.length - 1; i >= 0; i--) {
      const a = this.actions[i];
      if (a.label === '编写代码') {
        const f = a.detail;
        if (f && fileSet.indexOf(f) < 0) fileSet.push(f);
      }
      if (fileSet.length >= 6) break;
    }
    const outputs = idleSettled ? [] : fileSet.map(function (f) { return f + ' · 已修改'; });

    const elapsedMs = hasPrompt && !idleSettled
      ? Math.max(0, (status === 'done' && this.turnEndedAt ? this.turnEndedAt : now) - this.promptStartedAt)
      : 0;

    const title = cleanText(this.promptText || '', 58);
    const projectName = basename(session && session.cwd) || decodeProjectDirName(session && session.dirName) || 'Claude 会话';
    const actionText = idleSettled
      ? '等待任务'
      : (currentPending ? (currentPending.label + (currentPending.detail ? ' · ' + currentPending.detail : '')) : (phaseLabel + (phaseDetail ? ' · ' + phaseDetail : '')));
    const tokens = {
      contextTokens: this.contextTokens,
      contextWindow: null,
      inputTotal: this.inputTotal,
      cacheReadTotal: this.cacheReadTotal,
      cacheWriteTotal: this.cacheWriteTotal,
      outputTotal: this.outputTotal
    };
    let cost = null;
    if (opts && typeof opts.estimateCost === 'function') {
      try { cost = opts.estimateCost(tokens, this.model); } catch (e) { cost = null; }
    }

    return {
      source: 'claude',
      agentId: 'claude',
      agentLabel: 'Claude',
      sessionKey: 'claude:' + (session && session.sessionId ? session.sessionId : ''),
      confidence: approval ? (approval.confidence || 'high') : 'high',
      taskId: hasPrompt && !idleSettled && session && session.sessionId ? 'claude-' + String(session.sessionId).slice(0, 8) : null,
      sessionId: session ? session.sessionId : null,
      sessionName: session ? (session.name || session.sessionId) : '',
      cwd: session ? (session.cwd || '') : '',
      projectName: projectName,
      model: this.model || '',
      title: title,
      shortTitle: summaryOfPrompt(this.promptText),
      category: projectName,
      intro: idleSettled ? '' : cleanText(this.promptText, 140),
      status: hasPrompt ? status : 'idle',
      activity: approval ? 'waiting' : (idleSettled ? 'idle' : this.currentActivity),
      phaseLabel: phaseLabel,
      phaseDetail: phaseDetail,
      actionText: actionText,
      progress: progress,
      progressKnown: progressKnown,
      phaseIndex: phaseIndex,
      phases: phases,
      stepsCompleted: idleSettled ? 0 : this.stepsCompleted,
      totalSteps: totalSteps,
      todos: idleSettled ? [] : this.todos.slice(),
      outputs: outputs,
      logs: idleSettled ? [] : this.logs.slice(-26),
      finalReplyText: idleSettled ? '' : (this.finalReplyText || ''),
      startedAt: idleSettled ? 0 : this.promptStartedAt,
      completedAt: idleSettled ? 0 : (this.turnEndedAt || 0),
      elapsedMs: elapsedMs,
      updatedAt: now,
      registryUpdatedAt: registryUpdatedAt,
      lastActivityAt: this.lastActivityAt || (session && session.updatedAt) || 0,
      contextTokens: this.contextTokens,
      outputTokens: this.outputTokens,
      currentTool: idleSettled ? null : (currentPending ? { name: currentPending.name, label: currentPending.label, detail: currentPending.detail } : null),
      tokens: tokens,
      tokenHistory: this.tokenHistory.slice(),
      subagents: this.subagents.slice(),
      errorCount: this.errorCount,
      lastError: this.lastError,
      cost: cost,
      approval: approval,
      approvalHint: approvalHint,
      stalled: stalled,
      capabilities: {
        sessions: true, liveProgress: 'stream', tools: true, todos: true, subagents: true,
        tokens: true, cost: true, approvals: 'hint'
      }
    };
  }
}

/* ------------------------------ 会话发现与监听 ------------------------------ */

class ClaudeWatcher extends EventEmitter {
  constructor(opts) {
    super();
    opts = opts || {};
    this.claudeDir = opts.claudeDir || process.env.MOMO_CLAUDE_DIR || path.join(os.homedir(), '.claude');
    this.pollMs = opts.pollMs || 500;
    this.forcedSessionId = opts.sessionId || process.env.MOMO_CLAUDE_SESSION_ID || null;
    // 粘性跟随：同时有多个会话在工作时保持跟随同一个，不来回跳；从 Claude 会话内启动时优先当前会话
    this.stickySessionId = this.forcedSessionId || process.env.CLAUDE_CODE_SESSION_ID || null;
    this.now = opts.now || Date.now;
    this.timer = null;
    this.parser = null;
    this.currentSession = null;
    this.currentState = this.emptyState();
    this.parsers = new Map();        // sessionId -> { parser, filePath, meta }
    this.sessionStates = new Map();  // sessionId -> state
    this.pricing = opts.pricing || null;
    this.approvalHeuristicMs = Number(opts.approvalHeuristicMs || process.env.MOMO_APPROVAL_HEURISTIC_MS || 25000);
    this.suppressHeuristic = !!opts.suppressHeuristic;
    this.lastSignature = '';
    this.lastSessionsSignature = '';
    this.lastEmitAt = 0;
    this.lastSessionsEmitAt = 0;
    this._stopped = false;
    this._fallbackScanAt = 0;
    this._fallbackSession = null;
    this._scanCache = {};
  }

  emptyState() {
    return {
      source: 'claude', taskId: null, sessionId: null, sessionName: '', cwd: '', projectName: '',
      model: '', title: '', shortTitle: '', category: '', intro: '',
      status: 'idle', activity: 'idle', phaseLabel: '等待任务', phaseDetail: '',
      actionText: '等待任务', progress: 0, progressKnown: false, phaseIndex: 0, phases: [],
      stepsCompleted: 0, totalSteps: null, todos: [], outputs: [], logs: [],
      startedAt: 0, completedAt: 0, elapsedMs: 0, updatedAt: this.now(), registryUpdatedAt: 0, lastActivityAt: 0,
      contextTokens: 0, outputTokens: 0, currentTool: null,
      agentId: 'claude', agentLabel: 'Claude', sessionKey: '',
      tokens: { contextTokens: 0, contextWindow: null, inputTotal: 0, cacheReadTotal: 0, cacheWriteTotal: 0, outputTotal: 0 },
      tokenHistory: [], subagents: [], errorCount: 0, lastError: null, cost: null, approval: null, approvalHint: null, stalled: false
    };
  }

  start() {
    if (this.timer) return;
    this._stopped = false;
    try { this.tick(); } catch (e) { /* keep alive */ }
    this._scheduleNext(this._nextPollDelay());
  }

  _nextPollDelay() {
    const states = this.sessionStates ? Array.from(this.sessionStates.values()) : [];
    const base = Math.max(250, Number(this.pollMs) || 500);
    if (states.some((s) => s.status === 'working' || s.status === 'awaiting_approval' || s.status === 'awaiting_input')) return base;
    if (states.length) return Math.max(1000, base * 2);
    // 空闲时降低文件扫描频率（500ms → 1.5s），有新会话写入后会自动回到快速轮询
    return Math.max(1500, base * 3);
  }

  _scheduleNext(delay) {
    if (this._stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this._stopped) return;
      try { this.tick(); } catch (e) { /* keep alive */ }
      this._scheduleNext(this._nextPollDelay());
    }, delay);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    this._stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.parsers.clear();
    this.sessionStates.clear();
    this.parser = null;
    this.currentSession = null;
  }

  setPricing(pricing) {
    this.pricing = pricing || null;
  }

  estimateCost(tokens, model) {
    if (!this.pricing) return { estimated: null, currency: 'CNY', reason: '未配置模型单价' };
    return estimateCost(tokens, model, this.pricing);
  }

  getAllStates() {
    return Array.from(this.sessionStates.values());
  }

  getSessionState(sessionId) {
    return this.sessionStates.get(sessionId) || null;
  }

  setForcedSession(sessionId) {
    this.forcedSessionId = sessionId || null;
    this.lastSignature = '';
    this.tick();
  }

  // 用户在托盘里手动指定要跟随的会话（粘性，不锁死；会话结束后可自动切到其他活跃会话）
  pinSession(sessionId) {
    if (!sessionId) return;
    this.forcedSessionId = null;
    this.stickySessionId = String(sessionId);
    this.lastSignature = '';
    this.tick();
  }

  listSessions() {
    const dir = path.join(this.claudeDir, 'sessions');
    let files;
    try { files = fs.readdirSync(dir); } catch (e) { return []; }
    const out = [];
    for (const f of files) {
      if (!/\.json$/i.test(f)) continue;
      const j = readJson(path.join(dir, f));
      if (!j || typeof j !== 'object' || !j.sessionId) continue;
      if (!pidAlive(j.pid)) continue;
      out.push(j);
    }
    return out;
  }

  findTranscript(session) {
    const projectsDir = path.join(this.claudeDir, 'projects');
    const sid = session.sessionId;
    const cacheKey = sid;
    const cached = this._scanCache[cacheKey];
    if (cached && safeStat(cached)) return cached;
    let dirs;
    try { dirs = fs.readdirSync(projectsDir, { withFileTypes: true }); } catch (e) { return null; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const p = path.join(projectsDir, d.name, sid + '.jsonl');
      if (safeStat(p)) {
        this._scanCache[cacheKey] = p;
        session.dirName = session.dirName || d.name;
        return p;
      }
    }
    return null;
  }

  newestFallbackSession() {
    const now = this.now();
    if (now - this._fallbackScanAt < 3000 && this._fallbackSession) return this._fallbackSession;
    this._fallbackScanAt = now;
    const projectsDir = path.join(this.claudeDir, 'projects');
    let dirs;
    try { dirs = fs.readdirSync(projectsDir, { withFileTypes: true }); } catch (e) { return null; }
    let best = null;
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      let files;
      try { files = fs.readdirSync(path.join(projectsDir, d.name)); } catch (e) { continue; }
      for (const f of files) {
        if (!/\.jsonl$/i.test(f)) continue;
        const p = path.join(projectsDir, d.name, f);
        const st = safeStat(p);
        if (!st) continue;
        if (!best || st.mtimeMs > best.mtimeMs) {
          best = { mtimeMs: st.mtimeMs, filePath: p, dirName: d.name, sessionId: f.replace(/\.jsonl$/i, '') };
        }
      }
    }
    if (!best) { this._fallbackSession = null; return null; }
    // 只追踪最近 30 分钟内有写入的会话，避免显示很久以前的历史
    if (now - best.mtimeMs > 30 * 60 * 1000) { this._fallbackSession = null; return null; }
    const sess = {
      sessionId: best.sessionId,
      cwd: '',
      name: decodeProjectDirName(best.dirName),
      status: (now - best.mtimeMs < RECENT_ACTIVITY_MS + 2000) ? 'busy' : 'idle',
      updatedAt: best.mtimeMs,
      dirName: best.dirName,
      filePath: best.filePath,
      fallback: true
    };
    this._fallbackSession = sess;
    return sess;
  }

  selectSession() {
    const list = this.listSessions();
    if (this.forcedSessionId) {
      const forced = list.filter((s) => s.sessionId === this.forcedSessionId)[0];
      if (forced) return this.attachTranscript(forced);
      const fb = this.newestFallbackSession();
      if (fb && fb.sessionId === this.forcedSessionId) return Object.assign({}, fb, { filePath: fb.filePath });
      // 没有注册表但指定了 sessionId：直接在 projects 下查找
      const found = this.findTranscript({ sessionId: this.forcedSessionId });
      if (found) {
        return { sessionId: this.forcedSessionId, cwd: '', name: this.forcedSessionId.slice(0, 8), status: 'busy', updatedAt: this.now(), filePath: found };
      }
      return null;
    }
    const now = this.now();
    const alive = list.filter((s) => {
      // 活跃会话：busy 且最近更新，或最近 90 秒内有更新
      if (s.status === 'busy') return now - (s.updatedAt || 0) < 15 * 60 * 1000;
      return now - (s.updatedAt || 0) < 90 * 1000;
    });
    alive.sort((a, b) => {
      const ab = a.status === 'busy' ? 0 : 1;
      const bb = b.status === 'busy' ? 0 : 1;
      if (ab !== bb) return ab - bb;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    // 1) 粘性会话：仍存活就继续跟随，避免多个工作会话之间来回切换；
    //    但旧会话长时间静默而其它会话正在活跃写入时让位（迟滞 3 秒，避免来回跳）
    if (this.stickySessionId) {
      const pinned = alive.filter((s) => s.sessionId === this.stickySessionId)[0];
      if (pinned) {
        const pinnedFresh = now - (pinned.updatedAt || 0) < STICKY_YIELD_MS;
        const fresher = alive.filter((s) => s.sessionId !== pinned.sessionId && s.status === 'busy' &&
          now - (s.updatedAt || 0) < 15000 && (s.updatedAt || 0) > (pinned.updatedAt || 0) + 3000)[0];
        if (fresher && !pinnedFresh) {
          // 让位：释放粘性，走默认选择（按活跃度取最新）
          this.stickySessionId = null;
        } else {
          const otherBusy = alive.some((s) => s.sessionId !== pinned.sessionId && s.status === 'busy' && now - (s.updatedAt || 0) < 90 * 1000);
          // 当前会话刚更新，或没有别的会话在工作（保留已完成状态展示）→ 保持跟随
          if (pinnedFresh || !otherBusy) {
            const attached = this.attachTranscript(pinned);
            if (attached) return attached;
          }
        }
      } else {
        // 粘性会话已结束/关闭，释放并走默认选择
        this.stickySessionId = null;
      }
    }

    // 2) 默认选择：按 busy 优先 + 最近更新；选中后固定下来
    for (const s of alive) {
      const attached = this.attachTranscript(s);
      if (attached) {
        this.stickySessionId = s.sessionId;
        return attached;
      }
    }
    const fb = this.newestFallbackSession();
    if (fb) this.stickySessionId = fb.sessionId;
    return fb;
  }

  attachTranscript(session) {
    const filePath = session.filePath || this.findTranscript(session);
    if (!filePath) return null;
    if (!session.cwd) {
      // 从 transcript 第一行尾部不一定有 cwd，尽力而为
      session.cwd = session.cwd || '';
    }
    return Object.assign({}, session, { filePath: filePath });
  }

  activeSessionsMeta(now) {
    const list = this.listSessions();
    const alive = list.filter((s) => {
      if (s.status === 'busy') return now - (s.updatedAt || 0) < 15 * 60 * 1000;
      return now - (s.updatedAt || 0) < 90 * 1000;
    });
    alive.sort((a, b) => {
      const ab = a.status === 'busy' ? 0 : 1;
      const bb = b.status === 'busy' ? 0 : 1;
      if (ab !== bb) return ab - bb;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    if (alive.length) return alive;
    const fb = this.newestFallbackSession();
    return fb ? [fb] : [];
  }

  computeSessionStates(now) {
    const metas = this.activeSessionsMeta(now);
    const states = [];
    const seen = new Set();
    for (const meta of metas) {
      const session = this.attachTranscript(meta);
      if (!session || !session.filePath) continue;
      const sid = session.sessionId;
      if (!sid) continue;
      seen.add(sid);
      let entry = this.parsers.get(sid);
      if (!entry || entry.filePath !== session.filePath) {
        try {
          entry = { parser: new TranscriptParser(session.filePath, this.now), filePath: session.filePath, meta: session };
        } catch (e) { continue; }
        this.parsers.set(sid, entry);
      } else {
        entry.meta = session;
        try { entry.parser.poll(); } catch (e) { /* keep state */ }
      }
      let state = null;
      try {
        state = entry.parser.getState(session, {
          now: now,
          approvalHeuristicMs: this.approvalHeuristicMs,
          suppressHeuristic: this.suppressHeuristic,
          estimateCost: (tokens, model) => this.estimateCost(tokens, model)
        });
      } catch (e) { continue; }
      state.agentId = 'claude';
      state.agentLabel = 'Claude';
      state.sessionKey = 'claude:' + sid;
      states.push(state);
    }
    // 清理已结束会话占用的解析器内存
    for (const sid of Array.from(this.parsers.keys())) {
      if (!seen.has(sid)) this.parsers.delete(sid);
    }
    return states;
  }

  chooseActive(states) {
    if (!states.length) return null;
    if (this.forcedSessionId) {
      const forced = states.filter((s) => s.sessionId === this.forcedSessionId)[0];
      if (forced) return forced;
    }
    const isUrgent = (s) => (s.status === 'awaiting_approval' || s.status === 'awaiting_input') && !isHeuristicAwaiting(s) ||
      (s.status === 'working' && !s.stalled);
    if (this.stickySessionId) {
      const sticky = states.filter((s) => s.sessionId === this.stickySessionId)[0];
      if (sticky) {
        const now = this.now();
        const stickyConfirmed = (sticky.status === 'awaiting_approval' || sticky.status === 'awaiting_input') && !isHeuristicAwaiting(sticky);
        if (stickyConfirmed) return sticky;
        const stickySeen = Math.max(sticky.registryUpdatedAt || 0, sticky.lastActivityAt || 0);
        const stickyFresh = now - stickySeen < STICKY_YIELD_MS;
        const fresher = states.filter((s) => {
          if (s === sticky || s.stalled) return false;
          if (!(s.status === 'working' || ((s.status === 'awaiting_approval' || s.status === 'awaiting_input') && !isHeuristicAwaiting(s)))) return false;
          const seen = Math.max(s.registryUpdatedAt || 0, s.lastActivityAt || 0);
          return now - seen < 15000 && seen > stickySeen + 3000;
        })[0];
        if (fresher && !stickyFresh) {
          // 粘性会话已静默较久，且存在更新鲜的活跃会话 → 让位（去抖：新会话需胜出 3 秒）
          this.stickySessionId = null;
        } else {
          const stickyUrgent = isUrgent(sticky);
          const otherUrgent = states.some((s) => s !== sticky && isUrgent(s));
          if (stickyUrgent || !otherUrgent) return sticky;
        }
      }
    }
    const score = (s) => {
      const heuristicAwait = isHeuristicAwaiting(s);
      if (s.status === 'awaiting_approval') return heuristicAwait ? 70 : 100;
      if (s.status === 'awaiting_input') return heuristicAwait ? 65 : 90;
      if (s.status === 'working') return s.stalled ? 55 : 80;
      if (s.status === 'paused') return 50;
      if (s.status === 'error') return 40;
      if (s.status === 'done') return 30;
      return 10;
    };
    const sorted = states.slice().sort((a, b) => {
      const d = score(b) - score(a);
      if (d !== 0) return d;
      return (b.lastActivityAt || b.updatedAt || 0) - (a.lastActivityAt || a.updatedAt || 0);
    });
    const chosen = sorted[0];
    if (chosen) this.stickySessionId = chosen.sessionId;
    return chosen;
  }

  emitSessions(states, now) {
    const sig = states.map((s) => [s.sessionKey, s.status, s.shortTitle, s.phaseLabel, s.phaseDetail, s.progress, s.progressKnown, s.stepsCompleted, s.lastActivityAt, s.approval && s.approval.id, s.approvalHint && s.approvalHint.id, s.stalled ? 1 : 0, s.errorCount, (s.subagents || []).length].join(':')).join('|');
    if (sig === this.lastSessionsSignature) {
      const active = states.some((s) => s.status === 'working' || s.status === 'awaiting_approval' || s.status === 'awaiting_input');
      if (!active || now - this.lastSessionsEmitAt < 1000) return;
    }
    this.lastSessionsSignature = sig;
    this.lastSessionsEmitAt = now;
    this.emit('sessions', states);
  }

  tick() {
    const now = this.now();
    const states = this.computeSessionStates(now);
    this.sessionStates = new Map();
    for (const st of states) this.sessionStates.set(st.sessionId, st);
    const active = this.chooseActive(states);
    if (!active) {
      this.parser = null;
      this.currentSession = null;
      const idle = this.emptyState();
      idle.updatedAt = now;
      this.currentState = idle;
      this.emitState(idle);
      this.emitSessions([], now);
      return;
    }
    const entry = this.parsers.get(active.sessionId);
    this.parser = entry ? entry.parser : null;
    this.currentSession = entry ? entry.meta : null;
    this.currentState = active;
    this.emitState(active);
    this.emitSessions(states, now);
  }

  emitState(state) {
    this.currentState = state;
    const now = this.now();
    const sig = [
      state.sessionId, state.status, state.title, state.phaseLabel, state.phaseDetail,
      state.progress, state.progressKnown, state.stepsCompleted, state.totalSteps,
      (state.phases || []).map((p) => p.state + ':' + p.label).join('|'),
      (state.outputs || []).join('|'), (state.logs || []).length,
      state.logs && state.logs.length ? state.logs[state.logs.length - 1].t + state.logs[state.logs.length - 1].text : '',
      state.model, state.contextTokens,
      state.approvalHint && state.approvalHint.id, state.stalled ? 1 : 0
    ].join('\u0001');
    if (sig === this.lastSignature) {
      const active = state.status === 'working' || state.status === 'awaiting_approval' || state.status === 'awaiting_input';
      if (!active || now - this.lastEmitAt < 1000) return;
    }
    this.lastSignature = sig;
    this.lastEmitAt = now;
    this.emit('state', state);
  }
}

module.exports = {
  ClaudeWatcher,
  TranscriptParser,
  describeTool,
  summaryOfPrompt,
  cleanText,
  isLongRunningTool,
  DONE_GRACE_MS,
  PENDING_STALL_MS,
  ABANDON_SETTLE_MS,
  STICKY_YIELD_MS
};
