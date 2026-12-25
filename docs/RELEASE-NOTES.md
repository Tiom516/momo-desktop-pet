# 版本更新记录（由原 README 迁移）

> 本文档保留历史版本说明；安装与快速开始请见项目根目录 [README.md](../README.md)。

# MOMO 桌宠 · 实时汇报 Claude 工作进度



## 快速开始

```bash
cd momo-desktop-pet
npm start                         # 启动桌宠（托盘常驻，透明置顶在桌面右下角）
npm run test:watcher              # 状态监听器单测（38 项）
npm run test:features             # 设置 / 专注计时 / 告警 / 审批 / AI / CC Switch / Agent 启动联动单测（135 项）
npm run test:electron             # Electron 真实鼠标交互测试（19 项）
npm run test:features-ui          # 新增功能 Electron 交互测试（45 项，使用独立临时用户目录）
# 浏览器演示模式回归：先 PORT=4173 node scripts/serve.js，再 node scripts/e2e-browser.js（23 项）
./node_modules/electron/dist/electron.exe . --smoke   # Electron 冒烟（38 项，含多 Agent、角色皮肤、系统健康、内存与窗口断言）
```

## 本版修复与改动

### 1. 缩放不再错乱（固定窗口 + CSS 缩放）
- **旧问题根因**：在 Windows 分数 DPI（本机 140%）下，透明窗口每次 `setPosition` / 把当前尺寸回写 `setBounds` 都会让窗口尺寸逐次膨胀（实测 478×738 → 490×750…），最终超出工作区，导致「缩放失控、放不回桌面下方」。另外 `maximizable/minimizable/fullscreenable:false` 与 `in-process-gpu` 组合会触发 Electron 段错误。
- **位置放置修复**：不再按整个固定透明窗口夹紧，而是按「可见桌宠区域（440×680 × 缩放比例，底部居中对齐窗口底边中点）」计算与夹紧；拖到屏幕顶部、左下角、右下角、任意位置都会停在松手处并持久化，透明窗口边距允许位于屏幕外；拖动/缩放的结束事件同时监听元素级与窗口级 pointerup/mouseup，避免窗口移动导致 pointer capture 丢失后不回写位置；缩放结束后自动把可见桌宠夹回工作区。
- **新方案**：窗口创建时按屏幕工作区一次性取最大可容纳尺寸（5 的倍数 + 2px 安全边距，如 470×730），**之后窗口尺寸永不变化**；桌宠大小只改渲染层 CSS `--pet-scale`（20% ～ 屏幕允许的最大比例），以窗口底边中点为锚点等比缩放。
- 拖动右下角 `⤢` 手柄即可缩放（向右/向下拖放大，向左/向上拖缩小），最小 **20%**，过程中显示百分比徽标；方向键可 5% 微调（Shift 10%）；支持托盘「恢复默认大小（100%）」；窗口大小与比例持久化。极小比例（<35%）下悬浮 UI 会自动反向放大保持可读可点，任务胶囊切换为只含阶段与进度的紧凑样式并停在桌宠上方，不遮挡迷你桌宠。
- 所有移动统一 `setBounds({x, y, width: 固定目标尺寸, height: 固定目标尺寸})`，不再回写当前实际尺寸，位置稳定不膨胀。

### 2. 「放回桌面右下角」可靠
- 托盘「把 MOMO 放回桌面右下角」与 `petAPI.resetPetPosition()` 使用固定目标尺寸 + 1px 安全边距，窗口底边/右边严格落在工作区内（任务栏上方）。
- 拖动结束后自动 `clamp` 到最近屏幕工作区，拖出屏幕可恢复。

### 3. 真实汇报 Claude 工作进度（不再用假任务）
- 新增 `electron/claude-watcher.js`：只读监听
  - `~/.claude/sessions/<pid>.json`（活跃会话注册表：sessionId / cwd / status / updatedAt / pid 存活检查）
  - `~/.claude/projects/<encoded>/<sessionId>.jsonl`（会话 transcript，**尾部预读 + 字节偏移增量读取**，不整文件加载、不修改用户 hooks 配置）
- 实时解析并展示：最新用户任务标题、当前阶段（思考中/读取文件/编写代码/执行命令/搜索资料/处理子任务/组织回复…）、当前工具具体目标（文件名/命令描述/搜索词）、已完成步骤数、耗时、模型、上下文 Tokens、最近修改文件、活动日志。
- 如果会话中出现 `TodoWrite` 清单，则显示真实的完成百分比与步骤状态；没有清单时**不编造假百分比**，改为不确定进度条 + 已完成步骤数。
- 监听到 `end_turn` 且会话空闲后进入完成态：桌宠撒花庆祝、进度 100%。
- 桌宠聊天（右键 → 聊聊天 → 「你在忙什么？」）会回答当前真实阶段、步骤与文件。
- 任务台（点头顶胶囊打开）显示同一份实时状态：当前任务/阶段/步骤/改动文件/活动记录/会话模型与 Token；真实会话下隐藏假的暂停/重开按钮。
- 兼容旧 `POST /task` 手动汇报接口；新增 `GET /state`、`POST /select-session`、`scripts/pet-report.js` CLI：
  ```bash
  node scripts/pet-report.js --title "整理周报" --phase "汇总数据" --progress 45 --status working
  node scripts/pet-report.js --show
  node scripts/pet-report.js --idle
  ```

### 3b. 实时工作台 · 电脑健康状态
工作台右栏新增「电脑健康状态」卡片（仅在任务台窗口打开时采样，1 秒一次，窗口关闭即停止）：
- **CPU**：整体占用率、各逻辑核心柱状条、线程数、主频、CPU 型号
- **内存**：全部物理内存占用（已用 / 总计 / 可用 GB 与百分比）
- **温度**：自动尝试 OpenHardwareMonitor / LibreHardwareMonitor / ACPI 热区 / WMI 温度探针；虚拟机或受限环境没有传感器时优雅显示「不可用」并低频重试，不影响其他指标
- **磁盘**：系统盘（C:）占用率与可用空间
- **健康状态**：综合 CPU / 内存 / 温度 / 磁盘给出 良好 / 注意 / 需关注、健康评分与问题提示；同时展示系统运行时间与 MOMO 自身占用
- 接口：主进程 IPC `system:get-state` / `system:update`；HTTP `GET http://127.0.0.1:47321/system` 可查看当前系统健康 JSON

### 4. 交互与桌面体验
- 左键 6 种心情轮换；右键互动面板（摸摸头/投喂糖果/聊聊天/跳支舞/打盹/打气）；拖动移动带「被拎起」反馈；悬停扫光；移出屏幕自动复位。
- **透明区域点击穿透**：`setIgnoreMouseEvents(true, { forward: true })` + 渲染层命中测试（`.pet-hit / .pet-resize / 任务胶囊 / 菜单 / 聊天面板`），空白透明区域不再挡住桌面点击。
- 任务完成庆祝彩带/星星/爱心，阶段切换轻量动作反馈（限频）。

