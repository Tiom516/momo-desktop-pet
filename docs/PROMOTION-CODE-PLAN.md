# MOMO 桌宠 · 正式推广代码改造方案设计

> **实施状态（v3.1.0）**：P0 与 P1 已落地。实现细节：`electron-builder` 升级为 `^26.18.0`（兼容 Electron 45）；因 `electron` 同时作为 npm 运行时依赖，新增 `scripts/build-dist.js` 在临时目录修正依赖角色后打包并回拷 `dist/`；`i18n` 覆盖托盘菜单、设置导航、首次引导与关于/更新区块（其余设置页文案按计划分批迁移）；`locales` 以单个 UMD 文件 `src/shared/locales.js` 同时供浏览器与主进程使用。


> 关联文档：[开源宣传与发布方案](PROMOTION.md)
> 目标仓库：<https://github.com/Tiom516/momo-desktop-pet>
> 原则：**零遥测 / 本地优先 / 可逆不侵入** 不变；所有现有测试（watcher / hub / characters / cli / features / UI / smoke）保持通过；先保证「装得上、看得懂、用得起」，再做生态扩展。

---

## 0. 现状盘点

| 已有能力 | 正式推广的缺口 |
|---|---|
| README 详细版 + 社交预览图 `docs/images/social-preview.png` + Topics/描述 | README 图片为相对路径，**npmjs.com 页面无法显示**；无演示 GIF/视频；无完整英文 README |
| CLI：`start / setup / doctor / hooks / ensure / report / uninstall`；`AGENTS.md` 让 Agent 代装 | 尚未发布 npm；Release 打包流水线未验证；`electron-builder` 未锁定进 devDependencies |
| 7 个标签页设置中心（含「一键安装审批与启动联动」） | 新用户首次启动没有引导，不知道要装 Hook / 开自启 / 怎么玩 |
| 界面全中文，角色台词中文 | 海外渠道（HN / Reddit / Product Hunt）转化门槛高；无 i18n 机制 |
| 托盘菜单含显示/隐藏、工作台、角色、设置、专注、会话、告警 | 托盘与设置中**没有关于 / GitHub 仓库 / 反馈 / 检查更新**入口 |
| `ci.yml` 三平台单测 + Windows smoke；`release.yml` 用 `npx electron-builder@25` | 发布包未做产物冒烟；无 npm 发布流水线；无 CHANGELOG / Issue 模板 / Discussions 配置 |
| 无遥测，隐私说明完善 | 推广后缺少「版本更新提示」；用户反馈路径只有 GitHub Issue |

---

## 1. 总体目标与优先级

| 阶段 | 目标 | 内容 | 预估 |
|---|---|---|---|
| **P0 发布就绪** | 让每一个 CTA 都可用：npm 可装、Release 可下、demo 可看 | npm 发布流水线与包体验、打包/Release 加固与产物冒烟、Demo 模式与 GIF、README 绝对化与徽章 | 2–3 人日 |
| **P1 转化提升** | 新访客 30 秒内看懂并完成首次配置 | 首次启动引导、共享诊断模块、多语言（界面骨架）、托盘关于/反馈/更新入口、FAQ/CHANGELOG/英文 README | 4–6 人日 |
| **P2 生态扩展** | 推广后的留存与二轮传播 | MCP Server、自动更新与签名、更多 Agent 适配、文档站、诊断包 | 持续 |

**最小可推广版本 = P0 + P1 中的「首次引导 + 英文 README + 托盘关于入口」**；完整 i18n 可作为 v3.1 单独发布一次小传播。

---

## 2. P0 · 发布通道与演示资产

### 2.1 打包与 Release 流水线加固

**问题**：目前 `electron-builder` 通过 `npx --yes electron-builder@25` 临时拉取，版本不可复现；发布产物没有跑过冒烟；安装包在打包模式下的 Hook 启动器、`asarUnpack` 脚本路径没有自动验证；无发布说明。

**设计**：

1. `devDependencies` 固定 `electron-builder` 版本（如 `^25.x`），新增脚本：
   - `build:win` / `build:mac` / `build:linux` / `dist`（`electron-builder`）
   - `prepublishOnly`：`npm run test:unit`（防误发）
