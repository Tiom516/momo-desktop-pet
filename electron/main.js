/*
 * MOMO 桌宠 · Electron 主进程
 *
 * 关键设计（参考公开的桌面宠物实现方案）：
 *  - 固定尺寸透明置顶小窗口：窗口创建时一次性按屏幕可用工作区取最大可容纳尺寸，
 *    桌宠大小变化只改渲染层 CSS --pet-scale，不再反复 setBounds 改窗口，规避 Windows/DPI 下窗口尺寸漂移；
 *  - 透明区域点击穿透：setIgnoreMouseEvents(true, { forward: true })，渲染层命中交互元素时才临时关闭穿透；
 *  - 真实工作进度：ClaudeWatcher 只读监听 ~/.claude/sessions 与 projects/*.jsonl，
 *    并保留 HTTP POST /task 作为手动/外部汇报入口；
 *  - 低内存：--in-process-gpu 合并 GPU 进程，只常驻一个桌宠渲染进程，任务台懒加载。
 */
'use strict';

const {
  app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, shell, safeStorage, dialog
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { ClaudeWatcher } = require('./claude-watcher');
const { SystemMonitor } = require('./system-monitor');
const { AgentHub } = require('./agent/agent-hub');
const { focusAgentWindow } = require('./focus-service');
const { CharacterManager } = require('./character/character-manager');
const { SettingsStore } = require('./settings-store');
const { FocusTimer } = require('./focus-timer');
const { AlertCenter, RULES: ALERT_RULES, inQuietWindow } = require('./alert-center');
const { ApprovalService } = require('./approval-service');
const { AiService } = require('./ai/ai-service');
const { JournalService } = require('./journal/journal-service');
const { CCSwitchDetector } = require('./ai/cc-switch');
const { turnKeyOf } = require('./ai/prompt-builder');
const hookInstaller = require('./hook-installer');
const { agentLabels, supportedAgents, createAgentProcessDetector, normalizeCustomProcesses } = require('./agent-processes');
const startupWatcher = require('./startup-watcher');
const paths = require('./paths');
const diagnostics = require('./diagnostics');
const updateCheck = require('./update-check');
const MomoI18n = require('../src/shared/i18n.js');
const APP_VERSION = require('../package.json').version;
const REPO_URL = 'https://github.com/Tiom516/momo-desktop-pet';

// 允许通过环境变量指定独立用户数据目录（自动化测试 / 多配置隔离）；
// 未指定时显式采用跨平台统一路径（与旧版 Windows 默认 %APPDATA%\momo-desktop-pet 保持一致）
if (process.env.MOMO_USER_DATA) {
  try {
    fs.mkdirSync(process.env.MOMO_USER_DATA, { recursive: true });
    app.setPath('userData', process.env.MOMO_USER_DATA);
  } catch (e) { /* ignore */ }
} else {
  try { app.setPath('userData', paths.userDataDir()); } catch (e) { /* ignore */ }
}

// 渲染/内存策略：默认 softwareinproc（软件合成 + 合并 GPU 进程）以保持最低内存占用（冒烟约 180MB 私有）；
// 常驻微动由 Motion Clock 统一低频驱动、关键反馈短时播放，避免多个无限动画各自触发整窗重绘。
// MOMO_MEM_MODE=inproc 保留硬件加速合成（CPU 略低、私有内存明显升高，适合高刷新/大屏或重度动效）；
// MOMO_MEM_MODE=software|gpu 可进一步对比。
const MEM_MODE = process.env.MOMO_MEM_MODE || 'softwareinproc';
if (MEM_MODE === 'software') app.disableHardwareAcceleration();
else if (MEM_MODE === 'softwareinproc') { app.disableHardwareAcceleration(); app.commandLine.appendSwitch('in-process-gpu'); }
else if (MEM_MODE === 'inproc') app.commandLine.appendSwitch('in-process-gpu');

const APP_NAME = 'MOMO 桌宠';
const PET_W = 440;
const PET_H = 680;
const MIN_PET_SCALE = 0.2;
const MAX_PET_SCALE = 1.5;
const STATE_SCHEMA = 2;
const TASK_W = 1180;
const TASK_H = 800;
let BRIDGE_PORT = Number(process.env.MOMO_BRIDGE_PORT) || 47321;
const ASSETS = path.join(__dirname, '..', 'assets');
const ICON_PATH = path.join(ASSETS, 'icon.ico');

let petWin = null;
let taskWin = null;
let tray = null;
let bridgeServer = null;
let bridgeListening = false;
let isQuitting = false;
let statePath = '';
let persisted = { schemaVersion: STATE_SCHEMA, petBounds: null, petScale: 1 };
let saveStateTimer = null;
let petMetrics = { width: PET_W, height: PET_H, maxScale: 1 };
let effectivePetScale = 1;
let petMouseIgnored = false;

let watcher = null;
let claudeState = null;
let manualTask = null;
let latestState = null;
let lastBroadcastKey = '';
let systemMonitor = null;
let agentHub = null;
let claudeWatcher = null;
let characterManager = null;
let latestSessions = [];
let lastSessionsKey = '';
let lastCharacterKey = '';
const notifiedApprovals = new Map();

// 设置 / 专注 / 告警 / 审批 / AI
let settingsStore = null;
let settings = null;
let bridgeToken = '';
let focusTimer = null;
let alertCenter = null;
let approvalService = null;
let aiService = null;
let journalService = null;
let lastFocusState = null;
let lastAlertState = null;
let lastAlertIds = new Set();
let lastCompletedTurn = null; // { key, state }
let summaryInFlight = new Set();
let latestSummaryEvent = null;
const aiChats = new Map();
let aiReqSeq = 0;
let ccSwitchDetector = null;
let aiRefreshPromise = null;

// 桌宠动效自动降档：桌宠渲染进程持续高占用时临时切到省电档，恢复平稳后自动回升
let motionGovernorTimer = null;
let motionAutoEco = false;
let motionCpuBadSamples = 0;
let motionCpuGoodSamples = 0;

// 更新检查 / 多语言
let updateState = { status: 'idle' };
let updateAutoTimer = null;

// Agent 启动联动
let autoAgentTimer = null;
let knownAgentProcesses = null; // null = 首次探测基线（不触发自动显示）
let autoAgentBaselineStale = false; // 桌宠可见期间暂停进程轮询；隐藏后先重建基线再检测新 Agent
let knownSessionActivity = null; // sessionKey -> 是否处于工作中/等待中
let lastAutoShowAt = 0;
let lastAutoTriggerReason = '';
let watcherInstallStatus = null;
const agentProcessDetector = createAgentProcessDetector();
const agentTriggeredLaunch = process.argv.includes('--agent-triggered') || process.env.MOMO_AGENT_TRIGGERED === '1';
const agentTriggerSource = process.env.MOMO_AGENT_SOURCE || '';
if (agentTriggeredLaunch) lastAutoTriggerReason = 'launch' + (agentTriggerSource ? ':' + agentTriggerSource : '');

/* ------------------------------- 启动与生命周期 ------------------------------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (petWin && !petWin.isDestroyed()) {
      petWin.show();
      petWin.focus();
    }
  });
  bootstrap();
}

function bootstrap() {
  app.setAppUserModelId('com.momo.desktoppet');
  app.whenReady().then(() => {
    const userData = app.getPath('userData');
    statePath = path.join(userData, 'momo-desktop-state.json');
    loadPersistedState();
    // 自愈 Hook 启动器：确保其指向当前 Electron 可执行文件与脚本（应用升级/移动目录后仍可用）
    try {
      writeHookLauncherInfo(userData);
    } catch (e) { /* ignore */ }

    settingsStore = new SettingsStore({
      filePath: path.join(userData, 'settings.json'),
      onChange: (next) => handleSettingsChange(next)
    });
    settings = settingsStore.get();
    if (!process.env.MOMO_BRIDGE_PORT && settings.security && settings.security.bridgePort) {
      BRIDGE_PORT = Number(settings.security.bridgePort) || 47321;
    }
    bridgeToken = ensureBridgeToken(userData);

    petMetrics = calcPetMetrics();
    effectivePetScale = clampPetScale(persisted.petScale);
    characterManager = new CharacterManager({ userDataDir: userData });
    initServices(userData);

    registerIpc();
    createPetWindow();
    startMotionGovernor();
    createTray();
    startAgentHub();
    startBridgeServer();
    startMemoryTicker();
    if (settings && settings.alerts && settings.alerts.enabled) ensureSystemMonitor();
    refreshAiAuto(true);
    const aiAutoTimer = setInterval(() => { try { refreshAiAuto(false); } catch (e) { /* ignore */ } }, 30000);
    if (aiAutoTimer.unref) aiAutoTimer.unref();
    syncAgentWatcher(settings);
    startAutoAgentWatcher();
    if (process.argv.includes('--open-workspace')) {
      setTimeout(() => { if (!taskWin || taskWin.isDestroyed()) createTaskWindow({}); }, 1600);
    }
    maybeStartOnboarding();
    scheduleAutoUpdateCheck();

    if (process.argv.includes('--live-shot')) {
      require('./live-shot').run({ app, getPetWin: () => petWin });
    }
    if (process.argv.includes('--smoke')) {
      try {
        require('./smoke').run({
          app,
          getPetWin: () => petWin,
          getTaskWin: () => taskWin,
          openTaskWindow: createTaskWindow,
          resetPetPosition,
          resetPetScale,
          applyPetScale: setPetScaleFromMain,
          getMergedState: () => mergedState(),
          watcher: () => claudeWatcher,
          agentHub: () => agentHub,
          characterManager: () => characterManager,
          sendToPet,
          bridgePort: BRIDGE_PORT
        });
      } catch (err) {
        console.error('[smoke] failed to start:', err && err.stack ? err.stack : err);
        isQuitting = true;
        app.exit(1);
      }
    }

    app.on('activate', () => {
      if (!petWin) createPetWindow();
      else petWin.show();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (motionGovernorTimer) { clearInterval(motionGovernorTimer); motionGovernorTimer = null; }
    closeBridge();
    if (agentHub) agentHub.stop();
    else if (claudeWatcher) claudeWatcher.stop();
    if (systemMonitor) systemMonitor.stop();
    if (focusTimer) focusTimer.stopTimer();
    if (journalService) journalService.stop();
    stopAutoAgentWatcher();
    for (const c of aiChats.values()) { try { c.controller.abort(); } catch (e) { /* ignore */ } }
    aiChats.clear();
  });

  app.on('window-all-closed', () => {
    // 托盘常驻：桌宠窗口隐藏时不退出应用
  });
}

function startMemoryTicker() {
  const update = () => {
    if (!tray || tray.isDestroyed()) return;
    try {
      const activeLabel = claudeState && claudeState.agentLabel ? claudeState.agentLabel : 'Agent';
      tray.setToolTip(APP_NAME + ' · 实时同步 ' + activeLabel + ' 进度 · 内存约 ' + totalMemoryMb() + 'MB');
    } catch (e) { /* ignore */ }
  };
  update();
  const t = setInterval(update, 20000);
  if (t.unref) t.unref();
}

function totalMemoryMb() {
  try {
    const metrics = app.getAppMetrics();
    let kb = 0;
    for (const m of metrics) {
      if (m && m.memory && Number(m.memory.workingSetSize) > 0) kb += Number(m.memory.workingSetSize);
    }
    return Math.max(1, Math.round(kb / 1024));
  } catch (e) { return 0; }
}

/* ----------------------------- 持久化状态 ----------------------------- */

function loadPersistedState() {
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.schemaVersion === STATE_SCHEMA) {
      persisted = Object.assign({ schemaVersion: STATE_SCHEMA, petBounds: null, petScale: 1 }, parsed);
      persisted.petScale = clampPetScale(persisted.petScale);
    } else {
      // 旧版窗口尺寸方案留下的状态可能已错位，升级后回到默认位置与 100% 大小
      persisted = { schemaVersion: STATE_SCHEMA, petBounds: null, petScale: 1 };
      savePersistedState();
    }
  } catch (e) {
    persisted = { schemaVersion: STATE_SCHEMA, petBounds: null, petScale: 1 };
  }
}

function savePersistedState() {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(persisted), 'utf8');
  } catch (e) { /* 忽略持久化失败，不影响桌宠运行 */ }
}

function schedulePersistState() {
  clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    saveStateTimer = null;
    savePersistedState();
  }, 220);
}

/* ----------------------------- 几何与缩放工具 ----------------------------- */

function displayForBounds(b) {
  const displays = screen.getAllDisplays();
  let target = displays[0];
  let bestOverlap = -Infinity;
  for (const d of displays) {
    const wa = d.workArea;
    const ix = Math.max(0, Math.min(b.x + b.width, wa.x + wa.width) - Math.max(b.x, wa.x));
    const iy = Math.max(0, Math.min(b.y + b.height, wa.y + wa.height) - Math.max(b.y, wa.y));
    const overlap = ix * iy;
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      target = d;
    }
  }
  return target;
}

// 固定窗口尺寸 = 当前屏幕工作区可容纳的最大尺寸（上限 150%），保证任何缩放比例都不超出屏幕。
// 取 5 的倍数并预留 2px 安全边距：在 Windows 分数 DPI（如 140%）下 Electron 的 setBounds 能稳定得到精确尺寸，
// 避免 create 时 useContentSize 带来的几像素膨胀，也避免窗口超过工作区。
function calcPetMetrics() {
  const area = screen.getPrimaryDisplay().workArea;
  const availW = Math.max(PET_W, area.width - 2);
  const availH = Math.max(PET_H, area.height - 2);
  const fit = Math.min(MAX_PET_SCALE, availW / PET_W, availH / PET_H);
  let width = Math.floor((PET_W * fit) / 5) * 5;
  let height = Math.floor((PET_H * fit) / 5) * 5;
  width = Math.max(PET_W, width);
  height = Math.max(PET_H, height);
  while (width > availW && width > PET_W) width -= 5;
  while (height > availH && height > PET_H) height -= 5;
  const maxScale = Math.min(MAX_PET_SCALE, width / PET_W, height / PET_H);
  return { width, height, maxScale };
}

