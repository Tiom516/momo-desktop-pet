/* ==========================================================================
   MOMO 桌宠 · 交互主逻辑
   - 左键：小表情互动（6 种心情轮换）
   - 右键：互动动作面板（摸摸头 / 投喂糖果 / 聊聊天 / 跳支舞 / 打盹 / 打气）
   - 头顶任务胶囊：实时展示任务阶段与进度，点击跳回任务台
   - 任务引擎：每 150ms 推进一次，并同步给 Electron 任务窗口 / 浏览器任务台 iframe
   ========================================================================== */
(function () {
  'use strict';

  var D = document;
  var $ = function (sel) { return D.querySelector(sel); };
  var Icons = window.MomoIcons;
  var TaskNS = window.MomoTask;
  var bridge = window.PetBridge;
  var isElectron = bridge.isElectron;

  var el = {
    petShell: $('#petShell'),
    petWorld: $('#petWorld'),
    taskAnchor: $('#taskAnchor'),
    taskPill: $('#taskPill'),
    taskPhase: $('#taskPhase'),
    taskPct: $('#taskPct'),
    taskTitle: $('#taskTitle'),
    taskGo: $('#taskGo'),
    taskFill: $('#taskFill'),
    taskSpark: $('#taskSpark'),
    taskDot: $('.tp-dot'),
    taskLive: $('.tp-live'),
    taskMain: $('.tp-main'),
    approvalBar: $('#approvalBar'),
    approvalText: $('#approvalText'),
    approvalRisk: $('#approvalRisk'),
    approvalDetail: $('#approvalDetail'),
    approvalOpen: $('#approvalOpen'),
    approvalActions: $('#approvalActions'),
    approvalAllow: $('#approvalAllow'),
    approvalDeny: $('#approvalDeny'),
    focusChip: $('#focusChip'),
    focusChipText: $('#focusChipText'),
    focusChipIcon: $('#focusChipIcon'),
    focusRingArc: $('#focusRingArc'),
    ctxFocus: $('#ctxFocus'),
    ctxFocusKicker: $('#ctxFocusKicker'),
    ctxFocusTitle: $('#ctxFocusTitle'),
    ctxFocusToday: $('#ctxFocusToday'),
    ctxFocusToggle: $('#ctxFocusToggle'),
    chipSettings: $('#chipSettings'),
    chatStop: $('#chatStop'),
    chatAiBadge: $('#chatAiBadge'),
    petSprite: $('#petSprite'),
    sheen: $('.sheen'),
    faceLayer: $('.face-layer'),
    patchLeft: $('.patch-left'),
    patchRight: $('.patch-right'),
    mouthPatch: $('.mouth-patch'),
    blushLeft: $('.blush-left'),
    blushRight: $('.blush-right'),
    idlePill: $('#idlePill'),
    idlePillText: $('#idlePillText'),
    bubble: $('#bubble'),
    bubbleText: $('#bubbleText'),
    stage: $('#stage'),
    petFloat: $('#petFloat'),
    petTilt: $('#petTilt'),
    petMotion: $('#petMotion'),
    rigLayer: $('#rigLayer'),
    petHit: $('#petHit'),
    particles: $('#particles'),
    floorRing: $('#floorRing'),
    floorRingArc: $('#floorRingArc'),
    floorRingScan: $('#floorRingScan'),
    motes: [],
    abIco: null,
    petHint: $('#petHint'),
    petResize: $('#petResize'),
    resizeBadge: $('#resizeBadge'),
    ctxMenu: $('#ctxMenu'),
    ctxTask: $('#ctxTask'),
    ctxJournal: $('#ctxJournal'),
    ctxSkinsWrap: $('#ctxSkinsWrap'),
    ctxSkinMore: $('#ctxSkinMore'),
    ctxSkinCurrent: $('#ctxSkinCurrent'),
    ctxSkins: $('#ctxSkins'),
    ctxTaskIcon: $('#ctxTaskIcon'),
    ctxTaskKicker: $('#ctxTaskKicker'),
    ctxTaskTitle: $('#ctxTaskTitle'),
    napIcon: $('#napIcon'),
    napLabel: $('#napLabel'),
    chipPin: $('#chipPin'),
    chipPinIcon: $('#chipPinIcon'),
    chipPinLabel: $('#chipPinLabel'),
    chipMute: $('#chipMute'),
    chipMuteIcon: $('#chipMuteIcon'),
    chipMuteLabel: $('#chipMuteLabel'),
    chipExit: $('#chipExit'),
    chatPanel: $('#chatPanel'),
    chatMsgs: $('#chatMsgs'),
    chatQuick: $('#chatQuick'),
    chatForm: $('#chatForm'),
    chatInput: $('#chatInput'),
    chatClose: $('#chatClose'),
    miniToast: $('#miniToast'),
    workspaceOverlay: $('#workspaceOverlay'),
    workspaceFrame: $('#workspaceFrame'),
    deskClock: $('#deskClock'),
    deskDate: $('#deskDate'),
    deskTaskApp: $('#deskTaskApp')
  };

  /* ------------------------------ 小工具 ------------------------------ */

  var COLORS = {
    pink: '#ff7fae', rose: '#ff5c93', sky: '#69b1ff', yellow: '#ffc94d',
    lilac: '#b49bff', mint: '#6fd9b3', orange: '#ffab6e', cream: '#fff1d6'
  };
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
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

  var SETTINGS_KEY = 'momo-pet-settings-v1';
  var PET_BASE_W = 440;
  var PET_BASE_H = 680;
  var MIN_PET_SCALE = 0.2;
  var MAX_PET_SCALE = 1.5;
  var settings = { muted: false, pinned: true, scale: 1 };
  try {
    var saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (saved && typeof saved === 'object') {
      settings.muted = !!saved.muted;
      settings.pinned = saved.pinned !== false;
      var savedScale = Number(saved.scale);
      if (isFinite(savedScale) && savedScale > 0) settings.scale = savedScale;
    }
  } catch (e) { /* ignore */ }
  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
  }

  /* ------------------------------ 桌宠缩放 ------------------------------ */

  var petScale = 1;
  var maxPetScale = MAX_PET_SCALE;
  var resizeDrag = null;
  var scaleSeq = 0;
  var scaleSaveTimer = null;

  function browserMaxScale() {
    var mw = Math.max(0, window.innerWidth - 20) / PET_BASE_W;
    var mh = Math.max(0, window.innerHeight - 20) / PET_BASE_H;
    return Math.max(MIN_PET_SCALE, Math.min(MAX_PET_SCALE, mw, mh));
  }
  function effectiveMaxScale() {
    return isElectron ? maxPetScale : browserMaxScale();
  }
  function applyScaleVisual(scale) {
    petScale = scale;
    D.documentElement.style.setProperty('--pet-scale', String(scale));
    // 小比例时反向放大悬浮 UI（胶囊/菜单/聊天/缩放手柄），保证仍可读可点；最大放大 4 倍（20% 时视觉约 80%）
    var uiInv = Math.max(1, Math.min(4, 0.8 / scale));
    D.documentElement.style.setProperty('--pet-ui-inv', uiInv.toFixed(3));
    if (el.petWorld) el.petWorld.classList.toggle('is-compact-ui', scale < 0.35);
    if (el.resizeBadge) el.resizeBadge.textContent = Math.round(scale * 100) + '%';
    layoutTopUi();
  }
  function persistBrowserScale() {
    clearTimeout(scaleSaveTimer);
    scaleSaveTimer = setTimeout(saveSettings, 160);
  }
  function commitScale(next) {
    next = clamp(Number(next) || 1, MIN_PET_SCALE, MAX_PET_SCALE);
    var seq = ++scaleSeq;
    if (isElectron) {
      // 窗口尺寸固定，缩放只改 CSS；主进程仅持久化并返回钳制后的比例
      next = Math.min(next, maxPetScale);
      applyScaleVisual(next);
      return Promise.resolve(bridge.setPetScale(next)).then(function (applied) {
        var eff = Math.min(clamp(Number(applied) || next, MIN_PET_SCALE, MAX_PET_SCALE), maxPetScale);
        if (seq === scaleSeq) applyScaleVisual(eff);
        return eff;
      }).catch(function () { return petScale; });
    }
    var applied = Math.min(next, browserMaxScale());
    applyScaleVisual(applied);
    settings.scale = applied;
    persistBrowserScale();
    if (typeof clampBrowserShell === 'function') clampBrowserShell();
    return Promise.resolve(applied);
  }

  // 首屏同步应用初始缩放（Electron 由主进程通过 query 传入，浏览器读本地设置），避免闪一下原尺寸
  var initParams = new URLSearchParams(window.location.search);
  var queryScale = parseFloat(initParams.get('scale'));
  var queryMaxScale = parseFloat(initParams.get('maxScale'));
  if (isElectron && isFinite(queryMaxScale) && queryMaxScale > 0) {
    maxPetScale = Math.max(MIN_PET_SCALE, Math.min(MAX_PET_SCALE, queryMaxScale));
  }
  petScale = Math.min(clamp(isFinite(queryScale) ? queryScale : settings.scale, MIN_PET_SCALE, MAX_PET_SCALE), effectiveMaxScale());
  D.documentElement.style.setProperty('--pet-scale', String(petScale));
  D.documentElement.style.setProperty('--pet-ui-inv', Math.max(1, Math.min(4, 0.8 / petScale)).toFixed(3));

  /* ------------------------------ 音效 ------------------------------ */

  var audioCtx = null;
  var sfxVolume = 0.65;
  var SOUND_SEQS = {
    tap: [[740, 0, 0.07, 'sine', 0.05]],
    pop: [[520, 0, 0.07, 'sine', 0.05], [780, 0.055, 0.09, 'sine', 0.045]],
    happy: [[659, 0, 0.09, 'sine', 0.05], [880, 0.09, 0.14, 'sine', 0.05]],
    sparkle: [[784, 0, 0.07, 'triangle', 0.04], [988, 0.07, 0.07, 'triangle', 0.04], [1319, 0.14, 0.14, 'triangle', 0.04]],
    sleep: [[520, 0, 0.16, 'sine', 0.04], [392, 0.16, 0.24, 'sine', 0.035]],
    complete: [[523, 0, 0.12, 'triangle', 0.05], [659, 0.11, 0.12, 'triangle', 0.05], [784, 0.22, 0.12, 'triangle', 0.05], [1047, 0.33, 0.3, 'triangle', 0.055]],
    attention: [[880, 0, 0.11, 'triangle', 0.055], [660, 0.13, 0.11, 'triangle', 0.05], [880, 0.27, 0.17, 'triangle', 0.055]]
  };
  function sfx(kind) {
    if (settings.muted) return;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var base = audioCtx.currentTime + 0.012;
      var vol = Math.max(0, Math.min(1, sfxVolume));
      if (vol <= 0.001) return;
      (SOUND_SEQS[kind] || SOUND_SEQS.tap).forEach(function (note) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = note[3];
        osc.frequency.value = note[0];
        var t0 = base + note[1];
        var peak = Math.max(0.0002, note[4] * vol * 1.25);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.014);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note[2]);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t0);
        osc.stop(t0 + note[2] + 0.04);
      });
    } catch (e) { /* 自动播放策略拦截时静默失败 */ }
  }

  /* ------------------------------ 计时器管理 ------------------------------ */

  var timers = [];
  var exprTimer = null;
  var bubbleTimer = null;
  var toastTimer = null;
  var zzzTimer = null;
  var zzzSpawnTimer = null;
  var ambientTimer = null;
  var blinkTimer = null;
  var blinkOffTimer = null;
  var hintTimer = null;
  var typingTimer = null;
  var suppressTimer = null;
  var animSeq = 0;

  function later(ms, fn) {
    var id = setTimeout(function () {
      timers = timers.filter(function (t) { return t !== id; });
      try { fn(); } catch (err) { console.error('[MOMO]', err); }
    }, ms);
    timers.push(id);
    return id;
  }

  /* ------------------------------ 状态变量 ------------------------------ */

  var engine = new TaskNS.TaskEngine();
  var taskState = null;
  var prevState = null;
  var napping = false;
  var menuOpen = false;
  var chatOpen = false;
  var workspaceOpen = false;
  var chatBusy = false;
  var typingEl = null;
  var chatStreamEl = null;
  var chatStreamText = '';
  var chatRequestId = null;
  var currentApproval = null;
  var lastRenderedApprovalId = '';
  var highRiskConfirmUntil = 0;
  var lastStateVisualKey = '';
  var lastVisualStatusClass = '';
  var lastProgressValue = '';
  var lastBaseMotionKey = null;
  var progressAnim = null;
  var pctAnim = null;
  var stageAnim = null;
  var sparkAnim = null;
  var lastPhaseKey = '';
  var lastProgressTaskKey = '';
  var lastProgressBucket = -1;
  var lastRingPct = -1;
  var lastReactionUntil = 0;
  var lastReactionPriority = 0;
  var motionMode = 'standard';
  var motionAutoEco = false;
  var motionTimer = null;
  var motionRunning = false;
  var rigLayersMeta = [];
  var steppedActionTimer = null;
  var steppedActionSeq = 0;
  var steppedActionUntil = 0;
  var tiltRaf = 0;
  var tiltPending = null;
  var petFloatRectCache = null;
  var focusState = null;
  var alertsState = null;
  var appSettings = null;
  var aiConfig = null;
  var moodIndex = 0;
  var drag = null;
  var justDragged = false;
  var suppressClick = false;
  var shellPos = null;
  var charLines = {};
  var currentCharacter = null;
  var currentMotions = null;
  var ACTION_FX = {
    float: [['clouds', 4], ['orbs', 3]],
    roar: [['clouds', 3], ['drops', 6], ['orbs', 2]],
    trot: [['flames', 4], ['stars', 3]],
    roll: [['paws', 4], ['hearts', 2]],
    stretch: [['paws', 3], ['sparkles', 3]],
    twirl: [['petals', 6], ['sparkles', 3]],
    heart: [['hearts', 5], ['sparkles', 3]],
    skate: [['stars', 5], ['planes', 3]],
    purr: [['hearts', 4], ['sparkles', 2]],
    highfive: [['stars', 5], ['sparkles', 3]]
  };
  var lastCelebratedKey = '';

  function charLine(key, fallback) {
    var arr = charLines && Array.isArray(charLines[key]) && charLines[key].length ? charLines[key] : null;
    return pick(arr && arr.length ? arr : (fallback || ['…']));
  }

  var ANIM_NAMES = ['jump', 'pat', 'tilt', 'shy', 'cheer', 'wiggle', 'dance', 'eat', 'nod', 'wake', 'celebrate', 'oops',
    'float', 'roar', 'trot', 'roll', 'stretch', 'twirl', 'heart', 'skate', 'purr', 'highfive'];
  var EXPR_NAMES = ['happy', 'shy', 'cheer', 'eat', 'sleepy', 'wink'];
  var STATE_CLASSES = ['is-idle', 'is-working', 'is-paused', 'is-done', 'is-error'];

  /* ------------------------------ 气泡 / Toast ------------------------------ */

  var focusChipBubbleTimer = null;
  var bubbleFadingUntil = 0;
  // 顶部悬浮 UI 统一纵向排版（任务/空闲胶囊 → 审批条 → 气泡 → 计时胶囊）：
  // 各层按反比缩放后的实际视觉高度计算，小比例时整体上移到桌宠上方，避免互相遮挡或盖住桌宠。
  function layoutTopUi() {
    if (!el.petWorld) return;
    var scale = petScale || 1;
    var inv = Math.max(1, Math.min(4, 0.8 / scale));
    var compact = el.petWorld.classList.contains('is-compact-ui');
    var gap = 8 * inv;
    var taskPill = (el.taskPill && !el.taskPill.hidden) ? el.taskPill : ((el.idlePill && !el.idlePill.hidden) ? el.idlePill : null);
    var approvalVisible = !!(el.approvalBar && !el.approvalBar.hidden);
    var bubbleVisible = !!(el.bubble && (el.bubble.classList.contains('show') || Date.now() < bubbleFadingUntil));
    var focusVisible = !!(el.focusChip && !el.focusChip.hidden && !approvalVisible);
    var pillH = taskPill ? taskPill.offsetHeight * inv : 0;
    var approvalH = approvalVisible ? el.approvalBar.offsetHeight * inv : 0;
    var bubbleH = bubbleVisible ? el.bubble.offsetHeight * inv : 0;
    var focusH = focusVisible ? el.focusChip.offsetHeight * inv : 0;
    var count = (taskPill ? 1 : 0) + (approvalVisible ? 1 : 0) + (bubbleVisible ? 1 : 0) + (focusVisible ? 1 : 0);
    var stackH = pillH + approvalH + bubbleH + focusH + Math.max(0, count - 1) * gap;
    var baseTop = compact ? -16 : 9;
    var petTop = el.petFloat && el.petFloat.offsetTop > 0 ? el.petFloat.offsetTop : 159;
    var startTop = baseTop;
    // 顶部堆叠会明显压到桌宠（或处于紧凑模式）时，整体上移到桌宠上方；普通比例下轻微贴近帽檐不触发跳动
    if (compact || baseTop + stackH > petTop + 24) {
      var fitTop = petTop - 6 - stackH;
      if (fitTop < startTop) startTop = fitTop;
    }
    // 透明窗口顶部可能只有少量余量；限制负偏移，避免在小窗口/缩放状态下把胶囊顶出画面
    var topMarginWorld = Math.max(0, (window.innerHeight - PET_BASE_H * scale) / scale);
    var minTop = -topMarginWorld + 4;
    if (startTop < minTop) startTop = minTop;
    var y = startTop;
    var placed = false;
    function place(node, h) {
      if (!node) return;
      if (placed) y += gap;
      node.style.top = Math.round(y) + 'px';
      y += h;
      placed = true;
    }
    if (taskPill) place(el.taskAnchor, pillH);
    else if (el.taskAnchor) el.taskAnchor.style.top = Math.round(startTop) + 'px';
    if (approvalVisible) place(el.approvalBar, approvalH);
    if (bubbleVisible) place(el.bubble, bubbleH);
    if (focusVisible) place(el.focusChip, focusH);
  }
  function scheduleTopUiLayout() {
    clearTimeout(focusChipBubbleTimer);
    focusChipBubbleTimer = setTimeout(function () {
      bubbleFadingUntil = 0;
      layoutTopUi();
    }, 300);
  }
  function say(text, opts) {
    opts = opts || {};
    if (chatOpen && !opts.force) return;
    clearTimeout(bubbleTimer);
    clearTimeout(focusChipBubbleTimer);
    bubbleFadingUntil = 0;
    el.bubbleText.textContent = text;
    el.bubble.classList.add('show');
    layoutTopUi();
    var duration = opts.duration || Math.max(2400, Math.min(4600, 1400 + text.length * 75));
    if (duration > 0) {
      bubbleTimer = setTimeout(function () {
        el.bubble.classList.remove('show');
        bubbleFadingUntil = Date.now() + 260;
        scheduleTopUiLayout();
      }, duration);
    }
  }
  function hideBubble() {
    clearTimeout(bubbleTimer);
    el.bubble.classList.remove('show');
    bubbleFadingUntil = Date.now() + 260;
    scheduleTopUiLayout();
  }
  function miniToast(text) {
    hideBubble();
    clearTimeout(toastTimer);
    el.miniToast.textContent = text;
    el.miniToast.hidden = false;
    el.miniToast.style.animation = 'none';
    void el.miniToast.offsetWidth;
    el.miniToast.style.animation = '';
    toastTimer = setTimeout(function () { el.miniToast.hidden = true; }, 2100);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    el.miniToast.hidden = true;
  }
  function markInteracted() {
    el.petHint.classList.add('is-hidden');
  }

  /* ------------------------------ 透明区域点击穿透 ------------------------------ */

  var mouseIgnored = null;
  var lastPointer = { x: 0, y: 0, has: false };
  var INTERACTIVE_HIT = '.pet-hit, .pet-resize, .task-pill, .idle-pill, .ctx-menu, .chat-panel, .toast-mini';

  function refreshMousePassthrough() {
    if (!isElectron || !bridge.setIgnoreMouse) return;
    if (!lastPointer.has) return;
    var interactive = false;
    var overPet = false;
    try {
      var at = D.elementFromPoint(lastPointer.x, lastPointer.y);
      interactive = !!(at && at.closest && at.closest(INTERACTIVE_HIT));
      overPet = !!(at && at.closest && at.closest('#petHit'));
    } catch (e) { interactive = false; }
    var wasHover = el.petWorld.classList.contains('is-hover');
    if (overPet !== wasHover) {
      el.petWorld.classList.toggle('is-hover', overPet);
      if (overPet) petFloatRectCache = null;
      else if (!drag) resetTilt();
    }
    var hold = !!resizeDrag || !!(drag && drag.moved) || menuOpen || chatOpen || workspaceOpen;
    var ignore = !hold && !interactive;
    if (ignore !== mouseIgnored) {
      mouseIgnored = ignore;
      bridge.setIgnoreMouse(ignore);
    }
  }
  function forceInteractiveMouse() {
    if (!isElectron || !bridge.setIgnoreMouse) return;
    if (mouseIgnored !== false) {
      mouseIgnored = false;
      bridge.setIgnoreMouse(false);
    }
  }
  function onGlobalMouseMove(e) {
    lastPointer.x = e.clientX;
    lastPointer.y = e.clientY;
    lastPointer.has = true;
    refreshMousePassthrough();
  }

  /* ------------------------------ 表情 / 动作 ------------------------------ */

  function removeExprClasses() {
    EXPR_NAMES.forEach(function (n) { el.petWorld.classList.remove('expr-' + n); });
    el.petWorld.classList.remove('blink');
  }
  function motionBaseOrigin() {
    var anchor = currentCharacter && Array.isArray(currentCharacter.dragAnchor) ? currentCharacter.dragAnchor : [0.5, 0.94];
    return (anchor[0] * 100) + '% ' + (anchor[1] * 100) + '%';
  }
  function clearTransientClasses() {
    clearTimeout(exprTimer);
    animSeq += 1;
    ANIM_NAMES.forEach(function (n) {
      el.petMotion.classList.remove('anim-' + n);
      el.petWorld.classList.remove('action-' + n);
    });
    el.petMotion.style.transformOrigin = motionBaseOrigin();
    removeExprClasses();
  }
  function clearAction() {
    timers.forEach(function (t) { clearTimeout(t); });
    timers = [];
    clearSteppedAction();
    clearTransientClasses();
    var candies = el.stage.querySelectorAll('.flying-candy');
    candies.forEach(function (c) { c.remove(); });
    if (napping) el.petWorld.classList.add('expr-sleepy');
  }
  function setExpr(name, duration) {
    clearTimeout(exprTimer);
    removeExprClasses();
    if (!name || name === 'none') return;
    el.petWorld.classList.add('expr-' + name);
    if (duration > 0) {
      exprTimer = setTimeout(function () {
        el.petWorld.classList.remove('expr-' + name);
        if (napping) el.petWorld.classList.add('expr-sleepy');
      }, duration);
    }
  }
  function resolveAnimName(name) {
    var acts = currentMotions && currentMotions.actions;
    if (acts && typeof acts[name] === 'string' && acts[name]) return acts[name];
    return name;
  }
  function playAnim(name, duration) {
    var seq = ++animSeq;
    name = resolveAnimName(name);
    ANIM_NAMES.forEach(function (n) {
      el.petMotion.classList.remove('anim-' + n);
      el.petWorld.classList.remove('action-' + n);
    });
    void el.petMotion.offsetWidth;
    el.petMotion.style.transformOrigin = name === 'roll' ? '50% 50%' : motionBaseOrigin();
    el.petMotion.classList.add('anim-' + name);
    el.petWorld.classList.add('action-' + name);
    var fx = ACTION_FX[name];
    if (fx) {
      fx.forEach(function (f) { spawnBurst(f[0], f[1], f[2] || {}); });
    }
    if (duration > 0) {
      later(duration, function () {
        if (seq !== animSeq) return;
        el.petMotion.classList.remove('anim-' + name);
        el.petWorld.classList.remove('action-' + name);
        el.petMotion.style.transformOrigin = motionBaseOrigin();
      });
    }
  }
  function clearSteppedAction() {
    steppedActionSeq += 1;
    steppedActionUntil = 0;
    if (steppedActionTimer) { clearTimeout(steppedActionTimer); steppedActionTimer = null; }
    if (isElectron && el.petMotion && el.petMotion.className.indexOf('anim-') < 0) el.petMotion.style.transform = '';
  }
  // Electron 下的自动状态反馈：用 6~10fps 的逐帧位移代替 60fps CSS 关键帧，避免自动反应触发整窗连续重绘
  function playSteppedAction(name, duration) {
    if (!isElectron) { playAnim(name, duration); return; }
    clearSteppedAction();
    var patterns = {
      jump: [[0, 0], [0, -13], [0, -7], [0, -2], [0, 0]],
      nod: [[0, 0], [0, -5], [0, 1], [0, -4], [0, 0]],
      tilt: [[0, 0], [3, -3], [2, -1], [1, 0], [0, 0]],
      cheer: [[0, 0], [0, -9], [0, -3], [0, -7], [0, 0]],
      oops: [[0, 0], [-5, 0], [4, 0], [-3, 0], [0, 0]],
      celebrate: [[0, 0], [0, -12], [0, -4], [3, -8], [-2, -5], [0, -6], [0, -2], [0, 0]]
    };
    var frames = patterns[name] || patterns.nod;
    var total = Math.max(260, Number(duration) || 480);
    var step = Math.max(55, Math.round(total / (frames.length - 1)));
    var seq = ++steppedActionSeq;
    steppedActionUntil = performance.now() + total + 80;
    var idx = 1;
    el.petMotion.style.transform = 'translate(' + frames[0][0] + 'px,' + frames[0][1] + 'px)';
    function next() {
      if (seq !== steppedActionSeq) return;
      if (idx >= frames.length - 1) {
        el.petMotion.style.transform = '';
        steppedActionUntil = 0;
        steppedActionTimer = null;
        return;
      }
      var f = frames[idx++];
      el.petMotion.style.transform = 'translate(' + f[0] + 'px,' + f[1] + 'px)';
      steppedActionTimer = setTimeout(next, step);
    }
    steppedActionTimer = setTimeout(next, step);
  }

  function clearBaseMotionClasses() {
    el.petMotion.classList.remove('base-working', 'base-paused', 'base-sleep');
    var toRemove = [];
    for (var i = 0; i < el.petMotion.classList.length; i++) {
      var c = el.petMotion.classList[i];
      if (c.indexOf('motion-') === 0) toRemove.push(c);
    }
    toRemove.forEach(function (c) { el.petMotion.classList.remove(c); });
  }
  function baseMotionFor(kind) {
    var base = currentMotions && currentMotions.base;
    return base && typeof base[kind] === 'string' && base[kind] ? base[kind] : null;
  }
  function baseMotionKeyFor() {
    if (napping) {
      var sleepMotion = baseMotionFor('sleep');
      return sleepMotion ? ('motion-' + sleepMotion) : 'base-sleep';
    }
    var status = taskState ? taskState.status : 'idle';
    if (status === 'working') {
      var workMotion = baseMotionFor('working');
      return workMotion ? ('motion-' + workMotion) : 'base-working';
    }
    if (status === 'paused') {
      var pausedMotion = baseMotionFor('paused');
      return pausedMotion ? ('motion-' + pausedMotion) : 'base-paused';
    }
    var idleMotion = baseMotionFor('idle');
    return idleMotion ? ('motion-' + idleMotion) : '';
  }
  function applyBaseMotion() {
    var key = baseMotionKeyFor();
    // 状态未变化时不重设 class，避免重启呼吸动画造成周期性卡顿
    if (key === lastBaseMotionKey) return;
    lastBaseMotionKey = key;
    clearBaseMotionClasses();
    if (key) el.petMotion.classList.add(key);
  }
  function beginAction() {
    clearAction();
    removeExprClasses();
  }

  /* ------------------------------ 动效系统（Motion Clock / 短时反馈） ------------------------------ */

  function animateOnce(node, keyframes, opts) {
    if (!node || typeof node.animate !== 'function') return null;
    try { return node.animate(keyframes, opts); } catch (err) { return null; }
  }
  function cancelAnim(ref) {
    try { if (ref && typeof ref.cancel === 'function') ref.cancel(); } catch (err) { /* ignore */ }
  }
  function normalizeMotionMode(v) {
    return v === 'eco' || v === 'lively' ? v : 'standard';
  }
  function effectiveMotionMode() {
    if (motionMode === 'eco') return 'eco';
    return motionAutoEco ? 'eco' : motionMode;
  }
  function visualStatus() {
    var s = taskState && taskState.status;
    if (s === 'awaiting_approval' || s === 'awaiting_input') return 'paused';
    return s || 'idle';
  }
  function shouldMotionRun() {
    if (!isElectron) return false;
    if (effectiveMotionMode() === 'eco') return false;
    if (D.hidden) return false;
    if (menuOpen || chatOpen || workspaceOpen) return false;
    if (resizeDrag) return false;
    if (drag && drag.moved) return false;
    return true;
  }
  function motionTickMsFor(mode) {
    if (mode === 'lively') return 100;
    if (napping) return 180;
    var s = visualStatus();
    if (s === 'working' || s === 'awaiting_approval' || s === 'awaiting_input') return 125;
    if (s === 'paused' || s === 'error') return 180;
    return 150;
  }

  var motesClockActive = false;
  var dotClockActive = false;
  var progressClockActive = false;
  var ringClockActive = false;
  var approvalClockActive = false;
  var focusClockActive = false;

  function applyPetClock(now) {
    var node = el.petMotion;
    if (!node) return;
    // 动作队列播放 anim-* 或逐帧自动反应时不写主体 transform，避免冲突
    if (node.className.indexOf('anim-') >= 0) return;
    if (performance.now() < steppedActionUntil) return;
    var amp = effectiveMotionMode() === 'lively' ? 1.35 : 1;
    var t = now / 1000;
    var status = napping ? 'sleep' : visualStatus();
    var ph, ty;
    if (status === 'working') {
      ph = (t / 2.3) * Math.PI * 2;
      ty = -1.9 * (0.5 - 0.5 * Math.cos(ph));
    } else if (status === 'paused' || status === 'error') {
      ph = (t / 4.8) * Math.PI * 2;
      ty = -1.3 * (0.5 - 0.5 * Math.cos(ph));
    } else if (status === 'sleep') {
      ph = (t / 5.4) * Math.PI * 2;
      ty = 1.2 * (0.5 - 0.5 * Math.cos(ph));
      if (el.petWorld.classList.contains('is-hover') && !(drag && drag.moved)) ty -= 1.5;
      // 仅使用位移：实测软件/硬件合成下，缩放与旋转会让整张立绘每帧重新栅格化，CPU 增加约 15%
      node.style.transform = 'translateY(' + (ty * amp).toFixed(2) + 'px)';
      return;
    } else {
      ph = (t / 3.8) * Math.PI * 2;
      ty = -1.5 * (0.5 - 0.5 * Math.cos(ph));
    }
    if (el.petWorld.classList.contains('is-hover') && !(drag && drag.moved)) ty -= 1.5;
    node.style.transform = 'translateY(' + (ty * amp).toFixed(2) + 'px)';
  }

  function applyRigClock(now) {
    if (!rigLayersMeta.length) return;
    var amp = effectiveMotionMode() === 'lively' ? 1.35 : 1;
    var t = now / 1000;
    for (var i = 0; i < rigLayersMeta.length; i++) {
      var meta = rigLayersMeta[i];
      var node = meta.node;
      if (!node || !node.isConnected) continue;
      var motion = meta.motion;
      if (!motion) continue;
      var dur = meta.dur > 0 ? meta.dur : 3;
      var ph = ((t + (meta.delay || 0)) / dur) * Math.PI * 2;
      var tr = '';
      var op = null;
      if (motion === 'auraFloat') {
        tr = 'scale(' + (1 + 0.06 * amp * Math.sin(ph)).toFixed(4) + ')';
        op = meta.op * (0.3 + 0.22 * (0.5 - 0.5 * Math.cos(ph)));
      } else if (motion === 'cloudDrift') {
        tr = 'translate(' + (6 * amp * Math.sin(ph)).toFixed(2) + 'px,' + (-2.5 * amp * Math.sin(ph)).toFixed(2) + 'px)';
      } else if (motion === 'sparkleTwinkle') {
        tr = 'scale(' + (0.94 + 0.11 * (0.5 - 0.5 * Math.cos(ph))).toFixed(4) + ') rotate(' + (4 * amp * Math.sin(ph)).toFixed(2) + 'deg)';
        op = meta.op * (0.2 + 0.7 * (0.5 - 0.5 * Math.cos(ph)));
      } else if (motion === 'ringPulse') {
        tr = 'scale(' + (0.96 + 0.1 * amp * (0.5 - 0.5 * Math.cos(ph))).toFixed(4) + ')';
      } else if (motion === 'tailSway') {
        tr = 'rotate(' + (8 * amp * Math.sin(ph)).toFixed(2) + 'deg)';
      } else if (motion === 'wingFlap') {
        var p = 0.5 - 0.5 * Math.cos(ph);
        tr = 'scaleY(' + (1 - 0.12 * amp * p).toFixed(4) + ') rotate(' + (-4 * amp * p).toFixed(2) + 'deg)';
      } else if (motion === 'earTwitch') {
        var et = ((t + (meta.delay || 0)) % dur + dur) % dur / dur;
        var twitch = et > 0.84 ? Math.sin(((et - 0.84) / 0.16) * Math.PI * 3) * -7 * amp : 0;
        tr = 'rotate(' + twitch.toFixed(2) + 'deg)';
      } else if (motion === 'maneFlow') {
        var mp = 0.5 - 0.5 * Math.cos(ph);
        tr = 'translateY(' + (-4 * amp * mp).toFixed(2) + 'px) scaleY(' + (1 + 0.03 * mp).toFixed(4) + ')';
      } else if (motion === 'hairSway') {
        tr = 'rotate(' + (2.4 * amp * Math.sin(ph)).toFixed(2) + 'deg)';
      } else if (motion === 'bellSwing') {
        tr = 'rotate(' + (9 * amp * Math.sin(ph)).toFixed(2) + 'deg)';
      } else if (motion === 'heartBeat') {
        tr = 'scale(' + (1 + 0.1 * amp * Math.max(0, Math.sin(ph))).toFixed(4) + ')';
      }
      if (!tr) continue;
      node.style.transform = tr;
      if (op != null) node.style.opacity = String(Math.max(0, op).toFixed(3));
    }
  }

  function applyMoteClock(now) {
    if (!el.motes || !el.motes.length) return;
    var active = el.petWorld.classList.contains('is-working') && !napping &&
      !el.petWorld.classList.contains('is-dragging') && !el.petWorld.classList.contains('is-compact-ui');
    if (!active) {
      if (motesClockActive) {
        for (var r = 0; r < el.motes.length; r++) el.motes[r].style.transform = '';
        motesClockActive = false;
      }
      return;
    }
    motesClockActive = true;
    var amp = effectiveMotionMode() === 'lively' ? 1.45 : 1;
    var delays = [-0.4, -1.9, -3.1];
    for (var i = 0; i < el.motes.length; i++) {
      var ph = ((now / 1000 + (delays[i] || 0)) / 4.4) * Math.PI * 2;
      var ty = -4.2 * amp * Math.sin(ph);
      var rot = 1.7 * amp * Math.sin(ph + 0.5);
      el.motes[i].style.transform = 'translateY(' + ty.toFixed(1) + 'px) rotate(' + rot.toFixed(1) + 'deg)';
    }
  }

  function applyDotClock(now) {
    if (!el.taskDot) return;
    var active = !!(el.taskPill && !el.taskPill.hidden && el.petWorld.classList.contains('is-working') && !napping);
    if (!active) {
      if (dotClockActive) { el.taskDot.style.transform = ''; el.taskDot.style.opacity = ''; dotClockActive = false; }
      return;
    }
    dotClockActive = true;
    var p = 0.5 - 0.5 * Math.cos(((now % 1700) / 1700) * Math.PI * 2);
    el.taskDot.style.transform = 'scale(' + (1 + 0.16 * p).toFixed(3) + ')';
    el.taskDot.style.opacity = (1 - 0.2 * p).toFixed(3);
  }

  function applyProgressClock(now) {
    if (!el.taskFill || !el.taskPill) return;
    var active = !el.taskPill.hidden && el.taskPill.classList.contains('is-indeterminate');
    if (!active) {
      if (progressClockActive) { el.taskFill.style.transform = ''; progressClockActive = false; }
      return;
    }
    progressClockActive = true;
    var p = 0.5 - 0.5 * Math.cos(((now % 1500) / 1500) * Math.PI * 2);
    el.taskFill.style.transform = 'translateX(' + (-110 + 390 * p).toFixed(1) + '%)';
  }

  function applyRingClock(now) {
    if (!el.floorRingScan) return;
    var active = el.petWorld.classList.contains('ring-indeterminate') && el.petWorld.classList.contains('is-working');
    if (!active) {
      if (ringClockActive) { el.floorRingScan.style.strokeDashoffset = '0'; ringClockActive = false; }
      return;
    }
    ringClockActive = true;
    var phase = (now % 1600) / 1600;
    el.floorRingScan.style.strokeDashoffset = (-phase * 100).toFixed(2);
  }

  function applyApprovalClock(now) {
    if (!el.approvalBar) return;
    var active = !el.approvalBar.hidden;
    if (!active) {
      if (approvalClockActive) {
        el.approvalBar.style.transform = '';
        if (el.abIco) el.abIco.style.transform = '';
        approvalClockActive = false;
      }
      return;
    }
    approvalClockActive = true;
    var p = 0.5 - 0.5 * Math.cos(((now % 2200) / 2200) * Math.PI * 2);
    el.approvalBar.style.transform = 'translateX(-50%) scale(' + (1 + 0.012 * p).toFixed(4) + ')';
    if (el.abIco) {
      var rot = 5 * Math.sin((now / 1000) * (Math.PI * 2 / 2.6));
      el.abIco.style.transform = 'rotate(' + rot.toFixed(2) + 'deg)';
    }
  }

  function applyFocusClock(now) {
    if (!el.focusChipIcon) return;
    var active = !!(el.focusChip && !el.focusChip.hidden && focusState && focusState.status === 'running');
    if (!active) {
      if (focusClockActive) { el.focusChipIcon.style.transform = ''; focusClockActive = false; }
      return;
    }
    focusClockActive = true;
    var p = 0.5 - 0.5 * Math.cos(((now % 2400) / 2400) * Math.PI * 2);
    el.focusChipIcon.style.transform = 'scale(' + (1 + 0.045 * p).toFixed(4) + ')';
  }

  function motionTick() {
    if (!isElectron) return;
    var now = performance.now();
    applyPetClock(now);
    applyRigClock(now);
    applyMoteClock(now);
    applyDotClock(now);
    applyProgressClock(now);
    applyRingClock(now);
    applyApprovalClock(now);
    applyFocusClock(now);
  }

  function resetAmbientStyles() {
    if (el.petMotion) el.petMotion.style.transform = '';
    if (el.motes) el.motes.forEach(function (n) { n.style.transform = ''; });
    if (el.taskDot) { el.taskDot.style.transform = ''; el.taskDot.style.opacity = ''; }
    if (el.taskFill) el.taskFill.style.transform = '';
    if (el.floorRingScan) el.floorRingScan.style.strokeDashoffset = '0';
    if (el.approvalBar) el.approvalBar.style.transform = '';
    if (el.abIco) el.abIco.style.transform = '';
    if (el.focusChipIcon) el.focusChipIcon.style.transform = '';
    if (el.rigLayer) {
      var layers = el.rigLayer.querySelectorAll('.rig-layer');
      for (var i = 0; i < layers.length; i++) { layers[i].style.transform = ''; layers[i].style.opacity = ''; }
    }
    motesClockActive = false;
    dotClockActive = false;
    progressClockActive = false;
    ringClockActive = false;
    approvalClockActive = false;
    focusClockActive = false;
  }

  function stopMotionClock() {
    if (motionTimer) { clearTimeout(motionTimer); motionTimer = null; }
    motionRunning = false;
  }
  function scheduleMotionNext() {
    if (!shouldMotionRun()) { motionRunning = false; return; }
    motionRunning = true;
    clearTimeout(motionTimer);
    motionTimer = setTimeout(function () {
      motionTimer = null;
      if (!shouldMotionRun()) { motionRunning = false; return; }
      motionTick();
      scheduleMotionNext();
    }, motionTickMsFor(effectiveMotionMode()));
  }
  function syncMotionClock() {
    if (!shouldMotionRun()) {
      stopMotionClock();
      return;
    }
    if (!motionTimer) {
      motionTick();
      scheduleMotionNext();
    }
  }
  function runtimeTickChanged() {
    if (!isElectron) return;
    if (!shouldMotionRun()) { syncMotionClock(); return; }
    clearTimeout(motionTimer);
    motionTimer = null;
    syncMotionClock();
  }
  function applyMotionMode() {
    var m = effectiveMotionMode();
    var root = D.documentElement;
    root.classList.toggle('motion-eco', m === 'eco');
    root.classList.toggle('motion-standard', m === 'standard');
    root.classList.toggle('motion-lively', m === 'lively');
    if (!isElectron) return;
    if (m === 'eco') {
      stopMotionClock();
      resetAmbientStyles();
      return;
    }
    clearTimeout(motionTimer);
    motionTimer = null;
    syncMotionClock();
  }

  function tryReaction(priority, durationMs, fn) {
    var now = Date.now();
    if (now < lastReactionUntil && priority <= lastReactionPriority) return false;
    lastReactionUntil = now + Math.max(0, durationMs || 0);
    lastReactionPriority = priority;
    try { fn(); } catch (err) { console.error('[MOMO]', err); }
    return true;
  }

  function animateProgressFeedback(showSpark) {
    if (showSpark && el.taskSpark && effectiveMotionMode() !== 'eco') {
      cancelAnim(sparkAnim);
      sparkAnim = animateOnce(el.taskSpark, [
        { transform: 'translateX(-110%)', opacity: 0 },
        { opacity: 0.9, offset: 0.24 },
        { transform: 'translateX(360%)', opacity: 0 }
      ], { duration: 520, easing: 'ease-out' });
    }
    if (el.taskPct) {
      cancelAnim(pctAnim);
      pctAnim = animateOnce(el.taskPct, [
        { transform: 'scale(1)' },
        { transform: 'scale(1.16)', offset: 0.4 },
        { transform: 'scale(1)' }
      ], { duration: 240, easing: 'ease-out' });
    }
  }
  function animateStageChange() {
    if (el.taskLive) {
      cancelAnim(stageAnim);
      stageAnim = animateOnce(el.taskLive, [
        { transform: 'translateY(4px)', opacity: 0.35 },
        { transform: 'translateY(0)', opacity: 1 }
      ], { duration: 220, easing: 'cubic-bezier(0.22, 0.8, 0.35, 1)' });
    }
    if (el.taskMain) {
      animateOnce(el.taskMain, [
        { transform: 'translateY(3px)', opacity: 0.55 },
        { transform: 'translateY(0)', opacity: 1 }
      ], { duration: 220, easing: 'cubic-bezier(0.22, 0.8, 0.35, 1)' });
    }
  }
  function scheduleMilestone(pct) {
    if (!isElectron || napping) return;
    tryReaction(1, 620, function () {
      beginAction();
      setExpr('happy', 720);
      playSteppedAction('nod', 420);
    });
  }

  /* ------------------------------ 粒子效果 ------------------------------ */

  function removeAfter(node, ms) {
    setTimeout(function () { if (node && node.parentNode) node.parentNode.removeChild(node); }, ms);
  }

  function spawnBurst(kind, count, opts) {
    opts = opts || {};
    var origin = opts.origin || { x: 220, y: 290 };
    var spreadX = opts.spreadX != null ? opts.spreadX : 56;
    var spreadY = opts.spreadY != null ? opts.spreadY : 34;

    for (var i = 0; i < count; i++) {
      var p = D.createElement('span');
      var shape = 'sparkle';
      var colors = [COLORS.pink, COLORS.lilac, COLORS.sky];
      var dx = rand(-70, 70), dy = rand(-120, -60);
      var size = rand(18, 26), dur = rand(1.1, 1.6), delay = rand(0, 0.14), rot = rand(-40, 40), scale = rand(0.8, 1.1);

      if (kind === 'hearts') {
        shape = 'heart';
        colors = [COLORS.pink, COLORS.rose, '#ff9cc2', COLORS.lilac];
        dx = rand(-52, 52); dy = rand(-125, -66); size = rand(17, 26); rot = rand(-24, 24);
      } else if (kind === 'stars') {
        shape = i % 2 === 0 ? 'star' : 'sparkle';
        colors = [COLORS.yellow, '#ffe08a', COLORS.pink, COLORS.sky];
        dx = rand(-128, 128); dy = rand(-120, 14); size = rand(15, 27); rot = rand(-230, 230); dur = rand(1.0, 1.6);
        spreadX = Math.max(spreadX, 80);
      } else if (kind === 'notes') {
        shape = 'note';
        colors = [COLORS.pink, COLORS.sky, COLORS.yellow, COLORS.lilac];
        dx = rand(-96, 96); dy = rand(-140, -68); size = rand(19, 28); rot = rand(-28, 28); dur = rand(1.3, 1.9);
        spreadX = Math.max(spreadX, 74);
      } else if (kind === 'questions') {
        shape = 'q';
        colors = [COLORS.lilac, COLORS.sky, COLORS.pink];
        dx = rand(-26, 44); dy = rand(-70, -30); size = rand(20, 26); dur = rand(1.1, 1.5);
      } else if (kind === 'candies') {
        shape = 'candy';
        colors = [COLORS.pink, COLORS.orange, COLORS.lilac];
        dx = rand(-54, 54); dy = rand(-88, -34); size = rand(18, 24);
      } else if (kind === 'sparkles') {
        shape = 'sparkle';
        colors = [COLORS.yellow, COLORS.pink, COLORS.sky, COLORS.lilac];
        dx = rand(-92, 92); dy = rand(-100, -16); size = rand(15, 24);
      } else if (kind === 'clouds') {
        shape = 'cloud';
        colors = ['#ffffff', '#eaf7ff', COLORS.sky];
        dx = rand(-84, 84); dy = rand(-96, -40); size = rand(22, 32); dur = rand(1.5, 2.1); rot = rand(-14, 14);
        spreadX = Math.max(spreadX, 70);
      } else if (kind === 'drops') {
        shape = 'drop';
        colors = ['#8fd0ff', '#bfe9ff', '#69b1ff'];
        dx = rand(-90, 90); dy = rand(10, 84); size = rand(12, 18); dur = rand(1.0, 1.5); rot = rand(-12, 12);
        spreadX = Math.max(spreadX, 76);
      } else if (kind === 'orbs') {
        shape = 'orb';
        colors = ['#dff5ff', '#ffffff', '#9fe2ff'];
        dx = rand(-70, 70); dy = rand(-116, -58); size = rand(13, 20); dur = rand(1.3, 1.8);
      } else if (kind === 'flames') {
        shape = 'flame';
        colors = ['#ffb347', '#ff8a5c', '#ffd166', '#ffe1a8'];
        dx = rand(-56, 56); dy = rand(-132, -74); size = rand(15, 23); dur = rand(1.0, 1.5); rot = rand(-16, 16);
      } else if (kind === 'paws') {
        shape = 'paw';
        colors = ['#ffb3c7', '#ffd3e0', '#ff8fae'];
        dx = rand(-64, 64); dy = rand(-96, -44); size = rand(16, 22); dur = rand(1.1, 1.6); rot = rand(-18, 18);
      } else if (kind === 'petals') {
        shape = 'petal';
        colors = ['#ffb3d1', '#ffd9e6', '#fff1f6', '#ffc2d9'];
        dx = rand(-118, 118); dy = rand(-92, 46); size = rand(13, 19); rot = rand(-220, 220); dur = rand(1.6, 2.4);
        spreadX = Math.max(spreadX, 80);
      } else if (kind === 'planes') {
        shape = 'plane';
        colors = ['#ffffff', '#9fd0ff', '#ffd166'];
        dx = rand(-118, 118); dy = rand(-96, -28); size = rand(16, 22); rot = rand(-30, 30); dur = rand(1.2, 1.8);
        spreadX = Math.max(spreadX, 80);
      } else if (kind === 'yarns') {
        shape = 'yarn';
        colors = [COLORS.orange, '#ffd9b0', COLORS.pink];
        dx = rand(-84, 84); dy = rand(-24, 62); size = rand(15, 21); rot = rand(-200, 200); dur = rand(1.3, 1.9);
      }

      // Electron 下缩短粒子动画时长，降低整窗 60fps 重绘的持续时间（仅用于用户互动/完成庆祝）
      if (isElectron) {
        dur = Math.min(dur, rand(0.72, 0.92));
        delay = Math.min(delay, 0.05);
      }
      p.className = 'particle';
      p.innerHTML = Icons.particleShape(shape);
      p.style.left = (origin.x + rand(-spreadX, spreadX)) + 'px';
      p.style.top = (origin.y + rand(-spreadY, spreadY)) + 'px';
      p.style.width = size + 'px';
      p.style.height = size + 'px';
      p.style.setProperty('--dx', dx.toFixed(1) + 'px');
      p.style.setProperty('--dy', dy.toFixed(1) + 'px');
      p.style.setProperty('--c', pick(colors));
      p.style.setProperty('--rot', rot.toFixed(0) + 'deg');
      p.style.setProperty('--s', scale.toFixed(2));
      p.style.setProperty('--dur', dur.toFixed(2) + 's');
      p.style.setProperty('--delay', delay.toFixed(2) + 's');
      el.particles.appendChild(p);
      removeAfter(p, (dur + delay) * 1000 + 180);
    }
  }

  function spawnZzz(strong) {
    var p = D.createElement('span');
    p.className = 'particle is-zzz';
    p.innerHTML = Icons.particleShape('zzz');
    p.style.left = (300 + rand(-6, 8)) + 'px';
    p.style.top = (208 + rand(-5, 6)) + 'px';
    p.style.fontSize = rand(16, 25).toFixed(0) + 'px';
    p.style.setProperty('--dx', rand(20, 44).toFixed(1) + 'px');
    p.style.setProperty('--dy', rand(-78, -52).toFixed(1) + 'px');
    p.style.setProperty('--s', rand(1.1, 1.45).toFixed(2));
    p.style.setProperty('--dur', '2.5s');
    el.particles.appendChild(p);
    removeAfter(p, 2700);
    if (strong) {
      zzzSpawnTimer = setTimeout(function () { if (napping) spawnZzz(false); }, 1100);
    }
  }

  function spawnConfetti(count) {
    var colors = [COLORS.pink, COLORS.sky, COLORS.yellow, COLORS.mint, COLORS.lilac, '#ffb38a', '#fff1d6'];
    var total = Math.max(1, Math.min(30, Number(count) || 30));
    var mini = total <= 12;
    for (var i = 0; i < total; i++) {
      var p = D.createElement('span');
      p.className = 'particle is-confetti';
      p.style.left = (220 + rand(-84, 84)) + 'px';
      p.style.top = (118 + rand(-16, 22)) + 'px';
      p.style.setProperty('--dx', rand(mini ? -150 : -175, mini ? 150 : 175).toFixed(0) + 'px');
      p.style.setProperty('--dy', rand(mini ? 150 : 190, mini ? 260 : 360).toFixed(0) + 'px');
      p.style.setProperty('--c', pick(colors));
      p.style.setProperty('--rot', rand(200, 760).toFixed(0) + 'deg');
      p.style.setProperty('--w', rand(7, 12).toFixed(0) + 'px');
      p.style.setProperty('--h', rand(10, 17).toFixed(0) + 'px');
      p.style.setProperty('--r', i % 3 === 0 ? '50%' : '3px');
      p.style.setProperty('--dur', rand(mini ? 0.72 : 1.6, mini ? 0.98 : 2.5).toFixed(2) + 's');
      p.style.setProperty('--delay', rand(0, mini ? 0.05 : 0.38).toFixed(2) + 's');
      el.particles.appendChild(p);
      removeAfter(p, mini ? 1250 : 3100);
    }
  }

  /* ------------------------------ 任务状态渲染与过场 ------------------------------ */

  // 桌宠只渲染可见字段；contextTokens/logs/elapsedMs 等每秒变化但桌宠不展示的字段不触发重绘
  function stateVisualKey(state) {
    var pending = Array.isArray(state.pendingApprovals) ? state.pendingApprovals.map(function (pa) {
      var ap = (pa && pa.approval) || {};
      return [
        pa && pa.sessionKey || '', pa && (pa.agentLabel || pa.agentId) || '', pa && pa.status || '',
        pa && pa.riskLevel || '', (pa && (pa.canDecide || ap.canDecide)) ? 1 : 0,
        pa && pa.phaseLabel || '', pa && pa.phaseDetail || '',
        ap.id || (pa && pa.approvalId) || '', ap.title || '', ap.detail || '', ap.summary || '',
        ap.riskLevel || '', ap.confidence || '', ap.kind || ''
      ].join(':');
    }) : [];
    var apMain = state.approval || null;
    var apHint = state.approvalHint || null;
    return JSON.stringify([
      state.status || '', state.taskId || '', state.shortTitle || state.title || '',
      state.phaseLabel || '', state.phaseDetail || '', state.progress || 0,
      state.progressKnown !== false, state.stepsCompleted || 0,
      state.agentLabel || '', state.agentId || '',
      state.stalled ? 1 : 0,
      apMain ? [apMain.id || '', apMain.title || '', apMain.confidence || '', apMain.riskLevel || ''].join(':') : '',
      apHint ? [apHint.id || '', apHint.title || '', apHint.confidence || ''].join(':') : '',
      pending
    ]);
  }

  function onEngineChange(state) {
    var prev = prevState || taskState;
    taskState = state;
    if (stateVisualKey(state) !== lastStateVisualKey) renderTask(state);
    if (!isElectron) bridge.publish(state);
    if (prev && prev !== state) handleTransition(prev, state);
    prevState = state;
  }

  // Electron：接收主进程推送的真实 Claude / 外部工作状态
  function applyWorkState(state) {
    if (!state || typeof state !== 'object') return;
    var prev = prevState || taskState;
    taskState = state;
    if (stateVisualKey(state) !== lastStateVisualKey) renderTask(state);
    if (prev && prev !== state) handleTransition(prev, state);
    prevState = state;
  }

  function renderTask(state) {
    var known = state.progressKnown !== false;
    var hasTask = !!state.taskId && state.status !== 'idle';
    var rawProgress = known ? clamp(Number(state.progress) || 0, 0, 100) : 0;
    var visualStatus = (state.status === 'awaiting_approval' || state.status === 'awaiting_input') ? 'paused' : state.status;
    if (visualStatus !== lastVisualStatusClass) {
      STATE_CLASSES.forEach(function (c) { el.petWorld.classList.remove(c); });
      el.petWorld.classList.add('is-' + visualStatus);
      lastVisualStatusClass = visualStatus;
      runtimeTickChanged();
    }
    var progressValue = String(rawProgress);
    if (progressValue !== lastProgressValue) {
      var hadProgress = lastProgressValue !== '';
      var prevPct = parseFloat(lastProgressValue) || 0;
      el.petWorld.style.setProperty('--p', progressValue);
      lastProgressValue = progressValue;
      if (hadProgress && hasTask && known && state.status === 'working' && rawProgress > prevPct && rawProgress < 100) {
        animateProgressFeedback(true);
      }
    }
    var hadRendered = lastStateVisualKey !== '';
    lastStateVisualKey = stateVisualKey(state);
    // 等待确认 / 输入提醒卡片（仅真实 Hook / 桥接审批；启发式低置信度弱提示不弹审批条）
    var pendingList = (Array.isArray(state.pendingApprovals) ? state.pendingApprovals : []).filter(function (pa) {
      var ap0 = (pa && pa.approval) || {};
      return !(ap0.confidence === 'low' || (pa && pa.confidence === 'low'));
    });
    currentApproval = pendingList.length ? pendingList[0] : null;
    el.petWorld.classList.toggle('has-approval', pendingList.length > 0);
    if (pendingList.length && el.approvalBar) {
      var pa = pendingList[0];
      var ap = pa.approval || {};
      var isInput = pa.status === 'awaiting_input' || ap.kind === 'input' || ap.kind === 'await_input';
      var who = pa.agentLabel || pa.agentId || 'Agent';
      var canDecide = !!(pa.canDecide || ap.canDecide);
      var risk = ap.riskLevel || pa.riskLevel || '';
      var lowConf = ap.confidence === 'low' || pa.confidence === 'low';
      var extra = pendingList.length > 1 ? (' · +' + (pendingList.length - 1)) : '';
      var aid = ap.id || pa.approvalId || '';
      if (aid !== lastRenderedApprovalId) {
        lastRenderedApprovalId = aid;
        highRiskConfirmUntil = 0;
      }
      el.approvalBar.hidden = false;
      el.approvalBar.setAttribute('data-session-key', pa.sessionKey || '');
      el.approvalBar.setAttribute('data-approval-id', aid);
      el.approvalBar.classList.toggle('is-decidable', canDecide);
      el.approvalBar.classList.toggle('is-high', risk === 'high');
      var waitWord = isInput ? (lowConf ? '可能在等你输入' : '等你输入') : (lowConf ? '可能在等你确认' : '等你确认');
      el.approvalText.textContent = who + ' ' + waitWord + (ap.title ? '：' + ap.title : (pa.phaseLabel ? '：' + pa.phaseLabel : '')) + extra;
      if (el.approvalRisk) {
        el.approvalRisk.hidden = risk !== 'high';
        el.approvalRisk.textContent = '高风险';
      }
      var detail = ap.summary || ap.detail || (isInput ? pa.phaseDetail : '') || '';
      if (el.approvalDetail) {
        if (canDecide && detail) {
          el.approvalDetail.hidden = false;
          el.approvalDetail.textContent = detail;
        } else {
          el.approvalDetail.hidden = true;
          el.approvalDetail.textContent = '';
        }
      }
      if (el.approvalActions) el.approvalActions.hidden = !canDecide;
      if (el.approvalAllow) {
        var jumpOnly = risk === 'high' && appSettings && appSettings.approval && appSettings.approval.highRiskMode === 'jump';
        el.approvalAllow.hidden = !!jumpOnly;
        el.approvalAllow.classList.toggle('is-high', risk === 'high');
        var confirming = highRiskConfirmUntil > Date.now();
        el.approvalAllow.classList.toggle('is-confirm', confirming && risk === 'high');
        el.approvalAllow.textContent = confirming && risk === 'high' ? '再次点击确认允许' : (risk === 'high' ? '仍要允许' : '允许');
        el.approvalAllow.disabled = false;
      }
      if (el.approvalDeny) el.approvalDeny.disabled = false;
    } else if (el.approvalBar) {
      el.approvalBar.hidden = true;
      el.approvalBar.removeAttribute('data-session-key');
      el.approvalBar.removeAttribute('data-approval-id');
      el.approvalBar.classList.remove('is-decidable', 'is-high');
      currentApproval = null;
      highRiskConfirmUntil = 0;
    }

    if (hasTask) {
      el.taskPill.hidden = false;
      el.idlePill.hidden = true;
      var phaseLine;
      var agentPrefix = (state.agentLabel && state.agentId && state.agentId !== 'claude') ? (state.agentLabel + ' · ') : '';
      if (state.status === 'done') phaseLine = '已完成 · 点此查看结果';
      else if (state.status === 'awaiting_approval') phaseLine = (state.approval && state.approval.confidence === 'low' ? '可能在等待确认 · ' : '等待确认 · ') + agentPrefix + state.phaseLabel;
      else if (state.status === 'awaiting_input') phaseLine = '等待输入 · ' + agentPrefix + state.phaseLabel;
      else if (state.status === 'paused') phaseLine = '已暂停 · ' + agentPrefix + state.phaseLabel;
      else if (state.status === 'error') phaseLine = '出错 · ' + agentPrefix + state.phaseLabel;
      else if (state.stalled) phaseLine = '长时间无输出 · ' + agentPrefix + state.phaseLabel;
      else phaseLine = '进行中 · ' + agentPrefix + state.phaseLabel;
      el.taskPhase.textContent = phaseLine;
      var pctText = known ? (rawProgress + '%') : (state.stepsCompleted ? ('已 ' + state.stepsCompleted + ' 步') : '准备中');
      if (el.taskPct.textContent !== pctText) {
        el.taskPct.textContent = pctText;
        if (hadRendered && !known && state.status === 'working') animateProgressFeedback(false);
      }
      el.taskTitle.textContent = state.shortTitle || state.title;
      el.taskFill.style.width = known ? (rawProgress + '%') : '';
      var indeterminate = !known && state.status === 'working';
      el.taskPill.classList.toggle('is-indeterminate', indeterminate);
      if (!indeterminate && progressClockActive) {
        el.taskFill.style.transform = '';
        progressClockActive = false;
      }
      var goIcon = state.status === 'done' ? 'check' : 'arrowUpRight';
      if (el.taskGo.getAttribute('data-icon') !== goIcon) setIcon(el.taskGo, goIcon);
      var pctWord = known ? ('已完成 ' + rawProgress + '%') : ('已执行 ' + (state.stepsCompleted || 0) + ' 步');
      el.taskPill.setAttribute('aria-label', '当前任务：' + state.title + '，' + state.phaseLabel + '，' + pctWord + '，点击回到工作台');
      el.taskPill.title = state.title + (state.phaseDetail ? ' · ' + state.phaseDetail : '') + ' · 点击查看实时工作台';
    } else {
      el.taskPill.hidden = true;
      el.idlePill.hidden = false;
      el.taskPill.classList.remove('is-indeterminate');
      if (progressClockActive && el.taskFill) { el.taskFill.style.transform = ''; progressClockActive = false; }
      if (el.idlePillText && isElectron) el.idlePillText.textContent = 'Agent 空闲中 · 点我看看';
    }

    // 脚下 SVG 进度环同步：完成后走满，空闲隐藏，未知进度由扫描弧表示
    var ringPct = state.status === 'done' ? 100 : (hasTask && known ? rawProgress : 0);
    if (ringPct !== lastRingPct) {
      lastRingPct = ringPct;
      if (el.floorRingArc) el.floorRingArc.style.strokeDashoffset = String(100 - ringPct);
    }
    var ringIndeterminate = hasTask && !known && state.status !== 'done' && state.status !== 'idle' && state.status !== 'error';
    el.petWorld.classList.toggle('ring-indeterminate', ringIndeterminate);
    if (!ringIndeterminate && ringClockActive) {
      if (el.floorRingScan) el.floorRingScan.style.strokeDashoffset = '0';
      ringClockActive = false;
    }
    if (ringIndeterminate && effectiveMotionMode() === 'eco' && el.floorRingScan) {
      el.floorRingScan.style.strokeDashoffset = '0';
    }

    // 阶段切换：短促上滑淡入，不改变布局
    var phaseKey = hasTask ? [state.taskId || '', state.phaseLabel || '', state.status || ''].join('|') : '';
    if (lastPhaseKey && phaseKey && phaseKey !== lastPhaseKey && hasTask && state.status === 'working') {
      animateStageChange();
    }
    lastPhaseKey = phaseKey;

    // 进度里程碑：25% / 50% / 75% 各触发一次轻反馈（在任务中途接续时不补触发）
    var taskKey = hasTask ? [state.sessionKey || '', state.taskId || '', state.startedAt || ''].join('|') : '';
    if (taskKey !== lastProgressTaskKey) {
      lastProgressTaskKey = taskKey;
      lastProgressBucket = -1;
    }
    if (hasTask && known && state.status === 'working') {
      var bucket = Math.min(3, Math.floor(rawProgress / 25));
      if (lastProgressBucket < 0) lastProgressBucket = bucket;
      else if (bucket > lastProgressBucket) {
        lastProgressBucket = bucket;
        if (bucket >= 1 && bucket <= 3) scheduleMilestone(bucket * 25);
      } else if (bucket < lastProgressBucket) {
        lastProgressBucket = bucket;
      }
    }

    applyBaseMotion();
    layoutTopUi();
    if (menuOpen) updateMenu();
  }

  var lastPhaseReactAt = 0;
  function handleTransition(prev, next) {
    // 任务完成：庆祝（同一任务只庆祝一次，避免状态抖动导致反复播放完成效果）
    if (prev.status !== 'done' && next.status === 'done' && next.taskId) {
      var ckey = (next.sessionKey || next.sessionId || '') + '|' + (next.startedAt || 0) + '|' + (next.completedAt || 0);
      if (ckey === lastCelebratedKey) return;
      lastCelebratedKey = ckey;
      celebrate(next);
      return;
    }
    if (napping) return;

    // 出错：短促抖动反馈
    if (prev.status !== 'error' && next.status === 'error') {
      sfx('tap');
      if (isElectron) {
        tryReaction(4, 620, function () {
          beginAction();
          setExpr('shy', 900);
          playSteppedAction('oops', 460);
        });
      }
      return;
    }

    // 新任务开始（空闲/完成 → 进行中）
    if ((prev.status === 'idle' || prev.status === 'done') && next.status === 'working' && next.taskId) {
      var sameTask = prev.startedAt && next.startedAt && prev.startedAt === next.startedAt && prev.taskId === next.taskId;
      if (prev.status === 'done' && prev.taskId && !sameTask) {
        sfx('happy');
        if (isElectron) {
          tryReaction(3, 620, function () {
            beginAction();
            setExpr('happy', 1150);
            playSteppedAction('jump', 520);
          });
          return;
        }
        beginAction();
        setExpr('happy', 1200);
        playAnim('jump', 720);
        spawnBurst('sparkles', 4, { origin: { x: 220, y: 262 } });
        say('新任务开始啦，我盯紧进度！', { duration: 3000 });
        return;
      }
      if (isElectron && prev.status === 'idle') {
        tryReaction(3, 620, function () {
          beginAction();
          setExpr('happy', 1000);
          playSteppedAction('jump', 520);
        });
      }
      return;
    }

    if (prev.status === 'working' && (next.status === 'awaiting_approval' || next.status === 'awaiting_input')) {
      sfx('attention');
      if (isElectron) {
        tryReaction(4, 760, function () {
          beginAction();
          setExpr('wink', 1300);
          playSteppedAction('tilt', 520);
        });
        return;
      }
      beginAction();
      setExpr('wink', 1400);
      playAnim('tilt', 900);
      return;
    }
    if ((prev.status === 'awaiting_approval' || prev.status === 'awaiting_input') && next.status === 'working') {
      sfx('tap');
      if (isElectron) {
        tryReaction(2, 620, function () {
          beginAction();
          setExpr('happy', 900);
          playSteppedAction('nod', 460);
        });
        return;
      }
      beginAction();
      setExpr('happy', 900);
      playAnim('nod', 700);
      return;
    }
    if (prev.status === 'working' && next.status === 'paused') {
      sfx('pop');
      if (isElectron) {
        tryReaction(2, 640, function () {
          beginAction();
          setExpr('sleepy', 900);
          playSteppedAction('nod', 480);
        });
        return;
      }
      beginAction();
      setExpr('sleepy', 900);
      playAnim('nod', 850);
      say(pick(['先歇一下，我帮你守着进度～', '好，暂停一下，准备好了再叫我。']));
      return;
    }
    if (prev.status === 'paused' && next.status === 'working') {
      sfx('happy');
      if (isElectron) {
        tryReaction(2, 720, function () {
          beginAction();
          setExpr('cheer', 1000);
          playSteppedAction('cheer', 560);
        });
        return;
      }
      beginAction();
      setExpr('cheer', 1100);
      playAnim('cheer', 950);
      spawnBurst('sparkles', 5);
      say(pick(['继续出发！', '好嘞，接着往前推进～']));
      return;
    }
    if (prev.status !== 'working' || next.status !== 'working') return;

    // 真实 Claude 工作阶段变化：轻微动作反馈（限频，避免每个工具都刷屏）
    if (next.source === 'claude' && prev.source === 'claude' && prev.phaseLabel !== next.phaseLabel) {
      var now = Date.now();
      if (now - lastPhaseReactAt < 6000) return;
      lastPhaseReactAt = now;
      sfx('tap');
      if (isElectron) {
        tryReaction(2, 620, function () {
          beginAction();
          setExpr('happy', 900);
          playSteppedAction('nod', 460);
        });
        return;
      }
      beginAction();
      setExpr('happy', 800);
      playAnim('nod', 720);
      spawnBurst('sparkles', 3, { origin: { x: 250, y: 238 } });
      if (now - (window.__momoLastPhaseSay || 0) > 15000) {
        window.__momoLastPhaseSay = now;
        say('正在' + next.phaseLabel + (next.phaseDetail ? '：' + next.phaseDetail : ''), { duration: 2600 });
      }
      return;
    }
    // 外部任务切换阶段
    if (next.source === 'external' && prev.source === 'external' && prev.phaseLabel !== next.phaseLabel) {
      sfx('tap');
      if (isElectron) {
        tryReaction(2, 640, function () {
          beginAction();
          setExpr('happy', 900);
          playSteppedAction('nod', 480);
        });
        return;
      }
      beginAction();
      setExpr('happy', 900);
      playAnim('nod', 800);
      spawnBurst('sparkles', 3, { origin: { x: 250, y: 238 } });
      var pctText = next.progressKnown === false ? (next.stepsCompleted ? '已执行 ' + next.stepsCompleted + ' 步' : '进行中') : (next.progress + '%');
      say('进入「' + next.phaseLabel + '」· ' + pctText);
      return;
    }
    // 演示任务内部阶段切换
    if (prev.taskId === next.taskId && prev.source === next.source &&
        prev.source !== 'external' && prev.source !== 'claude' && prev.phaseIndex !== next.phaseIndex) {
      sfx('tap');
      if (isElectron) {
        tryReaction(2, 640, function () {
          beginAction();
          setExpr('happy', 900);
          playSteppedAction('nod', 480);
        });
        return;
      }
      beginAction();
      setExpr('happy', 900);
      playAnim('nod', 800);
      spawnBurst('sparkles', 3, { origin: { x: 250, y: 238 } });
      say('下一步 · ' + next.phaseLabel);
    }
  }

  function fmtJournalDur(ms) {
    ms = Math.max(0, Number(ms) || 0);
    var m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000);
    if (m < 1) return s + ' 秒';
    if (m < 60) return m + ' 分' + (s ? ' ' + s + ' 秒' : '');
    return Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分';
  }
  function fmtJournalTokens(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(2).replace(/\.?0+$/, '') + ' 亿';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
    return String(Math.round(n));
  }
  function journalPrefs() { return (appSettings && appSettings.journal) || null; }
  function journalRecapText(state) {
    var jp = journalPrefs();
    if (!jp || jp.enabled === false || jp.petNotes === false) return '';
    if (!state || state.status !== 'done') return '';
    var tk = state.tokens || {};
    var total = (Number(tk.inputTotal) || 0) + (Number(tk.outputTotal) || 0) + (Number(tk.cacheReadTotal) || 0) + (Number(tk.cacheWriteTotal) || 0);
    if (!total || !state.elapsedMs) return '';
    return '记进手账啦：' + (state.stepsCompleted || 0) + ' 步 · ' + fmtJournalDur(state.elapsedMs) + ' · ' + fmtJournalTokens(total) + ' tokens';
  }
  function maybeDailyJournalNote() {
    if (!isElectron || !bridge.journalGetOverview) return;
    var jp = journalPrefs();
    if (!jp || jp.enabled === false || jp.dailyNote === false) return;
    var d = new Date();
    var today = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    var seen = '';
    try { seen = localStorage.getItem('momo-journal-daily-note') || ''; } catch (e) { seen = ''; }
    if (seen === today) return;
    if (chatOpen || menuOpen || workspaceOpen || napping || (el.bubble && el.bubble.classList.contains('show'))) return; // 气泡忙：不标记，稍后再试
    Promise.resolve(bridge.journalGetOverview({ range: 'yesterday' })).then(function (data) {
      if (!data || !data.ok || !data.kpis || !data.kpis.prompts) return;
      if (chatOpen || menuOpen || workspaceOpen || napping || (el.bubble && el.bubble.classList.contains('show'))) return;
      try { localStorage.setItem('momo-journal-daily-note', today); } catch (e) { /* ignore */ }
      var k = data.kpis;
      say('昨天你提了 ' + k.prompts + ' 个问题，完成了 ' + k.doneTurns + ' 项工作，有效工作 ' + fmtJournalDur(k.activeMs) + '，我记在手账里啦～', { duration: 5200 });
    }).catch(function () { /* ignore */ });
  }

  function celebrate(state) {
    var who = (state && (state.agentLabel || (state.agentId === 'claude' ? 'Claude' : ''))) || 'Agent';
    var doneText = state && state.source === 'claude'
      ? (who + ' 的任务完成啦！共执行 ' + (state.stepsCompleted || 0) + ' 步，快去看成果～')
      : '任务完成啦！100% 搞定，快去看成果～';
    var recap = journalRecapText(state);
    if (recap) doneText = doneText + ' · ' + recap;
    var sayDuration = recap ? 5800 : 4600;
    if (isElectron) {
      // Electron：逐帧庆祝动作 + 少量短彩带，避免 60fps 长动画把单核拉满
      tryReaction(5, 1150, function () {
        beginAction();
        setExpr('happy', 1800);
        playSteppedAction('celebrate', 820);
        spawnConfetti(4);
        spawnBurst('stars', 2, { origin: { x: 220, y: 255 } });
        say(doneText, { duration: sayDuration, force: true });
        sfx('complete');
      });
      return;
    }
    beginAction();
    setExpr('happy', 3300);
    playAnim('celebrate', 3000);
    spawnConfetti();
    spawnBurst('stars', 7, { origin: { x: 220, y: 255 } });
    later(520, function () { spawnBurst('hearts', 4, { origin: { x: 220, y: 300 } }); });
    say(doneText, { duration: sayDuration, force: true });
    sfx('complete');
  }

  /* ------------------------------ 菜单 ------------------------------ */

  function updateMenu() {
    if (napping) {
      setIcon(el.napIcon, 'sun');
      el.napLabel.textContent = '叫醒我';
    } else {
      setIcon(el.napIcon, 'moon');
      el.napLabel.textContent = '打个盹';
    }

    var menuState = taskState || {};
    var menuKnown = menuState.progressKnown !== false;
    if (menuState.taskId && menuState.status !== 'idle') {
      el.ctxTask.classList.remove('is-idle');
      var menuPct = menuKnown ? (menuState.progress + '%') : ('已执行 ' + (menuState.stepsCompleted || 0) + ' 步');
      if (menuState.status === 'paused') {
        setIcon(el.ctxTaskIcon, 'pause');
        el.ctxTaskKicker.textContent = '任务已暂停 · ' + menuPct;
      } else if (menuState.status === 'done') {
        setIcon(el.ctxTaskIcon, 'checkCircle');
        el.ctxTaskKicker.textContent = '任务已完成 · 查看成果';
      } else {
        setIcon(el.ctxTaskIcon, 'sparkles');
        el.ctxTaskKicker.textContent = '当前任务 · ' + menuPct;
      }
      el.ctxTaskTitle.textContent = menuState.shortTitle || menuState.title;
    } else {
      el.ctxTask.classList.add('is-idle');
      setIcon(el.ctxTaskIcon, isElectron ? 'layers' : 'plus');
      el.ctxTaskKicker.textContent = isElectron ? 'Agent 当前空闲' : '当前没有进行中的任务';
      el.ctxTaskTitle.textContent = isElectron ? '打开实时工作台' : '派一个新任务给 MOMO';
    }

    // 角色与皮肤快速切换
    if (el.ctxSkinsWrap) {
      if (currentCharacter && currentCharacter.skins && currentCharacter.skins.length) {
        el.ctxSkinsWrap.hidden = false;
        if (el.ctxSkinCurrent) el.ctxSkinCurrent.textContent = (currentCharacter.displayName || currentCharacter.name || currentCharacter.id) + ' · ' + (currentCharacter.skinName || '默认');
        if (el.ctxSkins) {
          el.ctxSkins.innerHTML = currentCharacter.skins.map(function (sk) {
            var on = sk.id === currentCharacter.skinId;
            return '<button class="ctx-skin-chip' + (on ? ' is-on' : '') + '" type="button" data-skin-id="' + String(sk.id).replace(/"/g, '&quot;') + '" title="切换到皮肤：' + String(sk.name || sk.id).replace(/"/g, '&quot;') + '">' + String(sk.name || sk.id) + '</button>';
          }).join('');
        }
      } else {
        el.ctxSkinsWrap.hidden = true;
      }
    }

    el.chipPin.classList.toggle('is-on', !!settings.pinned);
    el.chipPinLabel.textContent = settings.pinned ? '已置顶' : '未置顶';
    el.chipMute.classList.toggle('is-on', !!settings.muted);
    setIcon(el.chipMuteIcon, settings.muted ? 'volumeX' : 'volume');
    el.chipMuteLabel.textContent = settings.muted ? '已静音' : '声音';
  }

  function openMenu(x, y) {
    if (chatOpen) closeChat();
    hideBubble();
    hideToast();
    markInteracted();
    menuOpen = true;
    syncMotionClock();
    if (focusState) renderFocus(focusState, true);
    updateMenu();
    el.ctxMenu.hidden = false;
    el.ctxMenu.style.scale = '';

    // 菜单在小比例桌宠下会按 --pet-ui-inv 反向放大；定位必须按「放大后的真实包围盒」计算，
    // 并夹紧在实际可见容器（Electron 为整个窗口，浏览器演示为 petShell）内，避免底部被裁切。
    var W = el.ctxMenu.offsetWidth || 288;
    var H = el.ctxMenu.offsetHeight || 348;
    var wr = el.petWorld.getBoundingClientRect();
    var s = (wr.width / 440) || (petScale || 1);
    if (!isFinite(s) || s <= 0) s = 1;
    var shell = el.petShell ? el.petShell.getBoundingClientRect() : null;
    var bounds = (shell && shell.width > 0 && shell.height > 0)
      ? shell
      : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    // 菜单作为大浮层，尽量保持 100% 设计尺寸（小比例桌宠时按 1/s 反向放大，最大 5 倍），
    // 若容器实在放不下再按 fit 等比缩小
    var inv = Math.max(1, Math.min(5, 1 / s));
    var margin = 8;
    var fit = Math.min(1, (bounds.width - margin * 2) / Math.max(1, W * inv * s), (bounds.height - margin * 2) / Math.max(1, H * inv * s));
    if (fit < 0.999) inv = Math.max(0.25, inv * fit);
    el.ctxMenu.style.scale = inv.toFixed(3);
    var vw = W * inv * s;
    var vh = H * inv * s;
    var minX = bounds.left + margin;
    var maxX = Math.max(minX, bounds.left + bounds.width - vw - margin);
    var minY = bounds.top + margin;
    var maxY = Math.max(minY, bounds.top + bounds.height - vh - margin);
    var vx, vy, oxFrac, oyFrac;
    if (typeof x === 'number' && typeof y === 'number') {
      var cx = wr.left + x * s;
      var cy = wr.top + y * s;
      vx = clamp(cx - vw * 0.27, minX, maxX);
      vy = clamp(cy - vh + Math.min(28, vh * 0.5), minY, maxY);
      oxFrac = clamp((cx - vx) / Math.max(1, vw), 0.08, 0.92);
      oyFrac = clamp((cy - vy) / Math.max(1, vh), 0.08, 0.92);
    } else {
      vx = clamp(bounds.left + (bounds.width - vw) / 2, minX, maxX);
      vy = clamp(bounds.top + margin + 20, minY, maxY);
      oxFrac = 0.56;
      oyFrac = 0.94;
    }
    // 视口/容器坐标 → 440×680 世界坐标（补偿菜单自身 scale 围绕 transform-origin 的偏移）
    var wx = (vx - wr.left) / s;
    var wy = (vy - wr.top) / s;
    var left = wx + (inv - 1) * oxFrac * W;
    var top = wy + (inv - 1) * oyFrac * H;
    el.ctxMenu.style.left = Math.round(left) + 'px';
    el.ctxMenu.style.top = Math.round(top) + 'px';
    el.ctxMenu.style.setProperty('--origin-x', (oxFrac * 100).toFixed(1) + '%');
    el.ctxMenu.style.setProperty('--origin-y', (oyFrac * 100).toFixed(1) + '%');
    el.ctxMenu.style.animation = 'none';
    void el.ctxMenu.offsetWidth;
    el.ctxMenu.style.animation = '';
    refreshMousePassthrough();
  }

  function closeMenu() {
    if (!menuOpen) return;
    menuOpen = false;
    el.ctxMenu.hidden = true;
    refreshMousePassthrough();
    syncMotionClock();
  }

  /* ------------------------------ 互动动作 ------------------------------ */

  function wakeUp(silent) {
    if (!napping) return;
    napping = false;
    clearInterval(zzzTimer);
    zzzTimer = null;
    clearTimeout(zzzSpawnTimer);
    el.petWorld.classList.remove('is-sleep');
    clearAction();
    applyBaseMotion();
    runtimeTickChanged();
    if (!silent) {
      playAnim('wake', 820);
      setExpr('happy', 1000);
      spawnBurst('sparkles', 5, { origin: { x: 220, y: 270 } });
      say(charLine('wake', ['我醒啦！刚刚梦到任务全部完成了～', '唔…睡得好香！现在满血复活啦～']));
      sfx('pop');
    }
    if (menuOpen) updateMenu();
  }

  function goToSleep() {
    beginAction();
    napping = true;
    el.petWorld.classList.add('is-sleep');
    applyBaseMotion();
    runtimeTickChanged();
    setExpr('sleepy', 0);
    hideToast();
    say(charLine('sleep', ['那我眯一小会儿…有事就戳戳我']), { duration: 3200 });
    sfx('sleep');
    spawnZzz(true);
    clearInterval(zzzTimer);
    zzzTimer = setInterval(function () { if (napping) spawnZzz(false); }, 980);
    if (menuOpen) updateMenu();
  }

  function runMood() {
    if (napping) {
      wakeUp();
      return;
    }
    markInteracted();
    var working = taskState && taskState.status === 'working';
    var moods = [
      {
        expr: 'happy', exprMs: 1500, anim: 'jump', animMs: 700, sound: 'happy',
        text: working ? pick(['任务在跑，我也在认真陪你呀～', '嘿嘿，被你戳到啦！任务也在顺利推进哦～']) : pick(['嘿嘿，被你戳到啦！', '今天也要元气满满呀～', '见到你就很开心！']),
        fx: function () {
          spawnBurst('hearts', 5, { origin: { x: 220, y: 292 } });
          spawnBurst('stars', 3, { origin: { x: 220, y: 252 } });
        }
      },
      {
        expr: 'none', anim: 'tilt', animMs: 1350, sound: 'tap',
        text: working ? pick(['嗯？是来检查进度的吗？点我头顶看看～', '怎么啦？我在听呢。']) : pick(['嗯？你刚刚叫我吗？', '咦，我帽檐上沾了什么东西吗？']),
        fx: function () { spawnBurst('questions', 3, { origin: { x: 270, y: 232 } }); }
      },
      {
        expr: 'shy', exprMs: 1800, anim: 'shy', animMs: 1500, sound: 'pop',
        text: pick(['别、别一直盯着我看啦…', '被你这样看着，脸都要红成水蜜桃了…', '帽檐压低一点，假装无事发生…']),
        fx: function () { spawnBurst('hearts', 4, { origin: { x: 220, y: 312 }, spreadX: 72 }); }
      },
      {
        expr: 'cheer', exprMs: 1400, anim: 'cheer', animMs: 1080, sound: 'sparkle',
        text: pick(['有事就交给我吧！', '看我的，保证完成任务！', '帽檐一压，干劲满满！']),
        fx: function () { spawnBurst('stars', 6, { origin: { x: 220, y: 268 } }); }
      },
      {
        expr: 'wink', exprMs: 1400, anim: 'wiggle', animMs: 900, sound: 'happy',
        text: pick(['偷偷告诉你：我一直在给你加油哦～', '眨眼暗号收到！今天也请多指教～', '嘿嘿，这个 wink 只送给你。']),
        fx: function () { spawnBurst('sparkles', 5, { origin: { x: 250, y: 278 } }); }
      },
      {
        expr: 'sleepy', exprMs: 1600, anim: 'nod', animMs: 1050, sound: 'sleep',
        text: pick(['哈啊…让我眯一小会儿…', '唔…就闭眼三秒钟…', '吃饱了就想犯困，奇怪…']),
        fx: function () { spawnZzz(false); }
      }
    ];
    var mood = moods[moodIndex % moods.length];
    moodIndex += 1;
    beginAction();
    if (mood.expr !== 'none') setExpr(mood.expr, mood.exprMs);
    playAnim(mood.anim, mood.animMs);
    mood.fx();
    say(mood.text);
    sfx(mood.sound);
  }

  function runAction(action) {
    markInteracted();
    if (action === 'pat') {
      beginAction();
      setExpr('happy', 1500);
      playAnim('pat', 950);
      spawnBurst('hearts', 6, { origin: { x: 220, y: 232 }, spreadX: 64, spreadY: 24 });
      say(charLine('pat', ['嘿嘿，最喜欢被摸头啦～', '再摸一下下…就一下！', '帽檐要被你揉歪啦～', '唔…好舒服，像晒到了太阳。']));
      sfx('pop');
    } else if (action === 'feed') {
      beginAction();
      setExpr('none', 0);
      playAnim('nod', 520);
      var candy = D.createElement('span');
      candy.className = 'flying-candy';
      candy.innerHTML = Icons.icon('candy');
      el.stage.appendChild(candy);
      say('哇，是给我的吗？', { duration: 1300 });
      sfx('pop');
      later(610, function () {
        if (candy.parentNode) candy.remove();
        setExpr('eat', 1400);
        playAnim('eat', 1080);
        spawnBurst('hearts', 4, { origin: { x: 220, y: 362 }, spreadX: 46, spreadY: 18 });
        spawnBurst('candies', 3, { origin: { x: 220, y: 362 }, spreadX: 36, spreadY: 14 });
        say(pick(['嗷呜～是草莓味的！能量 +1', '谢谢投喂！甜甜的，正好补充灵感～', '好吃！吃完这颗，我还能再陪你久一点～']));
        sfx('happy');
      });
    } else if (action === 'chat') {
      openChat();
    } else if (action === 'dance') {
      beginAction();
      setExpr('happy', 2500);
      playAnim('dance', 2600);
      spawnBurst('notes', 4, { origin: { x: 220, y: 324 } });
      later(360, function () { spawnBurst('notes', 3, { origin: { x: 220, y: 292 } }); });
      later(720, function () { spawnBurst('sparkles', 5, { origin: { x: 220, y: 262 } }); });
      say(charLine('dance', ['看我的帽子舞步！♪']), { duration: 2800 });
      sfx('sparkle');
    } else if (action === 'nap') {
      if (napping) {
        wakeUp();
      } else if (taskState && taskState.status === 'working' && !napping) {
        beginAction();
        setExpr('wink', 1300);
        playAnim('wiggle', 900);
        say('任务还在跑呢，等它完成我再眯一会儿～');
        sfx('pop');
      } else {
        goToSleep();
      }
    } else if (action === 'cheer') {
      beginAction();
      setExpr('cheer', 1500);
      playAnim('cheer', 1050);
      spawnBurst('stars', 8, { origin: { x: 220, y: 266 } });
      later(300, function () { spawnBurst('sparkles', 4, { origin: { x: 220, y: 300 } }); });
      say(pick(['你超棒的！难题看到你都要绕道走～', '深呼吸，一步一步来，我陪你！', '今天也请多多相信自己呀！', '别怕，先做五分钟，剩下的我陪你一起扛～']));
      sfx('sparkle');
    }
  }

  /* ------------------------------ 聊天 ------------------------------ */

  function scrollChat() {
    el.chatMsgs.scrollTop = el.chatMsgs.scrollHeight;
  }
  function addChatMsg(role, text) {
    var wrap = D.createElement('div');
    wrap.className = 'msg msg-' + role;
    if (role === 'pet') {
      var ava = D.createElement('span');
      ava.className = 'msg-ava';
      var img = D.createElement('img');
      img.src = '../../assets/avatar.png';
      img.alt = '';
      ava.appendChild(img);
      wrap.appendChild(ava);
    }
    var bubble = D.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = text;
    wrap.appendChild(bubble);
    el.chatMsgs.appendChild(wrap);
    scrollChat();
    return wrap;
  }
  function addChatTyping() {
    var wrap = D.createElement('div');
    wrap.className = 'msg msg-pet is-typing';
    var ava = D.createElement('span');
    ava.className = 'msg-ava';
    var img = D.createElement('img');
    img.src = '../../assets/avatar.png';
    img.alt = '';
    ava.appendChild(img);
    wrap.appendChild(ava);
    var bubble = D.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.innerHTML = '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>';
    wrap.appendChild(bubble);
    el.chatMsgs.appendChild(wrap);
    scrollChat();
    return wrap;
  }

  function openChat() {
    closeMenu();
    hideBubble();
    hideToast();
    markInteracted();
    chatOpen = true;
    el.chatPanel.hidden = false;
    syncMotionClock();
    scrollChat();
    setTimeout(function () {
      if (chatOpen) el.chatInput.focus({ preventScroll: true });
      scrollChat();
    }, 90);
    setExpr('happy', 900);
    sfx('tap');
    refreshMousePassthrough();
  }
  function closeChat() {
    if (!chatOpen) return;
    chatOpen = false;
    if (chatRequestId && isElectron && bridge.aiCancelChat) {
      Promise.resolve(bridge.aiCancelChat(chatRequestId)).catch(function () { /* ignore */ });
    }
    chatRequestId = null;
    el.chatPanel.hidden = true;
    clearTimeout(typingTimer);
    if (typingEl && typingEl.parentNode) typingEl.remove();
    typingEl = null;
    if (chatStreamEl && chatStreamEl.parentNode) chatStreamEl.remove();
    chatStreamEl = null;
    chatStreamText = '';
    chatBusy = false;
    if (el.chatStop) el.chatStop.hidden = true;
    el.chatInput.blur();
    refreshMousePassthrough();
    syncMotionClock();
  }

  function buildReply(input) {
    var t = String(input || '').trim();
    var s = taskState || {};

    if (/(累|困|烦|难过|崩溃|压力|焦虑|不想|好卷|加班|委屈)/.test(t)) {
      return { text: '辛苦啦，先深呼吸一下。任务可以慢一点，我陪你把它拆成一小步一小步的，好不好？', expr: 'shy', anim: 'nod', sound: 'sleep', fx: ['hearts', 2] };
    }
    if (/(笑话|逗我|无聊|开心一下|搞笑)/.test(t)) {
      return {
        text: pick([
          '为什么云朵从不迷路？因为它一直跟着风走呀。☁️ 嘿嘿，是不是有点冷～',
          '番茄走路摔了一跤，站起来说：「哎呀，我变成番茄酱了。」🍅',
          '为什么电脑总是很冷？因为它开了太多 Windows。🪟 嘘，这个只许笑三秒。'
        ]),
        expr: 'happy', anim: 'wiggle', sound: 'happy', fx: ['sparkles', 3]
      };
    }
    if (/(加油|鼓励|打气|紧张|害怕|不自信|答辩|面试|汇报|考试|怎么办)/.test(t)) {
      return { text: '你已经准备得很充分啦！先把第一小步做完，剩下的交给时间，也交给我～', expr: 'cheer', anim: 'cheer', sound: 'sparkle', fx: ['stars', 6] };
    }
    if (/(在忙|任务|进度|做什么|干嘛|工作|做到哪)/.test(t)) {
      var msg;
      if (s.status === 'working') {
        var pctPart = s.progressKnown === false
          ? ('已经执行了 ' + (s.stepsCompleted || 0) + ' 步')
          : ('进度 ' + s.progress + '%');
        var agentName = s.agentLabel ? s.agentLabel + ' ' : '';
        msg = '我现在正在跟进' + agentName + '的任务，处于「' + s.phaseLabel + '」' + (s.phaseDetail ? ' · ' + s.phaseDetail : '') + '，' + pctPart + '！点我头顶的小胶囊，能看到实时工作台哦～';
      }
      else if (s.status === 'paused') msg = '任务暂停在「' + s.phaseLabel + '」啦，点我头顶的小胶囊查看详情。';
      else if (s.status === 'done') msg = '刚才的任务已经完成啦！共执行了 ' + (s.stepsCompleted || 0) + ' 步，去工作台看看成果吧～';
      else {
        var idleWho = (s && s.agentLabel) || 'Agent';
        msg = isElectron ? idleWho + ' 现在是空闲状态，一有新的工作开始，我就会在桌面上实时汇报～' : '我现在是待机模式，随时可以接新任务。点头顶的「派个小任务」就能安排我～';
      }
      return { text: msg, expr: 'none', anim: 'tilt', sound: 'tap', fx: ['questions', 2] };
    }
    if (/(名字|你是谁|叫什么|介绍)/.test(t)) {
      return { text: '我叫 MOMO，也有朋友叫我「帽帽」——因为我的藏蓝色棒球帽从来不离身！我是你的桌面小搭子。', expr: 'happy', anim: 'jump', sound: 'happy', fx: ['hearts', 3] };
    }
    if (/(喜欢|爱你|贴贴|抱抱)/.test(t)) {
      return { text: '我也超喜欢和你待在一起！你忙的时候我就在旁边安静陪着，不吵你～', expr: 'shy', anim: 'shy', sound: 'pop', fx: ['hearts', 5] };
    }
    if (/(糖|吃|饿|奶茶|咖啡|零食)/.test(t)) {
      return { text: '甜食能让人开心，但记得也喝点水呀。对了，右键点我还能「投喂糖果」呢！', expr: 'happy', anim: 'nod', sound: 'happy', fx: ['candies', 3] };
    }
    if (/(晚安|睡觉|休息|拜拜|再见)/.test(t)) {
      return { text: '晚安，今天辛苦啦。把任务放心交给我记住，明天醒来我们再继续～', expr: 'sleepy', anim: 'nod', sound: 'sleep', fx: 'zzz' };
    }
    if (/(谢谢|感谢|辛苦你)/.test(t)) {
      return { text: '不客气！能帮上你一点点，我就开心得帽檐都要翘起来啦～', expr: 'happy', anim: 'jump', sound: 'happy', fx: ['hearts', 3] };
    }
    if (/(夸|棒|厉害|可爱|帅|好看)/.test(t)) {
      return { text: '嘿嘿，被夸得脸都热了…你也很棒呀！能认真生活、认真完成任务的人，都超级厉害。', expr: 'shy', anim: 'shy', sound: 'pop', fx: ['hearts', 4] };
    }
    if (/(你好|嗨|hi|hello|在吗|哈喽)/i.test(t)) {
      return { text: pick(['我在呀！随时待命～ 今天想聊点什么？', '嗨嗨！看到你来，我的帽檐都精神啦。']), expr: 'happy', anim: 'wiggle', sound: 'happy', fx: ['sparkles', 3] };
    }
    return {
      text: pick([
        '嗯嗯，我在认真听呢，然后呢？',
        '原来是这样呀～那你现在感觉怎么样？',
        '我记住啦。要不要顺便看看任务进度？点我头顶的小胶囊就行～',
        '嘿嘿，和你聊天比待机有意思多啦！'
      ]),
      expr: pick(['none', 'happy', 'shy']),
      anim: pick(['nod', 'tilt', 'wiggle']),
      sound: 'tap',
      fx: ['sparkles', 2]
    };
  }

  function reactChatReply(reply) {
    beginAction();
    if (reply && reply.expr && reply.expr !== 'none') setExpr(reply.expr, 2300);
    if (reply && reply.anim) playAnim(reply.anim, 1350);
    if (reply && reply.sound) sfx(reply.sound);
    if (reply && reply.fx === 'zzz') spawnZzz(false);
    else if (reply && Array.isArray(reply.fx)) spawnBurst(reply.fx[0], reply.fx[1], { origin: { x: 228, y: 300 } });
  }

  function replyLocally(t) {
    chatBusy = true;
    typingTimer = setTimeout(function () {
      if (!chatOpen) { chatBusy = false; return; }
      typingEl = addChatTyping();
    }, 160);
    setTimeout(function () {
      if (!chatOpen) { chatBusy = false; return; }
      if (typingEl && typingEl.parentNode) typingEl.remove();
      typingEl = null;
      chatBusy = false;
      var reply = buildReply(t);
      addChatMsg('pet', reply.text);
      reactChatReply(reply);
    }, 820);
  }

  function chatConversationKey() {
    if (taskState && taskState.sessionKey) return taskState.sessionKey;
    if (taskState && taskState.sessionId) return 'claude:' + taskState.sessionId;
    return 'default';
  }

  function runAiChat(t) {
    chatStreamText = '';
    chatRequestId = null;
    if (el.chatStop) el.chatStop.hidden = false;
    var wrap = addChatMsg('pet', '');
    wrap.classList.add('is-streaming');
    var bubble = wrap.querySelector('.msg-bubble');
    bubble.innerHTML = '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>';
    chatStreamEl = wrap;
    var gotDelta = false;
    var offDelta = bridge.onAiChatDelta ? bridge.onAiChatDelta(function (ev) {
      if (!chatStreamEl || !ev || typeof ev.delta !== 'string') return;
      if (!gotDelta) { gotDelta = true; bubble.textContent = ''; }
      chatStreamText += ev.delta;
      bubble.textContent = chatStreamText;
      scrollChat();
    }) : null;
    var offStart = bridge.onAiChatStart ? bridge.onAiChatStart(function (ev) {
      if (ev && ev.requestId) chatRequestId = ev.requestId;
    }) : null;

    function cleanup() {
      if (typeof offDelta === 'function') offDelta();
      if (typeof offStart === 'function') offStart();
      if (el.chatStop) el.chatStop.hidden = true;
      chatRequestId = null;
    }

    Promise.resolve(bridge.aiChat({ conversationKey: chatConversationKey(), message: t })).then(function (res) {
      cleanup();
      if (res && res.ok) {
        chatStreamText = res.reply || chatStreamText;
        if (bubble) bubble.textContent = chatStreamText;
        if (chatStreamEl) chatStreamEl.classList.remove('is-streaming');
        reactChatReply({ expr: 'happy', anim: 'nod', sound: 'tap', fx: ['sparkles', 2] });
      } else if (res && (res.code === 'AI_NOT_CONFIGURED' || res.code === 'AI_DISABLED')) {
        if (chatStreamEl && chatStreamEl.parentNode) chatStreamEl.remove();
        chatStreamEl = null; chatStreamText = ''; chatBusy = false;
        replyLocally(t);
        return;
      } else {
        var aborted = res && res.code === 'ABORTED';
        var txt = aborted ? (chatStreamText || '（已停止生成）') : ('（' + ((res && res.message) || 'AI 暂时无法回复') + '）');
        if (bubble) bubble.textContent = txt;
        if (chatStreamEl) {
          chatStreamEl.classList.remove('is-streaming');
          if (!aborted) chatStreamEl.classList.add('stream-error');
        }
        if (!aborted) sfx('tap');
      }
      chatBusy = false;
      chatStreamEl = null;
      chatStreamText = '';
    }).catch(function () {
      cleanup();
      if (chatStreamEl && chatStreamEl.parentNode) chatStreamEl.remove();
      chatStreamEl = null; chatStreamText = ''; chatBusy = false;
      replyLocally(t);
    });
  }

  function handleUserMessage(text) {
    var t = String(text || '').trim().slice(0, 300);
    if (!t || chatBusy || !chatOpen) return;
    markInteracted();
    addChatMsg('user', t);
    el.chatInput.value = '';
    chatBusy = true;
    if (isElectron && bridge.aiChat && aiConfig && aiConfig.enabled) {
      runAiChat(t);
      return;
    }
    replyLocally(t);
  }

  /* ------------------------------ 任务台入口 ------------------------------ */

  function openTaskWorkspace(opts) {
    opts = opts || {};
    closeMenu();
    closeChat();
    hideBubble();
    hideToast();
    markInteracted();
    if (isElectron) {
      bridge.openTask(opts);
      sfx('tap');
      return;
    }
    if (workspaceOpen) {
      if (opts.view === 'journal' && el.workspaceFrame.src.indexOf('view=journal') < 0) {
        el.workspaceFrame.src = '../task/index.html?embed=1&view=journal&t=' + Date.now();
      }
      return;
    }
    workspaceOpen = true;
    el.workspaceOverlay.hidden = false;
    syncMotionClock();
    el.workspaceFrame.src = '../task/index.html?embed=1' + (opts.compose ? '&compose=1' : '') + (opts.view === 'journal' ? '&view=journal' : '') + '&t=' + Date.now();
    sfx('tap');
  }
  function closeWorkspace() {
    if (!workspaceOpen) return;
    workspaceOpen = false;
    el.workspaceOverlay.hidden = true;
    el.workspaceFrame.src = 'about:blank';
    syncMotionClock();
  }

  /* ------------------------------ 指令处理（来自任务台 / 外部桥接） ------------------------------ */

  function startFeedbackBubble(state, text) {
    if (napping) wakeUp(true);
    beginAction();
    setExpr('cheer', 1500);
    playAnim('jump', 720);
    spawnBurst('sparkles', 6, { origin: { x: 220, y: 270 } });
    say(text, { duration: 3200 });
    sfx('happy');
    return state;
  }

  function handleCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return;
    if (cmd.type === 'set-scale') {
      var sc = Number(cmd.scale);
      if (isFinite(sc) && sc > 0) {
        applyScaleVisual(Math.min(clamp(sc, MIN_PET_SCALE, MAX_PET_SCALE), effectiveMaxScale()));
        if (resizeDrag) updateResizeBadge();
      }
      return;
    }
    if (cmd.type === 'motion-governor') {
      var nextAutoEco = !!cmd.autoEco;
      if (nextAutoEco !== motionAutoEco) {
        motionAutoEco = nextAutoEco;
        applyMotionMode();
      }
      return;
    }
    if (isElectron) {
      if (cmd.type === 'focus-reminder') {
        if (napping) wakeUp(true);
        beginAction();
        setExpr(cmd.kind === 'break-done' || cmd.kind === 'focus-done' ? 'happy' : 'wink', 2200);
        playSteppedAction(cmd.kind === 'sedentary' ? 'tilt' : 'nod', 520);
        say(cmd.message || '专注计时到点啦～', { duration: 5400, force: true });
        if (cmd.sound !== false) sfx(cmd.kind === 'focus-done' ? 'complete' : 'attention');
        return;
      }
      if (cmd.type === 'health-alert') {
        if (napping) wakeUp(true);
        beginAction();
        setExpr(cmd.level === 'critical' ? 'wink' : 'shy', 2400);
        playSteppedAction('tilt', 520);
        var alertText = (cmd.title ? cmd.title + '：' : '') + (cmd.message || '电脑状态需要留意一下');
        say(alertText, { duration: 5600, force: true });
        if (cmd.sound !== false) sfx('attention');
        return;
      }
      if (cmd.type === 'approval-expired') {
        miniToast(cmd.message || '等待确认已超时，请回到原窗口处理');
        return;
      }
      if (cmd.type === 'approval-alert') {
        var lowConf = !!(cmd.approval && cmd.approval.confidence === 'low');
        // 启发式“可能在等待确认”是低置信度弱提示：不弹气泡、不响提示音、不重绘，避免打扰和误报
        if (lowConf) return;
        if (napping) wakeUp(true);
        setExpr('wink', 2200);
        say(cmd.message || '有任务在等你确认哦～', { duration: 5200, force: true });
        if (cmd.sound !== false) sfx('attention');
      }
      return;
    }
    switch (cmd.type) {
      case 'pause':
        engine.pause();
        break;
      case 'resume':
        engine.resume();
        break;
      case 'toggle':
        engine.toggle();
        break;
      case 'restart': {
        var st = engine.restart();
        if (st) startFeedbackBubble(st, '重新出发！这次我会更稳的～');
        break;
      }
      case 'start-task': {
        var s2 = engine.startTask(cmd.taskId || 'feedback');
        startFeedbackBubble(s2, '新任务收到，马上开工！');
        break;
      }
      case 'start-custom': {
        var s3 = engine.startCustom({ title: cmd.title, category: cmd.category });
        startFeedbackBubble(s3, '「' + (s3.shortTitle || s3.title) + '」收到！我这就开始～');
        break;
      }
      case 'idle':
        engine.resetIdle();
        if (!napping) {
          beginAction();
          setExpr('none', 0);
          playAnim('nod', 800);
          say('我先待机啦，有任务随时叫我～', { duration: 2700 });
        }
        break;
      case 'external-task':
        handleExternal(cmd.payload);
        break;
      default:
        break;
    }
  }

  function handleExternal(payload) {
    if (!payload || typeof payload !== 'object') return;
    var before = engine.getState();
    var next = engine.applyExternal(payload);
    if (!next) return;

    if (next.status === 'idle') {
      if (!napping) say('任务来源清空啦，我先待机等你～', { duration: 2400 });
      return;
    }
    var switched = before.taskId !== next.taskId || before.title !== next.title || before.source !== 'external';
    if (switched) {
      if (napping) wakeUp(true);
      beginAction();
      setExpr('happy', 1500);
      playAnim('jump', 720);
      spawnBurst('sparkles', 5, { origin: { x: 220, y: 262 } });
      say('收到新任务「' + (next.shortTitle || next.title) + '」，我盯紧进度！', { duration: 3100 });
      sfx('happy');
    }
  }

  /* ------------------------------ 拖拽 ------------------------------ */

  function resetTilt() {
    tiltPending = null;
    if (tiltRaf) { cancelAnimationFrame(tiltRaf); tiltRaf = 0; }
    el.petTilt.style.setProperty('--rx', '0deg');
    el.petTilt.style.setProperty('--ry', '0deg');
  }
  function moveBrowserShell(dx, dy) {
    if (!shellPos) {
      var r = el.petShell.getBoundingClientRect();
      shellPos = { left: r.left, top: r.top };
      el.petShell.style.left = r.left + 'px';
      el.petShell.style.top = r.top + 'px';
      el.petShell.style.right = 'auto';
      el.petShell.style.bottom = 'auto';
      el.petShell.style.marginRight = '0';
    }
    shellPos.left += dx;
    shellPos.top += dy;
    el.petShell.style.left = shellPos.left + 'px';
    el.petShell.style.top = shellPos.top + 'px';
  }
  function clampBrowserShell() {
    if (!shellPos) return;
    var rect = el.petShell.getBoundingClientRect();
    var maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    var maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    shellPos.left = clamp(shellPos.left, 8, maxLeft);
    shellPos.top = clamp(shellPos.top, 8, maxTop);
    el.petShell.style.left = shellPos.left + 'px';
    el.petShell.style.top = shellPos.top + 'px';
  }
  function onPetPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    forceInteractiveMouse();
    drag = {
      startX: e.screenX, startY: e.screenY,
      lastX: e.screenX, lastY: e.screenY,
      moved: false, pointerId: e.pointerId
    };
    try { el.petHit.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }
  function onPetPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    var tx = e.screenX - drag.startX;
    var ty = e.screenY - drag.startY;
    if (!drag.moved && Math.sqrt(tx * tx + ty * ty) > 5) {
      drag.moved = true;
      el.petWorld.classList.add('is-dragging');
      clearAction();
      hideBubble();
      hideToast();
      markInteracted();
      resetTilt();
      syncMotionClock();
    }
    if (drag.moved) {
      var dx = e.screenX - drag.lastX;
      var dy = e.screenY - drag.lastY;
      drag.lastX = e.screenX;
      drag.lastY = e.screenY;
      if (isElectron) {
        if (window.petAPI && window.petAPI.dragPet) window.petAPI.dragPet(dx, dy);
      } else {
        moveBrowserShell(dx, dy);
      }
    }
  }
  function onPetPointerEnd(e) {
    if (!drag) return;
    if (e && e.pointerId != null && drag.pointerId != null && e.pointerId !== drag.pointerId) return;
    var moved = drag.moved;
    var pid = drag.pointerId;
    drag = null;
    try { el.petHit.releasePointerCapture(pid); } catch (err) { /* ignore */ }
    if (!moved) return;
    justDragged = true;
    clearTimeout(suppressTimer);
    suppressTimer = setTimeout(function () { justDragged = false; }, 180);
    el.petWorld.classList.remove('is-dragging');
    if (isElectron) {
      if (window.petAPI && window.petAPI.endDragPet) window.petAPI.endDragPet();
    } else {
      clampBrowserShell();
    }
    beginAction();
    setExpr('none', 0);
    playAnim('oops', 740);
    spawnBurst('questions', 2, { origin: { x: 260, y: 236 } });
    say(charLine('drag', ['呼…换个位置继续陪你！', '这里视野不错，我就坐这儿啦～']));
    sfx('pop');
    refreshMousePassthrough();
    syncMotionClock();
  }

  /* ------------------------------ 缩放手柄拖拽 ------------------------------ */

  function resizePointer(e) {
    // 窗口尺寸固定（Electron 与浏览器演示都不会在缩放时移动窗口），视口坐标稳定可靠
    return { x: e.clientX, y: e.clientY };
  }
  function updateResizeBadge() {
    if (el.resizeBadge) el.resizeBadge.textContent = Math.round(petScale * 100) + '%';
  }
  function onResizePointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
    closeChat();
    hideBubble();
    hideToast();
    markInteracted();
    resetTilt();
    var wr = el.petWorld.getBoundingClientRect();
    var hr = el.petResize.getBoundingClientRect();
    var s = petScale || 1;
    // 手柄中心相对世界坐标底边中点（缩放锚点）的向量
    var hx = ((hr.left + hr.width / 2) - wr.left) / s - PET_BASE_W / 2;
    var hy = Math.abs(((hr.top + hr.height / 2) - wr.top) / s - PET_BASE_H);
    if (hx * hx + hy * hy < 16) { hx = 167; hy = 51; }
    var p = resizePointer(e);
    resizeDrag = {
      pointerId: e.pointerId,
      startX: p.x,
      startY: p.y,
      startScale: petScale,
      hx: Math.max(24, hx),
      hy: hy
    };
    try { el.petResize.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    forceInteractiveMouse();
    el.petWorld.classList.add('is-resizing');
    syncMotionClock();
    el.resizeBadge.hidden = false;
    updateResizeBadge();
    sfx('tap');
  }
  function onResizePointerMove(e) {
    if (!resizeDrag || e.pointerId !== resizeDrag.pointerId) return;
    e.preventDefault();
    var p = resizePointer(e);
    var dx = p.x - resizeDrag.startX;
    var dy = p.y - resizeDrag.startY;
    var denom = resizeDrag.hx * resizeDrag.hx + resizeDrag.hy * resizeDrag.hy;
    // 向右/向下拖 = 放大，向左/向上拖 = 缩小；手柄投影跟随指针
    var ds = (dx * resizeDrag.hx + dy * resizeDrag.hy) / denom;
    var next = clamp(resizeDrag.startScale + ds, MIN_PET_SCALE, effectiveMaxScale());
    if (Math.abs(next - petScale) < 0.002) return;
    commitScale(next);
  }
  function finishResize() {
    if (!resizeDrag) return;
    var changed = Math.abs(petScale - resizeDrag.startScale) > 0.01;
    var pid = resizeDrag.pointerId;
    resizeDrag = null;
    try { el.petResize.releasePointerCapture(pid); } catch (err) { /* ignore */ }
    el.petWorld.classList.remove('is-resizing');
    el.resizeBadge.hidden = true;
    if (!isElectron) {
      settings.scale = petScale;
      saveSettings();
    }
    if (changed) {
      miniToast('大小已调整为 ' + Math.round(petScale * 100) + '%');
      sfx('pop');
    }
    // 缩放结束后由主进程按「可见桌宠区域」校正窗口位置，保证贴边缩放时不跑出屏幕
    if (isElectron && bridge.endPetScale) {
      Promise.resolve(bridge.endPetScale()).catch(function () { /* ignore */ });
    }
    refreshMousePassthrough();
    syncMotionClock();
  }
  function onResizePointerUp(e) {
    if (!resizeDrag) return;
    if (e && e.pointerId != null && resizeDrag.pointerId != null && e.pointerId !== resizeDrag.pointerId) return;
    finishResize();
  }

  /* ------------------------------ 角色 / 皮肤 ------------------------------ */

  function setPatchRect(node, rect) {
    if (!node || !rect) return;
    node.style.left = (Number(rect.x) * 100) + '%';
    node.style.top = (Number(rect.y) * 100) + '%';
    node.style.width = (Number(rect.w) * 100) + '%';
    node.style.height = (Number(rect.h) * 100) + '%';
  }
  function applyAvatar(src) {
    if (!src) return;
    D.querySelectorAll('.ctx-avatar, .chat-ava img, .msg-ava img').forEach(function (img) { img.src = src; });
  }
  // 分层微动图层（rig.layers）：透明 PNG 图层或 CSS 程序化形状，坐标以 440×680 舞台为基准
  function clearRig() {
    if (!el.rigLayer) return;
    while (el.rigLayer.firstChild) el.rigLayer.removeChild(el.rigLayer.firstChild);
  }
  function renderRig(payload) {
    clearRig();
    rigLayersMeta = [];
    if (!el.rigLayer) return;
    var rig = payload && payload.rig;
    var layers = rig && Array.isArray(rig.layers) ? rig.layers : [];
    var sp = payload && payload.sprite ? payload.sprite : { offsetX: 98, offsetY: 159 };
    var ox = Number(sp.offsetX) || 0;
    var oy = Number(sp.offsetY) || 0;
    layers.forEach(function (layer, idx) {
      if (!layer || typeof layer !== 'object') return;
      var node = D.createElement('div');
      node.className = 'rig-layer';
      node.setAttribute('data-rig-id', String(layer.id || ('layer' + idx)));
      node.style.zIndex = layer.z === 'back' ? '-1' : '5';
      node.style.left = (Number(layer.x) - ox) + 'px';
      node.style.top = (Number(layer.y) - oy) + 'px';
      node.style.width = Math.max(4, Number(layer.w) || 100) + 'px';
      node.style.height = Math.max(4, Number(layer.h) || 100) + 'px';
      if (layer.color) node.style.setProperty('--rig-color', layer.color);
      if (layer.color2) node.style.setProperty('--rig-color-2', layer.color2);
      if (layer.duration) node.style.setProperty('--rig-dur', Number(layer.duration) + 's');
      if (layer.delay) node.style.setProperty('--rig-delay', Number(layer.delay) + 's');
      if (layer.opacity != null) node.style.setProperty('--rig-op', String(Number(layer.opacity)));
      if (Array.isArray(layer.origin)) node.style.transformOrigin = (Number(layer.origin[0]) * 100) + '% ' + (Number(layer.origin[1]) * 100) + '%';
      if (layer.motion) node.setAttribute('data-motion', String(layer.motion));
      if (layer.dataUrl) {
        var img = D.createElement('img');
        img.className = 'rig-img';
        img.src = layer.dataUrl;
        img.draggable = false;
        img.alt = '';
        node.appendChild(img);
      } else {
        node.classList.add('rig-shape', 'rig-shape-' + String(layer.shape || 'aura'));
      }
      el.rigLayer.appendChild(node);
      rigLayersMeta.push({
        node: node,
        motion: layer.motion ? String(layer.motion) : '',
        dur: Number(layer.duration) || 3,
        delay: Number(layer.delay) || 0,
        op: layer.opacity != null ? Number(layer.opacity) : 1
      });
    });
  }
  function hexToRgba(hex, alpha) {
    var m = String(hex || '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return null;
    var h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
  }
  function applyCharacter(payload) {
    if (!payload || typeof payload !== 'object') return;
    currentCharacter = payload;
    // 1) 主题色
    var th = payload.theme || {};
    var rootStyle = D.documentElement.style;
    var varMap = {
      pink: '--pink', pinkDeep: '--pink-deep', sky: '--sky', skyDeep: '--sky-deep',
      lilac: '--lilac', navy: '--navy', navy2: '--navy-2', navy3: '--navy-3',
      pillFrom: '--pill-from', pillTo: '--pill-to'
    };
    Object.keys(varMap).forEach(function (k) {
      if (!th[k]) return;
      if (k === 'pillFrom' || k === 'pillTo') {
        var rgba = hexToRgba(th[k], 0.95);
        rootStyle.setProperty(varMap[k], rgba || th[k]);
      } else {
        rootStyle.setProperty(varMap[k], th[k]);
      }
    });
    if (th.pink) {
      var pg = hexToRgba(th.pink, 0.55);
      if (pg) rootStyle.setProperty('--pink-glow', pg);
    }
    if (Array.isArray(th.ring)) {
      if (th.ring[0]) rootStyle.setProperty('--ring-a', th.ring[0]);
      if (th.ring[1]) rootStyle.setProperty('--ring-b', th.ring[1]);
      if (th.ring[2]) rootStyle.setProperty('--ring-c', th.ring[2]);
      var ga = hexToRgba(th.ring[0], 0.44);
      var gb = hexToRgba(th.ring[1] || th.ring[0], 0.3);
      if (ga) rootStyle.setProperty('--ring-glow-a', ga);
      if (gb) rootStyle.setProperty('--ring-glow-b', gb);
    }
    // 粒子配色跟随皮肤主题
    if (th.pink) COLORS.pink = th.pink;
    if (th.pinkDeep) COLORS.rose = th.pinkDeep;
    if (th.sky) COLORS.sky = th.sky;
    if (th.lilac) COLORS.lilac = th.lilac;
    // 2) 立绘与头像
    if (payload.sprite) {
      var spw = Math.max(40, Number(payload.sprite.width) || 244);
      var sph = Math.max(40, Number(payload.sprite.height) || 469);
      var spx = payload.sprite.offsetX != null ? Number(payload.sprite.offsetX) : 98;
      var spy = payload.sprite.offsetY != null ? Number(payload.sprite.offsetY) : 159;
      if (el.petFloat) {
        el.petFloat.style.left = spx + 'px';
        el.petFloat.style.marginLeft = '0px';
        el.petFloat.style.top = spy + 'px';
        el.petFloat.style.bottom = 'auto';
        el.petFloat.style.width = spw + 'px';
        el.petFloat.style.height = sph + 'px';
      }
    }
    if (payload.spriteDataUrl) {
      if (el.petSprite) el.petSprite.src = payload.spriteDataUrl;
      if (el.sheen) {
        el.sheen.style.webkitMaskImage = 'url("' + payload.spriteDataUrl + '")';
        el.sheen.style.maskImage = 'url("' + payload.spriteDataUrl + '")';
      }
      if (el.petSprite) {
        var baseFilter = 'drop-shadow(0 14px 12px rgba(24, 33, 66, 0.2))';
        el.petSprite.style.filter = payload.skinFilter ? (payload.skinFilter + ' ' + baseFilter) : baseFilter;
      }
    }
    applyAvatar(payload.avatarDataUrl);
    // 3) 面部贴片：自定义角色没有贴片时隐藏补片层
    var fp = payload.facePatches;
    var hasPatches = !!(fp && typeof fp === 'object' && Object.keys(fp).length);
    if (el.petWorld) {
      el.petWorld.classList.toggle('no-face-patches', !hasPatches);
      el.petWorld.classList.toggle('no-face-patches', !hasPatches);
      if (hasPatches) {
        setPatchRect(el.patchLeft, fp.eyeLeft);
        setPatchRect(el.patchRight, fp.eyeRight);
        setPatchRect(el.mouthPatch, fp.mouth);
        setPatchRect(el.blushLeft, fp.blushLeft);
        setPatchRect(el.blushRight, fp.blushRight);
      }
    }
    // 4) 交互热区与动作锚点
    if (el.petHit) {
      var hit = payload.hitArea;
      if (hit && hit.w != null && hit.h != null) {
        el.petHit.style.left = Number(hit.x) + 'px';
        el.petHit.style.top = Number(hit.y) + 'px';
        el.petHit.style.width = Number(hit.w) + 'px';
        el.petHit.style.height = Number(hit.h) + 'px';
      } else {
        el.petHit.style.left = '76px';
        el.petHit.style.top = '150px';
        el.petHit.style.width = '288px';
        el.petHit.style.height = '496px';
      }
    }
    if (el.petMotion && Array.isArray(payload.dragAnchor)) {
      el.petMotion.style.transformOrigin = (payload.dragAnchor[0] * 100) + '% ' + (payload.dragAnchor[1] * 100) + '%';
    }
    // 5) 台词
    charLines = payload.lines && typeof payload.lines === 'object' ? payload.lines : {};
    // 6) 角色动作映射与分层微动图层
    currentMotions = payload.motions && typeof payload.motions === 'object' ? payload.motions : null;
    renderRig(payload);
    if (el.petWorld) {
      var rigLayerCount = payload.rig && Array.isArray(payload.rig.layers) ? payload.rig.layers.length : 0;
      el.petWorld.classList.toggle('has-rig', rigLayerCount > 0);
      el.petWorld.setAttribute('data-character', String(payload.id || ''));
    }
    applyBaseMotion();
    layoutTopUi();
    if (menuOpen) updateMenu();
  }

  /* ------------------------------ 事件绑定 ------------------------------ */

  /* ------------------------------ 审批 / 专注 / 设置 ------------------------------ */

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function focusClock(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    var mm = Math.floor(sec / 60);
    var ss = sec % 60;
    return pad2(mm) + ':' + pad2(ss);
  }

  var lastFocusRenderSig = '';
  function renderFocus(st, force) {
    focusState = st || null;
    if (!isElectron || !st || !st.settings || st.settings.enabled === false) {
      lastFocusRenderSig = '';
      if (el.focusChip) el.focusChip.hidden = true;
      if (el.ctxFocus) el.ctxFocus.hidden = true;
      layoutTopUi();
      return;
    }
    var running = st.status === 'running';
    var paused = st.status === 'paused';
    var isBreak = st.mode !== 'focus';
    // 运行中倒计时按 10 秒粒度刷新桌宠胶囊，避免每秒改写文字导致软件合成整窗重绘（任务台仍保持每秒实时显示）
    var remainSec = Math.max(0, Number(st.remainingSec) || 0);
    var today = st.today || {};
    var sig = [running ? 'r' : (paused ? 'p' : 'i'), st.mode || '', st.settings ? (st.settings.enabled === false ? '0' : '1') : '', running ? Math.floor(remainSec / 10) : remainSec, today.focusMinutes || 0, today.pomodoros || 0].join('|');
    if (!force && !menuOpen && sig === lastFocusRenderSig) return;
    lastFocusRenderSig = sig;
    var clock = focusClock(st.remainingSec);
    if (el.focusChip) {
      var showChip = running || paused || isBreak;
      el.focusChip.hidden = !showChip;
      el.focusChip.classList.toggle('is-break', isBreak && running);
      el.focusChip.classList.toggle('is-paused', paused);
      if (el.focusRingArc) {
        var focusPct = clamp(Number(st.progress) || 0, 0, 100);
        el.focusRingArc.style.strokeDashoffset = String(100 - focusPct);
      }
      if (el.focusChipText) {
        var prefix = paused ? '已暂停' : (isBreak ? '休息' : '专注');
        el.focusChipText.textContent = prefix + ' ' + clock;
      }
      layoutTopUi();
    }
    if (el.ctxFocus) {
      el.ctxFocus.hidden = false;
      if (el.ctxFocusKicker) el.ctxFocusKicker.textContent = isBreak ? '休息计时' : '专注计时';
      if (el.ctxFocusTitle) {
        var stateWord = paused ? '已暂停 · ' : (st.status === 'idle' ? (isBreak ? '准备休息 · ' : '待机 · ') : '');
        el.ctxFocusTitle.textContent = stateWord + clock;
      }
      if (el.ctxFocusToggle) el.ctxFocusToggle.textContent = running ? '暂停' : (paused ? '继续' : (isBreak ? '开始休息' : '开始专注'));
      if (el.ctxFocusToday) {
        var today = st.today || {};
        el.ctxFocusToday.textContent = '今日 ' + (today.focusMinutes || 0) + ' 分 · ' + (today.pomodoros || 0) + ' 番茄';
      }
    }
  }

  function sendFocusCommand(action, extra) {
    if (!isElectron || !bridge.focusCommand) return Promise.resolve(null);
    var payload = Object.assign({ action: action }, extra || {});
    return Promise.resolve(bridge.focusCommand(payload)).then(function (res) {
      if (res && res.ok && res.state) renderFocus(res.state, true);
      return res;
    }).catch(function () { return null; });
  }

  function applyAppSettings(next) {
    if (!next || typeof next !== 'object') return;
    var prevRiskMode = appSettings && appSettings.approval ? appSettings.approval.highRiskMode : '';
    var prevMotionMode = motionMode;
    appSettings = next;
    if (next.general) {
      if (typeof next.general.sound === 'boolean') settings.muted = !next.general.sound;
      if (typeof next.general.alwaysOnTop === 'boolean') settings.pinned = next.general.alwaysOnTop;
      if (typeof next.general.sfxVolume === 'number' && isFinite(next.general.sfxVolume)) sfxVolume = clamp(next.general.sfxVolume, 0, 1);
      if (next.general.motionMode) motionMode = normalizeMotionMode(next.general.motionMode);
      saveSettings();
      updateMenu();
    }
    if (motionMode !== prevMotionMode) applyMotionMode();
    var nextRiskMode = next.approval ? next.approval.highRiskMode : '';
    if (taskState && nextRiskMode !== prevRiskMode) renderTask(taskState);
  }

  function applyAiConfig(cfg) {
    aiConfig = cfg || null;
    if (el.chatAiBadge) el.chatAiBadge.hidden = !(cfg && cfg.enabled && cfg.configured);
  }

  function focusSessionByKey(key) {
    key = key || '';
    Promise.resolve(bridge.focusSession(key)).then(function (res) {
      if (res && res.ok) miniToast('已切换到对应窗口');
      else miniToast('未找到对应窗口，请手动切换');
    }).catch(function () { miniToast('未找到对应窗口，请手动切换'); });
  }

  function decideApproval(decision, confirmed) {
    var pa = currentApproval;
    if (!pa) return;
    var ap = pa.approval || {};
    var id = ap.id || pa.approvalId || '';
    if (!id) return;
    var risk = ap.riskLevel || pa.riskLevel || '';
    if (decision === 'allow' && risk === 'high' && !confirmed) {
      var now = Date.now();
      if (highRiskConfirmUntil > now) {
        confirmed = true;
        highRiskConfirmUntil = 0;
      } else {
        highRiskConfirmUntil = now + 3200;
        if (taskState) renderTask(taskState);
        miniToast('高风险操作，请再次点击确认允许');
        sfx('attention');
        return;
      }
    }
    if (el.approvalAllow) el.approvalAllow.disabled = true;
    if (el.approvalDeny) el.approvalDeny.disabled = true;
    Promise.resolve(bridge.decideApproval({ id: id, decision: decision, confirmed: !!confirmed })).then(function (res) {
      if (res && res.ok) {
        miniToast(decision === 'allow' ? '已允许，继续执行啦～' : '已拒绝本次操作');
        sfx(decision === 'allow' ? 'happy' : 'tap');
        if (el.approvalBar) el.approvalBar.hidden = true;
        currentApproval = null;
        highRiskConfirmUntil = 0;
      } else {
        var err = res && res.error;
        miniToast(err === 'EXPIRED' ? '已超时，请回原窗口处理' : (err === 'HIGH_RISK_JUMP_ONLY' ? '高风险操作请回到原窗口确认' : '操作未生效，请重试'));
        if (taskState) renderTask(taskState);
      }
    }).catch(function () {
      miniToast('操作失败，请重试');
      if (taskState) renderTask(taskState);
    });
  }

  function bindEvents() {
    if (el.approvalBar) {
      el.approvalBar.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (e.target.closest('button')) return;
        if (el.approvalBar.classList.contains('is-decidable')) return;
        var key = el.approvalBar.getAttribute('data-session-key') || '';
        focusSessionByKey(key);
      });
      el.approvalBar.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); });
    }
    if (el.approvalOpen) {
      el.approvalOpen.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var key = el.approvalBar ? (el.approvalBar.getAttribute('data-session-key') || '') : '';
        focusSessionByKey(key);
      });
    }
    if (el.approvalAllow) {
      el.approvalAllow.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        decideApproval('allow', false);
      });
    }
    if (el.approvalDeny) {
      el.approvalDeny.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        decideApproval('deny', false);
      });
    }
    if (el.focusChip) {
      el.focusChip.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        sendFocusCommand('toggle');
        sfx('tap');
      });
      el.focusChip.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); });
    }
    if (el.ctxFocus) {
      el.ctxFocus.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-focus-cmd]');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        sendFocusCommand(btn.getAttribute('data-focus-cmd'));
        sfx('tap');
      });
    }
    if (el.chipSettings) {
      el.chipSettings.addEventListener('click', function () {
        closeMenu();
        if (isElectron && bridge.openTask) bridge.openTask({ panel: 'settings' });
        else miniToast('设置中心仅在 Electron 桌面版可用');
      });
    }
    if (el.chatStop) {
      el.chatStop.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (chatRequestId && isElectron && bridge.aiCancelChat) {
          Promise.resolve(bridge.aiCancelChat(chatRequestId)).catch(function () { /* ignore */ });
        }
      });
    }
    // 窗口级兜底：拖动/缩放过程中窗口被 setBounds 移动时，pointer capture 可能丢失，
    // 用 window 上的 pointerup / mouseup 保证一定会触发 endDragPet / endPetScale
    window.addEventListener('pointerup', onPetPointerEnd, true);
    window.addEventListener('pointercancel', onPetPointerEnd, true);
    window.addEventListener('mouseup', onPetPointerEnd, true);
    window.addEventListener('pointerup', onResizePointerUp, true);
    window.addEventListener('pointercancel', onResizePointerUp, true);
    window.addEventListener('mouseup', onResizePointerUp, true);

    // 左键：小表情互动
    el.petHit.addEventListener('click', function () {
      if (suppressClick) { suppressClick = false; return; }
      if (justDragged) { justDragged = false; return; }
      if (menuOpen || chatOpen) return;
      runMood();
    });
    el.petHit.addEventListener('pointerdown', onPetPointerDown);
    el.petHit.addEventListener('pointermove', onPetPointerMove);
    el.petHit.addEventListener('pointerup', onPetPointerEnd);
    el.petHit.addEventListener('pointercancel', onPetPointerEnd);
    el.petHit.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var x = null;
      var y = null;
      if (e.clientX !== 0 || e.clientY !== 0) {
        // 视口坐标 → 440×680 世界坐标（舞台整体按 --pet-scale 缩放）
        var wr = el.petWorld.getBoundingClientRect();
        var s = petScale || 1;
        x = (e.clientX - wr.left) / s;
        y = (e.clientY - wr.top) / s;
      }
      openMenu(x, y);
    });
    el.petHit.addEventListener('pointerenter', function () {
      petFloatRectCache = null;
      el.petWorld.classList.add('is-hover');
    });
    el.petHit.addEventListener('pointerleave', function () {
      petFloatRectCache = null;
      el.petWorld.classList.remove('is-hover');
      if (!drag) resetTilt();
    });

    // 阻止舞台空白区域的默认右键菜单
    D.addEventListener('contextmenu', function (e) {
      if (!e.target.closest('#ctxMenu') && !e.target.closest('#chatPanel')) e.preventDefault();
    });

    // 空白区域点击：关闭浮层
    D.addEventListener('pointerdown', function (e) {
      var t = e.target;
      if (menuOpen && !t.closest('#ctxMenu')) {
        closeMenu();
        if (t.closest('#petHit')) {
          suppressClick = true;
          clearTimeout(suppressTimer);
          suppressTimer = setTimeout(function () { suppressClick = false; }, 260);
        }
      }
      if (chatOpen && !t.closest('#chatPanel')) {
        closeChat();
        if (t.closest('#petHit')) {
          suppressClick = true;
          clearTimeout(suppressTimer);
          suppressTimer = setTimeout(function () { suppressClick = false; }, 260);
        }
      }
    }, true);

    // 右键菜单：快速换肤 / 打开角色画廊
    if (el.ctxSkinMore) {
      el.ctxSkinMore.addEventListener('click', function () {
        closeMenu();
        if (isElectron && bridge.openTask) bridge.openTask({ panel: 'characters' });
        else miniToast('角色与皮肤仅在 Electron 桌面版可用');
      });
    }
    if (el.ctxSkins) {
      el.ctxSkins.addEventListener('click', function (e) {
        var chip = e.target.closest('[data-skin-id]');
        if (!chip || !currentCharacter) return;
        var skinId = chip.getAttribute('data-skin-id');
        closeMenu();
        Promise.resolve(bridge.applyCharacter(currentCharacter.id, skinId)).then(function (res) {
          if (res && res.ok) {
            if (res.payload) applyCharacter(res.payload);
            miniToast('已切换皮肤：' + ((res.payload && res.payload.skinName) || skinId));
            sfx('pop');
          } else {
            miniToast('换肤失败');
          }
        }).catch(function () { miniToast('换肤失败'); });
      });
    }
    // 右键菜单：互动动作
    el.ctxMenu.addEventListener('click', function (e) {
      var tile = e.target.closest('[data-action]');
      if (!tile) return;
      var action = tile.getAttribute('data-action');
      closeMenu();
      runAction(action);
    });
    el.ctxTask.addEventListener('click', function () {
      var opts = (taskState && taskState.taskId) || isElectron ? {} : { compose: true };
      closeMenu();
      openTaskWorkspace(opts);
    });
    if (el.ctxJournal) {
      el.ctxJournal.addEventListener('click', function () {
        closeMenu();
        openTaskWorkspace({ view: 'journal' });
      });
    }
    el.chipPin.addEventListener('click', function () {
      var next = !settings.pinned;
      settings.pinned = next;
      saveSettings();
      updateMenu();
      Promise.resolve(bridge.setAlwaysOnTop(next)).then(function (res) {
        settings.pinned = !!res;
        saveSettings();
        if (menuOpen) updateMenu();
      }).catch(function () { /* ignore */ });
      miniToast(isElectron ? (next ? '已置顶：我会一直待在最前面～' : '已取消置顶，需要时再叫我') : '浏览器演示里，MOMO 本来就在最前面啦～');
      sfx('tap');
    });
    el.chipMute.addEventListener('click', function () {
      settings.muted = !settings.muted;
      saveSettings();
      updateMenu();
      miniToast(settings.muted ? '已静音，我会安静陪着你' : '提示音已开启');
      if (!settings.muted) sfx('pop');
      if (isElectron && bridge.updateSettings) {
        Promise.resolve(bridge.updateSettings({ general: { sound: !settings.muted } })).catch(function () { /* ignore */ });
      }
    });
    el.chipExit.addEventListener('click', function () {
      closeMenu();
      if (isElectron && window.petAPI && window.petAPI.quitApp) {
        window.petAPI.quitApp();
      } else {
        miniToast('浏览器演示模式不会真的退出哦～');
      }
    });

    // 任务胶囊 / 空闲胶囊
    el.taskPill.addEventListener('click', function () {
      openTaskWorkspace({});
    });
    el.idlePill.addEventListener('click', function () {
      openTaskWorkspace(isElectron ? {} : { compose: true });
    });

    // 聊天
    el.chatClose.addEventListener('click', function () { closeChat(); });
    el.chatForm.addEventListener('submit', function (e) {
      e.preventDefault();
      handleUserMessage(el.chatInput.value);
    });
    el.chatQuick.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-quick]');
      if (!btn) return;
      handleUserMessage(btn.getAttribute('data-quick'));
    });

    // 演示桌面
    if (el.deskTaskApp) {
      el.deskTaskApp.addEventListener('click', function () { openTaskWorkspace({}); });
    }
    D.querySelectorAll('[data-demo-toast]').forEach(function (btn) {
      btn.addEventListener('click', function () { miniToast(btn.getAttribute('data-demo-toast')); });
    });
    el.workspaceOverlay.addEventListener('pointerdown', function (e) {
      if (e.target === el.workspaceOverlay) closeWorkspace();
    });
    window.addEventListener('momo:open-task', function (e) { openTaskWorkspace(e.detail || {}); });
    window.addEventListener('momo:close-task', function () { closeWorkspace(); });
    window.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'momo:close-workspace') closeWorkspace();
    });

    // 右下角缩放手柄
    el.petResize.addEventListener('pointerdown', onResizePointerDown);
    el.petResize.addEventListener('pointermove', onResizePointerMove);
    el.petResize.addEventListener('pointerup', onResizePointerUp);
    el.petResize.addEventListener('pointercancel', onResizePointerUp);
    el.petResize.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); });
    el.petResize.addEventListener('keydown', function (e) {
      var step = e.shiftKey ? 0.1 : 0.05;
      var next = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = petScale + step;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = petScale - step;
      if (next === null) return;
      e.preventDefault();
      commitScale(next).then(function () {
        if (isElectron && bridge.endPetScale) Promise.resolve(bridge.endPetScale()).catch(function () { /* ignore */ });
        if (el.resizeBadge) { el.resizeBadge.hidden = false; updateResizeBadge(); }
        miniToast('大小已调整为 ' + Math.round(petScale * 100) + '%');
        if (el.resizeBadge) el.resizeBadge.hidden = true;
      });
    });

    // 鼠标移动 → 轻微 3D 倾斜 + Electron 透明区域点击穿透判定
    window.addEventListener('mousemove', onGlobalMouseMove);
    D.addEventListener('pointermove', function (e) {
      if (resizeDrag) return;
      if (drag && drag.moved) return;
      if (menuOpen || chatOpen || workspaceOpen) { resetTilt(); return; }
      // 仅在鼠标悬停在桌宠本体上时计算倾斜；透明窗口内其他区域移动不再触发布局读取与样式写入
      if (!el.petWorld.classList.contains('is-hover')) return;
      tiltPending = { x: e.clientX, y: e.clientY };
      if (tiltRaf) return;
      tiltRaf = requestAnimationFrame(function () {
        tiltRaf = 0;
        var p = tiltPending;
        tiltPending = null;
        if (!p || !el.petWorld.classList.contains('is-hover')) return;
        if (!petFloatRectCache) petFloatRectCache = el.petFloat.getBoundingClientRect();
        var r = petFloatRectCache;
        var cx = r.left + r.width / 2;
        var cy = r.top + r.height * 0.46;
        var nx = clamp((p.x - cx) / (window.innerWidth / 2 || 1), -1, 1);
        var ny = clamp((p.y - cy) / (window.innerHeight / 2 || 1), -1, 1);
        el.petTilt.style.setProperty('--ry', (nx * 5.5).toFixed(2) + 'deg');
        el.petTilt.style.setProperty('--rx', (-ny * 3.6).toFixed(2) + 'deg');
      });
    });
    D.documentElement.addEventListener('mouseleave', resetTilt);
    window.addEventListener('blur', function () {
      if (menuOpen) closeMenu();
      if (resizeDrag) finishResize();
      resetTilt();
    });

    // 键盘
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (menuOpen) closeMenu();
        if (chatOpen) closeChat();
      }
    });
    el.chatInput.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); closeChat(); }
    });
  }

  /* ------------------------------ 定时行为 ------------------------------ */

  function scheduleBlink() {
    clearTimeout(blinkTimer);
    blinkTimer = setTimeout(function () {
      if (D.hidden || effectiveMotionMode() === 'eco') {
        scheduleBlink();
        return;
      }
      var blocked = napping || (drag && drag.moved) ||
        el.petWorld.classList.contains('expr-happy') || el.petWorld.classList.contains('expr-cheer') ||
        el.petWorld.classList.contains('expr-eat') || el.petWorld.classList.contains('expr-wink') ||
        el.petWorld.classList.contains('expr-sleepy') || el.petWorld.classList.contains('blink');
      if (!blocked) {
        el.petWorld.classList.add('blink');
        clearTimeout(blinkOffTimer);
        blinkOffTimer = setTimeout(function () { el.petWorld.classList.remove('blink'); }, 135);
        if (Math.random() < 0.2) {
          setTimeout(function () {
            if (napping || (drag && drag.moved) || D.hidden || effectiveMotionMode() === 'eco') return;
            if (el.petWorld.classList.contains('expr-happy') || el.petWorld.classList.contains('expr-eat') || el.petWorld.classList.contains('expr-cheer')) return;
            el.petWorld.classList.add('blink');
            setTimeout(function () { el.petWorld.classList.remove('blink'); }, 115);
          }, 260);
        }
      }
      scheduleBlink();
    }, rand(3800, 6800));
  }

  var WORK_LINES = [
    '我在认真推进任务哦～',
    '进度在慢慢往前走啦。',
    '这一步交给我，放心～',
    '再等我一下下，就快好了。',
    '专注模式开启，帽檐都压低啦。'
  ];
  function scheduleAmbient() {
    clearTimeout(ambientTimer);
    // Electron 下关闭周期性的主动气泡，避免工作期间反复触发布局与重绘；用户互动与任务状态仍实时显示
    if (isElectron) return;
    ambientTimer = setTimeout(function () {
      if (taskState && taskState.status === 'working' && !napping && !chatOpen && !menuOpen &&
          !(drag && drag.moved) && !el.bubble.classList.contains('show')) {
        say(charLine('workingAmbient', WORK_LINES), { duration: 2600 });
      }
      scheduleAmbient();
    }, rand(13000, 19000));
  }

  var dayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function updateClock() {
    var now = new Date();
    if (el.deskClock) {
      el.deskClock.textContent = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    }
    if (el.deskDate) {
      el.deskDate.textContent = (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日 · ' + dayNames[now.getDay()];
    }
  }

  /* ------------------------------ 初始化 ------------------------------ */

  function init() {
    mountIcons(D);
    el.motes = Array.prototype.slice.call(D.querySelectorAll('.mote'));
    el.abIco = el.approvalBar ? el.approvalBar.querySelector('.ab-ico') : null;
    bindEvents();

    // 同步真实生效的缩放比例（Electron 固定窗口，仅受屏幕可容纳最大比例限制；浏览器限制在视口内）
    if (isElectron) {
      Promise.resolve(bridge.getPetScale()).then(function (s) {
        var n = Number(s);
        if (isFinite(n) && n > 0) applyScaleVisual(Math.min(clamp(n, MIN_PET_SCALE, MAX_PET_SCALE), maxPetScale));
      }).catch(function () { /* ignore */ });
    } else {
      commitScale(clamp(petScale, MIN_PET_SCALE, browserMaxScale()));
    }

    engine.onChange = onEngineChange;
    bridge.onCommand(handleCommand);

    if (isElectron) {
      // Electron：订阅主进程推送的真实 Claude / 外部任务状态
      if (bridge.onCharacterUpdate) bridge.onCharacterUpdate(applyCharacter);
      if (bridge.getCharacter) {
        Promise.resolve(bridge.getCharacter()).then(function (payload) {
          if (payload) applyCharacter(payload);
        }).catch(function () { /* ignore */ });
      }
      bridge.onWorkState(applyWorkState);
      Promise.resolve(bridge.getWorkState()).then(function (state) {
        if (state && typeof state === 'object') applyWorkState(state);
      }).catch(function () { /* ignore */ });
      // 每日首次见面：昨日手账小结（与手账设置中的 dailyNote 联动；气泡忙时自动跳过）
      setTimeout(maybeDailyJournalNote, 4200);
      setTimeout(maybeDailyJournalNote, 45000);

      // 设置 / 专注计时 / 告警 / AI 配置
      if (bridge.onSettingsUpdate) bridge.onSettingsUpdate(applyAppSettings);
      if (bridge.getSettings) {
        Promise.resolve(bridge.getSettings()).then(function (s) { if (s) applyAppSettings(s); }).catch(function () { /* ignore */ });
      }
      if (bridge.onFocusUpdate) bridge.onFocusUpdate(renderFocus);
      if (bridge.getFocusState) {
        Promise.resolve(bridge.getFocusState()).then(function (st) { if (st) renderFocus(st); }).catch(function () { /* ignore */ });
      }
      if (bridge.onAlertsUpdate) bridge.onAlertsUpdate(function (st) { alertsState = st || null; });
      if (bridge.getAlertsState) {
        Promise.resolve(bridge.getAlertsState()).then(function (st) { alertsState = st || null; }).catch(function () { /* ignore */ });
      }
      if (bridge.onAiConfigUpdate) {
        bridge.onAiConfigUpdate(function (payload) {
          if (payload && payload.config) applyAiConfig(payload.config);
        });
      }
      if (bridge.aiGetState) {
        Promise.resolve(bridge.aiGetState()).then(function (r) {
          if (r && r.config) applyAiConfig(r.config);
        }).catch(function () { /* ignore */ });
      }
      addChatMsg('pet', '嗨，我是 MOMO！我会实时汇报 Claude、Codex、WorkBuddy、豆包、Antigravity 等 Agent 的工作进度，点我头顶的胶囊就能打开实时工作台～');
    } else {
      addChatMsg('pet', '嗨，我是 MOMO！工作累了，或者想摸鱼的时候，都可以来找我聊两句～');

      // 浏览器演示模式：本地演示任务引擎（从 31% 接上任务，方便直接看到进度展示效果）
      engine.startTask('feedback', { fromProgress: 31 });
      prevState = taskState;

      // 任务引擎驱动（150ms 心跳）
      var lastTick = performance.now();
      setInterval(function () {
        var now = performance.now();
        var dt = now - lastTick;
        lastTick = now;
        engine.tick(dt);
      }, 150);
    }

    function syncDocVisibility() {
      var hidden = !!D.hidden;
      D.documentElement.classList.toggle('is-doc-hidden', hidden);
      if (hidden) stopMotionClock();
      else syncMotionClock();
    }
    D.addEventListener('visibilitychange', syncDocVisibility);
    syncDocVisibility();
    window.addEventListener('resize', function () {
      petFloatRectCache = null;
      if (!isElectron && petScale > browserMaxScale()) commitScale(browserMaxScale());
      if (!isElectron && shellPos) clampBrowserShell();
      layoutTopUi();
    });

    updateClock();
    setInterval(updateClock, 20000);
    applyMotionMode();
    layoutTopUi();
    scheduleBlink();
    scheduleAmbient();

    hintTimer = setTimeout(function () { el.petHint.classList.add('is-hidden'); }, 12000);

    setTimeout(function () {
      if (napping || menuOpen || chatOpen || workspaceOpen) return;
      if (el.bubble.classList.contains('show')) return;
      setExpr('happy', 1400);
      if (!isElectron) {
        beginAction();
        playAnim('wiggle', 950);
        spawnBurst('sparkles', 4, { origin: { x: 220, y: 260 } });
      }
      say(charLine('greeting', ['嗨，我是 MOMO！今天也一起加油呀～']), { duration: 3600 });
    }, 760);
  }

  // 调试 / 自动化截图钩子（不影响正常交互）
  window.__momoDemo = {
    openMenu: function () { openMenu(null, null); },
    openChat: function () { closeMenu(); openChat(); },
    closeChat: function () { closeChat(); },
    closeAll: function () { closeMenu(); closeChat(); hideBubble(); hideToast(); },
    openTask: function (opts) { openTaskWorkspace(opts || {}); },
    closeTask: function () { closeWorkspace(); },
    clickPet: function () { runMood(); },
    action: function (name) { closeMenu(); runAction(name); },
    pause: function () { engine.pause(); },
    resume: function () { engine.resume(); },
    restart: function () { handleCommand({ type: 'restart' }); },
    startTask: function (id, from) {
      var st = engine.startTask(id || 'feedback', from ? { fromProgress: from } : {});
      startFeedbackBubble(st, '新任务收到，马上开工！');
    },
    startCustom: function (title) { handleCommand({ type: 'start-custom', title: title }); },
    advance: function (ms) {
      var left = Math.max(0, Number(ms) || 0);
      while (left > 0) {
        var step = Math.min(left, 800);
        engine.tick(step);
        left -= step;
      }
    },
    setScale: function (s) { return commitScale(s); },
    scale: function () { return petScale; },
    applyState: function (s) { applyWorkState(s); return taskState; },
    state: function () { return taskState; }
  };

  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', init);
  else init();
})();
