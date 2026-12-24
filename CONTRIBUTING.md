# 贡献指南

欢迎提交 Issue 与 Pull Request！

## 开发环境

- Node.js >= 22.12.0
- Windows / macOS / Linux
- 首次安装：`npm install`（会下载 Electron）

## 常用命令

```bash
npm start              # 启动桌宠（源码模式）
npm run preview        # 浏览器演示模式（无需 Electron）
npm run test:unit      # 单元测试：watcher / hub / characters / cli / features
npm run smoke          # Electron 冒烟测试
npm run test:electron  # Electron UI 交互测试
npm test               # 全部测试
```

修改完成后请确保 `npm run test:unit` 全部通过；涉及 UI 或主进程行为的改动请补充测试并运行 `npm run smoke`。

## 代码约定

- 主进程代码在 `electron/`，渲染层在 `src/pet` 与 `src/task`，两者只通过 `electron/preload.js` 暴露的 `window.petAPI` 通信
- 任何运行期数据写入 `app.getPath('userData')`，不要写入仓库目录
- 跨平台路径统一使用 `electron/paths.js`，不要在代码中硬编码盘符或用户目录
- 新增用户可见文案使用中文；代码注释保持简洁
- 不要提交日志、截图、`node_modules`、个人配置或真实 API Key

## 提交 Pull Request

1. Fork 仓库并从 `main` 创建分支
2. 提交信息说明改动目的与影响范围
3. 确认 CI（`npm run test:unit`）通过
4. 在 PR 描述中附上测试方式或截图

## 添加新的 Agent 适配

见 [docs/AGENTS.md](docs/AGENTS.md) 的「运行时适配器」一节。新适配器应保持只读、容错、低开销，并在 `scripts/test-agent-hub.js` 或新增测试中覆盖。
