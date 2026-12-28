/*
 * 双通道通信桥：
 * - Electron：通过 preload 暴露的 petAPI 走 IPC，窗口之间由主进程转发
 * - 浏览器演示：通过 BroadcastChannel + localStorage 在桌宠与任务台 iframe 之间同步
 */
(function () {
  var electron = !!(window.petAPI && window.petAPI.isElectron);
  var STORAGE_KEY = 'momo-task-state-v1';
  var channel = null;
  if (!electron && typeof BroadcastChannel !== 'undefined') {
    try { channel = new BroadcastChannel('momo-desktop-pet'); } catch (e) { channel = null; }
  }

  function readLocalState() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (e) { return null; }
  }

  var bridge = {
    isElectron: electron,
    embedded: window.self !== window.top,
    _listeners: [],

    getState: function () {
      if (electron) return window.petAPI.getTaskState();
      return Promise.resolve(readLocalState());
    },

    publish: function (state) {
      if (electron) {
        window.petAPI.publishTask(state);
        return;
      }
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
      if (channel) channel.postMessage({ type: 'task:update', state: state });
    },

    onTask: function (cb) {
      if (electron) {
        window.petAPI.onTaskUpdate(cb);
        return;
      }
      if (!channel) return;
      channel.addEventListener('message', function (ev) {
        if (ev.data && ev.data.type === 'task:update') cb(ev.data.state);
      });
    },

    // 桌宠页订阅真实工作状态（Electron）；浏览器演示仍走本地 TaskEngine
    onWorkState: function (cb) {
      if (electron) {
        if (window.petAPI.onWorkState) window.petAPI.onWorkState(cb);
        else window.petAPI.onTaskUpdate(cb);
        return;
      }
      if (!channel) return;
      channel.addEventListener('message', function (ev) {
        if (ev.data && ev.data.type === 'task:update') cb(ev.data.state);
      });
    },

    getWorkState: function () {
      if (electron) {
        if (window.petAPI.getWorkState) return window.petAPI.getWorkState();
        return window.petAPI.getTaskState();
      }
      return Promise.resolve(readLocalState());
    },

    onCommand: function (cb) {
      if (electron) {
        window.petAPI.onPetCommand(cb);
        return;
      }
      if (!channel) return;
      channel.addEventListener('message', function (ev) {
        if (ev.data && ev.data.type === 'pet:command') cb(ev.data.cmd);
      });
    },

    sendCommand: function (cmd) {
      if (electron) {
        window.petAPI.sendPetCommand(cmd);
        return;
      }
      if (channel) channel.postMessage({ type: 'pet:command', cmd: cmd });
    },

    openTask: function (opts) {
      opts = opts || {};
      if (electron) {
        window.petAPI.openTask(opts);
        return;
      }
      window.dispatchEvent(new CustomEvent('momo:open-task', { detail: opts }));
    },

    sendTaskCommand: function (cmd) {
      if (electron) {
        window.petAPI.sendTaskCommand(cmd);
        return;
      }
      if (channel) channel.postMessage({ type: 'task:command', cmd: cmd });
    },

    onTaskCommand: function (cb) {
      if (electron) {
        window.petAPI.onTaskCommand(cb);
        return;
      }
      if (!channel) return;
      channel.addEventListener('message', function (ev) {
        if (ev.data && ev.data.type === 'task:command') cb(ev.data.cmd);
      });
    },

    closeTask: function () {
      if (electron) {
        window.petAPI.closeTask();
        return;
      }
      window.dispatchEvent(new CustomEvent('momo:close-task'));
    },

    windowControl: function (action) {
      if (electron) {
        window.petAPI.windowControl(action);
        return;
      }
      if (action === 'close') this.closeTask();
    },

    getWindowState: function () {
      if (electron && window.petAPI.getWindowState) return window.petAPI.getWindowState();
      return Promise.resolve({ maximized: false });
    },

    onWindowState: function (cb) {
      if (electron && window.petAPI.onWindowState) window.petAPI.onWindowState(cb);
    },

    onWindowControl: function (cb) {
      if (electron) {
        window.petAPI.onWindowControl(cb);
      } else {
        window.addEventListener('message', function (ev) {
          if (ev.data && ev.data.type === 'momo:window-control') cb(ev.data.action);
        });
      }
    },

    setAlwaysOnTop: function (flag) {
      if (electron) return window.petAPI.setAlwaysOnTop(flag);
      return Promise.resolve(flag);
    },

    getPetScale: function () {
      if (electron && window.petAPI.getPetScale) return window.petAPI.getPetScale();
      return Promise.resolve(null);
    },

    setPetScale: function (scale) {
      if (electron && window.petAPI.setPetScale) return window.petAPI.setPetScale(scale);
      return Promise.resolve(scale);
    },

    getSessions: function () {
      if (electron && window.petAPI.getSessions) return window.petAPI.getSessions();
      return Promise.resolve(null);
    },
    onSessionsUpdate: function (cb) {
      if (electron && window.petAPI.onSessionsUpdate) window.petAPI.onSessionsUpdate(cb);
    },
    pinSession: function (key) {
      if (electron && window.petAPI.pinSession) return window.petAPI.pinSession(key);
      return Promise.resolve(null);
    },
    focusSession: function (key) {
      if (electron && window.petAPI.focusSession) return window.petAPI.focusSession(key);
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },
    getAgentAdapters: function () {
      if (electron && window.petAPI.getAgentAdapters) return window.petAPI.getAgentAdapters();
      return Promise.resolve([]);
    },
    getCharacter: function () {
      if (electron && window.petAPI.getCharacter) return window.petAPI.getCharacter();
      return Promise.resolve(null);
    },
    listCharacters: function () {
      if (electron && window.petAPI.listCharacters) return window.petAPI.listCharacters();
      return Promise.resolve([]);
    },
    applyCharacter: function (characterId, skinId) {
      if (electron && window.petAPI.applyCharacter) return window.petAPI.applyCharacter(characterId, skinId);
      return Promise.resolve(null);
    },
    createCharacter: function (opts) {
      if (electron && window.petAPI.createCharacter) return window.petAPI.createCharacter(opts);
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },
    deleteCharacter: function (characterId) {
      if (electron && window.petAPI.deleteCharacter) return window.petAPI.deleteCharacter(characterId);
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },
    onCharacterUpdate: function (cb) {
      if (electron && window.petAPI.onCharacterUpdate) window.petAPI.onCharacterUpdate(cb);
    },

    getSystemState: function () {
      if (electron && window.petAPI.getSystemState) return window.petAPI.getSystemState();
      return Promise.resolve(null);
    },

    onSystemState: function (cb) {
      if (electron && window.petAPI.onSystemUpdate) window.petAPI.onSystemUpdate(cb);
    },

    endPetScale: function () {
      if (electron && window.petAPI.endPetScale) return window.petAPI.endPetScale();
      return Promise.resolve(null);
    },

    setIgnoreMouse: function (ignore) {
      if (electron && window.petAPI.setIgnoreMouse) window.petAPI.setIgnoreMouse(ignore);
    },

    resetPetPosition: function () {
      if (electron && window.petAPI.resetPetPosition) return window.petAPI.resetPetPosition();
      return Promise.resolve(null);
    },

    /* ---------- 统一设置 ---------- */
    getSettings: function () {
      if (electron && window.petAPI.getSettings) return window.petAPI.getSettings();
      return Promise.resolve(null);
    },
    updateSettings: function (patch) {
      if (electron && window.petAPI.updateSettings) return window.petAPI.updateSettings(patch);
      return Promise.resolve({ ok: false });
    },
    resetSettings: function (section) {
      if (electron && window.petAPI.resetSettings) return window.petAPI.resetSettings(section);
      return Promise.resolve({ ok: false });
    },
    onSettingsUpdate: function (cb) {
      if (electron && window.petAPI.onSettingsUpdate) window.petAPI.onSettingsUpdate(cb);
    },
    getBridgeInfo: function () {
      if (electron && window.petAPI.getBridgeInfo) return window.petAPI.getBridgeInfo();
      return Promise.resolve(null);
    },
    regenerateBridgeToken: function () {
      if (electron && window.petAPI.regenerateBridgeToken) return window.petAPI.regenerateBridgeToken();
      return Promise.resolve(null);
    },
    getAutoStatus: function () {
      if (electron && window.petAPI.getAutoStatus) return window.petAPI.getAutoStatus();
      return Promise.resolve(null);
    },
    syncAutoWatcher: function () {
      if (electron && window.petAPI.syncAutoWatcher) return window.petAPI.syncAutoWatcher();
      return Promise.resolve(null);
    },
    testAutoShow: function () {
      if (electron && window.petAPI.testAutoShow) return window.petAPI.testAutoShow();
      return Promise.resolve({ ok: false, shown: false });
    },

    /* ---------- 审批闭环 ---------- */
    getApprovalState: function () {
      if (electron && window.petAPI.getApprovalState) return window.petAPI.getApprovalState();
      return Promise.resolve({ pending: [], history: [] });
    },
    onApprovalUpdate: function (cb) {
      if (electron && window.petAPI.onApprovalUpdate) window.petAPI.onApprovalUpdate(cb);
    },
    decideApproval: function (payload) {
      if (electron && window.petAPI.decideApproval) return window.petAPI.decideApproval(payload);
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },
    getApprovalHookStatus: function () {
      if (electron && window.petAPI.getApprovalHookStatus) return window.petAPI.getApprovalHookStatus();
      return Promise.resolve(null);
    },
    installApprovalHook: function () {
      if (electron && window.petAPI.installApprovalHook) return window.petAPI.installApprovalHook();
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },
    uninstallApprovalHook: function () {
      if (electron && window.petAPI.uninstallApprovalHook) return window.petAPI.uninstallApprovalHook();
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },

    /* ---------- 专注计时 ---------- */
    getFocusState: function () {
      if (electron && window.petAPI.getFocusState) return window.petAPI.getFocusState();
      return Promise.resolve(null);
    },
    onFocusUpdate: function (cb) {
      if (electron && window.petAPI.onFocusUpdate) window.petAPI.onFocusUpdate(cb);
    },
    focusCommand: function (payload) {
      if (electron && window.petAPI.focusCommand) return window.petAPI.focusCommand(payload);
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },

    /* ---------- 健康告警 ---------- */
    getAlertsState: function () {
      if (electron && window.petAPI.getAlertsState) return window.petAPI.getAlertsState();
      return Promise.resolve(null);
    },
    onAlertsUpdate: function (cb) {
      if (electron && window.petAPI.onAlertsUpdate) window.petAPI.onAlertsUpdate(cb);
    },
    alertsSnooze: function (rule, minutes) {
      if (electron && window.petAPI.alertsSnooze) return window.petAPI.alertsSnooze(rule, minutes);
      return Promise.resolve({ ok: false });
    },
    alertsDismiss: function (rule) {
      if (electron && window.petAPI.alertsDismiss) return window.petAPI.alertsDismiss(rule);
      return Promise.resolve({ ok: false });
    },
    alertsTest: function (rule) {
      if (electron && window.petAPI.alertsTest) return window.petAPI.alertsTest(rule);
      return Promise.resolve({ ok: false });
    },

    /* ---------- AI 对话与总结 ---------- */
    aiGetState: function () {
      if (electron && window.petAPI.aiGetState) return window.petAPI.aiGetState();
      return Promise.resolve({ config: null, usage: null, lastTurn: null });
    },
    aiRefreshAuto: function () {
      if (electron && window.petAPI.aiRefreshAuto) return window.petAPI.aiRefreshAuto();
      return Promise.resolve(null);
    },
    aiSetKey: function (payload) {
      if (electron && window.petAPI.aiSetKey) return window.petAPI.aiSetKey(payload);
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },
    aiTestConnection: function (override) {
      if (electron && window.petAPI.aiTestConnection) return window.petAPI.aiTestConnection(override);
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },
    aiChat: function (payload) {
      if (electron && window.petAPI.aiChat) return window.petAPI.aiChat(payload);
      return Promise.resolve({ ok: false, code: 'NOT_ELECTRON', message: '浏览器演示模式不支持 AI' });
    },
    aiCancelChat: function (requestId) {
      if (electron && window.petAPI.aiCancelChat) return window.petAPI.aiCancelChat(requestId);
      return Promise.resolve({ ok: false });
    },
    aiSummarize: function () {
      if (electron && window.petAPI.aiSummarize) return window.petAPI.aiSummarize();
      return Promise.resolve({ ok: false, code: 'NOT_ELECTRON', message: '演示模式不支持 AI 总结' });
    },
    aiGetSummary: function (key) {
      if (electron && window.petAPI.aiGetSummary) return window.petAPI.aiGetSummary(key);
      return Promise.resolve(null);
    },
    aiClearHistory: function (key) {
      if (electron && window.petAPI.aiClearHistory) return window.petAPI.aiClearHistory(key);
      return Promise.resolve({ ok: false });
    },
    aiClearSummaries: function () {
      if (electron && window.petAPI.aiClearSummaries) return window.petAPI.aiClearSummaries();
      return Promise.resolve({ ok: false });
    },
    onAiChatStart: function (cb) {
      if (electron && window.petAPI.onAiChatStart) return window.petAPI.onAiChatStart(cb);
      return null;
    },
    onAiChatDelta: function (cb) {
      if (electron && window.petAPI.onAiChatDelta) return window.petAPI.onAiChatDelta(cb);
      return null;
    },
    onSummaryUpdate: function (cb) {
      if (electron && window.petAPI.onSummaryUpdate) window.petAPI.onSummaryUpdate(cb);
    },
    onAiConfigUpdate: function (cb) {
      if (electron && window.petAPI.onAiConfigUpdate) window.petAPI.onAiConfigUpdate(cb);
    },

    /* ---------- 工作手账（Work Journal） ---------- */
    journalGetOverview: function (q) {
      if (electron && window.petAPI.journalGetOverview) return window.petAPI.journalGetOverview(q || {});
      if (window.MomoJournalDemo) return Promise.resolve(window.MomoJournalDemo.getOverview(q || {}));
      return Promise.resolve({ ok: false, error: 'NO_DEMO' });
    },
    journalListSessions: function (q) {
      if (electron && window.petAPI.journalListSessions) return window.petAPI.journalListSessions(q || {});
      if (window.MomoJournalDemo) return Promise.resolve(window.MomoJournalDemo.listSessions(q || {}));
      return Promise.resolve({ ok: true, sessions: [] });
    },
    journalGetSession: function (q) {
      if (electron && window.petAPI.journalGetSession) return window.petAPI.journalGetSession(q || {});
      if (window.MomoJournalDemo) return Promise.resolve(window.MomoJournalDemo.getSession(q || {}));
      return Promise.resolve({ ok: false, error: 'NOT_FOUND' });
    },
    journalRefresh: function () {
      if (electron && window.petAPI.journalRefresh) return window.petAPI.journalRefresh();
      return Promise.resolve({ ok: true, demo: true });
    },
    journalSummarize: function (q) {
      if (electron && window.petAPI.journalSummarize) return window.petAPI.journalSummarize(q || {});
      if (window.MomoJournalDemo) return window.MomoJournalDemo.summarize(q || {}, (q && q.template) || '');
      return Promise.resolve({ ok: false, code: 'NOT_ELECTRON' });
    },
    journalExport: function (q) {
      if (electron && window.petAPI.journalExport) return window.petAPI.journalExport(q || {});
      return Promise.resolve({ ok: true, saved: false, demo: true });
    },
    journalGetSettings: function () {
      if (electron && window.petAPI.journalGetSettings) return window.petAPI.journalGetSettings();
      return Promise.resolve({
        ok: true, demo: true,
        settings: { enabled: true, sources: { claude: true, codex: true, bridge: true }, recordPromptText: true, retentionDays: 365, petNotes: true, dailyNote: true, excludedProjects: [], ignoredSessions: [] },
        freshness: { scanning: false, progress: 1, indexedAt: Date.now(), sessionsIndexed: 3, enabled: true },
        storage: { files: 0, bytes: 0 }, dataDir: ''
      });
    },
    journalUpdateSettings: function (patch) {
      if (electron && window.petAPI.journalUpdateSettings) return window.petAPI.journalUpdateSettings(patch || {});
      return Promise.resolve({ ok: true, demo: true });
    },
    journalClear: function () {
      if (electron && window.petAPI.journalClear) return window.petAPI.journalClear();
      return Promise.resolve({ ok: true, demo: true });
    },
    journalIgnoreSession: function (key, ignored) {
      if (electron && window.petAPI.journalIgnoreSession) return window.petAPI.journalIgnoreSession(key, ignored);
      return Promise.resolve({ ok: true, demo: true });
    },
    journalOpenDataDir: function () {
      if (electron && window.petAPI.journalOpenDataDir) return window.petAPI.journalOpenDataDir();
      return Promise.resolve({ ok: false, error: 'NOT_ELECTRON' });
    },
    onJournalUpdate: function (cb) {
      if (electron && window.petAPI.onJournalUpdate) return window.petAPI.onJournalUpdate(cb);
      return null;
    },

    /* ---------- 首次引导 / 诊断 / 更新 / 外部链接 ---------- */
    diagnose: function () {
      if (electron && window.petAPI.diagnose) return window.petAPI.diagnose();
      return Promise.resolve(null);
    },
    completeOnboarding: function () {
      if (electron && window.petAPI.completeOnboarding) return window.petAPI.completeOnboarding();
      return Promise.resolve({ ok: true });
    },
    checkUpdates: function () {
      if (electron && window.petAPI.checkUpdates) return window.petAPI.checkUpdates();
      return Promise.resolve({ status: 'error', error: 'NOT_ELECTRON' });
    },
    getUpdateState: function () {
      if (electron && window.petAPI.getUpdateState) return window.petAPI.getUpdateState();
      return Promise.resolve({ status: 'idle' });
    },
    openExternal: function (url) {
      if (electron && window.petAPI.openExternal) return window.petAPI.openExternal(url);
      try { window.open(url, '_blank', 'noopener'); } catch (e) { /* ignore */ }
      return Promise.resolve({ ok: true });
    }
  };

  window.PetBridge = bridge;
})();