function clampPetScale(value) {
  const n = Number(value);
  if (!isFinite(n) || n <= 0) return 1;
  const max = petMetrics && petMetrics.maxScale ? petMetrics.maxScale : MAX_PET_SCALE;
  return Math.min(max, Math.max(MIN_PET_SCALE, n));
}

// 可见桌宠区域（440×680 的世界坐标按 --pet-scale 缩放后，以窗口底边中点为锚点）
function visualRectFromWindow(winBounds, scale) {
  const s = clampPetScale(scale == null ? effectivePetScale : scale);
  const vw = PET_W * s;
  const vh = PET_H * s;
  return {
    x: winBounds.x + (winBounds.width - vw) / 2,
    y: winBounds.y + winBounds.height - vh,
    width: vw,
    height: vh
  };
}

function windowPosForVisualRect(vx, vy, scale, winW, winH) {
  const s = clampPetScale(scale);
  const vw = PET_W * s;
  const vh = PET_H * s;
  const W = winW || petMetrics.width;
  const H = winH || petMetrics.height;
  return {
    x: Math.round(vx - (W - vw) / 2),
    y: Math.round(vy - (H - vh))
  };
}

// 把「可见桌宠区域」夹紧到离它最近的那块屏幕的工作区（窗口的透明边距允许伸出屏幕外）
function clampVisualRect(v) {
  const target = displayForBounds(v);
  const area = target.workArea;
  const maxX = Math.max(area.x, area.x + area.width - v.width);
  const maxY = Math.max(area.y, area.y + area.height - v.height);
  return {
    x: Math.min(Math.max(v.x, area.x), maxX),
    y: Math.min(Math.max(v.y, area.y), maxY),
    width: v.width,
    height: v.height
  };
}

function currentWindowDims() {
  if (petWin && !petWin.isDestroyed()) {
    const b = petWin.getBounds();
    return { width: b.width, height: b.height };
  }
  return { width: petMetrics.width, height: petMetrics.height };
}

// 默认位置：可见桌宠放在主屏工作区右下角（右边留 12px，脚底贴工作区底边）
function defaultPetBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  const s = clampPetScale(effectivePetScale);
  const vw = PET_W * s;
  const vh = PET_H * s;
  const margin = 12;
  const vx = area.x + area.width - vw - margin;
  const vy = area.y + area.height - vh;
  const dims = currentWindowDims();
  const pos = windowPosForVisualRect(vx, vy, s, dims.width, dims.height);
  return { x: pos.x, y: pos.y, width: petMetrics.width, height: petMetrics.height };
}

// 所有移动统一走 setBounds + 固定目标尺寸：不传当前尺寸回写，避免分数 DPI 下反复舍入导致窗口逐次膨胀
function movePetWindow(x, y) {
  if (!petWin || petWin.isDestroyed()) return;
  petWin.setBounds({
    x: Math.round(x),
    y: Math.round(y),
    width: petMetrics.width,
    height: petMetrics.height
  }, false);
}

// 按可见桌宠区域校正窗口位置，保证桌宠本体完整落在工作区内（透明窗口允许部分在屏幕外）
function normalizePetWindowPosition(save) {
  if (!petWin || petWin.isDestroyed()) return null;
  const cur = petWin.getBounds();
  const visible = visualRectFromWindow(cur, effectivePetScale);
  const clamped = clampVisualRect(visible);
  let finalBounds = cur;
  if (Math.abs(clamped.x - visible.x) > 0.01 || Math.abs(clamped.y - visible.y) > 0.01) {
    const pos = windowPosForVisualRect(clamped.x, clamped.y, effectivePetScale, cur.width, cur.height);
    movePetWindow(pos.x, pos.y);
    finalBounds = petWin.getBounds();
  }
  if (save) {
    persisted.petBounds = { x: finalBounds.x, y: finalBounds.y };
    savePersistedState();
  }
  return finalBounds;
}

/* ------------------------------- 桌宠窗口 ------------------------------- */

function createPetWindow() {
  petMetrics = calcPetMetrics();
  effectivePetScale = clampPetScale(persisted.petScale);
  const W = petMetrics.width;
  const H = petMetrics.height;
  let bounds;
  if (persisted.petBounds && typeof persisted.petBounds.x === 'number' && typeof persisted.petBounds.y === 'number') {
    // 按「可见桌宠区域」校正上次保存的位置（窗口透明边距可能在屏幕外）
    const savedWin = { x: persisted.petBounds.x, y: persisted.petBounds.y, width: W, height: H };
    const v = clampVisualRect(visualRectFromWindow(savedWin, effectivePetScale));
    const pos = windowPosForVisualRect(v.x, v.y, effectivePetScale, W, H);
    bounds = { x: pos.x, y: pos.y, width: W, height: H };
  } else {
    bounds = defaultPetBounds();
  }

  petWin = new BrowserWindow({
    width: W,
    height: H,
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    useContentSize: true,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    title: APP_NAME,
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });
  // 规范化一次尺寸与位置（不设置 maximizable/minimizable/fullscreenable：
  // 与 in-process-gpu 组合在 Windows 透明窗口上会触发 Electron 崩溃）
  movePetWindow(bounds.x, bounds.y);

  petWin.setAlwaysOnTop(settings && settings.general ? settings.general.alwaysOnTop !== false : true, 'floating');
  petWin.setMenuBarVisibility(false);
  hardenWebContents(petWin.webContents);


  petWin.loadFile(path.join(__dirname, '..', 'src', 'pet', 'index.html'), {
    query: { scale: String(effectivePetScale), maxScale: String(petMetrics.maxScale) }
  });

  petWin.once('ready-to-show', () => {
    if (!petWin) return;
    const finalB = normalizePetWindowPosition(false);
    persisted.petBounds = { x: finalB.x, y: finalB.y };
    persisted.petScale = effectivePetScale;
    savePersistedState();
    petMouseIgnored = false;
    const agentAutoTriggered = agentTriggeredLaunch && (!settings || !settings.general || settings.general.autoShowOnAgent !== false);
    if (agentAutoTriggered || !settings || !settings.general || settings.general.showOnStart !== false) petWin.showInactive();
    setPetIgnoreMouse(true);
    if (latestState) sendWorkUpdate();
  });

  petWin.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      petWin.hide();
      rebuildTrayMenu();
    }
  });

  petWin.on('closed', () => {
    petWin = null;
  });

  petWin.on('show', rebuildTrayMenu);
  petWin.on('hide', () => {
    rebuildTrayMenu();
    // 隐藏后立即重建 Agent 基线：此后新打开的 Agent 才会触发自动重新显示
    setTimeout(() => { pollAgentProcesses().catch(() => {}); }, 250);
  });
}

function setPetIgnoreMouse(ignore) {
  const next = !!ignore;
  if (petMouseIgnored === next) return;
  petMouseIgnored = next;
  if (!petWin || petWin.isDestroyed()) return;
  try {
    petWin.setIgnoreMouseEvents(next, { forward: true });
  } catch (e) { /* ignore */ }
}

function sendToPet(cmd) {
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) {
    petWin.webContents.send('pet:command', cmd);
  }
}

function setMotionAutoEco(flag) {
  const next = !!flag;
  if (motionAutoEco === next) return;
  motionAutoEco = next;
  sendToPet({ type: 'motion-governor', autoEco: next });
}

// 5 秒采样一次桌宠渲染进程 CPU；连续超阈值降为省电档，连续平稳后恢复
function startMotionGovernor() {
  if (motionGovernorTimer) return;
  motionGovernorTimer = setInterval(() => {
    try {
      const mode = (settings && settings.general && settings.general.motionMode) || 'standard';
      if (mode === 'eco' || !petWin || petWin.isDestroyed() || !petWin.isVisible() || petWin.webContents.isDestroyed()) {
        motionCpuBadSamples = 0;
        motionCpuGoodSamples = 0;
        setMotionAutoEco(false);
        return;
      }
      const pid = petWin.webContents.getOSProcessId();
      if (!pid) return;
      const metrics = app.getAppMetrics();
      let metric = metrics.find((m) => m && m.pid === pid);
      if (!metric) metric = metrics.find((m) => m && m.type === 'Tab');
      if (!metric) return;
      const cpu = metric.cpu && isFinite(metric.cpu.percentCPUUsage) ? metric.cpu.percentCPUUsage : 0;
      // percentCPUUsage 为整机总 CPU 的百分比（100% = 全部核心）；1.8% ≈ 12 线程机器上约 22% 单核
      const high = mode === 'lively' ? 2.6 : 1.8;
      if (cpu >= high) {
        motionCpuBadSamples += 1;
        motionCpuGoodSamples = 0;
      } else if (cpu <= high * 0.45) {
        motionCpuGoodSamples += 1;
        motionCpuBadSamples = 0;
      }
      if (!motionAutoEco && motionCpuBadSamples >= 3) {
        motionCpuBadSamples = 0;
        motionCpuGoodSamples = 0;
        setMotionAutoEco(true);
      } else if (motionAutoEco && motionCpuGoodSamples >= 6) {
        motionCpuBadSamples = 0;
        motionCpuGoodSamples = 0;
        setMotionAutoEco(false);
      }
    } catch (e) { /* 采样失败不影响桌宠主流程 */ }
  }, 5000);
  if (motionGovernorTimer.unref) motionGovernorTimer.unref();
}

function sendToTask(cmd) {
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) {
    taskWin.webContents.send('task:command', cmd);
  }
}

function resetPetPosition() {
  if (!petWin || petWin.isDestroyed()) return null;
  const b = defaultPetBounds();
  movePetWindow(b.x, b.y);
  const finalB = normalizePetWindowPosition(true);
  return finalB;
}

function setPetScaleFromMain(scale) {
  const next = clampPetScale(scale);
  effectivePetScale = next;
  persisted.petScale = next;
  // 缩放期间不移动窗口，避免打断渲染层的拖拽坐标；缩放结束由 pet:scale-end 统一校正位置
  schedulePersistState();
  return next;
}

function resetPetScale() {
  if (!petWin || petWin.isDestroyed()) return;
  const applied = setPetScaleFromMain(1);
  normalizePetWindowPosition(true);
  sendToPet({ type: 'set-scale', scale: applied });
  rebuildTrayMenu();
}

/* ----------------------------- 设置 / 专注 / 告警 / 审批 / AI ----------------------------- */

function ensureBridgeToken(userData) {
  const file = path.join(userData, 'bridge-token.txt');
  try {
    const cur = fs.readFileSync(file, 'utf8').trim();
    if (cur.length >= 16) return cur;
  } catch (e) { /* create below */ }
  const token = crypto.randomBytes(24).toString('hex');
  try {
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(file, token, { encoding: 'utf8', mode: 0o600 });
  } catch (e) { /* ignore */ }
  return token;
}

function regenerateBridgeToken() {
  const userData = app.getPath('userData');
  const token = crypto.randomBytes(24).toString('hex');
  bridgeToken = token;
  try { fs.writeFileSync(path.join(userData, 'bridge-token.txt'), token, { encoding: 'utf8', mode: 0o600 }); } catch (e) { /* ignore */ }
  return token;
}

function claudeDir() {
  return process.env.MOMO_CLAUDE_DIR || path.join(os.homedir(), '.claude');
}

function writeHookLauncherInfo(userData) {
  return paths.writeHookLauncher({
    userDataDir: userData || app.getPath('userData'),
    electronPath: process.execPath,
    appRoot: app.getAppPath(),
    packaged: app.isPackaged
  });
}

function mt(key, vars) {
  try {
    return MomoI18n.create((settings && settings.general && settings.general.language) || 'auto', app.getLocale()).t(key, vars);
  } catch (e) { return key; }
}

function isAllowedExternalUrl(url) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:') return false;
    if (u.hostname !== 'github.com') return false;
    return u.pathname === '/Tiom516/momo-desktop-pet' || u.pathname.indexOf('/Tiom516/momo-desktop-pet/') === 0;
  } catch (e) { return false; }
}

async function runUpdateCheck() {
  if (updateState.status === 'checking') return updateState;
  updateState = { status: 'checking' };
  let res;
  try {
    res = await updateCheck.checkForUpdates({ currentVersion: APP_VERSION });
  } catch (e) {
    res = { status: 'error', error: 'EXCEPTION', currentVersion: APP_VERSION };
  }
  updateState = Object.assign({ checkedAt: Date.now() }, res);
  rebuildTrayMenu();
  return updateState;
}

function scheduleAutoUpdateCheck() {
  if (process.argv.includes('--smoke') || process.env.MOMO_DISABLE_UPDATE_CHECK === '1') return;
  const tick = () => {
    if (!settings || !settings.general || !settings.general.autoCheckUpdates) return;
    runUpdateCheck();
  };
  const t = setTimeout(tick, 6000);
  if (t.unref) t.unref();
  updateAutoTimer = setInterval(tick, 24 * 60 * 60 * 1000);
  if (updateAutoTimer.unref) updateAutoTimer.unref();
}

