const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const listener = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('petAPI', {
  isElectron: true,
  platform: process.platform,

  // 真实工作状态（Claude 实时监听 / 外部手动汇报），由主进程统一推送
  getWorkState: () => ipcRenderer.invoke('work:get-state'),
  onWorkState: (cb) => subscribe('work:update', cb),

  // 系统健康状态（CPU / 内存 / 温度 / 磁盘，仅任务台打开时采样）
  getSystemState: () => ipcRenderer.invoke('system:get-state'),
  onSystemUpdate: (cb) => subscribe('system:update', cb),

  // 多会话 / 多 Agent 面板
  getSessions: () => ipcRenderer.invoke('sessions:get'),
  onSessionsUpdate: (cb) => subscribe('sessions:update', cb),
  pinSession: (sessionKey) => ipcRenderer.invoke('sessions:pin', sessionKey),
  focusSession: (sessionKey) => ipcRenderer.invoke('session:focus', sessionKey),
  getAgentAdapters: () => ipcRenderer.invoke('agents:get-info'),

  // 角色与皮肤
  getCharacter: () => ipcRenderer.invoke('character:get-active'),
  listCharacters: () => ipcRenderer.invoke('character:list'),
  applyCharacter: (characterId, skinId) => ipcRenderer.invoke('character:apply', { characterId, skinId }),
  createCharacter: (opts) => ipcRenderer.invoke('character:create', opts),
  deleteCharacter: (characterId) => ipcRenderer.invoke('character:delete', characterId),
  onCharacterUpdate: (cb) => subscribe('character:update', cb),

  // 兼容旧接口命名（任务台订阅同一份状态）
  getTaskState: () => ipcRenderer.invoke('task:get-state'),
  onTaskUpdate: (cb) => subscribe('task:update', cb),
  publishTask: (state) => ipcRenderer.send('task:publish', state),

  // 任务台 → 桌宠 / 桌宠 → 任务台 的控制指令
  sendPetCommand: (cmd) => ipcRenderer.send('pet:command', cmd),
  onPetCommand: (cb) => subscribe('pet:command', cb),
  sendTaskCommand: (cmd) => ipcRenderer.send('task:command', cmd),
  onTaskCommand: (cb) => subscribe('task:command', cb),

  // 窗口管理
  openTask: (opts) => ipcRenderer.send('task:open', opts || {}),
  closeTask: () => ipcRenderer.send('task:close'),
  windowControl: (action) => ipcRenderer.send('window:control', action),
  onWindowControl: (cb) => subscribe('window:control', cb),
  getWindowState: () => ipcRenderer.invoke('window:get-state'),
  onWindowState: (cb) => subscribe('window:state', cb),

  // 桌宠拖动、缩放与置顶
  dragPet: (dx, dy) => ipcRenderer.send('pet:drag', { dx, dy }),
  endDragPet: () => ipcRenderer.send('pet:drag-end'),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('pet:set-always-on-top', !!flag),
  getPetScale: () => ipcRenderer.invoke('pet:get-scale'),
  setPetScale: (scale) => ipcRenderer.invoke('pet:set-scale', scale),
  endPetScale: () => ipcRenderer.invoke('pet:scale-end'),
  setIgnoreMouse: (ignore) => ipcRenderer.send('pet:set-ignore-mouse', !!ignore),
  resetPetPosition: () => ipcRenderer.invoke('pet:reset-position'),

  getMeta: () => ipcRenderer.invoke('app:get-meta'),
  getMemory: () => ipcRenderer.invoke('app:get-memory'),
  quitApp: () => ipcRenderer.send('app:quit'),

  // 统一设置
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  resetSettings: (section) => ipcRenderer.invoke('settings:reset', section),
  onSettingsUpdate: (cb) => subscribe('settings:update', cb),
  getBridgeInfo: () => ipcRenderer.invoke('settings:bridge-info'),
  regenerateBridgeToken: () => ipcRenderer.invoke('settings:regenerate-token'),

  // Agent 启动联动（自动显示 / 后台拉起）
  getAutoStatus: () => ipcRenderer.invoke('auto:get-status'),
  syncAutoWatcher: () => ipcRenderer.invoke('auto:sync-watcher'),
  testAutoShow: () => ipcRenderer.invoke('auto:test-show'),

  // 审批闭环
  getApprovalState: () => ipcRenderer.invoke('approval:get-state'),
  onApprovalUpdate: (cb) => subscribe('approval:update', cb),
  decideApproval: (payload) => ipcRenderer.invoke('approval:decide', payload),
  getApprovalHookStatus: () => ipcRenderer.invoke('approval:hook-status'),
  installApprovalHook: () => ipcRenderer.invoke('approval:hook-install'),
  uninstallApprovalHook: () => ipcRenderer.invoke('approval:hook-uninstall'),

  // 专注计时
  getFocusState: () => ipcRenderer.invoke('focus:get-state'),
  onFocusUpdate: (cb) => subscribe('focus:update', cb),
  focusCommand: (payload) => ipcRenderer.invoke('focus:command', payload),

  // 健康告警
  getAlertsState: () => ipcRenderer.invoke('alerts:get-state'),
  onAlertsUpdate: (cb) => subscribe('alerts:update', cb),
  alertsSnooze: (rule, minutes) => ipcRenderer.invoke('alerts:snooze', { rule, minutes }),
  alertsDismiss: (rule) => ipcRenderer.invoke('alerts:dismiss', rule),
  alertsTest: (rule) => ipcRenderer.invoke('alerts:test', rule),

  // AI 对话与任务总结
  aiGetState: () => ipcRenderer.invoke('ai:get-state'),
  aiRefreshAuto: () => ipcRenderer.invoke('ai:refresh-auto'),
  aiSetKey: (payload) => ipcRenderer.invoke('ai:set-key', payload),
  aiTestConnection: (override) => ipcRenderer.invoke('ai:test-connection', override || null),
  aiChat: (payload) => ipcRenderer.invoke('ai:chat', payload),
  aiCancelChat: (requestId) => ipcRenderer.invoke('ai:cancel', requestId),
  aiSummarize: () => ipcRenderer.invoke('ai:summarize'),
  aiGetSummary: (key) => ipcRenderer.invoke('ai:get-summary', key),
  aiClearHistory: (key) => ipcRenderer.invoke('ai:clear-history', key || null),
  aiClearSummaries: () => ipcRenderer.invoke('ai:clear-summaries'),
  onAiChatStart: (cb) => subscribe('ai:chat-start', cb),
  onAiChatDelta: (cb) => subscribe('ai:chat-delta', cb),
  onSummaryUpdate: (cb) => subscribe('summary:update', cb),
  onAiConfigUpdate: (cb) => subscribe('ai:config-update', cb),

  // 工作手账（Work Journal）
  journalGetOverview: (q) => ipcRenderer.invoke('journal:get-overview', q || {}),
  journalListSessions: (q) => ipcRenderer.invoke('journal:list-sessions', q || {}),
  journalGetSession: (q) => ipcRenderer.invoke('journal:get-session', q || {}),
  journalRefresh: () => ipcRenderer.invoke('journal:refresh'),
  journalSummarize: (q) => ipcRenderer.invoke('journal:summarize', q || {}),
  journalExport: (q) => ipcRenderer.invoke('journal:export', q || {}),
  journalGetSettings: () => ipcRenderer.invoke('journal:get-settings'),
  journalUpdateSettings: (patch) => ipcRenderer.invoke('journal:update-settings', patch || {}),
  journalClear: () => ipcRenderer.invoke('journal:clear'),
  journalIgnoreSession: (key, ignored) => ipcRenderer.invoke('journal:ignore-session', { key: key, ignored: ignored !== false }),
  journalOpenDataDir: () => ipcRenderer.invoke('journal:open-data-dir'),
  onJournalUpdate: (cb) => subscribe('journal:update', cb),

  // 首次引导 / 环境诊断 / 更新检查 / 外部链接
  diagnose: () => ipcRenderer.invoke('app:diagnose'),
  completeOnboarding: () => ipcRenderer.invoke('onboarding:complete'),
  checkUpdates: () => ipcRenderer.invoke('app:check-updates'),
  getUpdateState: () => ipcRenderer.invoke('app:get-update-state'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url)
});