2. `release.yml` 改进：
   - 校验 `package.json.version` 与 tag 一致（不一致直接失败）
   - 构建前执行 `npm run test:unit`；构建后执行 **产物冒烟**（见下）
   - 用 `docs/CHANGELOG.md` 提取对应版本段落作为 Release 正文
   - 上传产物命名统一：`MOMO-Pet-${version}-win-x64.exe` / `-mac-{x64,arm64}.dmg` / `-linux-x64.AppImage`
   - 缓存 Electron 下载目录（`~/.cache/electron`）节省 CI 时间
3. **打包产物冒烟**：新增 `scripts/test-packaged.js`：
   - 先 `electron-builder --dir` 输出未压缩目录
   - Windows/macOS 下以 `--smoke` 启动打包后的可执行文件（复用 `scripts/run-smoke.js` 的夹具与临时 userData/端口思路，通过 `MOMO_PACKAGED_SMOKE=1` 或直接传参）
   - 打包模式需额外断言：`app.isPackaged` 为真、`characters/` 可读、`hook-install` 生成的启动器指向 `app.asar.unpacked/electron/hook-bridge.js`、`agent-watch` 脚本路径可执行
   - Linux 在 CI 无显示环境下仅做 `--dir` 结构与解包检查（可选 xvfb）
4. 打包配置补充：`artifactName`、NSIS 安装目录与卸载信息、文件关联（可选）、`mac.category`；签名/公证留到 P2（先用 README 说明未签名提示）。

**涉及文件**：`package.json`、`.github/workflows/release.yml`、`scripts/test-packaged.js`（新增）、`scripts/run-smoke.js`（支持打包模式）、`docs/CHANGELOG.md`（新增）。

**验收**：推送 `v3.0.0` tag 后三平台产物生成；Windows 安装器安装 → 启动 → 冒烟 38 项通过；Hook 启动器在打包模式下可执行；卸载不留残留。

### 2.2 npm 发布与 npm 页面体验

**问题**：README 使用相对路径 `docs/images/*.webp` 与相对文档链接，npmjs.com 不解析相对路径，包页面会裂图；`files` 目前会把 `docs/PROMOTION.md` 也打进包里；缺少发布流水线。

**设计**：

1. **README 资源绝对化**：把 `docs/images/*` 全部改为 `https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/...`（GitHub 与 npm 都能正常渲染；GitHub 端会走 camo 代理）；关键文档链接（INSTALL / AGENTS / PRIVACY）同样使用绝对 URL 或保留相对 + npm 页可点。
2. `package.json`：
   - `publishConfig: { "access": "public" }`
   - `files` 增加 `"!docs/PROMOTION.md"`、`"!docs/PROMOTION-CODE-PLAN.md"`（内部文档不进 npm 包）
   - `keywords` 补充 `desktop-companion`、`task-summary`、`focus-timer`、`pomodoro`、`approval` 等
   - `scripts.prepublishOnly = "npm run test:unit"`
3. 新增 `.github/workflows/publish-npm.yml`：tag `v*` 触发，`npm ci` → `npm run test:unit` → `npm publish --provenance --access public`（`NODE_AUTH_TOKEN` 使用仓库 secret `NPM_TOKEN`）。
4. 发布前本地验证：`npm pack` 后在干净目录 `npm install -g momo-desktop-pet-*.tgz` → `momo-pet doctor` → `momo-pet setup --dry-run --json` → `momo-pet start`。
5. 发布成功后加 npm 版本 / 下载量徽章到 README。

**涉及文件**：`README.md`（图片与链接）、`package.json`、`.github/workflows/publish-npm.yml`（新增）。

**验收**：`npm view momo-desktop-pet` 可见；npm 包页面头图/GIF 正常显示；全局安装后 `momo-pet doctor` 正常（含 Electron 自动下载）。

### 2.3 Demo 模式与演示资产

**问题**：新访客/测评者没有现成的 Claude 会话时，打开桌宠只能看到空闲状态；宣传需要 20–40 秒循环演示 GIF，但手工录屏不可复现。