### 5. 低内存优化
- 默认 `softwareinproc` 渲染策略：`app.disableHardwareAcceleration()` + `in-process-gpu`，GPU 合并进主进程、关闭硬件加速，常驻约 **3 个进程**（主进程/渲染/网络服务）。
- 不常驻任务台窗口（点击才创建）；Watcher 增量读取；移除不必要的后台常驻窗口。
- 实测：桌宠常驻 **私有内存约 145–150MB / 工作集约 330MB**（触发音效后 Audio Service 约 +10MB）；打开任务台后私有约 240MB。可用 `MOMO_MEM_MODE=software|inproc|gpu` 切换对比。

### 6. 修复「没有审批却提示等待确认」的启发式误报与旧会话粘滞
- **根因**：旧会话里长时间运行的 Bash（如 CI 轮询）没有 `tool_result`，超过 `heuristicSec` 后启发式直接把 `status` 改成 `awaiting_approval`；该状态进入 `pendingApprovals`、拿到最高优先级并触发提醒，同时粘性会话仍停留在旧会话上，盖过了真正活跃的新会话；Hook 未安装时没有真实审批通道，`/health.pendingApprovals` 与界面表现不一致。
- **启发式降级为弱提示**：`claude-watcher` / `codex-adapter` 不再改写 `status`，只在长时间静默时产出 `approvalHint`（`confidence: low`、`advisory: true`）；长耗时工具（Bash / 子代理 / MCP / WebFetch 等）阈值自动延长为 `max(heuristicSec × 4, 120s)`。弱提示不进审批条、不进审批中心、不弹通知/气泡/提示音、不参与活跃会话抢占；Hook 已安装时进一步关闭启发式提示。
- **粘性让位**：旧会话静默超过 60 秒且注册表不再更新时，若存在更新鲜的活跃会话（迟滞 3 秒防抖），允许粘性跟随与 Hub 活跃位自动切换；用户手动置顶始终优先。
- **陈旧会话自愈**：未完成工具 10 分钟无任何写入标记 `stalled`（胶囊显示"长时间无输出"并降权），15 分钟无写入自动释放回待机；迟到的 `tool_result` 到达后仍会正常计入步骤并恢复。
- **状态一致性**：`/health` 的 `pendingApprovals` 改为与界面一致的确认审批数，新增 `activeSessionKey / activeStatus / hookApprovals`；任务台侧栏对弱提示只显示"静默较久"灰字，审批中心只保留真实审批；设置项说明同步更新。

### 7. 目录结构
```
momo-desktop-pet
├─ electron/
│  ├─ agent/                多 Agent 适配层（hub / adapters / bridge）
│  ├─ ai/                   AI 服务、Prompt 组装、OpenAI 兼容 / Anthropic Provider
│  ├─ character/            角色与皮肤管理器
│  ├─ settings-store.js     统一设置存储（校验 / 持久化 / 重置）
│  ├─ agent-processes.js    通用 Agent 进程 / 命令行识别（内置清单 + 自定义通配符）
│  ├─ agent-watch.js        后台监听进程（Agent 打开且桌宠未运行时自动拉起）
│  ├─ startup-watcher.js    Windows 登录后台监听脚本（Startup\MOMO-Agent-Watcher.vbs）
│  ├─ focus-timer.js        番茄钟 / 休息 / 久坐 / 护眼计时与统计
│  ├─ alert-center.js       健康告警规则引擎（持续 / 迟滞 / 冷却 / 免打扰）
│  ├─ approval-service.js   审批生命周期、风险分级、决策分发
│  ├─ hook-bridge.js        通用 Agent 启动联动 / Claude Hook 本地桥 CLI
│  ├─ hook-installer.js     Hook 安装 / 卸载（自动备份 settings.json）
│  ├─ focus-service.js      Windows 窗口聚焦
│  ├─ pricing.js            Token 费用估算
│  ├─ main.js            主进程：固定透明窗口、托盘、IPC、HTTP 桥接、状态合并广播
│  ├─ claude-watcher.js  Claude 会话发现与 transcript 增量解析状态机
│  ├─ preload.js         contextBridge 白名单 API
│  ├─ smoke.js           Electron 冒烟测试
│  └─ live-shot.js       实机整屏截图（验证透明无黑底）
├─ src/
│  ├─ pet/               桌宠页面（视觉、交互、缩放、审批卡片、专注胶囊、AI 流式聊天）
│  ├─ task/              实时工作台（审批中心、AI 总结卡片、专注卡片、健康告警、设置中心）
│  └─ shared/            图标、桥接抽象、演示任务引擎、样式
├─ scripts/
│  ├─ serve.js           浏览器演示静态服务器
│  ├─ e2e-browser.js     浏览器端到端测试
│  ├─ test-watcher.js    监听器单元测试
│  ├─ test-features.js   新增后端功能单元测试
│  ├─ test-electron-ui.js Electron 真实鼠标 UI 测试
│  ├─ test-features-ui.js 新增功能 Electron 交互测试
│  ├─ build-character-assets.py 角色立绘抠图 / 适配 / 头像生成管线（Pillow + NumPy + SciPy）
│  └─ pet-report.js      手动/外部进度汇报 CLI
├─ characters/            内置角色包（momo + taotao 桃桃 / ache 阿澈 / yunbao 云宝 / ruirui 瑞瑞 / naitang 奶糖，各含 manifest + 3 skins + sprites）
├─ extensions/doubao-bridge/ 豆包浏览器桥接扩展（Chrome/Edge）
├─ config/model-pricing.example.json  费用单价表模板
├─ assets/               角色图/头像/图标/字体
└─ screenshots/          测试截图
```

