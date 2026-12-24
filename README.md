# MOMO 桌宠 · Desktop Pet for AI Agents

> 实时汇报 Claude Code / Codex / WorkBuddy 等 AI Agent 工作进度的桌面宠物，支持审批转发、AI 总结、专注计时、健康告警与 6 个原创角色皮肤。

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#平台支持)

**简体中文** | [English summary](#english)

![MOMO 桌宠主界面](docs/images/pet-main.webp)

## 特性

- **真实进度监听**：只读 Claude Code 的 `~/.claude/sessions` 与 `projects/*.jsonl`、Codex 的 `~/.codex/sessions`，按字节增量解析，不修改 Agent 配置也能看到阶段、工具调用、Token 与费用
- **多 Agent 支持**：Claude Code / CC-GUI、Codex CLI、WorkBuddy、Antigravity、豆包网页端（扩展桥接）、任意自定义 Agent（HTTP / CLI 上报）
- **审批闭环**：Claude Code 的 `PermissionRequest` 可转发到桌宠上允许/拒绝，高风险操作二次确认；超时或出错自动回退原生确认窗口，不阻塞 Agent
- **启动联动**：Agent 打开时自动拉起或显示桌宠，可完全关闭
- **实时工作台**：任务步骤、日志、多会话面板、系统健康（CPU / 内存 / 磁盘 / 温度）、健康告警
- **AI 对话与总结**：兼容 OpenAI / Anthropic / 本地模型，API Key 用系统安全存储加密且只在主进程使用
- **专注计时**：番茄钟 / 休息 / 久坐 / 护眼，可跟随 Agent 工作自动开始
- **角色皮肤系统**：6 个原创角色 × 3 套皮肤，可导入自定义角色
- **轻量**：固定透明置顶窗口 + 单渲染进程，任务台懒加载，系统健康仅在任务台打开时采样

| 桌宠菜单 | 实时工作台 |
|---|---|
| ![桌宠菜单](docs/images/pet-menu.webp) | ![工作台](docs/images/task-workspace.webp) |
| **审批转发** | **角色与皮肤** |
| ![审批](docs/images/approval-pet.webp) | ![角色](docs/images/task-characters.webp) |

## 快速开始

### 方式一：让你的 AI Agent 帮你装（推荐）

把仓库克隆到本地后，对你的 AI Agent（Claude Code、Codex、Cursor 等）说：

> 帮我安装并配置这个 MOMO 桌宠项目，按 AGENTS.md 来

Agent 会读取仓库根目录的 [AGENTS.md](AGENTS.md)，执行 `npm install` → `npm run doctor` → `npm run setup -- --yes` → 启动并验证。所有改动都记录在用户目录的 `setup-manifest.json`，可一键卸载。

### 方式二：手动安装

需要 [Node.js](https://nodejs.org) >= 22.12（Electron 45 的安装脚本要求；已有 `node_modules` 时可运行于更早版本）。

```bash
git clone https://github.com/wangyifan030516-dot/momo-desktop-pet.git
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

在 [GitHub Releases](https://github.com/wangyifan030516-dot/momo-desktop-pet/releases) 下载 Windows / macOS / Linux 安装包。首次启动后在桌宠菜单中打开工作台 → 设置，可一键安装 Claude Hook 与登录自启。

> 详细步骤、FAQ 与卸载说明见 [docs/INSTALL.md](docs/INSTALL.md)。

## 常用命令

```text
momo-pet start [--detach]                  启动桌宠
momo-pet setup [--yes] [--dry-run] [--json] 检测并配置（Hook / 自启 / 启动器）
momo-pet doctor [--json]                   环境体检
momo-pet hooks status|install|uninstall    管理 Claude Hook
momo-pet ensure                            未运行则后台拉起（任意 Agent 可调用）
momo-pet report --title "..." --progress 45 --status working   外部进度汇报
momo-pet uninstall [--purge] [--yes]       移除 Hook / 自启 / 启动器
```

`setup --yes` 的默认行为：写入用户数据目录与桥接 Token、生成稳定 Hook 启动器；检测到 Claude Code 时安装 Hook；**不开启登录自启**（需显式 `--startup`）。写入 `~/.claude/settings.json` 前自动备份，且只增删带 MOMO 标记的条目，重复执行幂等。

## 支持的 Agent

| Agent | 接入方式 | 是否需要安装 Hook | 说明 |
|---|---|---|---|
| Claude Code / CC-GUI | 只读 `~/.claude` 会话与 transcript | 可选（审批转发 + 启动拉起） | 不装 Hook 也能查看进度 |
| Codex CLI | 只读 `~/.codex/sessions` | 否 | `MOMO_CODEX_DIR` 可覆盖目录 |
| WorkBuddy | 探测 `~/WorkBuddy-cd/*/.workbuddy` + HTTP 桥接 | 否 | 可用 `MOMO_WORKBUDDY_ROOT` 指定根目录 |
| Antigravity | 进程探测 + HTTP 桥接 | 否 | `momo-pet agent-report --agent antigravity` |
| 豆包网页端 | 浏览器扩展 [`extensions/doubao-bridge`](extensions/doubao-bridge) | 否 | 仅本机回环通信，非官方 |
| 任意 CLI / 脚本 | `momo-pet report` / `momo-pet ensure` / HTTP 桥接 | 否 | 见 [docs/AGENTS.md](docs/AGENTS.md) |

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
- Hook 修改前自动备份、可一键卸载；详见 [SECURITY.md](SECURITY.md) 与 [docs/PRIVACY.md](docs/PRIVACY.md)

## 文档

- [安装与卸载](docs/INSTALL.md)
- [Agent 接入与桥接协议](docs/AGENTS.md)
- [架构说明](docs/ARCHITECTURE.md)
- [隐私说明](docs/PRIVACY.md)
- [安全策略](SECURITY.md)
- [贡献指南](CONTRIBUTING.md)
- [历史版本记录](docs/RELEASE-NOTES.md)

## 开发与测试

```bash
npm run test:unit      # 监听器 / AgentHub / 角色 / CLI / 功能单测
npm run smoke          # Electron 冒烟测试
npm run test:electron  # Electron 真实交互 UI 测试
npm test               # 全部单测 + Electron UI 测试
npm run preview        # 浏览器演示模式（无需 Electron）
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

[MIT](LICENSE)。角色立绘与皮肤为项目作者原创，随项目按 MIT 授权（见 [characters/LICENSE.md](characters/LICENSE.md)）；字体等第三方声明见 [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md)。

---

## English

**MOMO Desktop Pet** is an Electron desktop companion that tracks AI coding agents in real time (Claude Code, Codex CLI, WorkBuddy, Antigravity, Doubao via browser bridge, or any custom agent via a local HTTP/CLI bridge). It shows live progress on your desktop, forwards Claude permission prompts to the pet for approval, summarizes finished tasks with your own LLM provider, and includes focus timers, health alerts and a character/skin system.

```bash
git clone https://github.com/wangyifan030516-dot/momo-desktop-pet.git
cd momo-desktop-pet
npm install
npm run doctor
npm run setup -- --yes --json   # or let your AI agent follow AGENTS.md
npm start
```

Requirements: Node.js >= 22.12 (required by Electron 45 install scripts). Windows is fully supported; macOS is supported (LaunchAgent autostart, hooks, focus); Linux works with degraded features. No telemetry; API keys are stored locally via Electron `safeStorage`. Licensed under MIT.