// 全新安装首次启动引导：仅当 settings.onboarding.completed === false 时触发一次
function maybeStartOnboarding() {
  if (!settingsStore) return;
  if (process.argv.includes('--smoke') || process.argv.includes('--demo') || agentTriggeredLaunch) return;
  if (process.env.MOMO_SKIP_ONBOARDING === '1' || process.env.MOMO_DEMO === '1') return;
  const cur = settingsStore.get();
  if (!cur || !cur.onboarding || cur.onboarding.completed) return;
  setTimeout(() => {
    if (!settingsStore) return;
    const s2 = settingsStore.get();
    if (!s2 || !s2.onboarding || s2.onboarding.completed) return;
    if (!taskWin || taskWin.isDestroyed()) createTaskWindow({ panel: 'welcome' });
    else sendToTask({ type: 'open-panel', panel: 'welcome' });
  }, 1600);
}

function onTrayCheckUpdates() {
  if (updateState.status === 'update-available' && updateState.url) {
    try { shell.openExternal(updateState.url); } catch (e) { /* ignore */ }
    return;
  }
  runUpdateCheck().then((res) => {
    if (res.status === 'update-available' && res.url) {
      try { shell.openExternal(res.url); } catch (e) { /* ignore */ }
      return;
    }
    try {
      if (tray && !tray.isDestroyed() && tray.displayBalloon) {
        let key = 'settings.about.failed';
        if (res.status === 'latest') key = 'settings.about.upToDate';
        else if (res.status === 'no-release') key = 'settings.about.noRelease';
        else if (res.status === 'error') {
          const code = String(res.error || '');
          if (code === 'TIMEOUT') key = 'settings.about.failedTimeout';
          else if (code === 'NETWORK' || code === 'NO_FETCH') key = 'settings.about.failedNetwork';
          else if (/^HTTP_/.test(code)) key = 'settings.about.failedHttp';
          else if (code === 'INVALID_RESPONSE') key = 'settings.about.failedInvalid';
        }
        tray.displayBalloon({ title: APP_NAME, content: mt(key, { code: String((res && res.error) || '').replace(/^HTTP_/, '') }) });
      }
    } catch (e) { /* ignore */ }
  });
}

function approvalHookStatus() {
  const info = hookInstaller.inspect({ claudeDir: claudeDir() });
  return Object.assign({ tokenReady: !!bridgeToken }, info);
}

// Hook 已安装时审批由 Hook 事件高置信度上报，关闭启发式弱提示，避免重复与误报
function syncClaudeHeuristic() {
  if (!claudeWatcher) return;
  let hookOn = false;
  try {
    const hs = approvalHookStatus();
    hookOn = !!(hs && (hs.installed || hs.permissionInstalled));
  } catch (e) { hookOn = false; }
  if (claudeWatcher.suppressHeuristic !== hookOn) {
    claudeWatcher.suppressHeuristic = hookOn;
    try { claudeWatcher.tick(); } catch (e) { /* ignore */ }
  }
}

/* ----------------------------- Agent 启动联动 ----------------------------- */

function autoWatcherDisabledByEnv() {
  return process.argv.includes('--smoke') || process.env.MOMO_DISABLE_WATCHER === '1';
}

function processPidAlive(pid) {
  const n = Number(pid);
  if (!n || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

function readWatcherPid(userData) {
  try {
    const pid = Number(fs.readFileSync(startupWatcher.pidFilePath(userData), 'utf8').trim());
    return pid && processPidAlive(pid) ? pid : 0;
  } catch (e) { return 0; }
}

function ensureWatcherProcess() {
  if (autoWatcherDisabledByEnv() || (process.platform !== 'win32' && process.platform !== 'darwin' && process.platform !== 'linux')) return { ok: false, skipped: true };
  const g = (settings && settings.general) || {};
  if (g.autoShowOnAgent === false || g.agentWatcher === false) return { ok: false, disabled: true };
  const userData = app.getPath('userData');
  const existing = readWatcherPid(userData);
  if (existing) return { ok: true, running: true, pid: existing };
  const env = Object.assign({}, process.env);
  env.ELECTRON_RUN_AS_NODE = '1';
  env.MOMO_USER_DATA = userData;
  env.MOMO_WATCHER_SKIP_INITIAL = '1';
  if (app.isPackaged) env.MOMO_PACKAGED = '1';
  delete env.MOMO_AGENT_TRIGGERED;
  try {
    const watchScript = paths.runtimeScriptPath('agent-watch.js', app.getAppPath());
    const child = spawn(process.execPath, [watchScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath(),
      env: env
    });
    child.unref();
    return { ok: true, spawned: true, pid: child.pid };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function syncAgentWatcher(s) {
  if (autoWatcherDisabledByEnv()) return;
  const g = (s && s.general) || {};
  const on = g.autoShowOnAgent !== false && g.agentWatcher !== false;
  if (process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux') {
    if (on) {
      watcherInstallStatus = startupWatcher.install({
        userDataDir: app.getPath('userData'),
        electronPath: process.execPath,
        watchScript: paths.runtimeScriptPath('agent-watch.js', app.getAppPath()),
        packaged: app.isPackaged
      });
    } else {
      watcherInstallStatus = startupWatcher.remove({});
    }
  }
  if (on) ensureWatcherProcess();
}

function showPetForAgent(reason, label) {
  if (!settings || !settings.general || settings.general.autoShowOnAgent === false) return false;
  if (!petWin || petWin.isDestroyed()) return false;
  const now = Date.now();
  if (now - lastAutoShowAt < 900) return false;
  lastAutoShowAt = now;
  lastAutoTriggerReason = (reason || 'agent') + (label ? ':' + label : '');
  try {
    if (settings.general.alwaysOnTop !== false) petWin.setAlwaysOnTop(true, 'floating');
    if (!petWin.isVisible()) petWin.showInactive();
    try { petWin.moveTop(); } catch (e) { /* ignore */ }
    rebuildTrayMenu();
    return true;
  } catch (e) { return false; }
}

function handleAgentSessionAutoShow(sessions) {
  const map = new Map();
  const labels = [];
  for (const s of (sessions || [])) {
    if (!s || !s.sessionKey) continue;
    const active = s.status === 'working' || s.status === 'awaiting_approval' || s.status === 'awaiting_input';
    map.set(s.sessionKey, active);
    if (active) labels.push(s.agentLabel || s.agentId || 'Agent');
  }
  if (knownSessionActivity === null) {
    knownSessionActivity = map;
    return;
  }
  let trigger = false;
  for (const [key, active] of map) {
    if (!knownSessionActivity.has(key)) trigger = true;
    else if (active && !knownSessionActivity.get(key)) trigger = true;
    if (trigger) break;
  }
  knownSessionActivity = map;
  if (trigger) showPetForAgent('session', labels[0] || '');
}

function customAgentProcessesOf(s) {
  return normalizeCustomProcesses(s && s.general ? s.general.agentWatchCustom : []);
}

async function pollAgentProcesses() {
  if (!settings || !settings.general) return;
  if (autoWatcherDisabledByEnv()) return;
  // 桌宠可见时无需做 Agent 进程/命令行扫描（自动显示只服务于隐藏到托盘的场景）；
  // 隐藏后先重建一次基线，避免隐藏瞬间已存在的 Agent 被误判为“新打开”。
  if (petWin && !petWin.isDestroyed() && petWin.isVisible()) {
    autoAgentBaselineStale = true;
    return;
  }
  const custom = customAgentProcessesOf(settings);
  let res;
  try { res = await agentProcessDetector.detect(custom); } catch (e) { return; }
  if (!res || !res.ok) return;
  const current = new Set(res.agents || []);
  if (knownAgentProcesses === null || autoAgentBaselineStale) {
    autoAgentBaselineStale = false;
    knownAgentProcesses = current;
    return;
  }
  const fresh = Array.from(current).filter((id) => !knownAgentProcesses.has(id));
  knownAgentProcesses = current;
  if (!fresh.length) return;
  if (settings.general.autoShowOnAgent === false) return;
  showPetForAgent('process', agentLabels(fresh, custom).join('/'));
}

function startAutoAgentWatcher() {
  if (autoAgentTimer || autoWatcherDisabledByEnv()) return;
  try { pollAgentProcesses(); } catch (e) { /* ignore */ }
  // 隐藏时每 4 秒轮询一次；桌宠可见时上面会直接跳过，不产生额外开销
  autoAgentTimer = setInterval(() => { pollAgentProcesses().catch(() => {}); }, 4000);
  if (autoAgentTimer.unref) autoAgentTimer.unref();
}

function stopAutoAgentWatcher() {
  if (autoAgentTimer) clearInterval(autoAgentTimer);
  autoAgentTimer = null;
}

function getAutoStatus() {
  const hook = approvalHookStatus();
  const userData = app.getPath('userData');
  const startup = process.platform === 'win32' ? startupWatcher.inspect({}) : { supported: false, installed: false, path: '' };
  const g = (settings && settings.general) || {};
  const watcherPid = readWatcherPid(userData);
  const customProcesses = customAgentProcessesOf(settings);
  const detected = knownAgentProcesses ? Array.from(knownAgentProcesses) : [];
  return {
    platform: process.platform,
    autoShowOnAgent: g.autoShowOnAgent !== false,
    agentWatcher: g.agentWatcher !== false,
    watcherSupported: startup.supported,
    startupScriptInstalled: !!startup.installed,
    startupScriptPath: startup.path || '',
    watcherPid: watcherPid,
    watcherRunning: !!watcherPid,
    detectedAgents: detected,
    detectedAgentLabels: agentLabels(detected, customProcesses),
    supportedAgents: supportedAgents().map((a) => a.label),
    customProcesses: customProcesses,
    agentTriggeredLaunch: agentTriggeredLaunch,
    lastAutoTriggerReason: lastAutoTriggerReason,
    hookInstalled: !!hook.installed,
    hookPermissionInstalled: !!hook.permissionInstalled,
    hookSessionInstalled: !!hook.sessionInstalled,
    claudeSettingsPath: hook.path || '',
    genericEnsureCommand: 'node electron/hook-bridge.js --ensure-pet'
  };
}

function initServices(userData) {
  approvalService = new ApprovalService({
    historyPath: path.join(userData, 'approvals-log.json'),
    getSettings: () => settingsStore.get()
  });
  approvalService.on('request', handleApprovalRequest);
  approvalService.on('decision', handleApprovalSettled);
  approvalService.on('expire', handleApprovalExpired);
  approvalService.on('update', () => broadcastApproval());

  focusTimer = new FocusTimer({
    statePath: path.join(userData, 'focus-state.json'),
    getSettings: () => settingsStore.get()
  });
  focusTimer.on('update', (st) => {
    lastFocusState = st;
    broadcastFocus();
  });
  focusTimer.on('reminder', handleFocusReminder);
  focusTimer.startTimer();

  alertCenter = new AlertCenter({
    historyPath: path.join(userData, 'alerts-history.json'),
    getSettings: () => settingsStore.get()
  });
  alertCenter.on('update', (st) => {
    lastAlertState = st;
    broadcastAlerts();
  });
  alertCenter.on('alert', (alert) => handleAlertTriggered(alert));

  const disableCcSwitch = process.env.MOMO_CCSWITCH_DISABLE === '1' || process.argv.includes('--smoke');
  ccSwitchDetector = disableCcSwitch ? null : new CCSwitchDetector();
  aiService = new AiService({
    userDataPath: userData,
    getSettings: () => settingsStore.get(),
    safeStorage: safeStorage || null,
    ccSwitchDetector: ccSwitchDetector
  });

  // 工作手账：只读增量索引本机 Agent 会话（数据写 <userData>/journal/，不修改原始文件）
  journalService = new JournalService({
    userDataDir: userData,
    claudeDir: claudeDir(),
    pricingPath: path.join(userData, 'model-pricing.json'),
    getSettings: () => (settingsStore ? settingsStore.get() : {}),
    aiService: aiService
  });
  journalService.on('update', (info) => {
    if (taskWin && !taskWin.isDestroyed() && taskWin.webContents && !taskWin.webContents.isDestroyed()) {
      taskWin.webContents.send('journal:update', info || {});
    }
  });
  journalService.start();
}

function refreshAiAuto(force) {
  if (!aiService || !aiService.refreshAuto) return Promise.resolve(null);
  // 手动 / 关闭模式下不再周期性探测 CC Switch，减少无意义的文件读取与本地端口探测
  const mode = settings && settings.ai ? settings.ai.mode : 'auto';
  if (!force && (mode === 'manual' || mode === 'off')) return Promise.resolve(null);
  if (aiRefreshPromise && !force) return aiRefreshPromise;
  const p = aiService.refreshAuto(!!force).then((res) => {
    if (res && res.changed) broadcastAiConfig();
    return res;
  }).catch(() => null).then((res) => {
    if (aiRefreshPromise === p) aiRefreshPromise = null;
    return res;
  });
  aiRefreshPromise = p;
  return p;
}

function approvalSessionId(req) {
  if (req.sessionId) return req.sessionId;
  if (req.sessionKey && req.sessionKey.indexOf('claude:') === 0) return req.sessionKey.slice(7);
  return 'default';
}

function handleApprovalRequest(req) {
  if (agentHub && req.agentId === 'claude') {
    agentHub.ingestEvent({
      agentId: 'claude',
      sessionId: approvalSessionId(req),
      type: 'approval.requested',
      payload: {
        id: req.id,
        title: req.title,
        detail: req.summary || req.detail,
        tool: req.tool,
        kind: 'approval'
      }
    });
  }
  if (petWin && !petWin.isDestroyed() && !petWin.isVisible()) petWin.showInactive();
  broadcastApproval();
  broadcastState();
  rebuildTrayMenu();
}

function handleApprovalSettled(ev) {
  if (!ev || !ev.request) return;
  const req = ev.request;
  if (agentHub && req.agentId === 'claude') {
    agentHub.ingestEvent({ agentId: 'claude', sessionId: approvalSessionId(req), type: 'approval.resolved', payload: { id: req.id, decision: ev.decision } });
  }
  broadcastApproval();
  broadcastState();
  rebuildTrayMenu();
}

function handleApprovalExpired(ev) {
  if (!ev || !ev.request) return;
  const req = ev.request;
  if (agentHub && req.agentId === 'claude') {
    agentHub.ingestEvent({ agentId: 'claude', sessionId: approvalSessionId(req), type: 'approval.resolved', payload: { id: req.id, expired: true } });
  }
  if (ev.reason === 'timeout') {
    sendToPet({ type: 'approval-expired', message: '等待确认已超时，已回到原窗口处理～' });
  }
  broadcastApproval();
  broadcastState();
  rebuildTrayMenu();
}

function decorateState(base) {
  if (!base || typeof base !== 'object') return base;
  const out = Object.assign({}, base);
  const pending = Array.isArray(base.pendingApprovals) ? base.pendingApprovals.slice() : [];
  if (!approvalService) {
    out.pendingApprovals = pending;
    return out;
  }
  const hookPending = approvalService.listPending();
  if (!hookPending.length) {
    out.pendingApprovals = pending;
    return out;
  }
  const hookSessions = new Set(hookPending.map((r) => r.sessionKey));
  const merged = pending.filter((p) => !hookSessions.has(p.sessionKey));
  for (let i = hookPending.length - 1; i >= 0; i--) {
    const r = hookPending[i];
    merged.unshift({
      sessionKey: r.sessionKey,
      agentId: r.agentId,
      agentLabel: r.agentLabel,
      sessionId: r.sessionId,
      title: r.title,
      approval: {
        id: r.id,
        title: r.title,
        detail: r.detail,
        tool: r.tool,
        summary: r.summary,
        riskLevel: r.riskLevel,
        riskReasons: r.riskReasons,
        source: 'hook',
        confidence: 'high',
        kind: 'approval',
        canDecide: true,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
        inputText: r.inputText
      },
      status: 'awaiting_approval',
      phaseLabel: '等待确认',
      phaseDetail: r.title + (r.summary ? ' · ' + r.summary : ''),
      approvalId: r.id,
      canDecide: true,
      riskLevel: r.riskLevel,
      riskReasons: r.riskReasons,
      expiresAt: r.expiresAt,
      tool: r.tool,
      summary: r.summary,
      since: r.createdAt
    });
  }
  out.pendingApprovals = merged;
  return out;
}

let lastTrayFocusSig = '';
let lastTrayAlertSig = '';

function broadcastFocus() {
  const st = focusTimer ? focusTimer.getState() : null;
  if (!st) return;
  lastFocusState = st;
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) petWin.webContents.send('focus:update', st);
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) taskWin.webContents.send('focus:update', st);
  const sig = st.mode + '|' + st.status + '|' + (st.settings.enabled ? '1' : '0');
  if (sig !== lastTrayFocusSig) {
    lastTrayFocusSig = sig;
    rebuildTrayMenu();
  }
}

function broadcastAlerts() {
  const st = alertCenter ? alertCenter.getState() : null;
  if (!st) return;
  lastAlertState = st;
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) petWin.webContents.send('alerts:update', st);
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) taskWin.webContents.send('alerts:update', st);
  const sig = st.active.map((a) => a.id).join(',') + '|' + (st.enabled ? '1' : '0') + '|' + (st.quiet ? '1' : '0');
  if (sig !== lastTrayAlertSig) {
    lastTrayAlertSig = sig;
    rebuildTrayMenu();
  }
}

