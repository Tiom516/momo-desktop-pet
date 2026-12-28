/*
 * MOMO 桌宠 · 工作手账演示数据（浏览器演示 / 无 Electron 环境）
 * 与主进程 journal-service 的 DTO 同构，带 demo: true 标记；不读取任何真实文件。
 */
(function (root) {
  'use strict';

  var DEMO_PRICING = { currency: 'CNY', models: { 'deepseek-v4-flash': { input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2 } } };
  var RANGE_NAMES = { today: '今日', yesterday: '昨天', week: '本周', month: '本月', all: '全部', '7d': '近 7 天', '30d': '近 30 天', custom: '自定义' };
  var AGENT_LABELS = { claude: 'Claude', codex: 'Codex' };

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtDate(ts) { var d = new Date(ts); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function startOfDay(ts) { var d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
  function addDays(ts, n) { var d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime(); }
  function endOfDay(ts) { return addDays(startOfDay(ts), 1) - 1; }
  function round4(n) { return Math.round((Number(n) || 0) * 10000) / 10000; }
  function tokTotal(t) { return (t.input || 0) + (t.output || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0); }
  function fmtDur(ms) {
    ms = Math.max(0, Number(ms) || 0);
    if (ms < 60000) return Math.round(ms / 1000) + ' 秒';
    var min = Math.floor(ms / 60000);
    if (min < 60) return min + ' 分钟';
    return Math.floor(min / 60) + ' 小时' + (min % 60 ? ' ' + (min % 60) + ' 分钟' : '');
  }
  function fmtTok(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(2).replace(/\.?0+$/, '') + ' 亿';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
    return String(Math.round(n));
  }

  function modelCost(model, m) {
    var rate = DEMO_PRICING.models[model];
    if (!rate) return null;
    var t = m || {};
    return round4(((t.input || 0) * rate.input + (t.output || 0) * rate.output + (t.cacheRead || 0) * rate.cacheRead + (t.cacheWrite || 0) * rate.cacheWrite) / 1000000);
  }

  function buildData() {
    var now = Date.now();
    var base = startOfDay(now);
    var at = function (dayOff, h, m) { var d = new Date(base); d.setDate(d.getDate() + dayOff); d.setHours(h, m, 0, 0); return d.getTime(); };
    var U = function (input, output, cacheRead, cacheWrite) { return { input: input, output: output, cacheRead: cacheRead, cacheWrite: cacheWrite, total: input + output + cacheRead + cacheWrite }; };
    var S1 = { key: 'demo:claude:9f1c2a7e', agent: 'claude', agentLabel: 'Claude', sessionId: '9f1c2a7e', project: 'MOMO桌宠', gitBranch: 'main', title: '帮我在桌宠中增加和设计新的功能，能够整理统计…', model: 'deepseek-v4-flash' };
    var S2 = { key: 'demo:claude:7b2d4c11', agent: 'claude', agentLabel: 'Claude', sessionId: '7b2d4c11', project: '示例项目', gitBranch: 'main', title: '整理本周 12 份客户访谈纪要，提炼 5 条产品洞察', model: 'deepseek-v4-flash' };
    var S3 = { key: 'demo:codex:r-2026-001', agent: 'codex', agentLabel: 'Codex', sessionId: 'r-2026-001', project: 'blog', gitBranch: 'main', title: '给博客加一个 RSS 订阅，并补上站点地图', model: 'gpt-5-codex' };
    function step(kind, tool, label, detail, startedAt, ms, status, error) {
      return { kind: kind, tool: tool, label: label, detail: detail, startedAt: startedAt, endedAt: startedAt + ms, ms: ms, status: status || 'done', error: error || '' };
    }
    function turn(s, i, t) {
      var hh = Math.floor(t.promptAt / 3600000) % 24;
      var mm = Math.floor(t.promptAt / 60000) % 60;
      var models = {}; models[t.model] = t.tokens;
      var out = {
        id: 't' + (i + 1), prompt: t.prompt, promptAt: t.promptAt, source: 'human', endedAt: t.promptAt + t.wallMs, endReason: 'done',
        activeMs: t.activeMs, apiMs: t.apiMs, toolMs: t.toolMs, waitMs: t.waitMs || 0, wallMs: t.wallMs,
        tokens: { input: t.tokens.input, output: t.tokens.output, cacheRead: t.tokens.cacheRead, cacheWrite: t.tokens.cacheWrite, thinking: 0, total: tokTotal(t.tokens), requests: t.tokens.requests },
        models: models, subagentTokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 0, requests: 0 },
        steps: t.steps || [], actions: { filesChanged: t.files || [], commands: t.commands || [], searches: t.searches || [], web: [], todos: t.todos || [], subagents: t.subagents || [] },
        errors: t.errors || 0, reply: t.reply || '', replyChars: (t.reply || '').length,
        stepsCount: (t.steps || []).length, model: t.model, cost: modelCost(t.model, t.tokens), costConfigured: true, costCoverage: modelCost(t.model, t.tokens) != null ? 1 : 0,
        modelCosts: (function () { var o = {}; o[t.model] = { estimated: modelCost(t.model, t.tokens), priced: modelCost(t.model, t.tokens) != null, tokens: tokTotal(t.tokens) }; return o; })()
      };
      out._project = s.project; out._agent = s.agent; out._session = s; out._clock = pad2(hh) + ':' + pad2(mm);
      return out;
    }

    /* ---------------- 今日 · S1（MOMO桌宠） ---------------- */
    var a0 = at(0, 9, 12);
    var s1t1 = turn(S1, 0, {
      prompt: '帮我在桌宠中增加和设计新的功能，能够整理统计出使用 Agent 都提问了哪些问题，做了哪些工作，花费了多少时间和多少 Token',
      reply: '已完成「工作手账」设计文档与数据模型，并补齐了单元测试。',
      promptAt: a0, wallMs: 318000, activeMs: 318000, apiMs: 132000, toolMs: 186000, waitMs: 0, model: 'deepseek-v4-flash',
      tokens: U(3200, 18500, 1280000, 42000), tokensRequests: 34,
      steps: [
        step('read', 'Read', '读取文件', 'task.js', a0 + 20000, 400),
        step('search', 'Grep', '检索代码', 'journal', a0 + 25000, 600),
        step('task', 'Agent', '处理子任务', '调研同类方案', a0 + 30000, 96000),
        step('edit', 'Edit', '编写代码', 'journal-service.js', a0 + 128000, 1800),
        step('write', 'Write', '编写代码', 'journal.js', a0 + 132000, 900),
        step('bash', 'Bash', '执行命令', '运行全部单测', a0 + 140000, 42000)
      ],
      files: [
        { path: 'electron/journal/journal-service.js', ops: ['edit'], add: 210, del: 18, ts: a0 + 128000 },
        { path: 'src/task/journal.js', ops: ['write'], add: 412, del: 0, ts: a0 + 132000 },
        { path: 'docs/JOURNAL-DESIGN.md', ops: ['write'], add: 620, del: 0, ts: a0 + 136000 }
      ],
      commands: [{ cmd: 'npm run test:unit', desc: '运行全部单测', status: 'done', ms: 42000, ts: a0 + 140000 }],
      todos: [{ content: '设计数据模型与统计口径', status: 'completed' }, { content: '实现增量索引器', status: 'completed' }, { content: '补全单元测试', status: 'completed' }],
      subagents: [{ name: '调研同类方案', status: 'done', ms: 96000, ts: a0 + 30000 }]
    });
    s1t1.tokens.requests = 34;

    var a1 = at(0, 11, 32);
    var s1t2 = turn(S1, 1, {
      prompt: '把工作手账接进任务台，并加一个「今日手账」入口',
      reply: '已接入手账视图与任务台入口，筛选、图表、会话详情都可以用了。',
      promptAt: a1, wallMs: 196000, activeMs: 196000, apiMs: 74000, toolMs: 122000, waitMs: 0, model: 'deepseek-v4-flash',
      tokens: U(1500, 9200, 640000, 18000), tokensRequests: 17,
      steps: [
        step('read', 'Read', '读取文件', 'index.html', a1 + 8000, 300),
        step('edit', 'Edit', '编写代码', 'index.html', a1 + 14000, 1200),
        step('edit', 'Edit', '编写代码', 'task.css', a1 + 20000, 1600),
        step('bash', 'Bash', '执行命令', '运行 i18n 检查', a1 + 60000, 3000)
      ],
      files: [
        { path: 'src/task/index.html', ops: ['edit'], add: 36, del: 2, ts: a1 + 14000 },
        { path: 'src/task/journal.js', ops: ['edit'], add: 120, del: 8, ts: a1 + 18000 },
        { path: 'src/task/task.css', ops: ['edit'], add: 210, del: 0, ts: a1 + 20000 }
      ],
      commands: [{ cmd: 'npm run test:i18n', desc: '运行 i18n 检查', status: 'done', ms: 3000, ts: a1 + 60000 }],
      todos: [{ content: '接入任务台视图切换', status: 'completed' }, { content: '实现纯 SVG 图表', status: 'completed' }]
    });
    s1t2.tokens.requests = 17;

    var a2 = at(0, 14, 5);
    var s1t3 = turn(S1, 2, {
      prompt: '为什么 Safari 下登录页还是错位？先只定位，不要改代码',
      reply: '已定位：flex 子项缺少 min-width: 0 导致内容撑开容器。',
      promptAt: a2, wallMs: 96000, activeMs: 88000, apiMs: 40000, toolMs: 48000, waitMs: 8000, model: 'deepseek-v4-flash',
      tokens: U(900, 4100, 310000, 9000), tokensRequests: 9, errors: 1,
      steps: [
        step('read', 'Read', '读取文件', 'login.css', a2 + 5000, 300),
        step('search', 'Grep', '检索代码', 'min-width', a2 + 9000, 500),
        step('bash', 'Bash', '执行命令', '在无头 Safari 中复现登录页', a2 + 15000, 47000, 'error', '未找到可用的 Safari 驱动')
      ],
      commands: [{ cmd: 'safaridriver --enable && npm run e2e:login', desc: '在无头 Safari 中复现登录页', status: 'error', ms: 47000, ts: a2 + 15000 }],
      todos: [{ content: '定位 Safari 错位根因', status: 'completed' }, { content: '修复样式（等待确认）', status: 'pending' }]
    });
    s1t3.tokens.requests = 9;

    /* ---------------- 昨日 · S2（示例项目） ---------------- */
    var b0 = at(-1, 15, 2);
    var s2t1 = turn(S2, 0, {
      prompt: '整理本周 12 份客户访谈纪要，提炼 5 条产品洞察',
      reply: '已整理 12 份纪要，输出 5 条洞察与 3 条行动建议。',
      promptAt: b0, wallMs: 264000, activeMs: 264000, apiMs: 108000, toolMs: 156000, waitMs: 0, model: 'deepseek-v4-flash',
      tokens: U(2400, 12000, 820000, 30000), tokensRequests: 22,
      steps: [
        step('search', 'Glob', '检索代码', 'interviews/*.md', b0 + 10000, 600),
        step('read', 'Read', '读取文件', 'interview-03.md', b0 + 15000, 400),
        step('task', 'Agent', '处理子任务', '提炼访谈要点', b0 + 22000, 118000),
        step('write', 'Write', '编写代码', 'interview-insights.md', b0 + 150000, 1600),
        step('bash', 'Bash', '执行命令', '检查 Markdown 链接', b0 + 158000, 2400)
      ],
      files: [{ path: 'docs/interview-insights.md', ops: ['write'], add: 186, del: 0, ts: b0 + 150000 }],
      commands: [{ cmd: 'node scripts/check-links.js docs/', desc: '检查 Markdown 链接', status: 'done', ms: 2400, ts: b0 + 158000 }],
      todos: [{ content: '汇总 12 份访谈纪要', status: 'completed' }, { content: '提炼 5 条产品洞察', status: 'completed' }]
    });
    s2t1.tokens.requests = 22;
    var b1 = at(-1, 16, 40);
    var s2t2 = turn(S2, 1, {
      prompt: '把洞察导出成一页可以直接分享的 PDF',
      reply: '已生成一页版 PDF 分享稿。',
      promptAt: b1, wallMs: 146000, activeMs: 146000, apiMs: 52000, toolMs: 94000, waitMs: 0, model: 'deepseek-v4-flash',
      tokens: U(1100, 5200, 360000, 12000), tokensRequests: 10,
      steps: [
        step('read', 'Read', '读取文件', 'interview-insights.md', b1 + 6000, 300),
        step('write', 'Write', '编写代码', 'share.html', b1 + 30000, 1200),
        step('bash', 'Bash', '执行命令', '导出 PDF', b1 + 90000, 38000)
      ],
      files: [
        { path: 'docs/interview-insights.pdf', ops: ['write'], add: 0, del: 0, ts: b1 + 130000 },
        { path: 'docs/share.html', ops: ['write'], add: 64, del: 0, ts: b1 + 30000 }
      ],
      commands: [{ cmd: 'node scripts/export-pdf.js docs/share.html', desc: '导出 PDF', status: 'done', ms: 38000, ts: b1 + 90000 }],
      todos: [{ content: '生成一页版分享稿', status: 'completed' }]
    });
    s2t2.tokens.requests = 10;

    /* ---------------- 前天 · S3（Codex · blog · 未计价模型） ---------------- */
    var c0 = at(-2, 10, 20);
    var s3t1 = turn(S3, 0, {
      prompt: '给博客加一个 RSS 订阅，并补上站点地图',
      reply: '已添加 /rss.xml 与 /sitemap.xml，并补了构建脚本。',
      promptAt: c0, wallMs: 154000, activeMs: 154000, apiMs: 66000, toolMs: 88000, waitMs: 0, model: 'gpt-5-codex',
      tokens: U(2600, 3400, 180000, 0), tokensRequests: 8,
      steps: [
        step('read', 'Read', '读取文件', 'astro.config.mjs', c0 + 8000, 300),
        step('write', 'Write', '编写代码', 'rss.xml.js', c0 + 26000, 900),
        step('edit', 'Edit', '编写代码', 'astro.config.mjs', c0 + 34000, 700),
        step('bash', 'shell', '执行命令', '运行构建', c0 + 100000, 40000)
      ],
      files: [
        { path: 'src/pages/rss.xml.js', ops: ['write'], add: 48, del: 0, ts: c0 + 26000 },
        { path: 'astro.config.mjs', ops: ['edit'], add: 9, del: 2, ts: c0 + 34000 }
      ],
      commands: [
        { cmd: 'npm run build', desc: '运行构建', status: 'done', ms: 40000, ts: c0 + 100000 },
        { cmd: 'curl -s localhost:4321/rss.xml | head', desc: '验证 RSS 输出', status: 'done', ms: 1200, ts: c0 + 145000 }
      ],
      todos: [{ content: '添加 RSS 订阅路由', status: 'completed' }, { content: '补上 sitemap', status: 'completed' }]
    });
    s3t1.tokens.requests = 8;

    var allTurns = [s1t1, s1t2, s1t3, s2t1, s2t2, s3t1];
    var sessions = [
      { meta: S1, turns: [s1t1, s1t2, s1t3], startedAt: s1t1.promptAt, endedAt: s1t3.endedAt },
      { meta: S2, turns: [s2t1, s2t2], startedAt: s2t1.promptAt, endedAt: s2t2.endedAt },
      { meta: S3, turns: [s3t1], startedAt: s3t1.promptAt, endedAt: s3t1.endedAt }
    ];
    return { now: now, sessions: sessions, turns: allTurns };
  }

  function resolveRange(params) {
    params = params || {};
    var data = buildData();
    var now = data.now;
    var preset = ['today', 'yesterday', 'week', 'month', 'all', '7d', '30d', 'custom'].indexOf(params.range) >= 0 ? params.range : 'today';
    var todayStart = startOfDay(now), todayEnd = endOfDay(now);
    var from, to, prev = null;
    if (preset === 'today') { from = todayStart; to = todayEnd; prev = { from: addDays(todayStart, -1), to: todayStart - 1 }; }
    else if (preset === 'yesterday') { from = addDays(todayStart, -1); to = todayStart - 1; prev = { from: addDays(from, -1), to: from - 1 }; }
    else if (preset === 'week') { var wd = (new Date(todayStart).getDay() + 6) % 7; from = addDays(todayStart, -wd); to = todayEnd; prev = { from: addDays(from, -7), to: from - 1 }; }
    else if (preset === 'month') { var d = new Date(todayStart); from = new Date(d.getFullYear(), d.getMonth(), 1).getTime(); to = todayEnd; prev = { from: new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime(), to: from - 1 }; }
    else if (preset === 'all') { from = 0; to = todayEnd; prev = null; }
    else if (preset === '7d' || preset === '30d') { var n = preset === '7d' ? 7 : 30; from = addDays(todayStart, -(n - 1)); to = todayEnd; prev = { from: addDays(from, -n), to: from - 1 }; }
    else {
      var pf = params.from ? new Date(params.from + 'T00:00:00').getTime() : todayStart;
      var pt = params.to ? new Date(params.to + 'T00:00:00').getTime() : todayStart;
      if (!isFinite(pf)) pf = todayStart; if (!isFinite(pt)) pt = pf;
      if (pf > pt) { var tmp = pf; pf = pt; pt = tmp; }
      from = startOfDay(pf); to = endOfDay(pt);
      prev = { from: from - (to - from + 1), to: from - 1 };
    }
    return { preset: preset, from: from, to: to, fromDate: from ? fmtDate(from) : '', toDate: fmtDate(to), prev: prev, label: RANGE_NAMES[preset], data: data };
  }

  function turnMatches(t, q, s) {
    var parts = [t.prompt, t.reply, s.project];
    (t.actions.filesChanged || []).forEach(function (f) { parts.push(f.path); });
    (t.actions.commands || []).forEach(function (c) { parts.push(c.cmd, c.desc); });
    (t.actions.todos || []).forEach(function (x) { parts.push(x.content); });
    (t.actions.subagents || []).forEach(function (x) { parts.push(x.name); });
    (t.steps || []).forEach(function (x) { parts.push(x.tool, x.label, x.detail); });
    return parts.join('\n').toLowerCase().indexOf(q) >= 0;
  }

  function aggregate(range, filters, promptLimit) {
    var all = range.data.turns;
    var k = {
      sessions: 0, prompts: 0, doneTurns: 0, openTurns: 0, abortedTurns: 0, failedSteps: 0, filesChanged: 0, commands: 0, todosDone: 0, subagents: 0,
      activeMs: 0, apiMs: 0, toolMs: 0, waitMs: 0, wallMs: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 0, requests: 0, cacheHitRate: 0 },
      cost: { estimated: null, currency: 'CNY', coverage: 0, pricedTokens: 0, totalTokens: 0, unpricedModels: [], configured: true },
      delta: null
    };
    var sessionKeys = {};
    var hourly = [];
    for (var hh = 0; hh < 24; hh++) hourly.push({ hour: hh, prompts: 0, doneTurns: 0, activeMs: 0, tokens: 0 });
    var daily = {}, byAgent = {}, byProject = {}, byModel = {}, tools = {}, files = {}, commands = [], todos = [], subagents = [], prompts = [];
    var q = String(filters.q || '').trim().toLowerCase();
    var costSum = 0, costAny = false, pricedTokens = 0, totalForCost = 0, unpriced = {};
    for (var i = 0; i < all.length; i++) {
      var t = all[i], s = t._session;
      if (t.promptAt < range.from || t.promptAt > range.to) continue;
      if (filters.agent !== 'all' && s.agent !== filters.agent) continue;
      if (filters.project !== 'all' && s.project !== filters.project) continue;
      if (q && !turnMatches(t, q, s)) continue;
      var total = t.tokens.total;
      var cost = t.cost;
      sessionKeys[t.sessionKey || (t.sessionKey = s.key)] = 1;
      k.prompts++; k.doneTurns++; k.failedSteps += t.errors;
      k.activeMs += t.activeMs; k.apiMs += t.apiMs; k.toolMs += t.toolMs; k.waitMs += t.waitMs; k.wallMs += t.wallMs;
      k.tokens.input += t.tokens.input; k.tokens.output += t.tokens.output; k.tokens.cacheRead += t.tokens.cacheRead; k.tokens.cacheWrite += t.tokens.cacheWrite;
      k.tokens.total += total; k.tokens.requests += t.tokens.requests;
      var date = fmtDate(t.promptAt);
      var d = daily[date] || (daily[date] = { date: date, prompts: 0, doneTurns: 0, activeMs: 0, waitMs: 0, tokens: 0, cost: 0, byAgent: {} });
      d.prompts++; d.doneTurns++; d.activeMs += t.activeMs; d.waitMs += t.waitMs; d.tokens += total; if (cost != null) d.cost = round4(d.cost + cost);
      var da = d.byAgent[s.agent] || (d.byAgent[s.agent] = { tokens: 0, activeMs: 0, prompts: 0 });
      da.tokens += total; da.activeMs += t.activeMs; da.prompts++;
      var hb = hourly[new Date(t.promptAt).getHours()];
      hb.prompts++; hb.doneTurns++; hb.activeMs += t.activeMs; hb.tokens += total;
      var a = byAgent[s.agent] || (byAgent[s.agent] = { agent: s.agent, label: AGENT_LABELS[s.agent] || s.agent, sessions: {}, prompts: 0, doneTurns: 0, activeMs: 0, tokens: 0 });
      a.sessions[s.key] = 1; a.prompts++; a.doneTurns++; a.activeMs += t.activeMs; a.tokens += total;
      var p = byProject[s.project] || (byProject[s.project] = { name: s.project, sessions: {}, prompts: 0, doneTurns: 0, activeMs: 0, tokens: 0 });
      p.sessions[s.key] = 1; p.prompts++; p.doneTurns++; p.activeMs += t.activeMs; p.tokens += total;
      Object.keys(t.models).forEach(function (model) {
        var m = t.models[model], bm = byModel[model] || (byModel[model] = { model: model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 });
        bm.input += m.input; bm.output += m.output; bm.cacheRead += m.cacheRead; bm.cacheWrite += m.cacheWrite; bm.requests += m.requests || 0;
      });
      (t.steps || []).forEach(function (st) {
        var tl = tools[st.tool] || (tools[st.tool] = { name: st.tool, label: st.label, kind: st.kind, count: 0, errors: 0, totalMs: 0 });
        tl.count++; if (st.status === 'error') tl.errors++; tl.totalMs += st.ms;
      });
      (t.actions.filesChanged || []).forEach(function (f) {
        var it = files[f.path] || (files[f.path] = { path: f.path, ops: [], add: 0, del: 0, count: 0, ts: 0, project: s.project });
        (f.ops || []).forEach(function (op) { if (it.ops.indexOf(op) < 0) it.ops.push(op); });
        it.add += f.add || 0; it.del += f.del || 0; it.count++; if ((f.ts || 0) > it.ts) it.ts = f.ts || 0;
      });
      (t.actions.commands || []).forEach(function (c) { k.commands++; commands.push({ cmd: c.cmd, desc: c.desc, status: c.status, ms: c.ms, ts: c.ts || t.promptAt, project: s.project, sessionKey: s.key, turnId: t.id, agent: s.agent, agentLabel: s.agentLabel }); });
      (t.actions.todos || []).forEach(function (td) { if (td.status === 'completed') { k.todosDone++; todos.push({ content: td.content, project: s.project, ts: t.promptAt, sessionKey: s.key, turnId: t.id, agent: s.agent, agentLabel: s.agentLabel }); } });
      (t.actions.subagents || []).forEach(function (sb) { k.subagents++; subagents.push({ name: sb.name, status: sb.status, ms: sb.ms, project: s.project, ts: t.promptAt, sessionKey: s.key, agent: s.agent, agentLabel: s.agentLabel }); });
      prompts.push({
        turnKey: s.key + ':' + t.id, sessionKey: s.key, turnId: t.id, agent: s.agent, agentLabel: s.agentLabel, project: s.project,
        promptAt: t.promptAt, prompt: t.prompt, promptRedacted: false, reply: t.reply, endReason: 'done', source: 'human',
        activeMs: t.activeMs, apiMs: t.apiMs, toolMs: t.toolMs, waitMs: t.waitMs, wallMs: t.wallMs,
        steps: t.stepsCount, errors: t.errors, tokens: { input: t.tokens.input, output: t.tokens.output, cacheRead: t.tokens.cacheRead, cacheWrite: t.tokens.cacheWrite, total: total, requests: t.tokens.requests },
        cost: cost, costCoverage: cost != null ? 1 : 0, costConfigured: true,
        filesChanged: (t.actions.filesChanged || []).length, todosDone: (t.actions.todos || []).filter(function (x) { return x.status === 'completed'; }).length,
        commands: (t.actions.commands || []).length, model: t.model, models: [t.model]
      });
    }
    k.sessions = Object.keys(sessionKeys).length;
    var byModelArr = Object.keys(byModel).map(function (model) {
      var m = byModel[model], tt = m.input + m.output + m.cacheRead + m.cacheWrite;
      var est = modelCost(model, m);
      if (model !== '<synthetic>' && model !== 'unknown') {
        totalForCost += tt;
        if (est != null) { costSum += est; costAny = true; pricedTokens += tt; } else unpriced[model] = 1;
      }
      return { model: model, tokens: { input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite, total: tt, requests: m.requests }, cost: est, priced: est != null };
    }).sort(function (x, y) { return y.tokens.total - x.tokens.total; });
    k.cost.estimated = costAny ? round4(costSum) : null;
    k.cost.coverage = totalForCost > 0 ? Math.round((pricedTokens / totalForCost) * 1000) / 1000 : 0;
    k.cost.pricedTokens = pricedTokens; k.cost.totalTokens = totalForCost; k.cost.unpricedModels = Object.keys(unpriced);
    var denom = k.tokens.cacheRead + k.tokens.cacheWrite + k.tokens.input;
    k.tokens.cacheHitRate = denom > 0 ? Math.round((k.tokens.cacheRead / denom) * 1000) / 1000 : 0;
    k.filesChanged = Object.keys(files).length;
    var dailyArr = Object.keys(daily).sort().map(function (d) { return daily[d]; });
    var agentArr = Object.keys(byAgent).map(function (id) { var a = byAgent[id]; a.sessions = Object.keys(a.sessions).length; return a; }).sort(function (x, y) { return y.tokens - x.tokens; });
    var projectArr = Object.keys(byProject).map(function (name) { var p = byProject[name]; p.sessions = Object.keys(p.sessions).length; return p; }).sort(function (x, y) { return y.tokens - x.tokens; });
    var toolArr = Object.keys(tools).map(function (n) { return tools[n]; }).sort(function (x, y) { return y.count - x.count; });
    var fileArr = Object.keys(files).map(function (n) { return files[n]; }).sort(function (x, y) { return y.count - x.count; }).slice(0, 50);
    prompts.sort(function (x, y) { return y.promptAt - x.promptAt; });
    return {
      kpis: k, daily: dailyArr, hourly: range.fromDate === range.toDate ? hourly : [],
      byAgent: agentArr, byProject: projectArr, byModel: byModelArr, tools: toolArr,
      deliverables: { files: fileArr, commands: commands.sort(function (x, y) { return y.ts - x.ts; }).slice(0, 60), todos: todos.slice(0, 50), subagents: subagents.slice(0, 40) },
      prompts: prompts.slice(0, promptLimit)
    };
  }

  function templateDigest(range, agg) {
    var k = agg.kpis, label = range.label || '';
    if (!k.prompts) return label + '还没有找到和 Agent 的对话记录。';
    var parts = [];
    parts.push(label + '你向 Agent 提了 ' + k.prompts + ' 个问题，完成了 ' + k.doneTurns + ' 项工作' + (k.failedSteps ? '，另有 ' + k.failedSteps + ' 次工具调用失败' : '') + '。');
    parts.push('共改了 ' + k.filesChanged + ' 个文件、执行 ' + k.commands + ' 条命令、完成 ' + k.todosDone + ' 条待办。');
    parts.push('有效工作 ' + fmtDur(k.activeMs) + '（模型 ' + fmtDur(k.apiMs) + '、工具 ' + fmtDur(k.toolMs) + '）' + (k.waitMs >= 1000 ? '，另有 ' + fmtDur(k.waitMs) + ' 的空等' : '') + '。');
    var line = '共消耗 ' + fmtTok(k.tokens.total) + ' tokens（缓存命中 ' + Math.round(k.tokens.cacheHitRate * 100) + '%）';
    if (k.cost.estimated != null) line += '，按本地单价估算约 ' + k.cost.estimated + ' ' + k.cost.currency + (k.cost.coverage < 0.999 ? '（覆盖 ' + Math.round(k.cost.coverage * 100) + '%，未计价：' + k.cost.unpricedModels.join('、') + '）' : '') + '。';
    else line += '；当前模型未配置单价，费用暂无法估算（不计入估算费用）。';
    parts.push(line);
    if (agg.byProject.length) {
      var totalP = agg.byProject.reduce(function (s, p) { return s + p.tokens; }, 0) || 1;
      parts.push('主要在做：' + agg.byProject.slice(0, 3).map(function (p) { return p.name + '（' + Math.round((p.tokens / totalP) * 100) + '%）'; }).join('、') + '。');
    }
    if (agg.tools.length) parts.push('最常用的工具：' + agg.tools.slice(0, 3).map(function (t) { return t.label + '（' + t.count + '）'; }).join('、') + '。');
    return parts.join('');
  }

  function normalizeFilters(params) { params = params || {}; return { agent: params.agent || 'all', project: params.project || 'all', q: params.q ? String(params.q).trim().slice(0, 120) : '' }; }

  function getOverview(params) {
    var range = resolveRange(params);
    var filters = normalizeFilters(params);
    var limit = params && params.limit != null ? Math.max(0, Math.min(500, Number(params.limit) || 0)) : 60;
    var agg = aggregate(range, filters, limit);
    var prevK = null;
    if (range.prev) {
      var p = aggregate({ from: range.prev.from, to: range.prev.to, data: range.data }, filters, 0);
      prevK = p.kpis;
      agg.kpis.delta = {
        sessions: agg.kpis.sessions - prevK.sessions, prompts: agg.kpis.prompts - prevK.prompts,
        doneTurns: agg.kpis.doneTurns - prevK.doneTurns, activeMs: agg.kpis.activeMs - prevK.activeMs,
        tokensPct: prevK.tokens.total > 0 ? Math.round(((agg.kpis.tokens.total - prevK.tokens.total) / prevK.tokens.total) * 1000) / 1000 : null
      };
    }
    var facets = { agents: [], allAgents: [], projects: [] };
    var ag = {}, allAg = {}, pj = {};
    range.data.turns.forEach(function (t) {
      allAg[t._agent] = (allAg[t._agent] || 0) + 1;
      if (t.promptAt < range.from || t.promptAt > range.to) return;
      ag[t._agent] = (ag[t._agent] || 0) + 1; pj[t._project] = (pj[t._project] || 0) + 1;
    });
    facets.agents = Object.keys(ag).map(function (id) { return { id: id, label: AGENT_LABELS[id] || id, prompts: ag[id] }; }).sort(function (a, b) { return b.prompts - a.prompts; });
    facets.allAgents = Object.keys(allAg).map(function (id) { return { id: id, label: AGENT_LABELS[id] || id, prompts: allAg[id] }; }).sort(function (a, b) { return b.prompts - a.prompts; });
    facets.projects = Object.keys(pj).map(function (n) { return { name: n, prompts: pj[n] }; }).sort(function (a, b) { return b.prompts - a.prompts; });
    return {
      ok: true, demo: true, generatedAt: Date.now(),
      range: { preset: range.preset, from: range.from, to: range.to, fromDate: range.fromDate, toDate: range.toDate, label: range.label },
      filters: filters, facets: facets,
      freshness: { scanning: false, done: 0, total: 0, progress: 1, indexedAt: Date.now(), sessionsIndexed: 3, enabled: true },
      kpis: agg.kpis, daily: agg.daily, hourly: agg.hourly || [], byAgent: agg.byAgent, byProject: agg.byProject, byModel: agg.byModel, tools: agg.tools,
      deliverables: agg.deliverables, prompts: agg.prompts,
      digest: { template: templateDigest(range, agg), ai: null }
    };
  }

  function listSessions(params) {
    var range = resolveRange(params);
    var filters = normalizeFilters(params);
    var q = filters.q.toLowerCase();
    var data = range.data;
    var out = [];
    data.sessions.forEach(function (s) {
      var m = s.meta;
      if (filters.agent !== 'all' && m.agent !== filters.agent) return;
      if (filters.project !== 'all' && m.project !== filters.project) return;
      var turns = s.turns.filter(function (t) { return t.promptAt >= range.from && t.promptAt <= range.to && (!q || turnMatches(t, q, m)); });
      if (!turns.length) return;
      var tokens = 0, active = 0, models = {};
      turns.forEach(function (t) { tokens += t.tokens.total; active += t.activeMs; models[t.model] = 1; });
      out.push({
        key: m.key, agent: m.agent, agentLabel: m.agentLabel, sessionId: m.sessionId, title: turns[0].prompt, summaryTitle: '', project: m.project, gitBranch: m.gitBranch,
        startedAt: Math.min.apply(null, turns.map(function (t) { return t.promptAt; })), endedAt: Math.max.apply(null, turns.map(function (t) { return t.endedAt; })),
        turns: turns.length, doneTurns: turns.length, activeMs: active, tokens: tokens,
        cost: null, costConfigured: true, costCoverage: 0, models: Object.keys(models), open: false
      });
    });
    out.sort(function (a, b) { return b.endedAt - a.endedAt; });
    return { ok: true, demo: true, range: { preset: range.preset, fromDate: range.fromDate, toDate: range.toDate, label: range.label }, sessions: out };
  }

  function getSession(params) {
    var data = buildData();
    var key = params && params.key;
    var s = data.sessions.filter(function (x) { return x.meta.key === key; })[0];
    if (!s) return { ok: false, error: 'NOT_FOUND', demo: true };
    var m = s.meta;
    var turns = s.turns.map(function (t) { var c = JSON.parse(JSON.stringify(t)); delete c._project; delete c._agent; delete c._session; delete c._clock; return c; });
    var costSum = 0, any = false, unpriced = {};
    turns.forEach(function (t) {
      Object.keys(t.modelCosts || {}).forEach(function (k) { if (t.modelCosts[k].estimated != null) { costSum += t.modelCosts[k].estimated; any = true; } else unpriced[k] = 1; });
    });
    return {
      ok: true, demo: true,
      session: {
        schema: 1, key: m.key, agent: m.agent, agentLabel: m.agentLabel, sessionId: m.sessionId, title: turns[0].prompt, summaryTitle: '',
        project: { name: m.project, cwd: '', dirName: '' }, gitBranch: m.gitBranch, startedAt: s.startedAt, endedAt: s.endedAt,
        turns: turns, overheadTokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, requests: 0 },
        sidechain: { requests: 0, tokens: { total: 0 } }, reportedCost: null, flags: { open: false, filteredEntries: 0, skippedLines: 0 }, ignored: false,
        cost: { estimated: any ? round4(costSum) : null, currency: 'CNY', coverage: 1, unpricedModels: Object.keys(unpriced), configured: true }
      }
    };
  }

  function summarize(params, fallbackTemplate) {
    if (params && params.style === 'ai') {
      return Promise.resolve({ ok: false, code: 'DEMO', message: '演示数据不调用 AI，桌面版会复用你在「设置 → AI 助手」里配置的模型。', fallbackText: fallbackTemplate || '' });
    }
    return Promise.resolve({ ok: true, text: fallbackTemplate || '', source: 'template', demo: true });
  }

  root.MomoJournalDemo = { getOverview: getOverview, listSessions: listSessions, getSession: getSession, summarize: summarize, buildData: buildData };
})(typeof window !== 'undefined' ? window : globalThis);
