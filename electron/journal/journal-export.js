/*
 * MOMO 桌宠 · 工作手账 · 导出（Markdown / JSON）与脱敏（纯 Node，无 Electron 依赖）
 */
'use strict';

const os = require('os');

const SECRET_PATTERNS = [
  /\b(?:sk-ant-|sk-)[A-Za-z0-9_\-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9\-]{10,}\b/g
];
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._\-]{10,}/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+\-]+@([A-Za-z0-9.\-]+\.[A-Za-z]{2,})\b/g;

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactText(text) {
  let s = String(text == null ? '' : text);
  const home = os.homedir();
  if (home) {
    const variants = [home, home.replace(/\\/g, '/'), home.replace(/\//g, '\\')];
    for (const v of variants) {
      if (v && v.length > 2) s = s.replace(new RegExp(escapeRegExp(v), 'gi'), '~');
    }
  }
  // 通用用户目录形态：C:\Users\name / /home/name / /Users/name
  s = s.replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, '~');
  s = s.replace(/\/home\/[^/\s"'`]+/g, '~');
  s = s.replace(/\/Users\/[^/\s"'`]+/g, '~');
  for (const re of SECRET_PATTERNS) s = s.replace(re, '[已脱敏]');
  s = s.replace(BEARER_RE, 'Bearer [已脱敏]');
  s = s.replace(EMAIL_RE, '***@$1');
  return s;
}

function maybeRedact(text, enabled) {
  return enabled === false ? String(text == null ? '' : text) : redactText(text);
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function fmtClock(ts) {
  const d = new Date(Number(ts) || 0);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function fmtDuration(ms) {
  ms = Math.max(0, Number(ms) || 0);
  if (ms < 60000) return Math.round(ms / 1000) + ' 秒';
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 60) return totalMin + ' 分 ' + Math.round((ms % 60000) / 1000) + ' 秒';
  const h = Math.floor(totalMin / 60);
  return h + ' 小时 ' + (totalMin % 60) + ' 分';
}
function fmtTokens(n) {
  n = Number(n) || 0;
  if (n >= 100000000) return (n / 100000000).toFixed(2).replace(/\.?0+$/, '') + ' 亿';
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
  return String(Math.round(n));
}
function mdCell(v) {
  return String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const RANGE_NAMES = { today: '今日', yesterday: '昨天', week: '本周', month: '本月', all: '全部', '7d': '近 7 天', '30d': '近 30 天', custom: '自定义' };

function exportMarkdown(overview, opts) {
  opts = opts || {};
  const redact = opts.redact !== false;
  const o = overview || {};
  const k = o.kpis || {};
  const r = o.range || {};
  const t = k.tokens || {};
  const c = k.cost || {};
  const lines = [];
  lines.push('# MOMO 工作手账 · ' + (RANGE_NAMES[r.preset] || r.preset || '') + '（' + (r.fromDate || '') + ' ~ ' + (r.toDate || '') + '）');
  lines.push('');
  lines.push('> 导出时间：' + new Date(opts.now || Date.now()).toLocaleString() + ' · 数据仅来自本机 Agent 会话记录，完全离线生成' + (redact ? ' · 已脱敏' : '') + (o.demo ? ' · 演示数据' : ''));
  lines.push('');
  lines.push('## 总览');
  lines.push('');
  lines.push('| 指标 | 数值 |');
  lines.push('|---|---|');
  lines.push('| 会话数 | ' + (k.sessions || 0) + ' |');
  lines.push('| 提问数 | ' + (k.prompts || 0) + ' |');
  lines.push('| 完成工作（有结束标记） | ' + (k.doneTurns || 0) + ' |');
  lines.push('| 有效工作时长 | ' + fmtDuration(k.activeMs) + '（模型 ' + fmtDuration(k.apiMs) + ' · 工具 ' + fmtDuration(k.toolMs) + '） |');
  lines.push('| 任务跨度 / 空等 | ' + fmtDuration(k.wallMs) + ' / ' + fmtDuration(k.waitMs) + ' |');
  lines.push('| 改动文件 | ' + (k.filesChanged || 0) + ' 个 |');
  lines.push('| 执行命令 | ' + (k.commands || 0) + ' 条 |');
  lines.push('| 完成待办 | ' + (k.todosDone || 0) + ' 条 |');
  lines.push('| 失败步骤 | ' + (k.failedSteps || 0) + ' 次 |');
  lines.push('| Token 总量 | ' + (t.total || 0) + '（输入 ' + (t.input || 0) + ' · 输出 ' + (t.output || 0) + ' · 缓存读 ' + (t.cacheRead || 0) + ' · 缓存写 ' + (t.cacheWrite || 0) + '） |');
  lines.push('| 缓存命中率 | ' + Math.round((t.cacheHitRate || 0) * 100) + '% |');
  lines.push('| 估算费用 | ' + (c.estimated != null ? '≈ ' + c.estimated + ' ' + (c.currency || 'CNY') + '（覆盖 ' + Math.round((c.coverage || 0) * 100) + '%）' : '未配置模型单价') + ' |');
  lines.push('');

  const daily = Array.isArray(o.daily) ? o.daily : [];
  if (daily.length) {
    lines.push('## 每日明细');
    lines.push('');
    lines.push('| 日期 | 提问 | 完成 | 有效工作 | 空等 | Tokens |');
    lines.push('|---|---|---|---|---|---|');
    for (const d of daily) lines.push('| ' + d.date + ' | ' + d.prompts + ' | ' + d.doneTurns + ' | ' + fmtDuration(d.activeMs) + ' | ' + fmtDuration(d.waitMs) + ' | ' + fmtTokens(d.tokens) + ' |');
    lines.push('');
  }

  const prompts = Array.isArray(o.prompts) ? o.prompts : [];
  lines.push('## 你问了什么（' + (k.prompts || 0) + ' 条' + (prompts.length < (k.prompts || 0) ? '，列出最近 ' + prompts.length + ' 条' : '') + '）');
  lines.push('');
  for (const p of prompts) {
    const head = '### ' + (r.fromDate || '') + ' ' + fmtClock(p.promptAt) + ' · ' + (p.project || '') + ' · ' + (p.agentLabel || p.agent || '');
    lines.push(head);
    lines.push('');
    lines.push('> ' + maybeRedact(p.prompt || '（未记录正文）', redact).replace(/\r?\n/g, '\n> '));
    lines.push('');
    lines.push('- 结果：' + (p.endReason === 'done' ? '已完成' : p.endReason === 'aborted' ? '已中断' : p.endReason === 'open' ? '未结束 / 进行中' : '被下一条提问截断') +
      ' · 有效 ' + fmtDuration(p.activeMs) + ' · ' + (p.steps || 0) + ' 步 · ' + fmtTokens(p.tokens && p.tokens.total) + ' tokens' +
      (p.errors ? ' · ' + p.errors + ' 次失败' : '') + (p.cost != null ? ' · 估算 ' + p.cost + ' ' + (c.currency || 'CNY') : ''));
    if (p.reply) lines.push('- 回复：' + maybeRedact(p.reply, redact));
    lines.push('');
  }

  const d = o.deliverables || {};
  lines.push('## 做了哪些工作');
  lines.push('');
  lines.push('### 改动的文件（' + (k.filesChanged || 0) + ' 个）');
  lines.push('');
  for (const f of (d.files || []).slice(0, 30)) {
    lines.push('- `' + maybeRedact(f.path, redact) + '` · ' + (f.ops || []).join('/') + ' · ≈ +' + (f.add || 0) + ' −' + (f.del || 0) + ' · ' + (f.count || 1) + ' 次');
  }
  if (!(d.files || []).length) lines.push('- （无）');
  lines.push('');
  lines.push('### 执行过的命令（' + (k.commands || 0) + ' 条，列出最近 ' + Math.min(15, (d.commands || []).length) + ' 条）');
  lines.push('');
  for (const cmd of (d.commands || []).slice(0, 15)) {
    lines.push('- ' + (cmd.status === 'error' ? '✗' : '✓') + ' `' + maybeRedact((cmd.desc ? cmd.desc + ' · ' : '') + (cmd.cmd || ''), redact) + '`' + (cmd.ms ? ' · ' + fmtDuration(cmd.ms) : ''));
  }
  if (!(d.commands || []).length) lines.push('- （无）');
  lines.push('');
  lines.push('### 完成的待办（' + (k.todosDone || 0) + ' 条）');
  lines.push('');
  for (const td of (d.todos || []).slice(0, 20)) lines.push('- [x] ' + maybeRedact(td.content || '', redact) + '（' + (td.project || '') + '）');
  if (!(d.todos || []).length) lines.push('- （无）');
  lines.push('');

  const models = Array.isArray(o.byModel) ? o.byModel : [];
  if (models.length) {
    lines.push('## 模型分布');
    lines.push('');
    lines.push('| 模型 | Tokens | 请求数 | 估算费用 |');
    lines.push('|---|---|---|---|');
    for (const m of models) {
      const mt = m.tokens || {};
      lines.push('| ' + mdCell(m.model) + ' | ' + (mt.total || 0) + ' | ' + (mt.requests || 0) + ' | ' + (m.priced ? (m.cost != null ? m.cost + ' ' + (c.currency || 'CNY') : '—') : '未计价') + ' |');
    }
    lines.push('');
  }
  const tools = Array.isArray(o.tools) ? o.tools : [];
  if (tools.length) {
    lines.push('## 工具调用');
    lines.push('');
    for (const tl of tools.slice(0, 10)) lines.push('- ' + (tl.label || tl.name) + '（' + tl.name + '）× ' + tl.count + (tl.errors ? '，失败 ' + tl.errors : '') + ' · ' + fmtDuration(tl.totalMs));
    lines.push('');
  }

  const digestText = opts.digestText || (o.digest && (o.digest.ai && o.digest.ai.text)) || (o.digest && o.digest.template) || '';
  if (digestText) {
    lines.push('## 小结');
    lines.push('');
    lines.push(maybeRedact(digestText, redact));
    lines.push('');
  }

  lines.push('---');
  lines.push('口径说明：有效工作时长 = 模型调用区间 ∪ 工具执行区间；Token 为 input + output + cacheRead + cacheWrite，同一 API 响应按 requestRef / message.id 去重；费用为按本地 model-pricing.json 的估算值，未定价模型不计入。');
  return lines.join('\n') + '\n';
}

function exportJson(overview, opts) {
  opts = opts || {};
  const redact = opts.redact !== false;
  const o = overview || {};
  const payload = {
    schema: 1,
    exportedAt: opts.now || Date.now(),
    redacted: redact,
    demo: !!o.demo,
    range: o.range || null,
    filters: o.filters || null,
    kpis: o.kpis || null,
    daily: o.daily || [],
    byAgent: o.byAgent || [],
    byProject: o.byProject || [],
    byModel: o.byModel || [],
    tools: o.tools || [],
    deliverables: o.deliverables || null,
    prompts: o.prompts || [],
    digest: o.digest || null
  };
  let text = JSON.stringify(payload, null, 2);
  if (redact) text = redactText(text);
  return text + '\n';
}

module.exports = { redactText, maybeRedact, exportMarkdown, exportJson, fmtDuration, fmtTokens };