## 测试结果（本机已验证）
- `node scripts/test-watcher.js`：**38 passed, 0 failed**（含多会话、TaskCreate/TaskUpdate、子代理、工具失败、Token/费用估算、/compact 摘要过滤、空闲未结束轮次兜底、完成后回到待机，以及启发式弱提示不改状态、长耗时工具阈值、stalled/陈旧释放/迟到 tool_result 恢复、粘性让位）
- `node scripts/test-agent-hub.js`：全部通过（Claude/Codex/WorkBuddy/豆包/Antigravity 桥接、真实审批 override 与清空、置顶、费用、聚焦信息、Agent 显示开关，以及启发式弱提示不进 pendingApprovals/不抢活跃位、陈旧会话让位、确认审批覆盖并清空弱提示）
- `node scripts/test-characters.js`：**31 checks, all passed**（内置 MOMO 包 + 5 个 v3 角色包：角色加载 / 3 套皮肤切换与独立立绘 / rig 分层微动 / 基础循环与动作别名 / 非法字段白名单过滤，以及自定义角色创建/删除、安全校验）
- `node scripts/test-features.js`：**135 passed, 0 failed**（设置校验、motionMode 档位校验与持久化、番茄钟状态机、告警规则、审批生命周期与高风险确认、Hook 协议与安装备份、Prompt/总结解析、AI Provider/加密密钥/限流/缓存、CC Switch 探测与自动连接、Agent 开关、Agent 进程/命令行匹配与自定义规则、后台监听逻辑与桌宠健康门控、通用 SessionStart 自动拉起）
- `./node_modules/electron/dist/electron.exe . --smoke`（独立临时用户目录）：**38 checks, 0 failed**（/event 多 Agent、多会话面板、6 角色 / 18 皮肤画廊与切换、系统健康、审批提醒、内存约 180–190MB 私有等全部通过）
- 角色与动作实机验证：`node scripts/test-characters.js` 31 项全过；rig 图层微动（`rigAuraFloat / rigCloudDrift / rigSparkleTwinkle / rigRingPulse` 等）、5 套皮肤立绘切换与工作台画廊（6 角色、18 个皮肤 chip、点击 chip 实时切换）均正常、无页面报错；Electron 下 rig 微动由 Motion Clock 低频驱动
- `node scripts/test-electron-ui.js`（独立 profile）：**19 checks, 0 failed**（真实鼠标缩放 20%～107%、交互、拖动、复位、任务台）
- `node scripts/test-features-ui.js`：**45 checks, 0 failed**（设置中心 7 个分页、动效档位切换与省电时钟停止/恢复、计时胶囊/气泡/任务胶囊在 100% / 50% / 20% 缩放下堆叠不遮挡并自动归位、Agent 接入开关、通用 Agent 启动联动开关 / 自定义进程 / 状态、隐藏桌宠自动显示、专注计时与桌宠胶囊、健康测试告警、Hook 审批允许/拒绝/高风险二次确认、Token/CORS、AI 模式与手动流程、流式聊天与自动总结）
- 浏览器演示 `node scripts/e2e-browser.js`：**23 checks, 0 failed**
- `electron . --live-shot`：整屏截图中桌宠透明叠加、无黑底，窗口完整位于工作区内