**设计**：

1. 新增 `scripts/demo.js` + `npm run demo`：
   - 以独立临时 userData、随机端口启动桌宠（复用 `run-smoke.js` 的隔离方式），同时启动一个本地时间线驱动器
   - 驱动器通过现有 HTTP 桥 `POST /event`、`POST /task` 按时间线推进：任务提交 → 工具调用 → `todo.updated`（33%/66%）→ 审批请求 → 解决 → 完成 → 手动汇报
   - 时间线与真实 UI 配合，覆盖：头顶胶囊、工作台步骤/日志、审批条、专注胶囊、系统健康；支持 `--loop` 循环演示、`--duration 40`、`--no-approval` 等参数
   - 退出时清理临时目录与进程
2. `npm run demo:browser` 复用已有 `npm run preview` 浏览器演示模式（零 Electron 依赖，方便测评者在无权限环境体验）。
3. 生成并提交 `docs/images/demo.gif`（≤3MB，720–900px 宽、12–15fps）与 `demo-poster.webp`；README 首屏用 GIF 替换静态主图（GIF 下方保留静态截图）。
4. 提供 `scripts/build-promo-assets.py`（把现有 `social-preview` 生成脚本固化进仓库，便于换版本重新生成）。

**涉及文件**：`scripts/demo.js`（新增）、`package.json`、`docs/images/demo.gif`、`docs/images/demo-poster.webp`、`README.md`、`scripts/build-promo-assets.py`。

**验收**：干净 clone 下 `npm install && npm run demo` 无需真实 Agent 即可看到完整动态演示；GIF 在 GitHub 与 npm 页面均能加载。

---

## 3. P1 · 首次体验与转化提升

### 3.1 首次启动引导（Onboarding）

**问题**：新用户 `npm start` 后只看到一只站着的小人，不知道需要安装 Hook、如何打开工作台、如何开启登录自启；这是推广流量流失最大的环节。

**设计**：

1. **共享诊断模块** `electron/diagnostics.js`（新）：把 `bin/momo-pet.js doctor` 的检查项抽成纯 Node 模块，输出 `{ ok, checks:[{id,status,detail}], agents, hook, startup, bridge, userData, version }`；CLI `doctor` 与主进程 IPC 共用，避免两套逻辑。
2. **设置字段**：`settings.onboarding = { completed: false, version: 1 }`（`settings-store.js` 增加校验与默认值，兼容旧 settings 自动补默认值）。
3. **触发条件**：非 smoke / 非 demo / 非 `MOMO_SKIP_ONBOARDING=1`，且 `onboarding.completed !== true` 时：
   - 桌宠显示一次性欢迎气泡「嗨，我是 MOMO！点我头顶的胶囊打开工作台，三步就能开始～」
   - 自动打开工作台并进入 Welcome 面板（`panel: 'welcome'`）
4. **Welcome 面板（task 窗口）三步向导**：
   - **Step 1 选择角色**：6 角色画廊快速选择（复用角色画廊数据与切换逻辑）
   - **Step 2 环境体检**：调用 `app:diagnose` IPC 展示检测到的 Agent（Claude/Codex/WorkBuddy 等）、Electron/桥接/端口状态、「安装 Hook」「开启登录自启」开关（复用 `approval:hook-install`、`settings:update`）
   - **Step 3 完成**：提示托盘常驻 / 右键互动 / 打开工作台 / 查看 GitHub；点击完成写入 `onboarding.completed=true`
   - 支持「跳过引导」，同样写入 completed
5. **IPC / preload**：新增 `app:diagnose`、`onboarding:complete`；preload 暴露 `diagnose()`、`completeOnboarding()`。
6. **CLI 联动**：`momo-pet setup` 成功后把 `onboarding.completed` 置为 true（写入 settings.json 时保留其他字段，原子写入）。
7. **测试兼容**：`run-smoke.js`、UI 测试的 env 中注入 `MOMO_SKIP_ONBOARDING=1` 或预写 `onboarding.completed=true`，避免已有断言受影响。

