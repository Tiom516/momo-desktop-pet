# 架构说明

## 进程模型

```text
┌──────────────────────────── Electron 主进程 electron/main.js ────────────────────────────┐
│  固定尺寸透明置顶桌宠窗（440×680）  懒加载任务台窗（1180×800）  托盘                      │
│                                                                                          │
│  监听与聚合：claude-watcher → agent-hub（Codex / WorkBuddy / Bridge 适配器）               │
│  进程联动：agent-processes（进程/命令行探测） + agent-watch（后台监听进程）                │
│  功能服务：approval-service · hook-installer · ai/ai-service · focus-timer ·              │
│            system-monitor → alert-center · character-manager · settings-store · pricing   │
│  本地桥：HTTP 127.0.0.1:47321（/health /state /sessions /task /event /approvals …）       │
└──────────────────────────────────────────────────────────────────────────────────────────┘
          │ preload.js（contextBridge 白名单 window.petAPI）             ▲
          ▼                                                            │ spawn / ELECTRON_RUN_AS_NODE
┌──────────────────────────── 渲染进程 ────────────────────────────┐   │
│  src/pet   桌宠：表情动作、Motion Clock、粒子、气泡、菜单、聊天     │   │
│  src/task  实时工作台：步骤/日志/会话/健康/审批/AI 总结/专注/告警/设置 │   electron/hook-bridge.js
│  src/shared  bridge.js（IPC / BroadcastChannel 双通道）、task-engine │   electron/agent-watch.js
└───────────────────────────────────────────────────────────────────┘   electron/paths.js
```

- **数据来源**：Claude 会话通过只读文件系统（`~/.claude/sessions`、`projects/*.jsonl`）按字节偏移增量解析；Codex 解析 `~/.codex/sessions`；Antigravity 解析 `~/.gemini/antigravity(-ide)/brain/<id>/.system_generated/logs/transcript_full.jsonl` 与 `conversation_summaries.db`（`electron/agent/adapters/antigravity-adapter.js`）；WorkBuddy 探测工作区；外部脚本/Agent 通过 HTTP 桥或 CLI 上报。主进程合并后广播给两个窗口。
- **状态集中**：所有服务运行在主进程；渲染层只订阅推送并发送指令；AI 请求与 API Key 只在主进程处理。
- **低开销**：透明窗点击穿透 + 固定窗口 CSS 缩放；常驻微动由 Motion Clock 低频驱动；任务台懒加载；系统健康仅任务台打开时采样。

## 开源分发层（v3.0 新增）

| 文件 | 职责 |
|---|---|
| `bin/momo-pet.js` | CLI：`start / setup / doctor / hooks / ensure / report / agent-report / uninstall` |
| `electron/paths.js` | 跨平台 userData 解析；asar unpack 路径映射；生成并自愈稳定 Hook 启动器；区分源码/打包模式的启动参数 |
| `electron/hook-installer.js` | 安装/检查/卸载 Claude Hook；支持新启动器命令与旧 `hook-bridge.js` 命令识别与清理 |
| `electron/startup-watcher.js` | 登录自启：Windows VBS、macOS LaunchAgent plist、Linux XDG autostart 的生成/安装/移除 |
| `AGENTS.md` / `CLAUDE.md` | 给任意 AI Agent 的安装与配置操作手册（确定性命令，禁止手改用户配置） |

### userData 目录（跨平台一致）

| 平台 | 路径 |
|---|---|
| Windows | `%APPDATA%\momo-desktop-pet` |
| macOS | `~/Library/Application Support/momo-desktop-pet` |
| Linux | `~/.config/momo-desktop-pet` |

内容：`settings.json`、`bridge-token.txt`、`momo-desktop-state.json`、`active-character.json`、`approvals-log.json`、`focus-state.json`、`alerts-history.json`、`chat-history.json`、`summaries.json`、`ai-secret.json`、`model-pricing.json`、`setup-manifest.json`、`bin/momo-hook(.cmd)`、`characters/`（自定义角色）。

旧版 Windows 默认路径同样是 `%APPDATA%\momo-desktop-pet`，升级不丢数据。主进程显式 `app.setPath('userData', paths.userDataDir())`，保证源码运行、npm 全局安装与打包安装包三种形态使用同一目录。

### 稳定 Hook 启动器

`momo-pet setup` / `hooks install` / 主进程启动时都会调用 `paths.writeHookLauncher()`：

