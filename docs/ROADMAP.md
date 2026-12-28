# 路线图（Roadmap）

> 欢迎在 [Discussions](https://github.com/Tiom516/momo-desktop-pet/discussions) 或 Issue 中投票与建议，优先级会随社区反馈调整。

## v3.1（当前版本）
- [x] 首次启动引导（Onboarding）+ 共享环境诊断
- [x] 多语言基础（中 / 英）与英文 README
- [x] 关于 MOMO / GitHub / 反馈 / 更新检查（默认手动）
- [x] 演示模式 `npm run demo`、演示 GIF、Social Preview
- [x] 打包产物冒烟、npm 发布工作流、Release 说明自动生成
- [x] FAQ / CHANGELOG / Issue 模板 / 行为准则

## v3.2 · 生态接入
- [x] **工作手账（Work Journal）**：本地只读统计「提问 / 工作成果 / 有效工作时长 / Token 与费用」，支持会话时间线、搜索、导出（默认脱敏）、AI 复盘与桌宠手账小记（见 `docs/JOURNAL-DESIGN.md`）
- [ ] 工作手账 P2：CLI `momo-pet journal`、自包含 HTML 报告、摩擦点洞察、审批等待拆分、自定义 Agent 统计上报
- [ ] **MCP Server**（`momo-pet mcp`）：暴露 `pet_report_progress`、`pet_request_approval`、`pet_finish`，任何支持 MCP 的 Agent 零适配接入
- [ ] 更多 Agent 适配：Codex notify/hooks、Gemini CLI、Cursor 会话监听
- [ ] 角色台词多语言（`manifest.json` 的 `lines.en`）
- [ ] `momo-pet diagnostics --zip` 本地诊断包（自动脱敏）

## v3.3 · 分发体验
- [ ] 自动更新（electron-updater）与设置项
- [ ] Windows 代码签名 / macOS Developer ID 公证
- [ ] 完整英文界面（设置中心逐页迁移 i18n）
- [ ] 项目主页 / 文档站（角色画廊 + 浏览器交互 Demo）

## v4 · 长期
- [ ] 角色/皮肤在线索引（静态 JSON，无遥测）
- [ ] 插件化事件上报 SDK（多语言绑定）
- [ ] 更多原创角色与季节皮肤
