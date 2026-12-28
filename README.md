# MOMO 桌宠 · Desktop Pet for AI Agents

> ✨ 一只住在你桌面上的 3D Q 版 AI Agent 伙伴：实时汇报 Claude Code / Codex / WorkBuddy / Antigravity 的工作进度，把权限审批送到你面前，还能陪你专注、盯着电脑健康，并在任务完成时递上一份结构化总结。

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/Tiom516/momo-desktop-pet/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/momo-desktop-pet.svg)](https://www.npmjs.com/package/momo-desktop-pet)
[![Node](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#平台支持)
[![GitHub release](https://img.shields.io/github/v/release/Tiom516/momo-desktop-pet)](https://github.com/Tiom516/momo-desktop-pet/releases)
[![GitHub stars](https://img.shields.io/github/stars/Tiom516/momo-desktop-pet?style=social)](https://github.com/Tiom516/momo-desktop-pet/stargazers)

**简体中文** | [English README](https://github.com/Tiom516/momo-desktop-pet/blob/main/README.en.md) | [快速开始](#快速开始) | [支持的 Agent](#支持的-agent) | [文档](#文档)

![MOMO 桌宠演示](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/demo.gif)

![MOMO 桌宠主界面](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/pet-main.webp)

## 这是什么

**MOMO 桌宠** 是一个基于 Electron 的 **AI Agent 桌面伙伴 + 实时工作台**。它不只是一个会动的小人：当你用 Claude Code、Codex、WorkBuddy 等 Agent 写代码时，MOMO 会坐在桌面右下角陪着你，同时把 AI 的工作过程变得看得见、管得住、问得清——

- **👀 看得见进度**：头顶任务胶囊实时显示当前任务标题、所处阶段与完成百分比；阶段切换、工具执行、等待确认、出错、完成都有对应表情、动作与粒子反馈；
- **🛡️ 管得了审批**：Claude Code 的权限确认请求直接弹到桌宠上，点一下「允许」或「拒绝」即可，高风险命令还会二次确认；超时或出错自动回退原生窗口，不阻塞 Agent；
- **⏰ 叫得醒你**：Agent 一启动，桌宠自动出现；CPU / 内存 / 磁盘 / 温度异常时推送健康告警，久坐和用眼超时提醒你休息；
- **🐾 陪得住你**：摸摸头、投喂糖果、聊聊天、跳支舞、打盹、打气，左键戳一戳有 6 种心情反应，6 个原创角色 × 18 套皮肤随时切换；
- **🧠 问得清楚**：内置 AI 助手基于当前实时工作上下文聊天，任务完成后自动生成「标题 / 概述 / 改动 / 决策 / 风险 / 后续建议」总结卡片；
- **📊 工作台一览**：步骤与日志、交付物、多会话面板、系统健康、审批中心、专注计时、健康告警与 8 个标签页的设置中心；
- **📒 记得下来（工作手账）**：本地只读整理每一次向 Agent 提的问题、做完的事（改动文件 / 命令 / 待办）、有效工作时长与 Token / 费用估算，支持日 / 周 / 月 / 全部、搜索、会话时间线、Markdown / JSON 导出与可选 AI 复盘（[设计方案](docs/JOURNAL-DESIGN.md)）；
- **⚡ 装得简单**：一条 `npm` 命令加一句「按 AGENTS.md 帮我安装」，你的 AI Agent 就能替你完成依赖安装、Hook 配置、环境体检与启动。

它由三层组成：**桌宠展示层**（透明置顶小窗里的角色、动作与气泡）、**实时工作台**（步骤 / 日志 / 多会话 / 健康 / 审批 / 设置的中心面板）、**接入与自动化层**（只读监听各 Agent 会话文件、Hook 桥接、本地 HTTP 接口与 CLI）。所有运行期数据只保存在本机用户目录，仓库目录始终保持干净。

### 适合谁

- 每天用 **Claude Code / Codex CLI / WorkBuddy** 等 Agent 写代码，想知道「它现在做到哪一步、用了多少 Token」的开发者；
- 希望把 Agent 的**权限确认**从终端搬到桌面，点一下就放行或拒绝的人；
- 喜欢**桌面宠物、原创角色与皮肤**，想给工作台添一点陪伴感的人；
- 长时间用电脑，需要**番茄钟、久坐 / 护眼提醒与系统健康告警**的人。

### 设计原则

| 原则 | 落地方式 |
|---|---|
| **非侵入** | 默认只读会话文件、不改任何 Agent 配置；Hook 安装前自动备份，只增删 MOMO 自己的条目 |
| **本地优先** | 无账号、无遥测；API Key 用系统安全存储加密，只在本机主进程使用 |
| **可逆** | `momo-pet setup` 记录 `setup-manifest.json`，`momo-pet uninstall` 可精确移除并保留或清理用户数据 |
| **轻量** | Motion Clock 统一低频驱动、三档动效自动降档、任务台懒加载、系统健康按需采样 |
| **跨平台** | Windows 完整支持、macOS 支持、Linux 降级运行；统一 `paths.js` 管理路径与 Hook 启动器 |

## 桌宠体验

### 6 个原创角色 × 18 套皮肤

每个角色都有独立立绘、3 套可实时切换的皮肤、各自的台词与分层微动（rig）图层，切换无需重启：

| 角色 | 设定 | 皮肤 |
|---|---|---|
| **MOMO** | 戴藏蓝色棒球帽、穿奶油白卫衣的 3D Q 版男孩（默认角色） | 经典藏蓝 · 星夜霓虹 · 落日暖橙 |
| **桃桃** | 扎双丸子头、穿奶油针织开衫的 3D Q 版女孩 | 经典樱粉 · 薄荷夏日 · 星夜睡衣 |
| **阿澈** | 星星发夹 + 蓝白棒球外套的 3D Q 版男孩 | 晴空蓝 · 极光绿 · 冬夜红 |
| **云宝** | 奶白冰蓝、捧着发光龙珠的小白龙 | 晴云白 · 星夜紫 · 樱花粉 |
| **瑞瑞** | 珊瑚橙、火焰鬃毛的小麒麟 | 鎏金瑞火 · 青玉麒麟 · 月白银霜 |
| **奶糖** | 奶油橘白、戴蝴蝶结铃铛的小猫 | 奶糖橘 · 布偶蓝 · 黑糖芝麻 |

也支持在「工作台 → 角色」里导入一张立绘创建**自定义角色**：角色包是声明式 JSON（`sprite / facePatches / hitArea / dragAnchor / theme / lines / skins / rig / motions`），不含可执行脚本；没有面部贴片的自定义角色会自动隐藏五官层，但仍可使用全部动作、粒子与音效。

| 角色皮肤画廊 | 星夜皮肤 |
|---|---|
| ![角色与皮肤](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/task-characters.webp) | ![星夜皮肤](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/skin-night.webp) |

### 互动玩法

- **左键点击**：6 种小表情心情轮换，头顶冒出俏皮气泡。
- **右键菜单**：摸摸头、投喂糖果、聊聊天、跳支舞、打盹、打气 —— 每个动作都有专属关键帧、表情切换、台词气泡与粒子特效。
- **拖动与缩放**：按住桌宠可自由拖动并记住位置；右下角手柄可把桌宠从 20% 缩放到 150%（也支持方向键微调），缩放只改渲染层，不抖窗口。
- **聊天面板**：点击「聊聊天」打开对话面板；未配置 AI 时用本地规则回复，配置后可流式调用真实模型，回答会带上当前任务进度上下文。
- **打盹与唤醒**：右键选择「打盹」会抱着睡意进入睡眠状态并持续冒出 Zzz 粒子，再点一下或再次选择唤醒即可醒来；任务正在进行时它会撒娇说「等它完成我再眯一会儿」。
- **透明点击穿透**：桌宠透明区域不会挡住桌面操作，只有真正悬停在角色或控件上才会接收鼠标。
- **托盘常驻**：关闭/隐藏到系统托盘，右键托盘可显示、放回桌面右下角或退出；支持置顶与开机自启（可选，默认关闭）。

![桌宠互动菜单](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/pet-menu.webp)

### 实时工作状态

桌宠会按工作状态自动切换情绪与动作，状态包括：**空闲、工作中、等待审批、暂停、完成、出错、睡眠**。

- **头顶任务胶囊**：实时显示任务标题、当前阶段、进度百分比与状态点；点击胶囊即可打开实时工作台。
- **进度反馈**：进度变化带扫光与百分比弹跳，25% / 50% / 75% 触发里程碑轻反馈（点头 + 星星），不确定进度会来回扫描。
- **阶段切换**：新任务、阶段变化、暂停/继续、等待确认、出错都会触发限频的逐帧位移动作 + 表情切换，不会反复打断你。
- **完成庆祝**：任务完成时播放庆祝动作、彩带与星星粒子，并弹出完成气泡。
- **审批条**：等待确认时桌宠头顶出现审批条，展示工具/命令摘要与风险等级；点「允许 / 拒绝」直接完成决策，高风险操作需二次确认；还能一键跳到对应的 Agent 窗口。
- **专注胶囊**：番茄钟运行时桌宠旁显示倒计时小胶囊，点击即可开始 / 暂停专注。

### 动效系统与低开销设计

为了在透明窗口上既好看又不卡电脑，MOMO 用了一套自研的轻量动效管线：

- **Motion Clock 统一帧时钟**：Electron 下常驻微动由单一低频计时器统一驱动，同一 tick 批量写入 `transform / opacity`，不再开多个无限 CSS 动画。
- **三档动效**：`eco`（省电，仅保留必要反馈）/ `standard`（默认）/ `lively`（更活泼），可在设置中随时切换；渲染进程持续高占用时还会自动降档，平稳后自动恢复。
- **分层微动 rig**：支持光晕漂浮、云朵漂移、星光闪烁、光环脉冲、尾巴摆动、翅膀扇动、耳朵抖动、鬃毛流动、头发摆动、铃铛摇晃、心跳等程序化图层（也可用包内透明 PNG 图层）。
- **动作别名与粒子**：`dance / cheer / jump / pat` 等动作可映射到 `float / roar / trot / roll / stretch / twirl / heart / skate / purr / highfive` 等 10 种新动作，并联动云朵、气泡、火苗、肉垫、花瓣、纸飞机等 8 种新粒子形状。
- **一次性动作队列**：优先级为「用户互动 > 完成/错误/审批提醒 > 新任务 > 阶段变化 > 进度里程碑」，带时限与限频，不排队堆积。
- **省内存**：固定尺寸透明窗口 + CSS 缩放、单渲染进程、任务台懒加载、系统健康仅在任务台打开时采样、窗口隐藏时暂停动画。

## 实时工作台

点击桌宠胶囊或托盘菜单打开「实时工作台」，这是一个 1180×800 的独立窗口，集中展示：

| 模块 | 能力 |
|---|---|
| **当前任务 Hero** | 大号进度环、任务标题、来源 Agent、当前阶段、耗时/预计、暂停/继续/重排/清除手动汇报 |
| **步骤与日志** | 按阶段列出已完成 / 进行中 / 待处理步骤，工具调用日志实时滚动，子代理执行可见 |
| **输出与交付物** | 列出本次任务修改/生成的文件与交付物预览 |
| **多会话面板** | 聚合 Claude / Codex / WorkBuddy / Bridge 等所有活跃会话，支持置顶、跟随与「聚焦到对应窗口」 |
| **系统健康** | CPU 整体与各逻辑核心占用、内存、系统盘占用、温度（Windows）、健康评分与问题列表 |
| **审批中心** | 待处理 / 历史审批记录、风险标签与决策结果 |
| **AI 总结卡片** | 任务完成后自动生成结构化总结：标题、概述、改动、决策、风险、后续建议，可复制 |
| **工作手账（Work Journal）** | 历史统计：提问清单、工作成果、有效工作时长、Token 四类拆分与估算费用；按会话下钻轮次时间线；搜索、导出与可选 AI 复盘 |
| **专注卡片** | 番茄钟控制与今日/近 7 天专注统计 |
| **健康告警面板** | 当前告警、历史记录、稍后提醒（Snooze）、忽略与测试告警 |
| **设置中心** | 7 个标签页：通用（提示音与音量、动效强度、Agent 启动联动、自定义进程、登录自启）、Agent 接入、通知与审批（等待超时、启发式判定、高风险策略、Claude Hook）、AI 助手、健康告警、专注计时、高级与隐私（本地桥端口/Token/CORS） |
| **角色画廊** | 6 个内置角色 + 18 套皮肤实时切换，导入立绘新建自定义角色 |

| 实时工作台 | AI 助手设置 |
|---|---|
| ![实时工作台](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/task-workspace.webp) | ![AI 设置](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/settings-ai.webp) |

### AI 对话与任务总结

- 支持 **OpenAI 兼容接口 / Anthropic / 本地 Ollama** 等自定义 Base URL 与模型，可自动检测并连接本机 **CC Switch** 代理配置。
- 支持每日用量与限额、会话历史、总结缓存、流式输出与中途取消。
- API Key 使用 Electron `safeStorage`（系统钥匙串 / DPAPI）加密保存在本机，**只在主进程使用**，不进入渲染层、不写入日志。
- 任务完成后可自动总结为 JSON 卡片，也可以直接问它「刚才做到哪了」「下一步该做什么」。

### 专注计时

- 番茄钟（专注 / 短休 / 长休，默认 25 / 5 / 15 分钟，每 4 轮进入长休）以及久坐提醒、护眼休息提醒。
- 支持开始 / 暂停 / 继续 / 跳过 / 重置 / 切换模式；可选**跟随 Agent 工作状态自动开始或暂停**。
- 到点触发桌宠气泡 / 动作 / 提示音与托盘通知；记录每日专注分钟、番茄数、休息次数与近 7 天柱状图（持久化到 `focus-state.json`）。

### 健康告警

- 规则引擎按「**持续时间 + 迟滞恢复 + 冷却 + 免打扰时段**」判定 CPU、内存、磁盘、温度与久坐 / 用眼告警，避免抖动刷屏。
- 告警触发桌宠气泡 / 动作 / 托盘通知，可在工作台或设置中稍后提醒、忽略或关闭单条规则。
- 系统健康仅在任务台打开时采样（约 1 秒一次），关闭即停止；温度通过 PowerShell 查询 OHM / LHM / ACPI 热区，无传感器或非 Windows 平台优雅显示「不可用」。

## 支持的 Agent

### 接入矩阵

| Agent | 监听方式 | 是否需要配置 | 可获得的能力 |
|---|---|---|---|
| **Claude Code / CC-GUI** | 只读 `~/.claude/sessions/*.json` 与 `~/.claude/projects/**/*.jsonl`，按字节偏移增量解析 transcript | 零配置看进度；可选安装 Hook 获得审批转发 + 启动拉起 | 阶段、工具调用、待办（TaskCreate/TaskUpdate）、子代理、错误、Token/费用、`/compact` 过滤、空闲未结束轮次兜底、审批闭环 |
| **Codex CLI** | 只读 `~/.codex/sessions/**/*.jsonl`（`MOMO_CODEX_DIR` 可覆盖） | 零配置 | 进度、工具、Token/费用、启发式弱提示 |
| **WorkBuddy** | 探测 `~/WorkBuddy-cd/*/.workbuddy`（`MOMO_WORKBUDDY_ROOT` 可覆盖）+ HTTP 桥接 | 零配置或脚本上报 | 低置信度活动探测；推荐用 `momo-pet report` / `/event` 上报精确进度 |
| **Antigravity** | 只读 `~/.gemini/antigravity` 与 `~/.gemini/antigravity-ide` 的对话 transcript（`brain/<会话id>/.system_generated/logs/transcript_full.jsonl`）与摘要库 `conversation_summaries.db`（`MOMO_ANTIGRAVITY_DIR` 可覆盖） | 零配置；审批等额外事件可用 `momo-pet agent-report --agent antigravity ...` | 任务标题与工作区、当前工具与阶段、Token/费用、完成状态；旧版 `.pb` 会话不解析 |
| **豆包网页端** | 浏览器扩展 [`extensions/doubao-bridge`](https://github.com/Tiom516/momo-desktop-pet/tree/main/extensions/doubao-bridge)（Chrome/Edge MV3） | 手动加载扩展 | 把网页对话状态上报到本地桥 |
| **任意 CLI / 脚本 / Agent** | `momo-pet ensure` + `momo-pet report` / HTTP 桥接（`/task`、`/event`） | 一行命令即可 | 进度、阶段、日志、交付物、多会话事件 |

此外还内置通用进程探测：覆盖常见 Agent 应用 / CLI 进程名，能识别通过 `node / python / bun` 等运行时启动的 CLI Agent，并支持在设置中填写自定义进程名（支持 `*` 通配符）。

### 审批闭环（Claude Code）

1. `momo-pet hooks install` 向 `~/.claude/settings.json` 追加 `PermissionRequest` 与 `SessionStart` 两个 Hook（写入前自动备份，只增删带 MOMO 标记的条目，重复执行幂等）；
2. `PermissionRequest` 触发时，`electron/hook-bridge.js` 携带本机 Token 向 `127.0.0.1:47321/approval/request` 发起长轮询；
3. 桌宠弹出审批条，你点击「允许 / 拒绝」，决策实时返回给 Claude；高风险命令（如 `rm -rf`、管道执行远程脚本等）需要二次确认；
4. 超时（默认 25 秒）、连接失败或任何异常时 Hook 不输出结果并快速退出，自动回退到 Claude 原生确认窗口，**绝不阻塞或绕过权限确认**；
5. Hook 命令指向用户目录下的稳定启动器 `momo-hook.cmd` / `momo-hook`，自带 Node 运行时（Electron），无需系统安装 node，升级或移动目录后由主进程自愈，不改用户配置。

### 启动联动

- **Claude Code**：`SessionStart` Hook 自动调用 `--ensure-pet`，桌宠未运行时静默拉起；
- **任意 Agent**：在启动脚本里加一行 `momo-pet ensure`，已运行则直接返回，不阻塞；
- **后台监听**：可选开启登录后后台监听（Windows 启动文件夹 VBS / macOS LaunchAgent / Linux XDG autostart），每 2.5 秒轻量检查进程，发现 Agent 新打开且桌宠未运行就自动拉起；
- 以上行为均可在「设置 → 通用 → Agent 启动联动」中完全关闭。

## 快速开始

### 方式一：让你的 AI Agent 帮你装（推荐）

把仓库克隆到本地后，对你的 AI Agent（Claude Code、Codex、Cursor 等）说：

> 帮我安装并配置这个 MOMO 桌宠项目，按 AGENTS.md 来

Agent 会读取仓库根目录的 [AGENTS.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/AGENTS.md)，执行 `npm install` → `npm run doctor` → `npm run setup -- --yes` → 启动并验证，并在最后向你报告每一步结果与修改过的文件。所有改动都记录在用户目录的 `setup-manifest.json`，可一键卸载。

### 方式二：手动安装

需要 [Node.js](https://nodejs.org) >= 22.12（Electron 45 的安装脚本要求；已有 `node_modules` 时可运行于更早版本）。

```bash
git clone https://github.com/Tiom516/momo-desktop-pet.git
cd momo-desktop-pet
npm install          # 会下载 Electron（约 100MB）
npm run doctor       # 环境体检
npm run setup        # 交互式配置（Hook / 登录自启可选）
npm start            # 启动桌宠
```

中国大陆网络下载 Electron 缓慢时：

```bash
# bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
# PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
```

### 方式三：全局安装

```bash
npm install -g momo-desktop-pet
momo-pet setup
momo-pet start
```

### 方式四：安装包

在 [GitHub Releases](https://github.com/Tiom516/momo-desktop-pet/releases) 下载 Windows / macOS / Linux 安装包。首次启动后在桌宠菜单中打开工作台 → 设置，可一键安装 Claude Hook 与登录自启。

> 详细步骤、FAQ 与卸载说明见 [docs/INSTALL.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/INSTALL.md)。

## 常用命令

```text
momo-pet start [--detach]                  启动桌宠
momo-pet setup [--yes] [--dry-run] [--json] 检测并配置（Hook / 自启 / 启动器）
momo-pet doctor [--json]                   环境体检
momo-pet hooks status|install|uninstall    管理 Claude Hook
momo-pet ensure                            未运行则后台拉起（任意 Agent 可调用）
momo-pet report --title "..." --progress 45 --status working   外部进度汇报
momo-pet agent-report --agent <id> ...     通用 Agent 事件上报
momo-pet uninstall [--purge] [--yes]       移除 Hook / 自启 / 启动器
```

`setup --yes` 的默认行为：写入用户数据目录与桥接 Token（`bridge-token.txt`）、生成稳定 Hook 启动器；检测到 Claude Code 时安装 Hook；**不开启登录自启**（需显式 `--startup`）。写入 `~/.claude/settings.json` 前自动备份，且只增删带 MOMO 标记的条目，重复执行幂等。

## 平台支持

| 平台 | 状态 | 说明 |
|---|---|---|
| Windows 10/11 | 完整支持 | 审批 Hook、登录自启（VBS）、温度采集、窗口聚焦全部可用 |
| macOS | 支持 | 透明窗口、Hook、登录自启（LaunchAgent）、窗口聚焦可用；温度采集不可用（显示不可用） |
| Linux | 降级支持 | 可运行、Hook、autostart、CLI 上报可用；透明窗口取决于桌面合成器，温度采集不可用 |

## 隐私与安全

- 无遥测、无账号、不向任何 MOMO 服务器上传数据
- 只读本机 Agent 会话文件；仅在用户主动配置 AI 后才会向用户自己填写的模型服务发起请求
- API Key 使用 Electron `safeStorage` 加密保存在本机，不进入渲染层
- 本地 HTTP 桥仅监听 `127.0.0.1:47321`，审批等敏感接口需要 Token，并限制跨域来源
- Hook 修改前自动备份、可一键卸载；详见 [SECURITY.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/SECURITY.md) 与 [docs/PRIVACY.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/PRIVACY.md)

## 文档

- [安装与卸载](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/INSTALL.md)
- [Agent 接入与桥接协议](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/AGENTS.md)
- [架构说明](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/ARCHITECTURE.md)
- [常见问题 FAQ](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/FAQ.md)
- [更新日志 CHANGELOG](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/CHANGELOG.md)
- [路线图 Roadmap](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/ROADMAP.md)
- [隐私说明](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/PRIVACY.md)
- [安全策略](https://github.com/Tiom516/momo-desktop-pet/blob/main/SECURITY.md)
- [贡献指南](https://github.com/Tiom516/momo-desktop-pet/blob/main/CONTRIBUTING.md)
- [历史版本记录](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/RELEASE-NOTES.md)

## 开发与测试

```bash
npm run test:unit      # 监听器 / AgentHub / 角色 / CLI / 功能单测
npm run smoke          # Electron 冒烟测试（隔离临时用户目录）
npm run test:electron  # Electron 真实交互 UI 测试
npm test               # 全部单测 + Electron UI 测试
npm run preview        # 浏览器演示模式（无需 Electron）
npm run demo           # 演示模式：无需真实 Agent，自动播放完整进度 / 审批 / 完成流程
npm run test:packaged  # 打包产物结构检查 + Windows 冒烟
```

## 目录结构

```text
electron/          主进程：窗口、托盘、IPC、HTTP 桥、多 Agent 监听与各服务
  agent/           AgentHub 与 Claude/Codex/WorkBuddy/Bridge 适配器
  ai/              AI 服务、Provider、Prompt、CC Switch 检测
  character/       角色与皮肤管理
  paths.js         跨平台路径与 Hook 启动器
bin/momo-pet.js    CLI：start / setup / doctor / hooks / ensure / report / uninstall
src/pet/           桌宠窗口（渲染）
src/task/          实时工作台（渲染）
src/shared/        跨模式桥接、任务引擎、图标与基础样式
characters/        6 个原创角色（manifest + skins + sprites）
extensions/        豆包网页端桥接扩展
scripts/           测试脚本、CLI 上报脚本、素材构建脚本
docs/              安装、Agent 接入、隐私、架构文档
AGENTS.md          给 AI Agent 的安装/配置操作指南
```

## License

[MIT](https://github.com/Tiom516/momo-desktop-pet/blob/main/LICENSE)。角色立绘与皮肤为项目作者原创，随项目按 MIT 授权（见 [characters/LICENSE.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/characters/LICENSE.md)）；字体等第三方声明见 [docs/THIRD-PARTY.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/THIRD-PARTY.md)。

---

## English

**MOMO Desktop Pet** is a 3D chibi desktop companion and live workspace for AI coding agents, built with Electron.

It watches Claude Code, Codex CLI, WorkBuddy, Antigravity, Doubao (browser bridge) or any custom agent through a local HTTP/CLI bridge — reading session files only, without touching your agent configuration unless you opt in.

Highlights:

- **Live desktop pet**: transparent always-on-top window with a task pill showing title, phase, progress and status; reacts to phase changes, waiting-for-approval, errors and completion with expressions, animations, particles and bubbles.
- **6 original characters × 3 skins each**: MOMO, Taotao, Ache, Yunbao, Ruirui and Naitang, each with its own layered rig micro-motions; import a sprite to create custom characters. Left-click for moods, right-click for pat / feed / chat / dance / nap / cheer, drag to move, resize from 20% to 150%.
- **Approval loop**: Claude Code `PermissionRequest` hooks are forwarded to the pet for allow/deny with risk levels and high-risk confirmation; timeouts and errors fall back to the native prompt so your agent is never blocked.
- **Live workspace**: hero progress ring, steps and tool logs, deliverables, multi-session panel, system health (CPU / memory / disk / temperature), approval center, AI summary cards, focus timer, health alerts and a 7-tab settings center.
- **AI chat & summaries**: OpenAI-compatible / Anthropic / local Ollama providers, CC Switch auto-detection, streaming chat with live work context, structured end-of-task summaries; API keys are encrypted locally via Electron `safeStorage` and never enter the renderer.
- **Focus timer & health alerts**: pomodoro / breaks / sedentary / eye-care reminders with 7-day stats; rule engine with sustained thresholds, hysteresis, cooldown and quiet hours.
- **Low overhead**: unified low-frequency Motion Clock, three motion modes with automatic eco downgrade, lazy task window, system monitoring only while the workspace is open.
- **Easy setup, non-invasive and reversible**: `npm run setup -- --yes` configures tokens, a stable hook launcher under userData, optional Claude hooks (backed up, idempotent) and optional login autostart; `momo-pet uninstall` removes only MOMO entries. `AGENTS.md` lets any AI agent perform the installation for you.

```bash
git clone https://github.com/Tiom516/momo-desktop-pet.git
cd momo-desktop-pet
npm install
npm run doctor
npm run setup -- --yes --json   # or let your AI agent follow AGENTS.md
npm start
```

Requirements: Node.js >= 22.12 (required by Electron 45 install scripts). Windows is fully supported; macOS is supported (LaunchAgent autostart, hooks, focus); Linux works with degraded features. No telemetry; licensed under MIT.
