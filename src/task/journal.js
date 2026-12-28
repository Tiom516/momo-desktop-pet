/* ==========================================================================
   MOMO 任务台 · 工作手账（Work Journal）渲染与交互
   - 数据来源：window.PetBridge.journal*（Electron 走主进程 IPC；浏览器演示走 MomoJournalDemo）
   - 安全：所有来自 transcript 的文本一律通过 textContent / 文本节点写入，绝不拼 innerHTML
   - 图表：纯 DOM + CSS 条形图，不引入任何第三方库（兼容任务台 CSP）
   ========================================================================== */
(function () {
  'use strict';

  var D = document;
  var bridge = window.PetBridge;
  var Icons = window.MomoIcons;
  if (!bridge || !Icons) return;

  var VALID_RANGES = ['today', 'yesterday', 'week', 'month', 'all', '7d', '30d', 'custom'];
  var EXTRA_RANGES = ['yesterday', '7d', '30d', 'custom'];
  var PREFS_KEY = 'momo-journal-prefs';
  var PROMPT_STEP = 60;
  var PROMPT_MAX = 500;
  var AGENT_CLASS = { claude: 'agent-claude', codex: 'agent-codex' };
  var AGENT_COLOR = { claude: '#8f7bff', codex: '#4b9bf0', workbuddy: '#3fbf98' };
  var TOOL_ICON = { read: 'fileText', edit: 'pen', write: 'pen', search: 'search', bash: 'code', web: 'cloud', task: 'layers', todo: 'checkCircle', mcp: 'layers', other: 'sparkles' };
  var TREND_METRICS = ['activeMs', 'prompts', 'tokens'];

  var state = {
    inited: false, open: false,
    range: 'today', from: '', to: '', agent: 'all', project: 'all', q: '',
    promptLimit: PROMPT_STEP,
    data: null, loading: false, loadedOnce: false, error: '', demo: false,
    workTab: 'files', workExpanded: false,
    trendMetric: 'activeMs',
    digestTab: 'template',
    freshness: { scanning: false, progress: 1, done: 0, total: 0, indexedAt: 0, sessionsIndexed: 0 },
    detail: null, detailKey: '', detailTurn: '', detailLoading: false, detailError: false,
    openTurns: {}, stepsExpanded: {}, scrollToOpen: false,
    digestAi: null, digestBusy: false, digestNote: '', exportBusy: false, refreshBusy: false,
    toolbarBuilt: false, rangeMenuOpen: false, exportMenuOpen: false, customDraft: false,
    prefsRestored: false
  };
  var els = {};
  var tb = {};
  var reloadTimer = null, searchTimer = null, toastTimer = null;

  /* ------------------------------ 基础工具 ------------------------------ */

  function locale() {
    var lang = D.documentElement.lang === 'en-US' ? 'en-US' : 'zh-CN';
    if (window.MomoI18n) {
      try { return window.MomoI18n.create(lang, lang); } catch (e) { /* fallthrough */ }
    }
    return { locale: lang, t: function (k) { return k; } };
  }
  function T(k, vars) { return locale().t(k, vars); }
  function isEn() { return locale().locale === 'en-US'; }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function el(tag, attrs, children) {
    var node = D.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'icon') node.innerHTML = Icons.icon(v); // 仅限本文件传入的静态图标名
        else if (k === 'style') node.setAttribute('style', v);
        else if (v === true) node.setAttribute(k, '');
        else node.setAttribute(k, String(v));
      }
    }
    append(node, children);
    return node;
  }
  function append(node, children) {
    if (children == null) return;
    if (Array.isArray(children)) {
      for (var i = 0; i < children.length; i++) append(node, children[i]);
    } else if (children && children.nodeType) {
      node.appendChild(children);
    } else {
      node.appendChild(D.createTextNode(String(children)));
    }
  }
  function ico(name, cls) { return el('span', { class: 'jw-ico ' + (cls || ''), icon: name }); }
  function clear(node) { if (node) node.replaceChildren(); }

  function fmtClock(ts) {
    var d = new Date(Number(ts) || 0);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtDate(ts) {
    var d = new Date(Number(ts) || 0);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function dateLabel(dateStr) {
    var today = fmtDate(Date.now());
    var yest = fmtDate(Date.now() - 86400000);
    if (dateStr === today) return isEn() ? 'Today' : '今天';
    if (dateStr === yest) return isEn() ? 'Yesterday' : '昨天';
    return isEn() ? dateStr : dateStr.slice(5);
  }
  function fmtShortDate(dateStr) { return String(dateStr || '').slice(5); }
  function fmtDurCompact(ms) {
    ms = Math.max(0, Number(ms) || 0);
    var s = Math.round(ms / 1000);
    if (s < 1) return isEn() ? '<1s' : '<1秒';
    if (s < 60) return s + (isEn() ? 's' : '秒');
    var m = Math.floor(s / 60), rs = s % 60;
    if (m < 60) return m + (isEn() ? 'm' : '分') + (rs ? (isEn() ? rs + 's' : rs + '秒') : '');
    var h = Math.floor(m / 60), rm = m % 60;
    return h + (isEn() ? 'h' : '小时') + (rm ? (isEn() ? rm + 'm' : rm + '分') : '');
  }
  function fmtDurLong(ms) {
    ms = Math.max(0, Number(ms) || 0);
    var s = Math.round(ms / 1000);
    if (s < 60) return s + (isEn() ? ' sec' : ' 秒');
    var m = Math.floor(s / 60), rs = s % 60;
    if (m < 60) return isEn() ? (m + ' min' + (rs ? ' ' + rs + ' sec' : '')) : (m + ' 分 ' + rs + ' 秒');
    var h = Math.floor(m / 60), rm = m % 60;
    return isEn() ? (h + ' h ' + rm + ' min') : (h + ' 小时 ' + rm + ' 分');
  }
  function fmtTokens(n) {
    n = Number(n) || 0;
    if (isEn()) {
      if (n >= 1e9) return (n / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
      if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
      if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
      return String(Math.round(n));
    }
    if (n >= 1e8) return (n / 1e8).toFixed(2).replace(/\.?0+$/, '') + ' 亿';
    if (n >= 1e4) return (n / 1e4).toFixed(1).replace(/\.0$/, '') + ' 万';
    return String(Math.round(n));
  }
  function fmtInt(n) { try { return Number(n || 0).toLocaleString(isEn() ? 'en-US' : 'zh-CN'); } catch (e) { return String(Math.round(Number(n) || 0)); } }
  function fmtCost(v, cur) {
    if (v == null || !isFinite(Number(v))) return '—';
    var sym = cur === 'USD' ? '$' : ((cur === 'CNY' || !cur) ? '¥' : cur + ' ');
    var a = Math.abs(Number(v));
    var s = a >= 100 ? v.toFixed(1) : (a >= 1 ? v.toFixed(2) : String(Math.round(v * 1000) / 1000));
    return sym + s;
  }
  function pct(n, digits) { return (Number(n || 0) * 100).toFixed(digits == null ? 0 : digits) + '%'; }
  function shortPath(p) {
    var s = String(p || '').replace(/\\/g, '/');
    var parts = s.split('/');
    return parts.length > 2 ? '…/' + parts.slice(-2).join('/') : s;
  }
  function baseName(p) { return String(p || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || String(p || ''); }
  function dirOf(p) {
    var s = String(p || '').replace(/\\/g, '/');
    var idx = s.lastIndexOf('/');
    return idx > 0 ? s.slice(0, idx) : '';
  }
  function agentColor(id) { return AGENT_COLOR[id] || '#e0a437'; }
  function agentLabelFor(id) {
    if (!id || id === 'all') return '';
    var f = (state.data && state.data.facets) || {};
    var arr = (f.allAgents || []).concat(f.agents || []);
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i].label || arr[i].id;
    return id;
  }
  function statusLabel(reason) {
    if (reason === 'done') return T('journal.status.done');
    if (reason === 'open' || reason === 'eof') return T('journal.status.open');
    if (reason === 'aborted') return T('journal.status.aborted');
    if (reason === 'next_prompt') return T('journal.status.next_prompt');
    return T('journal.status.unknown');
  }
  function statusClass(reason) {
    if (reason === 'done') return 'done';
    if (reason === 'open' || reason === 'eof') return 'open';
    if (reason === 'aborted') return 'aborted';
    return reason === 'next_prompt' ? 'next_prompt' : 'unknown';
  }
  function toolStatusLabel(s) {
    if (s === 'done') return T('journal.tool.done');
    if (s === 'error') return T('journal.tool.error');
    if (s === 'running') return T('journal.tool.running');
    if (s === 'pending') return T('journal.tool.pending');
    if (s === 'aborted') return T('journal.tool.aborted');
    return T('journal.tool.unknown');
  }
  function kindLabel(kind) { return T('journal.toolKind.' + (TOOL_ICON[kind] ? kind : 'other')); }
  function agentBadge(agent, label) {
    return el('span', { class: 'jv-badge ' + (AGENT_CLASS[agent] || 'agent-other'), text: label || agent || 'Agent' });
  }
  function jToast(msg) {
    var node = D.getElementById('toast');
    if (!node) return;
    clearTimeout(toastTimer);
    node.textContent = msg;
    node.hidden = false;
    node.style.animation = 'none';
    void node.offsetWidth;
    node.style.animation = '';
    toastTimer = setTimeout(function () { node.hidden = true; }, 2600);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return false; });
    }
    try {
      var ta = D.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      D.body.appendChild(ta); ta.select();
      var ok = D.execCommand('copy'); ta.remove(); return Promise.resolve(ok);
    } catch (e) { return Promise.resolve(false); }
  }
  function openJournalSettings() {
    if (typeof window.MomoTaskOpenSettings === 'function') {
      try { window.MomoTaskOpenSettings('journal'); return; } catch (e) { /* ignore */ }
    }
    jToast(T('journal.empty.openSettings'));
  }
  function replacePanel(selector, node) {
    var old = els.body.querySelector(selector);
    if (old && old.parentNode) old.parentNode.replaceChild(node, old);
  }

  function queryParams(extra) {
    var q = { range: state.range, agent: state.agent, project: state.project, q: state.q, limit: state.promptLimit };
    if (state.range === 'custom') { q.from = state.from; q.to = state.to; }
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) q[k] = extra[k];
    return q;
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        range: state.range, from: state.from, to: state.to, agent: state.agent, project: state.project, q: state.q,
        workTab: state.workTab, trendMetric: state.trendMetric
      }));
    } catch (e) { /* ignore */ }
  }
  function restorePrefs() {
    if (state.prefsRestored) return;
    state.prefsRestored = true;
    try {
      var p = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
      if (!p || typeof p !== 'object') return;
      if (VALID_RANGES.indexOf(p.range) >= 0) state.range = p.range;
      if (typeof p.from === 'string') state.from = p.from;
      if (typeof p.to === 'string') state.to = p.to;
      if (typeof p.agent === 'string' && p.agent) state.agent = p.agent;
      if (typeof p.project === 'string' && p.project) state.project = p.project;
      if (typeof p.q === 'string') state.q = p.q;
      if (['files', 'todos', 'commands', 'tools'].indexOf(p.workTab) >= 0) state.workTab = p.workTab;
      if (TREND_METRICS.indexOf(p.trendMetric) >= 0) state.trendMetric = p.trendMetric;
      if (state.range === 'custom' && (!state.from || !state.to)) state.range = 'today';
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------ 初始化 / 公开 API ------------------------------ */

  function init() {
    if (state.inited) return;
    state.inited = true;
    restorePrefs();
    els.view = D.getElementById('journalView');
    els.toolbar = D.getElementById('jvToolbar');
    els.body = D.getElementById('jvBody');
    els.fresh = D.getElementById('jvFresh');
    els.demoBadge = D.getElementById('jvDemoBadge');
    els.refresh = D.getElementById('jvRefresh');
    if (!els.view) return;
    if (els.refresh) els.refresh.addEventListener('click', doRefresh);
    els.toolbar.addEventListener('click', onToolbarClick);
    els.toolbar.addEventListener('change', onToolbarChange);
    els.toolbar.addEventListener('input', onToolbarInput);
    els.body.addEventListener('click', onBodyClick);
    D.addEventListener('keydown', onKeydown);
    D.addEventListener('click', onDocClick);
    if (bridge.onJournalUpdate) bridge.onJournalUpdate(onJournalUpdate);
  }

  function open(opts) {
    init();
    opts = opts || {};
    state.open = true;
    if (opts.range && VALID_RANGES.indexOf(opts.range) >= 0) { state.range = opts.range; savePrefs(); }
    state.detail = null; state.detailKey = ''; state.detailTurn = ''; state.detailError = false;
    state.digestNote = ''; state.workExpanded = false; state.rangeMenuOpen = false; state.exportMenuOpen = false;
    state.customDraft = false;
    if (els.toolbar) els.toolbar.style.display = '';
    if (!state.loadedOnce) paintLoading();
    else { paintFresh(); syncToolbar(state.data); if (state.data) paintMain(); }
    reload();
  }

  function close() {
    state.open = false;
    state.rangeMenuOpen = false;
    state.exportMenuOpen = false;
  }

  function normalizeAfterData(data) {
    var f = (data && data.facets) || {};
    var allAgents = f.allAgents || f.agents || [];
    var rangeAgents = f.agents || [];
    var changed = false;
    if (state.agent !== 'all') {
      var known = allAgents.some(function (a) { return a.id === state.agent; }) || rangeAgents.some(function (a) { return a.id === state.agent; });
      if (!known) { state.agent = 'all'; changed = true; }
    }
    if (state.project !== 'all') {
      var knownProject = (f.projects || []).some(function (p) { return p.name === state.project; });
      if (!knownProject) { state.project = 'all'; changed = true; }
    }
    if (state.promptLimit < PROMPT_STEP) state.promptLimit = PROMPT_STEP;
    if (changed) savePrefs();
    return changed;
  }

  function reload() {
    init();
    if (!state.open) return Promise.resolve();
    var seq = (reload._seq = (reload._seq || 0) + 1);
    state.loading = true;
    state.error = '';
    if (!state.loadedOnce) paintLoading();
    return Promise.resolve(bridge.journalGetOverview(queryParams())).then(function (data) {
      if (seq !== reload._seq) return;
      state.loading = false; state.loadedOnce = true;
      if (!data || data.ok === false) {
        state.error = (data && (data.message || data.error)) || 'LOAD_FAILED';
        paintError();
        return;
      }
      state.data = data;
      state.demo = !!data.demo;
      state.digestNote = '';
      state.digestAi = data.digest && data.digest.ai ? data.digest.ai : null;
      if (state.digestAi) state.digestTab = 'ai'; else if (state.digestTab === 'ai') state.digestTab = 'template';
      if (data.freshness) state.freshness = data.freshness;
      if (data.range && data.range.preset) state.range = data.range.preset;
      if (normalizeAfterData(data)) { reload(); return; }
      paintAll();
    }).catch(function (err) {
      if (seq !== reload._seq) return;
      state.loading = false; state.loadedOnce = true;
      state.error = (err && err.message) || 'LOAD_FAILED';
      paintError();
    });
  }

  function onJournalUpdate(info) {
    if (!info) return;
    var f = Object.assign({}, state.freshness, info);
    state.freshness = f;
    paintFresh();
    if (info.scanning) return;
    if (!state.open || state.detail) return;
    if (info.changed || info.cleared) {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(function () { if (state.open && !state.detail) reload(); }, 800);
    }
  }

  function doRefresh() {
    if (state.refreshBusy) return;
    state.refreshBusy = true;
    if (els.refresh) els.refresh.classList.add('is-busy');
    Promise.resolve(bridge.journalRefresh()).then(function () {
      return state.open ? reload() : null;
    }).catch(function () { /* ignore */ }).then(function () {
      state.refreshBusy = false;
      if (els.refresh) els.refresh.classList.remove('is-busy');
    });
  }

  /* ------------------------------ 工具栏 ------------------------------ */

  function buildToolbar() {
    if (!els.toolbar) return;
    clear(els.toolbar);
    var row = el('div', { class: 'jv-tb-row' });

    var seg = el('div', { class: 'jv-seg', role: 'group', 'aria-label': T('journal.title') });
    ['today', 'week', 'month', 'all'].forEach(function (r) {
      seg.appendChild(el('button', { type: 'button', 'data-jv': 'range', 'data-range': r, text: T('journal.range.' + r) }));
    });
    tb.seg = seg;

    tb.rangeMoreLabel = el('span', { text: T('journal.range.more') });
    tb.rangeMoreBtn = el('button', {
      class: 'jv-select jv-select-btn', type: 'button', id: 'jvRangeMore', 'data-jv': 'range-more',
      'aria-haspopup': 'menu', 'aria-expanded': 'false', title: T('journal.range.more')
    }, [tb.rangeMoreLabel, ico('chevronRight', 'jv-sel-caret')]);
    tb.rangeMenu = el('div', { class: 'jv-menu', id: 'jvRangeMenu', role: 'menu', hidden: true });
    [['yesterday', T('journal.range.yesterday')], ['7d', T('journal.range.7d')], ['30d', T('journal.range.30d')]].forEach(function (o) {
      tb.rangeMenu.appendChild(el('button', { class: 'jv-menu-item', type: 'button', role: 'menuitemradio', 'data-jv': 'range-extra', 'data-range': o[0] }, [
        el('span', { class: 'jv-menu-check', text: '✓' }), el('span', { text: o[1] })
      ]));
    });
    tb.rangeMenu.appendChild(el('div', { class: 'jv-menu-sep' }));
    tb.rangeMenu.appendChild(el('button', { class: 'jv-menu-item', type: 'button', role: 'menuitemradio', 'data-jv': 'range-extra', 'data-range': 'custom' }, [
      el('span', { class: 'jv-menu-check', text: '✓' }), el('span', { text: T('journal.range.custom') + '…' })
    ]));
    var rangeMoreWrap = el('div', { class: 'jv-more-wrap' }, [tb.rangeMoreBtn, tb.rangeMenu]);

    tb.from = el('input', { type: 'date', class: 'jv-date', id: 'jvFrom', 'aria-label': T('journal.range.from'), title: T('journal.range.from') });
    tb.to = el('input', { type: 'date', class: 'jv-date', id: 'jvTo', 'aria-label': T('journal.range.to'), title: T('journal.range.to') });
    tb.applyBtn = el('button', { class: 'jv-mini primary jv-range-apply', type: 'button', 'data-jv': 'range-apply', text: T('journal.range.apply') });
    tb.customWrap = el('span', { class: 'jv-custom-wrap', hidden: true }, [tb.from, el('span', { class: 'jv-custom-tilde', text: '~' }), tb.to, tb.applyBtn]);

    tb.agentFilter = el('div', { class: 'jv-agent-filter', id: 'jvAgentFilter' });
    tb.projectSel = el('select', { class: 'jv-select', id: 'jvProject', title: T('journal.filter.project'), 'aria-label': T('journal.filter.project') });

    tb.searchInput = el('input', { id: 'jvSearch', type: 'search', placeholder: T('journal.searchPlaceholder'), autocomplete: 'off', 'aria-label': T('journal.searchPlaceholder') });
    tb.searchClear = el('button', { class: 'jv-search-clear', type: 'button', 'data-jv': 'search-clear', title: T('journal.filter.searchClear'), 'aria-label': T('journal.filter.searchClear'), hidden: true, text: '×' });
    tb.search = el('label', { class: 'jv-search' }, [ico('search'), tb.searchInput, tb.searchClear]);

    append(row, [seg, rangeMoreWrap, tb.customWrap, tb.agentFilter, tb.projectSel, tb.search]);
    tb.summary = el('div', { class: 'jv-filter-summary', id: 'jvFilterSummary', hidden: true });
    append(els.toolbar, [row, tb.summary]);
    state.toolbarBuilt = true;
  }

  function fillSelect(sel, allLabel, items, value, getVal, getLabel) {
    var frag = D.createDocumentFragment();
    frag.appendChild(el('option', { value: 'all', text: allLabel }));
    var found = value === 'all';
    (items || []).forEach(function (it) {
      var v = getVal(it);
      if (v === value) found = true;
      frag.appendChild(el('option', { value: v, text: getLabel(it) }));
    });
    if (!found && value !== 'all') frag.appendChild(el('option', { value: value, text: value }));
    clear(sel);
    sel.appendChild(frag);
    sel.value = value;
  }

  function renderAgentFilter(data) {
    var box = tb.agentFilter;
    if (!box) return;
    clear(box);
    var facets = (data && data.facets) || {};
    var allAgents = facets.allAgents || facets.agents || [];
    if (allAgents.length > 1) {
      var rangeMap = {};
      (facets.agents || []).forEach(function (a) { rangeMap[a.id] = a.prompts || 0; });
      var totalInRange = 0;
      (facets.agents || []).forEach(function (a) { totalInRange += a.prompts || 0; });
      box.appendChild(el('button', {
        class: 'jv-agent-pill' + (state.agent === 'all' ? ' is-on' : ''), type: 'button', 'data-jv': 'agent-pill', 'data-agent': 'all',
        'aria-pressed': state.agent === 'all' ? 'true' : 'false'
      }, [el('span', { text: T('journal.filter.all') }), el('b', { text: String(totalInRange) })]));
      allAgents.forEach(function (a) {
        var count = rangeMap[a.id] || 0;
        box.appendChild(el('button', {
          class: 'jv-agent-pill agent-' + (AGENT_CLASS[a.id] ? a.id : 'other') + (count ? '' : ' is-zero') + (state.agent === a.id ? ' is-on' : ''),
          type: 'button', 'data-jv': 'agent-pill', 'data-agent': a.id, title: a.label || a.id,
          'aria-pressed': state.agent === a.id ? 'true' : 'false'
        }, [el('span', { text: a.label || a.id }), el('b', { text: String(count) })]));
      });
    } else if (allAgents.length === 1) {
      var only = allAgents[0];
      box.appendChild(el('button', {
        class: 'jv-agent-note', type: 'button', 'data-jv': 'open-journal-settings', title: T('journal.filter.agentOnlyTip')
      }, [
        el('i', { class: 'jv-agent-dot agent-' + (AGENT_CLASS[only.id] ? only.id : 'other') }),
        el('span', { text: T('journal.filter.agentOnly', { agent: only.label || only.id }) }),
        el('span', { class: 'jv-info-i', text: 'ⓘ' })
      ]));
    }
  }

  function syncFilterSummary(data) {
    var box = tb.summary;
    if (!box) return;
    clear(box);
    var chips = [];
    if (state.agent !== 'all') {
      chips.push(el('button', { class: 'jv-fchip', type: 'button', 'data-jv': 'clear-agent', title: T('journal.filter.clearAll') }, [
        el('span', { text: T('journal.filter.agent') + ': ' + (agentLabelFor(state.agent) || state.agent) }), el('b', { text: '×' })
      ]));
    }
    if (state.project !== 'all') {
      chips.push(el('button', { class: 'jv-fchip', type: 'button', 'data-jv': 'clear-project', title: T('journal.filter.clearAll') }, [
        el('span', { text: T('journal.filter.project') + ': ' + state.project }), el('b', { text: '×' })
      ]));
    }
    if (state.q) {
      chips.push(el('button', { class: 'jv-fchip', type: 'button', 'data-jv': 'clear-query', title: T('journal.filter.searchClear') }, [
        el('span', { text: T('journal.filter.query', { q: state.q }) }), el('b', { text: '×' })
      ]));
    }
    if (!chips.length) { box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(el('span', { class: 'jv-fsummary-label', text: isEn() ? 'Filter:' : '筛选：' }));
    chips.forEach(function (c) { box.appendChild(c); });
    box.appendChild(el('button', { class: 'jv-fsummary-clear', type: 'button', 'data-jv': 'clear-filters', text: T('journal.filter.clearAll') }));
    var n = (data && data.kpis && data.kpis.prompts) || 0;
    box.appendChild(el('span', { class: 'jv-fsummary-count', text: T('journal.filter.resultCount', { n: fmtInt(n) }) }));
  }

  function syncToolbar(data) {
    if (!els.toolbar || !els.toolbar.childNodes.length) buildToolbar();
    if (!tb.seg) return;
    Array.prototype.forEach.call(tb.seg.querySelectorAll('button'), function (b) {
      var on = b.getAttribute('data-range') === state.range;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var isExtra = ['yesterday', '7d', '30d'].indexOf(state.range) >= 0;
    if (state.range === 'custom') tb.rangeMoreLabel.textContent = T('journal.range.more');
    else if (isExtra) tb.rangeMoreLabel.textContent = T('journal.range.' + state.range);
    else tb.rangeMoreLabel.textContent = T('journal.range.more');
    tb.rangeMoreBtn.classList.toggle('is-on', isExtra);
    tb.rangeMoreBtn.setAttribute('aria-expanded', state.rangeMenuOpen ? 'true' : 'false');
    tb.rangeMenu.hidden = !state.rangeMenuOpen;
    Array.prototype.forEach.call(tb.rangeMenu.querySelectorAll('[data-jv="range-extra"]'), function (b) {
      var on = b.getAttribute('data-range') === state.range || (b.getAttribute('data-range') === 'custom' && (state.range === 'custom' || state.customDraft));
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });

    var showCustom = state.range === 'custom' || state.customDraft;
    tb.customWrap.hidden = !showCustom;
    if (showCustom) {
      var today = fmtDate(Date.now());
      if (!state.from || !state.to) { state.from = today; state.to = today; }
      if (D.activeElement !== tb.from) tb.from.value = state.from;
      if (D.activeElement !== tb.to) tb.to.value = state.to;
    }

    if (data) {
      renderAgentFilter(data);
      var facets = data.facets || { projects: [] };
      fillSelect(tb.projectSel, T('journal.filter.allProjects'), facets.projects, state.project,
        function (p) { return p.name; }, function (p) { return p.name + ' · ' + p.prompts; });
      syncFilterSummary(data);
    }
    if (D.activeElement !== tb.searchInput) tb.searchInput.value = state.q;
    tb.searchInput.placeholder = T('journal.searchPlaceholder');
    tb.searchClear.hidden = !tb.searchInput.value;
  }

  function resetPaging() { state.promptLimit = PROMPT_STEP; state.workExpanded = false; state.digestNote = ''; }

  function setRange(r) {
    if (VALID_RANGES.indexOf(r) < 0) return;
    state.range = r;
    state.customDraft = false;
    state.rangeMenuOpen = false;
    resetPaging();
    if (r === 'custom' && (!state.from || !state.to)) {
      state.from = fmtDate(Date.now());
      state.to = fmtDate(Date.now());
    }
    savePrefs();
    reload();
  }

  function onToolbarClick(e) {
    var b = e.target.closest('[data-jv]');
    if (!b) return;
    var act = b.getAttribute('data-jv');
    if (act === 'range') { setRange(b.getAttribute('data-range')); return; }
    if (act === 'range-more') {
      state.rangeMenuOpen = !state.rangeMenuOpen;
      syncToolbar(state.data);
      return;
    }
    if (act === 'range-extra') {
      var r = b.getAttribute('data-range');
      if (r === 'custom') {
        state.rangeMenuOpen = false;
        state.customDraft = true;
        if (!state.from || !state.to) { state.from = fmtDate(Date.now()); state.to = fmtDate(Date.now()); }
        syncToolbar(state.data);
        if (tb.from) { try { tb.from.focus(); } catch (err) { /* ignore */ } }
        return;
      }
      setRange(r);
      return;
    }
    if (act === 'range-apply') {
      var f = tb.from && tb.from.value, t = tb.to && tb.to.value;
      if (!f || !t) return;
      if (f > t) { var tmp = f; f = t; t = tmp; }
      state.from = f; state.to = t; state.range = 'custom'; state.customDraft = false;
      resetPaging();
      savePrefs();
      reload();
      return;
    }
    if (act === 'agent-pill') {
      var agent = b.getAttribute('data-agent') || 'all';
      if (state.agent === agent) return;
      state.agent = agent;
      resetPaging();
      savePrefs();
      reload();
      return;
    }
    if (act === 'search-clear') {
      if (tb.searchInput) tb.searchInput.value = '';
      state.q = '';
      resetPaging();
      savePrefs();
      reload();
      return;
    }
    if (act === 'clear-agent') { state.agent = 'all'; resetPaging(); savePrefs(); reload(); return; }
    if (act === 'clear-project') { state.project = 'all'; resetPaging(); savePrefs(); reload(); return; }
    if (act === 'clear-query') { state.q = ''; if (tb.searchInput) tb.searchInput.value = ''; resetPaging(); savePrefs(); reload(); return; }
    if (act === 'clear-filters') {
      state.agent = 'all'; state.project = 'all'; state.q = '';
      if (tb.searchInput) tb.searchInput.value = '';
      resetPaging(); savePrefs(); reload();
      return;
    }
    if (act === 'open-journal-settings') { openJournalSettings(); return; }
  }

  function onToolbarChange(e) {
    var t = e.target;
    if (t === tb.from || t === tb.to) {
      state.from = tb.from ? tb.from.value : state.from;
      state.to = tb.to ? tb.to.value : state.to;
      // 修改日期不立即查询，等待用户点击「应用」
      return;
    }
    if (t === tb.projectSel) {
      state.project = t.value || 'all';
      resetPaging();
      savePrefs();
      reload();
    }
  }

  function onToolbarInput(e) {
    var t = e.target;
    if (t === tb.searchInput) {
      if (tb.searchClear) tb.searchClear.hidden = !t.value;
      var v = t.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        if (state.q === v) return;
        state.q = v;
        resetPaging();
        savePrefs();
        reload();
      }, 250);
      return;
    }
    if (t === tb.from || t === tb.to) {
      state.from = tb.from ? tb.from.value : state.from;
      state.to = tb.to ? tb.to.value : state.to;
    }
  }

  function onDocClick(e) {
    var changed = false;
    if (state.rangeMenuOpen && !e.target.closest('.jv-more-wrap')) {
      state.rangeMenuOpen = false; changed = true;
    }
    if (state.exportMenuOpen && !e.target.closest('.jv-export-wrap')) {
      state.exportMenuOpen = false;
      if (state.open && !state.detail) replaceDigestPanel();
    }
    if (changed && state.open) syncToolbar(state.data);
  }

  function onKeydown(e) {
    if (!state.open) return;
    if (e.key === 'Escape') {
      if (state.rangeMenuOpen) { state.rangeMenuOpen = false; syncToolbar(state.data); e.preventDefault(); return; }
      if (state.exportMenuOpen) { state.exportMenuOpen = false; replaceDigestPanel(); e.preventDefault(); return; }
      if (state.detail) { e.preventDefault(); backToMain(); return; }
      if (state.q) {
        state.q = '';
        if (tb.searchInput) tb.searchInput.value = '';
        if (tb.searchClear) tb.searchClear.hidden = true;
        resetPaging(); savePrefs(); reload(); e.preventDefault();
      }
      return;
    }
    if (e.key === '/' && !state.detail) {
      var ae = D.activeElement;
      var tag = ae && ae.tagName ? ae.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (ae && ae.isContentEditable)) return;
      if (tb.searchInput) { e.preventDefault(); tb.searchInput.focus(); tb.searchInput.select(); }
    }
  }

  /* ------------------------------ 顶部状态 ------------------------------ */

  function paintFresh() {
    if (els.demoBadge) els.demoBadge.hidden = !state.demo;
    if (!els.fresh) return;
    var f = state.freshness || {};
    if (f.scanning) {
      els.fresh.classList.add('is-scanning');
      if (f.total > 0) els.fresh.textContent = T('journal.scanning', { done: f.done || 0, total: f.total });
      else els.fresh.textContent = T('journal.rebuild');
    } else {
      els.fresh.classList.remove('is-scanning');
      els.fresh.textContent = f.indexedAt ? T('journal.indexedAt', { time: fmtClock(f.indexedAt) }) : '';
    }
  }

  /* ------------------------------ 主视图 ------------------------------ */

  function paintAll() {
    paintFresh();
    syncToolbar(state.data);
    if (state.detail || state.detailKey) { paintDetail(); return; }
    if (els.toolbar) els.toolbar.style.display = '';
    paintMain();
  }

  function paintLoading() {
    if (!els.body) return;
    clear(els.body);
    var sk = el('div', { class: 'jv-skeleton' });
    sk.appendChild(el('div', { class: 'jv-sk-kpis' }, [el('i'), el('i'), el('i'), el('i')]));
    sk.appendChild(el('div', { class: 'jv-sk-cols' }, [el('i'), el('i')]));
    els.body.appendChild(el('div', { class: 'jv-loading-wrap' }, [
      el('div', { class: 'jv-loading' }, [el('span', { class: 'jv-spinner' }), el('span', { text: T('journal.loading') })]),
      sk
    ]));
  }

  function paintError() {
    if (els.toolbar) els.toolbar.style.display = '';
    clear(els.body);
    els.body.appendChild(el('div', { class: 'jv-empty' }, [
      el('div', { class: 'jv-empty-ico', icon: 'book' }),
      el('h3', { text: T('journal.err.load', { msg: state.error || '' }) }),
      el('div', { class: 'jv-empty-actions' }, [
        el('button', { class: 'jv-mini primary', type: 'button', 'data-jv': 'retry', text: T('journal.refresh') })
      ])
    ]));
  }

  function hasActiveFilters() { return state.agent !== 'all' || state.project !== 'all' || !!state.q; }

  function paintMain() {
    var data = state.data;
    if (!data) { paintLoading(); return; }
    var k = data.kpis || {};
    var frag = D.createDocumentFragment();
    var filtersOn = hasActiveFilters();
    var empty = !k.prompts && !(k.tokens && k.tokens.total);

    if (empty) {
      var scanning = !!(data.freshness && data.freshness.scanning);
      if (filtersOn || !scanning) {
        var noSessions = !filtersOn && !scanning && !(data.freshness && data.freshness.sessionsIndexed > 0);
        var actions = [];
        if (filtersOn) actions.push(el('button', { class: 'jv-mini primary', type: 'button', 'data-jv': 'clear-filters', text: T('journal.empty.clearFilter') }));
        if (state.range !== 'all') actions.push(el('button', { class: 'jv-mini' + (filtersOn ? '' : ' primary'), type: 'button', 'data-jv': 'range-all', text: T('journal.empty.rangeBtn') }));
        if (noSessions) actions.push(el('button', { class: 'jv-mini', type: 'button', 'data-jv': 'open-journal-settings', text: T('journal.empty.openSettings') }));
        if (scanning) actions.push(el('button', { class: 'jv-mini', type: 'button', 'data-jv': 'refresh', text: T('journal.refresh') }));
        var emptyTitle = noSessions ? T('journal.empty.title') : T('journal.empty.rangeEmpty');
        var emptyDesc = '';
        if (noSessions) emptyDesc = T('journal.empty.desc');
        else if (filtersOn && state.agent !== 'all' && agentLabelFor(state.agent)) emptyDesc = T('journal.empty.onlyAgentHint', { agent: agentLabelFor(state.agent) });
        frag.appendChild(el('div', { class: 'jv-empty' }, [
          el('div', { class: 'jv-empty-ico', icon: 'book' }),
          el('h3', { text: emptyTitle }),
          el('p', { text: emptyDesc }),
          actions.length ? el('div', { class: 'jv-empty-actions' }, actions) : null
        ]));
        clear(els.body);
        els.body.appendChild(frag);
        return;
      }
    }

    frag.appendChild(buildKpis(k, data));
    frag.appendChild(el('div', { class: 'jv-cols' }, [
      buildPromptsPanel(data),
      el('div', { class: 'jv-col-side' }, [buildWorkPanel(data), buildDistPanel(data)])
    ]));
    frag.appendChild(el('div', { class: 'jv-grid2 is-even' }, [buildTrendPanel(data), buildTokenPanel(k)]));
    frag.appendChild(buildDigestPanel(data));
    clear(els.body);
    els.body.appendChild(frag);
  }

  /* ------------------------------ 手账概览带 ------------------------------ */

  function deltaText(val, fmt) {
    if (val == null || !val) return null;
    var up = val > 0;
    return up ? T('journal.delta.up', { v: fmt(Math.abs(val)) }) : T('journal.delta.down', { v: '-' + fmt(Math.abs(val)) });
  }
  function tokensDeltaText(val) {
    if (val == null || !val) return null;
    var up = val > 0, v = Math.round(Math.abs(val) * 100) + '%';
    return up ? T('journal.delta.up', { v: v }) : T('journal.delta.down', { v: '-' + v });
  }
  function deltaChip(text) {
    if (!text) return null;
    var down = /-|↓/.test(text) && !/\+|↑/.test(text);
    return el('span', { class: 'jv-kpi-delta ' + (down ? 'down' : 'up'), text: text });
  }
  function kpiTile(o) {
    return el('div', { class: 'jv-kpi' + (o.cls ? ' ' + o.cls : ''), 'data-kpi': o.id }, [
      el('div', { class: 'jv-kpi-top' }, [
        el('span', { class: 'jv-kpi-label', text: o.label }),
        o.icon ? ico(o.icon, 'jv-kpi-ico') : null
      ]),
      el('div', { class: 'jv-kpi-valrow' }, [
        el('span', { class: 'jv-kpi-value' + (o.text ? ' is-text' : ''), text: o.value, title: o.value }),
        o.delta || null
      ]),
      o.sub ? el('div', { class: 'jv-kpi-sub', text: o.sub, title: o.subTitle || o.sub }) : null,
      o.extra || null
    ]);
  }

  function buildKpis(k, data) {
    var d = k.delta || null;
    var t = k.tokens || {};
    var c = k.cost || {};
    var cards = [];

    cards.push(kpiTile({
      id: 'active', label: T('journal.kpi.activeMs'), value: fmtDurCompact(k.activeMs), icon: 'clock',
      delta: d ? deltaChip(deltaText(d.activeMs, fmtDurCompact)) : null,
      sub: T('journal.kpi.activeSub', { api: fmtDurCompact(k.apiMs), tool: fmtDurCompact(k.toolMs) })
    }));
    cards.push(kpiTile({
      id: 'prompts', label: T('journal.kpi.prompts'), value: fmtInt(k.prompts), icon: 'chat',
      delta: d ? deltaChip(deltaText(d.prompts, function (v) { return fmtInt(v); })) : null,
      sub: T('journal.overview.breakdown', { done: fmtInt(k.doneTurns), open: fmtInt(k.openTurns), aborted: fmtInt(k.abortedTurns) })
    }));
    var totalTokens = t.total || 0;
    var tokenExtra = null;
    if (totalTokens > 0) {
      var parts = [['t-input', t.input || 0], ['t-output', t.output || 0], ['t-cacheRead', t.cacheRead || 0], ['t-cacheWrite', t.cacheWrite || 0]];
      var miniBar = el('div', { class: 'jv-mini-bar', 'aria-hidden': 'true' });
      parts.forEach(function (p) {
        if (p[1] > 0) miniBar.appendChild(el('i', { class: p[0], style: 'width:' + ((p[1] / totalTokens) * 100).toFixed(2) + '%' }));
      });
      tokenExtra = miniBar;
    }
    cards.push(kpiTile({
      id: 'tokens', label: T('journal.kpi.tokens'), value: fmtTokens(totalTokens), icon: 'layers',
      delta: d ? deltaChip(tokensDeltaText(d.tokensPct)) : null,
      sub: T('journal.kpi.tokensSub', { hit: Math.round((t.cacheHitRate || 0) * 100) }),
      extra: tokenExtra
    }));

    var costTile;
    if (!c.configured || c.estimated == null) {
      costTile = kpiTile({ id: 'cost', label: T('journal.kpi.cost'), value: T('journal.kpi.costNone'), text: true, icon: 'star', sub: T('journal.kpi.costNoneSub') });
    } else {
      var cov = c.coverage != null ? c.coverage : 0;
      var unpricedAll = c.unpricedModels || [];
      var unpricedShort = unpricedAll.slice(0, 2).join('、') + (unpricedAll.length > 2 ? '…' : '');
      var sub = cov < 0.999
        ? T('journal.kpi.costCoverage', { cov: Math.round(cov * 100) }) + ' · ' + T('journal.kpi.costUnpriced', { models: unpricedShort })
        : T('journal.kpi.costFull');
      costTile = kpiTile({
        id: 'cost', label: T('journal.kpi.cost'), value: (cov < 0.999 ? '≈' : '') + fmtCost(c.estimated, c.currency), icon: 'star',
        sub: sub, subTitle: unpricedAll.length ? T('journal.kpi.costUnpricedTip', { models: unpricedAll.join('、') }) : sub
      });
    }
    cards.push(costTile);

    var secondary = T('journal.overview.secondary', {
      sessions: fmtInt(k.sessions), done: fmtInt(k.doneTurns), files: fmtInt(k.filesChanged),
      commands: fmtInt(k.commands), todos: fmtInt(k.todosDone), failed: fmtInt(k.failedSteps)
    });
    var rangeLabel = (data && data.range && data.range.label) || '';
    return el('section', { class: 'jv-overview', 'aria-label': T('journal.overview.kicker') }, [
      el('div', { class: 'jv-ov-head' }, [
        el('h3', { text: T('journal.overview.kicker') }),
        rangeLabel ? el('span', { class: 'jv-pill', text: rangeLabel }) : null
      ]),
      el('div', { class: 'jv-kpis' }, cards),
      el('div', { class: 'jv-kpi-secondary', text: secondary })
    ]);
  }

  /* ------------------------------ 文本高亮（安全 DOM） ------------------------------ */

  function appendHighlighted(node, text, q) {
    text = String(text == null ? '' : text);
    q = String(q || '');
    if (!q) { node.appendChild(D.createTextNode(text)); return; }
    var low = text.toLowerCase(), ql = q.toLowerCase();
    if (!ql) { node.appendChild(D.createTextNode(text)); return; }
    var start = 0, idx;
    while ((idx = low.indexOf(ql, start)) >= 0) {
      if (idx > start) node.appendChild(D.createTextNode(text.slice(start, idx)));
      var mark = D.createElement('mark');
      mark.className = 'jp-mark';
      mark.textContent = text.slice(idx, idx + ql.length);
      node.appendChild(mark);
      start = idx + ql.length;
    }
    if (start < text.length) node.appendChild(D.createTextNode(text.slice(start)));
  }
  function highlighted(tag, cls, text, q) {
    var node = el(tag, { class: cls });
    appendHighlighted(node, text, q);
    return node;
  }

  /* ------------------------------ 你问了什么（提问流） ------------------------------ */

  function buildPromptsPanel(data) {
    var prompts = data.prompts || [];
    var k = data.kpis || {};
    var total = k.prompts != null ? k.prompts : prompts.length;
    var limit = state.promptLimit || PROMPT_STEP;
    var list = el('div', { class: 'jp-list' });
    if (!prompts.length) {
      list.appendChild(el('div', { class: 'jv-empty-mini', text: hasActiveFilters() ? T('journal.prompts.emptyNoMatch') : T('journal.prompts.empty') }));
    }
    var dailyMap = {};
    (data.daily || []).forEach(function (d) { dailyMap[d.date] = d; });
    var lastDate = '';
    prompts.forEach(function (p) {
      var d = fmtDate(p.promptAt);
      if (d !== lastDate) {
        lastDate = d;
        var day = dailyMap[d] || { prompts: 0, activeMs: 0, tokens: 0 };
        var sumText = T('journal.prompts.daySummary', { prompts: day.prompts || 0, dur: fmtDurCompact(day.activeMs || 0), tokens: fmtTokens(day.tokens || 0) });
        list.appendChild(el('div', { class: 'jp-date' }, [
          el('span', { class: 'jp-date-label', text: dateLabel(d) }),
          el('span', { class: 'jp-date-sum', text: sumText })
        ]));
      }
      list.appendChild(buildPromptItem(p, data));
    });

    var head = el('div', { class: 'jv-panel-head' }, [
      el('div', null, [
        el('h3', { text: T('journal.prompts.title') }),
        state.q ? el('div', { class: 'jv-search-summary', text: T('journal.prompts.searchMatch', { q: state.q, n: fmtInt(total) }) }) : null
      ]),
      el('span', { class: 'jv-pill', text: T('journal.prompts.count', { n: fmtInt(total) }) })
    ]);

    var foot = null;
    if (total > prompts.length) {
      foot = el('div', { class: 'jp-footer' }, [
        limit < PROMPT_MAX
          ? el('button', { class: 'jv-more', type: 'button', 'data-jv': 'more-prompts', text: T('journal.prompts.loadMore') })
          : null,
        el('div', { class: 'jv-note', text: limit < PROMPT_MAX
          ? T('journal.prompts.shown', { shown: fmtInt(prompts.length), total: fmtInt(total) })
          : T('journal.prompts.limitNote', { n: PROMPT_MAX }) })
      ]);
    } else if (total > 0 && total >= limit) {
      foot = el('div', { class: 'jp-footer' }, [
        el('div', { class: 'jv-note', text: T('journal.prompts.shown', { shown: fmtInt(prompts.length), total: fmtInt(total) }) })
      ]);
    } else if (total > 0) {
      foot = el('div', { class: 'jp-footer' }, [
        el('div', { class: 'jv-note', text: T('journal.prompts.shown', { shown: fmtInt(prompts.length), total: fmtInt(total) }) })
      ]);
    }
    return el('section', { class: 'jv-panel jv-prompts-panel', 'data-jv-prompts': '1' }, [head, list, foot]);
  }

  function buildPromptItem(p, data) {
    var costCfg = (data.kpis && data.kpis.cost) ? data.kpis.cost : {};
    var allChips = [];
    if (p.errors) allChips.push({ text: T('journal.prompts.errors', { n: p.errors }), warn: true });
    allChips.push({ text: fmtDurCompact(p.activeMs) });
    allChips.push({ text: fmtTokens(p.tokens ? p.tokens.total : 0) + ' tokens' });
    if (p.cost != null) allChips.push({ text: fmtCost(p.cost, costCfg.currency) });
    allChips.push({ text: (p.steps || 0) + ' ' + (isEn() ? 'steps' : '步') });
    if (p.filesChanged) allChips.push({ text: T('journal.prompts.filesResult', { n: p.filesChanged }) });
    if (p.waitMs >= 1000) allChips.push({ text: (isEn() ? 'wait ' : '空等 ') + fmtDurCompact(p.waitMs) });
    var visible = allChips.slice(0, 3);
    var overflow = allChips.slice(3);

    var chips = el('div', { class: 'jp-chips' }, visible.map(function (c) {
      return el('span', { class: 'jp-chip' + (c.warn ? ' is-warn' : ''), text: c.text });
    }));
    if (overflow.length) {
      chips.appendChild(el('span', {
        class: 'jp-chip jp-chip-more', title: allChips.map(function (c) { return c.text; }).join(' · '),
        text: T('journal.prompts.moreChips', { n: overflow.length })
      }));
    }

    var replyText;
    if (p.reply) replyText = T('journal.prompts.reply') + (isEn() ? ': ' : '：') + p.reply;
    else if (p.filesChanged) replyText = T('journal.prompts.reply') + (isEn() ? ': ' : '：') + T('journal.prompts.filesResult', { n: p.filesChanged });
    else replyText = T('journal.prompts.noReply');

    var itemTitle = [p.model || '', T('journal.detail.turns')].filter(Boolean).join(' · ');
    return el('button', {
      class: 'jp-item', type: 'button', 'data-jv': 'prompt', 'data-session-key': p.sessionKey, 'data-turn-id': p.turnId || '',
      title: itemTitle
    }, [
      el('div', { class: 'jp-head' }, [
        agentBadge(p.agent, p.agentLabel),
        el('span', { class: 'jp-time', text: fmtClock(p.promptAt) }),
        el('span', { class: 'jp-meta-dot', text: '·' }),
        el('span', { class: 'jp-project', text: p.project || '' }),
        el('span', { class: 'jp-status ' + statusClass(p.endReason), text: statusLabel(p.endReason) })
      ]),
      highlighted('div', 'jp-prompt', p.prompt || (isEn() ? '(no prompt text recorded)' : '（未记录提问正文）'), state.q),
      chips,
      highlighted('div', 'jp-reply', replyText, state.q)
    ]);
  }

  /* ------------------------------ 做了哪些工作 ------------------------------ */

  function buildWorkPanel(data) {
    var d = data.deliverables || {};
    var k = data.kpis || {};
    var files = d.files || [], todos = d.todos || [], commands = d.commands || [], tools = data.tools || [];
    var tabs = [
      ['files', T('journal.work.tab.files', { n: k.filesChanged || 0 })],
      ['todos', T('journal.work.tab.todos', { n: k.todosDone || 0 })],
      ['commands', T('journal.work.tab.commands', { n: k.commands || 0 })],
      ['tools', T('journal.work.tab.tools', { n: tools.length })]
    ];
    var tabBar = el('div', { class: 'jv-tabs', role: 'tablist' }, tabs.map(function (t) {
      return el('button', {
        class: 'jv-tab' + (state.workTab === t[0] ? ' is-on' : ''), type: 'button', role: 'tab',
        'aria-selected': state.workTab === t[0] ? 'true' : 'false', 'data-jv': 'work-tab', 'data-tab': t[0], text: t[1]
      });
    }));
    var content = el('div', { class: 'jw-list' });
    var limit = state.workExpanded ? 999 : 12;
    var moreBtn = null;
    var emptyText = T('journal.work.empty');

    if (state.workTab === 'files') {
      var list = files.slice(0, limit);
      emptyText = T('journal.detail.noFiles');
      list.forEach(function (f) {
        var side = el('span', { class: 'jw-side' });
        (f.ops || []).forEach(function (op) { side.appendChild(el('span', { class: 'jw-op', text: op === 'write' ? (isEn() ? 'write' : '写入') : (isEn() ? 'edit' : '编辑') })); });
        if (f.add || f.del) {
          side.appendChild(el('span', { class: 'jw-diff' }, [
            el('span', { class: 'jw-est', text: '≈ ' }),
            el('span', { class: 'jw-add', text: '+' + (f.add || 0) }),
            el('span', { text: ' ' }),
            el('span', { class: 'jw-del', text: '−' + (f.del || 0) })
          ]));
        }
        side.appendChild(el('span', { class: 'jw-times', text: T('journal.work.times', { n: f.count || 1 }) }));
        var dir = dirOf(f.path);
        var subText = [dir, f.project || ''].filter(Boolean).join(' · ');
        content.appendChild(el('div', { class: 'jw-row jw-file-row' }, [
          ico('fileText'),
          el('div', { class: 'jw-main' }, [
            el('div', { class: 'jw-path', text: baseName(f.path), title: f.path }),
            el('div', { class: 'jw-sub', text: subText || shortPath(f.path), title: f.path })
          ]),
          side
        ]));
      });
      if (files.length > 12) {
        moreBtn = el('button', { class: 'jv-more', type: 'button', 'data-jv': state.workExpanded ? 'less-work' : 'more-work', text: state.workExpanded ? T('journal.work.less') : T('journal.work.more', { n: files.length }) });
      }
    } else if (state.workTab === 'todos') {
      emptyText = T('journal.work.todosEmpty');
      todos.slice(0, limit).forEach(function (td) {
        content.appendChild(el('div', { class: 'jw-row' }, [
          ico('checkCircle', 'jw-status-ico done'),
          el('div', { class: 'jw-main' }, [
            el('div', { class: 'jw-path', text: td.content || '', title: td.content || '' }),
            el('div', { class: 'jw-sub', text: (td.project || '') + ' · ' + fmtClock(td.ts) })
          ])
        ]));
      });
    } else if (state.workTab === 'commands') {
      commands.slice(0, limit).forEach(function (c) {
        var cls = c.status === 'error' ? 'error' : (c.status === 'done' ? 'done' : (c.status === 'running' ? 'running' : 'unknown'));
        var icon = c.status === 'error' ? 'x' : (c.status === 'done' ? 'check' : 'clock');
        content.appendChild(el('div', { class: 'jw-row' + (c.status === 'error' ? ' is-error' : '') }, [
          ico(icon, 'jw-status-ico ' + cls),
          el('div', { class: 'jw-main' }, [
            el('div', { class: 'jw-cmd', text: shortCmd(c) || c.cmd || '', title: c.cmd || '' }),
            c.desc && c.cmd && c.desc !== c.cmd ? el('div', { class: 'jw-sub' }, [el('code', { text: c.cmd })]) : null
          ]),
          el('span', { class: 'jw-side' }, [el('span', { text: c.ms ? fmtDurCompact(c.ms) : toolStatusLabel(c.status) })])
        ]));
      });
    } else {
      tools.slice(0, limit).forEach(function (tl) {
        var side = el('span', { class: 'jw-side' }, [
          el('span', { class: 'jw-count', text: '×' + tl.count })
        ]);
        if (tl.errors) side.appendChild(el('span', { class: 'jw-del', text: T('journal.prompts.errors', { n: tl.errors }) }));
        if (tl.totalMs) side.appendChild(el('span', { text: fmtDurCompact(tl.totalMs) }));
        content.appendChild(el('div', { class: 'jw-row jw-tool-row' }, [
          ico(TOOL_ICON[tl.kind] || 'sparkles'),
          el('div', { class: 'jw-main' }, [
            el('div', { class: 'jw-path', text: (tl.label || kindLabel(tl.kind)) + ' · ' + tl.name, title: tl.name })
          ]),
          side
        ]));
      });
    }
    if (!content.childNodes.length) content.appendChild(el('div', { class: 'jv-empty-mini', text: emptyText }));

    var head = el('div', { class: 'jv-panel-head' }, [
      el('div', null, [el('h3', { text: T('journal.work.title') })]),
      el('span', { class: 'jv-pill', text: (isEn() ? 'failed steps ' : '失败步骤 ') + (k.failedSteps || 0) })
    ]);
    return el('section', { class: 'jv-panel jv-work-panel', 'data-jv-work': '1' }, [head, tabBar, content, moreBtn]);
  }
  function shortCmd(c) {
    var s = c.desc || c.cmd || '';
    return s.length > 60 ? s.slice(0, 58) + '…' : s;
  }

  /* ------------------------------ 图表：活跃趋势 ------------------------------ */

  function metricValue(row, metric) {
    if (!row) return 0;
    if (metric === 'prompts') return Number(row.prompts) || 0;
    if (metric === 'tokens') return Number(row.tokens) || 0;
    return Number(row.activeMs) || 0;
  }
  function fmtMetric(v, metric) {
    if (metric === 'prompts') return fmtInt(v);
    if (metric === 'tokens') return fmtTokens(v);
    return fmtDurCompact(v);
  }

  function buildTrendPanel(data) {
    var range = data.range || {};
    var metric = state.trendMetric || 'activeMs';
    var hourly = (data.hourly && data.hourly.length === 24 && range.fromDate && range.fromDate === range.toDate) ? data.hourly : null;
    var isHourly = !!hourly;
    var daily = (data.daily || []).slice();
    var sliced = false;
    if (!isHourly && daily.length > 30) { daily = daily.slice(-30); sliced = true; }
    var rows = isHourly ? hourly : daily;

    var metricBtns = el('div', { class: 'jv-trend-metrics', role: 'group' }, TREND_METRICS.map(function (m) {
      return el('button', {
        class: 'jv-tm-btn' + (metric === m ? ' is-on' : ''), type: 'button', 'data-jv': 'trend-metric', 'data-metric': m,
        'aria-pressed': metric === m ? 'true' : 'false', text: T('journal.trend.metric.' + m)
      });
    }));
    var head = el('div', { class: 'jv-panel-head' }, [
      el('div', null, [el('h3', { text: isHourly ? T('journal.trend.hourlyTitle') : T('journal.trend.title') })]),
      metricBtns
    ]);

    var body = [];
    if (!rows.length) {
      body.push(el('div', { class: 'jv-empty-mini', text: T('journal.trend.noData') }));
    } else {
      var max = 0;
      rows.forEach(function (r) { var v = metricValue(r, metric); if (v > max) max = v; });
      if (max <= 0) {
        body.push(el('div', { class: 'jv-empty-mini', text: T('journal.trend.noData') }));
      } else {
        var agents = (data.byAgent || []).map(function (a) { return a.agent; });
        var stacked = !isHourly && agents.length > 1;
        var chart = el('div', { class: 'jv-chart' });
        chart.appendChild(el('div', { class: 'jv-yaxis' }, [
          el('span', { text: fmtMetric(max, metric) }),
          el('span', { text: fmtMetric(Math.round(max / 2), metric) }),
          el('span', { text: '0' })
        ]));
        var main = el('div', { class: 'jv-chart-main' });
        main.appendChild(el('div', { class: 'jv-gridlines', 'aria-hidden': 'true' }, [el('i'), el('i'), el('i')]));
        var plot = el('div', { class: 'jv-plot' });
        var bars = el('div', { class: 'jv-bars', role: 'img', 'aria-label': T('journal.trend.title') });
        var labels = el('div', { class: 'jv-bar-labels' });
        var tip = el('div', { class: 'jv-tip', hidden: true });
        var labelStep = daily.length > 10 ? Math.ceil(daily.length / 8) : 1;

        rows.forEach(function (row, idx) {
          var val = metricValue(row, metric);
          var tipText;
          if (isHourly) {
            tipText = T('journal.trend.hourTip', { hour: pad2(row.hour), dur: fmtDurCompact(row.activeMs), prompts: row.prompts || 0, tokens: fmtTokens(row.tokens || 0) });
          } else {
            tipText = T('journal.trend.tooltip', { date: dateLabel(row.date) === row.date ? fmtShortDate(row.date) : dateLabel(row.date), dur: fmtDurCompact(row.activeMs), prompts: row.prompts || 0, tokens: fmtTokens(row.tokens || 0) });
          }
          var b = el('div', { class: 'jv-bar' + (val > 0 ? '' : ' is-empty'), tabindex: '0', title: tipText, 'aria-label': tipText });
          if (val > 0) {
            if (stacked && row.byAgent) {
              agents.forEach(function (ag) {
                var src = row.byAgent[ag];
                var av = src && typeof src === 'object' ? metricValue(src, metric) : (metric === 'tokens' && typeof src === 'number' ? src : 0);
                if (av > 0) {
                  b.appendChild(el('i', { class: 'jv-bar-seg', style: 'height:' + (av / max * 100).toFixed(2) + '%;background:' + agentColor(ag), title: ag }));
                }
              });
            } else {
              b.appendChild(el('span', { class: 'jv-bar-fill', style: 'height:' + Math.max(3, Math.round((val / max) * 100)) + '%' }));
            }
          }
          var show = function (ev) {
            tip.textContent = tipText; tip.hidden = false;
            var host = main.getBoundingClientRect();
            var target = b.getBoundingClientRect();
            var x = target.left - host.left + target.width / 2 - 90;
            tip.style.left = Math.max(2, Math.min(Math.max(2, host.width - 186), x)) + 'px';
          };
          var hide = function () { tip.hidden = true; };
          b.addEventListener('mouseenter', show);
          b.addEventListener('focus', show);
          b.addEventListener('mouseleave', hide);
          b.addEventListener('blur', hide);
          bars.appendChild(b);

          var lab = '';
          if (isHourly) lab = (row.hour % 6 === 0 || row.hour === 23) ? (pad2(row.hour) + ':00') : '';
          else if (idx === 0 || idx === rows.length - 1 || idx % labelStep === 0) lab = fmtShortDate(row.date);
          labels.appendChild(el('span', { text: lab }));
        });
        plot.appendChild(bars);
        plot.appendChild(labels);
        main.appendChild(plot);
        main.appendChild(tip);
        chart.appendChild(main);
        body.push(chart);

        var peakIdx = 0;
        rows.forEach(function (r, i) { if (metricValue(r, metric) > metricValue(rows[peakIdx], metric)) peakIdx = i; });
        var peakLabel = isHourly ? pad2(rows[peakIdx].hour) + ':00' : fmtShortDate(rows[peakIdx].date);
        var footItems = [el('span', { text: T('journal.trend.peak', { date: peakLabel, value: fmtMetric(metricValue(rows[peakIdx], metric), metric) }) })];
        if (!isHourly) {
          var sumVal = 0; rows.forEach(function (r) { sumVal += metricValue(r, metric); });
          footItems.push(el('span', { text: T('journal.trend.avg', { value: fmtMetric(sumVal / rows.length, metric) }) }));
        }
        if (stacked) footItems.push(el('span', { class: 'jv-trend-stacknote', text: T('journal.trend.stackNote') }));
        if (sliced) footItems.push(el('span', { text: T('journal.trend.recent', { n: 30 }) }));
        body.push(el('div', { class: 'jv-trend-foot' }, footItems));
        if (isHourly) body.push(el('div', { class: 'jv-note jv-trend-hourlynote', text: T('journal.trend.hourlyNote') }));
      }
    }
    return el('section', { class: 'jv-panel jv-trend-panel', 'data-jv-trend': '1' }, [head, body]);
  }

  /* ------------------------------ 图表：Token 构成 ------------------------------ */

  function buildTokenPanel(k) {
    var t = k.tokens || {};
    var total = t.total || 0;
    var body;
    if (!total) {
      body = [el('div', { class: 'jv-empty-mini', text: T('journal.dist.empty') })];
    } else {
      var parts = [
        ['input', t.input || 0, 't-input'],
        ['output', t.output || 0, 't-output'],
        ['cacheRead', t.cacheRead || 0, 't-cacheRead'],
        ['cacheWrite', t.cacheWrite || 0, 't-cacheWrite']
      ];
      var bar = el('div', { class: 'jt-bar', role: 'img', 'aria-label': T('journal.tokens.title') });
      var legend = el('div', { class: 'jt-legend' });
      parts.forEach(function (p) {
        if (p[1] > 0) bar.appendChild(el('span', { class: 'jt-seg ' + p[2], style: 'width:' + ((p[1] / total) * 100).toFixed(2) + '%', title: T('journal.tokens.' + p[0]) + ' ' + fmtInt(p[1]) }));
        legend.appendChild(el('div', { class: 'jt-item' }, [
          el('i', { class: p[2] }),
          el('span', { class: 'jt-name', text: T('journal.tokens.' + p[0]) }),
          el('span', { class: 'jt-pct', text: pct(p[1] / total, 1).replace('.0%', '%') }),
          el('b', { text: fmtInt(p[1]) })
        ]));
      });
      var hitBox = null;
      var denom = (t.cacheRead || 0) + (t.cacheWrite || 0) + (t.input || 0);
      if (denom > 0) {
        hitBox = el('div', { class: 'jt-hit' }, [
          el('strong', { text: Math.round((t.cacheHitRate || 0) * 100) + '%' }),
          el('span', { text: T('journal.tokens.hit') })
        ]);
      }
      body = [el('div', { class: 'jt-wrap' }, [
        el('div', { class: 'jt-main' }, [bar, legend]),
        hitBox
      ]), el('div', { class: 'jv-note jt-cache-note', text: T('journal.tokens.cacheNote') })];
    }
    var head = el('div', { class: 'jv-panel-head' }, [
      el('div', null, [el('h3', { text: T('journal.tokens.title') })]),
      el('span', { class: 'jv-pill', text: fmtInt(total) + ' tokens · ' + T('journal.tokens.requests', { n: fmtInt(t.requests || 0) }) })
    ]);
    return el('section', { class: 'jv-panel jv-token-panel' }, [head, body]);
  }

  /* ------------------------------ 图表：Agent / 模型 / 项目分布 ------------------------------ */

  function buildDistPanel(data) {
    var agents = data.byAgent || [];
    var models = data.byModel || [];
    var projects = data.byProject || [];
    var cur = (data.kpis && data.kpis.cost && data.kpis.cost.currency) || 'CNY';
    var body = [];
    if (!agents.length && !models.length && !projects.length) {
      body.push(el('div', { class: 'jv-empty-mini', text: T('journal.dist.empty') }));
    } else {
      if (agents.length) {
        body.push(el('div', { class: 'jd-sub', text: T('journal.dist.agents') }));
        var totalA = 0, maxA = 0;
        agents.forEach(function (a) { totalA += a.tokens || 0; if ((a.tokens || 0) > maxA) maxA = a.tokens || 0; });
        agents.slice(0, 6).forEach(function (a) {
          var share = totalA > 0 ? (a.tokens || 0) / totalA : 0;
          var titleText = (a.label || a.agent) + ' · ' + T('journal.dist.prompts', { n: a.prompts || 0 }) + ' · ' + T('journal.dist.sessions', { n: a.sessions || 0 }) + ' · ' + fmtDurCompact(a.activeMs || 0) + ' · ' + T('journal.dist.clickFilter');
          body.push(el('button', {
            class: 'jd-row jd-row-btn' + (state.agent === a.agent ? ' is-on' : ''), type: 'button', 'data-jv': 'pick-agent', 'data-agent': a.agent, title: titleText
          }, [
            el('span', { class: 'jd-name' }, [el('i', { class: 'jd-dot', style: 'background:' + agentColor(a.agent) }), el('span', { text: a.label || a.agent })]),
            el('div', { class: 'jd-track' }, [el('div', { class: 'jd-fill', style: 'width:' + Math.max(2, Math.round(share * 100)) + '%;background:' + agentColor(a.agent) })]),
            el('span', { class: 'jd-val' }, [el('b', { text: pct(share) }), el('span', { text: ' · ' + fmtTokens(a.tokens || 0) })])
          ]));
        });
        if (agents.length === 1) {
          body.push(el('div', { class: 'jd-note', text: T('journal.dist.onlyAgent', { agent: agents[0].label || agents[0].agent }) }));
        }
      }
      if (models.length) {
        body.push(el('div', { class: 'jd-sub', text: T('journal.dist.models') }));
        var maxM = 0;
        models.forEach(function (m) { if (m.tokens.total > maxM) maxM = m.tokens.total; });
        models.slice(0, 6).forEach(function (m) {
          var val = el('span', { class: 'jd-val' }, [
            el('b', { text: fmtTokens(m.tokens.total) }),
            m.priced ? el('span', { text: ' · ' + fmtCost(m.cost, cur) }) : el('span', { class: 'jd-unpriced', text: ' · ' + T('journal.dist.unpriced') })
          ]);
          body.push(el('div', { class: 'jd-row', title: m.model + ' · ' + fmtInt(m.tokens.total) + ' tokens' }, [
            el('span', { class: 'jd-name', text: m.model }),
            el('div', { class: 'jd-track' }, [el('div', { class: 'jd-fill', style: 'width:' + (maxM > 0 ? Math.max(2, Math.round((m.tokens.total / maxM) * 100)) : 0) + '%' })]),
            val
          ]));
        });
        if (models.length > 6) {
          var restTokens = 0;
          models.slice(6).forEach(function (m) { restTokens += m.tokens.total || 0; });
          body.push(el('div', { class: 'jd-row jd-row-other' }, [
            el('span', { class: 'jd-name', text: T('journal.dist.other') }),
            el('div', { class: 'jd-track' }, [el('div', { class: 'jd-fill', style: 'width:' + (maxM > 0 ? Math.max(2, Math.round((restTokens / maxM) * 100)) : 0) + '%' })]),
            el('span', { class: 'jd-val' }, [el('b', { text: fmtTokens(restTokens) })])
          ]));
        }
      }
      if (projects.length) {
        body.push(el('div', { class: 'jd-sub', text: T('journal.dist.projects') }));
        var totalP = 0;
        projects.forEach(function (p) { totalP += p.tokens || 0; });
        projects.slice(0, 5).forEach(function (p) {
          var share = totalP > 0 ? p.tokens / totalP : 0;
          body.push(el('button', {
            class: 'jd-row jd-row-btn' + (state.project === p.name ? ' is-on' : ''), type: 'button', 'data-jv': 'pick-project', 'data-project': p.name,
            title: p.name + ' · ' + T('journal.dist.prompts', { n: p.prompts || 0 }) + ' · ' + T('journal.dist.clickFilter')
          }, [
            el('span', { class: 'jd-name', text: p.name }),
            el('div', { class: 'jd-track' }, [el('div', { class: 'jd-fill is-project', style: 'width:' + Math.max(2, Math.round(share * 100)) + '%' })]),
            el('span', { class: 'jd-val' }, [el('b', { text: pct(share) }), el('span', { text: ' · ' + fmtTokens(p.tokens) })])
          ]));
        });
        if (projects.length > 5) {
          var restP = 0;
          projects.slice(5).forEach(function (p) { restP += p.tokens || 0; });
          body.push(el('div', { class: 'jd-row jd-row-other' }, [
            el('span', { class: 'jd-name', text: T('journal.dist.other') }),
            el('div', { class: 'jd-track' }, [el('div', { class: 'jd-fill is-project', style: 'width:' + (totalP > 0 ? Math.max(2, Math.round((restP / totalP) * 100)) : 0) + '%' })]),
            el('span', { class: 'jd-val' }, [el('strong', { text: pct(totalP > 0 ? restP / totalP : 0) })])
          ]));
        }
      }
    }
    return el('section', { class: 'jv-panel jv-dist-panel' }, [
      el('div', { class: 'jv-panel-head' }, [
        el('div', null, [el('h3', { text: T('journal.dist.title') })]),
        el('span', { class: 'jv-pill', text: agents.map(function (a) { return (a.label || a.agent) + ' ' + a.prompts; }).join(' · ') || '—' })
      ]),
      body
    ]);
  }

  /* ------------------------------ 复盘小结 ------------------------------ */

  function currentDigestText() {
    if (state.digestTab === 'ai' && state.digestAi && state.digestAi.text) return state.digestAi.text;
    return (state.data && state.data.digest && state.data.digest.template) || '';
  }

  function buildDigestPanel(data) {
    var hasAi = !!(state.digestAi && state.digestAi.text);
    if (state.digestTab === 'ai' && !hasAi) state.digestTab = 'template';
    var exportMenu = el('div', { class: 'jv-menu jv-export-menu', role: 'menu', hidden: !state.exportMenuOpen }, [
      el('button', { class: 'jv-menu-item', type: 'button', role: 'menuitem', 'data-jv': 'export-md', text: T('journal.digest.exportMd') }),
      el('button', { class: 'jv-menu-item', type: 'button', role: 'menuitem', 'data-jv': 'export-json', text: T('journal.digest.exportJson') })
    ]);
    var exportWrap = el('span', { class: 'jv-export-wrap' }, [
      el('button', { class: 'jv-mini', type: 'button', 'data-jv': 'export-menu', 'aria-haspopup': 'menu', 'aria-expanded': state.exportMenuOpen ? 'true' : 'false' }, [
        ico('download'), el('span', { text: T('journal.digest.export') })
      ]),
      exportMenu
    ]);
    var actions = el('div', { class: 'jv-digest-actions' }, [
      exportWrap,
      el('button', { class: 'jv-mini', type: 'button', 'data-jv': 'digest-copy', text: T('journal.digest.copy') }),
      el('button', { class: 'jv-mini primary', type: 'button', 'data-jv': 'digest-ai', disabled: state.digestBusy }, [
        ico('sparkles'),
        el('span', { text: state.digestBusy ? T('journal.digest.aiLoading') : T('journal.digest.ai') })
      ])
    ]);
    var head = el('div', { class: 'jv-panel-head' }, [
      el('div', null, [el('h3', { text: T('journal.digest.title') })]),
      actions
    ]);
    var tabs = null;
    if (hasAi || state.digestTab === 'ai') {
      tabs = el('div', { class: 'jv-digest-tabs', role: 'tablist' }, [
        el('button', { class: 'jv-dtab' + (state.digestTab === 'template' ? ' is-on' : ''), type: 'button', role: 'tab', 'data-jv': 'digest-tab', 'data-tab': 'template', 'aria-selected': state.digestTab === 'template' ? 'true' : 'false', text: T('journal.digest.templateTab') }),
        el('button', { class: 'jv-dtab' + (state.digestTab === 'ai' ? ' is-on' : ''), type: 'button', role: 'tab', 'data-jv': 'digest-tab', 'data-tab': 'ai', 'aria-selected': state.digestTab === 'ai' ? 'true' : 'false', text: T('journal.digest.aiTab') })
      ]);
    }
    var tags = el('div', { class: 'jv-digest-tags' });
    if (hasAi && state.digestTab === 'ai') {
      tags.appendChild(el('span', { class: 'jv-ai-tag' }, [ico('sparkles'), el('span', { text: T('journal.digest.aiTime', { model: state.digestAi.model || 'AI', time: state.digestAi.createdAt ? fmtClock(state.digestAi.createdAt) : '' }) })]));
    } else if (state.demo) {
      tags.appendChild(el('span', { class: 'jv-ai-tag', text: T('journal.demoBadge') }));
    }
    var text;
    if (state.digestBusy) text = T('journal.digest.aiLoading');
    else if (state.digestTab === 'ai' && !hasAi) text = T('journal.digest.aiEmpty');
    else text = currentDigestText() || T('journal.empty.rangeEmpty');
    var body = [tabs, tags.childNodes.length ? tags : null, el('div', { class: 'jv-digest-text' + (state.digestBusy ? ' is-loading' : ''), text: text })];
    if (state.digestNote) {
      body.push(el('div', { class: 'jv-digest-note' }, [
        el('span', { text: state.digestNote }),
        !state.digestBusy ? el('button', { class: 'jv-link-btn', type: 'button', 'data-jv': 'digest-ai', text: T('journal.digest.retry') }) : null
      ]));
    }
    if (!hasAi || state.digestTab !== 'ai') body.push(el('div', { class: 'jv-digest-hint', text: T('journal.digest.aiHint') }));
    return el('section', { class: 'jv-panel jv-digest-panel', 'data-jv-digest': '1' }, [head, body]);
  }

  function replaceDigestPanel() {
    if (!els.body || state.detail) return;
    var old = els.body.querySelector('[data-jv-digest]');
    if (old && old.parentNode && state.data) old.parentNode.replaceChild(buildDigestPanel(state.data), old);
  }

  function doAiDigest() {
    if (state.digestBusy || !state.data) return;
    state.digestBusy = true;
    state.digestNote = '';
    replaceDigestPanel();
    var template = (state.data.digest && state.data.digest.template) || '';
    Promise.resolve(bridge.journalSummarize(queryParams({ style: 'ai', template: template }))).then(function (res) {
      state.digestBusy = false;
      if (res && res.ok) {
        state.digestAi = { text: res.text, model: res.model || '', cached: !!res.cached, createdAt: res.createdAt || 0 };
        state.digestTab = 'ai';
        state.digestNote = '';
      } else {
        state.digestNote = T('journal.digest.aiFail', { msg: (res && res.message) || '' });
        if (res && res.fallbackText && state.data && state.data.digest) state.data.digest.template = res.fallbackText;
      }
      replaceDigestPanel();
    }).catch(function (err) {
      state.digestBusy = false;
      state.digestNote = T('journal.digest.aiFail', { msg: (err && err.message) || '' });
      replaceDigestPanel();
    });
  }

  function doExport(format) {
    if (state.exportBusy) return;
    state.exportBusy = true;
    var payload = queryParams({ format: format, redact: true, digestText: state.digestAi && state.digestTab === 'ai' ? state.digestAi.text : '' });
    Promise.resolve(bridge.journalExport(payload)).then(function (res) {
      if (!res || !res.ok) { jToast(T('journal.digest.exportFail', { msg: (res && (res.message || res.error)) || '' })); return; }
      if (res.demo) { jToast(T('journal.digest.exportDemo')); return; }
      if (res.saved) jToast(T('journal.digest.exported', { name: res.filename || '' }));
      else jToast(T('journal.digest.exportCanceled'));
    }).catch(function (err) {
      jToast(T('journal.digest.exportFail', { msg: (err && err.message) || '' }));
    }).then(function () { state.exportBusy = false; });
  }

  /* ------------------------------ 会话详情 ------------------------------ */

  function openDetail(sessionKey, turnId) {
    if (!sessionKey) return;
    state.detailKey = sessionKey;
    state.detailTurn = turnId || '';
    state.detail = null;
    state.detailError = false;
    state.detailLoading = true;
    state.openTurns = {};
    state.stepsExpanded = {};
    state.scrollToOpen = !!turnId;
    state.exportMenuOpen = false;
    if (els.toolbar) els.toolbar.style.display = 'none';
    paintDetail();
    if (els.body) els.body.scrollTop = 0;
    Promise.resolve(bridge.journalGetSession({ key: sessionKey })).then(function (res) {
      if (state.detailKey !== sessionKey) return;
      state.detailLoading = false;
      if (!res || !res.ok || !res.session) {
        state.detail = null; state.detailError = true; paintDetail(); return;
      }
      state.detail = res.session;
      if (turnId) state.openTurns[turnId] = true;
      else {
        var turns = res.session.turns || [];
        if (turns.length) state.openTurns[turns[turns.length - 1].id] = true;
      }
      paintDetail();
      if (state.scrollToOpen) {
        state.scrollToOpen = false;
        var target = els.body && els.body.querySelector('.jd-turn.is-open');
        if (target && target.scrollIntoView) {
          target.scrollIntoView({ block: 'start' });
          target.classList.add('is-focus');
        }
      }
    }).catch(function () {
      if (state.detailKey !== sessionKey) return;
      state.detailLoading = false; state.detail = null; state.detailError = true; paintDetail();
    });
  }

  function backToMain() {
    state.detail = null; state.detailKey = ''; state.detailTurn = ''; state.detailError = false; state.detailLoading = false;
    state.stepsExpanded = {};
    if (els.toolbar) els.toolbar.style.display = '';
    if (state.data) { paintAll(); } else reload();
  }

  function aggregateSession(session) {
    var files = {}, commands = [], todos = [], subagents = [], models = {};
    var total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, total: 0, requests: 0 };
    var activeMs = 0, apiMs = 0, toolMs = 0, waitMs = 0, steps = 0, errors = 0, done = 0;
    (session.turns || []).forEach(function (t) {
      var tk = t.tokens || {};
      total.input += tk.input || 0; total.output += tk.output || 0; total.cacheRead += tk.cacheRead || 0; total.cacheWrite += tk.cacheWrite || 0;
      total.thinking += tk.thinking || 0; total.total += tk.total || 0; total.requests += tk.requests || 0;
      activeMs += t.activeMs || 0; apiMs += t.apiMs || 0; toolMs += t.toolMs || 0; waitMs += t.waitMs || 0;
      steps += t.stepsCount || (t.steps || []).length; errors += t.errors || 0;
      if (t.endReason === 'done') done++;
      var acts = t.actions || {};
      (acts.filesChanged || []).forEach(function (f) {
        var it = files[f.path] || (files[f.path] = { path: f.path, ops: [], add: 0, del: 0, count: 0 });
        (f.ops || []).forEach(function (op) { if (it.ops.indexOf(op) < 0) it.ops.push(op); });
        it.add += f.add || 0; it.del += f.del || 0; it.count++;
      });
      (acts.commands || []).forEach(function (c) { commands.push({ cmd: c.cmd, desc: c.desc, status: c.status, ms: c.ms, ts: c.ts || t.promptAt }); });
      (acts.todos || []).forEach(function (td) { if (td && td.status === 'completed') todos.push(td.content || ''); });
      (acts.subagents || []).forEach(function (sb) { subagents.push({ name: sb.name, status: sb.status, ms: sb.ms }); });
      Object.keys(t.modelCosts || {}).forEach(function (model) {
        var mc = t.modelCosts[model];
        var m = models[model] || (models[model] = { model: model, tokens: 0, estimated: null, priced: mc.priced, requests: 0 });
        m.tokens += mc.tokens || 0;
        if (mc.priced && mc.estimated != null) { m.estimated = (m.estimated || 0) + mc.estimated; m.priced = true; }
        var src = (t.models || {})[model];
        if (src) m.requests += src.requests || 0;
      });
    });
    commands.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    return { files: Object.keys(files).map(function (k) { return files[k]; }).sort(function (a, b) { return b.count - a.count; }), commands: commands, todos: todos, subagents: subagents, models: Object.keys(models).map(function (k) { return models[k]; }), total: total, activeMs: activeMs, apiMs: apiMs, toolMs: toolMs, waitMs: waitMs, steps: steps, errors: errors, done: done };
  }

  function paintDetail() {
    if (!els.body) return;
    if (state.detailLoading) { paintLoading(); return; }
    if (els.toolbar) els.toolbar.style.display = 'none';
    if (state.detailError || !state.detail) {
      clear(els.body);
      els.body.appendChild(el('div', { class: 'jv-empty' }, [
        el('div', { class: 'jv-empty-ico', icon: 'book' }),
        el('h3', { text: T('journal.detail.notFound') }),
        el('div', { class: 'jv-empty-actions' }, [
          el('button', { class: 'jv-mini primary', type: 'button', 'data-jv': 'detail-back', text: T('journal.detail.back') })
        ])
      ]));
      return;
    }
    var s = state.detail;
    var agg = aggregateSession(s);
    var cur = (s.cost && s.cost.currency) || 'CNY';
    var turns = s.turns || [];
    var frag = D.createDocumentFragment();

    var actionBtns = [
      el('button', { class: 'jv-mini', type: 'button', 'data-jv': 'copy-session' }, [ico('copy'), el('span', { text: T('journal.detail.copyMd') })]),
      el('button', { class: 'jv-mini', type: 'button', 'data-jv': 'ignore-session' }, [ico(s.ignored ? 'rotate' : 'x'), el('span', { text: s.ignored ? T('journal.detail.unignore') : T('journal.detail.ignore') })])
    ];
    frag.appendChild(el('div', { class: 'jd-top' }, [
      el('button', { class: 'jd-back', type: 'button', 'data-jv': 'detail-back' }, [ico('arrowLeft'), el('span', { text: T('journal.detail.back') })]),
      el('div', { class: 'jd-heading' }, [
        el('h3', { text: s.title || (turns[0] && turns[0].prompt) || '—', title: s.title || (turns[0] && turns[0].prompt) || '' }),
        el('p', { text: [s.project && s.project.name, s.agentLabel || s.agent, (agg.models.map(function (m) { return m.model; }).join(' / ')), s.gitBranch].filter(Boolean).join(' · ') + ' · ' + fmtClock(s.startedAt) + ' → ' + fmtClock(s.endedAt) })
      ]),
      el('div', { class: 'jd-actions' }, actionBtns)
    ]));
    if (s.ignored) frag.appendChild(el('div', { class: 'jd-ignored-note', text: T('journal.detail.ignoredHint') }));

    var chips = [
      el('span', { class: 'jd-chip' }, [ico('clock'), el('span', { text: T('journal.kpi.activeMs') }), el('b', { text: fmtDurCompact(agg.activeMs) })]),
      el('span', { class: 'jd-chip' }, [el('span', { text: T('journal.kpi.activeSub', { api: fmtDurCompact(agg.apiMs), tool: fmtDurCompact(agg.toolMs) }) })]),
      el('span', { class: 'jd-chip' }, [el('span', { text: T('journal.kpi.prompts') }), el('b', { text: String(turns.length) })]),
      el('span', { class: 'jd-chip' }, [el('span', { text: T('journal.detail.steps') }), el('b', { text: String(agg.steps) })]),
      el('span', { class: 'jd-chip' }, [el('span', { text: T('journal.detail.tokens') }), el('b', { text: fmtTokens(agg.total.total) })]),
      s.cost && s.cost.estimated != null ? el('span', { class: 'jd-chip' }, [el('span', { text: T('journal.kpi.cost') }), el('b', { text: fmtCost(s.cost.estimated, cur) })]) : null,
      agg.errors ? el('span', { class: 'jd-chip warn', text: T('journal.prompts.errors', { n: agg.errors }) }) : null
    ].filter(Boolean);
    frag.appendChild(el('div', { class: 'jd-chips' }, chips));

    // 左：轮次时间线
    var timeline = el('section', { class: 'jv-panel jd-timeline' }, [
      el('div', { class: 'jv-panel-head' }, [
        el('div', null, [el('h3', { text: T('journal.detail.turns') })]),
        el('span', { class: 'jv-pill', text: T('journal.prompts.count', { n: turns.length }) })
      ])
    ]);
    if (!turns.length) timeline.appendChild(el('div', { class: 'jv-empty-mini', text: T('journal.prompts.empty') }));
    turns.forEach(function (t, i) { timeline.appendChild(buildTurn(s, t, i)); });

    // 右：成果侧栏
    var side = el('div', { class: 'jd-side' });
    if (agg.files.length) {
      var fPanel = el('section', { class: 'jv-panel' }, [el('h4', null, [ico('fileText'), el('span', { text: T('journal.detail.files') + ' · ' + agg.files.length })])]);
      agg.files.slice(0, 10).forEach(function (f) {
        var sideEl = el('span', { class: 'jw-side' });
        if (f.add || f.del) sideEl.appendChild(el('span', { class: 'jw-diff' }, [
          el('span', { class: 'jw-est', text: '≈ ' }),
          el('span', { class: 'jw-add', text: '+' + (f.add || 0) }),
          el('span', { text: ' ' }),
          el('span', { class: 'jw-del', text: '−' + (f.del || 0) })
        ]));
        fPanel.appendChild(el('div', { class: 'jw-row' }, [
          el('div', { class: 'jw-main' }, [
            el('div', { class: 'jw-path', text: baseName(f.path), title: f.path }),
            el('div', { class: 'jw-sub', text: shortPath(f.path), title: f.path })
          ]),
          sideEl
        ]));
      });
      side.appendChild(fPanel);
    }
    if (agg.commands.length) {
      var cPanel = el('section', { class: 'jv-panel' }, [el('h4', null, [ico('code'), el('span', { text: T('journal.detail.commands') + ' · ' + agg.commands.length })])]);
      agg.commands.slice(0, 8).forEach(function (c) {
        var cls = c.status === 'error' ? 'error' : (c.status === 'done' ? 'done' : 'unknown');
        cPanel.appendChild(el('div', { class: 'jw-row' }, [
          ico(c.status === 'error' ? 'x' : (c.status === 'done' ? 'check' : 'clock'), 'jw-status-ico ' + cls),
          el('div', { class: 'jw-main' }, [
            el('div', { class: 'jw-cmd', text: shortCmd(c), title: c.cmd || '' }),
            c.desc && c.cmd && c.desc !== c.cmd ? el('div', { class: 'jw-sub' }, [el('code', { text: c.cmd })]) : null
          ]),
          el('span', { class: 'jw-side' }, [el('span', { text: c.ms ? fmtDurCompact(c.ms) : toolStatusLabel(c.status) })])
        ]));
      });
      side.appendChild(cPanel);
    }
    if (agg.todos.length) {
      var tPanel = el('section', { class: 'jv-panel' }, [el('h4', null, [ico('checkCircle'), el('span', { text: T('journal.detail.todos') + ' · ' + agg.todos.length })])]);
      agg.todos.slice(0, 8).forEach(function (td) {
        tPanel.appendChild(el('div', { class: 'jw-row' }, [ico('checkCircle', 'jw-status-ico done'), el('div', { class: 'jw-main' }, [el('div', { class: 'jw-path', text: td, title: td })])]));
      });
      side.appendChild(tPanel);
    }
    if (agg.subagents.length) {
      var sbPanel = el('section', { class: 'jv-panel' }, [el('h4', null, [ico('layers'), el('span', { text: T('journal.detail.subagents') + ' · ' + agg.subagents.length })])]);
      agg.subagents.slice(0, 6).forEach(function (sb) {
        sbPanel.appendChild(el('div', { class: 'jw-row' }, [
          ico('layers'),
          el('div', { class: 'jw-main' }, [el('div', { class: 'jw-path', text: sb.name || T('journal.detail.subtaskDefault') })]),
          el('span', { class: 'jw-side' }, [el('span', { text: sb.ms ? fmtDurCompact(sb.ms) : toolStatusLabel(sb.status) })])
        ]));
      });
      side.appendChild(sbPanel);
    }
    if (agg.models.length) {
      var mPanel = el('section', { class: 'jv-panel' }, [el('h4', null, [ico('sparkles'), el('span', { text: T('journal.detail.models') })])]);
      agg.models.forEach(function (m) {
        mPanel.appendChild(el('div', { class: 'jd-model-row' }, [
          el('span', { text: m.model, title: m.model }),
          el('span', null, [
            el('b', { text: fmtTokens(m.tokens) }),
            el('span', { text: ' · ' + (m.priced && m.estimated != null ? fmtCost(m.estimated, cur) : T('journal.dist.unpriced')) })
          ])
        ]));
      });
      var tk = agg.total;
      mPanel.appendChild(el('div', { class: 'jw-sub jd-token-breakdown', text: T('journal.detail.tokenBreakdown', {
        input: fmtInt(tk.input), output: fmtInt(tk.output), cacheRead: fmtInt(tk.cacheRead), cacheWrite: fmtInt(tk.cacheWrite)
      }) }));
      side.appendChild(mPanel);
    }
    if (s.reportedCost && s.reportedCost.usd != null) {
      var rcPanel = el('section', { class: 'jv-panel' }, [
        el('h4', null, [ico('clock'), el('span', { text: T('journal.detail.reportedCost') })]),
        el('div', { class: 'jd-model-row' }, [el('span', { text: T('journal.detail.reportedCostSource') }), el('b', { text: '$' + Number(s.reportedCost.usd).toFixed(4) })]),
        el('div', { class: 'jw-sub', text: T('journal.detail.reportedCostHint') })
      ]);
      side.appendChild(rcPanel);
    }
    if (s.cost && !s.cost.configured) {
      side.appendChild(el('section', { class: 'jv-panel' }, [el('h4', null, [ico('clock'), el('span', { text: T('journal.kpi.cost') })]), el('div', { class: 'jw-sub', text: T('journal.kpi.costNoneSub') })]));
    }
    if (!side.childNodes.length) {
      side.appendChild(el('section', { class: 'jv-panel' }, [el('div', { class: 'jv-empty-mini', text: T('journal.detail.noOutcome') })]));
    }

    frag.appendChild(el('div', { class: 'jd-layout' }, [timeline, side]));
    clear(els.body);
    els.body.appendChild(frag);
  }

  function buildTurn(session, t, index) {
    var open = !!state.openTurns[t.id];
    var cur = (session.cost && session.cost.currency) || 'CNY';
    var subChips = [
      el('span', { class: 'jp-status ' + statusClass(t.endReason), text: statusLabel(t.endReason) }),
      el('span', { text: fmtClock(t.promptAt) }),
      el('span', { text: '· ' + fmtDurCompact(t.activeMs) }),
      el('span', { text: '· ' + (t.stepsCount || (t.steps || []).length) + ' ' + (isEn() ? 'steps' : '步') }),
      el('span', { text: '· ' + fmtTokens(t.tokens ? t.tokens.total : 0) + ' tokens' }),
      t.cost != null ? el('span', { text: '· ' + fmtCost(t.cost, cur) }) : null,
      t.errors ? el('span', { class: 'jw-del', text: '· ' + T('journal.prompts.errors', { n: t.errors }) }) : null
    ].filter(Boolean);
    var head = el('button', { class: 'jd-turn-head', type: 'button', 'data-jv': 'toggle-turn', 'data-turn-id': t.id, 'aria-expanded': open ? 'true' : 'false' }, [
      el('span', { class: 'jd-turn-idx', text: 'T' + (index + 1) }),
      el('span', { class: 'jd-turn-main' }, [
        el('span', { class: 'jd-turn-prompt', text: t.prompt || (isEn() ? '(summary only)' : '（未记录提问正文）') }),
        el('span', { class: 'jd-turn-sub' }, subChips)
      ]),
      el('span', { class: 'jd-turn-caret', icon: 'chevronRight' })
    ]);
    var wrap = el('div', { class: 'jd-turn' + (open ? ' is-open' : ''), 'data-turn-id': t.id });
    wrap.appendChild(head);
    if (!open) return wrap;
    var body = el('div', { class: 'jd-turn-body' });
    body.appendChild(el('div', { class: 'jd-turn-tools' }, [
      el('button', { class: 'jv-mini jv-mini-xs', type: 'button', 'data-jv': 'copy-turn', 'data-turn-id': t.id }, [ico('copy'), el('span', { text: T('journal.detail.copyTurn') })])
    ]));
    if (t.promptRedacted) body.appendChild(el('div', { class: 'jd-redacted', text: T('journal.detail.promptRedacted') }));
    else body.appendChild(el('div', { class: 'jd-prompt-full', text: t.prompt || '' }));
    var steps = t.steps || [];
    var expanded = !!state.stepsExpanded[t.id];
    var shownSteps = expanded ? steps : steps.slice(0, 10);
    if (t.apiMs > 0) {
      body.appendChild(el('div', { class: 'jd-step' }, [
        el('span', { class: 'jd-step-ico is-model', icon: 'sparkles' }),
        el('div', { class: 'jd-step-main' }, [el('div', { class: 'jd-step-title', text: T('journal.detail.thinking') })]),
        el('span', { class: 'jd-step-ms', text: fmtDurCompact(t.apiMs) })
      ]));
    }
    shownSteps.forEach(function (st) {
      var sc = st.status === 'error' ? 'is-error' : (st.status === 'done' ? 'is-done' : (st.status === 'running' ? 'is-model' : 'is-idle'));
      var title = (st.label || kindLabel(st.kind)) + (st.detail ? ' · ' + st.detail : '');
      body.appendChild(el('div', { class: 'jd-step' }, [
        el('span', { class: 'jd-step-ico ' + sc, icon: st.status === 'error' ? 'x' : (TOOL_ICON[st.kind] || 'sparkles') }),
        el('div', { class: 'jd-step-main' }, [
          el('div', { class: 'jd-step-title', title: title }, [el('span', { text: title }), st.tool ? el('small', { text: st.tool }) : null]),
          st.status !== 'done' ? el('div', { class: 'jw-sub', text: toolStatusLabel(st.status) }) : null,
          st.error ? el('div', { class: 'jd-step-error', text: st.error }) : null
        ]),
        el('span', { class: 'jd-step-ms', text: st.ms ? fmtDurCompact(st.ms) : (st.status === 'running' ? '…' : '') })
      ]));
    });
    if (steps.length > 10) {
      body.appendChild(el('button', { class: 'jv-more jd-steps-more', type: 'button', 'data-jv': 'toggle-steps', 'data-turn-id': t.id, text: expanded ? T('journal.detail.hideSteps') : T('journal.detail.showSteps', { n: steps.length }) }));
    }
    if (!steps.length && !(t.apiMs > 0)) {
      body.appendChild(el('div', { class: 'jv-empty-mini', text: T('journal.work.empty') }));
    }
    if (t.reply) {
      body.appendChild(el('div', { class: 'jd-reply-wrap' }, [
        el('div', { class: 'jd-reply-label', text: T('journal.detail.reply').toUpperCase() }),
        el('div', { class: 'jd-reply-text', text: t.reply })
      ]));
    }
    wrap.appendChild(body);
    return wrap;
  }

  function turnMarkdown(t, index) {
    var lines = [];
    lines.push('## T' + (index + 1) + ' · ' + fmtClock(t.promptAt) + ' · ' + statusLabel(t.endReason));
    lines.push('');
    lines.push('> ' + (t.prompt || ''));
    lines.push('');
    (t.steps || []).forEach(function (st) {
      lines.push('- ' + (st.label || kindLabel(st.kind)) + (st.detail ? ' · ' + st.detail : '') + '（' + (st.tool || '') + ' · ' + toolStatusLabel(st.status) + (st.ms ? ' · ' + fmtDurCompact(st.ms) : '') + '）' + (st.error ? ' — ' + st.error : ''));
    });
    if (t.reply) { lines.push(''); lines.push('**' + T('journal.detail.reply') + '**：' + t.reply); }
    return lines.join('\n');
  }

  function sessionMarkdown(s) {
    var agg = aggregateSession(s);
    var cur = (s.cost && s.cost.currency) || 'CNY';
    var lines = [];
    lines.push('# ' + (s.title || T('journal.title')));
    lines.push('');
    lines.push('- ' + T('journal.filter.project') + '：' + ((s.project && s.project.name) || '') + ' · Agent：' + (s.agentLabel || s.agent || '') + ' · ' + T('journal.dist.models') + '：' + agg.models.map(function (m) { return m.model; }).join(' / '));
    lines.push('- 时间：' + fmtDate(s.startedAt) + ' ' + fmtClock(s.startedAt) + ' → ' + fmtClock(s.endedAt));
    lines.push('- ' + T('journal.kpi.activeMs') + ' ' + fmtDurLong(agg.activeMs) + '（' + T('journal.kpi.activeSub', { api: fmtDurLong(agg.apiMs), tool: fmtDurLong(agg.toolMs) }) + '）· ' + (s.turns || []).length + ' ' + T('journal.kpi.prompts') + ' · ' + agg.steps + ' ' + T('journal.detail.steps') + ' · ' + agg.total.total + ' tokens' + (s.cost && s.cost.estimated != null ? ' · ' + T('journal.kpi.cost') + ' ' + fmtCost(s.cost.estimated, cur) : ''));
    lines.push('');
    (s.turns || []).forEach(function (t, i) {
      lines.push(turnMarkdown(t, i));
      lines.push('');
    });
    return lines.join('\n');
  }

  function doIgnore() {
    var s = state.detail;
    if (!s) return;
    var target = !s.ignored;
    Promise.resolve(bridge.journalIgnoreSession(s.key, target)).then(function (res) {
      if (res && res.ok) {
        s.ignored = target;
        paintDetail();
        jToast(T(target ? 'journal.detail.ignored' : 'journal.detail.unignored'));
        reload();
      }
    }).catch(function () { /* ignore */ });
  }

  /* ------------------------------ 事件分发 ------------------------------ */

  function onBodyClick(e) {
    var btn = e.target.closest('[data-jv]');
    if (!btn) return;
    var act = btn.getAttribute('data-jv');
    if (act === 'prompt') {
      openDetail(btn.getAttribute('data-session-key'), btn.getAttribute('data-turn-id'));
      return;
    }
    if (act === 'work-tab') {
      state.workTab = btn.getAttribute('data-tab') || 'files';
      state.workExpanded = false;
      savePrefs();
      if (state.data) replacePanel('[data-jv-work]', buildWorkPanel(state.data));
      return;
    }
    if (act === 'more-work' || act === 'less-work') {
      state.workExpanded = act === 'more-work';
      if (state.data) replacePanel('[data-jv-work]', buildWorkPanel(state.data));
      return;
    }
    if (act === 'more-prompts') {
      if (state.loading) return;
      state.promptLimit = Math.min(PROMPT_MAX, state.promptLimit + PROMPT_STEP);
      var keepScroll = els.body.scrollTop;
      reload().then(function () { if (els.body) els.body.scrollTop = keepScroll; });
      return;
    }
    if (act === 'trend-metric') {
      var m = btn.getAttribute('data-metric');
      if (TREND_METRICS.indexOf(m) < 0 || state.trendMetric === m) return;
      state.trendMetric = m;
      savePrefs();
      if (state.data) replacePanel('[data-jv-trend]', buildTrendPanel(state.data));
      return;
    }
    if (act === 'digest-copy') {
      copyText(currentDigestText()).then(function (ok) { jToast(ok ? T('journal.digest.copied') : T('journal.detail.copyMd')); });
      return;
    }
    if (act === 'copy-session') {
      if (!state.detail) return;
      copyText(sessionMarkdown(state.detail)).then(function (ok) { jToast(ok ? T('journal.detail.copied') : T('journal.detail.copyMd')); });
      return;
    }
    if (act === 'copy-turn') {
      if (!state.detail) return;
      var tid = btn.getAttribute('data-turn-id');
      var idx = -1, turn = null;
      (state.detail.turns || []).forEach(function (t, i) { if (t.id === tid) { idx = i; turn = t; } });
      if (!turn) return;
      copyText(turnMarkdown(turn, idx)).then(function (ok) { jToast(ok ? T('journal.detail.copiedTurn') : T('journal.detail.copyMd')); });
      return;
    }
    if (act === 'digest-tab') {
      var tab = btn.getAttribute('data-tab') === 'ai' ? 'ai' : 'template';
      state.digestTab = tab;
      replaceDigestPanel();
      return;
    }
    if (act === 'export-menu') {
      state.exportMenuOpen = !state.exportMenuOpen;
      replaceDigestPanel();
      return;
    }
    if (act === 'export-md') { state.exportMenuOpen = false; replaceDigestPanel(); doExport('md'); return; }
    if (act === 'export-json') { state.exportMenuOpen = false; replaceDigestPanel(); doExport('json'); return; }
    if (act === 'digest-ai') { doAiDigest(); return; }
    if (act === 'retry' || act === 'refresh') { reload(); return; }
    if (act === 'clear-filters') {
      state.agent = 'all'; state.project = 'all'; state.q = '';
      if (tb.searchInput) tb.searchInput.value = '';
      resetPaging(); savePrefs(); reload();
      return;
    }
    if (act === 'clear-agent') { state.agent = 'all'; resetPaging(); savePrefs(); reload(); return; }
    if (act === 'clear-project') { state.project = 'all'; resetPaging(); savePrefs(); reload(); return; }
    if (act === 'clear-query') { state.q = ''; if (tb.searchInput) tb.searchInput.value = ''; resetPaging(); savePrefs(); reload(); return; }
    if (act === 'range-all') { setRange('all'); return; }
    if (act === 'open-journal-settings') { openJournalSettings(); return; }
    if (act === 'pick-agent') {
      var ag = btn.getAttribute('data-agent') || 'all';
      state.agent = state.agent === ag ? 'all' : ag;
      resetPaging(); savePrefs(); reload();
      return;
    }
    if (act === 'pick-project') {
      var pj = btn.getAttribute('data-project') || 'all';
      state.project = state.project === pj ? 'all' : pj;
      resetPaging(); savePrefs(); reload();
      return;
    }
    if (act === 'detail-back') { backToMain(); return; }
    if (act === 'toggle-turn') {
      var id = btn.getAttribute('data-turn-id');
      if (!id) return;
      state.openTurns[id] = !state.openTurns[id];
      var keep = els.body.scrollTop;
      paintDetail();
      if (els.body) els.body.scrollTop = keep;
      return;
    }
    if (act === 'toggle-steps') {
      var sid = btn.getAttribute('data-turn-id');
      if (!sid) return;
      state.stepsExpanded[sid] = !state.stepsExpanded[sid];
      var keep2 = els.body.scrollTop;
      paintDetail();
      if (els.body) els.body.scrollTop = keep2;
      return;
    }
    if (act === 'ignore-session') { doIgnore(); return; }
  }

  function onLocaleChange() {
    if (!state.open) return;
    state.toolbarBuilt = false;
    if (state.detail) { paintDetail(); return; }
    if (state.data) { paintFresh(); buildToolbar(); syncToolbar(state.data); paintMain(); }
    else if (state.error) paintError();
    else if (!state.loadedOnce) paintLoading();
  }

  window.MomoJournal = {
    init: init,
    open: open,
    close: close,
    reload: reload,
    refresh: function () { if (state.open) reload(); },
    onLocaleChange: onLocaleChange,
    isOpen: function () { return state.open; },
    _state: state,
    // 供测试 / 调试：格式化与小计
    _aggregateSession: aggregateSession
  };
})();
