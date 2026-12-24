# 安全策略

## 报告安全问题

请通过 GitHub 仓库的 **Security → Report a vulnerability** 私下报告，不要公开提交 Issue。报告时请说明影响的版本、复现步骤与影响范围。维护者会尽快确认并修复。

支持的安全更新版本：最新的 `3.x` 发布版本。

## 安全设计说明

### 本地 HTTP 桥

- 仅监听 `127.0.0.1`（默认端口 47321）
- 敏感接口（`/approval/request`、`/approval/decision`）需要 `X-Momo-Token` 请求头；Token 为 24 字节随机数，保存在 userData 目录（POSIX 下 0600）
- 默认开启严格 CORS，只允许 `localhost` / `127.0.0.1`、`file://`、`chrome-extension://` 与豆包网页端来源；`/health` 等只读接口不暴露敏感内容
- Token 在设置中可一键重新生成

### Claude Hook

- 安装仅修改 `~/.claude/settings.json` 的两个事件数组（`PermissionRequest`、`SessionStart`），写入前备份原文件
- Hook 条目指向用户目录下的稳定启动器，不直接引用仓库源码路径
- `hook-bridge.js` 任何异常都以退出码 0 快速退出且不输出结果，从而回退到 Claude 原生确认窗口，不会阻塞或绕过权限确认
- 审批超时默认 25 秒；高风险操作（如 `rm -rf`、管道执行远程脚本等）需要二次确认
- `momo-pet hooks uninstall` 只删除带 MOMO 标记的条目

### API Key

- 仅在主进程读取与使用，加密依赖 Electron `safeStorage`，不写入日志、不进入渲染进程
- 模型请求只发往用户配置的 Base URL；默认指向官方 OpenAI / Anthropic 地址
- 配置了 API Key 后请勿将 userData 目录分享给他人

### 进程与系统访问

- 不修改系统注册表、不要求管理员权限
- 登录自启仅在用户显式同意后写入用户级启动项（Windows 启动文件夹 VBS / macOS LaunchAgent / Linux XDG autostart），可通过开关或卸载移除
- 系统健康采集仅在任务台窗口打开时运行

### 第三方扩展

- `extensions/doubao-bridge` 仅请求 `http://127.0.0.1:47321/*` 权限，不读取页面之外的数据；请自行评估目标网站服务条款