function broadcastApproval() {
  const st = approvalService ? approvalService.getState() : { pending: [], history: [] };
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) petWin.webContents.send('approval:update', st);
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) taskWin.webContents.send('approval:update', st);
}

function broadcastSettings() {
  const data = settingsStore ? settingsStore.get() : null;
  if (!data) return;
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) petWin.webContents.send('settings:update', data);
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) taskWin.webContents.send('settings:update', data);
}

function broadcastAiConfig() {
  if (!aiService) return;
  const payload = { config: aiService.getConfig(), usage: aiService.getUsage() };
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) petWin.webContents.send('ai:config-update', payload);
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) taskWin.webContents.send('ai:config-update', payload);
}

function broadcastSummary(payload) {
  if (!payload) return;
  latestSummaryEvent = payload;
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) taskWin.webContents.send('summary:update', payload);
}

function desktopNotify(title, content, onClick) {
  try {
    if (process.platform === 'win32' && tray && !tray.isDestroyed() && typeof tray.displayBalloon === 'function') {
      tray.displayBalloon({ iconType: 'info', title: title, content: content });
    } else {
      const { Notification } = require('electron');
      if (Notification && Notification.isSupported && Notification.isSupported()) {
        const n = new Notification({ title: title, body: content, silent: false });
        if (onClick) n.on('click', onClick);
        n.show();
      }
    }
  } catch (e) { /* 通知失败不影响主流程 */ }
}

function handleFocusReminder(r) {
  if (!r || !settings) return;
  if (r.type === 'skipped') return;
  const a = settings.alerts || {};
  if (a.quietEnabled && inQuietWindow(Date.now(), a.quietFrom, a.quietTo)) return;
  const titles = { 'focus-done': '专注完成', 'break-done': '休息结束', sedentary: '起来活动一下', eye_rest: '看看远处吧' };
  const title = r.title || titles[r.type] || '专注提醒';
  const message = r.message || '专注计时到点啦～';
  const sound = settings.focus.sound !== false && settings.general.sound !== false;
  sendToPet({ type: 'focus-reminder', kind: r.type, title: title, message: message, sound: sound });
  if (a.notify !== false) desktopNotify('MOMO · ' + title, message, () => createTaskWindow({}));
}

function handleAlertTriggered(alert) {
  if (!alert || !settings || !settings.alerts || !settings.alerts.enabled) return;
  if (!alert.test && alertCenter && alertCenter.isQuiet()) return;
  const sound = settings.alerts.sound !== false && settings.general.sound !== false;
  sendToPet({ type: 'health-alert', level: alert.level, rule: alert.rule, title: alert.title, message: alert.message, sound: sound });
  if (settings.alerts.notify !== false) desktopNotify('MOMO 健康提醒 · ' + alert.title, alert.message, () => createTaskWindow({}));
}

function handleSettingsChange(next) {
  const prev = settings || {};
  const changed = {};
  for (const k of ['general', 'approval', 'ai', 'agents', 'alerts', 'focus', 'security', 'journal']) {
    changed[k] = JSON.stringify(prev[k] || null) !== JSON.stringify(next[k] || null);
  }
  settings = next;
  if (changed.general) {
    if (prev.general && prev.general.autoLaunch !== next.general.autoLaunch) {
      try { app.setLoginItemSettings({ openAtLogin: !!next.general.autoLaunch }); } catch (e) { /* ignore */ }
    }
    if (prev.general && prev.general.alwaysOnTop !== next.general.alwaysOnTop && petWin && !petWin.isDestroyed()) {
      try { petWin.setAlwaysOnTop(next.general.alwaysOnTop !== false, 'floating'); } catch (e) { /* ignore */ }
    }
    if (!prev.general || prev.general.autoShowOnAgent !== next.general.autoShowOnAgent || prev.general.agentWatcher !== next.general.agentWatcher) {
      syncAgentWatcher(next);
    }
    if (!prev.general || prev.general.motionMode !== next.general.motionMode) {
      motionCpuBadSamples = 0;
      motionCpuGoodSamples = 0;
      if (next.general.motionMode === 'eco') setMotionAutoEco(false);
    }
    if (next.general.autoCheckUpdates && (!prev.general || !prev.general.autoCheckUpdates)) {
      setTimeout(() => { if (settings && settings.general && settings.general.autoCheckUpdates) runUpdateCheck(); }, 1200);
    }
  }
  if (changed.approval && claudeWatcher && next.approval) {
    claudeWatcher.approvalHeuristicMs = Math.max(5000, (Number(next.approval.heuristicSec) || 25) * 1000);
    syncClaudeHeuristic();
  }
  if (changed.agents && agentHub) {
    agentHub.refresh();
    broadcastSessions(true);
    broadcastState();
  }
  if (changed.alerts && alertCenter) {
    alertCenter.refresh();
    const alertsOn = !!(next.alerts && next.alerts.enabled);
    const taskOpen = !!(taskWin && !taskWin.isDestroyed());
    if (alertsOn) {
      ensureSystemMonitor().setIntervalMs(taskOpen ? 1000 : 3000);
      systemMonitor.start();
    } else {
      alertCenter.handleSystemState({ cpu: {}, memory: {}, temperature: { available: false }, disk: { available: false } });
      if (!taskOpen && systemMonitor) systemMonitor.stop();
    }
  }
  if (changed.focus && focusTimer) {
    focusTimer.settingsChanged();
  }
  if (changed.ai) {
    const modeChanged = !prev.ai || prev.ai.mode !== next.ai.mode;
    refreshAiAuto(!!modeChanged);
    broadcastAiConfig();
  }
  if (changed.journal && journalService) {
    // 隐私口径变更（是否记录正文）需要立即按新口径重建索引，避免旧正文残留
    const prevRecord = !!(prev.journal && prev.journal.recordPromptText !== false);
    const nextRecord = !!(next.journal && next.journal.recordPromptText !== false);
    if (prevRecord !== nextRecord) {
      journalService.clearAll();
      journalService.refresh();
    }
    journalService.settingsChanged();
    if (taskWin && !taskWin.isDestroyed() && taskWin.webContents && !taskWin.webContents.isDestroyed()) {
      taskWin.webContents.send('journal:update', Object.assign({ scanning: false, progress: 1 }, journalService.getFreshness(), { changed: true }));
    }
  }
  broadcastSettings();
  if (changed.general || changed.approval || changed.agents || changed.alerts || changed.focus) rebuildTrayMenu();
}

function triggerSummaryForDone(state, auto) {
  if (!state || state.status !== 'done' || !state.startedAt || !state.completedAt) return;
  const key = turnKeyOf(state);
  if (!key) return;
  let copy;
  try { copy = JSON.parse(JSON.stringify(state)); } catch (e) { copy = Object.assign({}, state); }
  lastCompletedTurn = { key: key, state: copy };
  const existing = aiService ? aiService.getSummary(key) : null;
  if (existing) {
    broadcastSummary({ key: key, status: 'done', summary: existing, auto: !!auto });
    return;
  }
  if (!auto) {
    broadcastSummary({ key: key, status: 'idle', auto: false });
    return;
  }
  if (!aiService) return;
  const cfg = aiService.getConfig();
  if (!cfg.autoSummary || !cfg.configured) {
    broadcastSummary({ key: key, status: 'idle', auto: true });
    return;
  }
  runSummaryForTurn(lastCompletedTurn, { auto: true });
}

async function runSummaryForTurn(turn, opts) {
  opts = opts || {};
  if (!aiService) return { ok: false, code: 'NO_AI', message: 'AI 服务未初始化' };
  if (!turn || !turn.state) return { ok: false, code: 'NO_TASK', message: '没有可总结的任务' };
  await refreshAiAuto(false);
  const key = turn.key || turnKeyOf(turn.state) || ('live-' + Date.now());
  if (summaryInFlight.has(key)) return { ok: false, code: 'IN_FLIGHT', message: '正在生成总结，请稍候' };
  summaryInFlight.add(key);
  broadcastSummary({ key: key, status: 'loading', auto: !!opts.auto });
  let res;
  try {
    res = await aiService.summarize({
      state: turn.state,
      finalReplyText: turn.state.finalReplyText || '',
      key: turn.key || null
    });
  } catch (e) {
    res = { ok: false, code: 'AI_ERROR', message: 'AI 总结失败：' + (e && e.message ? e.message : '未知错误') };
  }
  summaryInFlight.delete(key);
  if (res && res.ok) {
    broadcastSummary({ key: key, status: 'done', summary: res.summary, auto: !!opts.auto });
  } else {
    broadcastSummary({ key: key, status: 'error', code: res && res.code, message: (res && res.message) || '生成失败', auto: !!opts.auto });
  }
  broadcastAiConfig();
  return res;
}

/* ----------------------------- 系统健康监控 ----------------------------- */

function appPrivateMemoryMb() {
  try {
    const metrics = app.getAppMetrics();
    let kb = 0;
    for (const m of metrics) {
      if (m && m.memory && Number(m.memory.privateBytes) > 0) kb += Number(m.memory.privateBytes);
    }
    return Math.round(kb / 1024);
  } catch (e) { return 0; }
}

function ensureSystemMonitor() {
  if (!systemMonitor) {
    systemMonitor = new SystemMonitor({
      onUpdate: (state) => {
        if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) {
          taskWin.webContents.send('system:update', state);
        }
        if (alertCenter && settings && settings.alerts && settings.alerts.enabled) {
          try { alertCenter.handleSystemState(state); } catch (e) { /* ignore */ }
        }
      },
      getPetMemory: () => ({ privateMb: appPrivateMemoryMb() })
    });
  }
  systemMonitor.start();
  return systemMonitor;
}

/* ------------------------------- 任务台窗口 ------------------------------- */