## 设计参考（全网检索要点）
- 桌面宠物通用架构：单个小窗口透明置顶（不是每屏全屏覆盖层），`frame:false + transparent + alwaysOnTop + skipTaskbar + hasShadow:false`，透明区域 `setIgnoreMouseEvents(true,{forward:true})` + 渲染层命中测试；小窗口比全屏叠加层合成开销低很多。
  - [meowverlay](https://www.npmjs.com/package/meowverlay/v/0.1.4?activeTab=dependents)、[juliuscaezer/desktop-pets](https://github.com/juliuscaezer/desktop-pets)、[Electron 桌面宠物开发：透明窗口、点击穿透与托盘常驻](https://www.csdn.net/detail/webblog_76288408/161261)
- 内存与 Electron/Tauri 对比：Windows 上 Tauri+WebView2 进程模型不一定比 Electron 省内存，必须按进程统计；避免常驻隐藏窗口、合并 GPU/关闭硬件加速可显著降低占用。
  - [gemini-chan-antigravity-pet #34 性能实测](https://github.com/OrangeOrcaDraws/gemini-chan-antigravity-pet/issues/34)、[3MB 桌面壳实践](https://juejin.cn/post/7676784750747533350)
- AI 桌宠实时状态数据源：`~/.claude/sessions/<pid>.json` 会话注册表 + `~/.claude/projects/*/*.jsonl` transcript（`tool_use` / `tool_result` / `stop_reason` / usage），文件系统监听是 ground truth，hooks 只是低延迟增强；JSONL 用字节偏移增量 tail。
  - [claude-pet · how-he-knows](https://github.com/internetdialup/claude-pet/blob/main/docs/how-he-knows.md)、[agent-paperclip](https://github.com/fredruss/agent-paperclip)、[Claude Code Hooks reference](https://code.claude.com/docs/en/hooks)

## v2.1 新增：多 Agent 适配 / 审批提醒 / 多会话 / 角色皮肤

### 多 Agent 支持矩阵
| Agent | 接入方式 | 能力 |
|---|---|---|
| Claude Code / CC-GUI | 原生监听 `~/.claude/sessions` + `projects/*.jsonl`；可选 hooks/事件注入审批 | 全量：工具/Todo/子代理/Token/费用/审批（启发式 + /event 精确事件） |
| Codex CLI / 桌面版 | 原生监听 `~/.codex/sessions/**/*.jsonl`（`MOMO_CODEX_DIR` 可覆盖；桌面版 Store 路径可配置） | 容错解析用户消息/工具/命令/Token/费用/完成态 |
| WorkBuddy | 工作区活动探测（`~/WorkBuddy-cd/*/.workbuddy`）+ `POST /event` 桥接 | 低置信度活动探测；推荐脚本/插件用 `scripts/agent-report.js` 上报 |
| 豆包 | 随项目提供浏览器扩展 `extensions/doubao-bridge`（Chrome/Edge 加载已解压）+ `/event` | 网页端对话提问/回复/完成状态 |
| Antigravity | 探测本机 `%APPDATA%\Antigravity`/`~/.antigravity-ide` + `/event` 桥接（可写 VS Code 扩展/脚本调用 CLI） | 桥接事件全量能力 |
| 其他 | `POST /event` 统一事件协议 + `scripts/agent-report.js` | 任意 agentId |

接口：
- `POST /event`：统一事件（`session.started / prompt.submitted / agent.thinking / agent.replying / tool.started / tool.finished / tool.failed / todo.updated / subagent.started / subagent.finished / approval.requested / approval.resolved / input.waiting / turn.finished / error / session.ended / state`）
- `GET /sessions` 多会话列表；`GET /adapters` 各 Adapter 发现状态与本地路径；`GET /state?all=1` 全部状态
- CLI：`node scripts/agent-report.js --sessions`、`--adapters`、`--agent workbuddy --session wb-1 --type prompt.submitted --title "整理纪要"`、`--agent antigravity --session ag-1 --type approval.requested --title "允许运行 npm test"`
- 豆包扩展：`extensions/doubao-bridge` 目录下加载到浏览器即可（说明见其 README）

### 等待/审批提醒
- 来源：`/event` 的 `approval.requested / input.waiting` 精确事件；Claude 启发式（工具长时间无进展，低置信度，可用 `MOMO_APPROVAL_HEURISTIC_MS` 调整阈值默认 25s）
- 提醒：桌宠弹出橙色提醒条 + 气泡 + 独立提示音 + 托盘气泡通知；提醒期间桌宠状态为「等待确认/等待输入」
- 点击桌宠提醒条 / 托盘通知 / 工作台会话卡片，通过 `FocusService` 按 pid 或窗口标题匹配并聚焦对应 Agent 窗口；找不到时提示手动切换（不会替用户自动点允许）

### 多会话面板
- 工作台左栏列出全部活跃会话（Agent 图标/标签、状态、阶段、进度/步数、等待确认高亮），点击即可置顶/切换桌宠跟随的会话
- 托盘「跟随会话」菜单按所有 Agent 会话列出；桌宠顶部胶囊展示当前跟随会话，提醒条汇总等待审批数量

### 细粒度进度 / 费用
- Claude：支持 `TodoWrite`、`TaskCreate / TaskUpdate` 合并清单；`Task/Agent` 子代理运行/完成/失败状态；工具失败计数与错误摘要
- Token：累计输入/缓存读/缓存写/输出 token，并在工作台侧栏展示上下文 Token 趋势迷你柱状图
- 费用估算：读取 `%APPDATA%\momo-desktop-pet\model-pricing.json`（格式见 `config/model-pricing.example.json`）；未配置模型则明确显示「未配置模型单价」，不伪造金额

### 自定义角色与皮肤系统
- 内置 MOMO 已抽离为标准角色包：`characters/momo/manifest.json`，含 3 套皮肤：经典藏蓝、星夜霓虹、落日暖橙（主题色 + 地面进度环 + 台词）
- 用户角色目录：`%APPDATA%\momo-desktop-pet\characters/<id>/`（声明式 JSON，无脚本执行；校验 manifest、路径穿越、图片大小/格式）
- 工作台右上角「角色」按钮或托盘「角色与皮肤…」打开画廊：切换角色/皮肤、上传立绘创建自定义角色（PNG/JPEG/WebP ≤12MB，自动按 440×680 舞台底部居中适配并生成交互热区）、删除自定义角色；切换无需重启、保留位置和会话状态
- 角色包可声明 `sprite / facePatches / hitArea / dragAnchor / theme / lines / skins / engine`；无面部贴片的自定义角色自动隐藏五官补片层，仍可使用全部动作、粒子、音效

## v3：5 个 3D Q 版角色包与分层微动动作引擎

### 1. 新增 5 个内置角色（每个 3 套皮肤，共 15 套立绘）
| 角色 | 设定 | 皮肤 | 走路/待机 | 动作映射（dance / cheer / 其他） | 分层微动 rig |
| --- | --- | --- | --- | --- | --- |
| 桃桃 `taotao` | 扎双丸子头、拿桃子棒棒糖的 Q 版女孩 | 经典樱粉 / 薄荷夏日 / 星夜睡衣 | bouncyIdle / bouncyWork | twirl / heart | aura + sparkle |
| 阿澈 `ache` | 戴星星发夹、穿蓝白棒球外套的 Q 版男孩 | 晴空蓝 / 极光绿 / 冬夜红 | bouncyIdle / bouncyWork | skate / highfive | aura + sparkle |
| 云宝 `yunbao` | 奶白冰蓝、抱发光龙珠的小白龙 | 晴云白 / 星夜紫 / 樱花粉 | floatIdle / floatWork / floatSleep（飘浮） | float / roar，jump→float | aura + cloud + sparkle |
| 瑞瑞 `ruirui` | 珊瑚橙、火焰鬃毛与金铃的小麒麟 | 鎏金瑞火 / 青玉麒麟 / 月白银霜 | bouncyIdle / bouncyWork | trot / roar，jump→trot | aura + ring + sparkle |
| 奶糖 `naitang` | 奶橘白、戴蝴蝶结铃铛的小猫 | 奶糖橘 / 布偶蓝 / 黑糖芝麻 | bouncyIdle / bouncyWork | roll / stretch，pat→purr | aura + sparkle |

- 角色包位于 `characters/<id>/manifest.json` + `characters/<id>/skins/*.json`（沿用原有无脚本声明式结构，沿用 `deepMerge` 覆盖机制；`override.sprite.file` 实现真换装，主题色/地面进度环/台词/粒子配色随皮肤切换）。
- 立绘管线：`scripts/build-character-assets.py`（白底生成图 → 连通域泛洪抠图 + 羽化 + 去白边 + 去噪 → 裁切 → 2× 超采样适配 440×680 舞台 → 生成 512 头像），输出到 `characters/<id>/sprites/`。
- 角色包新增可选字段（全部经过白名单与范围校验，非法值自动过滤）：
  - `rig.layers`：分层微动图层，坐标按舞台像素（`x/y/w/h/z: back|front`），内置程序化形状 `aura / ring / cloud / sparkle / flame / halo`，也可用包内透明 PNG 图层（`file`）；每个图层可叠加微动 `auraFloat / cloudDrift / sparkleTwinkle / ringPulse / tailSway / wingFlap / earTwitch / maneFlow / hairSway / bellSwing / heartBeat`。
  - `motions.base`：角色基础循环（`idle / working / paused / sleep` → `bouncyIdle / bouncyWork / floatIdle / floatWork / floatSleep`），待机/工作/打盹时持续播放。
  - `motions.actions`：动作别名（`dance / cheer / jump / pat` 等 → `float / roar / trot / roll / stretch / twirl / heart / skate / purr / highfive`），并联动对应粒子（云朵/气泡/火苗/肉垫/花瓣/纸飞机等新形状）。
- 引擎（`src/pet/pet.js` + `pet.css`）：新增 `renderRig()` 渲染 rig 图层、基础循环切换、动作别名解析、10 个新动作关键帧与 8 种新粒子形状；`applyCharacter()` 按角色包 `sprite` 定位立绘，`roll`/`float` 等动作使用角色自身的旋转/浮动锚点。

## v2.7：桌宠动效系统回归与性能再平衡

> v2.6 为了降 CPU 把进度环、进度条流光、不确定进度扫描、审批条呼吸、工作徽章、状态过场和常驻呼吸全部静态化，桌宠变得过于单调。v2.7 用「统一低频 Motion Clock + 一次性动作队列 + 档位保护」把动效恢复回来，同时不再引入多个无限 CSS 动画/模糊/遮罩。

### 1. 动效系统
- **Motion Clock 统一帧时钟**：Electron 下常驻微动不再使用各自独立的 CSS 无限动画，而由 `src/pet/pet.js` 的单一计时器统一驱动；同一 tick 内批量写入 `transform/opacity`：
  - 标准档：空闲约 150ms（6.7fps）、工作/等待约 125ms（8fps）、暂停/错误/睡眠约 180ms、灵动档 100ms。
  - 只动画位移/透明度/描边偏移，不做 `scale/rotate` 立绘缩放（实测会让整张 3D 立绘每帧重新栅格化，CPU 约多 15%）。
  - 打开右键菜单、聊天面板、内嵌工作台、拖拽/缩放、文档隐藏时自动暂停时钟，关闭后立即恢复。
  - **自动状态反馈改为逐帧位移**：阶段切换、新任务、暂停/继续、等待确认、出错、里程碑等自动反应在 Electron 下用 6~10fps 的 `translate` 逐帧（`playSteppedAction`）代替 60fps CSS 关键帧与自动粒子，避免每 6 秒的阶段反馈把单核拉高；用户主动点击、右键菜单互动和完成庆祝仍使用完整 CSS 动作与短粒子。
- **一次性动作队列（reaction）**：优先级 `用户交互 > 完成/错误/审批提醒 > 新任务 > 阶段变化 > 进度里程碑`，带时限与限频（阶段变化 ≥6s、完成每任务一次），不排队堆积。
- **进度动效恢复**：
  - 顶部胶囊：进度变化时宽度 280ms 过渡、单次扫光（WAAPI `translateX`）、百分比弹跳、阶段文案上滑淡入；不确定进度条由时钟低频来回扫描；状态点恢复呼吸；25%/50%/75% 触发一次里程碑轻反馈（点头 + 2 个星星，不弹气泡）。
  - 脚下进度环改用**轻量 SVG 椭圆描边**（`stroke-dasharray/dashoffset`），彻底移除旧 `conic-gradient + radial mask + drop-shadow`；确定进度只在变化时更新偏移，不确定进度由时钟扫描弧表示，暂停变琥珀色，完成走满并弹一下，错误变红；空闲/睡眠/紧凑模式/拖拽时隐藏。
- **专注胶囊与顶部悬浮层统一排版**：专注胶囊新增 20px SVG 环形进度（按 10 秒粒度随胶囊文本刷新），专注运行中图标轻微起伏；顶部 UI 按「任务/空闲胶囊 → 审批条 → 气泡 → 计时胶囊」统一计算各层反比缩放后的实际视觉高度并纵向堆叠，气泡、计时胶囊同样参与 `--pet-ui-inv` 反比缩放，小比例（如 50%）下文字仍可读。堆叠会明显压到桌宠或处于紧凑模式（<35%）时整体自动上移到桌宠上方，保证 20%～100% 缩放下任务胶囊、进度气泡、计时胶囊互不遮挡且不盖住桌宠；气泡淡出后再平滑回到任务胶囊下方。
- **状态与角色动效恢复**：空闲/工作/暂停/睡眠位移呼吸；工作 3 个任务小徽章与状态点脉冲；等待确认时审批条轻微缩放呼吸 + 图标摆动（不再用 `box-shadow` 脉冲）；新任务/阶段变化/等待确认/继续/暂停/出错使用逐帧位移动作 + 表情切换；完成时约 0.82 秒逐帧庆祝 + 4 片短彩带 + 2 颗星（彩带时长在 Electron 下缩短到约 0.7~1.0 秒）；自定义角色 rig 图层（aura/cloud/sparkle/ring/tail/wing/ear/mane/hair/bell/heartBeat）由同一时钟驱动。
- **高开销项仍保持禁用**：`backdrop-filter`、`filter`（drop-shadow/blur）、角色轮廓 mask `sheen`、动画化 `box-shadow`、无限 `background-position` 流光、进度环 mask 均不恢复；眨眼/气泡/进度条/悬停倾斜等高频过渡在 Electron 下仍关闭，气泡与提示保留一次性显隐过渡。
- **动效档位**：设置 → 通用 → **桌宠动效**：`省电 eco`（停止常驻时钟，只保留状态切换反馈与进度变化，不确定进度条静态居中）/ `标准 standard`（默认推荐）/ `灵动 lively`（更快时钟、更大位移幅度），持久化为 `general.motionMode`，即时生效。
- **自动降档**：主进程每 5 秒用 `app.getAppMetrics()` 采样桌宠渲染进程 CPU；`percentCPUUsage` 为整机总 CPU 百分比（经忙循环校准），标准档连续 3 次 ≥1.8%（灵动 ≥2.6%）自动切省电，连续 6 次 ≤阈值 45% 后恢复；隐藏窗口/省电档不采样。阈值在 12 线程机器上约等于 22%（标准）/31%（灵动）单核。

### 2. 实测（Windows 10、12 线程移动端处理器、默认 `softwareinproc`）
| 场景 | 整机 CPU 平均（占全部核心） | 折算单核占比（约） | 私有内存 |
|---|---:|---:|---:|
| 省电档·空闲 | 0.28% | 3.4% | 143MB |
| 标准档·空闲 | 0.81% | 9.7% | 147MB |
| 标准档·工作进行中（确定进度） | 1.54% | 18.5% | 147MB |
| 标准档·工作进行中（不确定进度） | 1.39% | 16.7% | 150MB |
| 标准档·等待确认（审批条） | 0.66% | 7.9% | 149MB |
| 标准档·完成庆祝（含 1 秒短庆祝） | 约 1.6%~1.7%（庆祝瞬间单秒峰值约 4.4%） | 约 19%~20%（峰值约 53%） | 157–161MB |

- 与 v2.6 全静态相比，标准档增加约 0.5%（空闲）/1.2%（工作）整机 CPU，代价可控；相比最初带动画版本等待确认 50%~60% 单核已显著下降。
- 为控制自动反馈峰值，阶段/审批/暂停/完成等自动动作已改为逐帧位移并取消自动粒子；用户主动互动（点击/菜单/聊天）仍保留完整动作与粒子。
- 仅桌宠常驻（含交互/音效后）冒烟私有内存约 **180–190MB**，未超过 260MB 阈值。
- 若希望进一步降低 CPU：可选省电档，或设置 `MOMO_MEM_MODE=inproc`（CPU 约再降 15%~25%，私有内存显著上升）；`softwareinproc` 保持默认以低内存优先。
- 测试：`test-features.js` **135**（新增 motionMode 校验/持久化）、`test-features-ui.js` **45**（新增设置页动效档位、省电停止/标准恢复时钟、计时胶囊与进度气泡在 100%/50%/20% 缩放下避让/归位）、smoke **38**、electron-ui **19**、watcher **28**、agent-hub、characters、浏览器 e2e **23** 全部通过。

## v2.6：桌宠性能与面板流畅度优化

> 实测环境：Windows 10、默认 `softwareinproc` 软件合成；以下为单进程树 CPU 占「一个逻辑核心」的百分比（整机多核占比更低）。
> 注：v2.6 是关闭全部常驻动效后的低功耗静态基线；v2.7 恢复了动效并改用 Electron `app.getAppMetrics()` 整机口径重测，二者不可直接横向比较。需要 v2.6 级别的静态占用时选择「省电」动效档即可。

### 1. 根因与优化前后
| 场景 | 优化前 | 优化后 |
|---|---|---|
| 桌宠可见·空闲 | 约 9%~18%（眨眼/提示淡出时出现 30%~100% 尖峰） | 约 0.5%~1.5%，眨眼约 1.3% |
| 桌宠可见·工作态 | 约 11%~33% | 约 1%~3% |
| 真实跟踪 Claude 会话·等待确认（审批条显示） | 约 50%~60% | 约 2.8% |
| 打开展示实时工作台 | 约 12.8% | 约 0.9% |
| 打开设置弹窗 | 约 6.7% | 约 1.6% |
| 常驻内存（仅桌宠，私有） | 约 180MB | 基本不变（约 180MB） |

### 2. 渲染层：去掉透明窗口的高开销合成
- **关闭 `backdrop-filter` 与大面积 `filter`**：透明窗口下每个模糊层都会随任意背景变化重新离屏模糊；Electron 下统一关闭 `backdrop-filter`，移除角色/地面/粒子的 `drop-shadow`、`blur` 等滤镜。
- **移除遮罩层与高开销装饰**：隐藏 `sheen`（角色轮廓 mask 高光）与 `floor-ring`（锥形进度环 + radial mask）。实测仅眨眼触发这些遮罩层重绘就会造成整窗重新栅格化；进度改由头顶胶囊显示。
- **暂停常驻动画**：基础呼吸 / rig 微动改为仅在悬停、睡眠或动作播放时运行；`mote`、进度条闪动、直播点脉冲、不确定进度条、审批条脉冲等循环动画在 Electron 下改为静态；文档隐藏（最小化/隐藏到托盘）时暂停全部 CSS 动画。
- **关闭高频 DOM 过渡**：眨眼、气泡、提示、进度条、悬停倾斜等过渡在 Electron 下瞬时切换，避免每帧重绘整个透明窗口；自动阶段切换不再播放粒子/动作/气泡，启发式低置信度等待不再反复弹气泡；工作期自动播报关闭；完成庆祝保留文案与表情但去掉长动画与大量粒子。
- **减少无效状态渲染**：桌宠按「可见字段签名」跳过重复渲染（耗时、日志、Token 等不影响桌宠显示的变化不再触发 DOM 写入）；状态类、基础动作类、进度变量仅在变化时更新，避免动画被反复重启；指针倾斜只在悬停桌宠本体时经 `requestAnimationFrame` 节流并缓存布局。
- 保留 `MOMO_MEM_MODE=softwareinproc` 为默认（内存最低）；`inproc`（硬件加速 + 进程内 GPU）、`gpu`、`software` 可自行切换对比。v2.7 实测（Electron `app.getAppMetrics`）：`inproc` 的 CPU 比 `softwareinproc` 约低 15%~25%，但私有内存明显更高（空闲约 220MB，交互后可达 400MB 左右），因此默认仍用 `softwareinproc`，仅建议高刷新/大屏或希望进一步降低动画 CPU 时切换。

### 3. 主进程与后台采样
- **Agent 进程探测门控**：桌宠可见时主进程完全跳过 Agent 进程/命令行扫描；隐藏后先重建基线再检测新打开的 Agent。后台监听进程（`agent-watch.js`）在桌宠 `/health` 可达时跳过进程扫描，每 5 秒只做一次本地健康探测；桌宠关闭时才监听并自动拉起。命令行扫描间隔 15s → 45s，且没有 node/python/bun 等运行时进程时跳过 PowerShell。
- **系统监控**：后台告警采样 1s → 3s，任务台打开 2s（原 1s）；温度探测延后 8 秒启动，避免开屏卡顿，有传感器时 30s 一次（原 5s）、无传感器 5 分钟一次（原 60s）；CPU 型号/频率只读取一次。
- **轮询与事件**：
  - `ClaudeWatcher` 改为自适应轮询：工作中 500ms、完成/暂停 1s、空闲 1.5s；状态/会话仅在变化时发送，活跃态最多每秒一次，空闲不再每秒重复推送。
  - `CodexAdapter` 文件扫描缓存按活跃度自适应（1.5s/4s，目录不存在 10s），仅在活跃时保持 1.5s 心跳；`WorkBuddyAdapter` 轮询 5s、扫描缓存 8s、Markdown 标题按 mtime 缓存，仅变化时发送。
  - `AgentHub` 按 `agents.*.enabled` 真正停止/重启对应 Adapter 的轮询定时器（关闭的 Agent 不再读文件/扫描工作区）。
  - CC Switch 自动探测：手动/关闭模式不再定时探测；自动模式定时器 10s → 30s。
- **专注计时**：桌宠胶囊倒计时按 10 秒粒度刷新（原每秒），任务台仍实时显示秒级倒计时；展开右键面板时强制刷新准确时间。热键/点击控制即时更新。
- **任务台**：系统健康卡片约 2 秒刷新一次并跳过无变化的 DOM 写入；关闭标题栏/卡片的大面积模糊与投影滤镜；装饰星光/脉冲点与核心 CPU 柱状条过渡在 Electron 下改为静态。

### 4. 测试
- `test-features.js` 新增后台监听健康门控（桌宠运行中不扫描、关闭后基线、新 Agent 拉起）等断言，共 **133 passed**；其余回归（feature-ui 38、electron-ui 19、smoke 38、agent-hub、characters、watcher 28、浏览器 e2e 23）全部通过。

## v2.4：Agent 启动联动泛化（适用于所有 Agent）

- **内置识别范围扩大**（`electron/agent-processes.js`）：从 5 类扩展到 22 类常见 Agent 应用 / CLI，包括 Claude（Claude Code / CC-GUI）、Codex、WorkBuddy、Antigravity、豆包、Cursor、Windsurf、Trae、Kiro、Qoder、文心快码 Comate、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Aider、Goose、Cline、Roo Code、GitHub Copilot CLI、Augment、Zed。
- **CLI Agent 按命令行识别**：Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Aider 等经常通过 `node.exe` / `python.exe` / `bun.exe` 启动，仅看进程名无法发现；现在会节流扫描这些运行时进程的命令行，按包名 / 脚本路径识别（PowerShell CIM，失败回退 `wmic`；仅检查运行时进程，不会把 shell 命令文本误判为 Agent）。首次扫描后每 45 秒或发现新的 node/python 运行时进程时刷新（无运行时进程时跳过扫描；桌宠运行中后台监听不再重复扫描）。
- **自定义 Agent 进程规则（对所有 Agent 通用）**：「设置 → 通用 → Agent 启动联动」新增「自定义 Agent 进程名」，支持逗号 / 换行分隔、`*` / `?` 通配符（如 `my-agent`、`*my-cli*`、`qoder*`）；同时匹配进程名与运行时命令行，保存为 `general.agentWatchCustom`。裸通配符（`*`、`*.exe`）会被拒绝，避免误触发。
- **通用自动拉起命令**：`node electron/hook-bridge.js --ensure-pet --agent <id>` 对任意 Agent 通用（MOMO 未运行则拉起，已运行则跳过），可放进任意 Agent 的自定义启动脚本；`SessionStart` / `session_start` 事件与 Claude Hook 均可调用。Claude Code / CC-GUI 的原生 SessionStart Hook 仍是可选增强，不再作为自动拉起的唯一方式。
- **设置与状态泛化**：状态接口新增 `supportedAgents`、`customProcesses`、`detectedAgentLabels`、`genericEnsureCommand`；通用页显示「内置识别 N 类 Agent」、自定义进程数与检测到的 Agent 显示名，并说明后台监听 / 事件桥接 / 通用拉起命令适用于全部 Agent；「Agent 接入」与「通知与审批」文案同步更新。后台监听进程（`agent-watch.js`）每次轮询都会读取最新的自定义进程列表与内置规则，切换后无需重启。
- 其他 Agent 通过 `POST /event` 上报任意 `agentId` 时，会话新出现或进入工作/等待状态同样会触发桌宠自动显示。

## v2.3 优化：设置界面流畅度 / CC Switch 自动连接 / 多 Agent 设置

### 1. 设置界面卡顿优化
- **移除重开销模糊**：软件渲染模式下全屏 `backdrop-filter: blur()` 合成开销很大，设置弹窗遮罩改为纯半透明背景；弹窗打开时暂停页面背景动画。
- **后台暂停重绘**：设置弹窗打开期间，实时任务状态、系统健康、专注计时、审批列表、AI 总结等更新只缓存状态、不重绘背后 DOM；关闭弹窗后一次性补绘。
- **消除设置页重复渲染**：设置变更不再触发整页重复渲染；AI 设置仅在保存后刷新一次；主进程只广播实际发生变化的设置分区（通用 / 审批 / AI / Agent / 告警 / 专注 / 安全），避免每次修改都重推 focus/alerts/AI/state。
- 实测本机打开设置约 0.3s，分页切换约 0.1–0.2s，连续修改不再卡顿。

### 2. CC Switch 自动连接（AI 助手）
- 新增 `electron/ai/cc-switch.js`：自动检测本机 CC Switch（`~/.cc-switch/cc-switch.db`、`live-state.json`、`settings.json`、桌面应用目录）。
- 读取 CC Switch 接管后的本地代理配置：
  - 优先解析 `~/.claude/settings.json` 的 `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / 默认模型别名与显示名；
  - 其次解析 `~/.codex/config.toml` 的本地 `base_url`；
  - 再次尝试从 CC Switch SQLite 读取代理端口与当前供应商名，最后回退默认端口 `15721`；
  - TCP 探测本地代理是否可达。
- 可达时 **无需手动填写 API Key / Base URL / 模型**：AI 助手自动以 Anthropic 兼容协议连接本地代理（例如本机识别为 `CC Switch · DeepSeek · deepseek-flash`，`http://127.0.0.1:15721`，模型别名 `claude-sonnet-5` 由 CC Switch 自动映射到当前供应商模型），桌宠聊天与任务总结直接可用；在 CC Switch 切换供应商后会自动跟随（每 10 秒后台刷新 + 打开设置/调用前刷新 + 「重新检测」）。
- 未检测到或本地代理未运行时，自动回退到原来的手动配置（OpenAI 兼容 / Anthropic / 本地 Ollama），手动配置与加密 Key 逻辑保持不变。
- AI 设置页新增「AI 连接方式」：`自动连接（优先 CC Switch，没有时用手动配置）` / `仅使用手动配置` / `关闭 AI 助手`，并显示 CC Switch 状态卡片（已连接 / 未运行 / 未安装、提供方与模型、本地代理地址、重新检测按钮）；手动配置区明确标注为备用。
- 每日调用上限默认调整为 100 次（可配置）；测试连接不计入额度。
- 测试隔离：`--smoke` 或 `MOMO_CCSWITCH_DISABLE=1` 时关闭自动探测，自动化测试不调用真实代理；`MOMO_CCSWITCH_URL` / `TOKEN` / `MODEL` 可显式指定代理。

### 3. 多 Agent 适配（不再只针对 Claude）
- 设置中心新增 **「Agent 接入」** 分页：展示 Claude Code / CC-GUI、Codex、WorkBuddy、Antigravity、豆包、通用桥接的接入状态、本地路径、能力标签与说明；每个 Agent 可独立开关「在桌宠与工作台中显示」和「等待确认时提醒我」；支持重新检测。
- `settings.agents` 配置持久化；`AgentHub` 按开关过滤会话与事件，主进程按通知开关决定是否弹出审批/输入提醒；关闭显示后对应 Agent 会话不再出现在桌宠与工作台。
- 审批说明与设置适配全部 Agent：原生 PermissionRequest Hook 仍由 Claude Code / CC-GUI 使用，Codex / WorkBuddy / 豆包 / Antigravity 等通过统一 `/event`（`approval.requested / approval.resolved` 等）发送等待确认；超时、风险分级与高风险二次确认对所有 Agent 生效。设置页内附 `agent-report.js` 桥接示例。
- UI 文案与默认提示从 Claude 专用改为当前 Agent 动态名称：桌宠空闲/完成提示、聊天本地应答、工作台空闲标题、文档/日志空状态、来源说明等；Claude 会话出现时仍显示 Claude，其他 Agent 显示各自 `agentLabel`（如 Codex、WorkBuddy、豆包、Antigravity）。
- 托盘状态与提示、API 帮助文案同步泛化，新增 Agent 工具无需改设置结构即可通过桥接接入。

## v2.2 新增：审批闭环 / AI 对话与总结 / 专注计时 / 健康告警 / 设置中心

### 1. 桌宠内审批闭环
- **Hook 联动**：工作台「设置 → 通知与审批」→「一键安装审批联动」，向 `~/.claude/settings.json` 的 `hooks.PermissionRequest` 添加 MOMO 的 `electron/hook-bridge.js` 调用（安装前自动备份 `settings.json.momo-backup-*`，卸载只移除 MOMO 条目）。Claude 请求权限时，Hook 携带本机 Token 长轮询 `POST /approval/request`，把用户在桌宠上的决定转换为 `allow / deny` 返回给 Claude。
- **桌宠审批卡片**：等待确认时显示 Agent、工具/命令摘要、允许 / 拒绝 / 打开原窗口；`Bash` 危险命令（`rm -rf`、格式化、注册表、关机、强制推送、远程脚本执行、提权等）标记「高风险」，允许需要 3 秒内二次点击确认；设置中可将高风险策略改为「只允许回原窗口处理」。输入类等待保留跳原窗口并提示。
- **工作台审批中心**：顶部列出待处理请求（完整 JSON 输入、风险原因、工作目录、过期倒计时），支持允许 / 拒绝 / 打开原窗口，并保留最近审批记录（`approvals-log.json`，最多 200 条）。
- **超时与兜底**：默认 25 秒未操作自动过期，Hook 返回 `ask` 交回原窗口原生确认，桌宠提示「已超时」；无 Hook 时继续使用启发式提醒（设置项可调阈值）。`/event approval.requested/resolved` 仍兼容。
- **安全**：`/approval/request` 与 `/approval/decision` 必须携带 `bridge-token.txt` 中的 Token（`X-Momo-Token`，48 位随机十六进制，可在设置中查看/重置）；决策也可通过桌面窗口 IPC 完成。移除因审批事件临时创建的占位会话，避免结束后残留「等待确认」。
- 风险分级：`low`（读取/搜索/网页）、`medium`（编辑/Bash/子代理/MCP）、`high`（危险命令）。

### 2. 真实 AI 对话与完成总结
- **Provider**：支持 OpenAI 兼容协议（OpenAI / DeepSeek / 通义 / Kimi / OpenRouter / Ollama / LM Studio，`POST {baseUrl}/chat/completions`）与 Anthropic Messages API（`POST {baseUrl}/v1/messages`）。
- **配置与安全**：设置中心「AI 助手」填写服务商、Base URL、模型、API Key、温度、最大输出、上下文范围、每日调用上限与角色设定。API Key 使用 Electron `safeStorage` 加密保存到 `ai-secret.json`（不可用时降级并明确标注），界面只显示尾号、不回显明文；本地地址（localhost/127.0.0.1）允许不填 Key（如 Ollama）。
- **桌宠聊天**：配置并启用后，右键「聊聊天」切换为流式 AI 回复（逐字显示、可点停止），自动带上当前任务状态/日志/最终回复摘要（按设置范围裁剪，内容作为只读数据）；未配置/未开启时仍使用原有本地脚本应答，不破坏离线体验。聊天记录保存为 `chat-history.json`（每会话最多 50 条）。
- **完成总结**：任务进入「已完成」时（含 Agent 真实完成与 `/task` 手动完成）按 `sessionKey|startedAt|completedAt` 幂等触发；模型返回结构化 JSON（headline / summary / changes / decisions / risks / followUps），工作台「AI 任务总结」卡片展示并支持复制、重新生成；解析失败降级为纯文本；缓存到 `summaries.json`（最多 100 条）。
- **成本控制**：记录每日调用次数与 Token 用量（`ai-usage.json`），超过每日上限返回明确提示；测试连接不计入调用额度。Watcher 新增保存最终回复全文（`finalReplyText`，最长 4000 字）供总结使用。

### 3. 专注计时与健康告警
- **番茄钟**：主进程 `FocusTimer` 持久化计时（默认 25/5/15 分钟、4 轮长休），支持开始/暂停/继续/跳过/重置与模式切换；到点自动进入休息（可配置是否自动开始），触发桌宠气泡/动作/提示音 + 托盘通知；记录每日专注分钟、番茄数、休息次数与最近 7 天柱状图（`focus-state.json`）。
- **跟随工作状态**：检测到 Agent 开始工作自动开始专注，连续空闲 5 分钟自动暂停，再次工作自动恢复；可关闭。支持久坐提醒与护眼提醒（分钟数可设，0 为关闭）。
- **桌宠与工作台**：桌宠顶部焦点胶囊显示倒计时并可点击暂停/继续；右键菜单增加专注控制；工作台右栏专注卡片显示大号倒计时、模式切换、今日统计与 7 天趋势；托盘菜单可控制。
- **健康主动告警**：`AlertCenter` 规则引擎按「阈值 + 持续时间 + 迟滞恢复 + 冷却 + 免打扰」判断 CPU、内存、温度、磁盘；显示桌宠气泡/提示音/托盘通知/工作台健康卡片告警条，支持「稍后提醒」「知道了」与设置页测试告警。启用告警后系统监控后台以 3 秒间隔常驻采样（任务台打开时 1 秒），温度不可用自动跳过；恢复阈值：CPU<70%、内存<82%、温度<78°C、磁盘<88%。
- 接口：`GET /focus`、`GET /alerts`、`GET /approvals`；IPC `focus:*`、`alerts:*`、`approval:*`。

### 4. 设置中心
- 工作台右上角「设置」/ 托盘「设置…」/ 桌宠右键「设置」打开（复用工作台弹窗，不新增常驻窗口），统一保存到 `%APPDATA%\momo-desktop-pet\settings.json`（字段级校验、原子写入、每页可恢复默认）。
- 分类：通用（开机自启、启动显示、始终置顶、提示音与音量、复位位置）、通知与审批（Hook 安装/卸载状态与备份、超时、启发式阈值、高风险策略、审批历史）、AI 助手（模型配置/密钥/测试连接/自动总结/上下文/上限/用量/清空）、健康告警（开关、通知、冷却、稍后提醒、免打扰、阈值规则与测试）、专注计时（时长/轮数/自动开始/跟随工作/久坐/护眼）、高级与隐私（桥接端口、CORS 限制、Token 复制/重置、恢复默认）。
- 本地桥接安全加固：默认限制 CORS 到本机页面、`file://`、浏览器扩展与豆包域名；`/approval/*` 写入需要 Token。可用 `MOMO_USER_DATA` 环境变量指定独立用户目录（自动化测试使用）。
- 修复：告警测试通知不再被真实采样立即清除；审批占位会话在允许/拒绝/超时后清理；设置变更实时同步到桌宠（声音、置顶、AI 状态）。

## 使用提示
- 若同时运行多个 Claude 会话，默认跟随「最近更新最频繁的活跃会话」；可指定：
  ```bash
  curl -X POST http://127.0.0.1:47321/select-session -H "Content-Type: application/json" -d "{\"sessionId\":\"<session-id>\"}"
  ```
- **Agent 启动联动（适用于所有 Agent）**：桌宠被隐藏到托盘时，检测到任意已支持或自定义的 Agent 打开或开始新任务会自动重新显示；Windows 下会注册登录后台监听脚本（`Startup\MOMO-Agent-Watcher.vbs`），桌宠未运行时打开任意 Agent 会自动拉起。内置 22 类 Agent（Claude / CC-GUI / Codex / WorkBuddy / Antigravity / 豆包 / Cursor / Windsurf / Trae / Kiro / Qoder / Comate / Gemini CLI / Qwen Code / Kimi CLI / OpenCode / Aider / Goose / Cline / Roo Code / GitHub Copilot CLI / Augment / Zed），也支持 node / python / bun 类 CLI 命令行识别；未覆盖的 Agent 可在「设置 → 通用 → Agent 启动联动」填写自定义进程名或通配符。Claude Code / CC-GUI 还可在「通知与审批」安装 SessionStart Hook 在打开会话时立即拉起；任意 Agent 的启动脚本都可调用通用命令 `node electron/hook-bridge.js --ensure-pet --agent <id>`。
- AI 自动连接：本机安装并启动 CC Switch 并开启本地代理后，MOMO 会自动识别并连接当前供应商，无需手动填写 API Key；也可在「设置 → AI 助手」切换为手动配置或关闭。
- 右键菜单：置顶开关、静音、设置、专注计时控制、角色皮肤快速切换、退出；系统托盘：显示/隐藏、打开实时工作台、角色与皮肤、设置、专注计时、跟随会话、审批/告警快捷操作、放回右下角、恢复默认大小、退出。
- 审批联动：工作台右上角「设置」→「通知与审批」→「一键安装审批联动」即可让 Claude 的权限请求直接出现在桌宠上；卸载会把 `~/.claude/settings.json` 恢复到不含 MOMO 条目的状态（安装前已留备份）。
- AI 助手：工作台「设置」→「AI 助手」填写服务商/Base URL/模型/API Key（Ollama 等本地地址可不填 Key）并勾选「启用 AI 助手」；需要自动总结时再勾选「完成后自动生成任务总结」。
- 浏览器演示模式（`npm run preview`）保留本地演示任务引擎，方便没有 Electron/Claude 会话时预览交互与测试 UI。
