/*
 * MOMO 桌宠 · 工作手账 · transcript 行解析器（纯 Node，无 Electron 依赖）
 *
 * 职责：把 Claude Code / CC-GUI 与 Codex CLI 的 JSONL 行解析为「归一化事件」，
 *       交给 journal-metrics.applyEvent 做轮次切分、去重与统计。
 * 约定：解析必须容错——未知条目、字段缺失、格式漂移都只跳过该条，不抛异常。
 */
'use strict';

const { num, clean } = require('./journal-metrics');

const PARSER_VERSION = 1;

// 行级预过滤：只有包含这些片段的行才值得 JSON.parse（避免解析大体积 api-request 等记录）
const CLAUDE_MARKERS = ['"type":"user"', '"type":"assistant"', '"type":"call-started"', '"type":"last-prompt"', '"type":"cost-state"', '"type":"summary"'];
const CODEX_MARKERS = ['"type":"session_meta"', '"type":"response_item"', '"type":"event_msg"', '"type":"user_message"', '"type":"token_count"', '"type":"task_complete"'];

function lineInteresting(buf, agent) {
  // 原始请求体体积大且与统计无关：在解析前直接跳过
  if (buf.indexOf('"api-request') >= 0) return false;
  const markers = agent === 'codex' ? CODEX_MARKERS.concat(CLAUDE_MARKERS) : CLAUDE_MARKERS;
  for (let i = 0; i < markers.length; i++) {
    if (buf.indexOf(markers[i]) >= 0) return true;
  }
  return false;
}

function parseTs(v, fallback) {
  if (typeof v === 'number' && isFinite(v)) return v > 0 ? v : (fallback || 0);
  if (typeof v === 'string' && v) {
    const n = Date.parse(v);
    if (isFinite(n)) return n;
    const numV = Number(v);
    if (isFinite(numV) && numV > 0) return numV;
  }
  return fallback || 0;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => {
      if (typeof c === 'string') return c;
      if (c && typeof c === 'object') return c.text || c.input_text || c.output_text || '';
      return '';
    }).join(' ').trim();
  }
  if (content && typeof content === 'object') return content.text || '';
  return '';
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch (e) { return { command: raw }; }
  }
  return {};
}

/* ------------------------------ Claude Code / CC-GUI ------------------------------ */