function createTaskWindow(opts) {
  opts = opts || {};
  if (taskWin && !taskWin.isDestroyed()) {
    if (taskWin.isMinimized()) taskWin.restore();
    taskWin.show();
    taskWin.focus();
    if (latestState) taskWin.webContents.send('task:update', latestState);
    if (opts.panel) setTimeout(() => sendToTask({ type: 'open-panel', panel: opts.panel }), 150);
    if (opts.view) setTimeout(() => sendToTask({ type: 'open-view', view: opts.view, range: opts.range || '' }), 150);
    return taskWin;
  }

  const area = screen.getPrimaryDisplay().workArea;
  const taskWidth = Math.min(TASK_W, Math.max(980, area.width - 32));
  const taskHeight = Math.min(TASK_H, Math.max(640, area.height - 72));

  taskWin = new BrowserWindow({
    width: taskWidth,
    height: taskHeight,
    useContentSize: true,
    minWidth: Math.min(1040, taskWidth),
    minHeight: Math.min(680, taskHeight),
    show: false,
    title: 'MOMO 任务台',
    icon: ICON_PATH,
    backgroundColor: '#f4f1e9',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  taskWin.setMenuBarVisibility(false);
  taskWin.center();
  const pushWinState = () => {
    if (!taskWin || taskWin.isDestroyed()) return;
    try { taskWin.webContents.send('window:state', { maximized: taskWin.isMaximized() }); } catch (e) { /* ignore */ }
  };
  taskWin.on('maximize', pushWinState);
  taskWin.on('unmaximize', pushWinState);
  hardenWebContents(taskWin.webContents);

  taskWin.loadFile(path.join(__dirname, '..', 'src', 'task', 'index.html'), {
    query: { mode: 'window', compose: opts.compose ? '1' : '0', panel: opts.panel || '', view: opts.view || '', range: opts.range || '' }
  });

  taskWin.once('ready-to-show', () => {
    if (!taskWin) return;
    taskWin.show();
    taskWin.focus();
    if (latestState) taskWin.webContents.send('task:update', latestState);
  });

  ensureSystemMonitor();
  // 任务台打开时 2 秒采样一次即可，降低系统健康卡片与 GPU 合成开销
  systemMonitor.setIntervalMs(2000);
  systemMonitor.start();

  taskWin.webContents.once('did-finish-load', () => {
    if (!taskWin || taskWin.isDestroyed()) return;
    if (latestState) taskWin.webContents.send('task:update', latestState);
    if (systemMonitor) {
      const sys = systemMonitor.getState();
      if (sys) taskWin.webContents.send('system:update', sys);
    }
    if (latestSessions.length) taskWin.webContents.send('sessions:update', latestSessions);
    if (characterManager) {
      const ch = characterManager.getActivePayload();
      if (ch) taskWin.webContents.send('character:update', ch);
    }
    if (settingsStore) taskWin.webContents.send('settings:update', settingsStore.get());
    if (focusTimer) taskWin.webContents.send('focus:update', focusTimer.getState());
    if (alertCenter) taskWin.webContents.send('alerts:update', alertCenter.getState());
    if (approvalService) taskWin.webContents.send('approval:update', approvalService.getState());
    if (latestSummaryEvent) taskWin.webContents.send('summary:update', latestSummaryEvent);
    if (aiService) taskWin.webContents.send('ai:config-update', { config: aiService.getConfig(), usage: aiService.getUsage() });
  });

  taskWin.on('closed', () => {
    taskWin = null;
    if (systemMonitor) {
      if (settings && settings.alerts && settings.alerts.enabled) systemMonitor.setIntervalMs(3000);
      else systemMonitor.stop();
    }
  });

  return taskWin;
}

/* --------------------------------- 托盘 --------------------------------- */

function createTray() {
  try {
    const img = nativeImage.createFromPath(ICON_PATH);
    tray = new Tray(img.isEmpty() ? path.join(ASSETS, 'icon.png') : ICON_PATH);
    tray.setToolTip(APP_NAME + ' · 实时同步 Agent 进度');
    tray.on('double-click', togglePetVisibility);
    tray.on('balloon-click', () => {
      const pending = (latestSessions || []).find((x) => x.status === 'awaiting_approval' || x.status === 'awaiting_input');
      if (pending) focusSessionByKey(pending.sessionKey);
      else createTaskWindow({});
    });
    rebuildTrayMenu();
  } catch (e) {
    console.warn('[MOMO] 托盘创建失败：', e.message);
  }
}

function rebuildTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const visible = !!(petWin && petWin.isVisible());
  const st = claudeState ? claudeState.status : 'idle';
  const statusLabel = (st === 'awaiting_approval' || st === 'awaiting_input') ? mt('tray.status.awaiting') : st === 'working' ? mt('tray.status.working') : st === 'done' ? mt('tray.status.done') : st === 'error' ? mt('tray.status.error') : mt('tray.status.idle');
  const sessions = (agentHub && agentHub.getSessions()) || [];
  const blocks = [];
  const pending = sessions.filter((x) => x.status === 'awaiting_approval' || x.status === 'awaiting_input');
  const hookPending = (approvalService && approvalService.listPending()) || [];
  if (hookPending.length) {
    for (const r of hookPending.slice(0, 3)) {
      const sub = [{ label: mt('tray.openWorkspaceHandle'), click: () => createTaskWindow({}) }];
      if (r.riskLevel !== 'high') {
        sub.push({ label: mt('tray.allowOnce'), click: () => { if (approvalService) approvalService.decide(r.id, 'allow', {}); } });
      }
      sub.push({ label: mt('tray.denyOnce'), click: () => { if (approvalService) approvalService.decide(r.id, 'deny', {}); } });
      blocks.push({
        label: '✋ ' + (r.riskLevel === 'high' ? '[!' + mt('tray.status.awaiting') + '] ' : '') + cleanMenuText(r.title + (r.summary ? '：' + r.summary : ''), 24),
        submenu: sub
      });
    }
  }
  for (const p of pending.slice(0, 3)) {
    const ap = p.approval || {};
    if (hookPending.some((r) => r.sessionKey === p.sessionKey)) continue;
    blocks.push({
      label: '⏸ ' + (p.agentLabel || p.agentId || 'Agent') + ' · ' + mt('tray.status.awaiting') + '：' + cleanMenuText(ap.title || p.title || p.phaseLabel || '', 22),
      click: () => focusSessionByKey(p.sessionKey)
    });
  }
  if (pending.length || hookPending.length) blocks.push({ type: 'separator' });
  if (alertCenter && lastAlertState && lastAlertState.active && lastAlertState.active.length) {
    for (const a of lastAlertState.active.slice(0, 2)) {
      blocks.push({
        label: '⚠ ' + cleanMenuText(a.title + '：' + a.message, 28),
        submenu: [
          { label: mt('tray.viewInWorkspace'), click: () => createTaskWindow({}) },
          { label: mt('tray.snooze', { min: (settings.alerts && settings.alerts.snoozeMin) || 30 }), click: () => { try { alertCenter.snooze(a.rule); } catch (e) { /* ignore */ } } },
          { label: mt('tray.dismiss'), click: () => { try { alertCenter.dismiss(a.rule); } catch (e) { /* ignore */ } } }
        ]
      });
    }
    blocks.push({ type: 'separator' });
  }
  const focusMenu = [];
  if (focusTimer) {
    const fs = focusTimer.getState();
    const stKey = fs.status === 'running' ? (fs.mode === 'focus' ? 'tray.focus.state.running' : 'tray.focus.state.break') : fs.status === 'paused' ? 'tray.focus.state.paused' : (fs.mode === 'focus' ? 'tray.focus.state.idle' : 'tray.focus.state.waitBreak');
    focusMenu.push({ label: mt('tray.focus.current', { state: mt(stKey), min: fs.today.focusMinutes }), enabled: false });
    focusMenu.push({ label: fs.status === 'running' ? mt('tray.focus.pause') : fs.status === 'paused' ? mt('tray.focus.resume') : mt('tray.focus.start'), click: () => { try { focusTimer.toggle(); } catch (e) { /* ignore */ } } });
    focusMenu.push({ label: mt('tray.focus.skip'), click: () => { try { focusTimer.skip(); } catch (e) { /* ignore */ } } });
    focusMenu.push({ label: mt('tray.focus.reset'), click: () => { try { focusTimer.reset(); } catch (e) { /* ignore */ } } });
  } else {
    focusMenu.push({ label: mt('tray.focus.notReady'), enabled: false });
  }
  const activeKey = claudeState ? claudeState.sessionKey : null;
  let sessionMenu = [{ label: mt('tray.noSessions'), enabled: false }];
  if (sessions.length) {
    sessionMenu = sessions.slice(0, 12).map((x) => {
      const stKey = (x.status === 'awaiting_approval' || x.status === 'awaiting_input') ? 'tray.status.awaiting' : x.status === 'working' ? 'tray.status.working' : x.status === 'done' ? 'tray.status.done' : x.status === 'error' ? 'tray.status.error' : 'tray.status.idle';
      return {
        label: '[' + (x.agentLabel || x.agentId || 'Agent') + '] ' + cleanMenuText(x.shortTitle || x.projectName || x.sessionId || '', 20) + ' · ' + mt(stKey),
        type: 'radio',
        checked: x.sessionKey === activeKey,
        click: () => { if (agentHub) agentHub.pinSession(x.sessionKey); rebuildTrayMenu(); }
      };
    });
  }
  const menu = Menu.buildFromTemplate([
    { label: visible ? mt('tray.hide') : mt('tray.show'), click: togglePetVisibility },
    { label: mt('tray.openWorkspace'), click: () => createTaskWindow({}) },
    { label: mt('tray.journal'), click: () => createTaskWindow({ view: 'journal' }) },
    { label: mt('tray.characters'), click: () => createTaskWindow({ panel: 'characters' }) },
    { label: mt('tray.settings'), click: () => createTaskWindow({ panel: 'settings' }) },
    { label: mt('tray.focus'), submenu: focusMenu },
    { label: mt('tray.statusLine', { status: statusLabel, sessions: sessions.length > 1 ? mt('tray.sessionsSuffix', { n: sessions.length }) : '' }), enabled: false },
    { label: mt('tray.followSession'), submenu: sessionMenu },
    ...blocks,
    { type: 'separator' },
    { label: mt('tray.returnBottomRight'), click: resetPetPosition },
    { label: mt('tray.resetSize'), click: resetPetScale },
    { type: 'separator' },
    { label: mt('tray.about'), click: () => createTaskWindow({ panel: 'settings' }) },
    { label: updateState.status === 'update-available' ? mt('tray.updateAvailable', { version: updateState.latestVersion }) : mt('tray.checkUpdates'), click: onTrayCheckUpdates },
    { label: mt('tray.github'), click: () => { try { shell.openExternal(REPO_URL); } catch (e) { /* ignore */ } } },
    { label: mt('tray.reportIssue'), click: () => { try { shell.openExternal(REPO_URL + '/issues'); } catch (e) { /* ignore */ } } },
    { type: 'separator' },
    { label: mt('tray.quit'), click: () => { isQuitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu);
}

function cleanMenuText(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function togglePetVisibility() {
  if (!petWin) {
    createPetWindow();
    return;
  }
  if (petWin.isVisible()) petWin.hide();
  else {
    petWin.showInactive();
    setPetIgnoreMouse(true);
  }
  rebuildTrayMenu();
}

/* --------------------------------- IPC --------------------------------- */

function registerIpc() {
  // 工作状态：桌宠与任务台都从主进程订阅真实状态
  ipcMain.handle('work:get-state', () => mergedState());
  ipcMain.handle('system:get-state', () => {
    const m = ensureSystemMonitor();
    return m.getState();
  });
  ipcMain.handle('task:get-state', () => mergedState());

  // 统一设置
  ipcMain.handle('settings:get', () => (settingsStore ? settingsStore.get() : null));
  ipcMain.handle('settings:update', (_e, patch) => {
    if (!settingsStore) return { ok: false, error: 'NO_STORE' };
    const next = settingsStore.update(patch || {});
    return { ok: true, settings: next };
  });
  ipcMain.handle('settings:reset', (_e, section) => {
    if (!settingsStore) return { ok: false, error: 'NO_STORE' };
    const next = settingsStore.reset(section || null);
    return { ok: true, settings: next };
  });
  ipcMain.handle('settings:bridge-info', () => ({
    ok: true,
    port: BRIDGE_PORT,
    listening: bridgeListening,
    token: bridgeToken,
    hook: approvalHookStatus(),
    dataDir: app.getPath('userData')
  }));
  ipcMain.handle('settings:regenerate-token', () => ({ ok: true, token: regenerateBridgeToken() }));

  // 诊断 / 首次引导 / 更新检查 / 外部链接
  ipcMain.handle('app:diagnose', async () => {
    try {
      return await diagnostics.runDiagnostics({
        appRoot: app.getAppPath(),
        userData: app.getPath('userData'),
        claudeDir: claudeDir(),
        port: BRIDGE_PORT,
        version: APP_VERSION
      });
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e), checks: [], agents: [] };
    }
  });
  ipcMain.handle('app:check-updates', () => runUpdateCheck());
  ipcMain.handle('app:get-update-state', () => updateState);
  ipcMain.handle('app:open-external', (_e, url) => {
    if (!isAllowedExternalUrl(url)) return { ok: false, error: 'BLOCKED_URL' };
    try { shell.openExternal(String(url)); return { ok: true }; } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  ipcMain.handle('onboarding:complete', () => {
    if (settingsStore) settingsStore.update({ onboarding: { completed: true, version: 1 } });
    rebuildTrayMenu();
    return { ok: true };
  });
  ipcMain.handle('auto:get-status', () => getAutoStatus());
  ipcMain.handle('auto:sync-watcher', () => { syncAgentWatcher(settings); return { ok: true, status: getAutoStatus() }; });
  ipcMain.handle('auto:test-show', () => {
    lastAutoShowAt = 0;
    const shown = showPetForAgent('test', '手动测试');
    return { ok: true, shown: shown, status: getAutoStatus() };
  });

  // 审批闭环
  ipcMain.handle('approval:get-state', () => (approvalService ? approvalService.getState() : { pending: [], history: [] }));
  ipcMain.handle('approval:decide', (_e, payload) => {
    if (!approvalService || !payload) return { ok: false, error: 'NO_SERVICE' };
    const res = approvalService.decide(payload.id, payload.decision, { confirmed: !!payload.confirmed, reason: payload.reason });
    if (res && res.ok) broadcastState();
    return res;
  });
  ipcMain.handle('approval:hook-status', () => approvalHookStatus());
  ipcMain.handle('approval:hook-install', () => {
    const launcher = writeHookLauncherInfo();
    const res = hookInstaller.install({
      claudeDir: claudeDir(),
      scriptPath: paths.hookBridgeScriptPath(app.getAppPath()),
      launcherPath: launcher && launcher.ok ? launcher.path : '',
      timeoutMs: ((settings && settings.approval && settings.approval.timeoutSec) || 25) * 1000
    });
    if (res && res.ok && settingsStore) settingsStore.update({ approval: { hookEnabled: true } });
    syncClaudeHeuristic();
    return Object.assign({}, res, { status: approvalHookStatus() });
  });
  ipcMain.handle('approval:hook-uninstall', () => {
    const res = hookInstaller.uninstall({ claudeDir: claudeDir() });
    if (res && res.ok && settingsStore) settingsStore.update({ approval: { hookEnabled: false } });
    syncClaudeHeuristic();
    return Object.assign({}, res, { status: approvalHookStatus() });
  });

  // 专注计时
  ipcMain.handle('focus:get-state', () => (focusTimer ? focusTimer.getState() : lastFocusState));
  ipcMain.handle('focus:command', (_e, payload) => {
    if (!focusTimer) return { ok: false, error: 'NO_TIMER' };
    const action = String((payload && payload.action) || '');
    let st;
    if (action === 'start') st = focusTimer.start(payload.mode);
    else if (action === 'pause') st = focusTimer.pause();
    else if (action === 'resume') st = focusTimer.resume();
    else if (action === 'toggle') st = focusTimer.toggle();
    else if (action === 'skip') st = focusTimer.skip();
    else if (action === 'reset') st = focusTimer.reset();
    else if (action === 'set-mode') st = focusTimer.setMode(payload.mode, !!payload.start);
    else st = focusTimer.getState();
    return { ok: true, state: st };
  });

  // 健康告警
  ipcMain.handle('alerts:get-state', () => (alertCenter ? alertCenter.getState() : lastAlertState));
  ipcMain.handle('alerts:snooze', (_e, payload) => {
    if (!alertCenter) return { ok: false };
    const rule = payload && payload.rule && payload.rule !== 'all' ? payload.rule : null;
    return { ok: true, state: alertCenter.snooze(rule, payload && payload.minutes) };
  });
  ipcMain.handle('alerts:dismiss', (_e, rule) => {
    if (!alertCenter) return { ok: false };
    return { ok: true, state: alertCenter.dismiss(rule || null) };
  });
  ipcMain.handle('alerts:test', (_e, rule) => {
    if (!alertCenter) return { ok: false };
    const r = ALERT_RULES[rule] ? rule : 'cpu';
    const alert = alertCenter.test(r);
    const t = setTimeout(() => { try { alertCenter.dismiss(r); } catch (e) { /* ignore */ } }, 6000);
    if (t.unref) t.unref();
    return { ok: true, alert: alert, state: alertCenter.getState() };
  });

  // AI 对话与总结
  ipcMain.handle('ai:get-state', async () => {
    if (!aiService) return { config: null, usage: null, lastTurn: null };
    await refreshAiAuto(false);
    const config = aiService.getConfig();
    const usage = aiService.getUsage();
    let lastTurn = null;
    if (lastCompletedTurn) {
      lastTurn = { key: lastCompletedTurn.key, summary: aiService.getSummary(lastCompletedTurn.key) };
    }
    return { config: config, usage: usage, lastTurn: lastTurn, latestEvent: latestSummaryEvent };
  });
  ipcMain.handle('ai:refresh-auto', async () => {
    if (!aiService) return { ok: false, error: 'NO_AI' };
    await refreshAiAuto(true);
    return { ok: true, config: aiService.getConfig(), usage: aiService.getUsage() };
  });
  ipcMain.handle('ai:set-key', (_e, payload) => {
    if (!aiService) return { ok: false, error: 'NO_AI' };
    const p = payload || {};
    if (p.clear) aiService.clearApiKey();
    else if (p.apiKey) aiService.setApiKey(p.apiKey);
    broadcastAiConfig();
    return { ok: true, config: aiService.getConfig(), usage: aiService.getUsage() };
  });
  ipcMain.handle('ai:test-connection', async (_e, override) => {
    if (!aiService) return { ok: false, error: 'NO_AI' };
    if (!override) await refreshAiAuto(false);
    return await aiService.testConnection(override && typeof override === 'object' ? override : null);
  });
  ipcMain.handle('ai:chat', async (e, payload) => {
    if (!aiService) return { ok: false, code: 'NO_AI', message: 'AI 服务未初始化' };
    await refreshAiAuto(false);
    const cfg = aiService.getConfig();
    if (!cfg.enabled) return { ok: false, code: 'AI_DISABLED', message: 'AI 助手尚未开启，可在设置中心开启并配置模型' };
    if (!cfg.configured) return { ok: false, code: 'AI_NOT_CONFIGURED', message: '请先在设置中心完成 AI 模型与密钥配置' };
    const lim = aiService.checkLimit();
    if (!lim.ok) return { ok: false, code: lim.code, message: lim.message };
    const message = String((payload && payload.message) || '').trim().slice(0, 1000);
    if (!message) return { ok: false, code: 'EMPTY_MESSAGE', message: '消息为空' };
    const convKey = String((payload && payload.conversationKey) || (claudeState && claudeState.sessionKey) || 'default');
    const requestId = 'chat-' + (++aiReqSeq);
    const controller = new AbortController();
    aiChats.set(requestId, { controller: controller, sender: e.sender });
    try { if (!e.sender.isDestroyed()) e.sender.send('ai:chat-start', { requestId: requestId, conversationKey: convKey, model: cfg.model }); } catch (err) { /* ignore */ }
    const history = aiService.getHistory(convKey);
    let res;
    try {
      res = await aiService.chat({
        conversationKey: convKey,
        userMessage: message,
        history: history,
        state: mergedState(),
        onDelta: (delta) => { try { if (!e.sender.isDestroyed()) e.sender.send('ai:chat-delta', { requestId: requestId, delta: delta }); } catch (err) { /* ignore */ } },
        signal: controller.signal
      });
    } catch (err) {
      res = { ok: false, code: 'AI_ERROR', message: 'AI 调用失败：' + (err && err.message ? err.message : '未知错误') };
    }
    aiChats.delete(requestId);
    if (res && res.ok) {
      aiService.appendHistory(convKey, 'user', message);
      aiService.appendHistory(convKey, 'assistant', res.reply);
    }
    broadcastAiConfig();
    return Object.assign({ requestId: requestId, conversationKey: convKey }, res || { ok: false, code: 'AI_ERROR', message: 'AI 调用失败' });
  });
  ipcMain.handle('ai:cancel', (_e, requestId) => {
    const c = aiChats.get(String(requestId || ''));
    if (!c) return { ok: false };
    try { c.controller.abort(); } catch (e) { /* ignore */ }
    return { ok: true };
  });
  ipcMain.handle('ai:summarize', async () => {
    if (!aiService) return { ok: false, code: 'NO_AI', message: 'AI 服务未初始化' };
    await refreshAiAuto(false);
    const active = mergedState();
    let turn = null;
    if (active && active.status === 'done' && active.startedAt && active.completedAt) {
      const key = turnKeyOf(active);
      let copy;
      try { copy = JSON.parse(JSON.stringify(active)); } catch (e) { copy = Object.assign({}, active); }
      turn = { key: key, state: copy };
    } else if (lastCompletedTurn) {
      turn = lastCompletedTurn;
    }
    if (!turn) return { ok: false, code: 'NO_TASK', message: '还没有已完成的任务可以总结' };
    return await runSummaryForTurn(turn, { auto: false });
  });
  ipcMain.handle('ai:get-summary', (_e, key) => (aiService ? aiService.getSummary(key) : null));
  ipcMain.handle('ai:clear-history', (_e, key) => {
    if (aiService) aiService.clearHistory(key || null);
    return { ok: true };
  });
  ipcMain.handle('ai:clear-summaries', () => {
    if (aiService) aiService.clearSummaries();
    latestSummaryEvent = null;
    broadcastSummary({ key: null, status: 'cleared' });
    return { ok: true };
  });

  // 工作手账（Work Journal）
  ipcMain.handle('journal:get-overview', (_e, q) => (journalService ? journalService.getOverview(q || {}) : { ok: false, error: 'NO_SERVICE' }));
  ipcMain.handle('journal:list-sessions', (_e, q) => (journalService ? journalService.listSessions(q || {}) : { ok: false, error: 'NO_SERVICE' }));
  ipcMain.handle('journal:get-session', (_e, q) => (journalService ? journalService.getSession(q || {}) : { ok: false, error: 'NO_SERVICE' }));
  ipcMain.handle('journal:refresh', async () => {
    if (!journalService) return { ok: false, error: 'NO_SERVICE' };
    await journalService.refresh();
    return { ok: true, freshness: journalService.getFreshness() };
  });
  ipcMain.handle('journal:summarize', async (_e, q) => (journalService ? journalService.summarize(q || {}) : { ok: false, code: 'NO_SERVICE', message: '工作手账尚未就绪' }));
  ipcMain.handle('journal:export', async (_e, payload) => {
    if (!journalService) return { ok: false, error: 'NO_SERVICE' };
    payload = payload || {};
    let built;
    try { built = journalService.buildExport(payload); } catch (e) { return { ok: false, error: 'EXPORT_FAILED', message: e && e.message ? e.message : String(e) }; }
    if (payload.dryRun) return { ok: true, text: built.text, filename: built.filename, format: built.format };
    try {
      const parent = taskWin && !taskWin.isDestroyed() ? taskWin : undefined;
      const res = await dialog.showSaveDialog(parent, {
        title: built.format === 'json' ? '导出工作手账 JSON' : '导出工作手账 Markdown',
        defaultPath: path.join(app.getPath('documents'), built.filename),
        filters: built.format === 'json' ? [{ name: 'JSON', extensions: ['json'] }] : [{ name: 'Markdown', extensions: ['md'] }]
      });
      if (!res || res.canceled || !res.filePath) return { ok: true, saved: false };
      fs.writeFileSync(res.filePath, built.text, 'utf8');
      return { ok: true, saved: true, path: res.filePath, filename: path.basename(res.filePath) };
    } catch (e) {
      return { ok: false, error: 'SAVE_FAILED', message: e && e.message ? e.message : String(e) };
    }
  });
  ipcMain.handle('journal:get-settings', () => (journalService ? journalService.getSettingsView() : { ok: false, error: 'NO_SERVICE' }));
  ipcMain.handle('journal:update-settings', (_e, patch) => {
    if (!settingsStore || !journalService) return { ok: false, error: 'NO_SERVICE' };
    const next = settingsStore.update({ journal: patch || {} });
    return { ok: true, settings: next.journal || {}, view: journalService.getSettingsView() };
  });
  ipcMain.handle('journal:clear', () => (journalService ? journalService.clearAll() : { ok: false, error: 'NO_SERVICE' }));
  ipcMain.handle('journal:ignore-session', (_e, payload) => {
    if (!settingsStore || !journalService) return { ok: false, error: 'NO_SERVICE' };
    payload = payload || {};
    const key = String(payload.key || '');
    if (!key) return { ok: false, error: 'KEY_REQUIRED' };
    const cur = (settingsStore.get().journal && settingsStore.get().journal.ignoredSessions) || [];
    const set = new Set(cur);
    if (payload.ignored === false) set.delete(key); else set.add(key);
    const next = settingsStore.update({ journal: { ignoredSessions: Array.from(set) } });
    return { ok: true, ignoredSessions: next.journal.ignoredSessions };
  });
  ipcMain.handle('journal:open-data-dir', async () => {
    if (!journalService) return { ok: false, error: 'NO_SERVICE' };
    try { fs.mkdirSync(journalService.store.dir, { recursive: true }); } catch (e) { /* ignore */ }
    const err = await shell.openPath(journalService.store.dir);
    return { ok: !err, error: err || '' };
  });

  // 多会话 / Agent / 聚焦
  ipcMain.handle('sessions:get', () => (agentHub ? agentHub.getSessions() : []));
  ipcMain.handle('sessions:pin', (_e, key) => {
    if (agentHub) agentHub.pinSession(key);
    broadcastState();
    broadcastSessions(true);
    return agentHub ? agentHub.getActiveState() : null;
  });
  ipcMain.handle('session:focus', async (_e, key) => {
    if (!agentHub) return { ok: false, error: 'NO_HUB' };
    const info = agentHub.focusInfo(key);
    if (!info) return { ok: false, error: 'SESSION_NOT_FOUND' };
    return focusAgentWindow(info);
  });
  ipcMain.handle('agents:get-info', () => (agentHub ? agentHub.getAdaptersInfo() : []));

  // 角色与皮肤
  ipcMain.handle('character:list', () => (characterManager ? characterManager.list() : []));
  ipcMain.handle('character:get-active', () => (characterManager ? characterManager.getActivePayload() : null));
  ipcMain.handle('character:apply', (_e, opts) => {
    if (!characterManager) return { ok: false, error: 'NO_MANAGER' };
    const res = characterManager.apply(opts && opts.characterId, opts && opts.skinId);
    if (res.ok) broadcastCharacter(res.payload, true);
    return res;
  });
  ipcMain.handle('character:create', (_e, opts) => {
    if (!characterManager) return { ok: false, error: 'NO_MANAGER' };
    const res = characterManager.createFromImage(opts || {});
    if (res.ok) broadcastCharacter(res.payload, true);
    return res;
  });
  ipcMain.handle('character:delete', (_e, characterId) => {
    if (!characterManager) return { ok: false, error: 'NO_MANAGER' };
    const res = characterManager.delete(characterId);
    if (res.ok) broadcastCharacter(res.payload, true);
    return res;
  });
  ipcMain.on('task:publish', (_e, state) => {
    // 兼容旧版桌宠页发布协议：视为一次手动汇报
    if (state && typeof state === 'object') applyManualPayload(state);
  });

  ipcMain.on('pet:command', (_e, cmd) => {
    if (!cmd || typeof cmd !== 'object') return;
    sendToPet(cmd);
  });
  ipcMain.on('task:command', (_e, cmd) => {
    if (!cmd || typeof cmd !== 'object') return;
    sendToTask(cmd);
  });

  ipcMain.on('task:open', (_e, opts) => {
    createTaskWindow(opts || {});
  });
  ipcMain.on('task:close', () => {
    if (taskWin && !taskWin.isDestroyed()) taskWin.close();
  });

  ipcMain.on('window:control', (e, action) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win !== taskWin) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === 'close') win.close();
  });
  ipcMain.handle('window:get-state', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    return { maximized: !!(win && !win.isDestroyed() && win.isMaximized()) };
  });

  ipcMain.handle('pet:set-always-on-top', (_e, flag) => {
    const next = !!flag;
    if (petWin && !petWin.isDestroyed()) petWin.setAlwaysOnTop(next, 'floating');
    return next;
  });

  ipcMain.handle('pet:get-scale', () => effectivePetScale);
  ipcMain.handle('pet:set-scale', (_e, scale) => {
    const n = Number(scale);
    if (!isFinite(n) || n <= 0) return effectivePetScale;
    return setPetScaleFromMain(n);
  });

  ipcMain.on('pet:set-ignore-mouse', (_e, ignore) => {
    setPetIgnoreMouse(!!ignore);
  });

  ipcMain.on('pet:drag', (_e, delta) => {
    if (!petWin || petWin.isDestroyed() || !delta) return;
    const dx = Number(delta.dx) || 0;
    const dy = Number(delta.dy) || 0;
    if (!dx && !dy) return;
    const b = petWin.getBounds();
    movePetWindow(b.x + dx, b.y + dy);
  });

  ipcMain.on('pet:drag-end', () => {
    if (!petWin || petWin.isDestroyed()) return;
    // 以可见桌宠区域夹紧到最近屏幕工作区：拖到顶部 / 左下角 / 右下角等任何位置都能停住
    const finalB = normalizePetWindowPosition(true);
    if (!finalB) return;
    persisted.petBounds = { x: finalB.x, y: finalB.y };
    savePersistedState();
  });

  ipcMain.handle('pet:scale-end', () => {
    if (!petWin || petWin.isDestroyed()) return null;
    const finalB = normalizePetWindowPosition(true);
    return finalB;
  });

  ipcMain.handle('pet:reset-position', () => resetPetPosition());

  ipcMain.handle('app:get-meta', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    bridgePort: bridgeListening ? BRIDGE_PORT : null,
    petScale: effectivePetScale,
    maxPetScale: petMetrics.maxScale,
    sessionId: claudeState ? claudeState.sessionId : null
  }));

  ipcMain.handle('app:get-memory', () => {
    try {
      const metrics = app.getAppMetrics();
      let workingKb = 0;
      let privateKb = 0;
      const rows = metrics.map((m) => {
        const ws = Number(m.memory && m.memory.workingSetSize) || 0;
        const pr = Number(m.memory && m.memory.privateBytes) || 0;
        workingKb += ws;
        privateKb += pr;
        return {
          type: m.type,
          name: m.name || '',
          mb: Math.round(ws / 1024),
          privateMb: Math.round(pr / 1024)
        };
      });
      return {
        totalMb: Math.round(workingKb / 1024),
        totalPrivateMb: Math.round(privateKb / 1024),
        metrics: rows
      };
    } catch (e) {
      return { totalMb: 0, totalPrivateMb: 0, metrics: [] };
    }
  });

  ipcMain.on('app:quit', () => {
    isQuitting = true;
    app.quit();
  });
}

