/* ==========================================================================
   MOMO 任务台 · 当前任务视图
   - Electron：订阅桌宠通过 IPC 同步过来的任务状态，并把按钮指令发回桌宠
   - 浏览器嵌入：通过 BroadcastChannel / localStorage 与桌宠页同步
   - 浏览器独立打开：自带一份本地任务引擎，方便单独预览任务台
   ========================================================================== */
(function () {
  'use strict';

  var D = document;
  var $ = function (sel) { return D.querySelector(sel); };
  var Icons = window.MomoIcons;
  var TaskNS = window.MomoTask;
  var bridge = window.PetBridge;

  var isElectron = bridge.isElectron;
  var embedded = bridge.embedded;
  var params = new URLSearchParams(window.location.search);
  var localStandalone = !isElectron && !embedded;
  var CIRC = 2 * Math.PI * 58;
  var PRESETS = TaskNS.PRESET_TASKS;

  var el = {
    hero: $('#hero'),
    heroStatusText: $('#heroStatusText'),
    heroSourceText: $('#heroSourceText'),
    heroTitle: $('#heroTitle'),
    heroPhase: $('#heroPhase'),
    btnPause: $('#btnPause'),
    btnPauseIcon: $('#btnPauseIcon'),
    btnPauseLabel: $('#btnPauseLabel'),
    btnRestart: $('#btnRestart'),
    btnRestartLabel: $('#btnRestartLabel'),
    heroEtaText: $('#heroEtaText'),
    dial: $('#dial'),
    dialValue: $('#dialValue'),
    heroPct: $('#heroPct'),
    dialLabel: $('#dialLabel'),
    heroSteps: $('#heroSteps'),
    stepCounter: $('#stepCounter'),
    stepsList: $('#stepsList'),
    outputCard: $('.output-card'),
    outputCount: $('#outputCount'),
    deliverablePreview: $('#deliverablePreview'),
    deliverableTitle: $('#deliverableTitle'),
    docBadge: $('#docBadge'),
    docTitle: $('#docTitle'),
    docDesc: $('#docDesc'),
    docTags: $('#docTags'),
    outputList: $('#outputList'),
    logList: $('#logList'),
    sidePetStatus: $('#sidePetStatus'),
    sidePct: $('#sidePct'),
    sideLine: $('#sideLine'),
    sideBar: $('#sideBar'),
    taskList: $('#taskList'),
    taskCount: $('#taskCount'),
    sideHeadLabel: $('#sideHeadLabel'),
    sideQuoteText: $('#sideQuoteText'),
    btnNewTask: $('#btnNewTask'),
    greetTitle: $('#greetTitle'),
    syncBubble: $('#syncBubble'),
    syncAction: $('#syncAction'),
    syncPill: $('#syncPill'),
    btnBackDesktop: $('#btnBackDesktop'),
    backLabel: $('#backLabel'),
    winMin: $('#winMin'),
    winMax: $('#winMax'),
    winMaxIcon: $('#winMaxIcon'),
    winClose: $('#winClose'),
    btnHelp: $('#btnHelp'),
    railTabs: $('#railTabs'),
    railPcDot: $('#railPcDot'),
    heroIdleActions: $('#heroIdleActions'),
    heroIdleJournal: $('#heroIdleJournal'),
    heroIdleNew: $('#heroIdleNew'),
    heroIdleConnect: $('#heroIdleConnect'),
    tbStatusText: $('#tbStatusText'),
    tbDot: $('#tbDot'),
    composerLayer: $('#composerLayer'),
    composerClose: $('#composerClose'),
    composerCancel: $('#composerCancel'),
    composerSubmit: $('#composerSubmit'),
    customTitle: $('#customTitle'),
    btnCopyApi: $('#btnCopyApi'),
    copyLabel: $('#copyLabel'),
    apiCode: $('#apiCode'),
    toast: $('#toast'),
    healthPill: $('#healthPill'),
    healthText: $('#healthText'),
    metricCpu: $('#metricCpu'),
    cpuPct: $('#cpuPct'),
    cpuBar: $('#cpuBar'),
    cpuMeta: $('#cpuMeta'),
    metricMem: $('#metricMem'),
    memPct: $('#memPct'),
    memBar: $('#memBar'),
    memMeta: $('#memMeta'),
    metricTemp: $('#metricTemp'),
    tempVal: $('#tempVal'),
    tempBar: $('#tempBar'),
    tempMeta: $('#tempMeta'),
    metricDisk: $('#metricDisk'),
    diskPct: $('#diskPct'),
    diskBar: $('#diskBar'),
    diskMeta: $('#diskMeta'),
    coreBars: $('#coreBars'),
    healthIssues: $('#healthIssues'),
    healthUptime: $('#healthUptime'),
    healthUpdated: $('#healthUpdated'),
    btnCharacters: $('#btnCharacters'),
    charModal: $('#charModal'),
    charClose: $('#charClose'),
    charGrid: $('#charGrid'),
    charName: $('#charName'),
    charFile: $('#charFile'),
    charCreateBtn: $('#charCreateBtn'),
    charHint: $('#charHint'),
    btnSettings: $('#btnSettings'),
    approvalCenter: $('#approvalCenter'),
    approvalCount: $('#approvalCount'),
    approvalList: $('#approvalList'),
    approvalHistoryWrap: $('#approvalHistoryWrap'),
    approvalHistory: $('#approvalHistory'),
    summaryCard: $('#summaryCard'),
    summaryBody: $('#summaryBody'),
    summaryRegen: $('#summaryRegen'),
    summaryCopy: $('#summaryCopy'),
    focusCard: $('#focusCard'),
    focusPill: $('#focusPill'),
    focusPillText: $('#focusPillText'),
    focusTime: $('#focusTime'),
    focusModeLabel: $('#focusModeLabel'),
    focusToday: $('#focusToday'),
    focusBar: $('#focusBar'),
    focusToggle: $('#focusToggle'),
    focusSkip: $('#focusSkip'),
    focusReset: $('#focusReset'),
    focusHistory: $('#focusHistory'),
    healthAlerts: $('#healthAlerts'),
    settingsModal: $('#settingsModal'),
    settingsClose: $('#settingsClose'),
    settingsNav: $('#settingsNav'),
    settingsBody: $('#settingsBody'),
    settingsHint: $('#settingsHint'),
    welcomeModal: $('#welcomeModal'),
    welcomeClose: $('#welcomeClose'),
    welcomeSteps: $('#welcomeSteps'),
    welcomeBody: $('#welcomeBody'),
    welcomeSkip: $('#welcomeSkip'),
    welcomeBack: $('#welcomeBack'),
    welcomeNext: $('#welcomeNext')
  };

  var currentState = null;
  var currentSessions = [];
  var characterList = [];
  var characterPayload = null;
  var charPendingDataUrl = null;
  var localEngine = null;
  var fallbackTimer = null;
  var toastTimer = null;
  var copyTimer = null;
  var lastNoticeAt = 0;
  var sig = { heroSteps: '', steps: '', logs: '', outputs: '', outputsStatus: '', taskList: '' };
  var appSettings = null;
  var approvalState = { pending: [], history: [] };
  var approvalConfirmUntil = {};
  var focusState = null;
  var alertsState = null;
  var aiState = { config: null, usage: null, lastTurn: null };
  var currentSummary = null;
  var summaryStatus = 'idle'; // idle | loading | done | error
  var summaryMessage = '';
  var settingsTab = 'general';
  var hookStatus = null;
  var bridgeInfo = null;
  var settingsTestInfo = '';
  var alertsSeen = {};
  var lastSystemState = null;
  var agentsInfo = [];
  var autoStatus = null;
  var settingsRefreshSeq = 0;
  var settingsSaving = 0;
  var journalSettings = null;
  var journalClearArmUntil = 0;
  var currentView = 'task';
  var railTab = 'pet';
  var taskUpdateState = { status: 'idle' };
  var welcomeStep = 1;
  var welcomeDiagnostics = null;
  var welcomeDiagnosing = false;
  var welcomeHookBusy = false;

  var API_TEXT = [
    'curl -X POST http://127.0.0.1:47321/task \\',
    '  -H "Content-Type: application/json" \\',
    '  -d \'{"title":"整理 Q4 用户反馈","phase":"提炼洞察","progress":68,"status":"working"}\'',
    '# 查看实时状态： curl http://127.0.0.1:47321/state'
  ].join('\n');

  /* ------------------------------ 小工具 ------------------------------ */

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function currentI18n() {
    var lang = (appSettings && appSettings.general && appSettings.general.language) || 'auto';
    var sys = (typeof navigator !== 'undefined' && navigator.language) || 'zh-CN';
    if (window.MomoI18n) return window.MomoI18n.create(lang, sys);
    return { locale: 'zh-CN', t: function (k) { return k; }, applyDom: function () {} };
  }
  function T(key, vars) { return currentI18n().t(key, vars); }
  function applyI18n() {
    var i = currentI18n();
    if (i && i.applyDom) i.applyDom(D);
    D.documentElement.lang = i.locale || 'zh-CN';
    renderSettingsNav();
    if (isSettingsOpen()) renderSettingsBody();
    if (isWelcomeOpen()) renderWelcome();
    if (window.MomoJournal && window.MomoJournal.onLocaleChange) window.MomoJournal.onLocaleChange();
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function formatClock(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function mountIcons(root) {
    root.querySelectorAll('[data-icon]').forEach(function (node) {
      node.innerHTML = Icons.icon(node.getAttribute('data-icon'));
    });
  }
  function setIcon(target, name) {
    if (!target) return;
    target.innerHTML = Icons.icon(name);
    target.setAttribute('data-icon', name);
  }
  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }
  function toast(msg) {
    clearTimeout(toastTimer);
    el.toast.textContent = msg;
    el.toast.hidden = false;
    el.toast.style.animation = 'none';
    void el.toast.offsetWidth;
    el.toast.style.animation = '';
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 2400);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      var ta = D.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      D.body.appendChild(ta);
      ta.select();
      var ok = D.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  /* ------------------------------ 状态渲染 ------------------------------ */

  var STATUS_TEXT = { working: '进行中', paused: '已暂停', awaiting_approval: '等待确认', awaiting_input: '等待输入', error: '出错', done: '已完成', idle: '空闲中' };
  var SIDE_LINES = {
    working: ['我在认真推进任务呢～', '这一步交给我，放心～', '马上就好，再等我一下下～', '快完成啦，我再仔细检查一遍～', '就快交付啦，再核对下细节～'],
    paused: '先歇一下，我帮你守着进度～',
    done: '完成啦！快来看看成果吧～',
    idle: '待机中，随时可以接新任务～'
  };

  function applyState(state) {
    if (!state || typeof state !== 'object') return;
    currentState = state;
    // 设置弹窗打开时暂停后台重绘，关闭弹窗后统一刷新，避免设置界面卡顿
    if (isSettingsOpen()) return;
    renderAll(state);
    renderApprovalCenter();
  }

  function isSettingsOpen() {
    return !!(el.settingsModal && !el.settingsModal.hidden);
  }

  function isLiveState(s) {
    return !!(s && s.source && s.source !== 'demo');
  }
  function progressIsKnown(s) {
    return s.progressKnown !== false;
  }
  function formatElapsed(ms) {
    var sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (sec < 60) return sec + ' 秒';
    return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
  }
  function formatTokens(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'K';
    return String(n);
  }

  function renderAll(s) {
    var status = s.status || 'idle';
    var live = isLiveState(s);
    var known = progressIsKnown(s);

    // ---- 主卡片 ----
    el.hero.setAttribute('data-status', status);
    el.hero.classList.toggle('is-live', live);
    if (el.heroIdleActions) el.heroIdleActions.hidden = status !== 'idle';
    if (el.heroIdleNew) el.heroIdleNew.hidden = isElectron;
    setText(el.heroStatusText, STATUS_TEXT[status] || '进行中');
    var activeAgentName = s.agentLabel || 'Agent';
    var titleFallback = status === 'idle' ? (isElectron ? activeAgentName + ' 当前空闲中' : '现在没有进行中的任务') : '正在读取会话…';
    setText(el.heroTitle, status === 'idle' ? titleFallback : (s.title || titleFallback));

    var phaseText;
    if (status === 'awaiting_approval' || status === 'awaiting_input') {
      var waitAgent = s.agentLabel || s.agentId || 'Agent';
      var waitAp = s.approval || {};
      phaseText = (status === 'awaiting_input' ? '等待输入（' : '等待确认（') + waitAgent + '）· ' + (waitAp.title || s.phaseDetail || s.phaseLabel || '');
    } else if (status === 'working') {
      phaseText = '正在「' + (s.phaseLabel || '工作中') + '」' + (s.phaseDetail ? ' · ' + s.phaseDetail : '');
      if (s.stalled) phaseText = '长时间无输出 · ' + (s.phaseLabel || '工作中') + (s.phaseDetail ? ' · ' + s.phaseDetail : '');
      else if (s.approvalHint) phaseText += ' · 可能等待确认或在执行耗时命令';
    } else if (status === 'paused') {
      phaseText = '暂停在「' + (s.phaseLabel || '') + '」· 等待继续';
    } else if (status === 'done') {
      phaseText = live
        ? '任务已完成 · 共执行 ' + (s.stepsCompleted || 0) + ' 步' + (s.elapsedMs ? '，用时 ' + formatElapsed(s.elapsedMs) : '')
        : '全部步骤已完成 · 交付物已经整理好啦';
    } else if (status === 'error') {
      phaseText = '出错：' + (s.phaseDetail || (s.lastError && s.lastError.message) || '任务执行出错');
    } else {
      phaseText = isElectron ? 'Agent 一旦开始工作，MOMO 会自动在桌面上实时汇报进度' : '还没有进行中的任务，派一个新任务给 MOMO 吧';
    }
    setText(el.heroPhase, phaseText);

    if (status === 'idle') {
      setText(el.heroSourceText, isElectron ? '等待 Agent 开始新的工作' : '等待你的下一个任务');
    } else if (s.source === 'claude') {
      var sessionLabel = s.projectName ? (s.projectName + (s.model ? ' · ' + s.model : '')) : 'Claude 会话';
      setText(el.heroSourceText, '来自 Claude 会话（' + sessionLabel + '）· 实时同步至桌宠');
    } else if (s.source === 'agent') {
      var aLabel = s.agentLabel || s.agentId || 'Agent';
      var aProj = s.projectName ? ('（' + s.projectName + (s.model ? ' · ' + s.model : '') + '）') : (s.model ? '（' + s.model + '）' : '');
      setText(el.heroSourceText, '来自 ' + aLabel + ' 会话' + aProj + ' · 实时同步至桌宠');
    } else if (s.source === 'external') {
      setText(el.heroSourceText, '由外部任务来源实时推送');
    } else {
      setText(el.heroSourceText, '演示任务 · 实时同步至桌宠');
    }

    // ---- 进度环 ----
    var pct = known ? Math.max(0, Math.min(100, s.progress || 0)) : 0;
    el.dial.classList.toggle('is-unknown', !known);
    el.dial.style.setProperty('--p', String(known ? pct : 100));
    el.dial.setAttribute('aria-label', known ? ('任务进度 ' + pct + '%') : ('已执行 ' + (s.stepsCompleted || 0) + ' 步'));
    el.dialValue.style.strokeDashoffset = String(CIRC * (1 - (known ? pct : 0) / 100));
    if (known) {
      setText(el.heroPct, String(pct));
      setText(el.dialLabel, status === 'done' ? '全部完成' : status === 'paused' ? '已暂停' : status === 'idle' ? '等待开始' : '已完成');
    } else {
      setText(el.heroPct, String(s.stepsCompleted || 0));
      setText(el.dialLabel, '已执行步数');
    }

    // ---- 按钮（真实 Claude 会话由会话本身控制，不提供假暂停/重开）----
    if (live) {
      el.btnPause.hidden = true;
      el.btnRestart.hidden = true;
    } else {
      el.btnPause.hidden = false;
      el.btnRestart.hidden = false;
      var pauseLabel = '暂停一下', pauseIcon = 'pause', pauseDisabled = false;
      if (status === 'working') { /* 默认值 */ }
      else if (status === 'paused') { pauseLabel = '继续推进'; pauseIcon = 'play'; }
      else if (status === 'done') { pauseLabel = '已完成'; pauseIcon = 'check'; pauseDisabled = true; }
      else { pauseLabel = '等待任务'; pauseIcon = 'play'; pauseDisabled = true; }
      setText(el.btnPauseLabel, pauseLabel);
      if (el.btnPauseIcon.getAttribute('data-icon') !== pauseIcon) setIcon(el.btnPauseIcon, pauseIcon);
      el.btnPause.disabled = pauseDisabled;
      var restartLabel = s.taskId ? (s.source === 'external' ? '改为演示任务' : '重新演示') : '重新演示';
      setText(el.btnRestartLabel, restartLabel);
      el.btnRestart.disabled = !s.taskId;
    }

    var etaText;
    if (status === 'awaiting_approval' || status === 'awaiting_input') {
      etaText = (status === 'awaiting_input' ? '等待输入' : '等待确认') + ' · 已运行 ' + formatElapsed(s.elapsedMs || 0);
    } else if (status === 'error') {
      etaText = '出现错误 · 已运行 ' + formatElapsed(s.elapsedMs || 0);
    } else if (status === 'working') {
      etaText = live
        ? ('已运行 ' + formatElapsed(s.elapsedMs) + (known ? '' : ' · 已执行 ' + (s.stepsCompleted || 0) + ' 步'))
        : (s.remainingText ? '预计还需 ' + s.remainingText : '实时同步中');
    } else if (status === 'paused') {
      etaText = '任务已暂停';
    } else if (status === 'done') {
      etaText = live ? ('用时 ' + formatElapsed(s.elapsedMs || 0)) : ('用时 ' + formatElapsed(s.elapsedMs || 0));
    } else {
      etaText = live ? '等待 Agent 开始下一步工作' : '等你派发新任务';
    }
    setText(el.heroEtaText, etaText);

    // ---- 标题栏状态 ----
    var tbText;
    if (status === 'awaiting_approval' || status === 'awaiting_input') {
      tbText = (s.agentLabel || s.agentId || 'Agent') + (status === 'awaiting_input' ? ' 在等待输入' : ' 在等待确认') + ' · 请回窗口处理';
    } else if (status === 'error') {
      tbText = (s.agentLabel || s.agentId || 'Agent') + ' 执行出错 · 请查看过程记录';
    } else if (status === 'working') {
      tbText = live
        ? ('MOMO 正在实时汇报 · ' + (known ? pct + '%' : '已执行 ' + (s.stepsCompleted || 0) + ' 步'))
        : ('MOMO 正在陪你推进 · ' + pct + '%');
    } else if (status === 'paused') {
      tbText = '任务已暂停 · 当前 ' + pct + '%';
    } else if (status === 'done') {
      tbText = live ? ('实时任务已完成 · 共 ' + (s.stepsCompleted || 0) + ' 步') : '任务已完成 · MOMO 正在桌面上撒花';
    } else {
      tbText = isElectron ? 'Agent 空闲中 · 等待新任务' : 'MOMO 待机中 · 等你派任务';
    }
    setText(el.tbStatusText, tbText);

    renderHeroSteps(s);
    renderSteps(s);
    renderOutputs(s);
    renderLogs(s);
    renderSide(s);
    renderSync(s);
    renderTaskList(s);
  }

  function renderHeroSteps(s) {
    if (isLiveState(s)) {
      el.heroSteps.hidden = true;
      return;
    }
    el.heroSteps.hidden = false;
    var phases = s.phases || [];
    var key = !s.taskId ? 'idle' : phases.map(function (p) { return p.state + ':' + p.label; }).join('|');
    if (key === sig.heroSteps) return;
    sig.heroSteps = key;
    if (!s.taskId || !phases.length) {
      el.heroSteps.innerHTML = '<div class="hstep active" style="flex:1"><i></i><span>等待新任务</span></div>';
      return;
    }
    el.heroSteps.innerHTML = phases.map(function (p) {
      return '<div class="hstep ' + p.state + '"><i></i><span>' + esc(p.label) + '</span></div>';
    }).join('');
  }

  function renderSteps(s) {
    var phases = s.phases || [];
    var live = isLiveState(s);
    var key = (!s.taskId ? 'idle' : s.taskId) + '|' + (s.status || '') + '|' + (s.phaseIndex || 0) + '|' + (s.stepsCompleted || 0) + '|' +
      phases.map(function (p) { return p.state + ':' + p.label + ':' + (p.detail || ''); }).join('|');
    if (key === sig.steps) return;
    sig.steps = key;

    if (!s.taskId || !phases.length) {
      setText(el.stepCounter, live ? '实时监听中' : '等待任务');
      el.stepsList.innerHTML = '<div class="step-row pending" style="opacity:.9">' +
        '<span class="step-idx" style="background:#efe4ff;color:#6247c4">' + Icons.icon('sparkles') + '</span>' +
        '<div class="step-copy"><strong>' + (live ? '还没有执行步骤，开始工作后会实时出现在这里' : '还没有执行步骤') + '</strong></div>' +
        '<span class="step-state">' + (live ? '监听中' : '待命') + '</span></div>';
      return;
    }

    if (live) {
      if (s.totalSteps) {
        var doneCount = phases.filter(function (p) { return p.state === 'done'; }).length;
        setText(el.stepCounter, '已完成 ' + doneCount + ' / ' + s.totalSteps + ' 步');
      } else {
        setText(el.stepCounter, s.status === 'done' ? ('共 ' + (s.stepsCompleted || 0) + ' 步') : ('已执行 ' + (s.stepsCompleted || 0) + ' 步'));
      }
    } else if (s.status === 'done') {
      setText(el.stepCounter, '全部 ' + phases.length + ' 步已完成');
    } else {
      setText(el.stepCounter, '第 ' + (s.phaseIndex + 1) + ' / ' + phases.length + ' 步');
    }

    var stateLabels = { done: '完成', active: '进行中', paused: '已暂停', pending: '待开始', error: '失败' };
    el.stepsList.innerHTML = phases.map(function (p, i) {
      var idx = p.state === 'done' ? Icons.icon('check') : pad2(i + 1);
      return '<div class="step-row ' + p.state + '">' +
        '<span class="step-idx">' + idx + '</span>' +
        '<div class="step-copy"><strong>' + esc(p.label) + '</strong>' +
        '<p class="step-detail">' + esc(p.detail) + '</p></div>' +
        '<span class="step-state">' + (stateLabels[p.state] || '待开始') + '</span>' +
        '</div>';
    }).join('');
  }

  function splitOutput(out) {
    var parts = String(out || '').split(' · ');
    return { name: parts[0] || '任务成果', tag: parts[1] || '' };
  }

  function renderOutputs(s) {
    var outs = s.outputs || [];
    var done = s.status === 'done';
    var live = isLiveState(s);
    var key = (!s.taskId ? 'idle' : s.taskId) + '|' + (s.intro || '') + '|' + outs.join('~') + '|' + (done ? '1' : '0') + '|' + (s.phases || []).length + '|' + (live ? 'live' : 'demo');
    if (key === sig.outputs) return;
    sig.outputs = key;

    el.outputCard.classList.toggle('is-done', done);
    if (el.deliverableTitle) setText(el.deliverableTitle, live ? '本次改动的文件' : '完成后你会得到');

    if (!s.taskId || !outs.length) {
      setText(el.outputCount, '0 项');
      if (live) {
        setText(el.docTitle, s.taskId ? '本次暂无文件改动' : '等待 Agent 开始工作');
        setText(el.docDesc, s.taskId ? '读取、搜索和命令执行类步骤不会修改文件；一旦写入或编辑文件，会实时列在这里。' : 'Agent 开始调用工具后，相关文件与步骤会实时同步。');
        el.docTags.innerHTML = '<span>' + (s.taskId ? '实时记录' : '监听中') + '</span>';
        setText(el.docBadge, done ? '已完成' : '监听中');
        el.outputList.innerHTML = '<li><span class="ol-check">' + Icons.icon('circle') + '</span><span>' + (s.taskId ? '本次会话没有文件写入记录' : '等待新的会话活动…') + '</span></li>';
        return;
      }
      setText(el.docTitle, '任务成果会出现在这里');
      setText(el.docDesc, '派一个新任务后，MOMO 会把交付物整理成清晰、可分享的样子。');
      el.docTags.innerHTML = '<span>等待任务</span>';
      setText(el.docBadge, '待生成');
      el.outputList.innerHTML = '<li><span class="ol-check">' + Icons.icon('circle') + '</span><span>还没有交付物，先派个任务吧～</span></li>';
      return;
    }

    setText(el.outputCount, outs.length + ' 项');
    var first = splitOutput(outs[0]);
    setText(el.docTitle, first.name);
    setText(el.docDesc, live
      ? '以下文件在本次会话中被写入或编辑，列表随工作进展实时更新。'
      : (s.intro || 'MOMO 会把过程与结论整理成清晰、可分享的交付物。'));
    setText(el.docBadge, done ? (first.tag || '已生成') : (live ? '实时记录' : '生成中'));

    var tags = [];
    tags.push(first.tag || (live ? '文件' : '文档'));
    tags.push((s.phases || []).length + ' 个步骤');
    tags.push(done ? '已完成' : '进行中');
    el.docTags.innerHTML = tags.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('');

    el.outputList.innerHTML = outs.map(function (o) {
      return '<li><span class="ol-check">' + Icons.icon(done ? 'check' : 'circle') + '</span><span>' + esc(o) + '</span></li>';
    }).join('');
  }

  function renderLogs(s) {
    var logs = s.logs || [];
    var last = logs[logs.length - 1] || { t: 0, text: '', kind: '' };
    var key = (!s.taskId ? 'idle' : s.taskId) + '|' + logs.length + '|' + last.t + '|' + last.text;
    if (key === sig.logs) return;
    sig.logs = key;

    if (!logs.length) {
      el.logList.innerHTML = '<div class="log-row"><time>--:--:--</time><i class="log-dot"></i><span>' + (isElectron ? '等待 Agent 的新活动，开始后每一步都会实时记录在这里。' : '等待任务开始，记录会实时出现在这里。') + '</span></div>';
      return;
    }
    var recent = logs.slice(-14);
    el.logList.innerHTML = recent.map(function (log) {
      return '<div class="log-row kind-' + esc(log.kind || 'info') + '">' +
        '<time>' + formatClock(log.t) + '</time><i class="log-dot"></i><span>' + esc(log.text) + '</span></div>';
    }).join('');
    el.logList.scrollTop = el.logList.scrollHeight;
  }

  function renderSide(s) {
    var status = s.status;
    var live = isLiveState(s);
    var known = progressIsKnown(s);
    var line;
    if (live) {
      if (status === 'working') line = s.phaseDetail ? (s.phaseLabel + ' · ' + s.phaseDetail) : (s.phaseLabel || '正在工作');
      else if (status === 'awaiting_approval' || status === 'awaiting_input') line = (status === 'awaiting_input' ? '在等你输入：' : '在等你确认：') + ((s.approval && s.approval.title) || s.phaseDetail || s.phaseLabel);
      else if (status === 'error') line = '出错了：' + (s.phaseDetail || (s.lastError && s.lastError.message) || '请查看记录');
      else if (status === 'done') line = '任务完成啦！快来看成果～';
      else if (status === 'paused') line = '先歇一下，我帮你守着进度～';
      else line = (s.agentLabel || 'Agent') + ' 空闲中，随时准备出发～';
    } else if (status === 'working') {
      var idx = Math.min((s.phases || []).length - 1, Math.max(0, s.phaseIndex || 0));
      line = SIDE_LINES.working[idx] || SIDE_LINES.working[0];
    } else {
      line = SIDE_LINES[status] || SIDE_LINES.idle;
    }
    setText(el.sideLine, line);

    var statusText;
    if (status === 'working') statusText = live ? ('实时同步中 · ' + (s.agentLabel || s.agentId || 'Agent') + ' 正在工作') : '陪伴中 · 正在推进任务';
    else if (status === 'awaiting_approval' || status === 'awaiting_input') statusText = live ? ('实时同步中 · 等待' + (s.agentLabel || s.agentId || 'Agent')) : '陪伴中 · 等待确认';
    else if (status === 'error') statusText = live ? '实时同步中 · 任务出错' : '出错';
    else if (status === 'paused') statusText = '陪伴中 · 等你回来';
    else if (status === 'done') statusText = '陪伴中 · 任务完成啦';
    else statusText = isElectron ? '实时监听中 · Agent 空闲' : '待机中 · 等你派任务';
    setText(el.sidePetStatus, statusText);

    var pct = Math.max(0, Math.min(100, s.progress || 0));
    if (known) setText(el.sidePct, pct + '%');
    else setText(el.sidePct, (s.stepsCompleted || 0) + ' 步');
    var bar = el.sideBar;
    if (bar) {
      bar.style.width = known ? (pct + '%') : '38%';
      bar.classList.toggle('is-indeterminate', !known);
    }
    var spBar = el.sideBar && el.sideBar.parentNode;
    if (spBar && spBar.classList) spBar.classList.toggle('is-indeterminate', !known);
  }

  function renderSync(s) {
    var status = s.status;
    var live = isLiveState(s);
    var known = progressIsKnown(s);
    var bubble, action, pill;
    if (status === 'working') {
      if (live) {
        bubble = s.phaseDetail ? ('正在' + s.phaseLabel + '：' + s.phaseDetail) : ('正在' + (s.phaseLabel || '工作中'));
        action = s.currentTool ? (s.currentTool.label + ' · ' + s.currentTool.detail) : ((s.phaseLabel || '工作中') + (s.phaseDetail ? ' · ' + s.phaseDetail : ''));
        pill = known ? ((s.progress || 0) + '% · 已同步') : (s.stepsCompleted ? ('第 ' + s.stepsCompleted + ' 步 · 已同步') : '实时同步中');
      } else {
        bubble = '我在认真推进任务呢～';
        action = '专注推进 · ' + (s.phaseLabel || '进行中');
        pill = (s.progress || 0) + '% · 已同步';
      }
    } else if (status === 'awaiting_approval' || status === 'awaiting_input') {
      bubble = '在等你' + (status === 'awaiting_input' ? '输入：' : '确认：') + ((s.approval && s.approval.title) || s.phaseLabel || '');
      action = (s.agentLabel || s.agentId || 'Agent') + ' · ' + (s.phaseLabel || '等待处理');
      pill = (status === 'awaiting_input' ? '等待输入' : '等待确认') + ' · 已同步';
    } else if (status === 'error') {
      bubble = '出错了：' + (s.phaseDetail || (s.lastError && s.lastError.message) || '请查看过程记录');
      action = (s.agentLabel || s.agentId || 'Agent') + ' · 执行出错';
      pill = '出错 · 已同步';
    } else if (status === 'paused') {
      bubble = '先歇一下，我帮你守着进度～';
      action = '原地待命 · 等你回来';
      pill = (s.progress || 0) + '% · 已同步';
    } else if (status === 'done') {
      bubble = '完成啦！快看成果～';
      action = live ? ('全部完成 · 共 ' + (s.stepsCompleted || 0) + ' 步') : '开心转圈圈 · 撒花庆祝';
      pill = '100% · 已同步';
    } else {
      bubble = isElectron ? 'Agent 空闲中，有动静我会立刻汇报～' : '待机中，随时可以接新任务～';
      action = '安静待机中';
      pill = '等待同步';
    }
    setText(el.syncBubble, bubble);
    setText(el.syncAction, action);
    setText(el.syncPill, pill);
  }

  /* ------------------------------ 系统健康状态 ------------------------------ */

  function healthLevel(pct, warnAt, badAt) {
    if (pct >= badAt) return 'bad';
    if (pct >= warnAt) return 'warn';
    return 'good';
  }
  function formatUptime(sec) {
    sec = Math.max(0, Number(sec) || 0);
    var d = Math.floor(sec / 86400);
    var h = Math.floor((sec % 86400) / 3600);
    var m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + ' 天 ' + h + ' 时';
    if (h > 0) return h + ' 时 ' + m + ' 分';
    return m + ' 分';
  }
  var lastSystemState = null;
  var lastSystemRenderTs = 0;
  function setHealthMetric(metricEl, barEl, pct, level) {
    if (metricEl && metricEl.getAttribute('data-level') !== level) metricEl.setAttribute('data-level', level);
    if (barEl) {
      var w = Math.max(0, Math.min(100, Number(pct) || 0)) + '%';
      if (barEl.style.width !== w) barEl.style.width = w;
    }
  }
  function renderSystemHealth(s) {
    if (!el.metricCpu) return;
    lastSystemState = s || null;
    if (isSettingsOpen()) return;
    if (s) {
      // 健康面板每秒刷新会造成整卡片重绘；限制为约 2 秒一次，足够观察且更省 CPU
      var ts = Number(s.ts) || Date.now();
      if (lastSystemRenderTs && ts - lastSystemRenderTs < 1800) return;
      lastSystemRenderTs = ts;
    }
    if (!s) {
      // 浏览器演示模式：不采集系统数据
      el.healthPill.className = 'health-pill is-checking';
      setText(el.healthText, isElectron ? '读取中' : '仅桌面版');
      setHealthMetric(el.metricCpu, el.cpuBar, 0, 'muted');
      setText(el.cpuPct, '--%');
      setText(el.cpuMeta, isElectron ? '等待采样…' : '浏览器演示模式不采集系统数据');
      setHealthMetric(el.metricMem, el.memBar, 0, 'muted');
      setText(el.memPct, '--%');
      setText(el.memMeta, isElectron ? '等待采样…' : '请使用 Electron 桌面版查看');
      setHealthMetric(el.metricTemp, el.tempBar, 0, 'muted');
      setText(el.tempVal, '不可用');
      setText(el.tempMeta, '仅 Electron 桌面版支持');
      setHealthMetric(el.metricDisk, el.diskBar, 0, 'muted');
      setText(el.diskPct, '--%');
      setText(el.diskMeta, '仅 Electron 桌面版支持');
      if (el.coreBars) el.coreBars.innerHTML = '';
      if (el.healthIssues) el.healthIssues.hidden = true;
      setText(el.healthUptime, '已运行 --');
      setText(el.healthUpdated, '等待更新');
      return;
    }

    var h = s.health || { status: 'good', label: '良好', score: 100, issues: [] };
    var healthPillCls = 'health-pill ' + (h.status === 'good' ? '' : h.status === 'warn' ? 'is-warn' : h.status === 'bad' ? 'is-bad' : 'is-checking');
    if (el.healthPill.className !== healthPillCls) el.healthPill.className = healthPillCls;
    setText(el.healthText, (h.label || '良好') + (typeof h.score === 'number' ? ' · ' + h.score + ' 分' : ''));

    // CPU
    var cpu = s.cpu || { pct: 0, perCore: [], cores: 0, model: '', speedMHz: 0 };
    var cpuPct = Number(cpu.pct) || 0;
    var cpuLevel = healthLevel(cpuPct, 70, 85);
    setHealthMetric(el.metricCpu, el.cpuBar, cpuPct, cpuLevel);
    setText(el.cpuPct, cpuPct.toFixed(0) + '%');
    var speed = cpu.speedMHz ? (cpu.speedMHz / 1000).toFixed(1) + ' GHz' : '';
    setText(el.cpuMeta, (cpu.cores || 0) + ' 线程' + (speed ? ' · ' + speed : '') + (cpuLevel !== 'good' ? ' · 偏高' : ''));
    if (el.metricCpu) el.metricCpu.title = cpu.model || '';

    // 各核心柱
    if (el.coreBars && Array.isArray(cpu.perCore)) {
      if (el.coreBars.children.length !== cpu.perCore.length) {
        var html = '';
        for (var i = 0; i < cpu.perCore.length; i++) html += '<span class="core-col"><i></i></span>';
        el.coreBars.innerHTML = html;
      }
      for (var j = 0; j < cpu.perCore.length; j++) {
        var col = el.coreBars.children[j];
        var corePct = Math.max(0, Math.min(100, Number(cpu.perCore[j]) || 0));
        var colCls = 'core-col' + (corePct >= 85 ? ' is-bad' : corePct >= 70 ? ' is-warn' : '');
        if (col.className !== colCls) col.className = colCls;
        var colH = Math.max(4, Math.round(corePct)) + '%';
        if (col.firstChild.style.height !== colH) col.firstChild.style.height = colH;
        var colTitle = '核心 ' + (j + 1) + '：' + corePct.toFixed(0) + '%';
        if (col.title !== colTitle) col.title = colTitle;
      }
    }

    // 内存
    var mem = s.memory || { pct: 0, usedGB: 0, totalGB: 0, freeGB: 0 };
    var memPct = Number(mem.pct) || 0;
    var memLevel = healthLevel(memPct, 80, 92);
    setHealthMetric(el.metricMem, el.memBar, memPct, memLevel);
    setText(el.memPct, memPct.toFixed(0) + '%');
    setText(el.memMeta, '已用 ' + Number(mem.usedGB || 0).toFixed(1) + ' / ' + Number(mem.totalGB || 0).toFixed(1) + ' GB · 可用 ' + Number(mem.freeGB || 0).toFixed(1) + ' GB');

    // 温度
    var temp = s.temperature || { status: 'unavailable', available: false };
    if (temp.available && typeof temp.celsius === 'number') {
      var tempLevel = healthLevel(temp.celsius, 78, 88);
      setHealthMetric(el.metricTemp, el.tempBar, temp.celsius, tempLevel);
      setText(el.tempVal, temp.celsius.toFixed(1) + '°C');
      var tempLabel = temp.label ? String(temp.label) : '温度传感器';
      if (tempLabel.length > 16) tempLabel = tempLabel.slice(0, 15) + '…';
      setText(el.tempMeta, tempLabel + (temp.source ? ' · ' + temp.source : '') + (tempLevel !== 'good' ? ' · 偏高' : ''));
    } else if (temp.status === 'checking') {
      setHealthMetric(el.metricTemp, el.tempBar, 0, 'muted');
      setText(el.tempVal, '检测中…');
      setText(el.tempMeta, '正在检测温度传感器');
    } else {
      setHealthMetric(el.metricTemp, el.tempBar, 0, 'muted');
      setText(el.tempVal, '不可用');
      setText(el.tempMeta, temp.message || '当前设备未提供温度传感器');
    }

    // 磁盘
    var disk = s.disk || { available: false };
    if (disk.available) {
      var diskPct = Number(disk.pct) || 0;
      var diskLevel = healthLevel(diskPct, 85, 92);
      setHealthMetric(el.metricDisk, el.diskBar, diskPct, diskLevel);
      setText(el.diskPct, diskPct.toFixed(0) + '%');
      setText(el.diskMeta, (disk.mount || 'C:') + ' 可用 ' + Number(disk.freeGB || 0).toFixed(1) + ' / ' + Number(disk.totalGB || 0).toFixed(1) + ' GB');
    } else {
      setHealthMetric(el.metricDisk, el.diskBar, 0, 'muted');
      setText(el.diskPct, '--%');
      setText(el.diskMeta, disk.message || '磁盘信息不可用');
    }

    // 健康问题
    if (el.healthIssues) {
      var issues = Array.isArray(h.issues) ? h.issues : [];
      if (issues.length) {
        el.healthIssues.hidden = false;
        var issuesCls = 'health-issues' + (h.status === 'bad' ? ' is-bad' : '');
        if (el.healthIssues.className !== issuesCls) el.healthIssues.className = issuesCls;
        var issuesText = '注意：' + issues.join(' · ');
        if (el.healthIssues.textContent !== issuesText) el.healthIssues.textContent = issuesText;
      } else {
        el.healthIssues.hidden = true;
      }
    }

    // 底部：运行时间 / MOMO 自身占用 / 更新时间
    var up = '已运行 ' + formatUptime(s.uptimeSec);
    if (s.pet && s.pet.privateMb) up += ' · MOMO ' + s.pet.privateMb + 'MB';
    setText(el.healthUptime, up);
    setText(el.healthUpdated, '更新于 ' + formatClock(s.ts || Date.now()));
    if (el.metricMem) el.metricMem.title = s.hostname ? (s.hostname + ' · ' + (s.osName || '')) : '';
  }

  /* ------------------------------ 侧栏：演示任务队列 / 实时会话信息 ------------------------------ */

  function taskListSignature(s) {
    if (isLiveState(s)) {
      var sessSig = (currentSessions || []).map(function (x) {
        return [x.sessionKey, x.status, x.phaseLabel, x.progress, x.progressKnown, x.stepsCompleted, x.approval && x.approval.id, x.approvalHint && x.approvalHint.id, x.stalled ? 1 : 0, x.errorCount || 0].join(':');
      }).join('|');
      return ['live', s.sessionKey || s.sessionId || '', s.status, s.title, s.model || '', s.contextTokens || 0, s.stepsCompleted || 0,
        s.phaseLabel || '', (s.cost && s.cost.estimated), (s.subagents || []).length, (s.tokenHistory || []).length,
        (s.errorCount || 0), s.cwd || '', s.stalled ? 1 : 0, s.approvalHint && s.approvalHint.id, sessSig].join('|');
    }
    if (!s.taskId) return 'idle';
    return [s.taskId, s.source || 'demo', s.title || '', s.category || ''].join('|');
  }

  function metaRowsFor(s) {
    var rows = [];
    var agentLabel = s.agentLabel || (s.source === 'claude' ? 'Claude' : (s.source === 'external' ? '外部任务' : 'Agent'));
    rows.push({
      icon: s.agentId === 'codex' ? 'code' : 'layers', tone: 't-feedback', title: 'Agent',
      sub: agentLabel + (s.projectName ? ' · ' + s.projectName : ''), right: s.agentId || 'live'
    });
    if (s.model || s.source === 'claude' || s.source === 'agent') {
      rows.push({ icon: 'inbox', tone: 't-review', title: '模型', sub: s.model || '未提供', right: '实时' });
    }
    var tokens = s.tokens || { contextTokens: s.contextTokens || 0, inputTotal: 0, cacheReadTotal: 0, cacheWriteTotal: 0, outputTotal: 0 };
    var hist = Array.isArray(s.tokenHistory) ? s.tokenHistory : [];
    var spark = '';
    if (hist.length > 1) {
      var maxV = Math.max.apply(null, hist) || 1;
      spark = '<span class="token-spark">' + hist.slice(-16).map(function (v) {
        var h = Math.max(2, Math.round((Number(v) || 0) / maxV * 16));
        return '<i style="height:' + h + 'px" title="上下文 ' + v + ' tokens"></i>';
      }).join('') + '</span>';
    }
    rows.push({
      icon: 'inbox', tone: 't-review', title: '上下文 Tokens',
      subHTML: '当前 ' + formatTokens(tokens.contextTokens || s.contextTokens || 0) +
        ' · 输入 ' + formatTokens(tokens.inputTotal) + ' / 缓存读 ' + formatTokens(tokens.cacheReadTotal) + ' / 输出 ' + formatTokens(tokens.outputTotal) + spark,
      htmlSub: true, right: formatTokens(tokens.contextTokens || s.contextTokens || 0)
    });
    var cost = s.cost;
    var costText = '未配置';
    var costSub = '未配置模型单价';
    if (cost && cost.estimated != null) {
      costText = (cost.currency === 'USD' ? '$' : '¥') + Number(cost.estimated).toFixed(2);
      costSub = '按本地单价估算（' + (cost.currency || 'CNY') + '）· 价格表可在 model-pricing.json 配置';
    } else if (cost && cost.reason) {
      costSub = cost.reason + '（可在 userData/model-pricing.json 配置）';
    }
    rows.push({ icon: 'sparkles', tone: 't-custom', title: '估算费用', sub: costSub, right: costText, titleAttr: cost ? JSON.stringify(cost) : '' });
    if (Array.isArray(s.subagents) && s.subagents.length) {
      var runCount = s.subagents.filter(function (x) { return x.status === 'running'; }).length;
      rows.push({
        icon: 'layers', tone: 't-review', title: '子代理',
        sub: s.subagents.slice(-3).map(function (x) {
          return x.name + '(' + (x.status === 'running' ? '运行中' : x.status === 'error' ? '失败' : '完成') + ')';
        }).join(' · '),
        right: runCount + ' 运行'
      });
    }
    if (s.errorCount) {
      rows.push({
        icon: 'x', tone: 't-pricing', title: '工具失败',
        sub: (s.lastError && (s.lastError.label + ' · ' + s.lastError.message)) || '出现过失败',
        right: s.errorCount + ' 次'
      });
    }
    rows.push({ icon: 'checkCircle', tone: 't-pricing', title: '已完成步骤', sub: '工具调用完成次数', right: String(s.stepsCompleted || 0) });
    if (s.cwd) rows.push({ icon: 'pen', tone: 't-custom', title: '工作目录', sub: s.cwd, right: '' });
    return rows;
  }

  function renderInfoRow(item) {
    var subHtml = item.htmlSub ? (item.subHTML || '') : esc(item.sub || '');
    return '<div class="task-item is-info" title="' + esc(item.titleAttr || '') + '">' +
      '<span class="ti-icon ' + item.tone + '">' + Icons.icon(item.icon) + '</span>' +
      '<span class="ti-copy"><strong>' + esc(item.title) + '</strong><small>' + subHtml + '</small></span>' +
      '<span class="ti-pct">' + esc(item.right || '') + '</span></div>';
  }

  function renderTaskList(s) {
    var live = isLiveState(s);
    if (el.btnNewTask) el.btnNewTask.hidden = live || isElectron;
    var sideQuote = D.querySelector('.sidebar .side-quote');
    if (sideQuote) sideQuote.hidden = live || isElectron;
    if (live && el.sideHeadLabel) setText(el.sideHeadLabel, currentSessions.length > 1 ? '活跃会话' : '实时会话');
    if ((live || isElectron) && el.sideQuoteText) {
      setText(el.sideQuoteText, 'MOMO 只读监听各 Agent 的会话记录，把正在做的步骤、改过的文件、等待确认与运行状态实时汇报到桌面。');
    }
    var key = taskListSignature(s);
    if (key !== sig.taskList) {
      sig.taskList = key;

      if (live) {
        var sessions = (currentSessions && currentSessions.length) ? currentSessions.slice() : [s];
        if (s.sessionKey && !sessions.some(function (x) { return x.sessionKey === s.sessionKey; })) sessions.unshift(s);
        var order = function (x) {
          if (x.status === 'awaiting_approval') return 0;
          if (x.status === 'awaiting_input') return 1;
          if (x.status === 'working') return 2;
          if (x.status === 'error') return 3;
          if (x.status === 'paused') return 4;
          return 5;
        };
        sessions.sort(function (a, b) {
          var d = order(a) - order(b);
          if (d !== 0) return d;
          return (b.updatedAt || 0) - (a.updatedAt || 0);
        });
        setText(el.taskCount, sessions.length + ' 个会话');
        var html = sessions.map(function (sess) {
          var active = (sess.sessionKey && sess.sessionKey === s.sessionKey) || (!s.sessionKey && sess.sessionId === s.sessionId);
          var awaiting = (sess.status === 'awaiting_approval' || sess.status === 'awaiting_input') && !(sess.approval && sess.approval.confidence === 'low');
          var agent = sess.agentLabel || sess.agentId || (sess.source === 'claude' ? 'Claude' : 'Agent');
          var tone = sess.agentId === 'claude' ? 't-custom' : (sess.agentId === 'codex' ? 't-feedback' : (sess.agentId === 'workbuddy' ? 't-review' : 't-pricing'));
          var icon = sess.agentId === 'claude' ? 'sparkles' : (sess.agentId === 'codex' ? 'code' : (sess.agentId === 'workbuddy' ? 'layers' : 'chat'));
          var known = progressIsKnown(sess);
          var pctText = awaiting ? (sess.status === 'awaiting_input' ? '等输入' : '等确认') : (known ? ((sess.progress || 0) + '%') : ((sess.stepsCompleted || 0) + ' 步'));
          var hintTag = sess.stalled ? ' · 长时间无输出' : (sess.approvalHint && sess.status === 'working' ? ' · 静默较久' : '');
          var sub = agent + ' · ' + (STATUS_TEXT[sess.status] || sess.status || '') + (sess.phaseLabel ? ' · ' + sess.phaseLabel : '') + hintTag;
          return '<button class="task-item is-info' + (active ? ' is-active' : '') + (awaiting ? ' is-awaiting' : '') + '" type="button" data-session-key="' + esc(sess.sessionKey || '') + '" aria-current="' + (active ? 'true' : 'false') + '">' +
            '<span class="ti-icon ' + tone + '">' + Icons.icon(icon) + '</span>' +
            '<span class="ti-copy"><strong>' + esc(sess.shortTitle || sess.title || (agent + ' 会话')) + '</strong><small>' + esc(sub) + '</small>' +
            (active ? '<span class="ti-bar"><i style="width:0%"></i></span>' : '') + '</span>' +
            '<span class="ti-pct">' + esc(pctText) + '</span></button>';
        }).join('');
        var rows = metaRowsFor(s);
        html += rows.map(renderInfoRow).join('');
        el.taskList.innerHTML = html;
        updateActiveTaskItem(s);
        return;
      }

      var items = [];
      var isPreset = PRESETS.some(function (t) { return t.id === s.taskId; });

      if (s.taskId && !isPreset) {
        items.push({
          id: s.taskId, shortTitle: s.shortTitle || s.title, category: s.category || '当前任务',
          icon: s.source === 'external' ? 'external' : 'sparkles', tone: 't-custom',
          steps: (s.phases || []).length || 1, phaseLabel: s.phaseLabel || '', active: true
        });
      }
      PRESETS.forEach(function (t) {
        items.push({
          id: t.id, shortTitle: t.shortTitle, category: t.category,
          icon: t.id === 'review' ? 'pen' : t.id === 'pricing' ? 'layers' : 'inbox',
          tone: 't-' + t.id, steps: t.phases.length, phaseLabel: '', active: t.id === s.taskId
        });
      });
      setText(el.taskCount, PRESETS.length + ' 个任务');
      el.taskList.innerHTML = items.map(function (item) {
        var sub = item.active ? item.category + ' · ' + (item.phaseLabel || '准备中') : item.category + ' · ' + item.steps + ' 个步骤';
        return '<button class="task-item' + (item.active ? ' is-active' : '') + '" type="button" data-task="' + esc(item.id) + '" aria-current="' + (item.active ? 'true' : 'false') + '">' +
          '<span class="ti-icon ' + item.tone + '">' + Icons.icon(item.icon) + '</span>' +
          '<span class="ti-copy"><strong>' + esc(item.shortTitle) + '</strong><small>' + esc(sub) + '</small>' +
          '<span class="ti-bar"><i style="width:0%"></i></span></span>' +
          '<span class="ti-pct">' + (item.active ? '0%' : '待开始') + '</span></button>';
      }).join('');
    }
    updateActiveTaskItem(s);
  }

  function updateActiveTaskItem(s) {
    if (isLiveState(s)) {
      var liveItem = el.taskList.querySelector('.task-item.is-active');
      if (!liveItem) return;
      var known = progressIsKnown(s);
      var pct = Math.max(0, Math.min(100, s.progress || 0));
      var awaiting = s.status === 'awaiting_approval' || s.status === 'awaiting_input';
      var bar = liveItem.querySelector('.ti-bar i');
      if (bar) {
        bar.style.width = known ? pct + '%' : '38%';
        bar.style.opacity = known ? '1' : '0.75';
      }
      var pctNode = liveItem.querySelector('.ti-pct');
      if (pctNode) pctNode.textContent = awaiting ? (s.status === 'awaiting_input' ? '等输入' : '等确认') : (known ? (pct + '%') : ((s.stepsCompleted || 0) + ' 步'));
      var small = liveItem.querySelector('.ti-copy small');
      if (small) {
        var st = STATUS_TEXT[s.status] || '进行中';
        var ag = s.agentLabel || s.agentId || 'Agent';
        var liveHint = s.stalled ? ' · 长时间无输出' : (s.approvalHint && s.status === 'working' ? ' · 静默较久' : '');
        small.textContent = ag + ' · ' + st + (s.phaseLabel ? ' · ' + s.phaseLabel : '') + liveHint;
      }
      return;
    }
    var active = el.taskList.querySelector('.task-item.is-active');
    if (!active) return;
    var done = s.status === 'done';
    active.classList.toggle('is-done', done);
    var bar2 = active.querySelector('.ti-bar i');
    if (bar2) bar2.style.width = Math.max(0, Math.min(100, s.progress || 0)) + '%';
    var pctNode2 = active.querySelector('.ti-pct');
    if (pctNode2) pctNode2.textContent = (s.progress || 0) + '%';
    var small2 = active.querySelector('.ti-copy small');
    if (small2) {
      var phase = done ? '全部完成' : (s.status === 'paused' ? '已暂停' : (s.phaseLabel || '准备中'));
      small2.textContent = (s.category || '当前任务') + ' · ' + phase;
    }
  }

  /* ------------------------------ 指令 ------------------------------ */

  function handleLocalCommand(cmd) {
    if (!localEngine) return;
    switch (cmd.type) {
      case 'pause': localEngine.pause(); break;
      case 'resume': localEngine.resume(); break;
      case 'toggle': localEngine.toggle(); break;
      case 'restart':
        if (!localEngine.restart()) localEngine.startTask('feedback');
        break;
      case 'start-task': localEngine.startTask(cmd.taskId || 'feedback'); break;
      case 'start-custom': localEngine.startCustom({ title: cmd.title, category: cmd.category }); break;
      case 'idle': localEngine.resetIdle(); break;
      default: break;
    }
  }
  function dispatchCommand(cmd) {
    if (localEngine) handleLocalCommand(cmd);
    else bridge.sendCommand(cmd);
  }

  /* ------------------------------ 新建任务弹窗 ------------------------------ */

  function openComposer() {
    el.composerLayer.hidden = false;
    el.customTitle.value = '';
    el.customTitle.classList.remove('is-error');
    el.customTitle.placeholder = '例如：整理本周客户访谈纪要';
    setTimeout(function () {
      if (!el.composerLayer.hidden) el.customTitle.focus({ preventScroll: true });
    }, 70);
  }
  function closeComposer() {
    el.composerLayer.hidden = true;
  }
  function submitComposer() {
    var title = el.customTitle.value.trim();
    if (!title) {
      el.customTitle.classList.remove('is-error');
      void el.customTitle.offsetWidth;
      el.customTitle.classList.add('is-error');
      el.customTitle.placeholder = '先给任务起个名字吧～';
      el.customTitle.focus();
      return;
    }
    closeComposer();
    dispatchCommand({ type: 'start-custom', title: title });
    toast('新任务已交给 MOMO，去桌面上看它推进吧～');
  }

  /* ------------------------------ 初始化与事件 ------------------------------ */

  function updateGreeting() {
    var h = new Date().getHours();
    var greet;
    if (h < 5) greet = '凌晨好';
    else if (h < 9) greet = '早上好';
    else if (h < 12) greet = '上午好';
    else if (h < 13) greet = '中午好';
    else if (h < 18) greet = '下午好';
    else greet = '晚上好';
    el.greetTitle.innerHTML = greet + '，<br><span>今天也一起加油</span>';
  }

  function startLocalEngine(fromProgress) {
    if (localEngine) return;
    localEngine = new TaskNS.TaskEngine();
    localEngine.onChange = function (state) {
      clearTimeout(fallbackTimer);
      applyState(state);
      try { bridge.publish(state); } catch (e) { /* ignore */ }
    };
    localEngine.startTask('feedback', fromProgress > 0 ? { fromProgress: fromProgress } : {});
    var last = performance.now();
    setInterval(function () {
      var now = performance.now();
      var dt = now - last;
      last = now;
      localEngine.tick(dt);
    }, 150);
  }

  /* ------------------------------ 角色与皮肤弹窗 ------------------------------ */

  function applyCharacterVisual(payload) {
    if (!payload || typeof payload !== 'object') return;
    characterPayload = payload;
    var th = payload.theme || {};
    var rootStyle = document.documentElement.style;
    var vmap = { pink: '--pink', pinkDeep: '--pink-deep', sky: '--sky', skyDeep: '--sky-deep', lilac: '--lilac', navy: '--navy', navy2: '--navy-2', navy3: '--navy-3' };
    Object.keys(vmap).forEach(function (k) { if (th[k]) rootStyle.setProperty(vmap[k], th[k]); });
    var src = payload.spriteDataUrl;
    if (!src) return;
    var syncPet = document.querySelector('.sync-pet');
    if (syncPet) syncPet.src = src;
    document.querySelectorAll('.sp-ava img, .doc-cover-top img').forEach(function (img) { img.src = payload.avatarDataUrl || src; });
  }

  function renderCharacterGrid() {
    if (!el.charGrid) return;
    if (!characterList.length) {
      el.charGrid.innerHTML = '<div class="char-empty">' + (isElectron ? '正在读取角色列表…' : '浏览器演示模式不支持角色管理，请使用 Electron 桌面版') + '</div>';
      return;
    }
    el.charGrid.innerHTML = characterList.map(function (c) {
      var skins = (c.skins || []).map(function (sk) {
        var on = c.active && c.skinId === sk.id;
        return '<button class="char-skin-chip' + (on ? ' is-on' : '') + '" type="button" data-char-id="' + esc(c.id) + '" data-skin-id="' + esc(sk.id) + '" title="切换到皮肤：' + esc(sk.name) + '">' + esc(sk.name) + '</button>';
      }).join('');
      return '<div class="char-card' + (c.active ? ' is-active' : '') + '">' +
        '<div class="char-thumb">' + (c.thumbDataUrl ? '<img src="' + c.thumbDataUrl + '" alt="">' : '') + '</div>' +
        '<div class="char-info">' +
          '<strong>' + esc(c.name) + (c.active ? ' <span class="char-badge">使用中</span>' : '') + ' <span class="char-badge' + (c.builtin ? ' is-builtin' : '') + '">' + (c.builtin ? '内置' : '自定义') + '</span></strong>' +
          '<small>' + esc(c.description || (c.builtin ? '内置角色包' : '用户自定义角色')) + ' · v' + esc(c.version) + '</small>' +
          '<div class="char-skins">' + skins + '</div>' +
          '<div class="char-actions">' +
            '<button class="char-btn" type="button" data-apply-char="' + esc(c.id) + '">使用此角色</button>' +
            (!c.builtin ? '<button class="char-btn danger" type="button" data-delete-char="' + esc(c.id) + '">删除</button>' : '') +
          '</div>' +
        '</div></div>';
    }).join('');
  }

  function refreshCharacters() {
    if (!bridge.listCharacters) { renderCharacterGrid(); return; }
    Promise.resolve(bridge.listCharacters()).then(function (list) {
      characterList = Array.isArray(list) ? list : [];
      renderCharacterGrid();
    }).catch(function () { characterList = []; renderCharacterGrid(); });
  }

  function openCharacterModal() {
    if (!el.charModal) return;
    el.charModal.hidden = false;
    refreshCharacters();
  }
  function closeCharacterModal() {
    if (el.charModal) el.charModal.hidden = true;
  }

  function applyCharChoice(characterId, skinId) {
    Promise.resolve(bridge.applyCharacter(characterId, skinId)).then(function (res) {
      if (res && res.ok) {
        if (res.payload) applyCharacterVisual(res.payload);
        refreshCharacters();
        toast('已切换角色/皮肤：' + ((res.payload && res.payload.displayName) || characterId));
      } else {
        toast('切换失败：' + ((res && res.error) || '未知错误'));
      }
    }).catch(function () { toast('切换失败'); });
  }

  /* ------------------------------ v2.2 新功能 UI ------------------------------ */

  function formatFocusClock(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    return pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60);
  }
  function relTime(ts) {
    if (!ts) return '--';
    var d = Date.now() - ts;
    if (d < 0) {
      var left = Math.abs(d);
      return left < 60000 ? Math.ceil(left / 1000) + ' 秒后' : Math.round(left / 60000) + ' 分钟后';
    }
    if (d < 60000) return Math.max(1, Math.round(d / 1000)) + ' 秒前';
    if (d < 3600000) return Math.round(d / 60000) + ' 分钟前';
    return formatClock(ts).slice(0, 5);
  }

  /* ---------- 审批中心 ---------- */

  function approvalItems() {
    var hookPending = (approvalState && approvalState.pending) || [];
    var hookKeys = {};
    var items = [];
    hookPending.forEach(function (r) {
      hookKeys[r.sessionKey] = true;
      items.push({
        id: r.id, agentLabel: r.agentLabel || 'Agent', title: r.title, summary: r.summary,
        detail: r.detail, inputText: r.inputText, riskLevel: r.riskLevel, riskReasons: r.riskReasons || [],
        cwd: r.cwd, expiresAt: r.expiresAt, createdAt: r.createdAt, canDecide: true, source: 'hook',
        sessionKey: r.sessionKey, tool: r.tool
      });
    });
    var fromState = (currentState && Array.isArray(currentState.pendingApprovals)) ? currentState.pendingApprovals : [];
    fromState.forEach(function (pa) {
      var ap = pa.approval || {};
      if (ap.confidence === 'low' || pa.confidence === 'low') return; // 启发式弱提示不进入审批中心
      var id = ap.id || pa.approvalId || '';
      if (id && hookPending.some(function (r) { return r.id === id; })) return;
      if (pa.sessionKey && hookKeys[pa.sessionKey]) return;
      if (pa.canDecide || ap.canDecide) return;
      items.push({
        id: id, agentLabel: pa.agentLabel || pa.agentId || 'Agent', title: ap.title || pa.title || pa.phaseLabel || '等待确认',
        summary: ap.detail || pa.phaseDetail || '', detail: '', inputText: '', riskLevel: '', riskReasons: [],
        cwd: '', expiresAt: 0, createdAt: 0, canDecide: false, source: ap.source || 'event', sessionKey: pa.sessionKey || ''
      });
    });
    return items;
  }

  function renderApprovalItem(item) {
    var high = item.riskLevel === 'high';
    var confirming = item.id && approvalConfirmUntil[item.id] > Date.now();
    var jumpOnly = high && appSettings && appSettings.approval && appSettings.approval.highRiskMode === 'jump';
    var who = item.agentLabel || 'Agent';
    var html = '<div class="approval-item' + (high ? ' is-high' : '') + '" data-approval-item="' + esc(item.id || '') + '">' +
      '<div class="appr-top">' +
        '<span class="appr-who">' + esc(who) + ' · ' + (item.canDecide ? '等待你确认' : '在原窗口中等待处理') + '</span>' +
        (high ? '<span class="appr-risk">高风险' + (item.riskReasons && item.riskReasons.length ? ' · ' + esc(item.riskReasons.join(' / ')) : '') + '</span>' : '') +
        (item.expiresAt ? '<span class="appr-time" data-expires="' + Number(item.expiresAt) + '">' + esc(relTime(item.expiresAt)) + ' 过期</span>' : '') +
      '</div>' +
      '<div class="appr-title">' + esc(item.title || '等待确认') + (item.tool ? ' <span class="appr-who">[' + esc(item.tool) + ']</span>' : '') + '</div>' +
      (item.summary ? '<div class="appr-summary">' + esc(item.summary) + '</div>' : '') +
      (item.inputText && item.inputText.length > 2 ? '<pre class="appr-code">' + esc(item.inputText) + '</pre>' : '') +
      (item.cwd ? '<div class="appr-summary">工作目录：' + esc(item.cwd) + '</div>' : '') +
      '<div class="appr-actions">' +
        (item.canDecide && !jumpOnly ? '<button class="appr-btn allow' + (high ? ' is-high' : '') + (confirming ? ' is-confirm' : '') + '" type="button" data-approval-action="allow" data-approval-id="' + esc(item.id) + '" data-risk="' + esc(item.riskLevel || '') + '">' + (high ? (confirming ? '再次点击确认允许' : '仍要允许') : '允许') + '</button>' : '') +
        (item.canDecide ? '<button class="appr-btn deny" type="button" data-approval-action="deny" data-approval-id="' + esc(item.id) + '">拒绝</button>' : '') +
        '<button class="appr-btn" type="button" data-approval-action="open" data-session-key="' + esc(item.sessionKey || '') + '">' + (item.canDecide ? '打开原窗口' : '打开原窗口处理') + '</button>' +
        (jumpOnly ? '<span class="set-note set-warn">高风险操作已设置为仅允许在原窗口确认</span>' : '') +
      '</div></div>';
    return html;
  }

  function renderApprovalCenter() {
    if (!el.approvalCenter) return;
    if (isSettingsOpen()) return;
    var items = approvalItems();
    var history = (approvalState && approvalState.history) || [];
    if (!items.length && !history.length) {
      el.approvalCenter.hidden = true;
      return;
    }
    el.approvalCenter.hidden = false;
    if (el.approvalCount) setText(el.approvalCount, items.length ? (items.length + ' 项待处理') : '暂无待处理');
    if (el.approvalList) {
      el.approvalList.innerHTML = items.length ? items.map(renderApprovalItem).join('') : '<p class="summary-empty">当前没有等待确认的操作，历史记录保留在下方。</p>';
    }
    if (el.approvalHistoryWrap) el.approvalHistoryWrap.hidden = !history.length;
    if (el.approvalHistory) {
      var label = { allow: '已允许', deny: '已拒绝', expired: '已超时' };
      el.approvalHistory.innerHTML = history.slice(0, 12).map(function (h) {
        var cls = h.decision === 'allow' ? 'allow' : (h.decision === 'deny' ? 'deny' : 'expire');
        return '<div class="appr-hist-row"><b class="' + cls + '">' + esc(label[h.decision] || h.decision || '') + '</b><span>' + esc(formatClock(h.decidedAt || h.ts || Date.now()).slice(0, 5)) + ' · ' + esc(h.title || '') + (h.summary ? ' · ' + esc(h.summary) : '') + (h.source === 'hook' ? ' · Hook' : '') + '</span></div>';
      }).join('');
    }
  }

  function refreshApprovalState() {
    if (!bridge.getApprovalState) return Promise.resolve(null);
    return Promise.resolve(bridge.getApprovalState()).then(function (st) {
      if (st && typeof st === 'object') {
        approvalState = st;
        renderApprovalCenter();
      }
      return st;
    }).catch(function () { return null; });
  }

  function decideApprovalTask(id, decision, confirmed) {
    if (!id || !bridge.decideApproval) return;
    Promise.resolve(bridge.decideApproval({ id: id, decision: decision, confirmed: !!confirmed })).then(function (res) {
      if (res && res.ok) {
        delete approvalConfirmUntil[id];
        toast(decision === 'allow' ? '已允许，Agent 将继续执行' : '已拒绝本次操作');
        refreshApprovalState();
      } else {
        var err = res && res.error;
        var msg = err === 'EXPIRED' ? '操作已超时，请回到原窗口处理' : (err === 'HIGH_RISK_JUMP_ONLY' ? '高风险操作请回原窗口确认' : (err === 'NOT_PENDING' ? '该请求已被处理' : '操作未生效，请重试'));
        toast(msg);
        refreshApprovalState();
      }
    }).catch(function () { toast('操作失败，请重试'); });
  }

  /* ---------- AI 任务总结 ---------- */

  function summaryPlainText(s) {
    if (!s) return '';
    var lines = [s.headline || '任务总结', '', s.summary || ''];
    function block(title, arr) {
      if (!arr || !arr.length) return;
      lines.push('', title + '：');
      arr.forEach(function (x) { lines.push('- ' + x); });
    }
    block('主要改动', s.changes);
    block('关键决定', s.decisions);
    block('风险与未验证项', s.risks);
    block('下一步建议', s.followUps);
    return lines.join('\n').trim();
  }

  function summaryBlock(title, arr) {
    if (!arr || !arr.length) return '';
    return '<div class="summary-block"><strong>' + esc(title) + '</strong><ul>' + arr.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
  }

  function renderSummary() {
    if (!el.summaryCard) return;
    if (!isElectron) { el.summaryCard.hidden = true; return; }
    el.summaryCard.hidden = false;
    if (isSettingsOpen()) return;
    var cfg = (aiState && aiState.config) || {};
    var configured = !!(cfg.enabled && cfg.configured);
    if (el.summaryRegen) {
      el.summaryRegen.disabled = summaryStatus === 'loading';
      el.summaryRegen.textContent = summaryStatus === 'loading' ? '生成中…' : (currentSummary ? '重新生成' : '生成总结');
    }
    if (summaryStatus === 'loading') {
      if (el.summaryBody) el.summaryBody.innerHTML = '<span class="summary-loading"><i></i>AI 正在整理本次任务的结果、改动与下一步建议…</span>';
      if (el.summaryCopy) el.summaryCopy.hidden = true;
      return;
    }
    if (summaryStatus === 'error') {
      if (el.summaryBody) el.summaryBody.innerHTML = '<div class="summary-error">' + esc(summaryMessage || '生成总结失败，请稍后重试') + '</div>';
      if (el.summaryCopy) el.summaryCopy.hidden = true;
      return;
    }
    if (currentSummary) {
      var s = currentSummary;
      var blocks = summaryBlock('主要改动', s.changes) + summaryBlock('关键决定', s.decisions) + summaryBlock('风险 / 未验证项', s.risks) + summaryBlock('下一步建议', s.followUps);
      var summaryModelText = s.modelLabel || s.model || '';
      // 兼容旧缓存：CC Switch 自动连接时，旧总结里保存的 claude-* 是本地代理别名，展示实际供应商模型
      if (!s.modelLabel && summaryModelText && /^claude-(sonnet|opus|haiku|fable)/i.test(summaryModelText) && aiState.config && aiState.config.source === 'ccswitch' && aiState.config.ccSwitch) {
        summaryModelText = String(aiState.config.ccSwitch.providerLabel || aiState.config.ccSwitch.modelLabel || summaryModelText).replace(/^CC Switch(?:\s*·\s*)?/i, '').trim();
      }
      var summaryModelHtml = (s.model || s.modelLabel) ? '<span>模型 ' + esc(summaryModelText) + '</span>' : '';
      var html = '<p class="summary-headline">' + esc(s.headline || '任务总结') + '</p>' +
        (s.summary ? '<p class="summary-text">' + esc(s.summary) + '</p>' : '') +
        (blocks ? '<div class="summary-cols">' + blocks + '</div>' : '') +
        '<div class="summary-foot">' + summaryModelHtml +
        (s.generatedAt ? '<span>' + esc(formatClock(s.generatedAt)) + '</span>' : '') +
        (s.usage ? '<span>Tokens ' + (s.usage.promptTokens || 0) + ' → ' + (s.usage.completionTokens || 0) + '</span>' : '') +
        (s.fallback ? '<span>已降级为纯文本总结</span>' : '') + '</div>';
      if (el.summaryBody) el.summaryBody.innerHTML = html;
      if (el.summaryCopy) el.summaryCopy.hidden = false;
      return;
    }
    if (el.summaryCopy) el.summaryCopy.hidden = true;
    var hint = !configured
      ? '尚未配置 AI 模型。前往「设置 → AI 助手」填写服务商、Base URL、模型与 API Key 后，即可生成总结。'
      : (cfg.autoSummary ? '任务完成后会自动生成总结；也可以点击右上角「生成总结」。' : '任务完成后点击右上角「生成总结」，或在「设置 → AI 助手」中开启自动总结。');
    if (el.summaryBody) el.summaryBody.innerHTML = '<p class="summary-empty">' + esc(hint) + '</p>';
  }

  /* ---------- 专注计时卡片 ---------- */

  function renderFocus(st) {
    focusState = st || null;
    if (!el.focusCard) return;
    if (!isElectron) { el.focusCard.hidden = true; return; }
    el.focusCard.hidden = false;
    if (isSettingsOpen()) return;
    if (!st) {
      setText(el.focusTime, '25:00');
      setText(el.focusModeLabel, '读取中…');
      return;
    }
    var running = st.status === 'running';
    var paused = st.status === 'paused';
    var isBreak = st.mode !== 'focus';
    setText(el.focusTime, formatFocusClock(st.remainingSec));
    var pillClass = 'health-pill';
    var pillText = '待机';
    if (running) { pillClass += isBreak ? '' : ' is-warn'; pillText = isBreak ? '休息中' : '专注中'; }
    else if (paused) { pillClass += ' is-warn'; pillText = '已暂停'; }
    else pillClass += ' is-checking';
    if (el.focusPill) el.focusPill.className = pillClass;
    if (el.focusPillText) setText(el.focusPillText, pillText);
    var modeText;
    if (paused) modeText = '已暂停 · 点继续接着来';
    else if (running) modeText = isBreak ? '休息一下，放松眼睛和肩颈' : '保持专注，MOMO 陪着你';
    else modeText = isBreak ? '准备休息 · 点击开始休息' : '准备开始专注';
    if (!st.settings || st.settings.enabled === false) modeText = '专注计时已在设置中关闭';
    setText(el.focusModeLabel, modeText);
    var today = st.today || {};
    setText(el.focusToday, '今日 ' + (today.focusMinutes || 0) + ' 分钟 · ' + (today.pomodoros || 0) + ' 个番茄 · ' + (today.breaks || 0) + ' 次休息');
    if (el.focusBar) el.focusBar.style.width = Math.max(0, Math.min(100, Number(st.progress) || 0)) + '%';
    var disabled = !st.settings || st.settings.enabled === false;
    if (el.focusToggle) {
      el.focusToggle.disabled = disabled;
      el.focusToggle.textContent = running ? '暂停' : (paused ? '继续' : (isBreak ? '开始休息' : '开始专注'));
    }
    if (el.focusSkip) el.focusSkip.disabled = disabled;
    if (el.focusReset) el.focusReset.disabled = disabled;
    D.querySelectorAll('.focus-modes [data-focus-mode]').forEach(function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-focus-mode') === st.mode);
      b.disabled = disabled;
    });
    if (el.focusHistory) {
      var hist = Array.isArray(st.history) ? st.history.slice(-7) : [];
      var maxV = 1;
      hist.forEach(function (h) { if ((h.focusMinutes || 0) > maxV) maxV = h.focusMinutes; });
      el.focusHistory.innerHTML = hist.length ? hist.map(function (h) {
        var v = h.focusMinutes || 0;
        var height = v > 0 ? Math.max(3, Math.round((v / maxV) * 19)) : 2;
        var label = String(h.date || '').slice(5);
        return '<span class="fh-col" title="' + esc(h.date + ' · 专注 ' + v + ' 分钟 · ' + (h.pomodoros || 0) + ' 个番茄') + '"><i style="height:' + height + 'px"></i><span>' + esc(label) + '</span></span>';
      }).join('') : '<span class="set-note">还没有专注记录，开始一个番茄钟试试吧～</span>';
    }
  }

  function sendFocusCmd(payload) {
    if (!bridge.focusCommand) return;
    Promise.resolve(bridge.focusCommand(payload)).then(function (res) {
      if (res && res.ok && res.state) renderFocus(res.state);
    }).catch(function () { /* ignore */ });
  }

  /* ---------- 健康告警 ---------- */

  function renderAlerts(st) {
    alertsState = st || null;
    if (!el.healthAlerts) return;
    var activeList = (st && Array.isArray(st.active)) ? st.active : [];
    if (el.railPcDot) el.railPcDot.hidden = !(isElectron && activeList.length);
    if (!isElectron) { el.healthAlerts.hidden = true; return; }
    if (isSettingsOpen()) return;
    var active = activeList;
    var history = (st && Array.isArray(st.history)) ? st.history : [];
    if (!active.length) {
      el.healthAlerts.hidden = true;
      el.healthAlerts.innerHTML = '';
      return;
    }
    el.healthAlerts.hidden = false;
    el.healthAlerts.innerHTML = active.map(function (a) {
      return '<div class="health-alert' + (a.level === 'critical' ? ' is-critical' : '') + '">' +
        '<strong>' + esc(a.title || '健康提醒') + '</strong><span>' + esc(a.message || '') + '</span>' +
        '<div class="health-alert-actions">' +
          '<button type="button" data-alert-action="snooze" data-rule="' + esc(a.rule) + '">稍后提醒</button>' +
          '<button type="button" data-alert-action="dismiss" data-rule="' + esc(a.rule) + '">知道了</button>' +
        '</div></div>';
    }).join('') + (history.length ? '<div class="health-alert-foot">已记录 ' + history.length + ' 条告警 · 可在「设置 → 健康告警」调整阈值或免打扰</div>' : '');
    active.forEach(function (a) {
      if (!a.test && !alertsSeen[a.id]) {
        alertsSeen[a.id] = true;
        toast('健康提醒：' + a.message);
      }
    });
  }

  /* ---------- 设置中心 ---------- */

  function settingsHint(msg, cls) {
    if (!el.settingsHint) return;
    el.settingsHint.textContent = msg || '';
    el.settingsHint.className = 'settings-hint' + (cls ? ' ' + cls : '');
  }

  function refreshSettingsData() {
    var seq = ++settingsRefreshSeq;
    var tasks = [];
    if (bridge.getSettings) tasks.push(Promise.resolve(bridge.getSettings()).then(function (s) { if (s && seq === settingsRefreshSeq) appSettings = s; }).catch(function () {}));
    if (bridge.getApprovalHookStatus) tasks.push(Promise.resolve(bridge.getApprovalHookStatus()).then(function (h) { if (h) hookStatus = h; }).catch(function () {}));
    if (bridge.getBridgeInfo) tasks.push(Promise.resolve(bridge.getBridgeInfo()).then(function (b) { if (b) bridgeInfo = b; }).catch(function () {}));
    if (bridge.getAgentAdapters) tasks.push(Promise.resolve(bridge.getAgentAdapters()).then(function (list) { if (Array.isArray(list)) agentsInfo = list; }).catch(function () {}));
    if (bridge.getAutoStatus) tasks.push(Promise.resolve(bridge.getAutoStatus()).then(function (st) { if (st) autoStatus = st; }).catch(function () {}));
    if (bridge.getApprovalState) tasks.push(Promise.resolve(bridge.getApprovalState()).then(function (st) { if (st) approvalState = st; }).catch(function () {}));
    if (bridge.getFocusState) tasks.push(Promise.resolve(bridge.getFocusState()).then(function (st) { if (st) focusState = st; }).catch(function () {}));
    if (bridge.getAlertsState) tasks.push(Promise.resolve(bridge.getAlertsState()).then(function (st) { if (st) alertsState = st; }).catch(function () {}));
    if (bridge.aiGetState) tasks.push(Promise.resolve(bridge.aiGetState()).then(function (r) {
      if (r) {
        aiState = r;
        if (r.lastTurn && r.lastTurn.summary) { currentSummary = r.lastTurn.summary; summaryStatus = 'done'; }
      }
    }).catch(function () {}));
    if (bridge.journalGetSettings) tasks.push(Promise.resolve(bridge.journalGetSettings()).then(function (r) {
      if (r && r.ok && seq === settingsRefreshSeq) journalSettings = r;
    }).catch(function () {}));
    return Promise.all(tasks).then(function () {
      if (seq !== settingsRefreshSeq) return;
      renderApprovalCenter();
      renderSummary();
      if (focusState) renderFocus(focusState);
      if (alertsState) renderAlerts(alertsState);
    });
  }

  function ckRow(label, hint, path, val) {
    return '<div class="set-row"><label>' + esc(label) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</label><div class="set-ctl"><input type="checkbox" data-setting="' + esc(path) + '"' + (val ? ' checked' : '') + '></div></div>';
  }
  function numRow(label, hint, path, val, min, max, step) {
    return '<div class="set-row"><label>' + esc(label) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</label><div class="set-ctl"><input type="number" data-setting="' + esc(path) + '" value="' + esc(val) + '" min="' + esc(min) + '" max="' + esc(max) + '" step="' + esc(step || 1) + '"></div></div>';
  }
  function txtRow(label, hint, path, val, placeholder, type) {
    return '<div class="set-row"><label>' + esc(label) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</label><div class="set-ctl"><input type="' + (type || 'text') + '" data-setting="' + esc(path) + '" value="' + esc(val == null ? '' : val) + '" placeholder="' + esc(placeholder || '') + '"></div></div>';
  }
  function selRow(label, hint, path, val, options) {
    var opts = options.map(function (o) {
      return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(val) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('');
    return '<div class="set-row"><label>' + esc(label) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</label><div class="set-ctl"><select data-setting="' + esc(path) + '">' + opts + '</select></div></div>';
  }
  function alertRuleRow(rule, label, path, rc, min, max) {
    return '<div class="set-row"><label>' + esc(label) + '<small>触发阈值与持续时间（秒）</small></label><div class="set-ctl set-inline">' +
      '<input type="number" data-setting="' + path + '.threshold" value="' + esc(rc.threshold) + '" min="' + min + '" max="' + max + '" step="1">' +
      '<span class="set-note">持续</span>' +
      '<input type="number" data-setting="' + path + '.durationSec" value="' + esc(rc.durationSec) + '" min="0" max="3600" step="1">' +
      '<button class="mini-btn" type="button" data-settings-action="alert-test" data-rule="' + rule + '">测试</button></div></div>';
  }

  function renderCcSwitchCard(cc, mode, connected) {
    if (mode === 'off') {
      return '<div class="cc-card"><div class="cc-head"><strong>AI 助手已关闭</strong></div><p class="set-note">当前不会自动连接 CC Switch，也不会使用手动配置。</p><div class="set-actions"><button class="mini-btn" type="button" data-settings-action="ai-refresh-auto">重新检测 CC Switch</button></div></div>';
    }
    if (!cc) {
      return '<div class="cc-card"><div class="cc-head"><strong>正在检测 CC Switch…</strong></div><p class="set-note">若已安装 CC Switch，请稍候或点击重新检测。</p><div class="set-actions"><button class="mini-btn" type="button" data-settings-action="ai-refresh-auto">重新检测</button></div></div>';
    }
    var btn = '<div class="set-actions"><button class="mini-btn" type="button" data-settings-action="ai-refresh-auto">重新检测</button></div>';
    if (cc.installed && cc.available) {
      var used = mode === 'auto' && connected;
      return '<div class="cc-card' + (used ? ' is-ok' : '') + '">' +
        '<div class="cc-head"><strong>' + (used ? '已自动连接 CC Switch' : '检测到 CC Switch（当前未使用）') + '</strong>' +
        '<span class="health-pill' + (used ? '' : ' is-checking') + '"><i></i><span>' + (used ? '已连接' : '未启用') + '</span></span></div>' +
        '<p class="set-note">提供方 / 模型：<b>' + esc(cc.providerLabel || 'CC Switch') + '</b></p>' +
        '<p class="set-note">本地代理：' + esc(cc.baseUrl || '') + ' · 协议 Anthropic 兼容；在 CC Switch 切换供应商后会自动跟随，无需填写 API Key。</p>' +
        (used ? '' : '<p class="set-note">当前连接方式不是「自动连接」；如需直接使用 CC Switch，请把上方连接方式改为自动。</p>') +
        btn + '</div>';
    }
    if (cc.installed && !cc.available) {
      return '<div class="cc-card is-warn"><div class="cc-head"><strong>检测到 CC Switch，但本地代理不可达</strong><span class="health-pill is-warn"><i></i><span>未连接</span></span></div>' +
        '<p class="set-note">' + esc(cc.detail || '本地代理未运行或端口不可达') + (cc.baseUrl ? '（' + esc(cc.baseUrl) + '）' : '') + '</p>' +
        '<p class="set-note">请确认 CC Switch 已启动并开启本地代理（Claude / Codex 接管）；也可以启用下方手动配置作为兜底。</p>' + btn + '</div>';
    }
    return '<div class="cc-card"><div class="cc-head"><strong>未检测到 CC Switch</strong><span class="health-pill is-checking"><i></i><span>未安装</span></span></div>' +
      '<p class="set-note">将使用下方手动配置连接 AI 模型；安装并启动 CC Switch 后会优先自动连接，无需手动填写密钥。</p>' + btn + '</div>';
  }

  function agentAutoNote() {
    var a = autoStatus;
    if (!isElectron) return '仅 Electron 桌面版支持 Agent 启动联动';
    if (!a) return '正在读取 Agent 联动状态…';
    var parts = [];
    parts.push(a.autoShowOnAgent ? '自动显示：已开启' : '自动显示：已关闭');
    if (a.platform !== 'win32') {
      parts.push('当前系统仅支持在 MOMO 运行时自动显示');
    } else if (a.startupScriptInstalled) {
      parts.push('登录后台监听：已安装' + (a.watcherRunning ? '（运行中）' : '（下次登录自动启动）'));
    } else if (a.agentWatcher) {
      parts.push('登录后台监听：未安装');
    } else {
      parts.push('登录后台监听：已关闭');
    }
    var supported = (a.supportedAgents && a.supportedAgents.length) ? a.supportedAgents.length : 0;
    if (supported) parts.push('内置识别 ' + supported + ' 类 Agent');
    if (a.customProcesses && a.customProcesses.length) parts.push('自定义进程 ' + a.customProcesses.length + ' 个');
    var detected = (a.detectedAgentLabels && a.detectedAgentLabels.length) ? a.detectedAgentLabels : (a.detectedAgents || []);
    if (detected.length) parts.push('当前检测到：' + detected.join(' / '));
    parts.push(a.hookSessionInstalled ? 'Claude / CC-GUI 会话启动 Hook：已安装（可选）' : 'Claude / CC-GUI 会话启动 Hook：未安装（可选）');
    return parts.join(' · ');
  }

  function renderAgentsTab(s) {
    var ag = s.agents || {};
    var metaOrder = [
      { id: 'claude', name: 'Claude Code / CC-GUI', desc: '原生只读监听 ~/.claude 会话与 transcript；支持审批 Hook 联动' },
      { id: 'codex', name: 'Codex CLI / 桌面版', desc: '读取 ~/.codex/sessions/**/*.jsonl（MOMO_CODEX_DIR 可覆盖）' },
      { id: 'workbuddy', name: 'WorkBuddy', desc: '工作区 .workbuddy 活动探测（低置信度）+ /event 桥接' },
      { id: 'antigravity', name: 'Antigravity', desc: '只读监听 ~/.gemini/antigravity 对话 transcript 与摘要库（MOMO_ANTIGRAVITY_DIR 可覆盖）' },
      { id: 'doubao', name: '豆包', desc: '浏览器扩展 extensions/doubao-bridge + /event 桥接' },
      { id: 'bridge', name: '通用桥接 / 其他 Agent', desc: '通过 POST /event 或 scripts/agent-report.js 上报' }
    ];
    var infoMap = {};
    (agentsInfo || []).forEach(function (a) { if (a && a.id) infoMap[a.id] = a; });
    var cards = metaOrder.map(function (m) {
      var cfg = ag[m.id] || { enabled: true, notify: true };
      var info = infoMap[m.id] || {};
      var st = info.status || 'unknown';
      var stLabel = st === 'available' ? '已发现' : (st === 'not-found' ? '未发现' : (st === 'bridge-only' ? '仅桥接' : (st === 'not-configured' ? '未配置' : '检测中')));
      var stClass = st === 'available' ? '' : (st === 'bridge-only' ? ' is-warn' : ' is-checking');
      var caps = info.capabilities || {};
      var capList = [];
      if (caps.sessions) capList.push('实时会话');
      if (caps.tools) capList.push('工具/步骤');
      if (caps.todos) capList.push('待办');
      if (caps.tokens) capList.push('Token');
      if (caps.approvals) capList.push('审批:' + caps.approvals);
      var pathText = Array.isArray(info.paths) && info.paths.length ? info.paths.slice(0, 3).join(' · ') : '';
      return '<div class="agent-card' + (cfg.enabled === false ? ' is-off' : '') + '">' +
        '<div class="agent-head"><strong>' + esc(m.name) + '</strong><span class="health-pill' + stClass + '"><i></i><span>' + esc(stLabel) + '</span></span></div>' +
        '<p class="set-note">' + esc(m.desc) + '</p>' +
        (info.note ? '<p class="set-note">' + esc(info.note) + '</p>' : '') +
        (pathText ? '<p class="set-note agent-paths" title="' + esc(pathText) + '">路径：' + esc(pathText) + '</p>' : '') +
        (capList.length ? '<div class="agent-caps">' + capList.map(function (c) { return '<span>' + esc(c) + '</span>'; }).join('') + '</div>' : '') +
        '<div class="agent-toggles">' +
        '<label><input type="checkbox" data-setting="agents.' + m.id + '.enabled"' + (cfg.enabled !== false ? ' checked' : '') + '> 在桌宠与工作台中显示</label>' +
        '<label><input type="checkbox" data-setting="agents.' + m.id + '.notify"' + (cfg.notify !== false ? ' checked' : '') + '> 等待确认时提醒我</label>' +
        '</div></div>';
    }).join('');
    return '<div class="set-group"><h4>已接入的 Agent 工具</h4>' +
      '<div class="agent-list">' + cards + '</div>' +
      '<div class="set-actions"><button class="mini-btn" type="button" data-settings-action="agents-refresh">重新检测接入状态</button></div>' +
      '<p class="set-note">关闭「在桌宠与工作台中显示」后，该 Agent 的会话不再出现在桌宠与工作台；关闭「提醒我」后仍会显示状态，但等待确认不再弹气泡/通知。</p></div>' +
      '<div class="set-group"><h4>其他 / 自定义 Agent 的事件与审批（通用）</h4>' +
      '<p class="set-note">Claude 使用只读会话监听与原生 Hook 审批；Codex 读取本地会话 JSONL；Antigravity 只读解析对话 transcript；WorkBuddy / 豆包 及其他任意工具都可通过统一事件桥接上报进度与等待确认：</p>' +
      '<code class="set-code">node scripts/agent-report.js --agent my-agent --session s-1 --type prompt.submitted --title "整理调研"</code>' +
      '<code class="set-code" style="margin-top:6px">node scripts/agent-report.js --agent antigravity --session ag-1 --type approval.requested --title "允许执行命令 npm test"</code>' +
      '<p class="set-note" style="margin-top:6px">agentId 可填任意名称（如 doubao、workbuddy、my-agent）；协议文档与事件类型见 README「多 Agent 支持矩阵」。审批风险分级、超时与高风险确认策略在「通知与审批」中统一配置，对所有 Agent 生效；自动显示 / 自动拉起也适用于全部 Agent（见「通用 → Agent 启动联动」）。</p></div>';
  }

  function renderSettingsBody() {
    if (!el.settingsBody) return;
    if (!appSettings) {
      el.settingsBody.innerHTML = '<p class="summary-empty">正在读取设置…</p>';
      return;
    }
    var s = appSettings;
    var g = s.general, ap = s.approval, ai = s.ai, ag = s.agents || {}, al = s.alerts, fo = s.focus, se = s.security;
    var html = '';
    if (settingsTab === 'general') {
      html = '<div class="set-group"><h4>' + esc(T('settings.language.title')) + '</h4>' +
        selRow(T('settings.language.label'), T('settings.language.hint'), 'general.language', g.language || 'auto', [['auto', T('settings.language.auto')], ['zh-CN', '简体中文'], ['en-US', 'English']]) +
        '</div><div class="set-group"><h4>启动与窗口</h4>' +
        ckRow('开机自启动', '登录 Windows 后自动运行 MOMO', 'general.autoLaunch', g.autoLaunch) +
        ckRow('启动时显示桌宠', '关闭后仅托盘常驻，可从托盘再显示', 'general.showOnStart', g.showOnStart) +
        ckRow('始终置顶', '让桌宠保持在其他窗口之上', 'general.alwaysOnTop', g.alwaysOnTop) +
        '</div><div class="set-group"><h4>Agent 启动联动（适用于所有 Agent）</h4>' +
        ckRow('打开 Agent 时自动显示桌宠', '桌宠被隐藏到托盘时，检测到任意已支持或自定义的 Agent 打开或开始新任务时，会自动重新显示且不抢焦点', 'general.autoShowOnAgent', g.autoShowOnAgent) +
        ckRow('后台监听 Agent 并自动拉起桌宠', 'Windows 登录后由轻量后台脚本监听；桌宠未运行时，打开任意已支持或自定义的 Agent 会自动启动 MOMO（关闭后不再写入登录启动脚本）', 'general.agentWatcher', g.agentWatcher) +
        '<div class="set-row is-col"><label>自定义 Agent 进程名<small>内置清单未覆盖的 Agent 填在这里，多个用逗号分隔；支持 * 通配符，例如 my-agent、*agent*、qoder*</small></label><div class="set-ctl"><input type="text" data-setting="general.agentWatchCustom" value="' + esc((g.agentWatchCustom || []).join(', ')) + '" placeholder="例如：my-agent, *my-cli*, qoder*"></div></div>' +
        '<p class="set-note' + (autoStatus && (autoStatus.startupScriptInstalled || autoStatus.hookSessionInstalled) ? ' set-ok' : '') + '">' + esc(agentAutoNote()) + '</p>' +
        '<p class="set-note">内置识别：' + esc((autoStatus && autoStatus.supportedAgents && autoStatus.supportedAgents.length) ? autoStatus.supportedAgents.join(' / ') : 'Claude（Claude Code / CC-GUI）/ Codex / WorkBuddy / Antigravity / 豆包 / Cursor / Windsurf / Trae / Gemini CLI / Qwen Code / Kimi CLI / OpenCode / Aider 等') + '；通过 node / python / bun 等运行时启动的 CLI Agent 也会按命令行识别。未列出的 Agent 可在上方填写进程名或通配符，或通过事件桥接上报任意 agentId。</p>' +
        '<p class="set-note">自动拉起对所有 Agent 通用：登录后台监听、事件桥接，以及可在任意 Agent 启动脚本里调用的通用命令 <code class="set-code">node electron/hook-bridge.js --ensure-pet --agent &lt;id&gt;</code>。Claude Code / CC-GUI 还可在「通知与审批」安装 SessionStart Hook 在打开会话瞬间拉起。</p>' +
        '</div><div class="set-group"><h4>声音与反馈</h4>' +
        ckRow('开启提示音', '审批、完成、专注提醒等提示音总开关', 'general.sound', g.sound) +
        numRow('提示音音量', '0 ~ 1，0 为静音', 'general.sfxVolume', g.sfxVolume, 0, 1, 0.05) +
        '</div><div class="set-group"><h4>桌宠动效</h4>' +
        selRow('动效强度', '控制桌宠呼吸、进度条与进度环、工作徽章和状态动作；窗口隐藏、面板打开或高负载时会自动降档', 'general.motionMode', g.motionMode || 'standard', [['eco', '省电：仅状态变化反馈'], ['standard', '标准（推荐）：低频微动 + 进度动效'], ['lively', '灵动：更丰富的动画']]) +
        '<p class="set-note">标准档使用统一低频时钟驱动常驻微动，关键动作与进度变化仍保持流畅短动画；选择灵动档会略微提高 CPU 占用。</p>' +
        '</div><div class="set-group"><h4>桌宠位置与大小</h4>' +
        '<div class="set-actions"><button class="mini-btn" type="button" data-settings-action="reset-position">把桌宠放回桌面右下角</button></div>' +
        '<p class="set-note">拖动桌宠右下角手柄可调整大小；位置与缩放会自动记忆。</p></div>' + renderAboutSection(g);
    } else if (settingsTab === 'agents') {
      html = renderAgentsTab(s);
    } else if (settingsTab === 'approval') {
      var hs = hookStatus || { installed: false, path: '~/.claude/settings.json' };
      var hist = (approvalState && approvalState.history) || [];
      var histHtml = hist.length ? hist.slice(0, 10).map(function (h) {
        var cls = h.decision === 'allow' ? 'allow' : (h.decision === 'deny' ? 'deny' : 'expire');
        var label = { allow: '已允许', deny: '已拒绝', expired: '已超时' };
        return '<div class="appr-hist-row"><b class="' + cls + '">' + esc(label[h.decision] || h.decision || '') + '</b><span>' + esc(formatClock(h.decidedAt || h.ts || Date.now()).slice(0, 5)) + ' · ' + esc(h.title || '') + (h.summary ? ' · ' + esc(h.summary) : '') + (h.riskLevel === 'high' ? ' · 高风险' : '') + '</span></div>';
      }).join('') : '<p class="set-note">还没有审批记录。</p>';
      var permInstalled = hs.permissionInstalled != null ? !!hs.permissionInstalled : !!hs.installed;
      var sessionInstalled = !!hs.sessionInstalled;
      var allHooks = permInstalled && sessionInstalled;
      html = '<div class="set-group"><h4>审批与启动联动 Hook（Claude Code / CC-GUI）</h4>' +
        '<p class="set-note' + (permInstalled ? ' set-ok' : ' set-warn') + '">审批请求联动（PermissionRequest）：' + (permInstalled ? '已安装 —— Claude 请求权限时会先弹到桌宠，可直接允许 / 拒绝。' : '未安装 —— 目前只能接收提醒并跳转原窗口。') + '</p>' +
        '<p class="set-note' + (sessionInstalled ? ' set-ok' : ' set-warn') + '">会话启动联动（SessionStart）：' + (sessionInstalled ? '已安装 —— 打开 Claude Code / CC-GUI 会话时，若 MOMO 未运行会自动拉起。' : '未安装 —— 打开 Claude 会话时不会由 Hook 拉起（仍有登录后台监听等通用拉取方式）。') + '</p>' +
        '<p class="set-note">配置文件：' + esc(hs.path || '~/.claude/settings.json') + '（安装前自动备份）</p>' +
        '<div class="set-actions">' +
        ((permInstalled || sessionInstalled)
          ? '<button class="mini-btn" type="button" data-settings-action="hook-uninstall">卸载联动 Hook</button><button class="mini-btn" type="button" data-settings-action="hook-install">' + (allHooks ? '重新安装' : '补装缺失联动') + '</button>'
          : '<button class="mini-btn primary" type="button" data-settings-action="hook-install">一键安装审批与启动联动</button>') +
        '</div><p class="set-note">原生 Hook 仅 Claude Code / CC-GUI 支持；自动拉起与自动显示对全部 Agent 通用：登录后台监听（内置清单 + 自定义进程，见「通用」）、事件桥接（/event，任意 agentId）以及通用拉起命令 <code class="set-code">node electron/hook-bridge.js --ensure-pet --agent &lt;id&gt;</code>（可放进任意 Agent 的自定义启动脚本）。审批风险分级、超时与高风险二次确认对全部 Agent 生效。安装会修改 ~/.claude/settings.json 并自动备份，卸载只移除 MOMO 的条目。</p></div>' +
        '<div class="set-group"><h4>提醒与决策策略</h4>' +
        numRow('等待确认超时（秒）', '桌宠未操作时，超时后回到原窗口原生确认', 'approval.timeoutSec', ap.timeoutSec, 5, 120, 1) +
        numRow('启发式等待判定（秒）', '无 Hook 时，工具长时间静默只在侧栏弱提示“可能等待确认或在执行耗时命令”，不弹审批条与提醒（长耗时工具阈值自动延长）', 'approval.heuristicSec', ap.heuristicSec, 5, 600, 5) +
        selRow('高风险操作策略', '删除/格式化/提权/强推等命令的处理方式', 'approval.highRiskMode', ap.highRiskMode, [['confirm', '二次确认后才允许'], ['jump', '只允许回原窗口处理']]) +
        '</div><div class="set-group"><h4>最近审批记录</h4><div class="set-history">' + histHtml + '</div></div>';
    } else if (settingsTab === 'ai') {
      var c = (aiState && aiState.config) || {
        mode: ai.mode || 'auto', enabled: ai.enabled, configured: false, source: 'none', autoConnected: false,
        provider: ai.provider, baseUrl: ai.baseUrl, model: ai.model, temperature: ai.temperature,
        maxTokens: ai.maxTokens, autoSummary: ai.autoSummary, contextMode: ai.contextMode, dailyLimit: ai.dailyLimit,
        persona: ai.persona, hasKey: false, keyTail: '', secure: false, ccSwitch: null,
        manual: {
          enabled: ai.enabled, provider: ai.provider, baseUrl: ai.baseUrl, model: ai.model,
          temperature: ai.temperature, maxTokens: ai.maxTokens, autoSummary: ai.autoSummary,
          contextMode: ai.contextMode, dailyLimit: ai.dailyLimit, persona: ai.persona,
          hasKey: false, keyTail: '', secure: false, configured: false, ready: false
        }
      };
      var mm = c.manual || {
        enabled: ai.enabled, provider: ai.provider, baseUrl: ai.baseUrl, model: ai.model,
        temperature: ai.temperature, maxTokens: ai.maxTokens, autoSummary: ai.autoSummary,
        contextMode: ai.contextMode, dailyLimit: ai.dailyLimit, persona: ai.persona,
        hasKey: false, keyTail: '', secure: false, configured: false, ready: false
      };
      var mode = c.mode || 'auto';
      var usage = (aiState && aiState.usage) || { calls: 0, limit: mm.dailyLimit, promptTokens: 0, completionTokens: 0 };
      var autoModelText = (c.ccSwitch && (c.ccSwitch.providerLabel || c.ccSwitch.modelLabel))
        ? String(c.ccSwitch.providerLabel || c.ccSwitch.modelLabel).replace(/^CC Switch(?:\s*·\s*)?/i, '').trim()
        : (c.model || '');
      var statusNote = mode === 'off'
        ? 'AI 助手已关闭。'
        : (c.source === 'ccswitch'
          ? '当前生效：CC Switch 自动连接（' + (autoModelText || c.model || '') + '），无需手动配置。'
          : (c.source === 'manual'
            ? '当前生效：手动配置（' + esc(mm.provider) + ' · ' + (mm.model || '') + '）。'
            : (mode === 'auto'
              ? '尚未就绪：未检测到可用的 CC Switch，且手动配置未启用或未填写完整。'
              : '尚未就绪：请填写完整的手动配置并勾选启用。')));
      html = '<div class="set-group"><h4>连接方式</h4>' +
        selRow('AI 连接方式', '自动连接会优先检测本机 CC Switch 本地代理并在不可用时回退手动配置', 'ai.mode', mode, [['auto', '自动连接（优先 CC Switch，没有时用手动配置）'], ['manual', '仅使用手动配置'], ['off', '关闭 AI 助手']]) +
        renderCcSwitchCard(c.ccSwitch, mode, !!c.autoConnected) +
        '<p class="set-note' + (c.source === 'ccswitch' || c.source === 'manual' ? ' set-ok' : ' set-warn') + '">' + esc(statusNote) + '</p></div>' +
        '<div class="set-group"><h4>手动配置' + (mode === 'auto' && c.autoConnected ? '（备用 · 当前由 CC Switch 提供）' : '') + '</h4>' +
        ckRow(mode === 'manual' ? '启用手动配置' : 'CC Switch 不可用时使用手动配置', '开启后使用下方服务商、Base URL、模型与 API Key；自动连接成功时优先生效', 'ai.enabled', mm.enabled) +
        selRow('服务商', '', 'ai.provider', mm.provider, [['openai-compatible', 'OpenAI 兼容（OpenAI / DeepSeek / 通义 / Kimi / Ollama…）'], ['anthropic', 'Anthropic（Claude）']]) +
        txtRow('Base URL', '例如 https://api.deepseek.com/v1；Anthropic 留空用官方地址；本地 Ollama 可用 http://127.0.0.1:11434/v1', 'ai.baseUrl', mm.baseUrl, 'https://api.example.com/v1', 'text') +
        txtRow('模型名称', '例如 deepseek-chat / gpt-4o-mini / claude-sonnet-5 / qwen2.5:7b', 'ai.model', mm.model, '模型名称', 'text') +
        '<div class="set-row"><label>API Key<small>' + (mm.hasKey ? '已保存（尾号 ' + esc(mm.keyTail || '') + '，' + (mm.secure ? '系统加密存储' : '本地存储') + '）；留空表示不修改' : '未保存；本地模型地址可不填') + '</small></label>' +
        '<div class="set-ctl set-inline"><input type="password" id="settingsApiKey" placeholder="' + (mm.hasKey ? '输入新 Key 以替换' : 'sk-…') + '" autocomplete="new-password">' +
        '<button class="mini-btn" type="button" data-settings-action="ai-save-key">保存密钥</button>' +
        (mm.hasKey ? '<button class="mini-btn" type="button" data-settings-action="ai-clear-key">清除</button>' : '') + '</div></div>' +
        numRow('温度', '0 ~ 2，越低越稳定', 'ai.temperature', mm.temperature, 0, 2, 0.1) +
        numRow('最大输出 Tokens', '单次回答上限', 'ai.maxTokens', mm.maxTokens, 32, 8192, 16) +
        '<div class="set-actions"><button class="mini-btn" type="button" data-settings-action="ai-test">测试连接</button><span class="set-note" id="aiTestResult">' + esc(settingsTestInfo) + '</span></div>' +
        '<p class="set-note' + (c.configured ? ' set-ok' : ' set-warn') + '">' + (mode === 'auto' && c.autoConnected ? 'CC Switch 已接管，无需手动配置即可对话与生成总结' : (mm.configured && mode !== 'off' ? '手动配置完整' : (mm.enabled ? '手动配置未完成：请填写服务商、Base URL、模型与 API Key（本地地址可不填 Key）' : '手动配置未启用'))) + '</p></div>' +
        '<div class="set-group"><h4>对话与总结</h4>' +
        ckRow('完成后自动生成任务总结', '任务进入“已完成”时在后台调用模型生成总结，会消耗一次调用额度', 'ai.autoSummary', mm.autoSummary) +
        selRow('上下文范围', '发送给模型的任务信息多少', 'ai.contextMode', mm.contextMode, [['state', '仅任务状态（最省 Token）'], ['logs', '任务状态 + 最近过程记录'], ['full', '状态 + 记录 + 最终回复摘要']]) +
        numRow('每日调用上限', '超过后当天不再调用，次日自动重置', 'ai.dailyLimit', mm.dailyLimit, 1, 500, 1) +
        '<div class="set-row is-col"><label>角色设定<small>追加到聊天系统提示词中的人格补充</small></label><div class="set-ctl"><textarea data-setting="ai.persona" placeholder="例如：说话软萌一点，喜欢用短句鼓励我">' + esc(mm.persona || '') + '</textarea></div></div>' +
        '<div class="set-usage"><span>今日调用 ' + usage.calls + ' / ' + usage.limit + '</span><span>Tokens：输入 ' + (usage.promptTokens || 0) + ' / 输出 ' + (usage.completionTokens || 0) + '</span></div>' +
        '<div class="set-actions"><button class="mini-btn" type="button" data-settings-action="ai-clear-history">清空聊天记录</button><button class="mini-btn" type="button" data-settings-action="ai-clear-summaries">清空总结缓存</button></div></div>';
    } else if (settingsTab === 'alerts') {
      html = '<div class="set-group"><h4>告警总开关</h4>' +
        ckRow('启用健康告警', '后台低频采样 CPU / 内存 / 温度 / 磁盘，超过阈值并持续一段时间才提醒', 'alerts.enabled', al.enabled) +
        ckRow('提示音', '触发告警时播放提醒音', 'alerts.sound', al.sound) +
        ckRow('托盘通知', '同时发送系统托盘通知', 'alerts.notify', al.notify) +
        numRow('冷却时间（秒）', '告警恢复后多久内不重复提醒', 'alerts.cooldownSec', al.cooldownSec, 0, 86400, 30) +
        numRow('稍后提醒（分钟）', '点击“稍后提醒”后的静默时长', 'alerts.snoozeMin', al.snoozeMin, 1, 1440, 5) +
        '</div><div class="set-group"><h4>免打扰时段</h4>' +
        ckRow('开启免打扰', '时段内不弹出新告警（恢复状态仍会更新）', 'alerts.quietEnabled', al.quietEnabled) +
        txtRow('开始时间', '24 小时制 HH:MM', 'alerts.quietFrom', al.quietFrom, '23:00', 'text') +
        txtRow('结束时间', '支持跨午夜，如 23:00 ~ 08:00', 'alerts.quietTo', al.quietTo, '08:00', 'text') +
        '</div><div class="set-group"><h4>阈值规则</h4>' +
        alertRuleRow('cpu', 'CPU 占用（%）', 'alerts.cpu', al.cpu, 50, 100) +
        alertRuleRow('memory', '内存占用（%）', 'alerts.memory', al.memory, 50, 100) +
        alertRuleRow('temp', 'CPU 温度（°C）', 'alerts.temp', al.temp, 50, 110) +
        alertRuleRow('disk', '磁盘使用率（%）', 'alerts.disk', al.disk, 50, 100) +
        '<p class="set-note">达到阈值并持续超过设定秒数才触发；回落到恢复值以下自动解除；温度传感器不可用时该规则自动跳过。</p></div>';
    } else if (settingsTab === 'focus') {
      html = '<div class="set-group"><h4>番茄钟</h4>' +
        ckRow('启用专注计时', '关闭后桌宠与工作台隐藏专注功能', 'focus.enabled', fo.enabled) +
        numRow('专注时长（分钟）', '默认 25', 'focus.workMin', fo.workMin, 1, 180, 1) +
        numRow('短休息（分钟）', '默认 5', 'focus.shortBreakMin', fo.shortBreakMin, 1, 60, 1) +
        numRow('长休息（分钟）', '每完成 N 个专注后进入', 'focus.longBreakMin', fo.longBreakMin, 1, 120, 1) +
        numRow('几个专注后长休', '默认 4', 'focus.rounds', fo.rounds, 1, 12, 1) +
        ckRow('专注结束自动开始休息', '关闭后需要手动点击开始休息', 'focus.autoStartBreak', fo.autoStartBreak) +
        ckRow('休息结束自动开始下一轮', '默认关闭', 'focus.autoStartNext', fo.autoStartNext) +
        ckRow('跟随 Agent 工作状态', '检测到 Agent 开始工作自动开始专注；连续空闲 5 分钟自动暂停', 'focus.followWork', fo.followWork) +
        ckRow('提醒音', '专注 / 休息 / 久坐提醒时播放提示音', 'focus.sound', fo.sound) +
        '</div><div class="set-group"><h4>健康作息提醒</h4>' +
        numRow('久坐提醒（分钟）', '0 表示关闭；连续工作到点提醒起身活动', 'focus.sedentaryMin', fo.sedentaryMin, 0, 240, 5) +
        numRow('护眼提醒（分钟）', '0 表示关闭；20-20-20 护眼提醒', 'focus.eyeRestMin', fo.eyeRestMin, 0, 120, 5) +
        '<div class="set-actions"><button class="mini-btn" type="button" data-settings-action="focus-reset">重置当前计时</button></div></div>';
    } else if (settingsTab === 'journal') {
      html = renderJournalSettingsTab(s);
    } else if (settingsTab === 'security') {
      var inf = bridgeInfo || { port: se.bridgePort, token: '加载中…', listening: false, dataDir: '' };
      html = '<div class="set-group"><h4>本地桥接</h4>' +
        numRow('桥接端口', '修改后需要重启 MOMO 才生效', 'security.bridgePort', se.bridgePort, 1024, 65535, 1) +
        ckRow('限制 CORS 来源', '仅允许本机页面、浏览器扩展与豆包页面读取本地接口', 'security.restrictCors', se.restrictCors) +
        '<div class="set-row is-col"><label>桥接 Token<small>Hook 调用 /approval/request 时需携带此 Token；重启端口或重置 Token 后 Hook 会自动读取新值</small></label>' +
        '<div class="set-ctl"><div class="set-token-row"><code class="set-code" id="bridgeTokenText">' + esc(inf.token || '') + '</code>' +
        '<button class="mini-btn" type="button" data-settings-action="copy-token">复制</button>' +
        '<button class="mini-btn" type="button" data-settings-action="regen-token">重置</button></div></div></div>' +
        '<p class="set-note">当前状态：' + (inf.listening ? '监听中' : '未监听') + ' · http://127.0.0.1:' + esc(inf.port || se.bridgePort) + ' · 数据目录：' + esc(inf.dataDir || '') + '</p></div>' +
        '<div class="set-group"><h4>重置与关于</h4>' +
        '<div class="set-actions"><button class="mini-btn" type="button" data-settings-action="reset-all">恢复全部默认设置</button></div>' +
        '<p class="set-note">恢复默认不会删除角色、聊天记录、审批日志或 API Key；可在各分类单独恢复本页默认。</p>' +
        '<p class="set-note">MOMO 桌宠 v2.3 · 支持 Claude / Codex / WorkBuddy / 豆包 / Antigravity 等 Agent；本地只读监听，不上传任务数据（AI 对话 / 总结仅发送到 CC Switch 或你配置的模型服务）。</p></div>';
    }
    html += '<div class="set-actions" style="justify-content:flex-end">' +
      (settingsTab !== 'security' ? '<button class="mini-btn" type="button" data-settings-action="reset-section" data-section="' + settingsTab + '">恢复本页默认</button>' : '') +
      '</div>';
    el.settingsBody.innerHTML = html;
  }

  function renderJournalSettingsTab(s) {
    var jv = journalSettings || {};
    var js = jv.settings || {
      enabled: true, sources: { claude: true, codex: true, bridge: true }, recordPromptText: true,
      retentionDays: 365, petNotes: true, dailyNote: true, excludedProjects: [], ignoredSessions: []
    };
    var src = js.sources || {};
    var fresh = jv.freshness || {};
    var storage = jv.storage || { files: 0, bytes: 0 };
    var confirming = Date.now() < journalClearArmUntil;
    var ignored = js.ignoredSessions || [];
    var ignoredHtml = ignored.length
      ? ignored.slice(0, 12).map(function (k) {
          return '<div class="jw-row"><div class="jw-main"><div class="jw-sub">' + esc(k) + '</div></div><button class="mini-btn" type="button" data-settings-action="journal-unignore" data-key="' + esc(k) + '">' + esc(T('journal.settings.unignore')) + '</button></div>';
        }).join('')
      : '<p class="set-note">' + esc(T('journal.settings.none')) + '</p>';
    var sizeKb = Math.max(0, Number(storage.bytes) || 0) / 1024;
    var sizeText = sizeKb >= 1024 ? (sizeKb / 1024).toFixed(1) + ' MB' : Math.round(sizeKb) + ' KB';
    var srcInfo = jv.sourceInfo || {};
    function srcRow(key, label, supported) {
      var enabled = src[key] !== false;
      var info = srcInfo[key] || {};
      var tag, tagCls, meta;
      if (supported === false) {
        tag = T('journal.settings.reserved'); tagCls = 'is-off';
        meta = info.path ? T('journal.settings.path', { path: info.path }) : '';
      } else if (info.detected) {
        tag = T('journal.settings.indexedCount', { n: info.indexed || 0 }); tagCls = 'is-ok';
        meta = T('journal.settings.detected') + (info.path ? ' · ' + T('journal.settings.path', { path: info.path }) : '');
      } else {
        tag = T('journal.settings.notDetected'); tagCls = 'is-warn';
        meta = info.path ? T('journal.settings.path', { path: info.path }) : T('journal.settings.noPath');
      }
      var ctl = supported === false
        ? '<input type="checkbox" disabled aria-label="' + esc(label) + '" title="' + esc(T('journal.settings.reserved')) + '">'
        : '<input type="checkbox" data-setting="journal.sources.' + key + '"' + (enabled ? ' checked' : '') + ' aria-label="' + esc(label) + '">';
      return '<div class="jset-src"><div class="jset-src-main"><div class="jset-src-name">' + esc(label) +
        '<span class="jset-src-tag ' + tagCls + '">' + esc(tag) + '</span></div>' +
        (meta ? '<div class="jset-src-meta">' + esc(meta) + '</div>' : '') +
        '</div><div class="jset-src-ctl">' + ctl + '</div></div>';
    }
    return '<div class="set-group"><h4>' + esc(T('journal.settings.enable')) + '</h4>' +
      ckRow(T('journal.settings.enable'), T('journal.settings.enableHint'), 'journal.enabled', js.enabled) +
      '</div><div class="set-group"><h4>' + esc(T('journal.settings.sources')) + '</h4>' +
      srcRow('claude', T('journal.settings.sourceClaude'), true) +
      srcRow('codex', T('journal.settings.sourceCodex'), true) +
      srcRow('bridge', T('journal.settings.sourceBridge'), false) +
      '<p class="set-note">' + esc(T('journal.settings.sourcesHint')) + '</p>' +
      '</div><div class="set-group"><h4>' + esc(T('journal.settings.privacy')) + '</h4>' +
      ckRow(T('journal.settings.recordText'), T('journal.settings.recordTextHint'), 'journal.recordPromptText', js.recordPromptText !== false) +
      numRow(T('journal.settings.retention'), T('journal.settings.retentionHint'), 'journal.retentionDays', js.retentionDays == null ? 365 : js.retentionDays, 1, 3650, 1) +
      '<div class="set-row is-col"><label>' + esc(T('journal.settings.excluded')) + '<small>' + esc(T('journal.settings.excludedHint')) + '</small></label><div class="set-ctl"><input type="text" data-setting="journal.excludedProjects" value="' + esc((js.excludedProjects || []).join(', ')) + '" placeholder="例如：测试项目, D:\\temp"></div></div>' +
      '</div><div class="set-group"><h4>' + esc(T('journal.settings.pet')) + '</h4>' +
      ckRow(T('journal.settings.petNotes'), T('journal.settings.petNotesHint'), 'journal.petNotes', js.petNotes !== false) +
      ckRow(T('journal.settings.dailyNote'), T('journal.settings.dailyNoteHint'), 'journal.dailyNote', js.dailyNote !== false) +
      '</div><div class="set-group"><h4>' + esc(T('journal.settings.storage')) + '</h4>' +
      '<p class="set-note' + (fresh.scanning ? ' jset-warn' : ' jset-ok') + '">' + esc(fresh.scanning ? T('journal.scanning', { done: fresh.done || 0, total: fresh.total || 0 }) : T('journal.indexedAt', { time: fresh.indexedAt ? formatClock(fresh.indexedAt).slice(0, 5) : '—' })) + ' · ' + esc(T('journal.settings.storageInfo', { files: storage.files || 0, size: sizeText })) + '</p>' +
      (jv.dataDir ? '<p class="set-note">' + esc(T('journal.settings.dataDir', { dir: jv.dataDir })) + '</p>' : '') +
      '<div class="jset-actions">' +
      '<button class="mini-btn" type="button" data-settings-action="journal-open-dir">' + esc(T('journal.settings.openDir')) + '</button>' +
      '<button class="mini-btn' + (confirming ? ' primary' : '') + '" type="button" data-settings-action="journal-clear">' + esc(confirming ? T('journal.settings.clearConfirm') : T('journal.settings.clear')) + '</button>' +
      '</div><p class="set-note">' + esc(T('journal.settings.clearHint')) + '</p>' +
      '<p class="set-note">' + esc(T('journal.settings.ignored')) + '</p><div class="jset-ignored">' + ignoredHtml + '</div>' +
      '</div>';
  }

  function renderAboutSection(g) {
    var us = taskUpdateState || { status: 'idle' };
    var version = (window.__momoMeta && window.__momoMeta.version) || '';
    var statusCls = 'set-note';
    var statusHtml = '';
    if (us.status === 'checking') statusHtml = esc(T('settings.about.checking'));
    else if (us.status === 'latest') { statusHtml = esc(T('settings.about.upToDate')) + (us.latestVersion ? ' · v' + esc(us.latestVersion) : ''); statusCls = 'set-note set-ok'; }
    else if (us.status === 'update-available') {
      statusHtml = '<button class="mini-btn primary" type="button" data-settings-action="open-url" data-url="' + esc(us.url || '') + '">' + esc(T('settings.about.available', { version: us.latestVersion })) + '</button>';
    } else if (us.status === 'no-release') { statusHtml = esc(T('settings.about.noRelease')); statusCls = 'set-note'; }
    else if (us.status === 'error') {
      var errCode = String(us.error || '');
      var errKey = 'settings.about.failed';
      if (errCode === 'TIMEOUT') errKey = 'settings.about.failedTimeout';
      else if (errCode === 'NETWORK' || errCode === 'NO_FETCH') errKey = 'settings.about.failedNetwork';
      else if (/^HTTP_/.test(errCode)) errKey = 'settings.about.failedHttp';
      else if (errCode === 'INVALID_RESPONSE') errKey = 'settings.about.failedInvalid';
      statusHtml = esc(T(errKey, { code: errCode.replace(/^HTTP_/, '') }));
      statusCls = 'set-note set-bad';
    } else statusHtml = esc(T('settings.about.version')) + (version ? ' v' + esc(version) : '');
    var repo = 'https://github.com/Tiom516/momo-desktop-pet';
    return '<div class="set-group about-group" id="aboutSection"><h4>' + esc(T('settings.about.title')) + '</h4>' +
      '<p class="set-note">' + esc(T('settings.about.tagline')) + (version ? ' · v' + esc(version) : '') + '</p>' +
      ckRow(T('settings.about.autoCheck'), T('settings.about.autoCheckHint'), 'general.autoCheckUpdates', g.autoCheckUpdates) +
      '<div class="set-actions about-links">' +
      '<button class="mini-btn" type="button" data-settings-action="check-updates">' + esc(T('settings.about.check')) + '</button>' +
      '<button class="mini-btn" type="button" data-settings-action="open-url" data-url="' + repo + '">' + esc(T('settings.about.repo')) + '</button>' +
      '<button class="mini-btn" type="button" data-settings-action="open-url" data-url="' + repo + '/issues">' + esc(T('settings.about.issues')) + '</button>' +
      '<button class="mini-btn" type="button" data-settings-action="open-url" data-url="' + repo + '/blob/main/docs/CHANGELOG.md">' + esc(T('settings.about.changelog')) + '</button>' +
      '<button class="mini-btn" type="button" data-settings-action="open-url" data-url="' + repo + '">' + esc(T('settings.about.star')) + '</button>' +
      '</div><div class="about-status ' + statusCls + '">' + statusHtml + '</div></div>';
  }

  function renderSettingsNav() {
    if (!el.settingsNav) return;
    el.settingsNav.querySelectorAll('[data-settings-tab]').forEach(function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-settings-tab') === settingsTab);
    });
  }

  function openSettings(tab) {
    if (!el.settingsModal) return;
    settingsTab = tab || settingsTab || 'general';
    el.settingsModal.hidden = false;
    D.body.classList.add('is-settings-open');
    renderSettingsNav();
    settingsHint('');
    if (!appSettings) {
      el.settingsBody.innerHTML = '<p class="summary-empty">正在读取设置…</p>';
    } else {
      renderSettingsBody();
    }
    refreshSettingsData().then(function () {
      if (isSettingsOpen() && settingsTab) renderSettingsBody();
    });
    refreshApprovalState();
  }

  function closeSettings() {
    if (!el.settingsModal || el.settingsModal.hidden) return;
    el.settingsModal.hidden = true;
    D.body.classList.remove('is-settings-open');
    // 补绘弹窗期间被推迟的实时界面
    if (currentState) {
      renderAll(currentState);
      renderApprovalCenter();
    }
    renderSummary();
    if (focusState) renderFocus(focusState);
    if (alertsState) renderAlerts(alertsState);
    if (lastSystemState) renderSystemHealth(lastSystemState);
  }

  function isWelcomeOpen() { return !!(el.welcomeModal && !el.welcomeModal.hidden); }

  function openWelcome() {
    if (!el.welcomeModal) return;
    welcomeStep = 1;
    el.welcomeModal.hidden = false;
    D.body.classList.add('is-settings-open');
    if (bridge.listCharacters) {
      Promise.resolve(bridge.listCharacters()).then(function (list) {
        characterList = Array.isArray(list) ? list : [];
        if (isWelcomeOpen()) renderWelcome();
      }).catch(function () { if (isWelcomeOpen()) renderWelcome(); });
    }
    renderWelcome();
    if (!welcomeDiagnostics && !welcomeDiagnosing) loadWelcomeDiagnostics();
  }

  function closeWelcome(markDone) {
    if (!el.welcomeModal || el.welcomeModal.hidden) return;
    el.welcomeModal.hidden = true;
    D.body.classList.remove('is-settings-open');
    if (markDone) {
      Promise.resolve(bridge.completeOnboarding()).then(function () {
        if (appSettings) appSettings.onboarding = { completed: true, version: 1 };
      }).catch(function () {});
    }
    if (currentState) { renderAll(currentState); renderApprovalCenter(); }
  }

  function loadWelcomeDiagnostics() {
    welcomeDiagnosing = true;
    if (isWelcomeOpen()) renderWelcome();
    Promise.resolve(bridge.diagnose()).then(function (res) {
      welcomeDiagnostics = res || { ok: false, checks: [], agents: [], error: 'EMPTY' };
      welcomeDiagnosing = false;
      if (isWelcomeOpen()) renderWelcome();
    }).catch(function () {
      welcomeDiagnostics = { ok: false, checks: [], agents: [], error: 'FAILED' };
      welcomeDiagnosing = false;
      if (isWelcomeOpen()) renderWelcome();
    });
  }

  function renderWelcome() {
    if (!el.welcomeBody) return;
    var i = currentI18n();
    if (i && i.applyDom && el.welcomeModal) i.applyDom(el.welcomeModal);
    if (el.welcomeSteps) {
      el.welcomeSteps.querySelectorAll('.welcome-step').forEach(function (n) {
        var st = Number(n.getAttribute('data-wstep'));
        n.classList.toggle('is-on', st === welcomeStep);
        n.classList.toggle('is-done', st < welcomeStep);
      });
    }
    var html = '';
    if (welcomeStep === 1) {
      var list = characterList || [];
      html = '<h3 class="welcome-h">' + esc(T('welcome.chooseTitle')) + '</h3><p class="set-note">' + esc(T('welcome.chooseHint')) + '</p>' +
        (list.length ? '<div class="welcome-grid">' + list.map(function (c) {
          return '<button class="welcome-char' + (c.active ? ' is-on' : '') + '" type="button" data-welcome-action="choose-char" data-char-id="' + esc(c.id) + '">' +
            (c.thumbDataUrl ? '<img src="' + c.thumbDataUrl + '" alt="">' : '') +
            '<span><strong>' + esc(c.name) + '</strong><small>' + esc(c.description || '') + '</small></span></button>';
        }).join('') + '</div>' : '<p class="set-note">' + esc(T('common.loading')) + '</p>');
    } else if (welcomeStep === 2) {
      if (welcomeDiagnosing || !welcomeDiagnostics) {
        html = '<p class="set-note">' + esc(T('common.loading')) + '</p>';
      } else if (welcomeDiagnostics.error) {
        html = '<p class="set-note set-bad">' + esc(T('welcome.diagFailed')) + '</p>';
      } else {
        var rows = (welcomeDiagnostics.checks || []).filter(function (c) { return String(c.name || c.id || '').indexOf('agent:') !== 0; }).map(function (c) {
          return '<div class="welcome-diag-row is-' + esc(c.status) + '"><i class="dot"></i><b>' + esc(c.name || c.id) + '</b><span>' + esc(c.detail || '') + '</span></div>';
        }).join('');
        var agents = (welcomeDiagnostics.agents || []).map(function (a) { return (a.label || a.id) + (a.detected ? ' ✓' : ' —'); }).join(' · ');
        var hookInstalled = !!(welcomeDiagnostics.hooks && welcomeDiagnostics.hooks.installed);
        var startupOn = !!(appSettings && appSettings.general && appSettings.general.agentWatcher !== false);
        html = '<h3 class="welcome-h">' + esc(T('welcome.diagTitle')) + '</h3><p class="set-note">' + esc(T('welcome.diagHint')) + '</p>' +
          '<div class="welcome-diag">' + rows + '</div>' +
          '<p class="set-note">Agents: ' + esc(agents || '—') + '</p>' +
          '<div class="welcome-opts">' +
          '<div class="welcome-opt"><span>Claude Hook: ' + esc(hookInstalled ? T('welcome.hookInstalled') : T('welcome.hookMissing')) + '</span>' +
          (hookInstalled ? '<span class="set-ok">✓</span>' : '<button class="mini-btn primary" type="button" data-welcome-action="install-hook"' + (welcomeHookBusy ? ' disabled' : '') + '>' + esc(T('welcome.installHook')) + '</button>') + '</div>' +
          '<label class="welcome-opt"><span><b>' + esc(T('welcome.startupTitle')) + '</b><small class="set-note" style="display:block">' + esc(T('welcome.startupHint')) + '</small></span><input type="checkbox" data-welcome-action="toggle-startup"' + (startupOn ? ' checked' : '') + '></label>' +
          '</div><div class="set-actions"><button class="mini-btn" type="button" data-welcome-action="recheck">' + esc(T('welcome.recheck')) + '</button></div>';
      }
    } else {
      html = '<h3 class="welcome-h">' + esc(T('welcome.readyTitle')) + '</h3><div class="welcome-tips">' +
        '<div class="welcome-tip">🖱️<span>' + esc(T('welcome.tipTray')) + '</span></div>' +
        '<div class="welcome-tip">💊<span>' + esc(T('welcome.tipPill')) + '</span></div>' +
        '<div class="welcome-tip">🤖<span>' + esc(T('welcome.tipAgents')) + '</span></div></div>' +
        '<div class="set-actions"><button class="mini-btn primary" type="button" data-welcome-action="open-repo">' + esc(T('settings.about.star')) + '</button></div>';
    }
    el.welcomeBody.innerHTML = html;
    if (el.welcomeBack) el.welcomeBack.hidden = welcomeStep <= 1;
    if (el.welcomeNext) el.welcomeNext.textContent = welcomeStep >= 3 ? T('welcome.finish') : T('common.next');
    if (el.welcomeSkip) el.welcomeSkip.textContent = T('welcome.skip');
  }

  function updateSettingFromControl(t) {
    var path = t.getAttribute('data-setting');
    if (!path) return;
    var parts = path.split('.');
    var val;
    if (t.type === 'checkbox') val = !!t.checked;
    else if (t.type === 'number') { val = Number(t.value); if (!isFinite(val)) return; }
    else val = t.value;
    if (path === 'journal.excludedProjects') {
      val = String(val || '').split(/[,\n，、;；]+/).map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 50);
    }
    var patch = {};
    patch[parts[0]] = {};
    if (parts.length === 3) {
      patch[parts[0]][parts[1]] = {};
      patch[parts[0]][parts[1]][parts[2]] = val;
    } else {
      patch[parts[0]][parts[1]] = val;
    }
    Promise.resolve(bridge.updateSettings(patch)).then(function (res) {
      if (res && res.ok) {
        appSettings = res.settings;
        settingsHint('已保存', 'set-ok');
        if (path === 'general.language') {
          applyI18n();
        } else if (path.indexOf('ai.') === 0) {
          refreshSettingsData().then(function () {
            if (isSettingsOpen()) renderSettingsBody();
          });
        } else if (path === 'general.autoShowOnAgent' || path === 'general.agentWatcher' || path === 'general.agentWatchCustom') {
          refreshSettingsData().then(function () {
            if (isSettingsOpen()) renderSettingsBody();
          });
        } else if (path.indexOf('agents.') === 0) {
          refreshSettingsData();
        } else if (path === 'approval.highRiskMode') {
          refreshApprovalState();
        } else if (path.indexOf('journal.') === 0) {
          refreshSettingsData().then(function () {
            if (isSettingsOpen()) renderSettingsBody();
          });
        }
      } else {
        settingsHint('保存失败，请检查输入', 'set-bad');
      }
    }).catch(function () { settingsHint('保存失败', 'set-bad'); });
  }

  function handleSettingsAction(btn) {
    var action = btn.getAttribute('data-settings-action');
    if (!action) return;
    if (action === 'reset-position') {
      Promise.resolve(bridge.resetPetPosition()).then(function (res) { toast(res ? '已把 MOMO 放回桌面右下角' : '仅 Electron 桌面版可用'); }).catch(function () {});
      return;
    }
    if (action === 'check-updates') {
      taskUpdateState = { status: 'checking' };
      if (isSettingsOpen()) renderSettingsBody();
      Promise.resolve(bridge.checkUpdates()).then(function (res) {
        taskUpdateState = (res && res.status) ? res : { status: 'error' };
        if (isSettingsOpen()) renderSettingsBody();
      }).catch(function () {
        taskUpdateState = { status: 'error' };
        if (isSettingsOpen()) renderSettingsBody();
      });
      return;
    }
    if (action === 'open-url') {
      var url = btn.getAttribute('data-url') || '';
      if (url) Promise.resolve(bridge.openExternal(url)).catch(function () {});
      return;
    }
    if (action === 'hook-install' || action === 'hook-uninstall') {
      btn.disabled = true;
      var p = action === 'hook-install' ? bridge.installApprovalHook() : bridge.uninstallApprovalHook();
      Promise.resolve(p).then(function (res) {
        if (res && res.ok) {
          hookStatus = res.status || hookStatus;
          toast(action === 'hook-install' ? '审批与启动联动已开启' : '审批与启动联动已卸载');
          settingsHint(action === 'hook-install' ? '审批与启动联动已写入 Claude 设置（已备份原文件）' : '已移除 MOMO 的 Hook 条目', 'set-ok');
        } else {
          toast('操作失败：' + ((res && res.error) || '请检查 ~/.claude/settings.json'));
          settingsHint('操作失败：' + ((res && res.error) || '未知错误'), 'set-bad');
        }
        refreshSettingsData().then(function () { if (isSettingsOpen()) renderSettingsBody(); });
      }).catch(function () { btn.disabled = false; toast('操作失败'); });
      return;
    }
    if (action === 'ai-save-key') {
      var input = D.getElementById('settingsApiKey');
      var key = input ? input.value.trim() : '';
      if (!key) { settingsHint('请先填写 API Key', 'set-bad'); return; }
      Promise.resolve(bridge.aiSetKey({ apiKey: key })).then(function (res) {
        if (res && res.ok) {
          aiState.config = res.config;
          aiState.usage = res.usage || aiState.usage;
          settingsTestInfo = '';
          renderSettingsBody();
          renderSummary();
          settingsHint('API Key 已保存（' + (res.config.secure ? '系统加密' : '本地存储') + '）', 'set-ok');
          toast('API Key 已保存');
        } else settingsHint('保存失败', 'set-bad');
      }).catch(function () { settingsHint('保存失败', 'set-bad'); });
      return;
    }
    if (action === 'ai-clear-key') {
      Promise.resolve(bridge.aiSetKey({ clear: true })).then(function (res) {
        if (res && res.ok) {
          aiState.config = res.config;
          settingsTestInfo = '';
          renderSettingsBody();
          renderSummary();
          settingsHint('已清除 API Key', 'set-ok');
        }
      }).catch(function () {});
      return;
    }
    if (action === 'ai-test') {
      var resEl = D.getElementById('aiTestResult');
      if (resEl) { resEl.textContent = '正在测试连接…'; resEl.className = 'set-note'; }
      var curCfg = (aiState && aiState.config) || {};
      // 已通过 CC Switch 自动连接时直接测试当前生效连接；否则测试表单中的手动配置
      if (curCfg.mode === 'auto' && curCfg.source === 'ccswitch') {
        Promise.resolve(bridge.aiTestConnection(null)).then(function (r) {
          if (r && r.ok) {
            settingsTestInfo = 'CC Switch 连接成功 · ' + (r.latencyMs || 0) + 'ms · 模型 ' + (r.model || '');
            if (resEl) { resEl.textContent = settingsTestInfo; resEl.className = 'set-note set-ok'; }
            settingsHint(settingsTestInfo, 'set-ok');
          } else {
            settingsTestInfo = '连接失败：' + ((r && r.error) || '未知错误');
            if (resEl) { resEl.textContent = settingsTestInfo; resEl.className = 'set-note set-bad'; }
            settingsHint(settingsTestInfo, 'set-bad');
          }
        }).catch(function () {
          settingsTestInfo = '连接失败';
          if (resEl) { resEl.textContent = settingsTestInfo; resEl.className = 'set-note set-bad'; }
        });
        return;
      }
      function valOf(path) {
        var elc = el.settingsBody.querySelector('[data-setting="' + path + '"]');
        return elc ? elc.value : undefined;
      }
      var keyEl = D.getElementById('settingsApiKey');
      var override = {
        provider: valOf('ai.provider'),
        baseUrl: valOf('ai.baseUrl'),
        model: valOf('ai.model')
      };
      if (keyEl && keyEl.value.trim()) override.apiKey = keyEl.value.trim();
      Promise.resolve(bridge.aiTestConnection(override)).then(function (r) {
        if (r && r.ok) {
          settingsTestInfo = '连接成功 · ' + (r.latencyMs || 0) + 'ms · 模型 ' + (r.model || '');
          if (resEl) { resEl.textContent = settingsTestInfo; resEl.className = 'set-note set-ok'; }
          settingsHint(settingsTestInfo, 'set-ok');
        } else {
          settingsTestInfo = '连接失败：' + ((r && r.error) || '未知错误');
          if (resEl) { resEl.textContent = settingsTestInfo; resEl.className = 'set-note set-bad'; }
          settingsHint(settingsTestInfo, 'set-bad');
        }
      }).catch(function () {
        settingsTestInfo = '连接失败';
        if (resEl) { resEl.textContent = settingsTestInfo; resEl.className = 'set-note set-bad'; }
      });
      return;
    }
    if (action === 'ai-refresh-auto') {
      btn.disabled = true;
      if (el.settingsHint) settingsHint('正在检测 CC Switch…');
      Promise.resolve(bridge.aiRefreshAuto()).then(function (res) {
        btn.disabled = false;
        if (res && res.ok) {
          aiState.config = res.config;
          aiState.usage = res.usage || aiState.usage;
          renderSettingsBody();
          var cc = res.config && res.config.ccSwitch;
          if (res.config && res.config.source === 'ccswitch') {
            settingsHint('已自动连接 CC Switch · ' + (res.config.ccSwitch ? res.config.ccSwitch.providerLabel : res.config.model), 'set-ok');
          } else if (cc && cc.installed) {
            settingsHint(cc.detail || '检测到 CC Switch，但本地代理不可达', 'set-bad');
          } else {
            settingsHint('未检测到 CC Switch，将使用手动配置', 'set-warn');
          }
        } else {
          settingsHint('检测失败，请稍后重试', 'set-bad');
        }
      }).catch(function () { btn.disabled = false; settingsHint('检测失败', 'set-bad'); });
      return;
    }
    if (action === 'agents-refresh') {
      btn.disabled = true;
      Promise.resolve(bridge.getAgentAdapters ? bridge.getAgentAdapters() : []).then(function (list) {
        agentsInfo = Array.isArray(list) ? list : [];
        btn.disabled = false;
        refreshSettingsData().then(function () {
          if (isSettingsOpen()) renderSettingsBody();
          settingsHint('已重新检测 Agent 接入状态', 'set-ok');
        });
      }).catch(function () { btn.disabled = false; settingsHint('检测失败', 'set-bad'); });
      return;
    }
    if (action === 'ai-clear-history') {
      Promise.resolve(bridge.aiClearHistory()).then(function () { toast('聊天记录已清空'); settingsHint('已清空聊天记录', 'set-ok'); }).catch(function () {});
      return;
    }
    if (action === 'ai-clear-summaries') {
      Promise.resolve(bridge.aiClearSummaries()).then(function () {
        currentSummary = null; summaryStatus = 'idle'; summaryMessage = '';
        if (aiState.lastTurn) aiState.lastTurn.summary = null;
        renderSummary();
        renderSettingsBody();
        toast('总结缓存已清空');
      }).catch(function () {});
      return;
    }
    if (action === 'alert-test') {
      var rule = btn.getAttribute('data-rule') || 'cpu';
      Promise.resolve(bridge.alertsTest(rule)).then(function (res) {
        if (res && res.state) { alertsState = res.state; renderAlerts(res.state); }
        toast('已触发一次测试告警并同步到桌宠');
        settingsHint('测试告警已触发，6 秒后自动消失', 'set-ok');
      }).catch(function () {});
      return;
    }
    if (action === 'focus-reset') {
      Promise.resolve(bridge.focusCommand({ action: 'reset' })).then(function (res) {
        if (res && res.state) { focusState = res.state; renderFocus(res.state); }
        toast('专注计时已重置');
      }).catch(function () {});
      return;
    }
    if (action === 'journal-clear') {
      if (Date.now() >= journalClearArmUntil) {
        journalClearArmUntil = Date.now() + 3500;
        renderSettingsBody();
        settingsHint(T('journal.settings.clearConfirm'), 'set-warn');
        return;
      }
      journalClearArmUntil = 0;
      Promise.resolve(bridge.journalClear()).then(function (res) {
        if (res && res.ok) {
          settingsHint(T('journal.settings.cleared'), 'set-ok');
          toast(T('journal.settings.cleared'));
          return refreshSettingsData();
        }
      }).catch(function () {}).then(function () {
        if (isSettingsOpen()) renderSettingsBody();
        if (window.MomoJournal && window.MomoJournal.isOpen()) window.MomoJournal.reload();
      });
      return;
    }
    if (action === 'journal-open-dir') {
      Promise.resolve(bridge.journalOpenDataDir()).then(function (res) {
        if (res && !res.ok && res.error) settingsHint(res.error, 'set-bad');
      }).catch(function () {});
      return;
    }
    if (action === 'journal-unignore') {
      var jkey = btn.getAttribute('data-key') || '';
      var cur = (journalSettings && journalSettings.settings && journalSettings.settings.ignoredSessions) || [];
      var next = cur.filter(function (k) { return k !== jkey; });
      Promise.resolve(bridge.journalUpdateSettings({ ignoredSessions: next })).then(function (res) {
        if (res && res.ok && res.view) journalSettings = res.view;
        else if (journalSettings && journalSettings.settings) journalSettings.settings.ignoredSessions = next;
        settingsHint(T('journal.settings.saved'), 'set-ok');
        if (isSettingsOpen()) renderSettingsBody();
        if (window.MomoJournal && window.MomoJournal.isOpen()) window.MomoJournal.reload();
      }).catch(function () {});
      return;
    }
    if (action === 'copy-token') {
      var tok = (bridgeInfo && bridgeInfo.token) || '';
      copyText(tok).then(function (ok) { settingsHint(ok ? 'Token 已复制' : '复制失败，请手动选中复制', ok ? 'set-ok' : 'set-bad'); });
      return;
    }
    if (action === 'regen-token') {
      Promise.resolve(bridge.regenerateBridgeToken()).then(function (res) {
        if (res && res.token) {
          if (!bridgeInfo) bridgeInfo = {};
          bridgeInfo.token = res.token;
          renderSettingsBody();
          settingsHint('Token 已重置，Hook 下次调用会自动使用新 Token', 'set-ok');
          toast('桥接 Token 已重置');
        }
      }).catch(function () {});
      return;
    }
    if (action === 'reset-section') {
      var section = btn.getAttribute('data-section') || settingsTab;
      Promise.resolve(bridge.resetSettings(section)).then(function (res) {
        if (res && res.ok) {
          appSettings = res.settings;
          refreshSettingsData().then(function () { renderSettingsBody(); });
          settingsHint('已恢复本页默认设置', 'set-ok');
          toast('已恢复默认设置');
        }
      }).catch(function () {});
      return;
    }
    if (action === 'reset-all') {
      Promise.resolve(bridge.resetSettings(null)).then(function (res) {
        if (res && res.ok) {
          appSettings = res.settings;
          refreshSettingsData().then(function () { renderSettingsBody(); });
          settingsHint('已恢复全部默认设置', 'set-ok');
          toast('已恢复全部默认设置');
        }
      }).catch(function () {});
    }
  }

  function setRailTab(tab, opts) {
    opts = opts || {};
    if (['pet', 'pc', 'connect'].indexOf(tab) < 0) tab = 'pet';
    railTab = tab;
    if (el.railTabs) {
      el.railTabs.querySelectorAll('[data-rail-tab]').forEach(function (b) {
        var on = b.getAttribute('data-rail-tab') === tab;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
    D.querySelectorAll('.rail-pane').forEach(function (p) {
      p.hidden = p.getAttribute('data-rail-pane') !== tab;
    });
    if (!opts.initial) {
      try { localStorage.setItem('momo-rail-tab', tab); } catch (e) { /* ignore */ }
    }
  }

  function updateWindowMaximized(maximized) {
    if (!el.winMax) return;
    var label = maximized ? '还原' : '最大化';
    el.winMax.title = label;
    el.winMax.setAttribute('aria-label', label);
    if (el.winMaxIcon) setIcon(el.winMaxIcon, maximized ? 'restore' : 'square');
  }

  function setView(view, opts) {
    opts = opts || {};
    var next = view === 'journal' ? 'journal' : 'task';
    currentView = next;
    var ws = D.querySelector('.workspace');
    var jv = D.getElementById('journalView');
    if (ws) ws.hidden = next === 'journal';
    if (jv) jv.hidden = next !== 'journal';
    var sw = D.getElementById('viewSwitch');
    if (sw) {
      sw.querySelectorAll('.vs-btn').forEach(function (b) {
        var on = b.getAttribute('data-view') === next;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
    if (!opts.initial) {
      try { localStorage.setItem('momo-task-view', next); } catch (e) { /* ignore */ }
    }
    if (next === 'journal') {
      if (window.MomoJournal) window.MomoJournal.open({ range: opts.range || '' });
    } else if (window.MomoJournal) {
      window.MomoJournal.close();
    }
  }

  function bindEvents() {
    if (el.btnCharacters) el.btnCharacters.addEventListener('click', openCharacterModal);
    var viewSwitch = D.getElementById('viewSwitch');
    if (viewSwitch) {
      viewSwitch.addEventListener('click', function (e) {
        var b = e.target.closest('[data-view]');
        if (!b) return;
        setView(b.getAttribute('data-view'));
      });
    }
    // 自定义窗口控制（最小化 / 最大化 / 关闭，仅 Electron 显示）
    if (isElectron) {
      if (el.winMin) el.winMin.addEventListener('click', function () { bridge.windowControl('minimize'); });
      if (el.winMax) el.winMax.addEventListener('click', function () { bridge.windowControl('maximize'); });
      if (el.winClose) el.winClose.addEventListener('click', function () { bridge.windowControl('close'); });
      if (el.winMax) {
        var syncWinState = function (st) { if (st) updateWindowMaximized(!!st.maximized); };
        if (bridge.getWindowState) Promise.resolve(bridge.getWindowState()).then(syncWinState).catch(function () {});
        if (bridge.onWindowState) bridge.onWindowState(syncWinState);
      }
    }
    // 右栏标签（桌宠 / 电脑 / 接入）
    if (el.railTabs) {
      el.railTabs.addEventListener('click', function (e) {
        var b = e.target.closest('[data-rail-tab]');
        if (!b) return;
        setRailTab(b.getAttribute('data-rail-tab'));
      });
    }
    try {
      var savedRail = localStorage.getItem('momo-rail-tab');
      if (savedRail && ['pet', 'pc', 'connect'].indexOf(savedRail) >= 0) setRailTab(savedRail, { initial: true });
      else setRailTab('pet', { initial: true });
    } catch (e) { setRailTab('pet', { initial: true }); }
    if (el.btnHelp) {
      el.btnHelp.addEventListener('click', function () {
        if (currentView !== 'task') setView('task');
        setRailTab('connect');
        toast('已在右侧打开「接入」说明');
      });
    }
    if (el.heroIdleJournal) el.heroIdleJournal.addEventListener('click', function () { setView('journal'); });
    if (el.heroIdleConnect) el.heroIdleConnect.addEventListener('click', function () { setRailTab('connect'); });
    if (el.heroIdleNew) el.heroIdleNew.addEventListener('click', function () { openComposer(); });

    // 设置中心
    if (el.btnSettings) el.btnSettings.addEventListener('click', function () { openSettings('general'); });
    if (el.settingsClose) el.settingsClose.addEventListener('click', closeSettings);
    if (el.settingsModal) {
      el.settingsModal.addEventListener('pointerdown', function (e) { if (e.target === el.settingsModal) closeSettings(); });
    }
    if (el.settingsNav) {
      el.settingsNav.addEventListener('click', function (e) {
        var b = e.target.closest('[data-settings-tab]');
        if (!b) return;
        settingsTab = b.getAttribute('data-settings-tab') || 'general';
        settingsHint('');
        renderSettingsNav();
        renderSettingsBody();
      });
    }
    if (el.settingsBody) {
      el.settingsBody.addEventListener('change', function (e) {
        var t = e.target.closest('[data-setting]');
        if (t) updateSettingFromControl(t);
      });
      el.settingsBody.addEventListener('click', function (e) {
        var b = e.target.closest('[data-settings-action]');
        if (!b) return;
        handleSettingsAction(b);
      });
    }

    // 首次启动引导
    if (el.welcomeModal) {
      el.welcomeModal.addEventListener('pointerdown', function (e) { if (e.target === el.welcomeModal) closeWelcome(true); });
      if (el.welcomeClose) el.welcomeClose.addEventListener('click', function () { closeWelcome(true); });
      if (el.welcomeSkip) el.welcomeSkip.addEventListener('click', function () { closeWelcome(true); });
      if (el.welcomeBack) el.welcomeBack.addEventListener('click', function () { if (welcomeStep > 1) { welcomeStep--; renderWelcome(); } });
      if (el.welcomeNext) el.welcomeNext.addEventListener('click', function () {
        if (welcomeStep < 3) {
          welcomeStep++;
          renderWelcome();
          if (welcomeStep === 2 && !welcomeDiagnostics && !welcomeDiagnosing) loadWelcomeDiagnostics();
          return;
        }
        closeWelcome(true);
      });
    }
    if (el.welcomeBody) {
      el.welcomeBody.addEventListener('click', function (e) {
        var b = e.target.closest('[data-welcome-action]');
        if (!b) return;
        var act = b.getAttribute('data-welcome-action');
        if (act === 'choose-char') {
          var cid = b.getAttribute('data-char-id');
          var c = (characterList || []).filter(function (x) { return x.id === cid; })[0];
          if (!c) return;
          var skinId = (c.active && c.skinId) || (c.skins && c.skins[0] && c.skins[0].id) || 'default';
          Promise.resolve(bridge.applyCharacter(cid, skinId)).then(function (res) {
            if (res && res.ok && res.payload) applyCharacterVisual(res.payload);
            return bridge.listCharacters ? bridge.listCharacters() : characterList;
          }).then(function (list) {
            if (Array.isArray(list)) characterList = list;
            if (isWelcomeOpen()) renderWelcome();
          }).catch(function () {});
        } else if (act === 'install-hook') {
          welcomeHookBusy = true;
          renderWelcome();
          Promise.resolve(bridge.installApprovalHook()).then(function () {
            welcomeHookBusy = false;
            return bridge.diagnose();
          }).then(function (res) {
            if (res) welcomeDiagnostics = res;
            if (isWelcomeOpen()) renderWelcome();
          }).catch(function () { welcomeHookBusy = false; if (isWelcomeOpen()) renderWelcome(); });
        } else if (act === 'recheck') {
          welcomeDiagnostics = null;
          loadWelcomeDiagnostics();
        } else if (act === 'open-repo') {
          Promise.resolve(bridge.openExternal('https://github.com/Tiom516/momo-desktop-pet')).catch(function () {});
        }
      });
      el.welcomeBody.addEventListener('change', function (e) {
        var t = e.target.closest('[data-welcome-action="toggle-startup"]');
        if (!t) return;
        var checked = !!t.checked;
        Promise.resolve(bridge.updateSettings({ general: { agentWatcher: checked, autoShowOnAgent: checked } })).then(function (res) {
          if (res && res.ok) appSettings = res.settings;
          welcomeDiagnostics = null;
          return bridge.diagnose();
        }).then(function (res) {
          if (res) welcomeDiagnostics = res;
          if (isWelcomeOpen()) renderWelcome();
        }).catch(function () {});
      });
    }

    // 审批中心
    if (el.approvalCenter) {
      el.approvalCenter.addEventListener('click', function (e) {
        var b = e.target.closest('[data-approval-action]');
        if (!b) return;
        var action = b.getAttribute('data-approval-action');
        var id = b.getAttribute('data-approval-id') || '';
        if (action === 'open') {
          var key = b.getAttribute('data-session-key') || '';
          if (!key) { toast('没有可聚焦的会话窗口'); return; }
          Promise.resolve(bridge.focusSession(key)).then(function (res) {
            if (res && res.ok) toast('已切换到对应窗口');
            else toast('未找到对应窗口，请手动切换');
          }).catch(function () { toast('未找到对应窗口，请手动切换'); });
          return;
        }
        if (!id) return;
        if (action === 'allow') {
          var risk = b.getAttribute('data-risk') || '';
          var confirming = approvalConfirmUntil[id] > Date.now();
          if (risk === 'high' && !confirming) {
            approvalConfirmUntil[id] = Date.now() + 3500;
            renderApprovalCenter();
            toast('高风险操作，请再次点击确认允许');
            return;
          }
          decideApprovalTask(id, 'allow', risk === 'high' && confirming);
        } else if (action === 'deny') {
          decideApprovalTask(id, 'deny', false);
        }
      });
    }

    // AI 总结
    if (el.summaryRegen) {
      el.summaryRegen.addEventListener('click', function () {
        if (!isElectron) { toast('浏览器演示模式不支持 AI 总结'); return; }
        var cfg = aiState && aiState.config;
        if (!cfg || !cfg.enabled || !cfg.configured) {
          toast('请先在「设置 → AI 助手」中配置并启用 AI 模型');
          openSettings('ai');
          return;
        }
        summaryStatus = 'loading';
        summaryMessage = '';
        renderSummary();
        Promise.resolve(bridge.aiSummarize()).then(function (res) {
          if (res && res.ok && res.summary) {
            summaryStatus = 'done';
            currentSummary = res.summary;
            renderSummary();
            refreshSettingsData();
          } else if (res && !res.ok) {
            if (res.code === 'IN_FLIGHT') return;
            summaryStatus = 'error';
            summaryMessage = res.message || '生成总结失败';
            renderSummary();
            toast(summaryMessage);
          }
          renderSummary();
        }).catch(function () {
          summaryStatus = 'error';
          summaryMessage = '生成总结失败，请稍后重试';
          renderSummary();
        });
      });
    }
    if (el.summaryCopy) {
      el.summaryCopy.addEventListener('click', function () {
        if (!currentSummary) return;
        copyText(summaryPlainText(currentSummary)).then(function (ok) {
          toast(ok ? '总结已复制' : '复制失败，请手动选中复制');
        });
      });
    }

    // 专注计时卡片
    if (el.focusToggle) el.focusToggle.addEventListener('click', function () {
      if (!focusState) return;
      sendFocusCmd({ action: focusState.status === 'running' ? 'pause' : (focusState.status === 'paused' ? 'resume' : 'start') });
    });
    if (el.focusSkip) el.focusSkip.addEventListener('click', function () { sendFocusCmd({ action: 'skip' }); });
    if (el.focusReset) el.focusReset.addEventListener('click', function () { sendFocusCmd({ action: 'reset' }); });
    if (el.focusCard) {
      el.focusCard.addEventListener('click', function (e) {
        var b = e.target.closest('[data-focus-mode]');
        if (!b) return;
        var mode = b.getAttribute('data-focus-mode');
        if (mode && mode !== (focusState && focusState.mode)) sendFocusCmd({ action: 'set-mode', mode: mode, start: false });
      });
    }

    // 健康告警操作
    if (el.healthAlerts) {
      el.healthAlerts.addEventListener('click', function (e) {
        var b = e.target.closest('[data-alert-action]');
        if (!b) return;
        var action = b.getAttribute('data-alert-action');
        var rule = b.getAttribute('data-rule') || '';
        var p = action === 'snooze' ? bridge.alertsSnooze(rule) : bridge.alertsDismiss(rule);
        Promise.resolve(p).then(function (res) {
          if (res && res.state) { alertsState = res.state; renderAlerts(res.state); }
          toast(action === 'snooze' ? '已稍后提醒' : '已忽略该提示');
        }).catch(function () {});
      });
    }

    if (el.charClose) el.charClose.addEventListener('click', closeCharacterModal);
    if (el.charModal) {
      el.charModal.addEventListener('pointerdown', function (e) { if (e.target === el.charModal) closeCharacterModal(); });
    }
    if (el.charGrid) {
      el.charGrid.addEventListener('click', function (e) {
        var skinBtn = e.target.closest('[data-skin-id]');
        if (skinBtn) {
          applyCharChoice(skinBtn.getAttribute('data-char-id'), skinBtn.getAttribute('data-skin-id'));
          return;
        }
        var applyBtn = e.target.closest('[data-apply-char]');
        if (applyBtn) {
          var cid = applyBtn.getAttribute('data-apply-char');
          var current = characterList.filter(function (c) { return c.id === cid; })[0];
          applyCharChoice(cid, current ? current.skinId : 'default');
          return;
        }
        var delBtn = e.target.closest('[data-delete-char]');
        if (delBtn) {
          var did = delBtn.getAttribute('data-delete-char');
          Promise.resolve(bridge.deleteCharacter(did)).then(function (res) {
            if (res && res.ok) {
              if (res.payload) applyCharacterVisual(res.payload);
              refreshCharacters();
              toast('已删除自定义角色');
            } else toast('删除失败：' + ((res && res.error) || '未知错误'));
          }).catch(function () { toast('删除失败'); });
        }
      });
    }
    if (el.charFile) {
      el.charFile.addEventListener('change', function () {
        var f = el.charFile.files && el.charFile.files[0];
        if (!f) return;
        if (f.size > 12 * 1024 * 1024) { setText(el.charHint, '图片超过 12MB，请压缩后再试'); charPendingDataUrl = null; return; }
        var reader = new FileReader();
        reader.onload = function () {
          charPendingDataUrl = String(reader.result || '');
          if (el.charName && !el.charName.value.trim()) el.charName.value = (f.name || '我的角色').replace(/\.[^.]+$/, '').slice(0, 16);
          setText(el.charHint, '已选择图片：' + f.name + '（点击「创建并使用」）');
        };
        reader.readAsDataURL(f);
      });
    }
    if (el.charCreateBtn) {
      el.charCreateBtn.addEventListener('click', function () {
        if (!charPendingDataUrl) { setText(el.charHint, '请先选择一张角色立绘图片（PNG/JPEG/WebP）'); return; }
        var name = (el.charName && el.charName.value.trim()) || '我的角色';
        setText(el.charHint, '正在创建…');
        Promise.resolve(bridge.createCharacter({ name: name, dataUrl: charPendingDataUrl })).then(function (res) {
          if (res && res.ok) {
            if (res.payload) applyCharacterVisual(res.payload);
            charPendingDataUrl = null;
            if (el.charFile) el.charFile.value = '';
            refreshCharacters();
            setText(el.charHint, '创建成功！已切换为新角色');
            toast('已创建并使用自定义角色：' + name);
          } else {
            setText(el.charHint, '创建失败：' + ((res && res.error) || '未知错误'));
          }
        }).catch(function () { setText(el.charHint, '创建失败'); });
      });
    }
    // 暂停 / 继续
    el.btnPause.addEventListener('click', function () {
      if (!currentState) return;
      if (currentState.status === 'working') dispatchCommand({ type: 'pause' });
      else if (currentState.status === 'paused') dispatchCommand({ type: 'resume' });
    });

    // 重新演示 / 改为演示任务
    el.btnRestart.addEventListener('click', function () {
      if (!currentState || !currentState.taskId) return;
      dispatchCommand({ type: 'restart' });
      toast(currentState.source === 'external' ? '已切换为演示任务，MOMO 会从头开始推进～' : '已重新开始，MOMO 会从第一步再来一遍～');
    });

    // 任务队列切换
    el.taskList.addEventListener('click', function (e) {
      var btn = e.target.closest('.task-item');
      if (!btn) return;
      var sk = btn.getAttribute('data-session-key');
      if (sk) {
        Promise.resolve(bridge.pinSession(sk)).then(function (state) {
          if (state) applyState(state);
          var nm = btn.querySelector('strong');
          toast('已切换跟随：' + (nm ? nm.textContent : '会话'));
        }).catch(function () { toast('切换失败'); });
        return;
      }
      var id = btn.getAttribute('data-task');
      if (!id) return;
      if (currentState && id === currentState.taskId) {
        toast('这就是 MOMO 正在推进的任务哦～');
        return;
      }
      var preset = PRESETS.filter(function (t) { return t.id === id; })[0];
      if (!preset) return;
      dispatchCommand({ type: 'start-task', taskId: id });
      toast('已把「' + preset.shortTitle + '」交给 MOMO');
    });

    // 新建任务
    el.btnNewTask.addEventListener('click', openComposer);
    el.composerClose.addEventListener('click', closeComposer);
    el.composerCancel.addEventListener('click', closeComposer);
    el.composerSubmit.addEventListener('click', submitComposer);
    el.composerLayer.addEventListener('pointerdown', function (e) {
      if (e.target === el.composerLayer) closeComposer();
    });
    el.customTitle.addEventListener('input', function () {
      el.customTitle.classList.remove('is-error');
      if (!el.customTitle.value.trim()) el.customTitle.placeholder = '例如：整理本周客户访谈纪要';
    });
    el.customTitle.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitComposer(); }
    });
    D.querySelectorAll('.quick-titles [data-fill]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        el.customTitle.value = btn.getAttribute('data-fill');
        el.customTitle.classList.remove('is-error');
        el.customTitle.focus();
      });
    });
    D.querySelectorAll('.preset-pick [data-preset]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-preset');
        var preset = PRESETS.filter(function (t) { return t.id === id; })[0];
        if (!preset) return;
        closeComposer();
        dispatchCommand({ type: 'start-task', taskId: id });
        toast('已把「' + preset.shortTitle + '」交给 MOMO');
      });
    });

    // 交付物预览
    function outcomeClick() {
      if (!currentState || !currentState.taskId) return;
      if (currentState.source === 'claude') {
        toast(currentState.outputs && currentState.outputs.length
          ? '这些是当前 Agent 本次会话中写入或编辑过的文件，实时同步自会话记录'
          : '本次会话暂时还没有文件写入记录');
        return;
      }
      if (currentState.status === 'done') toast('交付物已经整整齐齐生成好啦（演示模式用预览卡片呈现）');
      else toast('还在认真整理中，完成后再来看看吧～');
    }
    el.deliverablePreview.addEventListener('click', outcomeClick);
    el.deliverablePreview.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); outcomeClick(); }
    });

    // 返回 / 打开桌宠
    el.btnBackDesktop.addEventListener('click', function () {
      if (embedded) {
        window.parent.postMessage({ type: 'momo:close-workspace' }, '*');
      } else if (!isElectron) {
        window.location.href = '../pet/index.html';
      }
    });

    // 复制接入示例
    el.btnCopyApi.addEventListener('click', function () {
      copyText(API_TEXT).then(function (ok) {
        if (!ok) { toast('复制失败，请手动选中代码复制～'); return; }
        clearTimeout(copyTimer);
        setText(el.copyLabel, '已复制');
        el.btnCopyApi.classList.add('is-copied');
        toast('调用示例已复制，去终端里试试吧～');
        copyTimer = setTimeout(function () {
          setText(el.copyLabel, '复制');
          el.btnCopyApi.classList.remove('is-copied');
        }, 1800);
      });
    });

    // 键盘
    window.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === '1' || e.key === '2')) {
        if (isSettingsOpen() || isWelcomeOpen()) return;
        e.preventDefault();
        setView(e.key === '1' ? 'task' : 'journal');
        return;
      }
      if (e.key === 'Escape') {
        if (isWelcomeOpen()) { closeWelcome(true); return; }
        if (el.settingsModal && !el.settingsModal.hidden) { closeSettings(); return; }
        if (!el.composerLayer.hidden) closeComposer();
      }
    });
    // 供手账等模块主动打开设置中心（如「打开手账设置」）
    window.MomoTaskOpenSettings = function (tab) { openSettings(tab || 'general'); };
  }

  function init() {
    mountIcons(D);
    updateGreeting();
    function syncDocVisibility() {
      D.documentElement.classList.toggle('is-doc-hidden', !!D.hidden);
    }
    D.addEventListener('visibilitychange', syncDocVisibility);
    syncDocVisibility();
    el.apiCode.textContent = API_TEXT;
    el.backLabel.textContent = embedded ? '回到桌面' : '打开桌宠';
    el.backLabel.parentElement.setAttribute('title', embedded ? '关闭任务台，回到桌面上的 MOMO' : '打开 MOMO 桌宠');
    el.tbDot.style.background = '#ff7fae';
    bindEvents();
    if (isElectron) {
      if (el.btnNewTask) el.btnNewTask.hidden = true;
      var crumb = D.querySelector('.tb-crumb');
      if (crumb) crumb.textContent = '实时工作台';
    }

    // 多会话列表
    if (bridge.onSessionsUpdate) {
      bridge.onSessionsUpdate(function (sessions) {
        if (!Array.isArray(sessions)) return;
        currentSessions = sessions;
        if (currentState) renderTaskList(currentState);
      });
    }
    if (bridge.getSessions) {
      Promise.resolve(bridge.getSessions()).then(function (sessions) {
        if (Array.isArray(sessions)) {
          currentSessions = sessions;
          if (currentState) renderTaskList(currentState);
        }
      }).catch(function () { /* ignore */ });
    }
    // 角色与皮肤
    if (bridge.onCharacterUpdate) bridge.onCharacterUpdate(applyCharacterVisual);
    if (bridge.getCharacter) {
      Promise.resolve(bridge.getCharacter()).then(function (payload) {
        if (payload) applyCharacterVisual(payload);
      }).catch(function () { /* ignore */ });
    }
    var initView = 'task';
    if (params.get('view') === 'journal') initView = 'journal';
    else if (!params.get('panel') && params.get('compose') !== '1') {
      try { if (localStorage.getItem('momo-task-view') === 'journal') initView = 'journal'; } catch (e) { /* ignore */ }
    }
    if (initView === 'journal') setTimeout(function () { setView('journal', { range: params.get('range') || '', initial: true }); }, 0);
    if (params.get('panel') === 'characters') {
      setTimeout(openCharacterModal, 420);
    } else if (params.get('panel') === 'settings') {
      setTimeout(function () { openSettings('general'); }, 420);
    } else if (params.get('panel') === 'welcome') {
      setTimeout(openWelcome, 420);
    }
    if (isElectron && window.petAPI && window.petAPI.getMeta) {
      Promise.resolve(window.petAPI.getMeta()).then(function (m) {
        window.__momoMeta = m || {};
        if (isSettingsOpen() && settingsTab === 'general') renderSettingsBody();
      }).catch(function () {});
    }
    if (isElectron && bridge.getUpdateState) {
      Promise.resolve(bridge.getUpdateState()).then(function (us) {
        if (us && us.status) {
          taskUpdateState = us;
          if (isSettingsOpen() && settingsTab === 'general') renderSettingsBody();
        }
      }).catch(function () {});
    }

    // v2.2 审批 / 专注 / 告警 / AI / 设置
    if (isElectron) {
      if (bridge.onSettingsUpdate) {
        bridge.onSettingsUpdate(function (next) {
          if (!next) return;
          var prevLang = appSettings && appSettings.general && appSettings.general.language;
          appSettings = next;
          var nextLang = next.general && next.general.language;
          if (nextLang && nextLang !== prevLang) applyI18n();
          if (!isSettingsOpen()) renderSummary();
        });
      }
      if (bridge.onApprovalUpdate) {
        bridge.onApprovalUpdate(function (st) {
          if (!st) return;
          approvalState = st;
          renderApprovalCenter();
        });
      }
      if (bridge.onFocusUpdate) bridge.onFocusUpdate(renderFocus);
      if (bridge.onAlertsUpdate) bridge.onAlertsUpdate(renderAlerts);
      if (bridge.onAiConfigUpdate) {
        bridge.onAiConfigUpdate(function (payload) {
          if (!payload || !payload.config) return;
          aiState.config = payload.config;
          if (payload.usage) aiState.usage = payload.usage;
          if (!isSettingsOpen()) renderSummary();
        });
      }
      if (bridge.onSummaryUpdate) {
        bridge.onSummaryUpdate(function (payload) {
          if (!payload) return;
          if (payload.status === 'cleared') {
            currentSummary = null; summaryStatus = 'idle'; summaryMessage = '';
          } else if (payload.status === 'loading') {
            summaryStatus = 'loading'; summaryMessage = '';
          } else if (payload.status === 'done') {
            summaryStatus = 'done'; currentSummary = payload.summary || null; summaryMessage = '';
          } else if (payload.status === 'error') {
            summaryStatus = 'error'; summaryMessage = payload.message || '生成总结失败';
          } else if (payload.status === 'idle') {
            summaryStatus = currentSummary ? 'done' : 'idle';
          }
          if (!isSettingsOpen()) {
            renderSummary();
            if (payload.status === 'done' || payload.status === 'error' || payload.status === 'cleared') {
              refreshSettingsData();
            }
          }
        });
      }
      Promise.all([
        bridge.getSettings ? Promise.resolve(bridge.getSettings()).then(function (s) { if (s) appSettings = s; }).catch(function () {}) : Promise.resolve(),
        bridge.getFocusState ? Promise.resolve(bridge.getFocusState()).then(function (st) { renderFocus(st || null); }).catch(function () {}) : Promise.resolve(),
        bridge.getAlertsState ? Promise.resolve(bridge.getAlertsState()).then(function (st) { renderAlerts(st || null); }).catch(function () {}) : Promise.resolve(),
        bridge.getApprovalState ? Promise.resolve(bridge.getApprovalState()).then(function (st) { if (st) { approvalState = st; renderApprovalCenter(); } }).catch(function () {}) : Promise.resolve(),
        bridge.aiGetState ? Promise.resolve(bridge.aiGetState()).then(function (r) {
          if (!r) return;
          aiState = r;
          if (r.lastTurn && r.lastTurn.summary) {
            currentSummary = r.lastTurn.summary;
            summaryStatus = 'done';
          }
          if (r.latestEvent && r.latestEvent.status === 'loading') {
            summaryStatus = 'loading';
          } else if (r.latestEvent && r.latestEvent.status === 'error') {
            summaryStatus = 'error'; summaryMessage = r.latestEvent.message || '生成总结失败';
          }
        }).catch(function () {}) : Promise.resolve()
      ]).then(function () {
        applyI18n();
        renderSummary();
        if (params.get('panel') === 'settings') refreshSettingsData().then(function () { if (el.settingsModal && !el.settingsModal.hidden) renderSettingsBody(); });
      });
    } else {
      renderSummary();
      if (el.focusCard) el.focusCard.hidden = true;
      if (el.approvalCenter) el.approvalCenter.hidden = true;
    }

    if (bridge.onSystemState) bridge.onSystemState(renderSystemHealth);
    if (bridge.getSystemState) {
      Promise.resolve(bridge.getSystemState()).then(function (sys) {
        renderSystemHealth(sys || null);
      }).catch(function () { renderSystemHealth(null); });
    } else {
      renderSystemHealth(null);
    }

    bridge.onTask(function (state) {
      if (localEngine) return;
      if (state && typeof state === 'object') applyState(state);
    });

    bridge.onTaskCommand(function (cmd) {
      if (!cmd || typeof cmd !== 'object') return;
      if (cmd.type === 'open-composer') {
        openComposer();
      } else if (cmd.type === 'open-panel' && cmd.panel === 'characters') {
        openCharacterModal();
      } else if (cmd.type === 'open-panel' && cmd.panel === 'settings') {
        openSettings('general');
      } else if (cmd.type === 'open-panel' && cmd.panel === 'welcome') {
        openWelcome();
      } else if (cmd.type === 'open-view') {
        setView(cmd.view === 'journal' ? 'journal' : 'task', { range: cmd.range || '' });
      } else if (cmd.type === 'external-notice') {
        var now = Date.now();
        if (now - lastNoticeAt > 5000) {
          lastNoticeAt = now;
          var p = cmd.payload || {};
          var pct = p.progress != null ? ' · ' + Math.round(Number(p.progress) || 0) + '%' : '';
          toast('已收到外部任务进度' + pct);
        }
      }
    });

    if (localStandalone) {
      startLocalEngine(31);
    } else {
      bridge.getState().then(function (state) {
        if (localEngine) return;
        if (state && typeof state === 'object') {
          if (state.taskId || state.status === 'idle') applyState(state);
        }
      }).catch(function () { /* ignore */ });

      fallbackTimer = setTimeout(function () {
        if (!currentState) startLocalEngine(31);
      }, 1000);
    }

    if (params.get('compose') === '1' && !isElectron) {
      setTimeout(openComposer, 480);
    }
  }

  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', init);
  else init();
})();