const INTERRUPT_RE = /^\[Request (?:interrupted by user|cancelled)/i;

function isRealClaudePrompt(text, j) {
  if (j.isMeta || j.isSidechain || j.isCompactSummary || j.isVisibleInTranscriptOnly) return false;
  if (j.promptSource === 'system' || j.turnOrigin === 'task_notification') return false;
  if (/^<[a-z][\w-]*>/.test(text)) return false; // 本地命令 / 系统注入消息
  if (/^Caveat:/.test(text)) return false;
  if (/^This session is being continued from a previous conversation\b/.test(text)) return false;
  return true;
}

function usageOf(u) {
  if (!u || typeof u !== 'object') return null;
  const details = u.output_tokens_details && typeof u.output_tokens_details === 'object' ? u.output_tokens_details : {};
  const thinking = num(details.thinking_tokens != null ? details.thinking_tokens : (u.thinking_tokens != null ? u.thinking_tokens : 0));
  const out = {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
    thinking
  };
  if (!out.input && !out.output && !out.cacheRead && !out.cacheWrite) return null;
  return out;
}

function parseClaudeJson(j, opts) {
  opts = opts || {};
  const events = [];
  if (!j || typeof j !== 'object') return events;
  const fallbackTs = opts.fallbackTs || 0;
  const baseSide = !!(opts.sidechain || j.isSidechain);

  if (j.type === 'summary') {
    if (j.summary) events.push({ kind: 'summary', ts: parseTs(j.timestamp, fallbackTs), title: String(j.summary) });
    return events;
  }
  if (j.type === 'cost-state') {
    events.push({
      kind: 'reported_cost', ts: parseTs(j.timestamp, fallbackTs),
      data: {
        usd: Number(j.totalCostUSD),
        apiDurationMs: num(j.totalAPIDuration),
        toolDurationMs: num(j.totalToolDuration),
        linesAdded: num(j.totalLinesAdded),
        linesRemoved: num(j.totalLinesRemoved)
      }
    });
    return events;
  }
  if (j.type === 'last-prompt') {
    return events; // 仅提示词快照、无时间戳，不作为事件（标题由首条真实提问生成）
  }
  if (j.type === 'call-started') {
    if (baseSide) return events;
    const id = String(j.toolUseId || j.toolUseID || '');
    const ts = parseTs(j.timestamp, fallbackTs);
    if (id) events.push({ kind: 'tool_use', ts, id, name: j.name || 'tool', input: j.input && typeof j.input === 'object' ? j.input : {}, sidechain: false });
    return events;
  }
  if (j.type === 'user') {
    const ts = parseTs(j.timestamp, fallbackTs);
    const msg = j.message || {};
    const content = msg.content;
    if (typeof content === 'string') {
      const text = content.trim();
      if (!text) return events;
      if (INTERRUPT_RE.test(text)) {
        if (!baseSide) events.push({ kind: 'interrupt', ts: Math.max(ts, fallbackTs) });
        return events;
      }
      if (j.isCompactSummary) return events;
      if (baseSide || !isRealClaudePrompt(text, j)) {
        if (!baseSide) events.push({ kind: 'filtered' });
        return events;
      }
      events.push({
        kind: 'prompt', ts, text,
        id: String(j.promptId || j.uuid || ''),
        source: String(j.promptSource || j.turnOrigin || 'human'),
        cwd: String(j.cwd || ''), gitBranch: String(j.gitBranch || ''), sessionId: String(j.sessionId || '')
      });
      return events;
    }
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || block.type !== 'tool_result') continue;
        events.push({ kind: 'tool_result', ts, id: String(block.tool_use_id || ''), isError: !!block.is_error, text: clean(contentText(block.content), 120) });
      }
    }
    return events;
  }
  if (j.type === 'assistant') {
    const msg = j.message || {};
    const ts = parseTs(j.timestamp, fallbackTs);
    if (j.cwd || j.gitBranch || j.sessionId) events.push({ kind: 'meta', ts, cwd: j.cwd, gitBranch: j.gitBranch, sessionId: j.sessionId });
    const usage = usageOf(msg.usage);
    if (usage) {
      // 同一次 API 响应会按 content block 写入多条 assistant 条目：用 requestRef || message.id 去重
      const key = String(j.requestRef || msg.id || j.uuid || '');
      events.push({ kind: 'usage', ts, key, model: String(msg.model || j.requestedModel || ''), usage, sidechain: baseSide });
    }
    const content = msg.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'tool_use') {
          if (baseSide) continue;
          events.push({ kind: 'tool_use', ts, id: String(block.id || ('tu-' + ts)), name: String(block.name || 'tool'), input: block.input && typeof block.input === 'object' ? block.input : {}, sidechain: false });
        } else if (block.type === 'text' && !baseSide && block.text) {
          events.push({ kind: 'text', ts, text: String(block.text) });
        }
      }
    }
    if (msg.stop_reason && !baseSide) events.push({ kind: 'stop', ts, reason: String(msg.stop_reason) });
    return events;
  }
  return events;
}

/* ------------------------------ Codex CLI ------------------------------ */