- Windows 生成 `<userData>/bin/momo-hook.cmd`；macOS/Linux 生成 `<userData>/bin/momo-hook`（`chmod 755`）
- 内容设置 `ELECTRON_RUN_AS_NODE=1`、`MOMO_USER_DATA=<userData>`，然后以 Electron 自带的 Node 运行时执行 `electron/hook-bridge.js`
- 内容变化时才重写（原子替换）；Electron 路径变化后下次启动桌宠自动自愈
- Claude `settings.json` 只引用该启动器路径，所以升级、移动仓库、npm 全局路径变化都不需要改动用户配置

### 打包（electron-builder）

`package.json` 的 `build` 段配置了 Windows（NSIS / portable）、macOS（dmg / zip）、Linux（AppImage）。`asarUnpack` 解包 `electron/**`（保证 `hook-bridge.js`、`agent-watch.js` 及其依赖可被 Node 运行时执行）、`characters/**` 与字体。`paths.js` 自动把 `app.asar/...` 映射到 `app.asar.unpacked/...`，并通过 `MOMO_PACKAGED` 让联动逻辑以 `exe --agent-triggered` 方式拉起桌宠。

## 关键模块

| 模块 | 说明 |
|---|---|
| `electron/claude-watcher.js` | Claude 会话发现与 transcript 增量解析状态机（阶段、工具、子代理、Token/费用、空闲轮次兜底） |
| `electron/agent/agent-hub.js` | 多 Agent 中枢：聚合各适配器会话、置顶/跟随、审批等待、输出兼容旧版 active state |
| `electron/agent/adapters/*` | Codex JSONL、WorkBuddy 工作区、Antigravity transcript/摘要库、通用 Bridge 事件、豆包探测 |
| `electron/approval-service.js` | 审批生命周期、风险分级、决策分发 |
| `electron/hook-bridge.js` | Hook CLI：审批长轮询；`--ensure-pet` 启动联动；任何异常退出码 0 不阻塞 Agent |
| `electron/ai/*` | `ai-service`（Key、历史、用量、总结缓存）、`providers`（OpenAI 兼容 / Anthropic）、`prompt-builder`、`cc-switch` |
| `electron/focus-timer.js` | 番茄钟/休息/久坐/护眼计时，状态持久化，可跟随 Agent 自动开始/暂停 |
| `electron/system-monitor.js` | CPU/内存/磁盘/温度采样（仅任务台打开时），非 Windows 温度降级 |
| `electron/alert-center.js` | 健康告警：持续 + 迟滞 + 冷却 + 免打扰 |
| `electron/character/character-manager.js` | 内置（只读 `characters/`）与用户自定义角色/皮肤管理 |
| `electron/journal/*` | 工作手账（Work Journal）：`journal-parsers`（Claude / Codex 行解析）、`journal-metrics`（轮次 / 时长并集 / Token 去重 / 费用口径）、`journal-store`（`<userData>/journal/` 原子读写与保留期）、`journal-indexer`（游标增量扫描、分片让出）、`journal-export`（Markdown / JSON 与脱敏）、`journal-service`（查询 DTO、模板 / AI 复盘、设置）；核心不依赖 Electron |
| `electron/settings-store.js` | 单一 `settings.json`，字段级校验、原子写入 |
| `src/pet/pet.js` | 桌宠视觉与交互：缩放、点击穿透、表情动作、Motion Clock、粒子、菜单、聊天、审批/专注 UI、角色渲染 |
| `src/task/task.js` | 工作台：步骤/日志/输出/会话/健康/审批中心/AI 总结/专注/告警/设置中心/角色选择 |
| `src/shared/bridge.js` | Electron IPC 与浏览器 BroadcastChannel 双通道抽象 |

## 测试

| 脚本 | 覆盖 |
|---|---|
| `scripts/test-watcher.js` | Claude 监听状态机与费用 |
| `scripts/test-agent-hub.js` | 多 Agent 聚合与会话 |
| `scripts/test-characters.js` | 角色包校验与皮肤 |
| `scripts/test-cli.js` | 跨平台路径、启动器、Hook 安装、自启、CLI setup/doctor/uninstall |
| `scripts/test-features.js` | 设置、专注、告警、审批、AI、CC Switch、进程探测、启动联动 |
| `scripts/test-journal.js` | 工作手账：解析 / 轮次切分 / 时长与 Token 口径 / 费用 / 增量索引 / 查询 / 导出脱敏（合成夹具） |
| `scripts/test-journal-ui.js` | 工作手账 UI：浏览器演示模式 + Electron 真实主进程（视图切换、详情、设置、隐私重建、忽略会话、导出、HTTP 桥） |
| `scripts/test-electron-ui.js` / `test-features-ui.js` | Electron 真实交互 UI |
| `scripts/e2e-browser.js` | 浏览器演示模式端到端 |
| `electron/smoke.js` | Electron 冒烟（多 Agent、角色、健康、内存、窗口断言） |