**涉及文件**：`electron/diagnostics.js`（新增）、`bin/momo-pet.js`、`electron/main.js`、`electron/preload.js`、`electron/settings-store.js`、`src/task/task.js`、`src/task/index.html`、`src/task/task.css`、`scripts/test-cli.js`、`scripts/run-smoke.js`。

**验收**：全新 userData 启动 → 出现引导且仅一次；完成/跳过后重启不再出现；无 Claude 环境也能完成；单测与 smoke 全通过。

### 3.2 多语言（i18n）——界面骨架优先

**问题**：面向海外渠道推广时全中文界面会显著降低试用意愿；但一次性翻译所有角色台词成本高。

**设计**：

1. **轻量零依赖 i18n**：
   - `src/shared/locales/zh-CN.json`、`en-US.json`：扁平 key（如 `settings.general.motionMode`、`wizard.step2.title`、`tray.openWorkspace`）
   - `src/shared/i18n.js`：`createI18n(locale)` → `t(key, vars)`、`applyDom(root)`（支持 `data-i18n` / `data-i18n-placeholder` / `data-i18n-title`）；浏览器直接 `script` 引入，主进程通过 `require('../src/shared/i18n')` 复用同一份 JSON
   - 缺 key 回退 zh-CN 并记录一次；`npm run test:i18n` 校验两个语言 key 完全一致、无空值
2. **语言设置**：`settings.general.language: 'auto' | 'zh-CN' | 'en-US'`（默认 `auto`，用 `app.getLocale()` 判断）；切换后通过 `settings:update` 广播，两个窗口即时刷新（无需重启）
3. **MVP 范围（v3.1）**：
   - task 窗口：设置中心 7 个标签页、Welcome 引导、审批中心、状态文案、按钮/toast
   - main 进程：托盘菜单、通知文案
   - pet 窗口：UI 装饰文案（专注胶囊、审批条、Toast）；**角色台词**先保留中文，下一版在 `characters/*/manifest.json` 的 `lines` 中增加 `en` 字段与回退
4. **文档**：新增完整 `README.en.md`（中文 README 顶部语言切换），`docs/INSTALL.md` / `docs/AGENTS.md` 至少提供英文摘要或链接，确保海外用户可完成安装。
5. **实施顺序**：先搭 i18n 基础设施 + 英文 README + 托盘/设置/Welcome 文案，避免一口气替换 `task.js` 的 2500 行硬编码字符串导致回归；按标签页分批迁移并加截图校验。

**涉及文件**：`src/shared/i18n.js`（新增）、`src/shared/locales/*.json`（新增）、`src/task/*`、`src/pet/pet.js`、`electron/main.js`、`electron/settings-store.js`、`README.md`、`README.en.md`（新增）、`scripts/test-i18n.js`（新增）。

**验收**：设置中切换语言立即生效；`test:i18n` 校验通过；英文 README 可独立完成安装；中文界面无回退。

### 3.3 托盘 / 设置「关于 MOMO」与更新提示

**问题**：推广期用户找不到仓库、无法反馈、不知道版本是否最新；托盘缺少品牌入口。

**设计**：

1. **关于区块**（设置 → 通用底部 + 托盘菜单）：
   - 版本号、Electron/Node/OS、链接按钮：「GitHub 仓库」「报告问题」「查看更新日志」「给个 Star」
   - 复用现有 `setWindowOpenHandler` 的 `shell.openExternal` 白名单逻辑，只允许 `https://github.com/Tiom516/momo-desktop-pet` 及其子路径
2. **检查更新模块** `electron/update-check.js`：
   - `checkForUpdates({ fetchImpl, currentVersion, repo })`：请求 `https://api.github.com/repos/Tiom516/momo-desktop-pet/releases/latest`，比较 semver，返回 `{ status: 'latest' | 'update-available' | 'error', latestVersion, url, publishedAt, notes }`
   - **隐私优先**：默认**仅手动触发**（设置按钮 / 托盘「检查更新」）；可选设置 `general.autoCheckUpdates`（默认 `false`），开启后每 24 小时检查一次并写入 `settings.json` 记录上次检查时间
   - 有更新时显示托盘提示与设置页横幅，点击跳转 Release 页面；P1 不做自动下载安装
   - 超时 5 秒、离线静默失败；测试通过注入 `fetchImpl` 覆盖 200/404/超时/版本比较
