# MOMO 桌宠 · 「工作手账」功能设计方案

> 实施状态：P0 + P1 已落地（`electron/journal/*`、任务台「工作手账」视图、设置页、桌宠入口 / 小记 / 每日小结、导出、AI 复盘、本地桥只读接口；单测 `scripts/test-journal.js` 151 项、UI / Electron 集成测试 `scripts/test-journal-ui.js` 46 项）。P2（CLI、自包含 HTML 报告、摩擦点洞察、审批等待拆分、`/event` 统计扩展）与 Codex 真实样本口径校准待后续迭代。实现细节与本设计不一致处，以代码与测试为准。
> 目标版本：v3.2 / v3.3（分阶段落地）
> 关联文档：[架构说明](ARCHITECTURE.md) · [隐私说明](PRIVACY.md) · [路线图](ROADMAP.md)

## 目录

1. [背景与目标](#1-背景与目标)
2. [调研：同类方案与可借鉴设计](#2-调研同类方案与可借鉴设计)
3. [产品定位与命名](#3-产品定位与命名)
4. [用户场景](#4-用户场景)
5. [信息架构与界面设计](#5-信息架构与界面设计)
6. [数据来源与采集](#6-数据来源与采集)
7. [指标体系与口径定义](#7-指标体系与口径定义)
8. [关键算法](#8-关键算法)
9. [技术架构](#9-技术架构)
10. [存储与数据模型](#10-存储与数据模型)
11. [接口设计](#11-接口设计)
12. [隐私、安全与合规](#12-隐私安全与合规)
13. [边界情况与容错](#13-边界情况与容错)
14. [分阶段实施计划](#14-分阶段实施计划)
15. [文件改动清单](#15-文件改动清单)
16. [测试计划](#16-测试计划)
17. [风险与备选方案](#17-风险与备选方案)
18. [待确认决策](#18-待确认决策)
19. [参考资料](#19-参考资料)

---

## 1. 背景与目标

MOMO 桌宠目前已经能**实时**回答「Agent 现在在做什么」：`claude-watcher` 与 `agent-hub` 只读监听 Claude / Codex / WorkBuddy 等会话，把进度、阶段、Token 与费用估算推到桌宠头顶胶囊和任务台。但它**不回答过去**：

- 我今天 / 这周 / 这个月都让 Agent 问了哪些问题？
- Agent 实际做了哪些工作（改了哪些文件、跑了哪些命令、完成了哪些待办）？
- 花了多少时间——其中多少是 Agent 在干活，多少是在等我？
- 烧了多少 Token、缓存省了多少、按本地单价折合多少钱？

`claude-watcher` 只在内存里保留**当前活跃会话**的尾部状态（512 KB 尾读），重启即失、历史不看；`momo-desktop-state.json` 也只持久化当前状态。

**本功能目标**：在 MOMO 中新增「工作手账（Work Journal）」，对用户本机 Agent 会话做**本地、只读、增量**的整理与统计，把「提问 / 工作 / 时间 / Token」四件事以手账的形式沉淀下来，并与桌宠人设和现有任务台自然融合。

**设计原则**（延续项目既有原则）：

| 原则 | 含义 |
|---|---|
| 本地优先、零遥测 | 索引只写 `<userData>/journal/`，不新增任何网络请求；AI 复盘仅在用户点击时复用已配置的模型 |
| 只读不侵入 | 不修改 `~/.claude`、`~/.codex`、`~/WorkBuddy-cd` 中的任何文件 |
| 零新依赖 | 不引入 SQLite / 图表库；沿用 Node 内置模块 + 纯 SVG/CSS 图表（任务台 CSP 为 `script-src 'self'`） |
| 数字可解释 | 每个指标有明确口径与公式，界面可查；拿不到就显示「未知」，绝不编造费用或完成状态 |
| 桌宠是「搭子」不是「监控」 | 主界面放在任务台；桌宠只负责入口与一句轻量手账小记，不喧宾夺主 |

---

## 2. 调研：同类方案与可借鉴设计

### 2.1 同类产品横向对比

| 方案 | 形态 | 核心能力 | 可借鉴 | 不照搬 |
|---|---|---|---|---|
| **ccusage** | CLI | 读 `~/.claude/projects` JSONL，按日 / 月 / 会话 / 5 小时计费窗口统计 input / output / cache create / cache read 与费用；支持 `--json`、`--prompts`、多 Agent；未定价模型用 `missingPricing` 显式标出 | Token 四分类、按会话聚合、实时计费窗口、缺失单价不伪造 | 纯表格、无「提问—工作」叙事；5 小时计费窗口与 MOMO 的成本视角不同 |
| **Claude Code `/insights`** | 内置命令 | 分析本机最近最多 200 个会话，输出交互式 HTML：会话数、消息数、工作时长、代码改动、Token/费用、每日活跃、工具分布、项目领域、交互风格、摩擦点与改进建议；本地分析，用 Haiku 做 facet 抽取并按会话缓存；生成本身消耗 Token | 「统计面板 + 叙事复盘」双层结构；按会话缓存 facet；过滤过短会话；复盘要落到「建议」 | 必须调用云端模型、只看最近会话、不展示原始提问清单 |
| **wlog** | Go 单二进制 + 内嵌 Web UI | 实时会话、会话表（开始时间 / 费用 / 时长 / 工具接受率 / Token / 模型）、每日花费热力图、累计花费、缓存命中率、工具决策统计、单会话时间线（prompt → api_request → tool call → 决策 → 结果） | 单会话瀑布时间线；「先总览再下钻」的信息层级；克制的数字排版 | 面向重度开发者，信息密度过高 |
| **OpenTab** | Python 浏览器 | 月 → 日 → 项目 → 会话 → 子代理 → 轮次逐层下钻；区分「有效工作」与「等待下一句提问的空闲」；Token 经济性（数量占比 vs 费用占比）；自包含 HTML 报告 | **有效工作时长与空闲时间分离**；子代理归并；自包含报告导出 | Python 运行时依赖 |
| **Claudon** | Python 静态 HTML | 时间去向（模型 / 工具 / 审批等待 / 空闲，按任务、轮次、子代理）；按任务展示「一条人类提问 → 完成」的时间线；工具错误 / 拒绝 / 最慢调用；`--redact` 分享脱敏 | **「任务 = 一条人类提问到完成」的轮次模型**；工具耗时统计；脱敏导出 | 静态离线报告，无实时与桌宠联动 |
| **coding-agent-visualizer** | Web 仪表盘 | 执行图、瀑布、Token 费用火焰图、文件热力图、会话对比、全文检索、实时 tail | 文件级「做了哪些工作」的呈现；跨工具统一模型 | 体量大、含 LLM 调用 |
| **unfirehose / planofplan** 等 | Web / npm | 多 Agent 归一化；按 `message.id + requestId` 去重 Claude 用量；Codex 累计 Token 取非负增量；无单价不伪造费用；按天 × 小时热力图 | **去重与累计差分的工程细节**；星期 × 小时活跃热区 | SQLite 依赖 |
| **Grafana + OpenTelemetry** | 可观测性 | 以 span 描述 agent 任务，用户 prompt 默认不采集（opt-in） | 隐私默认值思路：提问正文属于敏感数据 | 需要外部服务，违背零遥测 |

### 2.2 调研结论（直接影响本方案的设计点）

1. **双层结构最有效**：上层是「总览 KPI + 趋势 + 清单」，下层是「单会话 / 单轮次时间线」。用户先看「这周干了什么」，再下钻到「那一次提问到底怎么做的」。
2. **「时间」必须拆开算**：任务跨度（wall-clock）≠ 有效工作时长。行业通行做法是把「模型思考/生成 + 工具执行」算作有效工作，把「等用户下一句 / 长时间空闲」算作等待，两者分开展示。
3. **「任务 / 轮次」是核心原子**：一条真实用户提问开启一个轮次（Turn），它天然把提问、工具步骤、Token、耗时、结果串在一起，是「提问 + 工作 + 时间 + Token」四个诉求的交汇点。
4. **Token 去重和缺失单价是两大坑**：Claude transcript 中同一次 API 响应会在多个 `assistant` 条目里重复携带 `usage`，必须按 `requestRef || message.id` 去重；Codex 的 `token_count` 是累计值，必须取增量；没有单价或没有数据的模型明确标记，不伪造费用（`pricing.js` 已坚持此原则）。
5. **复盘分两档**：零成本的「模板小结」永远可用；可选的「AI 复盘」只在用户点击时调用，并明确告知将发送什么内容。
6. **无头核心**：统计核心应只依赖 Node 内置模块（像 `paths.js` 一样），这样单测、CLI（`momo-pet journal`）、演示模式都能复用同一套逻辑。

---

## 3. 产品定位与命名

- **功能名**：**工作手账**（英文：**Work Journal**），模块前缀 `journal`。
- **一句话定位**：*MOMO 帮你记住每一次向 Agent 提的问题、做完的事、花掉的时间与 Token。*
- **人设融合**：任务台里它是「手账本」；桌宠侧它是 MOMO 的「小记」——任务完成时冒一句「记进手账啦：6 步 · 2 分 18 秒 · 1.2 万 tokens」，每天第一次见面时递上一句「昨天你问了 12 个问题，完成了 5 件事，我陪了你 1 小时 20 分～」。
- **备选名**：工作复盘 / Agent 足迹 / 工作统计（见 [待确认决策](#18-待确认决策)）。

**目标（Goals）**

- G1：覆盖「提问 / 工作 / 时间 / Token」四类信息的**日 / 周 / 月 / 全部**统计，支持按 Agent、项目、关键词筛选。
- G2：首扫之后增量维护，对日常使用几乎无感（低 CPU、低 IO、低内存）。
- G3：任意一条提问可下钻到轮次时间线：步骤、改动文件、命令、待办、错误、最终回复。
- G4：桌宠与任务台都能自然进入；一键导出 Markdown / JSON；可选 AI 复盘。
- G5：隐私默认值保守，支持关闭正文记录、保留期限、排除项目、清空索引。

**非目标（Non-Goals）**

- 不做云端账号、跨设备同步、团队看板、遥测。
- 不做精确计费账单：费用始终是「按本地单价表的估算」，与厂商账单可能存在差异。
- 不做实时监控的替代：实时进度仍由现有 watcher / agent-hub 负责。
- 不在 v1 支持 WorkBuddy 的提问级统计（它目前只有低置信度活动探测，无 transcript 可读）。

---

## 4. 用户场景

| # | 场景 | 用户路径 | 对应能力 |
|---|---|---|---|
| S1 | 下班前回顾今天 | 点桌宠菜单「翻开工作手账」→ 默认「今日」→ 看 KPI、提问清单、改动文件 | 总览 + 提问流 + 成果面板 |
| S2 | 「上周三我问 Agent 的那个登录问题最后怎么解决的？」 | 手账 → 本周 / 自定义范围 → 搜索「登录」→ 打开会话详情 → 看轮次时间线与最终回复 | 搜索 + 会话详情 |
| S3 | 月度成本复盘 | 本月 → Token 构成、缓存命中率、模型 / 项目占比、未计价模型提示 | Token 与费用模块 |
| S4 | 写周报 | 本周 → 「导出 Markdown」或「让 MOMO 复盘」→ 复制 / 保存 | 导出 + AI 复盘 |
| S5 | 保护隐私 | 设置 → 工作手账 → 关闭「记录提问正文」/ 设置保留天数 / 排除项目 / 清空手账 | 设置与隐私控制 |
| S6 | 外部脚本取数 | `GET 127.0.0.1:47321/journal/overview?range=week` 或 P2 的 `momo-pet journal --json` | 桥接 GET / CLI |

---

## 5. 信息架构与界面设计

### 5.1 入口设计

| 入口 | 位置 | 行为 |
|---|---|---|
| 标题栏视图切换 | 任务台顶栏 `tb-crumb` 位置改为分段切换：`当前任务｜工作手账` | 切换时显示 / 隐藏两个视图容器；记住上次视图；支持 `task:open { view: 'journal', range: 'week' }` 直达 |
| 桌宠右键菜单 | 新增「翻开工作手账」 | `bridge.openTask({ view: 'journal' })` + 通知任务台切换到手账视图 |
| 托盘菜单 | 「打开实时工作台」下方新增「工作手账」 | 同上 |
| 桌宠手账小记 | 任务完成后的气泡；每日首次见面小结 | P1，可在设置中关闭，受气泡忙闲与频控约束 |
| 任务台右侧栏 | 专注计时卡上方新增「今日手账」小卡（可选，P1） | 今日提问数 / 有效工作 / Token，点击进入手账 |

> 手账是任务台里的**二级主视图**（与「当前任务」并列，占满 `.workspace` 区域），而不是塞进当前任务页的又一张卡片——统计需要宽度与安静的阅读环境。

### 5.2 工作手账主页线框图（1180×800）

```text
┌────────────────────────────────────────────────────────────────────────────────────────────┐
│ MOMO / [ 当前任务 │ ● 工作手账 ]        ● 已整理到 14:32 · 2 分钟前        换肤  设置  回到桌面 │
├────────────────────────────────────────────────────────────────────────────────────────────┤
│ 工作手账    [今日] 本周  本月  全部 ▾ │ Agent 全部 ▾ │ 项目 全部 ▾ │ 🔍 搜索提问 / 文件 / 命令   │
│                                                                                            │
│ ┌ 会话 8 ┐ ┌ 提问 23 ┐ ┌ 完成工作 17 ┐ ┌ 有效工作 3h42m ┐ ┌ 总 Token 4.8M ┐ ┌ 估算费用 ¥12.6 ┐ │
│ │ 较上周+2│ │ 较上周+5│ │ ·12 文件 34 命令│ │ 模型 1h58m·工具 1h44m│ │ 缓存命中 89%  │ │ 覆盖 86% · 2 未计价 │ │
│ └────────┘ └────────┘ └────────────┘ └────────────────┘ └───────────────┘ └────────────────┘ │
│                                                                                            │
│ ┌── 你问了什么 ─────────────────────────────────┐ ┌── 做了哪些工作 ────────────────────────┐ │
│ │ 今天 · 12 月 25 日                            │ │ [文件 12] [待办 9] [命令 34] [工具]      │ │
│ │ ● Claude  14:02  MOMO桌宠  6 步 · 2m18s      │ │ ─────────────────────────────────────  │ │
│ │ 「帮我在桌宠中增加和设计新的功能…」            │ │ electron/journal/journal-service.js ×3  │ │
│ │   └ 已完成 · 改了 4 个文件 · 1.2 万 tokens    │ │ src/task/journal.js          +412 −8   │ │
│ │ ● Claude  11:30  示例项目    3 步 · 48s        │ │ src/task/index.html           +36       │ │
│ │ 「修复登录页在 Safari 下的样式错位」           │ │ … 展开全部 12 个文件                     │ │
│ │   └ 已完成 · 改了 2 个文件                    │ │                                        │ │
│ │ ● Codex   09:15  blog      5 步 · 1m40s      │ │ 工具调用：编辑 28 · 读取 64 · 命令 34     │ │
│ │ … 共 23 条，展开更早的提问                     │ │ 失败调用 2 次（npm run lint ×2）          │ │
│ └───────────────────────────────────────────────┘ └────────────────────────────────────────┘ │
│                                                                                            │
│ ┌── 活跃趋势（按天：有效工作时长柱 + 提问数点）──┐ ┌── Token 构成 ──────────────────────────┐ │
│ │  ▁▃▅▂▇▄█                                      │ │ ████████▓▓▒░ 缓存读 89% · 输入 3% ·      │ │
│ │ 一 二 三 四 五 六 日                            │ │ 缓存写 4% · 输出 4%     命中率 89%      │ │
│ └───────────────────────────────────────────────┘ └────────────────────────────────────────┘ │
│                                                                                            │
│ ┌── 模型与项目分布 ─────────────────────────────┐ ┌── 本周小结 · MOMO 的复盘 ──────────────┐ │
│ │ deepseek-v4-flash  ███████████ 82%  ¥10.4    │ │ 本周你主要在做 2 个项目：MOMO 桌宠(68%)、 │ │
│ │ deepseek-flash     ██▌ 16% 未计价             │ │ 示例项目(32%)；完成了 17 项工作，最集中的   │ │
│ │ <synthetic>        ▏2%                       │ │ 一天是周三…                              │ │
│ │ 项目：MOMO桌宠 68% · 示例项目 24% · blog 8%      │ │ [复制] [导出 Markdown] [让 MOMO 写复盘]  │ │
│ └───────────────────────────────────────────────┘ └────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

**细节约定**

- **范围切换**：`今日 / 本周 / 本月 / 全部` 四个快捷项 + `▾` 更多（近 7 天、近 30 天、自定义起止日期）。周从周一开始，日期按本地时区。
- **KPI 卡**：每张卡主数字用 `--font-num`（Fredoka）；副文字给出拆解口径；鼠标悬停 `?` 显示口径说明。未配置任何模型单价时，费用卡显示「未配置单价」并链接到设置；部分未覆盖时显示「覆盖 86% · 2 个模型未计价」。
- **「你问了什么」**：按日期分组，倒序；每条 = Agent 徽章 + 时间 + 项目 + 步骤数 + 有效时长 + 提问文本（最多 3 行）+ 结果行（最终回复摘要 / 改了 N 个文件）。点击整条进入会话详情并定位到该轮次；列表默认显示最近 10 条，可「展开全部」。
- **「做了哪些工作」**：四个子标签——文件（去重路径、操作次数、估算增删行）、待办（各轮次最终清单里 `completed` 的条目）、命令（按时间倒序，失败高亮）、工具（工具分布与失败 Top）。重复文件合并计数。
- **图表**：全部用纯 SVG / 内联 CSS 绘制（不引入图表库，满足 CSP）；沿用主题变量 `--pink / --sky / --lilac / --mint / --yellow`，配色语义固定：输入=sky、输出=pink、缓存读=mint、缓存写=lilac。图表提供 `<title>` 与文本列表两种可读方式（无障碍）。
- **实时刷新**：手账视图打开时，收到 `journal:update` 后 1.5 秒防抖重取；顶部状态点显示「正在整理 42%」或「已整理到 HH:mm」。
- **响应式**：窗口宽度 < 980 时双列面板改为单列；表格列折叠为两行卡片。

### 5.3 会话详情视图（下钻）

点击会话或任意提问后，手账区域切换为详情（保留顶部返回按钮，可用 `Esc` 返回，支持 `Alt+←`）：

```text
← 返回工作手账     MOMO桌宠 · Claude · deepseek-v4-flash · main        [10-25 14:02 → 14:35]
有效期 12m04s（模型 5m · 工具 7m04s）· 3 次提问 · 18 步 · 1 次失败 · 356K tokens · 估算 ¥0.42
[复制为 Markdown]  [定位原始记录]  [忽略此会话]

┌ 轮次时间线 ─────────────────────────────────────────┐ ┌ 本次会话的成果 ──────────────────┐
│ ▾ T1  14:02  有效 4m20s · 6 步 · 8.2K tokens         │ │ 改动文件 (4)                     │
│   「帮我在桌宠中增加和设计新的功能…」                   │ │  electron/journal/journal.js +210 │
│   ├─ 思考 / 生成（模型）            14s              │ │  src/task/journal.js        +412 │
│   ├─ Read  src/task/index.html     0.2s             │ │ 命令 (11) · 失败 1               │
│   ├─ Edit  src/task/task.js  +40 −12                │ │  npm run test:unit   ✗ 12s      │
│   ├─ Bash  npm run test:unit       ✗ 12s            │ │ 子任务 (2) · 待办完成 (5)        │
│   ├─ Bash  npm run test:unit       38s              │ │                                 │
│   └─ 最终回复：已完成设计文档并补充了数据模型… [展开全文] │ │ 模型 Token：deepseek-v4-flash …  │
│ ▸ T2  14:19  有效 3m10s · 5 步 · 41K tokens          │ │                                 │
│ ▸ T3  14:31  有效 4m34s · 7 步 · 307K tokens         │ │                                 │
└─────────────────────────────────────────────────────┘ └─────────────────────────────────┘
```

- 轮次时间线中的「思考 / 生成（模型）」区间 = 相邻两个可观测事件之间的模型调用时段（见 [8.2](#82-时间计算模型与伪代码)）。
- 「定位原始记录」调用 `shell.showItemInFolder` 打开原始 transcript 所在目录（只读展示，不修改）。
- 「忽略此会话」把 sessionKey 写入 `journal.ignoredSessions`，之后所有统计与列表排除它（可撤销）。

### 5.4 空态、扫描态与错误态

| 状态 | 表现 |
|---|---|
| 从未扫描 / 没有会话目录 | 插画 + 「MOMO 还没翻到你的会话记录」+ 说明会读取哪些目录（只读）+ 支持的环境变量提示 |
| 首次整理中 | 顶部进度条「正在整理历史会话 42 / 134」，已整理部分可先浏览；整理在后台分片执行，不阻塞界面 |
| 范围内无数据 | 「这段时间 MOMO 没有找到和 Agent 的对话」+ 一键切到「全部」或「近 30 天」 |
| 未配置模型单价 | 费用卡显示「未配置单价 · 去设置」，点击打开设置 → AI 助手 / 费用说明 |
| 部分模型未计价 | 费用数字后带 `≈`，副文字「覆盖 86% · 未计价：deepseek-flash」 |
| 文件读取失败 / 无权限 | 该文件跳过并在状态浮层里计入「N 个文件无法读取」，其余照常 |
| JSONL 中无法识别的条目 | 静默跳过并计数，不报错；`unparsedLines` 超过阈值时在设置页给出提示 |

### 5.5 桌宠侧联动（P1）

1. **手账小记**（`journal.petNotes`，默认开）：某轮次以 `done` 结束时，且桌宠气泡空闲、该轮次有效时长 ≥ 10 秒，显示一条 4 秒气泡：
   `记进手账啦：6 步 · 2 分 18 秒 · 1.2 万 tokens`。每个轮次只提示一次；等待审批、出错等既有气泡优先级更高。
2. **每日见面小结**（`journal.dailyNote`，默认开）：每个本地自然日第一次有交互（点击桌宠 / 打开任务台）时，如果昨天有数据且当前无气泡，显示：
   `昨天你问了 12 个问题，完成了 5 件事，我陪了你 1 小时 20 分～`，每个自然日最多一次。
3. **数据来源**：主进程 `journal-service` 在轮次结束时把一句话摘要推给桌宠窗口（`journal:turn-recap`），复用现有气泡通道；不新增常驻轮询。
4. 任务完成后桌宠既有状态机不变，手账小记只是「额外的一条低频气泡」。

### 5.6 设置中心新增「工作手账」页

| 设置项 | 类型 / 默认 | 说明 |
|---|---|---|
| `journal.enabled` | bool / `true` | 关闭后停止整理与展示（保留已有索引，可随时清空） |
| `journal.sources.claude` | bool / `true` | 读取 Claude Code / CC-GUI transcript |
| `journal.sources.codex` | bool / `true` | 读取 Codex 会话（P1） |
| `journal.sources.bridge` | bool / `true` | 记录经本地桥 / CLI 上报且带统计字段的自定义 Agent 事件（P2） |
| `journal.recordPromptText` | bool / `true` | 关：不保存提问正文与回复原文，仅保存前 40 字摘要与计数；开启时明确说明「正文仅保存在本机」 |
| `journal.retentionDays` | 1–3650 / `365` | 超过天数的**手账索引**会被清理；原始 Agent 文件不受影响 |
| `journal.petNotes` | bool / `true` | 桌宠手账小记 |
| `journal.dailyNote` | bool / `true` | 每日见面小结 |
| `journal.excludedProjects` | string[] / `[]` | 按项目名或 cwd 前缀排除，不计入任何统计 |
| `journal.ignoredSessions` | string[] / `[]` | 手动忽略的会话，可恢复 |

页底提供两个按钮：「清空手账索引」（仅删除 `<userData>/journal/`，需二次确认，原始文件不受影响）与「打开手账数据目录」。

---

## 6. 数据来源与采集

### 6.1 数据源矩阵

| 来源 | 路径（只读） | 提问 | 工作明细 | 时间 | Token | 费用 | 阶段 |
|---|---|---|---|---|---|---|---|
| Claude Code / CC-GUI | `~/.claude/projects/**/*.jsonl`（含 `<sessionId>/subagents/*.jsonl` 如存在）；`MOMO_CLAUDE_DIR` 可覆盖 | ✅ 真实用户提示 | ✅ tool_use + tool_result + todo | ✅ 事件时间戳 | ✅ usage（去重后） | 估算 + 可选 `cost-state` 实报 | P0 |
| Codex CLI | `~/.codex/sessions/**/*.jsonl`；`MOMO_CODEX_DIR` 可覆盖 | ✅ user message | ✅ function_call / output | ✅ | ✅ 累计值差分 | 估算 | P1 |
| WorkBuddy | `~/WorkBuddy-cd/*/.workbuddy` | ❌ | ❌ | 低置信活动 | ❌ | ❌ | 不纳入（明确标注无数据） |
| 自定义 Agent（桥 / CLI） | `/event`、`momo-pet report` | 可选 `prompt` 字段 | 可选 `steps` | 可选 `durationMs` | 可选 `tokens` | 估算 | P2 |
| MOMO 自身 AI 调用 | `ai-usage.json` | — | — | — | 已有计数 | — | 不混入（属于桌宠开销，避免重复统计） |

> **本机实测样本**（用于容量与性能设计）：`~/.claude/projects` 下 134 个 JSONL 文件、约 486 MB、约 1,622 条真实用户提示、41,217 条 `assistant` 条目去重后约 1.36 万次请求；部分较新 transcript 含 `cost-state`（`totalCostUSD`、`modelUsage`、`totalAPIDuration`、`totalToolDuration` 等）；`projects/<dir>/` 下还存在 `subagents/`（子代理）与 `tool-results/`（大工具结果外溢）目录，后者的非 `.jsonl` 文件一律不读。

### 6.2 Claude transcript 事件映射

| 条目 `type` | 处理 | 归一化事件 | 备注 |
|---|---|---|---|
| `user`，`message.content` 为字符串 | 判定是否为**真实用户提问**（规则见 6.3） | `prompt` | 带 `promptId`、`uuid`、`timestamp`、`cwd`、`gitBranch`、`promptSource`、`entrypoint`、`turnOrigin` |
| `user`，`message.content` 为数组 | 取 `type === 'tool_result'` 块 | `tool_result` | `tool_use_id`、`is_error`、时间戳；用于关闭待完成工具与统计错误 |
| `assistant` | 取 `message.usage`、`model`、`content` 块、`stop_reason`、`requestRef`、`message.id` | `usage` / `text` / `thinking` / `tool_use` / `stop` | 同一响应多 block 重复携带 `usage`：按 `requestRef || message.id` 去重；`isSidechain` 条目的用量记入会话级子代理桶，不单独形成用户轮次 |
| `call-started` | 与 `tool_use` 同 id 去重后作为工具开始事件 | `tool_use`（若不存在） | CC-GUI 补充记录 |
| `cost-state` | 取 `totalCostUSD`、`modelUsage`、`totalAPIDuration`、`totalToolDuration`、`totalLinesAdded/Removed` | `reported_cost` | 仅原样展示为「Agent 报告费用（USD）」，不参与估算合计 |
| `summary` | 会话摘要标题 | `summary_title` | 作为会话副标题 |
| `last-prompt` | 仅在尚无提问时用于回填标题（无时间戳，不作为事件） | `prompt_hint` | 与现有 watcher 一致，不刷新活动时间 |
| `attachment` / `mode` / `tools-used` / `queue-operation` / `api-request*` / `atis-*` | 忽略（`api-request*` 在 `JSON.parse` 之前按前缀跳过） | — | 体积大且与统计无关 |

### 6.3 「真实用户提问」过滤规则

只有**纯字符串内容**的 `user` 条目才可能成为提问；同时排除：

- `isMeta`、`isSidechain`、`isCompactSummary`、`isVisibleInTranscriptOnly` 为真；
- 文本为空，或以 `<[a-z][\w-]*>` 开头（本地命令 / 系统注入 / 任务通知）；
- 以 `Caveat:` 开头；
- 以 `This session is being continued from a previous conversation` 开头（旧版 `/compact` 续接）；
- 以 `[Request interrupted by user` 或 `[Request cancelled` 开头（中断标记）；
- `promptSource === 'system'` 或 `turnOrigin === 'task_notification'` 的条目（样本中占 108 条，属于系统任务通知）；
- 与上一条提问文本完全相同且间隔 < 2 秒（防重放重复写入）。

被排除的条目保留计数 `filteredEntries`，不展示正文，便于在设置页核对口径。

### 6.4 Codex 采集规则（P1）

- 文件：`<sessions 根>/YYYY/MM/DD/rollout-*.jsonl`，按行容错解析（未知类型跳过）。
- 轮次起点：用户消息事件（`response_item` role=user，或 `event_msg` 的 `user_message`）；轮次内工具调用（`function_call` / `local_shell_call` 等）与结果（`function_call_output`）配对。
- Token：`token_count` 携带的 `total_token_usage` 为**会话累计值**——相邻两次取非负增量；出现回退（上下文压缩导致）时以回退后的值作为新基线，不产生负增量。`cached_input_tokens` 与 `input_tokens` 的包含关系在 P1 用真实样本 + 夹具校准，并把口径写入 `parserVersion`（现有 `codex-adapter.js` 的展示口径为 `context = input + cached`，入库口径须单独验证，二者互不影响）。
- 时间：直接使用事件时间戳；轮次结束判定与 Claude 相同（`stop`/下一条用户消息/EOF）。

---

## 7. 指标体系与口径定义

所有统计以**轮次（Turn）**为原子，其余为轮次上的聚合。界面每个 KPI 的 `?` 提示与本表一致。

### 7.1 基础对象

| 概念 | 定义 |
|---|---|
| **会话 Session** | 一个 Agent 的 `sessionId` 对应的全部对话；同一 `sessionId` 的多个 transcript 文件（恢复 / 续写）合并为一个会话；无 `sessionId` 时以文件路径哈希兜底。键：`<agent>:<sessionId>` |
| **轮次 Turn** | 从一条**真实用户提问**开始，到下一次真实提问、或 Agent 结束回复（`stop_reason ∈ {end_turn, stop}` 且无待完成工具）、或文件结束为止的工作单元。每个轮次是「提问 + 工作 + 时间 + Token」的最小完整故事 |
| **结束原因 `endReason`** | `done`（正常结束）/ `next_prompt`（被下一条提问截断）/ `eof`（文件末尾仍开放，后续增量会更新）/ `aborted`（检测到中断标记或长时间悬空工具）/ `unknown` |
| **完成工作 `doneTurns`** | `endReason === 'done'` 且 `errors === 0` 的轮次数；`errors > 0` 但有最终回复的记为「完成但有失败步骤」，在明细里单独标出，不计入「干净完成」 |
| **子代理** | `isSidechain` 条目或 `subagents/*.jsonl` 中的用量与步骤；Token 归入所属轮次（按时间落入）或会话 `sidechain` 桶，**不**形成用户提问，**不**重复累加时间 |

### 7.2 四类核心指标

| 指标 | 公式 | 说明 |
|---|---|---|
| **提问数 `prompts`** | 真实轮次数 | 不含工具结果、系统注入、子代理提问 |
| **工作成果** | 改动文件数（按路径去重）、命令数、待办完成数、子代理任务数、工具调用数 | 文件改动来自写类工具：`Edit / Write / MultiEdit / NotebookEdit / apply_patch`；增删行数是**估算**（`Edit` 按 `new_string / old_string` 行数差；`Write` 按新内容行数；`apply_patch` 数 `+/-` 行），界面标注「≈」 |
| **有效工作时长 `activeMs`** | 轮次内「模型调用区间 ∪ 工具执行区间」的并集长度，可拆为 `apiMs`（模型）与 `toolMs`（工具） | 模型思考 / 生成 + 工具执行，见 8.2 |
| **等待 / 空档 `waitMs`** | `wallMs − activeMs` | 轮次内部既没有模型调用、也没有工具在跑的时间：中断前的空档、无结束标记的悬空、被截断的超时工具之外的空等。**注意**：工具执行区间包含等待用户审批的时间（P2 结合 `approvals-log.json` 单独拆出）；「Agent 已回复后等用户下一次提问」的间隔不属于任何轮次，不计入工作时长 |
| **任务跨度 `wallMs`** | 轮次最后事件时间 − 提问时间 | 「从提问到结束过了多久」 |
| **Token** | `input + output + cacheRead + cacheWrite`，另给 `requests`（去重后的 API 请求数） | 口径见 7.3 |
| **缓存命中率** | `cacheRead / (cacheRead + cacheWrite + input)` | 只读缓存占总输入侧的比例 |
| **估算费用 `cost`** | Σ 模型 `estimateCost(tokens, model, pricing)` | 查询时按当前 `model-pricing.json` 现算，改价后历史随之更新；未配置单价返回 `null` |
| **覆盖度 `coverage`** | 已计价模型的 Token / 总 Token | 费用后展示 `≈` 与未计价模型列表 |

### 7.3 Token 口径（与 ccusage / Claude 用量一致）

| 字段 | 来源 | 含义 |
|---|---|---|
| `input` | `usage.input_tokens` | 未命中缓存的输入 Token |
| `cacheWrite` | `usage.cache_creation_input_tokens` | 写入缓存的输入 Token |
| `cacheRead` | `usage.cache_read_input_tokens` | 命中缓存读取的输入 Token |
| `output` | `usage.output_tokens` | 输出 Token（含思考 Token；若 `output_tokens_details.thinking_tokens` 存在，另存 `thinking` 供明细展示，不重复计入总量） |

- **总 Token = 四项之和**；界面同时展示拆分，避免「为什么总量这么大」的误解（缓存读通常占大头）。
- **去重**：同一次 API 响应在 transcript 中可能写入多条 `assistant`（每个 content block 一条、各自携带相同 usage）。去重键 `requestRef || message.id || uuid`，每个键只计一次，归属到该键**首次出现**时的轮次。实测 41,217 条 `assistant` 条目去重后约 1.36 万次请求，不去重会虚高约 3 倍。
- **未归属请求**：出现在第一条真实提问之前的请求（会话初始化、摘要等）记入会话级 `overheadTokens`，不计入任何轮次的提问成本，但在会话详情可见。
- **`model === '<synthetic>'`** 的本地合成消息 `usage` 为 0，自然不计入；若遇到非零的合成用量，单独归入 `syntheticTokens`，不参与费用。
- **Codex**：由累计值差分得到每次请求增量，`input` 为新鲜输入、`cacheRead` 为缓存命中（具体包含关系见 6.4 校准说明）。

### 7.4 费用口径

1. 估算费用 = 按 `model-pricing.json`（单位：元 / 百万 tokens；`input / output / cacheRead / cacheWrite`，缺省 `cacheRead/cacheWrite` 回落到 `input`，与 `electron/pricing.js` 现有行为一致）逐模型计算后求和，币种随价格表 `currency`。
2. **不内置硬编码价格**：沿用 `config/model-pricing.example.json` 的示例模板，由用户复制到 `<userData>/model-pricing.json` 后生效；设置页「工作手账」提供「打开价格表示例」说明（P2 可做一键启用模板）。
3. **Agent 报告费用**（`cost-state.totalCostUSD`，USD）**单独展示**为「Agent 报告费用」，不与估算费用相加或混用币种。
4. 未定价模型：不出数字、不按 0 计，列出模型名并在费用卡显示覆盖度。

### 7.5 时间归属与范围

- 时区：本机本地时区；「今天」= 本地 00:00:00–23:59:59.999。
- 周：周一 00:00 起；「本周」到当前时刻；「本月」同理；自定义范围为闭区间日期。
- **跨天轮次**：整轮归属到「提问时间所在的本地日期」（日桶不做切分，保证轮次完整、口径简单可解释）。
- **并行会话**：各轮次有效时长直接相加（表示「累计投入」）；同一时刻多个会话并行时会大于自然时间跨度，界面在口径说明中注明。
- 对比（Delta）：今日对昨日、本周对上周同期、本月对上月同期；「全部」不显示对比。

---

## 8. 关键算法

### 8.1 轮次切分（Claude）

```text
turns = []; cur = null
for ev in normalize(file):                      # 按文件行序遍历，时间戳单调修正（不回退）
  if ev.kind == 'prompt':
    if cur: close(cur, at=ev.ts, reason='next_prompt')
    cur = newTurn(id=ev.promptId || ev.uuid || 't'+n, prompt=ev.text, at=ev.ts, meta=ev)
  elif ev.kind == 'usage':
    target = cur || session.overhead
    if seen.has(ev.usageKey): continue
    seen.add(ev.usageKey)
    target.tokens += ev.usage; target.models[ev.model] += ev.usage
    target.timeline.push({ kind:'model', start:lastPointTs(cur), end:ev.ts, model:ev.model })
    lastPointTs(cur) = ev.ts
  elif ev.kind == 'tool_use':
    if pending.has(ev.id): continue
    a = newAction(ev); pending.set(ev.id, a); cur.steps.push(a)
    if ev.name == 'Bash'|'exec_command': cur.actions.commands.push(...)
    if 写类工具: cur.actions.filesChanged[path].ops.push(ev.name)
    if TodoWrite/TaskCreate/TaskUpdate: mergeTodos(cur.todos, ev)
    if Task/Agent/Subagent: cur.actions.subagents.push(...)
  elif ev.kind == 'tool_result':
    a = pending.get(ev.tool_use_id); if !a: continue
    a.endedAt = ev.ts; a.status = ev.is_error ? 'error' : 'done'
    pending.delete(ev.id); lastPointTs(cur) = ev.ts
  elif ev.kind == 'assistant_text':
    if cur && !ev.isSidechain: cur.reply = lastTextBlock(ev)   # 截断 300 字
  elif ev.kind == 'stop':
    if (ev.stop_reason in ['end_turn','stop']) && pending.size == 0:
      close(cur, at=ev.ts, reason='done'); cur = null
    if ev.stop_reason == 'tool_use' && cur: cur.endReason = null
if cur: close(cur, at=lastEventTs, reason = recentFile ? 'eof' : 'aborted')

close(turn, at, reason):
  for pending action: 截断 endedAt = min(at, startedAt + 15min) 并标 pending/aborted
  turn.endedAt = at; turn.endReason = reason; computeDurations(turn)
```

- `stop_reason` 缺失（部分代理不回传）时：若之后出现新的 `prompt` 则以 `next_prompt` 关闭；若文件长时间无写入且没有待完成工具，则在下次增量/查询时以 `aborted` 关闭，不伪造 `done`。
- `[Request interrupted by user` 文本出现在 `user` 条目时：关闭当前轮次为 `aborted`。
- 工具 id 去重：`call-started` 与 `assistant.tool_use` 同 id 只建一次。

### 8.2 时间计算模型与伪代码

**模型**：轮次内只有两类「确定在干活」的时间——

1. **模型调用区间**：上一次可观测事件（提问 / 工具结果 / 上一条助手记录）到携带本次 `usage` 的助手记录之间——这段时间模型在排队、思考、流式生成。
2. **工具执行区间**：`tool_use` 到对应 `tool_result` 之间（包含工具执行与等待用户审批的时间；P2 可结合 `approvals-log.json` 把审批等待单独拆出）。

两者的并集就是有效工作时间；轮次跨度减去它就是等待 / 空闲时间。

```text
computeDurations(turn):
  modelIntervals = turn.model 区间列表（8.1 中生成）
  toolIntervals  = [ [a.startedAt, a.endedAt] for a in turn.steps ]
                   其中未结束的 a.endedAt = min(turn.endedAt, a.startedAt + 15min)
  active = unionLength(modelIntervals ∪ toolIntervals)
  apiMs  = unionLength(modelIntervals)          # 思考 / 生成（含少量网络与排队）
  toolMs = unionLength(toolIntervals)           # 工具执行（并行工具取并集）
  turn.activeMs = active
  turn.wallMs   = max(0, turn.endedAt - turn.promptAt)
  turn.waitMs   = max(0, turn.wallMs - active)

unionLength(intervals):
  排序后合并重叠/相邻区间，累加长度；忽略 end <= start 的区间
```

**为什么不设「空闲阈值」**：在轮次内部，消息一问一答是连续的——用户离开通常发生在「Agent 已回复（轮次结束）→ 下一条提问」之间，那段时间本来就不在任何轮次内。若出现「模型没结束就离开」的情况，由于没有新事件，模型区间不会凭空延长，不会把空闲算成工作。这样少一个拍脑袋的阈值，口径更硬。

**示例**：14:02:00 提问 → 14:02:14 助手条目（携带 usage，同时发起 `Edit` 工具；模型区间 0–14s，共 14s）→ `Edit` 直到 14:05:14 才返回结果（例如在等用户点允许；工具区间 14s–194s，共 180s）→ 14:05:30 助手回复一段话（第二段模型区间 194s–210s，共 16s）→ 14:06:00 用户点中断（以 `[Request interrupted by user` 条目关闭轮次）。则 `apiMs = 30s`，`toolMs = 180s`，`activeMs = 210s`，`wallMs = 360s`，`waitMs = 150s`（14:05:30–14:06:00 用户离开后回来点中断的空档）。正常以 `end_turn` 结束的轮次 `waitMs` 通常接近 0；用户等下一次提问的时间不计入任何轮次。

### 8.3 增量索引

```text
fileId = agent + '|' + hash(realpath)          # 路径变化视为新文件
tick(budgetMs = 25, maxFiles = 200):
  files = listTranscripts(enabledSources)      # 新文件优先；mtime 倒序
  for f in files:
    st = stat(f); cur = state.files[fileId]
    if cur && cur.size === st.size && cur.mtimeMs === st.mtimeMs: continue
    if cur && st.size < cur.offset:            # 截断 / 重写：回滚该文件贡献后从头读
       resetFile(fileId); cur = null
    stream f from (cur?.offset ?? 0), utf8，按行切分，保留不完整尾行不消费
      跳过 api-request* 前缀与 > 8MB 的超长行（计入 skippedLines）
      仅当行包含 QUICK_RE（"type":"(user|assistant|call-started|last-prompt|cost-state|summary)"）才 JSON.parse
      每累计 25ms 让出事件循环（setImmediate），并落盘本次已消费到的行偏移
    checkpoint: state.files[fileId] = { size, mtimeMs, offset, sessionId, lastTs }
  changed → 写回受影响的 sessions/<key>.json（1s 防抖、原子替换）→ emit 'update'
```

- `parserVersion` 变更（解析规则升级）→ 删除 `sessions/` 与游标，下次全量重建（只读原始文件，安全）。
- 调度：应用启动 3 秒后首扫；空闲时每 30 秒 stat 一轮目录；手账视图打开时每 5 秒；`journal:refresh` 立即触发。首扫与后续轮询均在主进程分片执行，不阻塞窗口。
- 会话写入采用「先写临时文件再 `rename`」的原子替换（与现有持久化一致）；沿用 `app.requestSingleInstanceLock()` 保证只有一个写入者。

### 8.4 查询与聚合

- 查询时把所有会话记录（内存缓存，按 mtime 失效）过滤到时间范围 + Agent + 项目 + 排除列表，再遍历轮次聚合。规模估算：1.36 万轮次 × 约 1 KB ≈ 十几 MB 内存、单次查询 < 20 ms，**v1 不做落盘 rollup**，避免一致性负担；若未来超过 5 万轮次再引入按日缓存。
- 每条轮次的归属日期 = 本地时区下 `promptAt` 的 `YYYY-MM-DD`。
- 搜索 `q`：对 `prompt / reply / 改动文件路径 / 命令 / 待办内容` 做大小写不敏感子串匹配；命中高亮在前端完成（用文本节点切片，禁止 `innerHTML` 拼装原始文本）。

### 8.5 复盘生成

**A. 模板小结（零成本，永远可用）**——纯前端/纯函数生成：

```text
本周你主要在 2 个项目上向 Agent 提了 23 个问题：MOMO桌宠（68%）、示例项目（32%）。
完成了 17 项工作：改了 12 个文件、执行 34 条命令、完成 9 条待办，另有 2 次失败调用。
有效工作 3 小时 42 分（模型 1 小时 58 分、工具 1 小时 44 分），另有约 9 分钟在空等或中断前空档；最集中的一天是周三（1 小时 15 分）。
共消耗 476.8 万 tokens（缓存命中 89%，命中率越高越省钱），按本地单价估算约 ¥12.6（覆盖 86% 的用量）。
最常问的关键词：设计、测试、修复。最常用工具：读取（64）、命令（34）、编辑（28）。
```

**B. AI 复盘（P1，按需、显式、缓存）**——用户点击「让 MOMO 写复盘」后：

1. 组装「统计摘要」（上限约 3,000 字符）：KPI、分日一行摘要、Top 15 提问（各截断 60 字）+ 对应结果一句话、Top 10 改动文件、失败命令、待办完成摘要。**不发送原始 transcript、不发送文件内容、不发送完整路径（路径转为相对项目名）**。
2. 调用 `ai-service` 新增的通用文本生成方法（复用现有 provider 配置：OpenAI 兼容 / Anthropic / 本地 Ollama 均可），提示词要求以 MOMO 的口吻写 150–250 字周报 + 3 条可执行建议。
3. 结果缓存到 `digests.json`，键 = `range|agent|project|from|to|hash(摘要)`；数据未变不重复调用。
4. 未配置 AI 或调用失败：回退到模板小结并提示原因，不阻塞。
5. 点击前按钮旁注明「将把本次统计摘要发送至你配置的 AI 服务」。

### 8.6 导出

- **Markdown 周报**（P1）：标题 + 范围 + KPI 表 + 分日表 + 提问与结果清单 + 工作成果 + Token / 费用 + 模型 / 工具分布 +（可选）AI 复盘。
- **JSON**（P1）：`{ schema, range, filters, kpis, daily, sessions?, prompts, deliverables }`，字段与 IPC DTO 一致，便于二次分析。
- 导出默认**脱敏**：`sk-…`、`ghp_…`、`Bearer …`、`AKIA…` 等密钥样式 → `***`；邮箱 → 保留域名；用户主目录绝对路径 → `~`；提供「不脱敏」开关并二次确认。导出使用系统保存对话框，不自动写文件。

---

## 9. 技术架构

```text
 只读数据源                                      主进程 electron/                                    渲染进程
┌─────────────────────────┐    ┌─────────────────────────────────────────────────────┐   ┌────────────────────────────┐
│ ~/.claude/projects/**    │───▶│ journal-indexer  扫描/游标/分片/增量                  │   │ src/task/journal.js        │
│ ~/.codex/sessions/**     │    │        │                                            │   │  总览 / 详情 / 图表 / 导出  │
│ bridge / CLI 事件(P2)    │    │        ▼                                            │   │  （纯 SVG/CSS，无第三方库）│
└─────────────────────────┘    │ journal-parsers  纯函数：Claude / Codex → 归一化事件   │   └────────────▲───────────────┘
                               │        │                                            │                │
                               │        ▼                                            │                │ IPC（preload 白名单）
                               │ journal-store    sessions/*.json · state.json ·      │                │
                               │                 digests.json；原子写 / 保留期清理      │                │
                               │        │                                            │                │
                               │        ▼                                            │   ┌────────────┴───────────────┐
                               │ journal-service  查询聚合 DTO · 复盘 · 导出 · 设置     │──▶│ window.petAPI.journal*     │
                               │        │              ▲                             │   └────────────▲───────────────┘
                               └────────┼──────────────┼─────────────────────────────┘                │
                                        │              │ pricing.js / ai-service（复用）              │
                                        ▼              │                                              │
                            HTTP 桥 GET /journal/*（只读）      tray / 桌宠菜单 / 桌宠气泡（P1） ─────────┘
```

**模块划分（全部新建于 `electron/journal/`，仅依赖 Node 内置模块 + 现有 `pricing.js` / `claude-watcher.js` 的纯函数）**

| 模块 | 职责 | 是否依赖 Electron |
|---|---|---|
| `journal-parsers.js` | `parseClaudeLines(lines, state)`、`parseCodexLines(...)`：行 → 归一化事件；复用 `claude-watcher.js` 导出的 `describeTool / cleanText / summaryOfPrompt`；导出 `classifyTool(name)` 工具分类 | 否（可单测 / CLI 复用） |
| `journal-metrics.js` | 轮次切分累加器、区间并集、时长、费用、Token 汇总、模板小结文本 | 否 |
| `journal-store.js` | 目录布局、读写、原子替换、游标、schema 迁移、保留期清理、导出脱敏 | 否 |
| `journal-indexer.js` | 文件发现、增量读取、分片让出、进度事件、变更防抖、调度 | 否（定时器 + EventEmitter） |
| `journal-export.js` | Markdown / JSON 生成、脱敏规则 | 否 |
| `journal-service.js` | 主进程门面：`getOverview / listSessions / getSession / summarize / export / updateSettings / clear / on('update')`；衔接 `pricing`、`ai-service`、`settingsStore` | 薄封装（仅入口注入依赖） |
| `electron/main.js` 集成 | 实例化、IPC 注册、`task:open {view}`、托盘、preload 透传、设置联动、关闭清理 | — |
| `src/task/journal.js` | 手账渲染逻辑：状态管理、DOM 生成（`textContent`，零 `innerHTML` 注入原始数据）、SVG 图表、详情、导出、键盘可达性 | 渲染层 |
| `src/shared/journal-demo.js` | 浏览器演示 / UI 测试用的确定性示例数据（与 DTO 同构） | 共享 |

**复用而非重写**：`claude-watcher.js` 继续负责实时状态，手账索引器独立运行、互不干扰（避免把历史统计逻辑塞进 500ms 轮询的热路径）。工具中文标签复用 `describeTool()`，费用复用 `estimateCost()`，AI 复用 `ai-service` 的 provider 配置与密钥管理。

---

## 10. 存储与数据模型

目录：`<userData>/journal/`（`%APPDATA%\momo-desktop-pet\journal` 等；`uninstall --purge` 随 userData 一并删除）

```text
journal/
├── state.json                 # schema、parserVersion、每个文件的游标与统计
├── sessions/<agent>_<id>.json # 一会话一文件（紧凑记录，不含原始工具输出）
├── digests.json               # AI 复盘缓存
└── *.tmp-<pid>                # 原子写临时文件（写后 rename）
```

### 10.1 `state.json`

```json
{
  "schema": 1,
  "parserVersion": 1,
  "createdAt": 1797500000000,
  "updatedAt": 1797500300000,
  "files": {
    "claude|9f1c2a7e": {
      "path": "~/.claude/projects/F--MOMO--/9f1c2a7e-....jsonl",
      "agent": "claude",
      "sessionKey": "claude:9f1c2a7e-....",
      "size": 948224,
      "mtimeMs": 1797500200000,
      "offset": 948224,
      "lastTs": 1797500190000,
      "skippedLines": 0,
      "filteredEntries": 3
    }
  }
}
```

### 10.2 `sessions/<agent>_<id>.json`

```jsonc
{
  "schema": 1,
  "key": "claude:9f1c2a7e-…",
  "agent": "claude",
  "sessionId": "9f1c2a7e-…",
  "title": "帮我在桌宠中增加和设计新的功能…",       // 首条真实提问，截断 40 字
  "summaryTitle": "",                              // transcript 的 summary（如有）
  "project": { "name": "MOMO桌宠", "cwd": "F:/momo-desktop-pet", "dirName": "F--MOMO--" },
  "gitBranch": "main",
  "startedAt": 1797488051465,
  "endedAt": 1797500190000,
  "turns": [
    {
      "id": "t1",
      "prompt": "帮我在桌宠中增加和设计新的功能…",     // ≤ 2000 字；不记录正文时仅摘要
      "promptHash": "sha1:…",                         // 不记录正文时仍可去重 / 搜索不到的占位
      "promptAt": 1797488051465,
      "source": "sdk",                                 // human | sdk | unknown（来自 promptSource）
      "endedAt": 1797488190000,
      "endReason": "done",                             // done | next_prompt | eof | aborted | unknown
      "activeMs": 138000, "waitMs": 31000, "wallMs": 328000,
      "apiMs": 52000, "toolMs": 86000,
      "tokens": { "input": 1520, "output": 8340, "cacheRead": 512000, "cacheWrite": 42000,
                  "thinking": 2100, "total": 563860, "requests": 23 },
      "models": { "deepseek-v4-flash": { "input": 1520, "output": 8340, "cacheRead": 512000,
                                          "cacheWrite": 42000, "requests": 23 } },
      "steps": [
        { "kind": "edit", "tool": "Edit", "label": "编写代码", "detail": "journal-service.js",
          "startedAt": 1797488060000, "endedAt": 1797488060400, "ms": 400, "status": "done", "error": "" }
      ],
      "actions": {
        "filesChanged": [{ "path": "electron/journal/journal-service.js", "ops": ["edit"], "add": 210, "del": 18 }],
        "commands": [{ "cmd": "npm run test:unit", "desc": "运行单测", "status": "error", "ms": 12000 }],
        "searches": [{ "tool": "Grep", "q": "journal" }],
        "web": [{ "tool": "WebSearch", "q": "ccusage" }],
        "todos": [{ "content": "补充单测", "status": "completed" }],
        "subagents": [{ "name": "探索代码结构", "status": "done", "ms": 45000 }]
      },
      "errors": 1,
      "reply": "已完成设计文档并补充了数据模型…",        // 最终回复文本，≤ 300 字
      "replyChars": 1320,
      "subagentTokens": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0 }
    }
  ],
  "sidechain": { "requests": 0, "tokens": { "total": 0 } },
  "overheadTokens": { "total": 0 },
  "reportedCost": { "usd": 1.668, "apiDurationMs": 79049, "toolDurationMs": 94245, "linesAdded": 0, "linesRemoved": 0 },
  "flags": { "open": false, "filteredEntries": 3, "skippedLines": 0 }
}
```

**容量与裁剪**

- 不保存原始工具输出、`toolUseResult`、文件内容、思考全文；`steps[].detail` ≤ 60 字，命令 ≤ 200 字，待办 ≤ 80 字；每个轮次最多保留 80 个步骤（超出部分只累计计数）。
- 退出时删除的会话、超保留期（`retentionDays`）的会话文件在每次索引后清理；原始 transcript 永不动。
- 预估索引体积 ≈ 原始大小的 1%–3%（本机样本约 5–15 MB）。
- schema 升级：`store.migrate()` 按 `schema` 逐级迁移，缺字段补默认值；无法迁移时备份为 `sessions.bak-<时间>/` 后重建。

---

## 11. 接口设计

### 11.1 IPC（`preload.js` 白名单新增 `window.petAPI.journal*`）

| 通道 | 入参 | 返回（要点） |
|---|---|---|
| `journal:get-overview` | `{ range, from?, to?, agent?, project?, q? }` | KPI、`daily[]`、`byAgent[]`、`byProject[]`、`byModel[]`、`tools[]`、`prompts[]`（最近 60 条）、`deliverables`、`freshness`、`range` |
| `journal:list-sessions` | 同上 | 会话摘要列表（可按范围 / 搜索过滤） |
| `journal:get-session` | `{ key }` | 完整会话记录（轮次、步骤、成果、费用） |
| `journal:refresh` | — | `{ ok, scanning }` 立即触发一轮增量 |
| `journal:summarize` | `{ range, from?, to?, agent?, project?, style: 'template' \| 'ai' }` | `{ ok, text, source: 'template' \| 'ai' \| 'cache', cached?, error? }` |
| `journal:export` | `{ format: 'md' \| 'json', ...filters, redact, includePromptText? }` | `{ ok, saved, path? }` 主进程弹保存框并写文件 |
| `journal:get-settings` / `journal:update-settings` | `{ patch }` | 手账相关设置（落在 `settings.json` 的 `journal` 段） |
| `journal:clear` | `{ confirm: true }` | 删除 `journal/` 索引（保留设置） |
| `journal:ignore-session` | `{ key, ignored: true }` | 加入 / 移出 `ignoredSessions` |
| 事件 `journal:update`（主 → 任务台） | `{ scanning, progress, indexedAt, changedSessions }` | 防抖推送，渲染层收到后刷新 |

`range` 取值：`today | week | month | all | 7d | 30d | custom`。

`journal:get-overview` 返回示例（节选）：

```jsonc
{
  "ok": true,
  "range": { "preset": "week", "from": 1796918400000, "to": 1797503999999,
             "fromDate": "2026-12-21", "toDate": "2026-12-25" },
  "freshness": { "scanning": false, "progress": 1, "indexedAt": 1797503530000,
                 "sessionsIndexed": 134, "skippedLines": 0 },
  "kpis": {
    "sessions": 8, "prompts": 23, "doneTurns": 17, "failedSteps": 2,
    "filesChanged": 12, "commands": 34,
    "activeMs": 13320000, "apiMs": 7080000, "toolMs": 6240000,
    "waitMs": 528000, "wallMs": 13848000,
    "tokens": { "input": 120000, "output": 88000, "cacheRead": 4200000,
                "cacheWrite": 360000, "total": 4768000, "cacheHitRate": 0.899 },
    "cost": { "estimated": 12.6, "currency": "CNY", "coverage": 0.86,
              "unpricedModels": ["deepseek-flash"], "configured": true },
    "delta": { "sessions": 2, "prompts": 5, "activeMs": 3600000, "tokens": 0.12 }
  },
  "daily": [{ "date": "2026-12-21", "prompts": 4, "doneTurns": 3, "activeMs": 5400000,
              "tokens": 980000, "cost": 2.4, "byAgent": { "claude": 4200000 } }],
  "byModel": [{ "model": "deepseek-v4-flash", "tokens": 3900000, "cost": 10.4, "priced": true }],
  "prompts": [{ "turnKey": "claude:9f1c…:t1", "sessionKey": "claude:9f1c…", "agent": "claude",
                "project": "MOMO桌宠", "promptAt": 1797488051465, "prompt": "…",
                "reply": "…", "activeMs": 138000, "waitMs": 31000, "steps": 6, "errors": 1,
                "tokens": { "total": 563860 }, "cost": 0.42, "filesChanged": 3,
                "todosDone": 2, "endReason": "done" }]
}
```

### 11.2 HTTP 桥（`127.0.0.1:47321`，只读 GET，沿用现有本地桥）

| 路由 | 说明 |
|---|---|
| `GET /journal/overview?range=week&agent=all&project=all&q=` | 同 `journal:get-overview` |
| `GET /journal/sessions?range=week` | 会话摘要列表 |
| `GET /journal/session?key=claude:…` | 单会话详情 |
| `GET /journal/digest?range=week` | 模板小结文本（P1 可返回已缓存的 AI 复盘） |
| `POST /journal/refresh`（需 `X-Momo-Token`） | 触发增量（与其他 POST 一致） |

### 11.3 CLI（P2）

```bash
momo-pet journal --range week            # 终端表格：KPI + 分日
momo-pet journal --range month --json    # 与 DTO 同构的 JSON
momo-pet journal --range week --md --out weekly.md
```

因为 `journal-*` 核心模块不依赖 Electron，CLI 可直接 `require` 复用，读取同一份 `<userData>/journal` 索引；索引不存在时先就地构建。

### 11.4 桥接事件扩展（P2）

`POST /event` 与 `momo-pet report` 可选新增字段：`prompt`、`tokens: { input, output, cacheRead, cacheWrite }`、`durationMs`、`steps: [{ label, kind, ms, status }]`。仅当存在这些字段时才进入手账，记录为 `agent: 'custom'`（`agentLabel` 由上报方给出），不伪造缺失项。

---

## 12. 隐私、安全与合规

| 方面 | 设计 |
|---|---|
| 数据边界 | 只读 `~/.claude`、`~/.codex`；只写 `<userData>/journal/`；不写仓库目录；不新增网络请求 |
| 提问正文 | 默认记录（这是功能核心）；可在设置关闭 → 只存前 40 字摘要 + SHA-1 哈希；界面明示「仅保存在本机」 |
| 导出 | 默认脱敏（密钥样式、邮箱、用户目录路径）；「不脱敏」需显式勾选并确认；导出文件由用户通过系统保存框选择位置 |
| AI 复盘 | 仅按钮触发，每次提示将发送「统计摘要」；只发送聚合数字、截断后的提问摘录与相对项目名；不发送原始 transcript、文件内容、完整路径；复用现有加密保存的 API Key，密钥不进入渲染层 |
| 清空与保留 | 保留期自动裁剪索引；设置页「清空手账索引」二次确认；`uninstall --purge` 已覆盖删除 userData |
| 诊断包 | `app:diagnose` 不包含手账正文；未来诊断包只带计数 |
| 渲染安全 | 任务台 CSP 保持 `default-src 'self'; script-src 'self'`；所有来自 transcript 的文本通过 `textContent` 写入 DOM，禁止 `innerHTML` 拼接；不加载远程图片 / 脚本 |
| 本地 HTTP | `/journal/*` 只监听 `127.0.0.1`；返回与 `/state` 同级的本机数据；POST 仍需 Token；不开放 CORS 到外站（沿用 `applyCors` 现有策略） |
| 日志 | 不打印提问正文、文件路径列表与完整 sessionKey（仅短哈希） |
| 文档 | 更新 `docs/PRIVACY.md` 的「读取哪些本地数据」「数据存放位置」两张表，新增 `journal/` 说明 |

---

## 13. 边界情况与容错

| 情况 | 处理 |
|---|---|
| 没有 `~/.claude` 或目录为空 | 空态引导；`doctor` 增加手账数据源检测（只读） |
| 单行超长（大 `Write` / 内嵌内容 / 非 JSONL 行） | > 8 MB 跳过并计数 `skippedLines`；`api-request/blob` 等前缀根本不解析 |
| 文件被截断 / 重写 / 轮转 | `size < offset` → 回滚该文件贡献并从头重读 |
| 会话恢复 / 分叉（同 `sessionId` 多文件） | 合并进同一会话记录；轮次 id 带文件短哈希前缀避免冲突 |
| `sessionId` 缺失 | 以 `agent + hash(realpath)` 作为会话键 |
| 时间戳倒退 / 时钟偏差 | 每文件内单调修正（`ts = max(ts, lastTs)`）；未来时间戳钳制到当前时刻并计数 |
| 跨天轮次 | 整轮归属到提问所在本地日期 |
| 中断 / 悬空工具 | 见 8.1；悬空工具最长计 15 分钟（与 watcher 的 `ABANDON_SETTLE_MS` 一致），超时标 `aborted`，不算 `done` |
| 无 `usage` 的助手条目（如 `<synthetic>`） | 只记文本 / 步骤，不记 Token |
| 模型改名导致单价表未命中 | 显示未计价 + 模型名；价格表支持小写键回退（`pricing.js` 已有） |
| 费用币种混用 | 估算费用币种 = 价格表 `currency`；`cost-state` 的 USD 费用单独标注，不合并 |
| 多实例启动 | 复用单实例锁；索引原子写，不会被半写文件破坏 |
| 超大历史（数十万轮次） | 分片索引 + 每文件最多 80 步 + 步骤详情截断；查询按范围先过滤；超出预算时按文件数分批并在 UI 显示进度 |
| 演示 / 浏览器模式 | `src/shared/bridge.js` 新增手账方法：非 Electron 时返回 `journal-demo.js` 的示例 DTO（带 `demo: true` 标记），页面标注「演示数据」 |
| 语言 | 文案全部走 `locales.js`（zh-CN / en-US 成对新增，满足 `test-i18n.js` 键一致性校验）；日期与数字用 `Intl.DateTimeFormat / NumberFormat`，大数显示为 `4.8M` / `476.8 万`（随语言） |

---

## 14. 分阶段实施计划

### P0 · MVP：Claude 手账（约 4 人日）

**范围**：Claude 数据源全链路 + 手账主页 + 会话详情 + 入口 + i18n + 演示数据 + 单测。

| 任务 | 产出 | 预估 |
|---|---|---|
| 核心纯函数 | `journal-parsers.js`（Claude）、`journal-metrics.js`（轮次、时长、Token、费用、模板小结） | 1.0 人日 |
| 存储与索引 | `journal-store.js`、`journal-indexer.js`（游标、分片、原子写、保留期） | 0.75 人日 |
| 服务与接口 | `journal-service.js`、`main.js` IPC/桥/task:open view、`preload.js`、`bridge.js` | 0.5 人日 |
| 手账界面 | `src/task/journal.js` + 样式：视图切换、筛选、KPI、提问流、成果面板、SVG 图表、会话详情、空态/扫描态 | 1.25 人日 |
| 文案与演示 | `locales.js` zh/en、`icons.js` 新图标、`journal-demo.js`、演示模式接入 | 0.25 人日 |
| 测试 | `scripts/test-journal.js`（夹具 + 口径用例）、UI 冒烟、i18n 校验 | 0.25 人日 |

**P0 验收标准**

- [ ] 指向 134 文件 / 486 MB 样本时首次整理在 15 秒内完成，期间界面可操作、可先看已整理部分；二次启动无重复解析（游标命中）。
- [ ] 同一响应多 block 的 `usage` 只计一次；样本总请求数落在约 1.36 万（允许版本差异），与去重后的 `cost-state` 模型用量量级一致。
- [ ] 「今日 / 本周 / 本月 / 全部 / 自定义」与 Agent / 项目 / 搜索筛选全部生效；每条 KPI 可悬停查看口径。
- [ ] 任意提问可下钻：轮次时间线、改动文件、命令、待办、错误、最终回复齐全；`Esc` 可返回。
- [ ] 未配置 `model-pricing.json` 时费用显示「未配置单价」，不出现 0 或假数字；部分未定价时带 `≈` 与覆盖度。
- [ ] 浏览器演示模式可见带「演示数据」标记的手账页；空态与扫描态正常。
- [ ] 新增单测全部通过，`npm run test:unit` 全绿；不新增运行时依赖。

### P1 · 多 Agent、复盘与桌宠联动（约 3 人日）

- Codex 解析器 + 夹具校准（累计差分、上下文回退）+ 按 Agent 筛选完善（0.75 人日）
- AI 复盘：`ai-service` 通用文本生成 + 摘要构造 + `digests.json` 缓存 + 失败回退（0.75 人日）
- 导出 Markdown / JSON + 脱敏 + 保存对话框 + 导出前预览（0.5 人日）
- 桌宠手账小记、每日见面小结、桌宠菜单 / 托盘入口、右侧「今日手账」小卡（0.5 人日）
- 设置中心「工作手账」页 + `settings-store` 校验 + 清空索引 / 忽略会话 / 排除项目（0.5 人日）
- 测试与 `PRIVACY.md` / `ARCHITECTURE.md` 文档更新（0.25 人日）

**P1 验收标准**：Codex 样本与 Claude 同口径输出；点击「让 MOMO 写复盘」才发起 AI 请求且二次点击命中缓存；导出文件默认脱敏；关闭「记录提问正文」后新索引不含原文；清空索引不影响原始 transcript；桌宠小记每轮次至多一次且不抢占审批气泡。

### P2 · 生态与洞察（约 3 人日）

- CLI `momo-pet journal`（表格 / `--json` / `--md`）与 `/event` 统计字段扩展
- 自包含 HTML 报告（内联 SVG + CSS，可分享；沿用脱敏规则）
- 洞察增强：摩擦点（重复失败命令、同文件反复编辑、失败工具 Top）、星期 × 小时活跃热区、审批等待拆分（结合 `approvals-log.json`）、会话对比
- 价格表一键启用示例模板；`doctor` 增加手账数据源检查
- 按日 rollup 缓存（仅当轮次规模超过 5 万时启用）

---

## 15. 文件改动清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `electron/journal/journal-parsers.js` | 新增 | Claude / Codex 行解析与工具分类 |
| `electron/journal/journal-metrics.js` | 新增 | 轮次切分、时长并集、Token/费用聚合、模板小结 |
| `electron/journal/journal-store.js` | 新增 | 目录布局、原子读写、游标、迁移、保留期 |
| `electron/journal/journal-indexer.js` | 新增 | 扫描、增量读取、分片让出、进度与事件 |
| `electron/journal/journal-export.js` | 新增 | Markdown / JSON 导出、脱敏 |
| `electron/journal/journal-service.js` | 新增 | 主进程门面（查询 DTO、复盘、导出、设置、清空） |
| `electron/main.js` | 修改 | 实例化服务；IPC `journal:*`；`GET /journal/*`；托盘项；`task:open {view}` 透传；退出清理 |
| `electron/preload.js` | 修改 | 暴露 `journal*` 方法与 `onJournalUpdate` |
| `electron/settings-store.js` | 修改 | 新增 `journal` 段默认值与 sanitize 校验 |
| `electron/ai/ai-service.js` | 修改（P1） | 通用文本生成入口（复用 provider），供 AI 复盘调用 |
| `src/task/index.html` | 修改 | 标题栏视图切换；`#journalView` 容器（手账主页 + 详情 + 图表） |
| `src/task/journal.js` | 新增 | 手账渲染与交互（纯 DOM + SVG，无第三方库） |
| `src/task/task.css`（或 `src/task/journal.css` + `index.html` 引入） | 修改 / 新增 | 手账页样式，复用主题变量与 `card / soft-pill / mini-btn` 等既有类 |
| `src/task/task.js` | 修改 | 视图切换、`task:open` 的 `view` 参数、设置中心新增「工作手账」页渲染 |
| `src/pet/pet.js` | 修改（P1） | 右键菜单「翻开工作手账」；手账小记 / 每日见面小结气泡 |
| `src/shared/bridge.js` | 修改 | 手账 API 的 Electron / 浏览器双通道封装 |
| `src/shared/journal-demo.js` | 新增 | 演示数据（与 DTO 同构） |
| `src/shared/locales.js` | 修改 | 手账相关 zh-CN / en-US 文案成对新增 |
| `src/shared/icons.js` | 修改 | `journal / search / file / clock / coins / sparkles` 等缺失图标 |
| `scripts/test-journal.js` | 新增 | 解析 / 口径 / 索引 / 查询 / 导出 / 脱敏单测（加入 `test:unit`） |
| `scripts/fixtures/journal/*` | 新增 | 合成测试夹具（不含任何真实用户数据） |
| `scripts/test-features-ui.js` 或 `scripts/test-journal-ui.js` | 修改 / 新增 | 手账页 UI 冒烟（打开、筛选、下钻、空态） |
| `scripts/demo.js` | 修改（P0/P1） | 演示模式演示手账视图 |
| `docs/PRIVACY.md`、`docs/ARCHITECTURE.md`、`docs/ROADMAP.md`、`README.md` | 修改 | 数据源、模块表、路线图、功能列表 |
| `package.json` | 修改 | `test:unit` 加入 `scripts/test-journal.js`；无需新增依赖（`files` 已覆盖 `electron/**`、`src/**`） |

---

## 16. 测试计划

### 16.1 单元测试（`scripts/test-journal.js`，纯 Node，合成夹具）

| 类别 | 用例 |
|---|---|
| 提问过滤 | 普通字符串提问计入；`isMeta / isSidechain / isCompactSummary / <command-name> / Caveat / 续接摘要 / [Request interrupted / promptSource=system / task_notification` 不计入；`tool_result` 数组不计入 |
| Token 去重 | 同一 `requestRef` 多条 `assistant` 只计一次；只有 `message.id` 时去重；两者都无时按 `uuid`；多 block 响应的 `input/output/cache*` 完整累加；`<synthetic>` 不计 |
| 轮次切分 | `end_turn` 结束 → `done`；`tool_use` 后续请求不提前结束；下一提问截断为 `next_prompt`；无 `stop_reason` 悬空 → `aborted` 且不计完成；中断标记 → `aborted`；首提问前的请求进 `overheadTokens` |
| 时间 | 简单两段模型 + 一段工具；并行工具取并集；悬空工具按 15 分钟截断；`activeMs + waitMs === wallMs`；跨天轮次归属提问日；多会话并行时长相加 |
| 工具与成果 | 写类工具合并去重、增删行估算；Bash 描述 / 错误状态；TodoWrite 最终快照与 TaskUpdate 合并；Task/Agent 子任务时长；`call-started` 与 `tool_use` 同 id 去重 |
| 费用 | 配置单价后按模型计算；缺失单价 → `null` + `unpricedModels`；`coverage` 正确；`cost-state` 只作为 `reportedCost` 不进入合计 |
| 增量索引 | 追加行后只解析新增字节；文件截断重读；`parserVersion` 变更重建；同 `sessionId` 两文件合并；写入原子性（存在 `.tmp` 残留时忽略） |
| 查询聚合 | 范围边界（今日 00:00 含、次日 00:00 不含）；周一起始；Agent / 项目 / 搜索 / 排除 / 忽略过滤；Delta 与上一周期对比 |
| 复盘与导出 | 模板小结文案随数据变化；Markdown 结构完整；脱敏命中 `sk-… / ghp_… / Bearer … / 邮箱 / 主目录路径` |
| 保留期 | 超期会话文件被清理，原 transcript 未被触碰 |

### 16.2 集成与 UI

- **索引集成**：临时 `MOMO_USER_DATA` + `MOMO_CLAUDE_DIR=scripts/fixtures/journal/claude` 启动服务 → 断言 overview DTO 与夹具预期一致；再追加夹具行 → 断言增量后 KPI 变化且不重复计数。
- **Electron UI**（复用 `scripts/test-features-ui.js` 的 Playwright 方式或新增 `test-journal-ui.js`）：切到「工作手账」→ KPI 数字可见 → 切换范围 → 搜索过滤 → 点击提问进入详情并 `Esc` 返回 → 空态 / 未配置单价态 / 演示数据角标。
- **浏览器演示**：`npm run test:browser` 覆盖手账页在无 Electron 时的示例数据展示。
- **回归**：`npm run test:unit`（含新增 `test-journal.js`）、`npm run test:i18n` 全部通过；`npm run smoke` 验证不拖慢启动（新增启动耗时断言：首扫不阻塞窗口显示）。

### 16.3 性能与口径验收

- 用本机样本（复制到临时目录，不直接改原始数据）测首扫耗时、峰值内存（目标增量 ≤ 80 MB）、二次启动耗时（目标 < 50 ms，仅 stat 与游标比对）。
- 取一个真实会话，用 `cost-state.modelUsage` 的累计 `inputTokens / outputTokens / cache*` 与索引器结果对照（允许因去重键差异产生的小偏差），偏差 > 5% 必须定位原因并写入口径说明。

---

## 17. 风险与备选方案

| 风险 | 影响 | 缓解 | 备选 |
|---|---|---|---|
| Agent transcript 格式随版本变化 | 解析遗漏或口径漂移 | 容错解析 + `unparsedLines / skippedLines` 计数 + `parserVersion` 触发重建 + 合成夹具覆盖多版本 | 解析失败的文件降级为只统计文件级元数据并在设置页提示 |
| 与 ccusage 等工具数字不一致 | 用户困惑 | 界面口径说明 + 文档写清去重 / 缓存 / 日期归属差异；不宣称与账单一致 | 提供「口径对照」帮助页 |
| 首扫大量历史造成卡顿 | 体验差 | 分片（25ms 预算 + `setImmediate`）、新文件优先、进度可取消、启动 3 秒后延迟执行 | 首次只索引近 30 天，历史按需回填 |
| 隐私顾虑（提问正文被记录） | 信任风险 | 默认本机、可关闭正文、保留期、排除项目、忽略会话、脱敏导出、AI 复盘默认不自动发 | 首次打开手账时给一次「仅本机保存」说明卡 |
| 索引体积 / 文件数膨胀 | 磁盘与内存 | 紧凑 schema、步骤与字段截断、保留期清理、内存按需加载 | 合并为按日分片文件或引入轻量 rollup |
| 主进程工作量增加 | 影响桌宠实时性 | 索引器独立调度、预算化分片；watcher 路径零改动 | 将索引移入 `utilityProcess`（Node 子进程），服务层接口不变 |
| 功能蔓延导致桌宠界面臃肿 | 破坏简洁 | 手账只驻留任务台；桌宠仅入口 + 低频气泡 | 桌宠小记默认关 |
| AI 复盘 Token 消耗 / 失败 | 成本与体验 | 仅按钮触发、摘要截断、结果缓存、失败回退模板 | 仅保留模板小结，去掉 AI |
| Codex 格式无本机样本可校准 | 口径错误 | P1 先收集合成 + 用户提供的脱敏样本，校准后再上线；无法确认的字段标「未知」 | 首版仅做 Claude，Codex 延后 |

---

## 18. 待确认决策

| # | 决策点 | 建议默认 | 备选 |
|---|---|---|---|
| D1 | 功能命名 | **工作手账（Work Journal）** | 工作复盘 / Agent 足迹 / 工作统计 |
| D2 | P0 是否只做 Claude | 是（最快可验证口径） | Claude + Codex 一起做（+1 人日） |
| D3 | 是否默认保存提问正文 | 默认保存（本机），可在设置关闭 | 默认只存摘要（更保守，但搜索与「问了什么」会打折） |
| D4 | AI 复盘放在哪个阶段 | P1，按需触发 | 不做 / 放到 P2 |
| D5 | 费用单价来源 | 仅用户本地 `model-pricing.json`，设置页引导启用示例模板 | 内置一份参考单价并默认启用（更省事，但价格会过期） |
| D6 | 桌宠手账小记 / 每日小结默认开关 | 默认开启 | 默认关闭，用户在设置里打开 |
| D7 | P0 先实现，还是直接做到 P1 | 先 P0 验收口径与性能，再做 P1 | 一次做到 P1（约 7 人日） |

---

## 19. 参考资料

- ccusage — Coding (Agent) CLI Usage Analysis：<https://ccusage.com/guide/getting-started>、JSON 输出：<https://ccusage.com/guide/json-output>、日报：<https://ccusage.com/guide/daily-reports>
- Claude Code 文档 · 有效管理成本（`/usage`、`/insights` 的使用模式分析）：<https://code.claude.com/docs/zh-CN/costs>
- 深度解析：Claude Code `/insights` 命令的运作机制：<https://raw.githubusercontent.com/jerrylususu/bookmark-summary/refs/heads/main/202603/2026-03-20-%E6%B7%B1%E5%BA%A6%E8%A7%A3%E6%9E%90%EF%BC%9Aclaude-code-insights-%E5%91%BD%E4%BB%A4%E7%9A%84%E8%BF%90%E4%BD%9C%E6%9C%BA%E5%88%B6.md>
- Claude Code 新功能：让 AI 当你的「工作复盘助理」：<https://cloud.tencent.com.cn/developer/article/2632402>
- wlog — 本地 coding agent 用量仪表盘：<https://pkg.go.dev/github.com/openwong2kim/wlog@v0.2.0>
- OpenTab — 会话下钻与有效工作时长：<https://pypi.org/project/opentab-ai/1.34.0/>
- Claudon — 时间去向、任务时间线与脱敏报告：<https://pypi.org/project/claudon/>
- everettjf/coding-agent-visualizer：<https://github.com/everettjf/coding-agent-visualizer>
- planofplan — 去重与累计 Token 差分规则：<https://www.npmjs.com/package/@lumenopen/planofplan>
- Monitor AI coding agents with Grafana（OpenTelemetry 语义与 prompt 采集默认关闭）：<https://learn.microsoft.com/en-us/azure/managed-grafana/grafana-opentelemetry-app-insights>
