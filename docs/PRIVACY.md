# 隐私说明

MOMO 桌宠是一个完全本地运行的工具，**没有自建服务器、没有遥测、没有账号体系**。

## MOMO 读取哪些本地数据

| 数据 | 位置（只读） | 用途 |
|---|---|---|
| Claude Code 会话注册表 | `~/.claude/sessions/*.json` | 发现活跃会话 |
| Claude Code 会话记录 | `~/.claude/projects/**/*.jsonl` | 解析阶段、工具调用、Token 与费用 |
| Claude 设置 | `~/.claude/settings.json` | 仅在用户确认安装/检查 Hook 时读写；写入前备份 |
| Codex 会话记录 | `~/.codex/sessions/**/*.jsonl` | 解析 Codex 进度与 Token |
| WorkBuddy 工作区 | `~/WorkBuddy-cd/*/.workbuddy` | 低置信度活动探测 |
| 系统指标 | OS 接口（CPU / 内存 / 磁盘，Windows 温度经 PowerShell） | 任务台健康卡片与告警 |

以上路径可通过环境变量 `MOMO_CLAUDE_DIR`、`MOMO_CODEX_DIR`、`MOMO_WORKBUDDY_ROOT` 覆盖；MOMO 不会修改其中除用户确认安装的 Hook 之外的任何内容。

## 工作手账（Work Journal）

- 「工作手账」只读 `~/.claude/projects/**/*.jsonl` 与 `~/.codex/sessions/**/*.jsonl`（同样可通过 `MOMO_CLAUDE_DIR` / `MOMO_CODEX_DIR` 覆盖），在 `<userData>/journal/` 生成**本地索引**：会话标题、提问 / 回复摘要、工具步骤、改动文件、命令、时长与 Token 统计；不保存原始工具输出，不写入或修改任何原始会话文件。
- 可在「设置 → 工作手账」关闭正文记录（仅保留前 40 字摘要与字数）、关闭整理、设置索引保留天数（超期自动清理索引）、排除项目、忽略会话，或一键清空手账索引。
- 导出 Markdown / JSON 默认脱敏（密钥样式、邮箱、用户目录路径）；AI 复盘**仅在点击时**把统计摘要发送到你配置的模型服务，不发送原始会话文件。
- 本地桥（`127.0.0.1`）提供只读接口 `GET /journal/overview`、`/journal/sessions`、`/journal/session`、`/journal/digest`；`POST /journal/refresh` 需要 `X-Momo-Token`。

## 网络行为

- 本地 HTTP 桥仅监听 `127.0.0.1`，不对外网开放
- AI 对话与任务总结**仅在用户主动配置模型后**才会向用户填写的 Base URL 发起请求（默认官方 OpenAI / Anthropic 地址，也支持本地 Ollama 等兼容服务）；请求内容为当前任务摘要/上下文与用户输入，不包含其他本地文件
- 自动连接 CC Switch 时仅读取本机配置以确定本地代理地址
- **更新检查**：默认仅在你手动点击「检查更新」时访问公开的 GitHub Releases API（`api.github.com/repos/Tiom516/momo-desktop-pet/releases/latest`），请求不携带任何用户标识或本机信息；可在设置 → 关于 MOMO 中显式开启自动检查（每 24 小时一次，默认关闭）
- 首次启动引导中的「环境体检」为纯本地只读检测（Node / Electron / 目录可写性 / 已检测到的 Agent 目录 / Hook 与自启状态），不会上传任何内容
- 不向项目作者或任何第三方发送统计数据、崩溃日志或遥测

## 凭据与敏感信息

- AI API Key 使用 Electron `safeStorage`（系统钥匙串/DPAPI）加密后保存于 `<userData>/ai-secret.json`，**不会进入渲染进程**，也不会写入仓库目录；若极少数环境安全存储不可用，会降级为本地 base64 保存（文件中 `secure: false`），此时请自行评估风险
- 本地桥接 Token 保存于 `<userData>/bridge-token.txt`（POSIX 权限 0600）
- 日志中不会打印 API Key 与完整 Token

## 数据存放位置

| 平台 | userData 目录 |
|---|---|
| Windows | `%APPDATA%\momo-desktop-pet` |
| macOS | `~/Library/Application Support/momo-desktop-pet` |
| Linux | `~/.config/momo-desktop-pet`（或 `$XDG_CONFIG_HOME/momo-desktop-pet`） |

其中包含：设置、角色状态、审批/告警历史、AI 对话历史与总结缓存、加密 Key、桥接 Token、Hook 启动器、`setup-manifest.json`，以及 `journal/`（工作手账索引与 AI 复盘缓存）。

## 删除数据

```bash
momo-pet uninstall --purge --yes
```

该命令移除 Hook、启动器、登录自启并删除整个 userData 目录。卸载后本机不再保留任何 MOMO 数据。