3. **PRIVACY.md 更新**：说明手动/可选更新检查会访问 GitHub Releases API（不含用户标识）。

**涉及文件**：`electron/update-check.js`（新增）、`electron/main.js`、`electron/preload.js`、`electron/settings-store.js`、`src/task/task.js`、`scripts/test-features.js`、`docs/PRIVACY.md`。

**验收**：离线/404/超时均不报错；有新版时正确提示；默认不产生后台网络请求；链接只打开白名单地址。

### 3.4 文档与社区转化配套

- `docs/FAQ.md`：安装 Electron 下载失败、Hook 未生效、Linux 透明窗口、macOS 权限、与同类项目区别
- `docs/CHANGELOG.md`：Keep a Changelog 格式，v3.0.0 起
- `docs/ROADMAP.md`：MCP、自动更新、更多 Agent、更多角色
- `.github/ISSUE_TEMPLATE/bug_report.yml`、`feature_request.yml`、`config.yml`；`.github/PULL_REQUEST_TEMPLATE.md`
- `CODE_OF_CONDUCT.md`（Contributor Covenant）
- README 增加「与同类项目的差异」简短对比表（措辞客观）+ 信任要素行（MIT / 原创立绘 / 无遥测 / 跨平台）+ 徽章（release、npm、stars、license）
- 仓库设置（手工/API）：开启 Discussions、置顶 Roadmap Issue、上传 Social Preview

---

## 4. P2 · 推广后的生态扩展

| 项目 | 设计要点 | 价值 |
|---|---|---|
| **MCP Server** `momo-pet mcp` | stdio MCP Server，暴露 `pet_report_progress`、`pet_request_approval`、`pet_finish` 三个工具，内部调用本地 HTTP 桥；任何支持 MCP 的 Agent 零适配接入 | 覆盖 Cursor / Cline / Claude Desktop 等，成为二轮传播点 |
| **自动更新与签名** | `electron-updater`（GitHub Provider）+ Windows 代码签名 / macOS Developer ID 公证；设置中「自动检查更新」默认开 | 去掉 SmartScreen / Gatekeeper 门槛，普通用户下载转化关键 |
| **更多 Agent 适配** | Codex hooks/notify 配置探测、Gemini CLI / Cursor 会话监听；设置页展示每类 Agent 接入状态 | 扩大适用人群 |
| **角色台词多语言** | `characters/*/manifest.json` 的 `lines` 支持 `en` 字段与回退；自定义角色包同上 | 完整英文体验 |
| **文档站 / 主页** | GitHub Pages（VitePress/Astro）展示角色画廊、交互 Demo（浏览器预览模式）与一键安装命令 | 社媒落地页（UTM 追踪只放外部链接，不在应用内埋点） |
| **本地诊断包** | `momo-pet diagnostics --zip` 打包最近日志、版本、设置（脱敏 Token/Key 后）便于 Issue 附件 | 降低排障成本 |
| **发布节奏** | 每月小版本（新皮肤/适配器）发一条社媒更新，配合 CHANGELOG | 保持曝光 |

---

## 5. 代码结构变更总览