/* ----------------------------- 真实工作状态合并与广播 ----------------------------- */

function startAgentHub() {
  agentHub = new AgentHub({
    userDataPath: app.getPath('userData'),
    pricingPath: path.join(app.getPath('userData'), 'model-pricing.json'),
    getSettings: () => (settingsStore ? settingsStore.get() : null),
    approvalHeuristicMs: settings && settings.approval ? Math.max(5000, (Number(settings.approval.heuristicSec) || 25) * 1000) : undefined
  });
  claudeWatcher = agentHub.claudeWatcher;
  if (settings && settings.approval) claudeWatcher.approvalHeuristicMs = Math.max(5000, (Number(settings.approval.heuristicSec) || 25) * 1000);
  syncClaudeHeuristic();
  watcher = claudeWatcher;
  agentHub.on('update', (info) => {
    const prevStatus = claudeState ? claudeState.status : null;
    claudeState = info.active;
    latestSessions = info.sessions || [];
    handleAgentSessionAutoShow(latestSessions);
    handleApprovalNotifications(latestSessions);
    if (focusTimer) focusTimer.setWorkState(claudeState);
    if (claudeState && claudeState.status === 'done' && claudeState.startedAt && claudeState.completedAt) {
      const key = turnKeyOf(claudeState);
      if (prevStatus !== 'done' && prevStatus !== null) {
        triggerSummaryForDone(claudeState, true);
      } else if (!lastCompletedTurn || lastCompletedTurn.key !== key) {
        let copy;
        try { copy = JSON.parse(JSON.stringify(claudeState)); } catch (e) { copy = Object.assign({}, claudeState); }
        lastCompletedTurn = { key: key, state: copy };
        const existing = aiService ? aiService.getSummary(key) : null;
        broadcastSummary({ key: key, status: existing ? 'done' : 'idle', summary: existing });
      }
    }
    if (prevStatus !== claudeState.status) rebuildTrayMenu();
    broadcastState();
    broadcastSessions(false);
  });
  agentHub.start();
  rebuildTrayMenu();
}

