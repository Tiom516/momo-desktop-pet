# 常见问题（FAQ）

## 安装

**Q：`npm install` 时 Electron 下载失败或很慢？**
Electron 45 起二进制在安装后由 `postinstall` 脚本下载（约 100MB）。中国大陆网络可设置镜像后重试：

```bash
# bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
# PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
```

若已失败过一次，删除 `node_modules/electron` 后重试，或手动执行 `npx install-electron`。

**Q：提示 Node 版本过低？**
全新安装需要 **Node.js >= 22.12**（Electron 45 安装脚本要求）。已有 `node_modules` 时可运行于更早版本，但建议升级到 Node 22/24 LTS。

**Q：`momo-pet doctor` 各状态是什么意思？**
`OK` 正常；`WARN` 非阻塞（例如桌宠尚未启动、Node 版本偏旧但已有 Electron）；`FAIL` 阻塞项（如 Electron 缺失、目录不可写）。

## 使用

**Q：启动后看不到桌宠 / 工作台？**
检查系统托盘图标；右键托盘选择「显示 MOMO」或「打开实时工作台」。多显示器下位置会记忆在副屏。

**Q：首次启动的引导每次都出现 / 想重新查看？**
引导仅对全新安装出现一次。若想重新查看，可退出 MOMO 后编辑 `settings.json`，把 `onboarding.completed` 改为 `false` 再启动。

**Q：Claude Code 的确认框没有转到桌宠？**
1. 运行 `momo-pet hooks status` 确认 Hook 已安装；未安装可执行 `momo-pet hooks install` 或在设置 → 通知与审批中一键安装；
2. 确认桌宠正在运行（`momo-pet doctor` 的 `bridge` 为 OK）；
3. 安装后需要**新开一个 Claude 会话**才生效；
4. 25 秒未处理会自动回退到 Claude 原生确认窗口，这是正常保护行为。

**Q：如何监听其他 Agent？**
Codex CLI 自动只读监听 `~/.codex/sessions`；其他 Agent 可用 `momo-pet ensure` 启动联动 + `momo-pet report` / `momo-pet agent-report` 或 HTTP 桥接上报，详见 [AGENTS.md](AGENTS.md)。

**Q：Linux 上窗口透明失效或黑底？**
透明窗口依赖桌面合成器（如 picom / mutter / kwin）。请确认已开启合成；部分 Wayland 环境需在 XWayland 下运行。Linux 为降级支持平台。

**Q：macOS 提示"未验证的开发者"？**
当前安装包未签名/公证：右键应用 → 打开，或在「系统设置 → 隐私与安全性」中点击「仍要打开」。

**Q：系统健康里的温度显示"不可用"？**
温度仅在 Windows 且存在 OHM / LHM / ACPI 热区传感器时可用；虚拟机、macOS、Linux 或受限环境会显示不可用，不影响其他功能。

## 隐私与数据

**Q：MOMO 会把我的代码或对话上传吗？**
不会。MOMO 无自建服务器、无遥测。它只读本机 Agent 会话文件；只有你在设置中主动配置 AI 模型后，才会把你输入的内容与当前任务摘要发送到**你自己填写的模型服务**。详见 [PRIVACY.md](PRIVACY.md)。

**Q：API Key 存在哪里？**
使用 Electron `safeStorage` 加密后保存在用户数据目录的 `ai-secret.json`，只在主进程使用。极少数安全存储不可用的环境会降级为本地 base64 保存（文件中 `secure: false`），请留意。

**Q：检查更新会泄露什么？**
手动检查（或你主动开启的自动检查）只会请求公开的 GitHub Releases API，不携带任何个人标识；默认不开启自动检查。

**Q：如何彻底卸载？**
```bash
momo-pet uninstall          # 移除 Hook、启动器、登录自启，保留用户数据
momo-pet uninstall --purge --yes   # 同时删除用户数据目录
```
卸载只移除带 MOMO 标记的 Hook 条目，不影响你已有的其他 Hook。

## 开发

**Q：如何体验完整流程但没有真实 Agent？**
```bash
npm run demo            # 自动播放演示时间线（隔离临时数据）
npm run demo -- --loop  # 循环演示，适合录屏
npm run preview         # 浏览器演示模式，无需 Electron
```

**Q：与 clawd-on-desk、agentpet 等桌宠有什么区别？**
MOMO 的定位是「3D 原创角色陪伴 + 完整工作台」：6 个原创 3D 角色 × 18 套皮肤与互动动作；除进度展示外还内置审批闭环、AI 任务总结、专注计时、系统健康告警与多 Agent 桥接；并支持通过 `AGENTS.md` 让 AI Agent 代为安装配置。详见 [PROMOTION.md](PROMOTION.md)。
