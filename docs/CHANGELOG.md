# Changelog

本项目的显著变更记录。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added
- **Antigravity 原生实时监听**（`electron/agent/adapters/antigravity-adapter.js`）：只读解析 `~/.gemini/antigravity` 与 `~/.gemini/antigravity-ide` 下 `brain/<会话id>/.system_generated/logs/transcript_full.jsonl`（增量读取）与 `conversation_summaries.db`（标题、工作区、运行状态），在桌宠与工作台实时汇报任务标题、当前工具/阶段、Token/费用与完成状态；`MOMO_ANTIGRAVITY_DIR` 可覆盖数据目录，`/event` 桥接仍可用于补充审批事件
- 诊断与首次引导的 Agent 探测新增 `~/.gemini/antigravity`、`~/.gemini/antigravity-ide` 路径
- 单测新增 Antigravity transcript 状态机、Hub 集成与摘要库 SQLite（Electron 自带 Node）联合解析用例

### Changed
- 设置中心「Agent 接入」Antigravity 卡片改为真实监听状态与能力标签
- 测试/演示夹具默认隔离 `MOMO_ANTIGRAVITY_DIR`，避免读取本机真实数据

## [3.1.0] - 2026-12-25

### Added
- **首次启动引导（Onboarding）**：全新安装首次启动时自动打开工作台欢迎向导（选角色 → 环境体检 → 开始使用），可跳过，仅出现一次；`momo-pet setup` 成功后会标记已完成，升级用户不会被打扰
- **共享环境诊断模块** `electron/diagnostics.js`：CLI `momo-pet doctor` 与主进程 IPC `app:diagnose` 共用同一套只读检查
- **多语言基础（i18n）**：轻量词典 `src/shared/locales.js` + `src/shared/i18n.js`；设置新增 `界面语言`（跟随系统 / 简体中文 / English）；托盘菜单、设置导航、首次引导、关于/更新区块支持中英文切换；新增完整英文 README `README.en.md`
- **关于 MOMO 与更新检查**：设置页「关于 MOMO」区块与托盘入口（GitHub 仓库 / 报告问题 / 更新日志 / Star / 检查更新）；`electron/update-check.js` 手动检查 GitHub Releases（自动检查为显式 opt-in，默认关闭）
- **演示模式** `npm run demo`：隔离临时目录启动，通过本地桥 `/event` 播放任务进度 → 工具调用 → Todo → 审批 → 完成的完整时间线，无需真实 Agent，适合录屏与体验
- **打包与发布流水线**：`electron-builder` 锁定为 devDependency；新增 `build:win/mac/linux`、`dist`、`test:packaged`、`prepublishOnly`；打包产物冒烟脚本 `scripts/test-packaged.js`；发布说明提取 `scripts/release-notes.js`；新增 npm 发布工作流 `publish-npm.yml`
- **README 体验优化**：首屏演示 GIF、npm / Release 徽章、全绝对链接（兼容 npm 页面）、英文 README 入口、FAQ / CHANGELOG / ROADMAP 链接
- **文档与社区模板**：`docs/FAQ.md`、`docs/ROADMAP.md`、Issue 模板、PR 模板、行为准则
- **测试**：`scripts/test-i18n.js`、`scripts/test-promotion.js`；冒烟与 UI 测试夹具抽取到 `scripts/smoke-fixture.js` 并默认跳过首次引导

### Changed
- 托盘菜单与主进程文案接入 i18n；新增「关于 MOMO / 检查更新 / GitHub / 报告问题」入口
- 设置中心「通用」新增语言选择与「关于 MOMO」分组（含自动检查更新开关）
- `package.json` `files` 排除内部宣传文档；补充 `publishConfig`、更多关键词与平台产物命名

### Fixed
- 诊断（doctor）不再创建用户数据目录，完全只读

## [3.0.0] - 2026-12-25

开源首发版本。

### Added
- 3D Q 版桌宠（6 个原创角色 × 18 套皮肤、分层微动、互动动作与粒子）与实时工作台
- Claude Code / Codex CLI / WorkBuddy / Antigravity / 豆包 / 通用桥接多 Agent 监听
- 审批闭环（Hook 转发到桌面、风险分级、超时回退原生窗口）与启动联动
- AI 对话与结构化任务总结、专注计时、系统健康与健康告警、角色皮肤管理
- `momo-pet` CLI（`start / setup / doctor / hooks / ensure / report / agent-report / uninstall`）与 `AGENTS.md` 让 AI Agent 代装
- 跨平台支持：Windows 完整 / macOS 支持 / Linux 降级；稳定 Hook 启动器与跨平台 userData 路径
- MIT 开源、无遥测、API Key 本地加密；CI 三平台单元测试 + Windows Electron 冒烟
- 修复启发式审批误报（降级为低置信度弱提示）、粘性会话让位、陈旧会话自愈与 `/health` 状态一致性
