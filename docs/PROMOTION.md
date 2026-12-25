# MOMO 桌宠 · 开源宣传与发布方案

> 适用仓库：<https://github.com/Tiom516/momo-desktop-pet>
> 本文档整理同类开源项目调研、差异化定位、发布前检查清单、各平台可直接使用的宣传文案。发帖前请按各社区规则自行核对，禁止任何刷星、刷量、多账号互赞行为。

---

## 1. 同类项目调研（2026-12 检索）

| 项目 | Stars | 形态与侧重点 | 我们的差异点 |
|---|---:|---|---|
| [rullerzhou-afk/clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk) | ~6.9k | 像素桌宠，监控 10+ AI coding agent；12 种动画状态、Hook、审批卡片、多会话、三平台安装包 | 我们主打 **3D Q 版原创角色（6 角色 × 18 套皮肤）** + 亲密互动（摸摸头 / 投喂 / 聊天 / 跳舞 / 打盹）+ 完整工作台（AI 总结、专注计时、系统健康告警） |
| [NanmiCoder/cc-haha](https://github.com/NanmiCoder/cc-haha) | ~15.9k | AI Agent 桌面工作台：多 Agent、Worktree、Diff、技能市场 | 我们更偏 **陪伴 + 轻量状态外显**，无需改变你的编码工作流 |
| [OpenPetsHQ/openpets](https://github.com/OpenPetsHQ/openpets) | ~1.5k | 本地优先桌宠平台 + 插件 SDK | 我们开箱即用，内置多 Agent 监听、审批、工作台，无需装插件 |
| [ai-maker-lab/HachimoDock](https://github.com/ai-maker-lab/HachimoDock) | ~1.2k | 随 Claude Code 会话实时反应的桌宠 | 我们额外提供审批闭环、AI 总结、专注/健康、角色皮肤与自定义角色 |
| [ntd4996/agentpet](https://github.com/ntd4996/agentpet) | ~412 | macOS/Windows 桌宠，Token 喂养升级、进化、成就 | 我们是 **3D Q 版角色 + 工作台**，不是像素养成；且支持 WorkBuddy / 豆包 / 任意桥接 Agent |
| [jnMetaCode/codepet](https://github.com/jnMetaCode/codepet) | — | 中文「码宠」：8 个宠物、读 git 提交与 Claude 用量、XP 升级 | 我们直接解析完整 transcript（阶段/工具/子代理/Token/费用），并支持审批与桌面工作台 |
| [Carliber/claude-pet](https://github.com/Carliber/claude-pet) | — | 像素猫桌宠，AGPL-3.0，多皮肤、喂养、成长 | 我们是 MIT、3D 立绘、多角色；功能面向「工作流」而非纯养成 |
| [fredruss/agent-paperclip](https://github.com/fredruss/agent-paperclip) | — | Electron 回形针桌宠，hooks + status.json，npm 安装 | 我们零配置只读会话即可用；另有工作台、审批风险分级、AI 总结、专注计时与 6 个角色 |
| [qianyiai/kurocat](https://github.com/qianyiai/kurocat) | — | Rust + Tauri 3D 打字小黑猫，Hook 进度气泡，内置 MCP | 我们是 Electron、多角色多皮肤、完整工作台与健康告警 |

### 我们的核心卖点（对外统一口径）

1. **3D Q 版原创角色 × 18 套皮肤**：MOMO、桃桃、阿澈、云宝、瑞瑞、奶糖，独立立绘 + 分层微动 rig，支持导入立绘创建自定义角色
2. **真的好玩的陪伴**：左键 6 种心情、右键摸摸头 / 投喂糖果 / 聊聊天 / 跳支舞 / 打盹 / 打气，AI 对话带实时任务上下文
3. **一屏看清 AI 在干嘛**：头顶任务胶囊 + 实时工作台（步骤、日志、交付物、多会话、Token/费用）
4. **审批直接弹到桌面**：Claude Code `PermissionRequest` 转发，允许/拒绝一键完成，高风险二次确认，超时自动回退原生窗口，不阻塞 Agent
5. **不只是桌宠，还是工作台**：AI 结构化任务总结、番茄钟/久坐/护眼、CPU/内存/磁盘/温度健康告警、7 个标签页的设置中心
6. **零侵入、可逆、隐私优先**：只读会话文件；Hook 安装前备份、只删自己的条目；无遥测；API Key 用系统安全存储加密
7. **AI Agent 帮你装**：仓库自带 `AGENTS.md`，对 Agent 说「按 AGENTS.md 帮我安装」即可完成依赖、Hook、体检与启动
8. **多平台多 Agent**：Windows 完整支持、macOS 支持、Linux 降级运行；支持 Claude Code / CC-GUI、Codex CLI、WorkBuddy、Antigravity、豆包、任意 HTTP/CLI Agent

### 一句话定位

- 中文：**会实时看 AI 写代码的 3D Q 版桌面伙伴——进度一眼看清、审批一键搞掂、完成自动总结，还有 6 个原创角色陪你摸鱼。**
- English：**MOMO is a 3D chibi desktop pet & live workspace for AI coding agents — live progress, on-desktop approvals, AI summaries, focus timer, health alerts and 6 original characters with 18 skins.**

---

## 2. 发布前准备清单（P0，建议全部完成后正式推广）

当前仓库为新建公开发布，0 star、尚未发布 npm / Release。先补齐以下内容，转化率会高很多：

- [ ] **发布 npm 包**：`npm publish`（README 已写 `npm install -g momo-desktop-pet`；发布前确认包名可用、`files` 含 `scripts/ensure-electron.js`）
- [ ] **打 tag 发布 GitHub Release**：`git tag v3.0.0 && git push mirror v3.0.0`，自动构建 Windows / macOS / Linux 产物；确认 Windows 安装包可正常安装
- [ ] **设置仓库 Social Preview**：GitHub 仓库 → Settings → General → Social preview → 上传 `docs/images/social-preview.png`（1280×640，已生成）
- [ ] **录制 20–40 秒真实演示 GIF / 视频**（静态图转化率远低于动图）：
  - 0–5s：桌宠在桌面右下角，头顶任务胶囊显示进度
  - 5–12s：点胶囊打开工作台，步骤/日志滚动，打开系统健康卡片
  - 12–18s：右键摸摸头/投喂，表情 + 气泡 + 粒子
  - 18–25s：Claude 审批请求弹出，点「允许」，任务继续
  - 25–32s：工作台切换角色/皮肤（6 角色 18 皮肤）
  - 32–40s：AI 总结卡片 + 专注计时胶囊
  - 工具建议：Windows 用 ScreenToGif / PowerToys，或 OBS 录 MP4 再用 ffmpeg 转 GIF；把 GIF 放到 `docs/images/demo.gif` 并放在 README 首屏
- [ ] **完整英文 README**：新增 `README.en.md` 或在 README 顶部给出英文完整版入口（海外渠道转化关键）
- [ ] **开启 GitHub Discussions**（Settings → Features → Discussions）并置顶一个「反馈 / 路线图」Issue
- [ ] **Issue 模板**（bug / feature）和 2–3 个 `good first issue`
- [ ] 检查 README 所有图片、链接在匿名窗口可正常打开

---

## 3. 渠道计划与节奏

### 第一周（D0–D3）：集中冷启动

| 顺序 | 渠道 | 内容 | 时间建议 |
|---|---|---|---|
| 1 | V2EX「分享创造」 | 首发帖（文案见下） | 工作日 20:00–22:00 |
| 2 | 小红书 / 即刻 | 图文（角色立绘 + 工作台截图 + GIF） | 晚 19:00–22:00 |
| 3 | LINUX DO（开发调优/搞七捻三，按版规） | 开发者视角分享 | 次日上午 |
| 4 | 掘金 / 知乎 | 技术文章：实现原理 + 踩坑 | 2–3 天内 |
| 5 | X / Twitter | 英文 Thread + GIF | 美西 09:00–11:00 |
| 6 | Reddit r/ClaudeAI + r/SideProject | 英文帖（先看版规） | 美西上午 |
| 7 | Hacker News（Show HN） | 英文首发 | 周二–周四 08:00–10:00 PT |

### 第二周到一个月：持续曝光与沉淀

- **阮一峰《科技爱好者周刊》**：在 [ruanyf/weekly](https://github.com/ruanyf/weekly/issues) 按当期模板提交「【开源自荐】」
- **HelloGitHub**：官网自荐入口 / 邮件投稿（月刊收录对国内开发者曝光很大）
- **Product Hunt**：准备 GIF、Tagline、首评，周二 00:01 PT 上线
- **B 站 / 抖音**：30–60 秒录屏 + 口播（标题参考：「我用 Electron 做了个会看 AI 写代码的 3D 桌宠，已开源」）
- **技术社区文章**：掘金 / 少数派 Matrix / Dev.to / Hashnode
- **Awesome Lists PR**：`awesome-claude-code`、`awesome-electron`、`awesome-ai-agents`、`awesome-selfhosted`（先阅读各自 CONTRIBUTING 格式；一个清单一个 PR，说明差异化）
- **少数派 Matrix / 微信公众号**：体验向长文（为什么做、怎么用、角色设计过程）
- **持续 Build in Public**：每次版本更新在 X / 即刻 / 小红书发一条新皮肤或功能 GIF

### 发帖礼仪与红线

- 明确标注「我是作者 / 开源项目自荐」，遵守每个社区的 self-promotion 规则，不跨版重复刷帖
- **禁止**买星、刷量、建小号互赞——很容易触发 GitHub 账号风控（本项目旧账号就曾被 flag，导致公开页面 404）
- 发布后 24 小时内及时回复所有评论与 Issue；把高频问题补充到 README / FAQ
- 优先找 3–5 位真实开发者试用并给反馈，不要只发链接

---

## 4. 可直接使用的宣传文案

> 文案中的链接与图片路径请按实际发布渠道替换；发布前先确认 npm 包与 Release 就绪，避免 CTA 失效。

### 4.1 V2EX「分享创造」

**标题**：开源了一个 3D Q 版桌宠：实时显示 Claude Code / Codex / WorkBuddy 进度，审批直接弹到桌面

**正文**：

> 大家好，分享一个我最近开源的桌面项目 **MOMO 桌宠**（MIT）。
>
> 平时用 Claude Code / Codex 写代码，总是隔一会儿切窗口看它做到哪了，遇到权限确认还得切回终端点。于是做了这个 3D Q 版桌宠：它会常驻桌面右下角，头顶一个任务胶囊实时显示当前阶段和进度，点一下就能打开完整的实时工作台（步骤、日志、交付物、多会话、系统健康、AI 总结、番茄钟）。
>
> 几个我觉得有意思的点：
> - **6 个原创 3D 角色 × 18 套皮肤**（MOMO / 桃桃 / 阿澈 / 云宝 / 瑞瑞 / 奶糖），支持分层微动和导入立绘做自定义角色；左键 6 种心情，右键可以摸摸头、投喂糖果、聊聊天、跳支舞、打盹、打气
> - **审批闭环**：Claude Code 的权限确认直接弹到桌宠上，允许/拒绝一键完成，高风险二次确认，超时自动回退原生窗口不卡 Agent
> - **只读监听**：不改 Agent 配置也能看 Claude Code / Codex / WorkBuddy 进度；Hook 安装前自动备份、可一键卸载
> - **AI 总结 / 专注计时 / 健康告警**：任务完成自动生成结构化总结，CPU/内存/磁盘/温度异常会提醒
> - **让 AI Agent 帮你装**：仓库里有 `AGENTS.md`，直接对你的 Agent 说「按 AGENTS.md 帮我安装」就行
> - 无遥测、无账号，API Key 只用系统安全存储加密保存
>
> 支持 Windows（完整）/ macOS / Linux（降级），MIT 开源，立绘全部原创。
>
> 仓库（求个 Star 和反馈）：<https://github.com/Tiom516/momo-desktop-pet>
> 截图与动图见仓库 README。
>
> 想听听大家对角色设计和 Agent 接入的建议，也欢迎提 Issue。

### 4.2 LINUX DO / 少数派 Matrix / 即刻（短文）

> 开源了一个 3D Q 版桌宠 **MOMO**：能实时看到 Claude Code / Codex / WorkBuddy 在干嘛，权限审批直接弹到桌面上点允许/拒绝，任务完成还会用 AI 写总结；内置番茄钟和系统健康告警。6 个原创角色 × 18 套皮肤，MIT，Windows/macOS/Linux。仓库在下面，欢迎围观提意见 👇
> <https://github.com/Tiom516/momo-desktop-pet>

### 4.3 小红书

**标题**：程序员桌面搭子｜我给我的 AI 写了一个 3D 桌宠🐾

**正文**：

> 最近用 Claude Code 写代码，总忍不住切窗口看进度，于是干脆做了个桌面桌宠陪自己写代码✨
>
> 🐾 6 个原创 3D Q 版角色：MOMO、桃桃、阿澈、云宝、瑞瑞、奶糖，每人 3 套皮肤，共 18 套
> 📊 头顶小胶囊实时显示 AI 进度：正在干嘛、做到第几步一眼看到
> 🛡️ 权限确认直接弹到桌面上，点一下允许/拒绝，不用切回终端
> 🧠 任务完成自动生成总结卡片；还有番茄钟、久坐提醒、电脑温度告警
> 🐱 可以摸摸头、投喂糖果、聊聊天、看它跳舞打盹
> ⚡ 让 AI Agent 自己按 `AGENTS.md` 就能装好，程序员友好
>
> 无广告无内购，MIT 开源，Windows / macOS / Linux 都能跑～
> 🔗 GitHub 搜 **Tiom516/momo-desktop-pet**（链接放评论）
>
> #桌宠 #AI编程 #ClaudeCode #程序员日常 #开源项目 #桌面宠物 #Electron #VibeCoding

### 4.4 掘金 / 知乎文章选题

- 标题参考：《我做了一个会被 AI 写代码“喂饱”的 3D 桌宠：只读 transcript、审批闭环与 600 行低开销动效》
- 大纲：
  1. 为什么又做了一个桌宠：现有方案的三个缺口（像素为主、只有状态没有陪伴、只有展示没有工作流）
  2. 架构：Electron 主进程只读 Claude/Codex JSONL，按字节偏移增量解析，统一状态机
  3. 不阻塞 Agent 的审批闭环：Hook → 本地长轮询 → 桌宠 UI → 回退原生窗口
  4. 透明窗口的高帧率陷阱：Motion Clock 统一帧时钟、三档动效与自动降档
  5. 角色系统：声明式角色包、rig 分层微动、自定义角色
  6. 让 Agent 自己安装：`AGENTS.md` + `momo-pet setup` 的可逆设计
  7. 踩坑与数据（内存、CPU、跨平台）
  8. 仓库链接与后续路线

### 4.5 X / Twitter（English Thread）

**Tweet 1**
> I built a 3D desktop pet for AI coding agents 🐾
>
> MOMO sits on your desktop, shows Claude Code / Codex / WorkBuddy progress in real time, pops permission approvals right on your screen, and summarizes finished tasks with your own LLM.
>
> Open source (MIT) · Windows / macOS / Linux
> https://github.com/Tiom516/momo-desktop-pet

**Tweet 2**
> What it does:
> • Live task pill: title, phase, progress
> • Full workspace: steps, logs, deliverables, multi-session, system health
> • On-desktop allow/deny with risk levels (falls back to native prompt on timeout)
> • Focus timer + CPU/mem/disk/temp alerts
> • AI task summaries — your API key stays local

**Tweet 3**
> The part I had the most fun with: 6 original 3D chibi characters × 3 skins each (18 skins) with layered rig micro-motions.
>
> Left-click for 6 moods, right-click to pat, feed candy, chat, dance, nap or cheer. You can also import a sprite to make your own character. 🎨

**Tweet 4**
> Zero-config by default: it only reads session files.
>
> Optional Claude hooks are backed up before install, only touch MOMO's own entries, and uninstall cleanly.
> No telemetry. No account. API keys encrypted with Electron safeStorage.

**Tweet 5**
> Even the install is agent-friendly: tell your AI agent "follow AGENTS.md and install MOMO" and it runs the CLI setup, health check and launch for you.
>
> If you use Claude Code / Codex all day, I'd love your feedback ⭐
> https://github.com/Tiom516/momo-desktop-pet

### 4.6 Reddit（r/ClaudeAI / r/SideProject / r/electronjs）

**Title**: I built an open-source 3D desktop pet that watches Claude Code / Codex and brings approvals to your desktop

**Body**:

> Hi everyone, I've been using Claude Code daily and kept switching windows to see what it's doing or to approve a command. So I built **MOMO**, an Electron desktop pet (MIT) that lives in the corner of your desktop.
>
> What makes it different from other agent pets:
> - **6 original 3D chibi characters × 18 skins**, with interactive actions (pat, feed, chat, dance, nap, cheer) and custom character import
> - **On-desktop approvals**: Claude Code `PermissionRequest` prompts show up on the pet with allow/deny + high-risk confirmation; timeouts/errors fall back to the native prompt so the agent is never blocked
> - **Real workspace, not just status**: steps, tool logs, deliverables, multi-session view, system health (CPU/mem/disk/temp), AI summaries with your own provider, focus timer
> - **Multi-agent**: Claude Code / CC-GUI, Codex CLI, WorkBuddy, Antigravity, Doubao (browser bridge), or any custom agent via HTTP/CLI
> - **Local-first & reversible**: reads session files only; hooks are backed up and cleanly removable; no telemetry; keys encrypted via safeStorage
> - Windows fully supported, macOS supported, Linux degraded
>
> Install: `git clone` → `npm install` → `npm run setup` → `npm start` (Node >= 22.12; or ask your AI agent to follow `AGENTS.md`).
>
> Repo: https://github.com/Tiom516/momo-desktop-pet
>
> It's an early open-source release — feedback on the approval flow, character design and Linux support is very welcome. Happy to answer any questions about how the transcript parsing or Motion Clock works!

### 4.7 Hacker News（Show HN）

**Title**: Show HN: MOMO – A 3D desktop pet and live workspace for Claude Code/Codex

**First comment**:

> Author here. MOMO is an Electron desktop pet that monitors AI coding agents by tailing their local session files (Claude Code sessions/projects JSONL, Codex sessions), with zero config. It shows a live task pill, forwards Claude permission prompts to the desktop for allow/deny with risk levels (falls back to the native prompt on timeout), and opens a workspace with steps, logs, token/cost, system health, focus timer and optional AI task summaries.
>
> The fun part is 6 original 3D chibi characters × 18 skins with a declarative rig/micro-motion system, plus interactive actions (pat/feed/chat/dance/nap). Technically, we replaced infinite CSS animations on the transparent window with a single low-frequency Motion Clock and automatic eco downgrade to keep CPU/memory low.
>
> MIT licensed, Windows/macOS/Linux, no telemetry, API keys encrypted with safeStorage. `npm run setup` is idempotent and reversible; the repo also includes AGENTS.md so an AI agent can install it for you.
>
> Repo: https://github.com/Tiom516/momo-desktop-pet — would love feedback on the architecture and Linux transparency behavior.

### 4.8 Product Hunt

- **Name**: MOMO Desktop Pet
- **Tagline**（≤60 chars）：`A 3D desktop pet & live workspace for AI coding agents`
- **Description**：
  > MOMO lives on your desktop and watches Claude Code, Codex, WorkBuddy and other AI agents in real time — task progress, approvals, and AI summaries at a glance. It features 6 original 3D characters with 18 skins, on-desktop permission approvals, a full workspace with system health and focus timer. Open source, local-first, Windows / macOS / Linux.

### 4.9 HelloGitHub 自荐模板

> 项目名称：MOMO 桌宠（momo-desktop-pet）
> 项目地址：https://github.com/Tiom516/momo-desktop-pet
> 编程语言 / 平台：JavaScript / Electron（Windows、macOS、Linux）
> 一句话介绍：实时展示 Claude Code、Codex、WorkBuddy 等 AI Agent 工作进度的 3D Q 版桌面宠物与实时工作台。
> 亮点：6 个原创 3D 角色 × 18 套皮肤；权限审批转发到桌面；AI 任务总结；专注计时与系统健康告警；Agent 可代为安装配置；MIT 开源，无遥测。
> 截图：仓库 README 顶部（可附 `docs/images/social-preview.png` 与 README 截图）

### 4.10 阮一峰《科技爱好者周刊》投稿（GitHub Issue）

- **标题**：`【开源自荐】MOMO 桌宠：实时展示 Claude Code 等 AI Agent 工作进度的 3D 桌宠`
- **正文**：
  > 一个基于 Electron 的开源 3D Q 版桌宠（MIT），支持 Windows / macOS / Linux。它能只读监听 Claude Code、Codex、WorkBuddy 等 AI Agent 的会话文件，在桌面上实时展示任务阶段与进度；可以把 Claude Code 的权限确认转发到桌宠上允许/拒绝；内置实时工作台、AI 任务总结、番茄钟与系统健康告警；提供 6 个原创角色 × 18 套皮肤与自定义角色。项目内置 `AGENTS.md` 与 `momo-pet` CLI，可让 AI Agent 自行完成安装配置。无遥测、可逆卸载。
  > 地址：https://github.com/Tiom516/momo-desktop-pet

### 4.11 Awesome List PR 描述

> Add MOMO Desktop Pet — an Electron-based 3D desktop pet & live workspace for AI coding agents (Claude Code, Codex CLI, WorkBuddy, etc.). Features live task progress, on-desktop permission approvals with native fallback, AI task summaries, focus timer, system health alerts, and 6 original characters × 18 skins. MIT, no telemetry, Windows/macOS/Linux. Repo: https://github.com/Tiom516/momo-desktop-pet

---

## 5. 发布后跟踪

- 每天记录：GitHub Stars、Traffic（views/clones）、Issues/Discussions 数、npm 下载量
- 观察哪类截图/文案带来最多点击（角色立绘 vs 工作台 vs 审批），后续帖子主图随之调整
- 收集高频问题补进 README FAQ；把「Linux 透明窗口」「npm 安装 Electron 下载失败」作为重点回复
- 版本更新（如新皮肤、MCP 支持、自动更新）时各平台发短更新贴，保持持续曝光