function broadcastSessions(force) {
  const sessions = (agentHub && agentHub.getSessions()) || [];
  const key = JSON.stringify(sessions.map((s) => ({
    k: s.sessionKey, a: s.agentId, st: s.status, t: s.shortTitle || s.title, c: s.category,
    p: s.phaseLabel, d: s.phaseDetail, pr: s.progress, pk: s.progressKnown, sc: s.stepsCompleted,
    u: s.updatedAt, ap: s.approval && s.approval.id, err: s.errorCount || 0,
    sub: (s.subagents || []).length, n: s.sessionCount
  })));
  if (!force && key === lastSessionsKey) {
    // 即使列表签名未变，也把 active 相关的实时字段推给任务台（保证进度圆环/耗时刷新）
    if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) {
      taskWin.webContents.send('sessions:update', sessions);
    }
    return;
  }
  lastSessionsKey = key;
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) {
    petWin.webContents.send('sessions:update', sessions);
  }
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) {
    taskWin.webContents.send('sessions:update', sessions);
  }
}

function agentSettingsOf(agentId) {
  const ag = (settings && settings.agents) || {};
  const id = String(agentId || 'bridge');
  return ag[id] || (id === 'custom' ? ag.bridge : null) || { enabled: true, notify: true };
}

function agentNotifyEnabled(agentId) {
  const c = agentSettingsOf(agentId);
  return c.enabled !== false && c.notify !== false;
}

function handleApprovalNotifications(sessions) {
  const now = Date.now();
  const activeIds = new Set();
  for (const s of sessions) {
    if (s.status !== 'awaiting_approval' && s.status !== 'awaiting_input') continue;
    if (s.approval && s.approval.confidence === 'low') continue; // 启发式弱提示不弹通知/气泡
    if (!agentNotifyEnabled(s.agentId || s.source || 'bridge')) continue;
    const ap = s.approval || { id: 'pending', title: s.phaseLabel || '等待确认', detail: s.phaseDetail || '' };
    const aid = (s.sessionKey || '') + '|' + ap.id;
    activeIds.add(aid);
    if (notifiedApprovals.has(aid)) continue;
    notifiedApprovals.set(aid, now);
    notifyApprovalSession(s, ap);
  }
  for (const [k, t] of notifiedApprovals) {
    if (!activeIds.has(k) && now - t > 10 * 60 * 1000) notifiedApprovals.delete(k);
  }
}

function notifyApprovalSession(session, ap) {
  const isInput = session.status === 'awaiting_input' || ap.kind === 'input' || ap.kind === 'await_input';
  const agentLabel = session.agentLabel || session.agentId || 'Agent';
  const title = session.shortTitle || session.title || '';
  const message = (isInput ? agentLabel + ' 在等你输入：' : agentLabel + ' 在等你确认：') + (ap.title || '') + (title ? ' · ' + title : '');
  if (petWin && (!petWin.isVisible())) petWin.showInactive();
  sendToPet({
    type: 'approval-alert',
    kind: isInput ? 'input' : 'approval',
    sessionKey: session.sessionKey,
    agentId: session.agentId,
    agentLabel: agentLabel,
    title: title,
    message: message,
    sound: !(settings && settings.general && settings.general.sound === false),
    approval: ap
  });
  try {
    if (process.platform === 'win32' && tray && !tray.isDestroyed() && typeof tray.displayBalloon === 'function') {
      tray.displayBalloon({
        iconType: 'info',
        title: agentLabel + (isInput ? ' 在等你输入' : ' 在等你确认'),
        content: (ap.title || '') + (title ? (' · ' + title) : '')
      });
    } else {
      const { Notification } = require('electron');
      if (Notification && Notification.isSupported && Notification.isSupported()) {
        const n = new Notification({ title: agentLabel + (isInput ? ' 在等你输入' : ' 在等你确认'), body: (ap.title || '') + (title ? (' · ' + title) : ''), silent: false });
        n.on('click', () => focusSessionByKey(session.sessionKey));
        n.show();
      }
    }
  } catch (e) { /* 通知失败不影响主流程 */ }
  rebuildTrayMenu();
}

async function focusSessionByKey(key) {
  if (!agentHub) return { ok: false, error: 'NO_HUB' };
  const info = agentHub.focusInfo(key);
  if (!info) return { ok: false, error: 'SESSION_NOT_FOUND' };
  return focusAgentWindow(info);
}

function broadcastCharacter(payload, force) {
  if (!payload) return;
  const key = payload.id + ':' + payload.skinId + ':' + payload.spriteDataUrl.length;
  if (!force && key === lastCharacterKey) return;
  lastCharacterKey = key;
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) {
    petWin.webContents.send('character:update', payload);
  }
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) {
    taskWin.webContents.send('character:update', payload);
  }
}

function broadcastState() {
  const state = mergedState();
  latestState = state;
  const key = JSON.stringify(state);
  if (key === lastBroadcastKey) return;
  lastBroadcastKey = key;
  if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) {
    petWin.webContents.send('work:update', state);
  }
  if (taskWin && !taskWin.isDestroyed() && !taskWin.webContents.isDestroyed()) {
    taskWin.webContents.send('task:update', state);
  }
}

function sendWorkUpdate() {
  if (latestState) {
    if (petWin && !petWin.isDestroyed() && !petWin.webContents.isDestroyed()) {
      petWin.webContents.send('work:update', latestState);
    }
  }
}

function mergedState() {
  const now = Date.now();
  let base = null;
  if (manualTask && now - manualTask.updatedAt > 5 * 60 * 1000) manualTask = null;
  if (manualTask) {
    const claudeActive = claudeState && claudeState.status === 'working';
    const manualNewer = !claudeState || manualTask.updatedAt > (claudeState.lastActivityAt || 0) || !claudeActive;
    if (manualNewer) base = manualTask.state;
  }
  if (!base) base = claudeState || (watcher ? watcher.emptyState() : {
    source: 'claude', taskId: null, title: '', shortTitle: '', status: 'idle',
    progress: 0, progressKnown: false, phaseLabel: '等待任务', phaseDetail: '',
    phases: [], logs: [], outputs: [], stepsCompleted: 0, totalSteps: null,
    elapsedMs: 0, updatedAt: now, lastActivityAt: 0
  });
  return decorateState(base);
}

function applyManualPayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  const now = Date.now();
  if (payload.status === 'idle') {
    manualTask = null;
    lastBroadcastKey = '';
    broadcastState();
    return;
  }
  const title = String(payload.title || '未命名任务').slice(0, 90);
  const status = ['working', 'paused', 'done'].indexOf(payload.status) >= 0 ? payload.status : 'working';
  const progressKnown = typeof payload.progress === 'number' && isFinite(payload.progress);
  const progress = progressKnown ? Math.max(0, Math.min(100, Math.round(payload.progress))) : (status === 'done' ? 100 : 0);
  const phaseLabel = String(payload.phase || (status === 'done' ? '已完成' : status === 'paused' ? '已暂停' : '进行中')).slice(0, 48);
  const phaseDetail = String(payload.detail || '由外部任务来源同步的实时进度').slice(0, 100);
  const same = manualTask && manualTask.state.title === title;
  const logs = same ? manualTask.state.logs.slice() : [];
  const lastLog = logs[logs.length - 1];
  const nextText = '外部任务：' + title + (phaseLabel ? ' · ' + phaseLabel : '');
  if (!lastLog || lastLog.text !== nextText) {
    logs.push({ t: now, text: nextText, kind: status === 'done' ? 'done' : 'sync' });
    while (logs.length > 26) logs.shift();
  }
  const startedAt = same ? manualTask.state.startedAt : now;
  const phases = Array.isArray(payload.phases) && payload.phases.length
    ? payload.phases.map((p, i) => ({
        label: String(p.label || ('步骤 ' + (i + 1))).slice(0, 40),
        detail: String(p.detail || '').slice(0, 60),
        end: Number(p.end) || Math.round(((i + 1) / payload.phases.length) * 100),
        icon: ['inbox', 'layers', 'sparkles', 'pen', 'check'][i % 5],
        state: p.state || (progressKnown && progress >= (Number(p.end) || 100) ? 'done' : i === 0 ? 'active' : 'pending')
      }))
    : [{
        label: phaseLabel,
        detail: phaseDetail,
        end: 100,
        icon: 'sparkles',
        state: status === 'done' ? 'done' : status === 'paused' ? 'paused' : 'active'
      }];
  const outputs = Array.isArray(payload.outputs)
    ? payload.outputs.map((o) => String(o).slice(0, 60)).slice(0, 6)
    : [];
  const state = {
    source: 'external',
    taskId: 'external',
    sessionId: null,
    sessionName: '',
    cwd: '',
    projectName: String(payload.category || '外部任务').slice(0, 24),
    model: '',
    title: title,
    shortTitle: title.length > 14 ? title.slice(0, 14) + '…' : title,
    category: String(payload.category || '外部任务').slice(0, 20),
    intro: '由外部任务来源实时推送',
    status: status,
    activity: status === 'working' ? 'tool' : status,
    phaseLabel: phaseLabel,
    phaseDetail: phaseDetail,
    actionText: phaseLabel + (phaseDetail ? ' · ' + phaseDetail : ''),
    progress: progress,
    progressKnown: progressKnown || status === 'done',
    phaseIndex: 0,
    phases: phases,
    stepsCompleted: Number(payload.steps) || 0,
    totalSteps: phases.length,
    todos: [],
    outputs: outputs,
    logs: logs.slice(-26),
    startedAt: startedAt,
    completedAt: status === 'done' ? now : 0,
    elapsedMs: Number(payload.elapsedMs) > 0 ? Number(payload.elapsedMs) : Math.max(0, now - startedAt),
    updatedAt: now,
    lastActivityAt: now,
    contextTokens: 0,
    outputTokens: 0,
    currentTool: null
  };
  manualTask = { state: state, updatedAt: now };
  lastBroadcastKey = '';
  broadcastState();
  if (status === 'done') {
    try { triggerSummaryForDone(state, true); } catch (e) { /* ignore */ }
  }
}

/* ----------------------------- 本地任务桥接服务 ----------------------------- */

function corsOriginAllowed(origin) {
  if (!origin) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  if (/^file:\/\//i.test(origin) || origin === 'null') return true;
  if (/^chrome-extension:\/\//i.test(origin)) return true;
  if (/^https:\/\/(www\.)?doubao\.com$/i.test(origin)) return true;
  return false;
}

function applyCors(req, res) {
  const restrict = !settings || !settings.security || settings.security.restrictCors !== false;
  const origin = req.headers.origin || '';
  if (!restrict) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (!origin) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (corsOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Momo-Token');
}

function tokenOk(req) {
  const got = String(req.headers['x-momo-token'] || '');
  if (!bridgeToken || !got) return false;
  return got === bridgeToken;
}

function startBridgeServer() {
  bridgeServer = http.createServer((req, res) => {
    applyCors(req, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = (req.url || '').split('?')[0];

    if (req.method === 'GET' && url === '/health') {
      const hookPending = approvalService ? approvalService.listPending() : [];
      const hubConfirmed = (agentHub ? agentHub.getSessions() : []).filter((s) =>
        (s.status === 'awaiting_approval' || s.status === 'awaiting_input') &&
        !(s.approval && s.approval.confidence === 'low'));
      const hubKeys = new Set(hubConfirmed.map((s) => s.sessionKey));
      let extraHook = 0;
      for (const r of hookPending) if (!hubKeys.has(r.sessionKey)) extraHook++;
      writeJson(res, 200, {
        ok: true,
        app: APP_NAME,
        bridgePort: BRIDGE_PORT,
        claudeSessionId: claudeState ? claudeState.sessionId : null,
        activeAgent: claudeState ? claudeState.agentId : null,
        activeSessionKey: claudeState ? claudeState.sessionKey : null,
        activeStatus: claudeState ? claudeState.status : 'idle',
        sessions: latestSessions.length,
        memoryMb: totalMemoryMb(),
        pendingApprovals: hubConfirmed.length + extraHook,
        hookApprovals: hookPending.length
      });
      return;
    }

    if (req.method === 'GET' && url === '/focus') {
      writeJson(res, 200, { ok: true, state: focusTimer ? focusTimer.getState() : null });
      return;
    }

    if (req.method === 'GET' && url === '/alerts') {
      writeJson(res, 200, { ok: true, state: alertCenter ? alertCenter.getState() : lastAlertState });
      return;
    }

    if (req.method === 'GET' && url === '/approvals') {
      writeJson(res, 200, Object.assign({ ok: true }, approvalService ? approvalService.getState() : { pending: [], history: [] }));
      return;
    }

    if (req.method === 'POST' && url === '/approval/request') {
      if (!tokenOk(req)) { writeJson(res, 401, { ok: false, error: 'INVALID_TOKEN' }); return; }
      readBody(req, async (body) => {
        let payload;
        try { payload = JSON.parse(body || '{}'); } catch (e) { writeJson(res, 400, { ok: false, error: 'INVALID_JSON' }); return; }
        if (!payload || typeof payload !== 'object') { writeJson(res, 400, { ok: false, error: 'INVALID_PAYLOAD' }); return; }
        if (!approvalService) { writeJson(res, 503, { ok: false, error: 'APPROVAL_NOT_READY' }); return; }
        if (!payload.agentId) payload.agentId = 'claude';
        const request = approvalService.createRequest(payload);
        const result = await approvalService.waitForDecision(request.id);
        writeJson(res, 200, {
          ok: true,
          requestId: request.id,
          decision: result.decision,
          reason: result.reason || '',
          status: result.decision === 'ask' ? 'ask' : 'decided'
        });
      });
      return;
    }

    if (req.method === 'POST' && url === '/approval/decision') {
      if (!tokenOk(req)) { writeJson(res, 401, { ok: false, error: 'INVALID_TOKEN' }); return; }
      readBody(req, (body) => {
        let payload;
        try { payload = JSON.parse(body || '{}'); } catch (e) { writeJson(res, 400, { ok: false, error: 'INVALID_JSON' }); return; }
        if (!payload || !payload.id) { writeJson(res, 400, { ok: false, error: 'ID_REQUIRED' }); return; }
        if (!approvalService) { writeJson(res, 503, { ok: false, error: 'APPROVAL_NOT_READY' }); return; }
        const r = approvalService.decide(payload.id, payload.decision, { confirmed: !!payload.confirmed, reason: payload.reason });
        writeJson(res, r.ok ? 200 : 400, r);
      });
      return;
    }

    if (req.method === 'GET' && url === '/state') {
      const rawUrl = req.url || '';
      if (/[?&]all=1/.test(rawUrl)) {
        writeJson(res, 200, { active: mergedState(), sessions: (agentHub ? agentHub.getSessions() : []) });
      } else {
        writeJson(res, 200, mergedState());
      }
      return;
    }

    if (req.method === 'GET' && url === '/sessions') {
      writeJson(res, 200, { ok: true, activeSessionKey: agentHub && agentHub.currentActive ? agentHub.currentActive.sessionKey : null, sessions: (agentHub ? agentHub.getSessions() : []) });
      return;
    }

    if (req.method === 'GET' && url === '/adapters') {
      writeJson(res, 200, { ok: true, adapters: (agentHub ? agentHub.getAdaptersInfo() : []) });
      return;
    }

    if (req.method === 'POST' && url === '/event') {
      readBody(req, (body) => {
        let payload;
        try { payload = JSON.parse(body || '{}'); } catch (e) { writeJson(res, 400, { ok: false, error: 'INVALID_JSON' }); return; }
        if (!payload || typeof payload !== 'object') { writeJson(res, 400, { ok: false, error: 'INVALID_PAYLOAD' }); return; }
        if (!payload.agentId) payload.agentId = 'custom';
        if (!payload.type && !payload.status) { writeJson(res, 400, { ok: false, error: 'TYPE_REQUIRED' }); return; }
        if (!agentHub) { writeJson(res, 503, { ok: false, error: 'HUB_NOT_READY' }); return; }
        const result = agentHub.ingestEvent(payload);
        if ((payload.type === 'approval.requested' || payload.type === 'input.waiting' || payload.type === 'tool.started') && petWin && !petWin.isVisible()) petWin.showInactive();
        writeJson(res, 200, Object.assign({ ok: true }, result || {}));
      });
      return;
    }

    if (req.method === 'POST' && (url === '/task' || url === '/report')) {
      readBody(req, (body) => {
        let payload;
        try {
          payload = JSON.parse(body || '{}');
        } catch (e) {
          writeJson(res, 400, { ok: false, error: 'INVALID_JSON' });
          return;
        }
        if (!payload || typeof payload !== 'object') {
          writeJson(res, 400, { ok: false, error: 'INVALID_PAYLOAD' });
          return;
        }
        if (payload.status !== 'idle' && typeof payload.title !== 'string') {
          writeJson(res, 400, { ok: false, error: 'TITLE_REQUIRED' });
          return;
        }
        applyManualPayload(payload);
        if (petWin && !petWin.isVisible()) petWin.showInactive();
        writeJson(res, 200, { ok: true, delivered: true });
      });
      return;
    }

    if (req.method === 'GET' && url === '/system') {
      writeJson(res, 200, systemMonitor ? systemMonitor.getState() : null);
      return;
    }

    // 工作手账只读接口（127.0.0.1 本地桥）
    if (req.method === 'GET' && (url === '/journal/overview' || url === '/journal/sessions' || url === '/journal/session' || url === '/journal/digest')) {
      if (!journalService) { writeJson(res, 503, { ok: false, error: 'JOURNAL_NOT_READY' }); return; }
      const q = queryParamsOf(req.url);
      if (url === '/journal/overview') { writeJson(res, 200, journalService.getOverview(q)); return; }
      if (url === '/journal/sessions') { writeJson(res, 200, journalService.listSessions(q)); return; }
      if (url === '/journal/session') { writeJson(res, 200, journalService.getSession(q)); return; }
      if (url === '/journal/digest') { writeJson(res, 200, { ok: true, text: journalService.getOverview(Object.assign({}, q, { limit: 0 })).digest.template }); return; }
    }
    if (req.method === 'POST' && url === '/journal/refresh') {
      if (!tokenOk(req)) { writeJson(res, 401, { ok: false, error: 'INVALID_TOKEN' }); return; }
      if (!journalService) { writeJson(res, 503, { ok: false, error: 'JOURNAL_NOT_READY' }); return; }
      journalService.refresh().then(() => {
        writeJson(res, 200, { ok: true, freshness: journalService.getFreshness() });
      }).catch(() => writeJson(res, 500, { ok: false, error: 'REFRESH_FAILED' }));
      return;
    }

    if (req.method === 'POST' && url === '/select-session') {
      readBody(req, (body) => {
        let payload;
        try { payload = JSON.parse(body || '{}'); } catch (e) { payload = {}; }
        if (payload.sessionKey && agentHub) {
          agentHub.pinSession(payload.sessionKey);
        } else if (claudeWatcher) {
          claudeWatcher.setForcedSession(payload.sessionId || null);
        }
        writeJson(res, 200, { ok: true, sessionId: payload.sessionId || null, sessionKey: payload.sessionKey || null });
      });
      return;
    }

    writeJson(res, 404, { ok: false, error: 'NOT_FOUND' });
  });

  bridgeServer.on('error', (err) => {
    bridgeListening = false;
    console.warn('[MOMO] 本地任务桥接服务未启动：', err.message);
  });

  bridgeServer.listen(BRIDGE_PORT, '127.0.0.1', () => {
    bridgeListening = true;
    console.log('[MOMO] 本地任务桥接服务已启动：http://127.0.0.1:' + BRIDGE_PORT);
  });
}

function queryParamsOf(rawUrl) {
  const out = {};
  try {
    const u = new URL(rawUrl || '/', 'http://127.0.0.1');
    for (const [k, v] of u.searchParams.entries()) {
      if (k === 'limit') { const n = Number(v); if (isFinite(n)) out[k] = n; }
      else out[k] = v;
    }
  } catch (e) { /* ignore */ }
  return out;
}

function readBody(req, cb) {
  let body = '';
  let tooLarge = false;
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 128 * 1024) {
      tooLarge = true;
      req.destroy();
    }
  });
  req.on('end', () => {
    if (!tooLarge) cb(body);
  });
}

function closeBridge() {
  if (bridgeServer) {
    try { bridgeServer.close(); } catch (e) { /* ignore */ }
    bridgeServer = null;
  }
}

function writeJson(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

/* --------------------------------- 工具 --------------------------------- */

function hardenWebContents(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
}