function parseCodexJson(j, opts) {
  opts = opts || {};
  const events = [];
  if (!j || typeof j !== 'object') return events;
  const p = (j.payload && typeof j.payload === 'object') ? j.payload : j;
  const top = String(j.type || '');
  const sub = String(p.type || '');
  const ts = parseTs(j.timestamp || p.timestamp, opts.fallbackTs || 0);

  if (top === 'session_meta' || sub === 'session_meta') {
    const cwd = String(p.cwd || (p.meta && p.meta.cwd) || '');
    const gitBranch = String((p.git && p.git.branch) || (p.git && p.git.commit) || '');
    if (p.model) opts.model = String(p.model);
    if (cwd && !opts.cwd) opts.cwd = cwd;
    events.push({ kind: 'meta', ts, cwd, sessionId: String(p.id || p.session_id || ''), gitBranch });
    return events;
  }
  if (p.cwd && !opts.cwd) opts.cwd = String(p.cwd);
  if (p.model && !opts.model) opts.model = String(p.model);
  const model = String(opts.model || 'codex');

  // 用户消息
  if (sub === 'user_message' || top === 'user_message' || (top === 'response_item' && p.role === 'user')) {
    const txt = contentText(p.message || p.content || p.text || p.input || '').trim();
    if (!txt) return events;
    if (/^\[Request (?:interrupted by user|cancelled)/i.test(txt)) { events.push({ kind: 'interrupt', ts }); return events; }
    if (/^<[a-z][\w-]*>/.test(txt) || /^Caveat:/.test(txt) || /^# AGENTS\.md instructions/i.test(txt)) { events.push({ kind: 'filtered' }); return events; }
    events.push({ kind: 'prompt', ts, text: txt, source: String(p.channel || 'human'), cwd: String(opts.cwd || ''), gitBranch: '' });
    return events;
  }
  // 助手文字
  if ((top === 'response_item' && p.role === 'assistant' && (p.type === 'message' || p.content)) || sub === 'agent_message' || sub === 'assistant_message') {
    const txt = contentText(p.content || p.message || p.text || '');
    if (txt.trim()) events.push({ kind: 'text', ts, text: txt });
    return events;
  }
  // 工具调用
  if (sub === 'function_call' || sub === 'custom_tool_call' || sub === 'local_shell_call' || top === 'function_call' || top === 'custom_tool_call') {
    const id = String(p.call_id || p.id || p.tool_call_id || ('call-' + ts));
    const name = String(p.name || (sub === 'local_shell_call' ? 'local_shell' : 'tool'));
    events.push({ kind: 'tool_use', ts, id, name, input: parseArgs(p.arguments || p.input || p.action || p) });
    return events;
  }
  if (sub === 'web_search_call' || top === 'web_search_call') {
    events.push({ kind: 'tool_use', ts, id: String(p.id || ('ws-' + ts)), name: 'web_search', input: { query: p.query || (p.action && p.action.query) || '' } });
    return events;
  }
  // 工具结果
  if (sub === 'function_call_output' || sub === 'custom_tool_call_output' || sub === 'local_shell_call_output' || top === 'function_call_output') {
    const id = String(p.call_id || p.id || p.tool_call_id || '');
    const out = p.output != null ? p.output : (p.result != null ? p.result : p.content);
    const outText = contentText(out);
    let isErr = !!p.is_error;
    if (!isErr && typeof outText === 'string' && /^(error:|failed|exit code [1-9])/i.test(outText.trim())) isErr = true;
    events.push({ kind: 'tool_result', ts, id, isError: isErr, text: clean(outText, 120) });
    return events;
  }
  // Token 统计：total_token_usage 为会话累计值，取非负增量；回退（上下文压缩等）时基线跟随新值、不产生负增量
  const info = p.info && typeof p.info === 'object' ? p.info : ((sub === 'token_count' || top === 'token_count') ? p : null);
  if (info) {
    const usage = (info.info && info.info.total_token_usage) || info.total_token_usage;
    if (usage && typeof usage === 'object') {
      const state = opts.codexState || (opts.codexState = { inputRaw: 0, cached: 0, output: 0 });
      const cur = {
        inputRaw: num(usage.input_tokens),
        cached: num(usage.cached_input_tokens != null ? usage.cached_input_tokens : usage.cache_read_input_tokens),
        output: num(usage.output_tokens)
      };
      const dRaw = Math.max(0, cur.inputRaw - (state.inputRaw || 0));
      const dCached = Math.min(Math.max(0, cur.cached - (state.cached || 0)), dRaw);
      const dOut = Math.max(0, cur.output - (state.output || 0));
      state.inputRaw = cur.inputRaw;
      state.cached = cur.cached;
      state.output = cur.output;
      if (dRaw || dCached || dOut) {
        // OpenAI / Codex 语义：input_tokens 包含 cached_input_tokens，新鲜输入需扣除缓存命中部分
        const fresh = Math.max(0, dRaw - dCached);
        events.push({
          kind: 'usage', ts,
          key: 'cx:' + ts + ':' + cur.inputRaw + ':' + cur.cached + ':' + cur.output,
          model,
          usage: { input: fresh, output: dOut, cacheRead: dCached, cacheWrite: 0, thinking: 0 }
        });
      }
    }
    return events;
  }
  // 轮次完成
  if (sub === 'task_complete' || sub === 'turn_complete' || sub === 'turn.completed' || top === 'task_complete' || top === 'turn_complete') {
    events.push({ kind: 'stop', ts, reason: 'end_turn' });
    return events;
  }
  return events;
}

module.exports = {
  PARSER_VERSION,
  lineInteresting,
  parseTs,
  parseClaudeJson,
  parseCodexJson,
  contentText,
  parseArgs,
  isRealClaudePrompt,
  INTERRUPT_RE
};
