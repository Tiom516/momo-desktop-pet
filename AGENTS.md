# AGENTS.md

本文件面向所有能够阅读仓库说明的 AI 编程 Agent（Claude Code、Codex、Cursor、Cline、WorkBuddy 等），描述如何**安全、可逆、非侵入地**安装和配置 MOMO 桌宠。

## 项目是什么

MOMO 桌宠是一个 Electron 桌面宠物 + 实时工作台：只读监听本机 AI Agent 的会话文件（Claude Code、Codex、WorkBuddy 等），在桌面上实时显示工作进度，并可选提供审批转发、AI 总结、专注计时、健康告警与角色皮肤。所有运行期数据保存在用户目录，不写入仓库目录。

- 包名：`momo-desktop-pet`（npm），CLI 命令：`momo-pet`
- 仓库：https://github.com/wangyifan030516-dot/momo-desktop-pet
- 要求：Node.js >= 22.12.0（Electron 45 安装脚本要求）

## 当用户要求「安装 / 配置 MOMO 桌宠」时

按以下步骤执行，并在最后用表格向用户报告每一步的实际结果与修改过的文件。

1. **检查环境**
   ```bash
   node -v        # 需要 >= 22.12.0（至少 22.12）
   ```
2. **安装依赖**（在仓库根目录）
   ```bash
   npm install
   ```
   若用户在中国大陆且 Electron 二进制下载缓慢或失败，可改用镜像后重试：
   ```bash
   # bash
   ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
   # PowerShell
   $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
   ```
3. **环境体检**（只读，不会修改任何文件）
   ```bash
   npm run doctor -- --json
   ```
   确认 `ok: true`、`electron` 检查为 `ok`。若失败，先修复报告中的 `fail` 项，不要继续。
4. **预览配置计划**（只读）
   ```bash
   npm run setup -- --yes --dry-run --json
   ```
5. **应用配置**
   ```bash
   npm run setup -- --yes --json
   ```
   该命令可能写入以下位置（全部位于用户目录，可逆）：
   - `<userData>/bridge-token.txt`：本地 HTTP 桥接 Token
   - `<userData>/bin/momo-hook.cmd`（或 `momo-hook`）：稳定 Hook 启动器
   - `<userData>/setup-manifest.json`：本次变更记录
   - **仅当检测到 Claude Code（`~/.claude` 存在）时**：向 `~/.claude/settings.json` 追加 `PermissionRequest` 与 `SessionStart` 两个 Hook 条目；写入前自动备份为 `settings.json.momo-backup-<时间>`，只增删带 MOMO 标记的条目，幂等
   - 默认**不**开启登录自启；除非用户明确同意，否则不要传 `--startup`
   - 若用户不想改动 Claude 配置，改用：`npm run setup -- --yes --json --no-hooks`
   - 若用户已明确同意开启登录自启，追加 `--startup`
6. **启动**
   ```bash
   npm start
   ```
   或后台启动：`node bin/momo-pet.js start --detach`
7. **验证**
   ```bash
   npm run doctor -- --json
   node bin/momo-pet.js hooks status --json
   ```
   若桌宠已启动，`bridge` 应为 `ok`（`127.0.0.1:47321/health` 可访问）。

## 硬性约束

- **禁止**手工编辑 `~/.claude/settings.json` 或任何 Agent 的配置文件来添加 MOMO Hook；一律通过 `node bin/momo-pet.js hooks install|uninstall|status`。
- **禁止**在未取得用户同意时执行 `--startup`（登录自启）或 `uninstall --purge`（删除用户数据）。
- **禁止**修改、移动或删除用户已有的 `~/.claude`、`~/.codex`、`~/WorkBuddy-cd` 中的任何文件；MOMO 只读这些目录。
- 不要提交或输出 `<userData>/bridge-token.txt`、API Key、`settings.json` 中的密钥。
- 所有命令都应保持退出码 0 才能视为成功；`setup --json` 的返回中 `ok` 必须为 `true`。

## 卸载 / 回滚

```bash
node bin/momo-pet.js uninstall --json        # 移除 Hook、启动器、登录自启；保留用户数据
node bin/momo-pet.js uninstall --purge --yes # 额外删除用户数据目录（设置、AI 历史、自定义角色、Token）
```
`uninstall` 仅移除带 MOMO 标记的 Hook 条目，不影响其他 Hook。

## 其他 Agent 接入方式

- **Claude Code / CC-GUI**：`setup` 自动安装 Hook（审批转发 + 启动自动拉起）；不装 Hook 也能只读监听 `~/.claude`。
- **Codex CLI**：无需配置，自动只读监听 `~/.codex/sessions`；可用 `MOMO_CODEX_DIR` 覆盖目录。
- **WorkBuddy**：自动探测 `~/WorkBuddy-cd/*/.workbuddy`；也可用 `MOMO_WORKBUDDY_ROOT` 指定根目录。
- **任意 CLI Agent**：
  ```bash
  node bin/momo-pet.js ensure                                  # 启动 Agent 前拉起桌宠（已运行则跳过）
  node bin/momo-pet.js report --title "任务名" --phase "阶段" --progress 45 --status working
  node bin/momo-pet.js report --title "任务名" --phase "完成" --progress 100 --status done
  node bin/momo-pet.js report --idle                           # 清除手动汇报
  node bin/momo-pet.js agent-report --agent workbuddy --session s1 --type prompt.submitted --title "整理纪要"
  ```
- 详细协议与支持矩阵见 [docs/AGENTS.md](docs/AGENTS.md)。

## 开发与测试

```bash
npm run test:unit        # 监听器 / AgentHub / 角色 / CLI / 功能单元测试
npm run smoke            # Electron 冒烟测试
npm test                 # 全部单测 + Electron UI 测试（需要桌面环境）
```
修改代码前请先阅读 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。保持现有测试全部通过；新增逻辑请补充对应测试。

## 隐私

MOMO 不上传任何数据、不内置遥测。它读取的本地文件、本地端口与 AI 请求的边界见 [docs/PRIVACY.md](docs/PRIVACY.md)。
