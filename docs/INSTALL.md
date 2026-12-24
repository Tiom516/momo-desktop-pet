# 安装与卸载指南

## 环境要求

- Node.js >= 22.12.0（Electron 45 的安装脚本要求；推荐 22 或 24 LTS）
- Windows 10/11、macOS 12+ 或带桌面环境的 Linux
- `npm install` 会下载约 100MB 的 Electron 二进制

## 方式 A：让 AI Agent 代为安装（推荐）

克隆仓库后，对任意能读取仓库文件的 AI Agent 说：

> 按 AGENTS.md 帮我安装并配置这个项目

Agent 会根据 [AGENTS.md](../AGENTS.md) 执行固定步骤，并汇报改了哪些文件。你也可以自己照着手动执行以下流程。

## 方式 B：源码安装

```bash
git clone https://github.com/wangyifan030516-dot/momo-desktop-pet.git
cd momo-desktop-pet
npm install
npm run doctor
npm run setup
npm start
```

`npm run setup` 会：

1. 在用户数据目录创建桥接 Token（Windows：`%APPDATA%\momo-desktop-pet`；macOS：`~/Library/Application Support/momo-desktop-pet`；Linux：`~/.config/momo-desktop-pet`）
2. 生成稳定 Hook 启动器 `<userData>/bin/momo-hook.cmd`（POSIX 为 `momo-hook`）
3. 如果检测到 Claude Code（存在 `~/.claude`），询问是否安装 `PermissionRequest` + `SessionStart` Hook
4. 询问是否开启登录后后台监听（默认关闭）
5. 记录本次变更到 `<userData>/setup-manifest.json`

非交互用法（适合脚本 / Agent）：

```bash
npm run setup -- --yes --json                              # 推荐：Hook 按检测结果，自启关闭
npm run setup -- --yes --json --no-hooks                   # 完全不改动 Claude 配置
npm run setup -- --yes --json --only hooks --claude-dir D  # 只安装 Hook 到指定目录
npm run setup -- --yes --json --startup                    # 开启登录自启
npm run setup -- --yes --dry-run --json                    # 只预览计划
npm run setup -- --yes --start                             # 配置后直接启动
```

### Electron 下载缓慢 / 失败

```bash
# bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
# PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
# cmd
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ && npm install
```

## 方式 C：全局安装

```bash
npm install -g momo-desktop-pet
momo-pet doctor
momo-pet setup
momo-pet start
```

全局安装后 CLI 命令 `momo-pet` 可在任意目录使用。升级：

```bash
npm update -g momo-desktop-pet
```

升级后 Hook 启动器会在下次启动桌宠时自动更新指向新的 Electron 路径，无需改动 `~/.claude/settings.json`。

## 方式 D：GitHub Releases 安装包

在 [Releases](https://github.com/wangyifan030516-dot/momo-desktop-pet/releases) 下载对应平台产物：

- Windows：`MOMO桌宠-Setup-*.exe`（NSIS 安装器）或便携版 `*.exe`
- macOS：`*.dmg` / `*.zip`
- Linux：`*.AppImage`

首次启动后从桌宠菜单打开「实时工作台 → 设置」即可在界面内安装 Claude Hook 与登录自启。

> 安装包默认未签名：Windows SmartScreen / macOS Gatekeeper 可能提示未知开发者，请选择「仍要运行」或在系统设置中放行。

## 验证安装

```bash
momo-pet doctor
# 或源码方式
npm run doctor
```

关注这些检查项：

- `node`、`electron`、`app-files`、`user-data` 必须为 `OK`
- `bridge` 在桌宠启动后为 `OK`（`http://127.0.0.1:47321/health`）
- `claude-hooks` 在安装 Hook 后为 `OK`
- `agent:claude` / `agent:codex` 等显示是否检测到对应 Agent

## 卸载

```bash
# 保留用户数据（设置、AI 历史、自定义角色）
momo-pet uninstall

# 同时删除用户数据目录
momo-pet uninstall --purge --yes
```

卸载只会移除带 MOMO 标记的 Hook 条目、Hook 启动器与登录自启条目，不影响你已有的其他 Hook 与 Agent 配置。全局安装可用 `npm uninstall -g momo-desktop-pet` 移除包本身。

## 常见问题

**Q：桌宠启动了但看不到？**
检查系统托盘图标；右键托盘可「显示桌宠 / 放回桌面右下角」。多显示器下位置可能保存在副屏。

**Q：Claude 的确认框没有转到桌宠上？**
确认 `momo-pet hooks status` 显示已安装，且桌宠正在运行。30 秒未处理会自动回退到 Claude 原生确认窗口。首次安装后需要新开一个 Claude 会话才会生效。

**Q：能监听其他 Agent 吗？**
可以。Codex 自动监听；其他 Agent 用 `momo-pet ensure` + `momo-pet report` 或 HTTP 桥接，详见 [AGENTS.md 接入说明](AGENTS.md)。

**Q：请求改动了我的 `~/.claude/settings.json`，安全吗？**
安装前会备份为 `settings.json.momo-backup-<时间>`；只追加 `PermissionRequest` 与 `SessionStart` 两个 MOMO 条目；`momo-pet hooks uninstall` 只删除这两个条目。若仍不放心，使用 `--no-hooks`，只保留只读进度监听。