```text
electron/
  diagnostics.js         [新增] 共享环境体检（CLI doctor 与 IPC 共用）
  update-check.js        [新增] GitHub Releases 版本检查（可注入 fetch）
  main.js                [修改] onboarding 触发、diagnose/update IPC、托盘关于/更新入口、i18n
  preload.js             [修改] 暴露 diagnose / onboarding / update 接口
  settings-store.js      [修改] onboarding、language、autoCheckUpdates 字段与校验
bin/momo-pet.js          [修改] doctor 复用 diagnostics；setup 标记 onboarding；新增 update 子命令
scripts/
  demo.js                [新增] 演示时间线驱动器（npm run demo）
  test-packaged.js       [新增] 打包产物冒烟
  test-i18n.js           [新增] 语言包完整性校验
  build-promo-assets.py  [新增] 社交预览图生成脚本
  run-smoke.js           [修改] 支持打包模式与跳过引导
src/shared/
  i18n.js                [新增] 轻量 i18n（浏览器 + 主进程共用）
  locales/zh-CN.json     [新增]
  locales/en-US.json     [新增]
src/task/, src/pet/      [修改] Welcome 引导、i18n、关于区块、更新提示
docs/                    [新增] CHANGELOG.md、FAQ.md、ROADMAP.md、README.en.md(根目录)
.github/                 [新增] publish-npm.yml、ISSUE_TEMPLATE/*、PULL_REQUEST_TEMPLATE.md
```

---

## 6. 排期与验收门禁

### M1 · 发布就绪（2–3 天）
1. 2.1 打包/Release 加固 + `test-packaged.js`
2. 2.2 npm 发布（README 绝对化、publish 工作流、本地 tarball 验证）
3. 2.3 `npm run demo` + 录屏生成 `demo.gif` + README 首屏替换
4. 2.4 部分文档：CHANGELOG、Issue 模板、FAQ 初版

**门禁**：`npm run test:unit` + smoke + 三平台 Release 产物 + npm 页面图片/GIF 正常 → 可以发布 v3.0.0 并开始 P0 渠道发帖。

### M2 · 转化提升（4–6 天）
1. 3.1 首次引导（依赖 diagnostics）
2. 3.3 关于/反馈/更新检查
3. 3.2 i18n 基础设施 + 英文 README（界面英文按标签页分批，可与 M2 并行）
4. 3.4 文档与社区模板补全；开启 Discussions

**门禁**：全新环境首次引导可完成并只出现一次；英文 README 可完成安装；新增单测全绿；发布 v3.1.0 并在海外渠道做二次传播。

### M3 · 持续（推广后 1–2 月）
MCP Server → 自动更新+签名 → 更多 Agent → 文档站/主页，按社区反馈排优先级。

---

## 7. 风险与取舍

| 风险 | 应对 |
|---|---|
| i18n 改动面大，易回归 | 先搭骨架 + 英文 README；task 窗口按标签页分批迁移；`test-i18n` 校验 key 完整；UI 测试断言改为 `data-i18n` 或中英文均可匹配 |
| 更新检查影响「无遥测」口碑 | 默认仅手动触发；自动检查为显式 opt-in；请求只访问公开 GitHub Releases API，不携带任何用户信息；写入 PRIVACY.md |
| 安装包未签名导致普通用户不敢装 | P0 阶段在 README/Release 说明未签名与放行方式；P2 再做代码签名与公证 |
| CI 每次下载 Electron 耗时/额度 | 缓存 `~/.cache/electron`；打包任务只在 tag / 手动触发；矩阵按需扩展 |
| 首次引导打扰老用户 | 仅 `onboarding.completed !== true` 触发；升级用户 settings 补默认值设为 `completed: true`（仅全新安装为 false） |
| 打包模式路径回归 | 新增 `test-packaged.js` 在 CI 对产物跑冒烟与 Hook 启动器断言，覆盖 `app.asar.unpacked` 场景 |

---

## 8. 推广前最终验收清单

- [ ] `v3.0.0` tag 触发 Release 成功，三平台产物可下载
- [ ] `npm install -g momo-desktop-pet` 在干净机器 / Node 22+ 成功，npm 页面图片与 GIF 正常
- [ ] `npm run demo` 无需真实 Agent 可完整演示；README 首屏 GIF 正常
- [ ] 全新 userData 启动出现一次性首次引导并可完成/跳过
- [ ] 托盘/设置可打开 GitHub、Issues、检查更新；默认不产生后台网络请求
- [ ] 英文 README 完整；界面主要设置项可切换英文（如 v3.1 已合入）
- [ ] `test:unit`、`smoke`、CI 三平台全绿；打包产物冒烟通过
- [ ] CHANGELOG / FAQ / Issue 模板 / CoC 就位；Discussions 开启；Social Preview 已上传
